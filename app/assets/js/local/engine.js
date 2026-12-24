// Motor de datos local de Creabel: hace de «servidor» dentro del propio dispositivo. Responde a
// las rutas que pide api.js y guarda los datos con un adaptador: SQLite y archivos en disco en la
// aplicación (adapter-tauri.js), o el almacenamiento del navegador en el modo de prueba
// (adapter-browser.js).
//
// Para poder sincronizar entre dispositivos, cada dato lleva la marca de tiempo de su último
// cambio (un reloj híbrido: hora + contador + dispositivo, que se puede comparar como texto):
//  - en cada fila, una marca por campo (_v.name, _v.position…) y una por cada clave de `data`
//    (_v.data.role…). Al juntar dos copias gana, campo a campo, el cambio más reciente. Las claves
//    con partes (las secciones de un personaje, los nodos de un mapa…) llevan además una marca por
//    trozo (_v.sub) y se juntan trozo a trozo: ver tree.js;
//  - el texto (body) lleva además de qué versión partía (_bm.from): si dos dispositivos
//    escribieron sobre la misma versión sin verse, no se elige uno y se tira el otro: se queda
//    el más reciente y el otro se guarda como revisión (o nota) «en conflicto»;
//  - lo borrado definitivamente deja una lápida (tombs) para que no reaparezca. La lápida dice de
//    qué paso por la papelera es (trash): si en otro dispositivo se restauró después, no vale;
//  - _lr es la hora local del último cambio de la fila (propio o recibido): lo que se envía a
//    cada destino de sincronización es lo cambiado desde el último envío.
import { md5 } from '../md5.js';
import { t as translate } from '../i18n.js';
import { sameTree, applyTree, stampKey, mergeKey } from './tree.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const newId = (n = 16) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALPHABET[b % 36]).join('');
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export const FILE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf' };

// Campos que se sincronizan (además de `data` por claves, el texto y la papelera).
const FIELDS = {
  entity: ['type', 'parent_id', 'position', 'name', 'status', 'words', 'chars'],
  image: ['entity_id', 'name', 'position', 'filename', 'mime', 'size'],
  project: ['name', 'author', 'language'],
  wordlog: ['start', 'total'],
};
// Lo que es solo de este dispositivo y no viaja.
const LOCAL_ONLY = ['seq', 'body_seq', 'meta_seq', '_lr', 'url'];

function fail(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  throw err;
}

/**
 * Crea el motor. `adapter` guarda y lee (ver adapter-*.js); `device` es el identificador de
 * este dispositivo (si no se da, el guardado o uno nuevo). Devuelve { ready, handle, sync… }.
 */
