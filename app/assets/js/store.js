// Almacén en memoria del proyecto abierto. Las páginas leen de aquí y todas las
// modificaciones pasan por aquí: se aplican al instante en memoria y se envían al servidor.
//
// Varios dispositivos pueden tener abierto el mismo proyecto:
// - los datos de cada elemento se envían por claves (solo lo que ha cambiado), de modo que
//   dos dispositivos que tocan campos distintos no se pisan;
// - cada pocos segundos se pide al servidor lo cambiado desde la última vez y se incorpora;
// - si dos dispositivos escriben a la vez el mismo texto, el servidor rechaza el segundo
//   guardado y aquí se resuelve sin perder nada (en las escenas, como una revisión aparte).
//
// Todo lo que está a medio guardar se sabe aquí: lo escrito en un editor que aún no ha llegado
// (hold), los cambios en espera de los elementos y los de los datos del proyecto. flush() lo
// guarda todo, así que es lo único que hay que llamar antes de cerrar, salir o exportar.
import { api } from './api.js';
import { uid, today, formatTimestamp, htmlToText } from './text.js';
import { splitPatch, applyTree, rebase } from './local/tree.js';
import { t } from './i18n.js';

const listeners = new Set();
const pending = new Map(); // id -> { patch, timer }
const inflight = new Map(); // id -> Promise
const buffers = new Set(); // lo escrito que aún no ha llegado aquí: funciones que lo traen (ver hold)
let projectPending = null; // datos del proyecto en espera: { pid, data, timer }
let projectInflight = Promise.resolve();
// Lo último que se sabe que tiene el servidor de cada elemento:
// id -> { data (JSON), seq (número de cambio), bodySeq (número de cambio de su texto) }
const synced = new Map();
let opening = null; // el proyecto que se está abriendo
let projectBase = '{}'; // los datos del proyecto (JSON) tal como están guardados
// Textos de fichas y notas llegados de otro dispositivo que aún no se han puesto, porque puede
// haber un editor abierto con el anterior: id -> { body, seq }. Ver settleTexts.
const arrived = new Map();
let saving = 0;
let lastError = null;
let wordTimer = null;
let syncTimer = null;
let syncing = false;