export function createEngine({ adapter, device: fixedDevice = '' }) {
  let device = fixedDevice || 'pendiente';
  let localMark = ''; // la marca del último cambio hecho aquí (no recibido)
  const db = { kv: {}, projects: [], entities: [], images: [], wordlog: [], tombs: [] };
  const byId = { project: new Map(), entity: new Map(), image: new Map(), wordlog: new Map() };
  const tombIds = new Map(); // 'tbl:id' -> lápida
  const dirty = new Map(); // 'tbl:id' -> { tbl, id, row | null }
  const kvDirty = new Set();
  let born = []; // filas creadas por la petición en curso: [{ tbl, id }]
  let copies = 0; // copias «en conflicto» hechas al juntar el paquete en curso
  let clock = '';
  let queue = Promise.resolve();
  const listeners = new Set();

  // ---------- Reloj ----------
  const fmt = (ms, c) => String(ms).padStart(15, '0') + '.' + String(c).padStart(5, '0');
  const parse = (t) => (t ? [Number(t.slice(0, 15)) || 0, Number(t.slice(16, 21)) || 0] : [0, 0]);
  function tick() {
    const [lm, lc] = parse(clock);
    const ms = Date.now();
    clock = ms > lm ? fmt(ms, 0) : fmt(lm, lc + 1);
    kvSet('clock', clock);
    return clock + '-' + device;
  }
  function observe(t) {
    if (!t) return;
    const stamp = t.slice(0, 21);
    if (stamp > clock) { clock = stamp; kvSet('clock', clock); }
  }
  const stampDate = (t) => {
    const ms = parse(t)[0];
    return ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '';
  };

  // ---------- Almacén en memoria ----------
  const tables = { project: db.projects, entity: db.entities, image: db.images, wordlog: db.wordlog };
  const keyOf = (tbl, id) => tbl + ':' + id;
  function kvSet(k, v) { db.kv[k] = v; kvDirty.add(k); }
  function touch(tbl, row) { dirty.set(keyOf(tbl, row.id), { tbl, id: row.id, pid: row.project_id || (tbl === 'project' ? row.id : ''), row }); }
  function add(tbl, row) { tables[tbl].push(row); byId[tbl].set(row.id, row); touch(tbl, row); born.push({ tbl, id: row.id }); }
  function drop(tbl, id) {
    const list = tables[tbl];
    const at = list.findIndex((r) => r.id === id);
    if (at >= 0) list.splice(at, 1);
    byId[tbl].delete(id);
    dirty.set(keyOf(tbl, id), { tbl, id, row: null });
  }
  /**
   * Deja la lápida de una fila. `trash` es la marca de papelera que tenía: un dispositivo que la
   * haya restaurado después tiene una más reciente, y entonces la conserva (ver `survives`).
   * `owner`: la ficha con la que se ha borrado (una imagen se va con la suya, sin marca propia).
   */
  function bury(tbl, id, pid, { trash = '', owner = null } = {}) {
    const tomb = { id: keyOf(tbl, id), tbl, rid: id, project_id: pid, t: tick(), trash, ...(owner ? { owner } : {}), _lr: '' };
    tomb._lr = tomb.t;
    tombIds.set(tomb.id, tomb);
    db.tombs.push(tomb);
    dirty.set(keyOf('tomb', tomb.id), { tbl: 'tomb', id: tomb.id, pid, row: tomb });
    return tomb;
  }
  function unbury(key) {
    const at = db.tombs.findIndex((x) => x.id === key);
    if (at >= 0) db.tombs.splice(at, 1);
    tombIds.delete(key);
    dirty.set(keyOf('tomb', key), { tbl: 'tomb', id: key, row: null });
  }

  /**
   * Guarda lo pendiente. Nada deja de estar pendiente hasta que está guardado de verdad: si
   * falla (el disco lleno…), va con el siguiente guardado.
   */
  async function commit() {
    if (!dirty.size && !kvDirty.size) return;
    const batch = [...dirty];
    const upserts = [];
    const deletes = [];
    for (const [, d] of batch) {
      if (d.row) upserts.push({ tbl: d.tbl, id: d.id, pid: d.pid, json: JSON.stringify(d.row) });
      else deletes.push({ tbl: d.tbl, id: d.id });
    }
    const kv = {};
    for (const k of kvDirty) kv[k] = db.kv[k];
    await adapter.commit({ upserts, deletes, kv });
    for (const [key, d] of batch) if (dirty.get(key) === d) dirty.delete(key);
    for (const k of Object.keys(kv)) if (db.kv[k] === kv[k]) kvDirty.delete(k);
  }

  // ---------- Marcas de cambio ----------
  function stampAll(row, tbl, t) {
    row._v = row._v || {};
    for (const f of FIELDS[tbl]) row._v[f] = t;
    if (tbl !== 'wordlog') row._v.trash = t;
    if (row.data && typeof row.data === 'object') {
      row._v.data = row._v.data || {};
      for (const k of Object.keys(row.data)) row._v.data[k] = t;
    }
    row._c = row._c || t;
    row._lr = t;
  }
  /** Marca las claves de `data` que cambian al pasar de los datos de la fila a `after`. */
  function stampData(row, after, t) {
    const before = row.data || {};
    row._v = row._v || {};
    row._v.data = row._v.data || {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) stampKey(row, k, before[k], after[k], t);
    }
  }
  function stampBody(row, t) {
    const cur = row._bm || null;
    row._bm = { t, dev: device, from: cur ? (cur.dev === device ? cur.from || null : { t: cur.t, dev: cur.dev }) : null };
  }

  // ---------- Ayudas ----------
  function project(id, withDeleted = false) {
    const p = byId.project.get(id);
    if (!p || (!withDeleted && p.deleted_at)) fail(404, 'project_not_found', 'El proyecto no existe');
    return p;
  }
  function entity(id, withDeleted = false) {
    const e = byId.entity.get(id);
    if (!e || (!withDeleted && e.deleted_at)) fail(404, 'not_found', 'El elemento no existe');
    return e;
  }
  function nextSeq(pid) {
    const p = project(pid, true);
    p.seq = (p.seq || 0) + 1;
    p.updated_at = now();
    touch('project', p);
    return p.seq;
  }
  const trashDays = () => Math.max(1, Math.min(60, Number((db.kv.prefs || {}).trashDays) || 30));

  function insertEntity(pid, e, seq, keepDates = false) {
    const t = now();
    const stamp = (v) => (keepDates && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v || '') ? v : t);
    const id = e.id || newId();
    if (byId.entity.has(id) || tombIds.has(keyOf('entity', id))) fail(409, 'exists', 'Ya existe un elemento con ese identificador');
    const row = {
      id, project_id: pid, type: e.type, parent_id: e.parent_id || null, position: e.position || 0,
      name: e.name || '', status: e.status || 0, data: e.data || {}, body: e.body || '', words: e.words || 0, chars: e.chars || 0,
      created_at: stamp(e.created_at), updated_at: stamp(e.updated_at), seq, body_seq: seq, deleted_at: null, trash_root: null,
    };
    const v = tick();
    stampAll(row, 'entity', v);
    if (row.body) row._bm = { t: v, dev: device, from: null };
    add('entity', row);
    return row;
  }
  function mergedData(current, body) {
    if ('data' in body) return body.data || {};
    if (!body.data_patch && !body.data_remove && !body.data_deep) return null;
    const data = { ...(current || {}), ...(body.data_patch || {}) };
    // De estas claves solo han cambiado unos trozos: se ponen sobre lo que hay ahora, que puede
    // traer otros cambiados desde otro dispositivo.
    for (const [key, diff] of Object.entries(body.data_deep || {})) data[key] = applyTree(data[key], diff);
    for (const key of body.data_remove || []) delete data[key];
    return data;
  }
  const treeIds = (rootId, liveOnly) => {
    const ids = [rootId];
    for (let i = 0; i < ids.length; i++) {
      for (const e of db.entities) if (e.parent_id === ids[i] && !ids.includes(e.id) && !(liveOnly && e.deleted_at)) ids.push(e.id);
    }
    return ids;
  };

  /** Borra definitivamente (con lápida) unas filas, y los archivos que ya nadie use. */
  function purgeEntities(ids) {
    for (const id of ids) {
      const e = byId.entity.get(id);
      if (!e) continue;
      const trash = (e._v || {}).trash || '';
      for (const img of db.images.filter((i) => i.entity_id === id)) purgeImage(img, { trash, owner: id });
      drop('entity', id);
      bury('entity', id, e.project_id, { trash });
    }
  }
  const orphanFiles = new Set();
  function purgeImage(img, by = { trash: (img._v || {}).trash || '' }) {
    drop('image', img.id);
    bury('image', img.id, img.project_id, by);
    if (img.filename) orphanFiles.add(img.filename);
  }
  function purgeProject(pid, withTomb = true) {
    for (const e of db.entities.filter((x) => x.project_id === pid)) drop('entity', e.id);
    for (const img of db.images.filter((x) => x.project_id === pid)) { drop('image', img.id); if (img.filename) orphanFiles.add(img.filename); }
    for (const w of db.wordlog.filter((x) => x.project_id === pid)) drop('wordlog', w.id);
    for (const tomb of db.tombs.filter((x) => x.project_id === pid && x.tbl !== 'project')) {
      tombIds.delete(tomb.id);
      dirty.set(keyOf('tomb', tomb.id), { tbl: 'tomb', id: tomb.id, row: null });
    }
    db.tombs = db.tombs.filter((x) => !(x.project_id === pid && x.tbl !== 'project'));
    const p = byId.project.get(pid);
    drop('project', pid);
    if (withTomb) bury('project', pid, pid, { trash: (p && p._v && p._v.trash) || '' });
  }
  async function cleanFiles() {
    for (const name of orphanFiles) {
      if (!db.images.some((i) => i.filename === name)) {
        try { await adapter.files.remove(name); } catch (err) { /* se intentará otra vez más adelante */ }
      }
    }
    orphanFiles.clear();
  }
  function purgeExpired() {
    const cutoff = new Date(Date.now() - trashDays() * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    for (const p of db.projects.filter((x) => x.deleted_at && x.deleted_at < cutoff)) purgeProject(p.id);
    const old = db.entities.filter((e) => e.deleted_at && e.deleted_at < cutoff);
    purgeEntities(old.map((e) => e.id));
    for (const pid of new Set(old.map((e) => e.project_id))) rescueOrphans(pid);
    for (const img of db.images.filter((i) => i.deleted_at && i.deleted_at < cutoff)) purgeImage(img);
  }

  /**
   * Saca de la papelera un elemento con todo lo que se borró con él. Sus imágenes vuelven a
   * enviarse a los demás dispositivos: alguno puede haberlas borrado ya con su papelera.
   */
  function restoreTree(rootId, t, seq) {
    const ids = [];
    for (const e of db.entities) {
      if (e.id !== rootId && e.trash_root !== rootId) continue;
      if (!e.deleted_at) continue;
      Object.assign(e, { deleted_at: null, trash_root: null, seq });
      e._v.trash = t;
      e._lr = t;
      touch('entity', e);
      ids.push(e.id);
    }
    const back = new Set(ids);
    for (const img of db.images) if (back.has(img.entity_id)) { img._lr = t; touch('image', img); }
    return ids;
  }

  /**
   * Nada que no esté en la papelera puede colgar de algo que sí está, o que ya no existe: no se
   * vería en ningún sitio. Pasa cuando un dispositivo borra un capítulo mientras en otro se le
   * añade una escena. El capítulo vuelve (con lo suyo); si ya se había borrado del todo, se pone
   * uno en su lugar. `all`: también lo que cuelga de algo que no se sabe dónde está.
   */
  function rescueOrphans(pid, all = false) {
    let rescued = 0;
    for (const e of db.entities.filter((x) => x.project_id === pid && x.parent_id && !x.deleted_at)) {
      for (let child = e, hops = 0; child && child.parent_id && hops < 50; hops++) {
        let parent = byId.entity.get(child.parent_id);
        if (parent && parent.deleted_at) {
          const root = byId.entity.get(parent.trash_root) || parent;
          const t = tick();
          localMark = t; // es un cambio de aquí: hay que contárselo a los demás
          const seq = nextSeq(pid);
          rescued += restoreTree(root.id, t, seq).length;
          if (parent.deleted_at) rescued += restoreTree(parent.id, t, seq).length;
        } else if (!parent && child.type === 'scene' && (all || tombIds.has(keyOf('entity', child.parent_id)))) {
          parent = standInChapter(pid, child.parent_id);
          rescued++;
        }
        child = parent;
      }
    }
    return rescued;
  }
  /** Un capítulo vacío con el identificador de otro que ya no está. */
  function standInChapter(pid, id) {
    if (tombIds.has(keyOf('entity', id))) unbury(keyOf('entity', id));
    const last = db.entities.filter((e) => e.project_id === pid && e.type === 'chapter' && !e.parent_id && !e.deleted_at)
      .reduce((n, e) => Math.max(n, (e.position || 0) + 1), 0);
    const t = tick();
    localMark = t;
    const row = {
      id, project_id: pid, type: 'chapter', parent_id: null, position: last, name: '', status: 0, data: {}, body: '', words: 0, chars: 0,
      created_at: now(), updated_at: now(), deleted_at: null, trash_root: null,
      // Solo lleva marca de no estar en la papelera: si el capítulo de verdad aparece, sus datos valen más.
      _v: { trash: t, data: {} }, _c: t, _lr: t,
    };
    add('entity', row);
    row.seq = row.body_seq = nextSeq(pid);
    return row;
  }

  // ---------- Salidas ----------
  const strip = (r) => {
    const out = { ...r };
    for (const k of ['_v', '_bm', '_lr', '_c']) delete out[k];
    return out;
  };
  const outEntity = (e) => ({ ...strip(e.type === 'revision' ? { ...e, body: '' } : e), seq: e.seq || 0, body_seq: e.body_seq || 0, ...(e.deleted_at ? { deleted: true } : {}) });
  const outImage = (i) => ({ ...strip(i), url: i.filename ? adapter.files.url(i.filename) : i.url || '', seq: i.seq || 0, ...(i.deleted_at ? { deleted: true } : {}) });
  const outProject = (p) => ({ ...strip(p), seq: p.seq || 0, meta_seq: p.meta_seq || 0 });
  /** La dirección de la portada de un proyecto ('' si no tiene, o está en la papelera). */
  const coverUrl = (p) => {
    const img = p.data && p.data.cover ? byId.image.get(p.data.cover) : null;
    return img && !img.deleted_at ? outImage(img).url : '';
  };
  const withTotals = (p) => ({
    ...outProject(p),
    cover_url: coverUrl(p),
    words: db.entities.filter((e) => e.project_id === p.id && e.type === 'scene' && !e.deleted_at).reduce((s, e) => s + (e.words || 0), 0),
    chapters: db.entities.filter((e) => e.project_id === p.id && e.type === 'chapter' && !e.deleted_at).length,
  });

  // ---------- Rutas ----------
  async function dispatch(method, route, body, query) {
    let m;
    const is = (verb, pattern) => verb === method && (m = route.match(new RegExp('^' + pattern + '$')));
    const ID = '([a-z0-9]{6,32})';

    if (is('GET', 'settings')) return db.kv.prefs || {};
    if (is('POST', 'settings')) {
      kvSet('prefs', { ...(db.kv.prefs || {}), ...body });
      return db.kv.prefs;
    }

    // ---------- Proyectos ----------
    if (is('GET', 'projects')) {
      purgeExpired();
      return db.projects.filter((p) => !p.deleted_at).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).map(withTotals);
    }
    if (is('GET', 'trash/projects')) {
      purgeExpired();
      return { projects: db.projects.filter((p) => p.deleted_at).sort((a, b) => (a.deleted_at < b.deleted_at ? 1 : -1)).map(withTotals), days: trashDays() };
    }
    if (is('POST', 'projects')) {
      if (!body.name || !String(body.name).trim()) fail(400, 'invalid', 'El nombre es obligatorio');
      const t = now();
      const id = body.id || newId();
      if (byId.project.has(id)) fail(409, 'exists', 'Ya existe ese proyecto');
      const p = { id, name: String(body.name).trim(), author: body.author || '', language: body.language || 'es', data: body.data || {}, created_at: t, updated_at: t, seq: 0, meta_seq: 0, deleted_at: null };
      stampAll(p, 'project', tick());
      add('project', p);
      return outProject(p);
    }
    if (is('GET', `projects/${ID}`)) {
      purgeExpired();
      const p = project(m[1]);
      return {
        project: outProject(p),
        entities: db.entities.filter((e) => e.project_id === p.id && !e.deleted_at).sort((a, b) => a.position - b.position).map(outEntity),
        images: db.images.filter((i) => i.project_id === p.id && !i.deleted_at).map(outImage),
        wordlog: db.wordlog.filter((w) => w.project_id === p.id).map((w) => ({ day: w.day, start: w.start, total: w.total })),
      };
    }
    if (is('POST', `projects/${ID}`)) {
      const p = project(m[1]);
      const t = tick();
      for (const k of ['name', 'author', 'language']) if (k in body && body[k] !== p[k]) { p[k] = body[k]; p._v[k] = t; }
      const data = mergedData(p.data, body);
      if (data) {
        stampData(p, data, t);
        p.data = data;
      }
      p._lr = t;
      p.meta_seq = nextSeq(p.id);
      return outProject(p);
    }
    if (is('POST', `projects/${ID}/delete`)) {
      const p = project(m[1]);
      p.deleted_at = now();
      p._v.trash = p._lr = tick();
      touch('project', p);
      return { deleted: true };
    }
    if (is('POST', `projects/${ID}/restore`)) {
      const p = project(m[1], true);
      p.deleted_at = null;
      p._v.trash = p._lr = tick();
      touch('project', p);
      return { restored: true };
    }
    if (is('POST', `projects/${ID}/purge`)) {
      if (!project(m[1], true).deleted_at) fail(409, 'not_in_trash', 'El proyecto no está en la papelera');
      purgeProject(m[1]);
      return { purged: true };
    }
    if (is('GET', `projects/${ID}/changes`)) {
      const p = project(m[1]);
      const since = Math.max(0, Number(query.since) || 0);
      const seq = p.seq || 0;
      const out = { seq, entities: [], images: [], project: null };
      if (seq > since) {
        out.entities = db.entities.filter((e) => e.project_id === p.id && (e.seq || 0) > since).map(outEntity);
        out.images = db.images.filter((i) => i.project_id === p.id && (i.seq || 0) > since).map(outImage);
        // Lo borrado definitivamente desde otro dispositivo: se quita también de la página abierta.
        for (const tomb of db.tombs) {
          if (tomb.project_id === p.id && (tomb.seq || 0) > since && (tomb.tbl === 'entity' || tomb.tbl === 'image')) {
            (tomb.tbl === 'entity' ? out.entities : out.images).push({ id: tomb.rid, deleted: true, seq: tomb.seq });
          }
        }
        if ((p.meta_seq || 0) > since) out.project = outProject(p);
      }
      return out;
    }
    if (is('GET', `projects/${ID}/trash`)) {
      project(m[1]);
      purgeExpired();
      const entities = db.entities.filter((e) => e.project_id === m[1] && e.deleted_at && e.trash_root === e.id)
        .sort((a, b) => (a.deleted_at < b.deleted_at ? 1 : -1))
        .map((e) => {
          const parent = byId.entity.get(e.parent_id);
          return {
            id: e.id, type: e.type, name: e.name, parent_id: e.parent_id, parent_name: parent ? parent.name : null, parent_type: parent ? parent.type : null,
            deleted_at: e.deleted_at, words: e.words || 0, children: db.entities.filter((c) => c.trash_root === e.id).length - 1, data: e.data || {},
          };
        });
      const images = db.images.filter((i) => {
        if (i.project_id !== m[1] || !i.deleted_at) return false;
        const owner = byId.entity.get(i.entity_id);
        return !i.entity_id || !owner || !owner.deleted_at;
      }).map(outImage);
      return { entities, images, days: trashDays() };
    }
    if (is('POST', `projects/${ID}/trash/empty`)) {
      project(m[1]);
      purgeEntities(db.entities.filter((e) => e.project_id === m[1] && e.deleted_at).map((e) => e.id));
      rescueOrphans(m[1]);
      for (const img of db.images.filter((i) => i.project_id === m[1] && i.deleted_at)) purgeImage(img);
      return { emptied: true };
    }

    // ---------- Elementos ----------
    if (is('POST', `projects/${ID}/entities`)) {
      project(m[1]);
      return outEntity(insertEntity(m[1], body, nextSeq(m[1])));
    }
    if (is('POST', `projects/${ID}/bulk`)) {
      project(m[1]);
      const seq = nextSeq(m[1]);
      for (const e of body.entities || []) insertEntity(m[1], e, seq, !!body.keep_dates);
      return { inserted: (body.entities || []).length, seq };
    }
    if (is('POST', `projects/${ID}/reorder`)) {
      const seq = nextSeq(m[1]);
      const t = tick();
      (body.ids || []).forEach((id, index) => {
        const e = byId.entity.get(id);
        if (e && e.project_id === m[1] && e.position !== index) { e.position = index; e._v.position = t; e._lr = t; e.seq = seq; touch('entity', e); }
      });
      return { reordered: (body.ids || []).length, seq };
    }
    if (is('GET', `projects/${ID}/bodies`)) {
      const type = query.type || 'revision';
      return db.entities.filter((e) => e.project_id === m[1] && e.type === type && !e.deleted_at).map((e) => ({ id: e.id, body: e.body, body_seq: e.body_seq || 0 }));
    }
    if (is('POST', `projects/${ID}/bodies`)) {
      const ids = new Set(body.ids || []);
      return db.entities.filter((e) => e.project_id === m[1] && !e.deleted_at && ids.has(e.id)).map((e) => ({ id: e.id, body: e.body, body_seq: e.body_seq || 0 }));
    }
    if (is('POST', `projects/${ID}/wordlog`)) {
      project(m[1]);
      const t = tick();
      for (const entry of body.entries || [body]) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.day || '')) continue;
        const id = m[1] + '-' + entry.day;
        const row = byId.wordlog.get(id);
        if (row) {
          if (row.total !== (entry.total || 0)) { row.total = entry.total || 0; row._v.total = t; row._lr = t; touch('wordlog', row); }
        } else {
          const w = { id, project_id: m[1], day: entry.day, start: entry.start || 0, total: entry.total || 0 };
          stampAll(w, 'wordlog', t);
          add('wordlog', w);
        }
      }
      return { saved: true };
    }
    if (is('GET', `entities/${ID}`)) {
      const e = entity(m[1], !!query.trash);
      return { ...strip(e), seq: e.seq || 0, body_seq: e.body_seq || 0 };
    }
    if (is('POST', `entities/${ID}`)) {
      const e = entity(m[1]);
      const bodyChanged = 'body' in body && body.body !== e.body;
      if (bodyChanged && 'base_body' in body && Number(body.base_body) !== (e.body_seq || 0)) fail(409, 'conflict', 'Este texto se ha modificado desde otro dispositivo');
      const t = tick();
      for (const k of ['name', 'status', 'position', 'words', 'chars', 'parent_id']) {
        if (k in body && body[k] !== e[k]) { e[k] = body[k]; e._v[k] = t; }
      }
      if (bodyChanged) { e.body = body.body; stampBody(e, t); }
      const data = mergedData(e.data, body);
      if (data) {
        stampData(e, data, t);
        e.data = data;
      }
      e.updated_at = now();
      e._lr = t;
      const prevSeq = e.seq || 0;
      e.seq = nextSeq(e.project_id);
      if (bodyChanged) e.body_seq = e.seq;
      touch('entity', e);
      // `prev_seq`: el número que tenía; si no es el que conoce quien guarda, hay cambios que no ha visto.
      return { id: e.id, updated: true, seq: e.seq, prev_seq: prevSeq, body_seq: e.body_seq || 0 };
    }
    if (is('POST', `entities/${ID}/delete`)) {
      const root = entity(m[1]);
      const ids = treeIds(root.id, true);
      const seq = nextSeq(root.project_id);
      const at = now();
      const t = tick();
      for (const id of ids) {
        const e = byId.entity.get(id);
        if (e && !e.deleted_at) { Object.assign(e, { deleted_at: at, trash_root: root.id, seq }); e._v.trash = t; e._lr = t; touch('entity', e); }
      }
      return { deleted: ids, seq };
    }
    if (is('POST', `entities/${ID}/restore`)) {
      const row = entity(m[1], true);
      if (!row.deleted_at) return { restored: [] };
      const root = entity(row.trash_root || row.id, true);
      const t = tick();
      if (root.parent_id) {
        const parent = byId.entity.get(root.parent_id);
        if (parent && parent.deleted_at) fail(409, 'parent_in_trash', 'Restaura antes el elemento que lo contiene');
        if (!parent) { root.parent_id = null; root._v.parent_id = t; }
      }
      const seq = nextSeq(root.project_id);
      return { restored: restoreTree(root.id, t, seq), seq };
    }
    if (is('POST', `entities/${ID}/purge`)) {
      const root = entity(m[1], true);
      if (!root.deleted_at) fail(409, 'not_in_trash', 'El elemento no está en la papelera');
      purgeEntities(treeIds(m[1], false).filter((id) => byId.entity.get(id).deleted_at));
      rescueOrphans(root.project_id);
      return { purged: true };
    }

    // ---------- Imágenes y documentos ----------
    if (is('POST', `projects/${ID}/images`)) {
      project(m[1]);
      const file = body.get('file');
      const ext = file && FILE_TYPES[file.type];
      if (!ext) fail(400, 'image_type', 'Formato no admitido (usa JPG, PNG, GIF, WebP, SVG o PDF)');
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Nombre por contenido: el mismo archivo se guarda una sola vez.
      const filename = `creabel_${md5(bytes)}.${ext}`;
      if (!(await adapter.files.has(filename))) await adapter.files.save(filename, bytes);
      const id = body.get('id') || newId();
      if (byId.image.has(id)) fail(409, 'exists', 'Ya existe ese archivo');
      // El recurso se llama como su archivo (creabel_<md5>.<ext>), no como se llamaba al subirlo.
      const img = {
        id, project_id: m[1], entity_id: body.get('entity_id') || null, name: filename, mime: file.type, size: bytes.length,
        position: db.images.filter((i) => i.project_id === m[1]).length, filename, created_at: now(), seq: nextSeq(m[1]), deleted_at: null,
      };
      stampAll(img, 'image', tick());
      add('image', img);
      return outImage(img);
    }
    const image = (id) => byId.image.get(id) || fail(404, 'not_found', 'La imagen no existe');
    if (is('POST', `images/${ID}/delete`) || is('POST', `images/${ID}/restore`)) {
      const img = image(m[1]);
      img.deleted_at = route.endsWith('/delete') ? now() : null;
      img._v.trash = img._lr = tick();
      img.seq = nextSeq(img.project_id);
      touch('image', img);
      return route.endsWith('/delete') ? { deleted: true } : { restored: true };
    }
    if (is('POST', `images/${ID}/purge`)) {
      const img = image(m[1]);
      if (!img.deleted_at) fail(409, 'not_in_trash', 'El archivo no está en la papelera');
      purgeImage(img);
      return { purged: true };
    }
    fail(404, 'route_not_found', 'Ruta no encontrada: ' + method + ' ' + route);
    return undefined;
  }

  // Las peticiones se atienden de una en una (también las de la sincronización).
  function serial(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  async function handle(method, route, body, query) {
    return serial(async () => {
      await ready;
      const input = typeof FormData !== 'undefined' && body instanceof FormData ? body : clone(body || {});
      let out;
      born = [];
      try {
        out = await dispatch(method, route, input, query || {});
      } catch (err) {
        // Lo que se hubiera cambiado a medias se guarda igual: el estado en memoria manda.
        try { await commit(); } catch (e) { console.error(e); }
        throw err;
      }
      if (method === 'POST' && route !== 'settings') localMark = clock + '-' + device;
      try {
        await commit();
      } catch (err) {
        // A quien lo ha pedido se le va a decir que no se ha creado: no puede quedar aquí, a la
        // vista hasta que se cierre la aplicación. Los cambios en lo que ya existía sí se
        // conservan: se guardan con lo siguiente.
        for (const { tbl, id } of born) {
          const row = byId[tbl].get(id);
          if (tbl === 'image' && row && row.filename) orphanFiles.add(row.filename);
          if (row) drop(tbl, id);
        }
        throw err;
      }
      if (orphanFiles.size) await cleanFiles();
      if (method === 'POST' && route !== 'settings') emit({ type: 'local', route });
      return clone(out);
    });
  }

  // ---------- Sincronización: lo que necesita sync.js ----------

  const strippedForSync = (row) => {
    const out = { ...row };
    for (const k of LOCAL_ONLY) delete out[k];
    return out;
  };

  /** Lo cambiado en un proyecto desde la marca local `since` ('' = todo). */
  function collect(pid, since = '') {
    const after = (r) => (r._lr || '') > since;
    const p = byId.project.get(pid);
    const pack = {
      project: p && after(p) ? strippedForSync(p) : null,
      entities: db.entities.filter((e) => e.project_id === pid && after(e)).map(strippedForSync),
      images: db.images.filter((i) => i.project_id === pid && after(i)).map(strippedForSync),
      wordlog: db.wordlog.filter((w) => w.project_id === pid && after(w)).map(strippedForSync),
      tombs: db.tombs.filter((x) => x.project_id === pid && after(x)).map(strippedForSync),
    };
    const mark = clock + '-' + device;
    const files = [...new Set(pack.images.map((i) => i.filename).filter(Boolean))];
    const count = (pack.project ? 1 : 0) + pack.entities.length + pack.images.length + pack.wordlog.length + pack.tombs.length;
    // `local`: la marca del último cambio hecho aquí que va en el paquete. Se da con él porque
    // mientras se envía se puede seguir escribiendo.
    return { pack, files, count, mark, local: localMark };
  }

  /** Une lo recibido de otro dispositivo. Devuelve { changed, files: [archivos que faltan] }. */
  function merge(pid, pack) {
    let changed = 0;
    copies = 0;
    const touched = new Set();
    const seqFor = () => (byId.project.has(pid) ? nextSeq(pid) : 0);
    const note = (tbl, row) => { row._lr = tick(); touch(tbl, row); touched.add(row); changed++; };
    const buried = pack.tombs || [];
    const kept = survivors(buried);
    for (const tomb of buried) {
      observe(tomb.t);
      if (tombIds.has(tomb.id)) continue;
      if (kept.has(tomb.id)) { keepAlive(tomb); changed++; continue; }
      const stone = { ...tomb, _lr: tick() };
      tombIds.set(stone.id, stone);
      db.tombs.push(stone);
      if (tomb.tbl === 'project') { purgeProject(tomb.rid, false); }
      else if (byId[tomb.tbl] && byId[tomb.tbl].has(tomb.rid)) {
        const row = byId[tomb.tbl].get(tomb.rid);
        drop(tomb.tbl, tomb.rid);
        if (tomb.tbl === 'image' && row.filename) orphanFiles.add(row.filename);
      }
      stone.seq = seqFor();
      dirty.set(keyOf('tomb', stone.id), { tbl: 'tomb', id: stone.id, pid: stone.project_id, row: stone });
      changed++;
    }
    if (tombIds.has(keyOf('project', pid))) {
      // Borrado aquí del todo, pero restaurado después en otro dispositivo: vuelve.
      if (!pack.project || !outlives(pack.project, tombIds.get(keyOf('project', pid)))) return { changed, files: [] };
      unbury(keyOf('project', pid));
    }
    if (pack.project) {
      const R = pack.project;
      let L = byId.project.get(pid);
      if (!L) {
        L = { ...clone(R), seq: 0, meta_seq: 0, updated_at: now() };
        for (const s of Object.values(L._v || {})) if (typeof s === 'string') observe(s);
        add('project', L);
        note('project', L);
        L.meta_seq = nextSeq(pid);
      } else if (mergeFields(L, R, 'project')) {
        note('project', L);
        L.meta_seq = nextSeq(pid);
      }
    }
    // Aún no ha llegado el proyecto: no se junta nada (se reintentará con este mismo paquete).
    if (!byId.project.has(pid)) return { changed, files: [], missingProject: true };
    for (const tbl of ['entity', 'image', 'wordlog']) {
      const list = pack[tbl === 'entity' ? 'entities' : tbl === 'image' ? 'images' : 'wordlog'] || [];
      for (const R of list) {
        const stone = tombIds.get(keyOf(tbl, R.id));
        if (stone) {
          if (!outlives(R, stone)) continue;
          unbury(stone.id);
        }
        let L = byId[tbl].get(R.id);
        if (!L) {
          L = { ...clone(R), project_id: pid };
          for (const s of Object.values(L._v || {})) if (typeof s === 'string') observe(s);
          if (L._bm) observe(L._bm.t);
          add(tbl, L);
          note(tbl, L);
          L.seq = seqFor();
          if (tbl === 'entity') L.body_seq = L.seq;
          continue;
        }
        const before = tbl === 'entity' ? L.body : null;
        if (mergeFields(L, R, tbl)) {
          note(tbl, L);
          L.seq = seqFor();
          if (tbl === 'entity' && L.body !== before) L.body_seq = L.seq;
        }
      }
    }
    changed += rescueOrphans(pid);
    const files = [...new Set(db.images.filter((i) => i.project_id === pid && touched.has(i) && i.filename).map((i) => i.filename))];
    // Una copia «en conflicto» también es un cambio, aunque gane el texto de aquí.
    return { changed: changed + copies, files };
  }

  /**
   * ¿Es esta fila posterior al borrado definitivo que cuenta la lápida? Lo es si pasó por la
   * papelera (para salir de ella) después de cuando se borró. Las lápidas de versiones anteriores
   * no llevan la marca: valen siempre.
   */
  function outlives(row, tomb) {
    if (!tomb.trash) return false;
    if (tomb.owner) {
      const owner = byId.entity.get(tomb.owner);
      return !!owner && ((owner._v || {}).trash || '') > tomb.trash;
    }
    return ((row._v || {}).trash || '') > tomb.trash;
  }

  /**
   * De las lápidas recibidas, las que aquí no valen: las de algo restaurado después y las de lo que
   * tiene dentro algo que quien lo borró no conocía (una escena nueva en un capítulo borrado).
   */
  function survivors(tombs) {
    const out = new Set();
    const doomed = new Map(); // id del elemento -> su lápida
    for (const tomb of tombs) {
      const row = byId[tomb.tbl] && byId[tomb.tbl].get(tomb.rid);
      if (!row) continue;
      if (outlives(row, tomb)) out.add(tomb.id);
      else if (tomb.tbl === 'entity' && tomb.trash) doomed.set(row.id, tomb);
    }
    if (doomed.size) {
      for (const e of db.entities) {
        if (e.deleted_at || doomed.has(e.id)) continue;
        for (let id = e.parent_id, hops = 0; id && hops < 50; hops++) {
          const tomb = doomed.get(id);
          if (tomb) { out.add(tomb.id); doomed.delete(id); }
          id = (byId.entity.get(id) || {}).parent_id;
        }
      }
    }
    for (const tomb of tombs) {
      if (tomb.owner && !out.has(tomb.id) && out.has(keyOf('entity', tomb.owner))) out.add(tomb.id);
    }
    return out;
  }

  /** Conserva lo que otro dispositivo ha borrado del todo, y se lo vuelve a enviar a todos. */
  function keepAlive(tomb) {
    const row = byId[tomb.tbl].get(tomb.rid);
    const t = tick();
    localMark = t;
    const again = (tbl, r) => { r._lr = t; touch(tbl, r); };
    if (tomb.tbl === 'project') {
      again('project', row);
      for (const [tbl, list] of [['entity', db.entities], ['image', db.images], ['wordlog', db.wordlog]]) {
        for (const r of list) if (r.project_id === row.id) again(tbl, r);
      }
      return;
    }
    // Con una marca posterior a la de la lápida, para que donde se borró lo vuelvan a aceptar.
    if (!tomb.owner && !outlives(row, tomb)) row._v.trash = t;
    again(tomb.tbl, row);
  }

  /** Junta campo a campo una fila recibida (R) con la propia (L). Devuelve si cambió algo. */
  function mergeFields(L, R, tbl) {
    let changed = false;
    L._v = L._v || {};
    const rv = R._v || {};
    for (const f of FIELDS[tbl]) {
      if ((rv[f] || '') > (L._v[f] || '')) { L[f] = R[f]; L._v[f] = rv[f]; observe(rv[f]); changed = true; }
    }
    if (tbl !== 'wordlog' && (rv.trash || '') > (L._v.trash || '')) {
      L.deleted_at = R.deleted_at || null;
      if (tbl === 'entity') L.trash_root = R.trash_root || null;
      L._v.trash = rv.trash;
      observe(rv.trash);
      changed = true;
    }
    if (rv.data) {
      L._v.data = L._v.data || {};
      L.data = L.data || {};
      for (const [k, t] of Object.entries(rv.data)) {
        if (R.data && L._v.data[k] && sameTree(L.data[k], R.data[k])) {
          if (mergeKey(L, R, k)) { observe(L._v.data[k]); changed = true; }
        } else if ((t || '') > (L._v.data[k] || '')) {
          if (R.data && k in R.data) L.data[k] = clone(R.data[k]);
          else delete L.data[k];
          L._v.data[k] = t;
          if (rv.sub && rv.sub[k]) L._v.sub = { ...(L._v.sub || {}), [k]: clone(rv.sub[k]) };
          else if (L._v.sub) delete L._v.sub[k];
          observe(t);
          changed = true;
        }
      }
    }
    if (tbl === 'entity' && mergeBody(L, R)) changed = true;
    return changed;
  }

  // ¿La versión a se escribió sobre la b (o sobre una posterior de la misma cadena)?
  const descends = (a, b) => (a.dev === b.dev ? a.t > b.t : !!(a.from && (a.from.t === b.t || (a.from.dev === b.dev && a.from.t >= b.t))));

  function mergeBody(L, R) {
    const rb = R._bm;
    const lb = L._bm;
    if (!rb) return false;
    observe(rb.t);
    if (!lb) {
      if (L.body && L.body !== R.body) conflictCopy(L, L.body, { t: L._c || '', dev: '' });
      L.body = R.body; L._bm = clone(rb);
      return true;
    }
    if (rb.t === lb.t) return false;
    if (descends(rb, lb)) { L.body = R.body; L._bm = clone(rb); return true; }
    if (descends(lb, rb)) return false;
    // Escritos a la vez sin verse: se queda el más reciente y el otro se guarda aparte.
    if (L.body === R.body) { if (rb.t > lb.t) L._bm = clone(rb); return rb.t > lb.t; }
    if (rb.t > lb.t) {
      conflictCopy(L, L.body, lb);
      L.body = R.body; L._bm = clone(rb);
      return true;
    }
    conflictCopy(L, R.body, rb);
    return false;
  }

  /**
   * Guarda un texto que ha perdido en un conflicto: como otra revisión de la misma escena o, si
   * es el texto de una ficha, como una nota enlazada con ella. El identificador sale del texto
   * perdedor, así que todos los dispositivos crean la misma copia (y no se duplica).
   */
  function conflictCopy(L, text, version) {
    if (!text) return;
    const id = 'cf' + md5(L.id + '|' + (version.t || 'x')).slice(0, 22);
    if (byId.entity.has(id) || tombIds.has(keyOf('entity', id))) return;
    const t = version.t || tick();
    const when = stampDate(t);
    const isRevision = L.type === 'revision';
    const row = {
      id, project_id: L.project_id, type: isRevision ? 'revision' : 'note', parent_id: isRevision ? L.parent_id : null,
      position: isRevision ? 100000 : 0,
      // En el idioma de la interfaz de quien la crea (la copia viaja a los demás tal cual).
      name: isRevision ? `${translate('sync.conflictRevision')}${when ? ' · ' + when : ''}` : `${translate('sync.conflictNote', { name: L.name || '' })}${when ? ' (' + when + ')' : ''}`,
      status: 0, data: isRevision ? { conflictOf: L.id } : { links: [L.id], tags: [translate('sync.conflictTag')] }, body: text,
      words: isRevision ? L.words || 0 : 0, chars: isRevision ? L.chars || 0 : 0,
      // La copia de una escena que está en la papelera va con ella.
      created_at: now(), updated_at: now(), deleted_at: (isRevision && L.deleted_at) || null, trash_root: (isRevision && L.trash_root) || null,
    };
    stampAll(row, 'entity', t);
    if (row.deleted_at) row._v.trash = (L._v && L._v.trash) || t;
    row._bm = { t, dev: version.dev || '', from: null };
    row._lr = tick();
    add('entity', row);
    row.seq = byId.project.has(L.project_id) ? nextSeq(L.project_id) : 0;
    row.body_seq = row.seq;
    copies++;
  }

  /** Une un paquete recibido y lo guarda. */
  async function syncMerge(pid, pack) {
    return serial(async () => {
      await ready;
      const result = merge(pid, pack);
      await commit();
      if (orphanFiles.size) await cleanFiles();
      if (result.changed) emit({ type: 'remote', pid });
      return result;
    });
  }

  async function syncCollect(pid, since) {
    return serial(async () => { await ready; return collect(pid, since); });
  }

  /** Resumen de un proyecto para info.json (lo que ven otros dispositivos antes de descargarlo). */
  function projectInfo(pid) {
    const p = byId.project.get(pid);
    if (!p) return null;
    const t = withTotals(p);
    return { id: p.id, name: p.name, author: p.author, words: t.words, chapters: t.chapters, updated: clock + '-' + device, deleted: !!p.deleted_at };
  }

  function emit(evt) { for (const fn of listeners) { try { fn(evt); } catch (err) { console.error(err); } } }

  // ---------- Carga ----------
  const ready = (async () => {
    const loaded = await adapter.load();
    Object.assign(db.kv, loaded.kv || {});
    clock = db.kv.clock || '';
    device = fixedDevice || db.kv.device || newId(8);
    if (db.kv.device !== device) kvSet('device', device);
    for (const { tbl, json } of loaded.rows || []) {
      let row;
      try { row = JSON.parse(json); } catch (err) { continue; }
      if (tbl === 'tomb') { tombIds.set(row.id, row); db.tombs.push(row); continue; }
      if (!tables[tbl]) continue;
      tables[tbl].push(row);
      byId[tbl].set(row.id, row);
    }
    // Si la aplicación se cerró a mitad de un guardado, puede quedar algo borrado con su lápida ya
    // puesta: se termina de borrar.
    for (const tomb of db.tombs) if (byId[tomb.tbl] && tomb.tbl !== 'project' && byId[tomb.tbl].has(tomb.rid)) drop(tomb.tbl, tomb.rid);
    db.entities.sort((a, b) => (a.position || 0) - (b.position || 0));
    // Datos de la versión preliminar (o del modo de prueba anterior), si los hay y esto está vacío.
    let imported = false;
    if (!db.projects.length && !db.kv.legacyImported && adapter.legacy) {
      const old = await adapter.legacy();
      if (old && Array.isArray(old.projects)) { await importLegacy(old); imported = true; }
    }
    renameResources();
    for (const p of [...db.projects]) if (!p.deleted_at) rescueOrphans(p.id, true);
    await commit();
    if (imported && adapter.legacyDone) adapter.legacyDone();
  })();

  /**
   * Cada recurso (imagen o documento) se llama como su archivo: creabel_<md5>.<ext>. Los que
   * se subieron antes con su nombre original lo cambian una vez (y el cambio viaja a los demás
   * dispositivos al sincronizar).
   */
  function renameResources() {
    for (const img of db.images) {
      if (!img.filename || img.name === img.filename || !byId.project.has(img.project_id)) continue;
      img.name = img.filename;
      img._v = img._v || {};
      img._v.name = img._lr = tick();
      img.seq = nextSeq(img.project_id);
      touch('image', img);
    }
  }

  /** Pasa los datos del formato anterior (todo en un objeto, imágenes como data: URL). */
  async function importLegacy(old) {
    const t = tick();
    if (old.prefs) kvSet('prefs', old.prefs);
    for (const p of old.projects || []) {
      const row = { ...p };
      stampAll(row, 'project', t);
      add('project', row);
    }
    for (const e of old.entities || []) {
      const row = { ...e };
      stampAll(row, 'entity', t);
      if (row.body) row._bm = { t, dev: device, from: null };
      add('entity', row);
    }
    for (const w of old.wordlog || []) {
      const row = { ...w, id: w.project_id + '-' + w.day };
      stampAll(row, 'wordlog', t);
      add('wordlog', row);
    }
    for (const img of old.images || []) {
      const row = { ...img };
      if (typeof img.url === 'string' && img.url.startsWith('data:')) {
        try {
          const bytes = new Uint8Array(await (await fetch(img.url)).arrayBuffer());
          const ext = FILE_TYPES[img.mime] || 'bin';
          row.filename = `creabel_${md5(bytes)}.${ext}`;
          if (!(await adapter.files.has(row.filename))) await adapter.files.save(row.filename, bytes);
          row.size = bytes.length;
        } catch (err) { console.error(err); }
      }
      delete row.url;
      stampAll(row, 'image', t);
      add('image', row);
    }
    kvSet('legacyImported', now());
  }

  return {
    ready,
    get device() { return device; },
    /** Marca del último cambio hecho en este dispositivo (para no reenviar lo recibido). */
    localMark: () => localMark,
    /** Marca actual del reloj (todo lo cambiado hasta ahora es ≤ que ella). */
    mark: () => clock + '-' + device,
    handle,
    syncCollect,
    syncMerge,
    projectInfo,
    /** Proyectos de este dispositivo: [{ id, name, deleted }]. */
    projects: () => db.projects.map((p) => ({ id: p.id, name: p.name, deleted: !!p.deleted_at })),
    /** Identificadores de los proyectos borrados definitivamente aquí (o recibidos así). */
    buriedProjects: () => db.tombs.filter((x) => x.tbl === 'project').map((x) => x.rid),
    kvGet: (k) => clone(db.kv[k]),
    kvSet: async (k, v) => serial(async () => { kvSet(k, v); await commit(); }),
    files: adapter.files,
    /** Archivos que usa un proyecto: [{ name, size }] (el tamaño, si se conoce). */
    projectFiles: (pid) => {
      const out = new Map();
      for (const i of db.images) if (i.project_id === pid && !i.deleted_at && i.filename) out.set(i.filename, i.size || 0);
      return [...out].map(([name, size]) => ({ name, size }));
    },
    imageBlob: async (img) => {
      const row = byId.image.get(img.id);
      if (!row || !row.filename) throw new Error('missing');
      const bytes = await adapter.files.read(row.filename);
      return new Blob([bytes], { type: row.mime || '' });
    },
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    // Solo para pruebas: el estado en memoria.
    _db: db,
  };
}