const SYNC_MS = 15000;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function objectify(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

const snapshot = (e) => ({ data: JSON.stringify(e.data || {}), seq: e.seq || 0, bodySeq: e.body_seq || 0 });

/** Claves de `after` que difieren de `before` y claves que han desaparecido. */
function diffData(before, after) {
  const patch = {};
  const remove = [];
  for (const key of Object.keys(after)) if (!same(after[key], before[key])) patch[key] = after[key];
  for (const key of Object.keys(before)) if (!(key in after)) remove.push(key);
  return { patch, remove };
}

export const store = {
  project: null,
  entities: new Map(),
  images: [],
  wordlog: [],
  openTotal: 0,
  seq: 0, // último número de cambio del proyecto que se conoce

  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  emit(evt) {
    for (const fn of [...listeners]) {
      try { fn(evt); } catch (e) { console.error(e); }
    }
  },

  /** 'saved' | 'dirty' | 'saving' | 'error' */
  saveState() {
    if (lastError) return 'error';
    if (saving > 0) return 'saving';
    if (pending.size || projectPending || buffers.size) return 'dirty';
    return 'saved';
  },

  hasPending() {
    return pending.size > 0 || inflight.size > 0 || !!projectPending || buffers.size > 0;
  },

  /**
   * Un editor tiene algo escrito que aún no ha entregado: `deliver` lo entrega (llama a update,
   * patchData…). Con release deja de contar: ya está entregado, o se descarta.
   */
  hold(deliver) { buffers.add(deliver); },
  release(deliver) { buffers.delete(deliver); },

  /**
   * Abre un proyecto. Si mientras se lee se pide otro, gana el último y este lanza un error. Con
   * `aside` (una copia desde «Tus proyectos») es al revés: cede ante cualquiera que esté abierto o
   * abriéndose, porque es el que el usuario tiene delante.
   */
  async open(pid, { aside = false } = {}) {
    const superseded = () => Object.assign(new Error('project changed'), { code: 'superseded' });
    if (aside && (this.project || opening)) throw superseded();
    const mine = aside ? null : (opening = {});
    try {
      await this.flush();
      const data = await api.get('projects/' + pid);
      if (opening !== mine || (aside && this.project)) throw superseded();
      this._opened(data);
    } finally {
      if (mine && opening === mine) opening = null;
    }
  },

  _opened(data) {
    this.project = data.project;
    this.project.data = objectify(this.project.data);
    projectBase = JSON.stringify(this.project.data);
    this.entities = new Map();
    synced.clear();
    arrived.clear();
    for (const e of data.entities) {
      e.data = objectify(e.data);
      this.entities.set(e.id, e);
      synced.set(e.id, snapshot(e));
    }
    this.images = data.images || [];
    this.wordlog = data.wordlog || [];
    this.openTotal = this.totalWords();
    this.seq = this.project.seq || 0;
    clearInterval(syncTimer);
    syncTimer = setInterval(() => this.sync(), SYNC_MS);
    this.emit({ type: 'open' });
  },

  close() {
    clearInterval(syncTimer);
    syncTimer = null;
    this.project = null;
    this.entities = new Map();
    this.images = [];
    this.wordlog = [];
    synced.clear();
    arrived.clear();
    projectBase = '{}';
    this.seq = 0;
  },

  get(id) {
    return id ? this.entities.get(id) || null : null;
  },

  /** Elementos de un tipo, ordenados. Con parentId (incluido null) filtra por padre. */
  list(type, parentId) {
    const out = [];
    for (const e of this.entities.values()) {
      if (e.type !== type) continue;
      if (parentId !== undefined && (e.parent_id || null) !== (parentId || null)) continue;
      out.push(e);
    }
    return out.sort((a, b) => a.position - b.position || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  },

  totalWords() {
    let total = 0;
    for (const e of this.entities.values()) if (e.type === 'scene') total += e.words || 0;
    return total;
  },

  async create(type, fields = {}) {
    const parent = fields.parent_id || null;
    const siblings = this.list(type, parent);
    const position = fields.position != null ? fields.position : (siblings.length ? siblings[siblings.length - 1].position + 1 : 0);
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const entity = {
      id: uid(), project_id: this.project.id, type, parent_id: parent, name: '', status: 0,
      data: {}, body: '', words: 0, chars: 0, created_at: now, updated_at: now,
      ...fields, position,
    };
    // El modelo puede completar el elemento antes de crearlo (su identificador visible).
    if (this.beforeCreate) this.beforeCreate(entity);
    this.entities.set(entity.id, entity);
    try {
      const row = await api.post(`projects/${this.project.id}/entities`, entity);
      synced.set(entity.id, { data: JSON.stringify(entity.data || {}), seq: (row && row.seq) || 0, bodySeq: (row && row.body_seq) || 0 });
    } catch (err) {
      this.entities.delete(entity.id);
      throw err;
    }
    this.emit({ type: 'create', id: entity.id });
    if (type === 'scene' && entity.words) this.logWordsSoon();
    return entity;
  },

  /**
   * Modifica un elemento. Con delay > 0 el guardado se agrupa (autoguardado mientras se escribe).
   * `data` se sustituye entero: usa patchData para cambiar solo algunas claves.
   */
  update(id, patch, delay = 0) {
    const e = this.entities.get(id);
    if (!e) return Promise.resolve();
    Object.assign(e, patch);
    let p = pending.get(id);
    if (!p) {
      p = { patch: {}, timer: null };
      pending.set(id, p);
    }
    Object.assign(p.patch, patch);
    clearTimeout(p.timer);
    if (e.type === 'scene' && 'words' in patch) this.logWordsSoon();
    this.emit({ type: 'update', id });
    if (delay > 0) {
      p.timer = setTimeout(() => this._flushOne(id), delay);
      return Promise.resolve();
    }
    return this._flushOne(id);
  },

  patchData(id, partial, delay = 0) {
    const e = this.entities.get(id);
    if (!e) return Promise.resolve();
    return this.update(id, { data: { ...e.data, ...partial } }, delay);
  },

  /** Lo que se envía al servidor para un cambio pendiente: los datos van por claves. */
  _payload(id, patch) {
    const payload = { ...patch };
    const base = synced.get(id);
    if ('data' in payload && base) {
      const before = JSON.parse(base.data);
      const { patch: keys, remove } = diffData(before, payload.data || {});
      delete payload.data;
      // De las claves con partes (las secciones de un personaje…) van solo las que cambian: las
      // demás pueden haber cambiado mientras tanto desde otro dispositivo.
      const { patch: whole, deep } = splitPatch(before, keys);
      if (Object.keys(whole).length) payload.data_patch = whole;
      if (Object.keys(deep).length) payload.data_deep = deep;
      if (remove.length) payload.data_remove = remove;
    }
    // Con el texto va el número de cambio sobre el que se escribió: si ya no es el mismo, hay conflicto.
    if ('body' in payload && base) payload.base_body = base.bodySeq;
    return payload;
  },

  /** Tras guardar: el servidor ya tiene estos datos y este número de cambio. */
  _saved(id, payload, res) {
    const base = synced.get(id);
    if (!base) return;
    const data = { ...JSON.parse(base.data), ...(payload.data_patch || {}) };
    for (const [key, diff] of Object.entries(payload.data_deep || {})) data[key] = applyTree(data[key], diff);
    for (const key of payload.data_remove || []) delete data[key];
    base.data = JSON.stringify(data);
    // Si entre lo que se conocía y este guardado había un cambio de otro dispositivo, el número no
    // se da por visto: la siguiente pasada de sync() lo trae.
    if (res && res.seq && !(res.prev_seq > base.seq)) base.seq = Math.max(base.seq, res.seq);
    if (res && res.body_seq && 'body' in payload) { base.bodySeq = res.body_seq; arrived.delete(id); }
    // La fecha de modificación local sigue a la del servidor (la usa el aviso de «revisión de otro día»).
    const e = this.entities.get(id);
    if (e) e.updated_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
  },

  async _flushOne(id) {
    const p = pending.get(id);
    if (!p) return inflight.get(id);
    pending.delete(id);
    clearTimeout(p.timer);
    const previous = inflight.get(id) || Promise.resolve();
    const run = previous.catch(() => {}).then(async () => {
      const payload = this._payload(id, p.patch);
      if (!Object.keys(payload).length) return;
      try {
        this._saved(id, payload, await api.post('entities/' + id, payload));
      } catch (err) {
        if (err && err.code === 'conflict') await this._resolveConflict(id, p.patch);
        else throw err;
      }
    });
    inflight.set(id, run);
    saving++;
    this.emit({ type: 'save' });
    try {
      await run;
      lastError = null;
    } catch (err) {
      lastError = err;
      // Se conserva el cambio para reintentarlo en el siguiente guardado.
      if (this.entities.has(id)) {
        const again = pending.get(id) || { patch: {}, timer: null };
        again.patch = { ...p.patch, ...again.patch };
        pending.set(id, again);
      }
      this.emit({ type: 'save-error', error: err });
    } finally {
      saving--;
      if (inflight.get(id) === run) inflight.delete(id);
      this.emit({ type: 'save' });
    }
  },

  /**
   * El texto que se iba a guardar se escribió sobre una versión que otro dispositivo ya había
   * cambiado. En una escena no se pierde ninguno de los dos: el de este dispositivo se guarda
   * como una revisión aparte y la escena queda con el del otro. En los demás textos (fichas,
   * notas) prevalece el de este dispositivo, que es el que el usuario tiene delante, y el del otro
   * se guarda en una nota enlazada con la ficha (como hace el motor al sincronizar).
   */
  async _resolveConflict(id, patch) {
    const e = this.entities.get(id);
    if (!e) return;
    const server = await api.get('entities/' + id);
    const base = synced.get(id) || snapshot(server);
    synced.set(id, base);
    // La versión del servidor se da por vista cuando los dos textos están a salvo: si falla la
    // copia, el siguiente intento vuelve a chocar en lugar de pisarla.
    const seen = () => { base.bodySeq = server.body_seq || 0; };
    const { body, words, chars, ...rest } = patch;

    if (e.type !== 'revision') {
      const other = server.body || '';
      let note = null;
      if (htmlToText(other).trim() && other !== (patch.body || '')) {
        const when = formatTimestamp(new Date().toISOString().slice(0, 19).replace('T', ' '));
        note = await this.create('note', {
          name: `${t('sync.conflictNote', { name: e.name || '' })} (${when})`, body: other,
          data: { links: [id], tags: [t('sync.conflictTag')] },
        });
      }
      seen();
      const payload = this._payload(id, patch); // lleva ya el número de cambio actual: no volverá a chocar
      this._saved(id, payload, await api.post('entities/' + id, payload));
      this.emit({ type: 'conflict', id, kept: 'local', copy: note ? note.id : null });
      return;
    }

    const siblings = this.list('revision', e.parent_id);
    const copy = await this.create('revision', {
      parent_id: e.parent_id,
      position: (siblings.length ? siblings[siblings.length - 1].position : 0) + 1,
      name: t('revisions.conflictName', { date: formatTimestamp(new Date().toISOString().slice(0, 19).replace('T', ' ')) }),
      body: body || '', words: words != null ? words : e.words, chars: chars != null ? chars : e.chars,
    });
    seen();
    // La revisión vuelve a tener el texto del servidor; la escena, su recuento.
    Object.assign(e, { body: server.body || '', words: server.words || 0, chars: server.chars || 0 });
    const scene = this.entities.get(e.parent_id);
    if (scene) Object.assign(scene, { words: e.words, chars: e.chars });
    const scenePending = scene ? pending.get(scene.id) : null;
    if (scenePending) { delete scenePending.patch.words; delete scenePending.patch.chars; }
    if (Object.keys(rest).length) {
      const payload = this._payload(id, rest);
      if (Object.keys(payload).length) this._saved(id, payload, await api.post('entities/' + id, payload));
    }
    this.emit({ type: 'conflict', id, kept: 'both', copy: copy.id });
  },

  /** Envía todo lo pendiente y espera a que termine. Devuelve false (no lanza) si algo no se pudo guardar. */
  async flush() {
    for (const deliver of [...buffers]) {
      buffers.delete(deliver);
      try { deliver(); } catch (err) { console.error(err); }
    }
    await this._flushProject();
    const ids = [...pending.keys()];
    await Promise.all(ids.map((id) => this._flushOne(id)));
    await Promise.all([...inflight.values()].map((p) => p.catch(() => {})));
    if (wordTimer) await this.logWords();
    return !lastError && !this.hasPending();
  },

  /** Manda a la papelera un elemento y todo lo que cuelga de él. */
  async remove(id) {
    const ids = [id];
    for (let i = 0; i < ids.length; i++) {
      for (const e of this.entities.values()) if (e.parent_id === ids[i]) ids.push(e.id);
    }
    // Lo escrito cuenta por el total del proyecto: si se va alguna escena, cambia.
    if (ids.some((x) => (this.get(x) || {}).type === 'scene')) this.logWordsSoon();
    for (const x of ids) {
      const p = pending.get(x);
      if (p) { clearTimeout(p.timer); pending.delete(x); }
      this.entities.delete(x);
      synced.delete(x);
    }
    this.images = this.images.filter((img) => !ids.includes(img.entity_id));
    this.emit({ type: 'remove', id });
    await api.post(`entities/${id}/delete`);
  },

  async reorder(ids) {
    ids.forEach((id, index) => {
      const e = this.entities.get(id);
      if (e) e.position = index;
    });
    this.emit({ type: 'reorder' });
    const res = await api.post(`projects/${this.project.id}/reorder`, { ids });
    if (res && res.seq) {
      for (const id of ids) {
        const base = synced.get(id);
        if (base) base.seq = Math.max(base.seq, res.seq);
      }
    }
  },

  /** Cambia datos del proyecto. `data_patch` fija solo algunas claves de `data`. */
  async updateProject(patch) {
    this._projectSaved(await api.post('projects/' + this.project.id, patch));
  },

  /** El proyecto tal como ha quedado guardado, más lo que aún está en espera. */
  _projectSaved(updated) {
    if (!this.project || this.project.id !== updated.id) return;
    const waiting = projectPending && projectPending.pid === updated.id ? projectPending.data : {};
    const saved = objectify(updated.data);
    if (Object.keys(waiting).length) projectPending.data = rebase(JSON.parse(projectBase), waiting, saved);
    projectBase = JSON.stringify(saved);
    Object.assign(this.project, updated, { data: { ...saved, ...(Object.keys(waiting).length ? projectPending.data : {}) } });
    this.emit({ type: 'project' });
  },

  /** Cómo se envían unas claves de los datos del proyecto: de las que tienen partes, solo lo cambiado. */
  _projectPayload(pid, data) {
    const { patch, deep } = splitPatch(this.project && this.project.id === pid ? JSON.parse(projectBase) : {}, data);
    return { data_patch: patch, ...(Object.keys(deep).length ? { data_deep: deep } : {}) };
  },

  /**
   * Cambia algunas claves de los datos del proyecto. Con delay > 0 el guardado se agrupa
   * (autoguardado mientras se escribe), como en los elementos; si falla, se reintenta.
   */
  async patchProjectData(partial, delay = 0) {
    const pid = this.project.id;
    const before = projectPending && projectPending.pid === pid ? projectPending : null;
    if (before) clearTimeout(before.timer);
    const data = { ...(before ? before.data : {}), ...partial };
    if (delay > 0) {
      this.project.data = { ...(this.project.data || {}), ...partial };
      projectPending = { pid, data, timer: setTimeout(() => this._flushProject(), delay) };
      this.emit({ type: 'update', id: pid });
      return;
    }
    if (before) projectPending = null;
    try {
      await this.updateProject(this._projectPayload(pid, data));
    } catch (err) {
      // Lo que ya estaba en espera no se pierde por que falle lo de ahora.
      if (before) projectPending = { pid, data: { ...before.data, ...(projectPending ? projectPending.data : {}) }, timer: projectPending ? projectPending.timer : null };
      throw err;
    }
  },

  /** Guarda los datos del proyecto que están en espera. */
  async _flushProject() {
    const p = projectPending;
    if (!p) { await projectInflight; return; }
    projectPending = null;
    clearTimeout(p.timer);
    saving++;
    this.emit({ type: 'save' });
    const run = projectInflight.then(async () => {
      try {
        this._projectSaved(await api.post('projects/' + p.pid, this._projectPayload(p.pid, p.data)));
        lastError = null;
      } catch (err) {
        lastError = err;
        // Se conserva para reintentarlo en el siguiente guardado (si no se ha cambiado de proyecto).
        if (this.project && this.project.id === p.pid) {
          projectPending = { pid: p.pid, data: { ...p.data, ...(projectPending ? projectPending.data : {}) }, timer: projectPending ? projectPending.timer : null };
        }
        this.emit({ type: 'save-error', error: err });
      } finally {
        saving--;
        this.emit({ type: 'save' });
      }
    });
    projectInflight = run;
    await run;
  },

  // ---------- Cambios hechos desde otros dispositivos ----------

  /** Pide al servidor lo cambiado desde la última vez y lo incorpora. */
  async sync() {
    if (!this.project || syncing || (typeof document !== 'undefined' && document.hidden)) return;
    syncing = true;
    const pid = this.project.id;
    try {
      const res = await api.get(`projects/${pid}/changes`, { since: this.seq });
      if (!this.project || this.project.id !== pid) return;
      const changed = this._applyRemote(res);
      this.seq = Math.max(this.seq, res.seq || 0);
      if (changed.length) this.emit({ type: 'remote', ids: changed });
    } catch (err) {
      // Sin conexión o sesión caducada: se reintenta en la siguiente pasada.
    } finally {
      syncing = false;
    }
  },

  /** Incorpora los cambios recibidos. Devuelve los ids de lo que ha cambiado de verdad. */
  _applyRemote(res) {
    const changed = [];
    for (const r of res.entities || []) {
      const base = synced.get(r.id);
      if (base && base.seq >= r.seq) continue; // es un cambio propio, ya aplicado
      const local = this.entities.get(r.id);
      if (r.deleted) {
        if (!local) continue;
        const p = pending.get(r.id);
        if (p) { clearTimeout(p.timer); pending.delete(r.id); }
        this.entities.delete(r.id);
        synced.delete(r.id);
        arrived.delete(r.id);
        changed.push(r.id);
        continue;
      }
      r.data = objectify(r.data);
      if (!local) {
        this.entities.set(r.id, r);
        synced.set(r.id, snapshot(r));
        changed.push(r.id);
        continue;
      }
      const p = pending.get(r.id);
      const mine = p ? p.patch : {};
      // Datos: lo que llega, más las claves cambiadas aquí que aún no se han enviado.
      const before = base ? JSON.parse(base.data) : {};
      const { patch: keys, remove } = diffData(before, local.data || {});
      const data = { ...r.data, ...rebase(before, keys, r.data) };
      for (const key of remove) delete data[key];
      for (const field of ['parent_id', 'position', 'name', 'status', 'words', 'chars', 'updated_at']) {
        if (!(field in mine)) local[field] = r[field];
      }
      // El texto de las revisiones no viaja aquí (se pide al abrir la escena) y su número de
      // cambio solo se actualiza al leerlo: así, escribir sobre un texto viejo da conflicto.
      // Con los demás textos pasa lo mismo mientras no se vuelva a pintar la página: el editor
      // que los tenga abiertos sigue enseñando el anterior. El nuevo espera a settleTexts().
      const isRevision = r.type === 'revision';
      const bodyMoved = !base || (r.body_seq || 0) !== base.bodySeq;
      if (!isRevision && bodyMoved && !('body' in mine)) arrived.set(r.id, { body: r.body || '', seq: r.body_seq || 0 });
      local.data = data;
      if (p && 'data' in p.patch) p.patch.data = data;
      synced.set(r.id, { data: JSON.stringify(r.data), seq: r.seq || 0, bodySeq: base ? base.bodySeq : 0 });
      if (isRevision && bodyMoved) local.bodyStale = true;
      changed.push(r.id);
    }
    for (const img of res.images || []) {
      const at = this.images.findIndex((x) => x.id === img.id);
      if (img.deleted) {
        if (at >= 0) { this.images.splice(at, 1); changed.push(img.id); }
      } else if (at >= 0) {
        this.images[at] = img;
      } else {
        this.images.push(img);
        changed.push(img.id);
      }
    }
    if (res.project && (res.project.meta_seq || 0) > (this.project.meta_seq || 0)) {
      this._projectSaved(res.project);
      changed.push(this.project.id);
    }
    return changed;
  },

  /**
   * Pone en su sitio los textos llegados de otros dispositivos. Se llama al pintar una página,
   * cuando ya no queda abierto ningún editor con el texto anterior (y con todo guardado).
   */
  settleTexts() {
    for (const [id, { body, seq }] of arrived) {
      const e = this.entities.get(id);
      const base = synced.get(id);
      const p = pending.get(id);
      if (p && 'body' in p.patch) continue; // no se ha podido guardar lo de aquí: decidirá el conflicto
      if (e && base) { e.body = body; base.bodySeq = seq; }
      arrived.delete(id);
    }
  },

  /** Lee del servidor el texto de un elemento (el de las revisiones no viene con el proyecto). */
  async loadBody(id) {
    const full = await api.get('entities/' + id);
    const base = synced.get(id);
    if (base) base.bodySeq = full.body_seq || 0;
    const e = this.entities.get(id);
    if (e) delete e.bodyStale;
    return full.body || '';
  },

  // ---------- Imágenes ----------

  imagesOf(entityId) {
    return this.images.filter((img) => img.entity_id === entityId);
  },

  async uploadImage(entityId, file) {
    const fd = new FormData();
    fd.append('file', file);
    // Sin elemento, la imagen pertenece al proyecto (por ejemplo, la foto del autor).
    if (entityId) fd.append('entity_id', entityId);
    const img = await api.post(`projects/${this.project.id}/images`, fd);
    this.images.push(img);
    return img;
  },

  /** Manda una imagen o un archivo a la papelera. */
  async deleteImage(id) {
    this.images = this.images.filter((img) => img.id !== id);
    await api.post(`images/${id}/delete`);
  },

  // ---------- Textos de escenas ----------
  // El texto de una escena es el de su revisión en uso. La escena lleva además el recuento de
  // palabras de ese texto, y el total del proyecto va al histórico del día.

  /** La revisión en uso de una escena (la elegida o, si no está, la última). null si no tiene ninguna. */
  liveRevision(scene) {
    const revs = this.list('revision', scene.id);
    return revs.find((r) => r.id === scene.data.activeRevision) || revs[revs.length - 1] || null;
  },

  /** Guarda el texto de una revisión y su recuento (también en la escena, si es la que está en uso). */
  saveRevision(revision, html, { words, chars }, delay = 0) {
    const scene = this.get(revision.parent_id);
    const live = !!scene && this.liveRevision(scene) === revision;
    return Promise.all([
      this.update(revision.id, { body: html, words, chars }, delay),
      live ? this.update(scene.id, { words, chars }, delay) : null,
    ]);
  },

  /** Pone en uso otra revisión de la escena. */
  useRevision(scene, id) {
    const rev = this.get(id);
    return this.update(scene.id, { data: { ...scene.data, activeRevision: id }, words: rev ? rev.words : 0, chars: rev ? rev.chars : 0 });
  },

  /**
   * Map idEscena -> HTML de su revisión en uso. Solo se pide al servidor el texto de esas
   * revisiones. `toEdit`: se van a escribir cambios sobre lo leído (buscar y reemplazar). Solo
   * entonces se apunta la versión leída: si la anotara también una copia de seguridad o una
   * exportación, la escena abierta en el editor pasaría por escrita sobre un texto que no enseña,
   * y lo llegado de otro dispositivo se perdería sin aviso.
   */
  async sceneTexts({ toEdit = false } = {}) {
    await this.flush();
    const activeOf = new Map(); // idEscena -> idRevisión en uso
    for (const scene of this.list('scene')) {
      const active = this.liveRevision(scene);
      if (active) activeOf.set(scene.id, active.id);
    }
    const byId = new Map();
    if (activeOf.size) {
      const bodies = await api.post(`projects/${this.project.id}/bodies`, { ids: [...activeOf.values()] });
      for (const b of bodies) {
        byId.set(b.id, b.body || '');
        if (!toEdit) continue;
        const base = synced.get(b.id);
        if (base && b.body_seq != null) base.bodySeq = b.body_seq;
      }
    }
    const out = new Map();
    for (const scene of this.list('scene')) out.set(scene.id, byId.get(activeOf.get(scene.id)) || '');
    return out;
  },

  // ---------- Histórico de palabras ----------

  logWordsSoon() {
    clearTimeout(wordTimer);
    wordTimer = setTimeout(() => this.logWords(), 4000);
  },

  async logWords() {
    clearTimeout(wordTimer);
    wordTimer = null;
    if (!this.project) return;
    const day = today();
    const total = this.totalWords();
    let entry = this.wordlog.find((w) => w.day === day);
    if (!entry) {
      const previous = this.wordlog.filter((w) => w.day < day).sort((a, b) => (a.day < b.day ? 1 : -1))[0];
      entry = { day, start: previous ? previous.total : this.openTotal, total };
      this.wordlog.push(entry);
    } else if (entry.total === total) {
      return;
    } else {
      entry.total = total;
    }
    try {
      await api.post(`projects/${this.project.id}/wordlog`, { day, total, start: entry.start });
    } catch (e) {
      // El histórico es secundario: un fallo aquí no debe interrumpir la escritura.
    }
  },

  /** Palabras escritas (netas) en un día 'AAAA-MM-DD'. */
  wordsOn(day) {
    const entry = this.wordlog.find((w) => w.day === day);
    return entry ? Math.max(0, entry.total - entry.start) : 0;
  },
};
