// Reglas del dominio: estructura de la novela, tipos de elementos y consultas derivadas.
import { store } from './store.js';
import { linksIn } from './links.js';
import { t, tn, tr } from './i18n.js';
import { htmlToText, formatNumber } from './text.js';
import { spanBetween } from './timespan.js';
import { traitKey } from './traits.js';

/** Preguntas de la entrevista de una sección: las de serie más las personalizadas del proyecto. */
export function questionsFor(key) {
  const builtin = (tr('questions.' + key) || []).map((text, i) => ({ k: 'q' + i, text }));
  const custom = ((store.project.data.customQuestions || {})[key] || []).map((q) => ({ k: 'c_' + q.id, text: q.text, custom: true, id: q.id }));
  return [...builtin, ...custom];
}

export const ARCH_KEYS = ['premise', 'fabula', 'setting', 'globalnotes'];

export const CHARACTER_SECTIONS = [
  { key: 'personal', interview: true },
  { key: 'physical', interview: true },
  { key: 'behavior', interview: true },
  { key: 'psychology', interview: true },
  { key: 'ideas', interview: true },
  { key: 'sociology', interview: true },
  { key: 'lifebefore', interview: false },
  { key: 'conflict', interview: false },
  { key: 'evolution', interview: false },
];

export const POV_TYPES = ['first_major', 'first_minor', 'second', 'third_limited', 'third_omniscient', 'third_objective'];
export const POV_WITH_CHARACTER = new Set(['first_major', 'first_minor', 'third_limited']);

/**
 * Tipos de ficha y qué se puede hacer con cada uno. Quien necesite «los tipos que…» los pide aquí
 * (kindsFor), en vez de llevar su propia lista. Además de lo que se ve:
 *  - sceneField: el campo de la escena en el que se marca;
 *  - status: lleva estado (por hacer, en curso, terminado);
 *  - relations: se apuntan en ella relaciones con otras (ver relations.js);
 *  - states: se apunta cómo cambia de una escena a otra (ver continuity.js);
 *  - code: lleva identificador visible («P-003»); io: se exporta e importa en hojas de cálculo;
 *  - noteLink: se le enlazan notas; refLink: se le vincula documentación. Su ficha enseña el panel
 *    y el selector tiene que ofrecerlo.
 */
export const ENTITY_TYPES = {
  character: { route: 'characters', icon: 'user', images: true, events: true, sceneField: 'characters', aliases: true, role: true, status: true, noteLink: true, refLink: true, relations: true, states: true, code: true, io: true },
  location: { route: 'locations', icon: 'pin', fields: ['nation', 'state', 'city'], images: true, events: true, sceneField: 'locations', aliases: true, questions: true, status: true, noteLink: true, refLink: true, relations: true, states: true, code: true, io: true },
  object: { route: 'objects', icon: 'box', images: true, events: true, sceneField: 'objects', aliases: true, role: true, status: true, noteLink: true, refLink: true, relations: true, states: true, code: true, io: true },
  group: { route: 'groups', icon: 'group', color: true, members: true, images: true, events: true, sceneField: 'groups', aliases: true, noteLink: true, refLink: true, relations: true, states: true, code: true, io: true },
  // Fichas de los tipos que define el usuario (naves, tecnologías…): todas en una página.
  custom: { route: 'custom', icon: 'grid', images: true, sceneField: 'custom', status: true, noteLink: true, refLink: true, relations: true, states: true, code: true, io: true },
  strand: { route: 'strands', listRoute: 'architecture', icon: 'layers', sceneField: 'strands', status: true, noteLink: true, refLink: true, io: true },
  note: { route: 'notes', icon: 'note', images: true, refLink: true, io: true },
  term: { route: 'dictionary', icon: 'dictionary', aliases: true, alphabetical: true, refLink: true, io: true },
  reference: { route: 'library', icon: 'paperclip', status: true },
  mindmap: { route: 'relationships', icon: 'share' },
  // Planos con chinchetas; se listan dentro de Lugares.
  plan: { route: 'plans', listRoute: 'locations', icon: 'map', status: true },
};

/** Los tipos de ficha que tienen algo: kindsFor('noteLink'). */
export const kindsFor = (what) => Object.keys(ENTITY_TYPES).filter((type) => ENTITY_TYPES[type][what]);
export const hasStatus = (type) => !!(ENTITY_TYPES[type] || {}).status;
/** El campo de la escena en el que se marca un tipo de ficha ('' si no se marca). */
export const sceneField = (type) => (ENTITY_TYPES[type] || {}).sceneField || '';

/** Nombre del grupo de una ficha en los selectores: el de su tipo (o, en una propia, el que le puso el usuario). */
export function kindGroup(e) {
  return e.type === 'custom' ? (customType(e) || {}).name || t('custom.plural') : t(e.type + '.plural');
}

// ---------- Fichas propias ----------
// Los tipos los define el usuario y se guardan en los datos del proyecto
// (data.customTypes: [{ id, name, icon, fields: [{ id, label }] }]). Cada ficha es un elemento
// de tipo «custom» con data.kind (su tipo) y data.values ({ idDeCampo: texto }).

export const CUSTOM_ICONS = ['grid', 'box', 'key', 'globe', 'server', 'feather', 'flag', 'layers', 'map', 'target', 'lock', 'book', 'users', 'activity'];

export function customTypes() {
  const list = store.project && store.project.data ? store.project.data.customTypes : null;
  return Array.isArray(list) ? list : [];
}

/** El tipo de una ficha propia, o null si se ha borrado. */
export function customType(e) {
  return customTypes().find((ct) => ct.id === (e && e.data.kind)) || null;
}

/** Línea de detalle de una ficha propia: su tipo y el primer campo que tenga relleno. */
export function customSummary(e) {
  const ct = customType(e);
  if (!ct) return '';
  const first = (ct.fields || []).map((f) => (e.data.values || {})[f.id]).find((v) => v && String(v).trim());
  return [ct.name, first].filter(Boolean).join(' · ');
}

/** Clasificación de las tramas: cuánto pesan en la novela y de qué tipo son. Ambas son opcionales. */
export const STRAND_LEVELS = ['main', 'secondary', 'background'];
export const STRAND_KINDS = ['external', 'internal', 'relationship', 'mystery', 'theme'];
export const strandLevel = (e) => (STRAND_LEVELS.includes(e.data.level) ? e.data.level : '');
export const strandKind = (e) => (STRAND_KINDS.includes(e.data.kind) ? e.data.kind : '');
/** «Trama principal · Arco de personaje», o cadena vacía si no está clasificada. */
export function strandSummary(e) {
  return [strandLevel(e) && t('strand.level.' + strandLevel(e)), strandKind(e) && t('strand.kindShort.' + strandKind(e))].filter(Boolean).join(' · ');
}

// Cada trama tiene un color para reconocerla de un vistazo (tablero, capítulos, arquitectura):
// se reparten por su orden en la lista; doce antes de repetirse.
const STRAND_COLORS = ['#c0504d', '#4a7fb8', '#5a9a5a', '#d08a3c', '#8a67b0', '#3d9a96', '#c2a52e', '#b0608f', '#7d8a93', '#8c6d46', '#6f8f3a', '#4f6fa8'];
export function strandColor(strand) {
  const id = strand && strand.id ? strand.id : strand;
  return STRAND_COLORS[Math.max(0, store.list('strand').findIndex((s) => s.id === id)) % STRAND_COLORS.length];
}

/** Color de un lugar para sus marcas (los cuadros de las escenas de un capítulo): fijo según su puesto en la lista. */
export function locationColor(loc) {
  const id = loc && loc.id ? loc.id : loc;
  return STRAND_COLORS[Math.max(0, store.list('location').findIndex((l) => l.id === id)) % STRAND_COLORS.length];
}

/** Nombre corto de una trama, para una marca: lo que va antes de los dos puntos, o el principio. */
export function strandShort(strand) {
  const name = displayName(strand);
  const head = name.split(/\s*[:—–]\s+|:\s*/)[0].trim() || name;
  return head.length > 26 ? head.slice(0, 25).trimEnd() + '…' : head;
}

// El idioma en que está escrita la novela (corrector, voces de lectura, rasgos…). No lleva
// variantes regionales: el español es el mismo idioma en España y en Latinoamérica.
export const PROJECT_LANGUAGES = [
  ['es', 'Español'], ['en', 'English'], ['ca', 'Català'], ['gl', 'Galego'], ['eu', 'Euskara'],
  ['fr', 'Français'], ['de', 'Deutsch'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'],
  ['pl', 'Polski'], ['cs', 'Čeština'], ['sl', 'Slovenščina'], ['sr', 'Srpski'], ['hu', 'Magyar'],
  ['tr', 'Türkçe'], ['ru', 'Русский'], ['uk', 'Українська'],
];

/** El idioma de novela que corresponde a un idioma de la interfaz (es-419 → es, pt-BR → pt…). */
export function projectLangFor(uiLang) {
  const code = String(uiLang || 'es').split('-')[0];
  return PROJECT_LANGUAGES.some(([c]) => c === code) ? code : 'es';
}

export function displayName(e) {
  return (e && e.name && e.name.trim()) || t('common.untitled');
}

export function archItem(key) {
  return store.list('architecture').find((e) => e.data.key === key) || null;
}

/** Crea las fichas de arquitectura que falten (premisa, fábula, ambientación, notas). */
export async function ensureArchitecture() {
  for (let i = 0; i < ARCH_KEYS.length; i++) {
    if (!archItem(ARCH_KEYS[i])) {
      await store.create('architecture', { name: ARCH_KEYS[i], position: i, data: { key: ARCH_KEYS[i] } });
    }
  }
}

export function chapterKind(c) {
  return c.data.kind || 'chapter';
}

/** Capítulos en orden de lectura: prólogo, partes con sus capítulos, capítulos sueltos, epílogo. */
export function chaptersOrdered() {
  const all = store.list('chapter');
  const parts = store.list('part');
  const normal = all.filter((c) => chapterKind(c) === 'chapter');
  const out = all.filter((c) => chapterKind(c) === 'prologue');
  for (const p of parts) out.push(...normal.filter((c) => c.parent_id === p.id));
  out.push(...normal.filter((c) => !c.parent_id || !store.get(c.parent_id)));
  out.push(...all.filter((c) => chapterKind(c) === 'epilogue'));
  return out;
}

/**
 * Saca de una parte sus capítulos (al borrarla): pasan a «sin parte», detrás de los que ya estaban
 * sueltos. Cada grupo se numera desde cero, así que sin darles una posición nueva se mezclarían.
 */
export async function releaseChapters(partId) {
  const loose = store.list('chapter').filter((c) => chapterKind(c) === 'chapter' && c.parent_id !== partId && (!c.parent_id || !store.get(c.parent_id)));
  let position = loose.length ? loose[loose.length - 1].position + 1 : 0;
  for (const c of store.list('chapter', partId)) await store.update(c.id, { parent_id: null, position: position++ });
}

/** Map idCapítulo -> número (solo capítulos normales). */
export function chapterNumbers() {
  const map = new Map();
  let n = 0;
  for (const c of chaptersOrdered()) if (chapterKind(c) === 'chapter') map.set(c.id, ++n);
  return map;
}

export function chapterLabel(c, numbers) {
  const kind = chapterKind(c);
  if (kind === 'prologue') return c.name || t('chapters.prologue');
  if (kind === 'epilogue') return c.name || t('chapters.epilogue');
  const n = (numbers || chapterNumbers()).get(c.id);
  return `${n}. ${displayName(c)}`;
}

export function scenesOf(chapterId) {
  return store.list('scene', chapterId);
}

export function allScenesOrdered() {
  return chaptersOrdered().flatMap((c) => scenesOf(c.id));
}

export function chapterWords(c) {
  return scenesOf(c.id).reduce((sum, s) => sum + (s.words || 0), 0);
}

/** Estado de un capítulo, derivado del de sus escenas. */
export function chapterStatus(c) {
  const scenes = scenesOf(c.id);
  if (!scenes.length) return 0;
  if (scenes.every((s) => s.status === 2)) return 2;
  if (scenes.every((s) => s.status === 0)) return 0;
  return 1;
}

// ---------- Lugares dentro de lugares ----------
// Un lugar puede estar dentro de otro (data.parentId): la sala, en la cubierta; la cubierta,
// en la nave. Lo que ocurre en un lugar ocurre también en los que lo contienen.

/** El lugar que contiene a este, si lo hay y sigue existiendo. */
export function locationParent(loc) {
  const parent = loc && loc.data.parentId ? store.get(loc.data.parentId) : null;
  return parent && parent.type === 'location' && parent.id !== loc.id ? parent : null;
}

/** Los lugares que contienen a este, del más cercano al más lejano. */
export function locationAncestors(loc) {
  const out = [];
  const seen = new Set([loc.id]);
  for (let cur = locationParent(loc); cur && !seen.has(cur.id); cur = locationParent(cur)) {
    out.push(cur);
    seen.add(cur.id);
  }
  return out;
}

/** Los lugares que están directamente dentro de este. */
export function locationChildren(loc) {
  return store.list('location').filter((l) => locationParent(l) === loc);
}

/** Todo lo que hay dentro de un lugar, a cualquier profundidad. */
export function locationDescendants(loc) {
  return store.list('location').filter((l) => l !== loc && locationAncestors(l).includes(loc));
}

/** Dónde está un lugar: los lugares que lo contienen y la ciudad, región y país (suyos o heredados). */
export function locationDetail(loc) {
  if (!loc) return '';
  const chain = [loc, ...locationAncestors(loc)];
  const filled = (l) => [l.data.city, l.data.state, l.data.nation].filter((x) => x && String(x).trim());
  const place = chain.map(filled).find((parts) => parts.length) || [];
  return [...chain.slice(1).map((l) => displayName(l)), ...place].join(', ');
}

export function locationLabel(loc) {
  if (!loc) return '';
  return [loc.name && loc.name.trim(), locationDetail(loc)].filter(Boolean).join(', ') || t('common.untitled');
}

export function entityLabel(e) {
  if (!e) return '';
  return e.type === 'location' ? locationLabel(e) : displayName(e);
}

// Qué hay escrito por el usuario en los datos de un elemento. Lo demás son valores internos
// (identificadores, fechas, «main», «free», «reader», colores…), que no se buscan ni, sobre todo,
// se reemplazan: una clave nueva no cuenta como texto mientras no se añada aquí.
const TEXT_KEYS = new Set([
  'role', 'aliases', 'nation', 'state', 'city', 'traitsManual', 'traitsAuto', 'free', // fichas
  'label', 'mine', // relaciones (en las fichas y en los mapas)
  'description', 'summary', 'reason', 'notes', 'tags', 'group', // eventos, secretos, capítulos y notas
  'url', 'source', 'quote', // documentación y pendientes
]);
const TEXT_MAPS = new Set(['answers', 'values']); // aquí las claves son identificadores: todo lo de dentro es texto

/** Copia de los datos de un elemento con `fn` aplicada a cada texto escrito por el usuario. */
export function mapTexts(data, fn) {
  const walk = (value, key, all) => {
    if (typeof value === 'string') return (all || TEXT_KEYS.has(key)) && value.trim() ? fn(value) : value;
    if (Array.isArray(value)) return value.map((v) => walk(v, key, all));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k, all || TEXT_MAPS.has(k))]));
    return value;
  };
  return walk(data || {}, '', false);
}

/** Los textos escritos por el usuario en los datos de un elemento (sin formato). */
export function textsOf(data) {
  const out = [];
  mapTexts(data, (text) => { out.push(text.includes('<') ? htmlToText(text) : text); return text; });
  return out;
}

/**
 * Todo el texto de una ficha en el que tiene sentido buscar: nombre, identificador,
 * descripción y lo que guardan sus datos (alias, rol, campos, etiquetas…). Lo que apunta a
 * otra ficha (un miembro, un enlace, el lugar que la contiene) cuenta por su nombre.
 */
export function searchText(e) {
  if (!e) return '';
  const out = [e.name || '', entityCode(e), htmlToText(e.body || '')];
  // Las relaciones de la ficha cuentan por el nombre del otro: buscar «Marcos» encuentra a su hijo.
  for (const r of linksIn(e, 'relations')) out.push(store.get(r.to).name || '');
  out.push(...textsOf(e.data));
  // Las fechas también se buscan en una lista («2034»), y lo que apunta a otra ficha, por su nombre.
  const walk = (value, depth) => {
    if (value == null || depth > 5) return;
    if (typeof value === 'string') {
      const other = /^[a-z0-9]{8,32}$/.test(value) ? store.get(value) : null;
      if (other) { if (other.id !== e.id) out.push(other.name || ''); } else if (/^\d{1,6}-\d{2}-\d{2}/.test(value)) out.push(value);
    } else if (typeof value === 'object') {
      for (const item of Object.values(value)) walk(item, depth + 1);
    }
  };
  walk(e.data, 0);
  return out.join(' ');
}

export function entityHref(e) {
  const pid = store.project.id;
  switch (e.type) {
    case 'architecture': return `#/p/${pid}/architecture/${e.data.key}`;
    case 'chapter': return `#/p/${pid}/chapters/${e.id}`;
    case 'scene': return `#/p/${pid}/scenes/${e.id}`;
    case 'part': return `#/p/${pid}/chapters`;
    case 'task': return `#/p/${pid}/tasks`;
    case 'event': return `#/p/${pid}/timeline`;
    case 'secret': return `#/p/${pid}/continuity?tab=secrets`;
    default: {
      const cfg = ENTITY_TYPES[e.type];
      return cfg ? `#/p/${pid}/${cfg.route}/${e.id}` : `#/p/${pid}`;
    }
  }
}

/** Lugares de una escena, en el orden en que se pusieron (una escena de tránsito recorre varios). */
export const sceneLocationIds = (scene) => linksIn(scene, 'locations');

// ---------- Tiempo de lectura ----------

/** Palabras por minuto de una lectura normal: la estimación habitual. */
export const READING_WPM = 250;

/** Tiempo de lectura aproximado de un texto: «menos de 1 min», «9 min», «1 h 41 min». '' sin palabras. */
export function readingTime(words) {
  const n = Number(words) || 0;
  if (n <= 0) return '';
  const minutes = Math.round(n / READING_WPM);
  if (minutes < 1) return t('read.underMinute');
  if (minutes < 60) return t('stats.minutes', { n: formatNumber(minutes) });
  return t('stats.hoursMinutes', { h: formatNumber(Math.floor(minutes / 60)), m: minutes % 60 });
}

/** «9 min de lectura» (o '' sin palabras). */
export function readingLabel(words) {
  const time = readingTime(words);
  return time ? t('read.time', { time }) : '';
}

/**
 * Cuánto dura una escena que tiene inicio y fin: «2 horas, 30 minutos». Cadena vacía si le
 * falta alguna de las dos fechas o si el fin no es posterior al inicio.
 */
export function sceneDuration(scene) {
  const d = scene ? scene.data : null;
  const span = d && d.time && d.timeEnd ? spanBetween(d.time, d.timeEnd) : null;
  if (!span || span.back) return '';
  return span.lines[0].map(([unit, n]) => tn('unit.' + unit, n, { n: formatNumber(n) })).join(', ');
}

export function sceneLocations(scene) {
  return sceneLocationIds(scene).map((id) => store.get(id));
}

/**
 * Quien narra una escena, o null. Solo cuenta si su punto de vista es el de un personaje: al
 * pasar a otro (omnisciente…) el elegido se recuerda, por si se vuelve, pero no está en la escena.
 */
export function sceneNarrator(scene) {
  const pov = scene.data.pov;
  return (pov && POV_WITH_CHARACTER.has(pov.type) && store.get(pov.characterId)) || null;
}

/** Personajes presentes en una escena: los marcados y quien la narra. */
export function scenePeople(scene) {
  const people = new Set(linksIn(scene, 'characters').map((id) => store.get(id)));
  const narrator = sceneNarrator(scene);
  if (narrator) people.add(narrator);
  return [...people];
}

/** ¿Está este elemento en la escena? */
export function sceneHas(scene, entity) {
  if (entity.type === 'character') return scenePeople(scene).includes(entity);
  // Un lugar «tiene» también las escenas que ocurren en lo que hay dentro de él.
  if (entity.type === 'location') return sceneLocationIds(scene).some((id) => id === entity.id || locationAncestors(store.get(id)).includes(entity));
  const field = sceneField(entity.type);
  return !!field && linksIn(scene, field).includes(entity.id);
}

export function scenesReferencing(entity) {
  return allScenesOrdered().filter((s) => sceneHas(s, entity));
}

export function povLabel(scene) {
  const pov = scene.data.pov;
  if (!pov || !pov.type) return '';
  const who = sceneNarrator(scene);
  return t('pov.' + pov.type) + (who ? ` (${displayName(who)})` : '');
}

/**
 * Textos de un personaje de los que se extraen rasgos. Cada respuesta de la entrevista
 * lleva su pregunta como contexto.
 */
export function characterSegments(c) {
  if (c.data.kind === 'secondary') return [{ text: htmlToText(c.body) }];
  const out = [];
  for (const def of CHARACTER_SECTIONS) {
    const sec = (c.data.sections || {})[def.key];
    if (!sec) continue;
    if (def.interview && sec.mode !== 'free') {
      for (const q of questionsFor(def.key)) {
        const html = (sec.answers || {})[q.k];
        if (html) out.push({ text: htmlToText(html), context: q.text });
      }
    } else if (sec.free) {
      out.push({ text: htmlToText(sec.free) });
    }
  }
  return out;
}

/** Rasgos visibles de un personaje: los extraídos que no se han descartado más los añadidos a mano. */
export function visibleTraits(e) {
  const d = e.data;
  const hidden = new Set(Array.isArray(d.traitsHidden) ? d.traitsHidden : []);
  const auto = (Array.isArray(d.traitsAuto) ? d.traitsAuto : []).filter((x) => !hidden.has(traitKey(x)));
  const manual = Array.isArray(d.traitsManual) ? d.traitsManual : [];
  return [...auto, ...manual.filter((m) => !auto.some((a) => traitKey(a) === traitKey(m)))];
}

/** Eventos de línea temporal de todos los elementos, más las escenas con fecha. */
export function timelineItems() {
  const items = [];
  const numbers = chapterNumbers();
  for (const scene of store.list('scene')) {
    if (!scene.data.time) continue;
    const chapter = store.get(scene.parent_id);
    items.push({
      time: scene.data.time, kind: 'scene', title: displayName(scene),
      sub: chapter ? chapterLabel(chapter, numbers) : '', href: entityHref(scene), entity: scene,
    });
  }
  // Eventos. `kind` da el color: el tipo de sus elementos si todos son del mismo, o «event»
  // (neutro) si es general o mezcla tipos. `types` sirve para filtrar y `targets` para mostrarlos.
  // `hosts` son las escenas en las que ocurre (de ellas toma la fecha) y `tellers` las que lo cuentan.
  for (const ev of store.list('event')) {
    const time = eventTime(ev);
    if (!time) continue;
    const targets = eventTargets(ev);
    // Un evento cuyos elementos están todos borrados no se muestra (vuelve si se restauran).
    if (Array.isArray(ev.data.targets) && ev.data.targets.length && !targets.length) continue;
    const types = [...new Set(targets.map((e) => e.type))];
    const single = targets.length === 1 ? targets[0] : null;
    items.push({
      time, kind: types.length === 1 ? types[0] : 'event', title: displayName(ev),
      sub: single ? entityLabel(single) : '', description: ev.data.description || '',
      href: single ? entityHref(single) : `#/p/${store.project.id}/timeline`,
      entity: single, event: ev, targets, types, general: !targets.length,
      hosts: eventHosts(ev).filter((s) => s.data.time), tellers: eventTellers(ev),
    });
  }
  return items.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

// ---------- Fechas y edades ----------
// En la ficha de un personaje: nacimiento y muerte (data.birth, data.death, «AAAA-MM-DD»).

/** Años cumplidos por un personaje en una fecha, o null si falta su nacimiento o la fecha. */
export function ageAt(character, time) {
  const born = /^(\d{1,6})-(\d{2})-(\d{2})/.exec((character && character.data.birth) || '');
  const at = /^(\d{1,6})-(\d{2})-(\d{2})/.exec(time || '');
  if (!born || !at) return null;
  const years = Number(at[1]) - Number(born[1]) - (`${at[2]}-${at[3]}` < `${born[2]}-${born[3]}` ? 1 : 0);
  return years >= 0 ? years : null;
}

/** Primera y última fecha del libro: las de la primera y la última escena con fecha, en orden de lectura. */
export function bookSpan() {
  const dated = allScenesOrdered().filter((s) => s.data.time);
  return dated.length ? { start: dated[0].data.time, end: dated[dated.length - 1].data.time } : null;
}

// ---------- Identificador visible ----------
// Personajes, lugares, objetos, grupos, eventos y escenas llevan un identificador corto
// («P-003»): una letra por tipo y un número que se da al crear el elemento, no cambia al
// renombrarlo ni al reordenarlo y no se reutiliza al borrarlo. El número se guarda en
// data.num; el siguiente libre de cada tipo, en los datos del proyecto (data.codeNext).

export const CODED_TYPES = [...kindsFor('code'), 'event', 'scene'];

/** «P-003», o '' si el elemento no lleva identificador. */
export function entityCode(e) {
  if (!e || !CODED_TYPES.includes(e.type) || !(e.data && e.data.num > 0)) return '';
  return `${t('code.' + e.type)}-${String(e.data.num).padStart(3, '0')}`;
}

const codeCounters = () => ({ ...(((store.project || {}).data || {}).codeNext || {}) });

/** Apunta en el proyecto el siguiente número libre (se guarda poco después, de una vez). */
function rememberCounters(counters) {
  store.patchProjectData({ codeNext: counters }, 1500);
}

// Al crear un elemento de estos tipos se le da su número.
store.beforeCreate = (entity) => {
  if (!CODED_TYPES.includes(entity.type) || (entity.data && entity.data.num > 0)) return;
  const counters = codeCounters();
  let max = 0;
  for (const e of store.list(entity.type)) if (e.data.num > max) max = e.data.num;
  const num = Math.max(Number(counters[entity.type]) || 1, max + 1);
  entity.data = { ...(entity.data || {}), num };
  rememberCounters({ ...counters, [entity.type]: num + 1 });
};

/**
 * Da número a los elementos que no lo tienen (proyectos anteriores, copias importadas) y
 * resuelve los repetidos (dos dispositivos creando a la vez). La primera vez se numeran en el
 * orden en que se ven: las escenas en orden de lectura, los eventos por fecha y el resto como
 * están en su lista. En pantalla se ven al momento; se van guardando por detrás.
 */
export function ensureCodes() {
  const project = store.project;
  if (!project) return;
  const counters = codeCounters();
  const pending = [];
  let dirty = false;
  for (const type of CODED_TYPES) {
    let list = store.list(type);
    if (type === 'scene') list = [...new Set([...allScenesOrdered(), ...list])];
    if (type === 'event') list = [...list].sort((a, b) => ((a.data.time || '') < (b.data.time || '') ? -1 : 1));
    const seen = new Set();
    const missing = [];
    let max = 0;
    for (const e of list) {
      const n = e.data.num;
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        if (n > max) max = n;
      } else missing.push(e);
    }
    const start = Math.max(Number(counters[type]) || 1, max + 1);
    let next = start;
    for (const e of missing) pending.push([e.id, next++]);
    if (next !== (Number(counters[type]) || 1)) {
      counters[type] = next;
      dirty = true;
    }
  }
  // El número queda puesto ya (store.update cambia el elemento al momento); los guardados van
  // de uno en uno para no saturar el servidor en proyectos grandes.
  const saves = pending.map(([id, num]) => {
    const e = store.get(id);
    e.data = { ...e.data, num };
    return id;
  });
  if (dirty) rememberCounters(counters);
  (async () => {
    for (const id of saves) {
      if (store.project !== project) return;
      const e = store.get(id);
      if (e) await store.patchData(id, { num: e.data.num });
    }
  })().catch((err) => console.error(err));
}

// ---------- Eventos ----------
// Un evento es un elemento propio (tipo «event») con fecha, descripción y la lista de
// elementos a los que pertenece (data.targets). Sin ninguno, es un evento general: un hecho
// del mundo que vale para toda la historia.

/** Tipos de elemento a los que puede pertenecer un evento. */
export const EVENT_TARGET_TYPES = kindsFor('events');

/** Elementos a los que pertenece un evento (los que siguen existiendo). */
export function eventTargets(ev) {
  return linksIn(ev, 'targets').map((id) => store.get(id));
}

/** Eventos de un elemento, por fecha. */
export function eventsOf(entityId) {
  return store.list('event')
    .filter((ev) => Array.isArray(ev.data.targets) && ev.data.targets.includes(entityId))
    .sort((a, b) => (eventTime(a) < eventTime(b) ? -1 : 1));
}

// Un evento es un hecho; una escena es dónde se cuenta. Se enlazan en data.scenes del evento:
// [{ id (de la escena), mode }], con dos modos:
//  - 'in'   el hecho OCURRE en la escena: el evento toma su fecha (no se copia: se calcula) y,
//           en la línea temporal, sale dentro de la escena en vez de como entrada aparte;
//  - 'told' el hecho SE CUENTA en la escena (un recuerdo, un relato): conserva su propia fecha.
// Un evento puede ocurrir en varias escenas (una batalla): empieza con la primera y termina con
// la última. La fecha propia (data.time) no se pierde: vuelve a valer si se quita el enlace o
// se borra la escena.
export const EVENT_MODES = ['in', 'told'];

/** Enlaces de un evento con escenas que siguen existiendo: [{ scene, mode }]. */
export function eventLinks(ev) {
  return linksIn(ev, 'scenes')
    .map((l) => ({ scene: store.get(l.id), mode: l.mode === 'told' ? 'told' : 'in' }))
    .filter((l) => l.scene.type === 'scene');
}

/** Escenas en las que ocurre el evento, por fecha (las que no la tienen, al final). */
export function eventHosts(ev) {
  return eventLinks(ev).filter((l) => l.mode === 'in').map((l) => l.scene)
    .sort((a, b) => (a.data.time && b.data.time ? (a.data.time < b.data.time ? -1 : a.data.time > b.data.time ? 1 : 0) : a.data.time ? -1 : b.data.time ? 1 : 0));
}

/** Escenas en las que el evento solo se cuenta. */
export function eventTellers(ev) {
  return eventLinks(ev).filter((l) => l.mode === 'told').map((l) => l.scene);
}

/** ¿Toma el evento su fecha de una escena? (Ocurre en alguna que tiene fecha.) */
export function eventInherits(ev) {
  return eventHosts(ev).some((s) => s.data.time);
}

/** Fecha efectiva de un evento: la de la primera escena en la que ocurre o, si no, la suya. */
export function eventTime(ev) {
  const host = eventHosts(ev).find((s) => s.data.time);
  return host ? host.data.time : ev.data.time || '';
}

/** Cuándo termina un evento que ocurre en escenas: el final de la última (o '' si no se sabe o no dura). */
export function eventEnd(ev) {
  const hosts = eventHosts(ev).filter((s) => s.data.time);
  if (!hosts.length) return '';
  const end = hosts.map((s) => (s.data.timeEnd && s.data.timeEnd > s.data.time ? s.data.timeEnd : s.data.time)).sort().pop();
  return end > hosts[0].data.time ? end : '';
}

/** Eventos enlazados con una escena: [{ ev, mode }], primero los que ocurren en ella. */
export function sceneEvents(scene) {
  const out = [];
  for (const ev of store.list('event')) {
    const link = eventLinks(ev).find((l) => l.scene === scene);
    if (link) out.push({ ev, mode: link.mode });
  }
  return out.sort((a, b) => (a.mode === b.mode ? (eventTime(a.ev) < eventTime(b.ev) ? -1 : 1) : a.mode === 'in' ? -1 : 1));
}

/**
 * Eventos sin escena que coinciden en el tiempo con una: misma fecha y hora, o dentro de lo
 * que dura la escena. Son candidatos a enlazarse («ocurre aquí»): [{ ev, scene }]. No se
 * proponen los que el usuario ha descartado (project.data.eventLinkSkip).
 */
export function eventLinkCandidates() {
  const skip = new Set(Array.isArray(store.project.data.eventLinkSkip) ? store.project.data.eventLinkSkip : []);
  const scenes = allScenesOrdered().filter((s) => s.data.time);
  const norm = (time) => (time.indexOf('T') > 0 ? time : time + 'T00:00');
  const out = [];
  for (const ev of store.list('event')) {
    if (!ev.data.time || skip.has(ev.id) || eventLinks(ev).length) continue;
    const at = norm(ev.data.time);
    const scene = scenes.find((s) => s.data.time === ev.data.time || norm(s.data.time) === at
      || (s.data.time.indexOf('T') > 0 && ev.data.time.indexOf('T') > 0 && s.data.timeEnd && s.data.time <= ev.data.time && ev.data.time <= s.data.timeEnd));
    if (scene) out.push({ ev, scene });
  }
  return out;
}

/**
 * Los proyectos anteriores guardaban los eventos dentro de cada ficha (data.events) y los
 * generales dentro del proyecto. Al abrir uno así se convierten en elementos propios; se
 * hace una sola vez, porque después ya no queda nada que convertir.
 */
export async function migrateEvents() {
  const general = Array.isArray(store.project.data.events) ? store.project.data.events : [];
  const owners = EVENT_TARGET_TYPES.flatMap((type) => store.list(type)).filter((e) => Array.isArray(e.data.events));
  if (!general.length && !owners.length) return;
  const make = (ev, targets) => store.create('event', {
    name: String(ev.title || ''), data: { time: ev.time, description: String(ev.description || ''), targets },
  });
  for (const e of owners) {
    for (const ev of e.data.events) if (ev && ev.time) await make(ev, [e.id]);
    const { events, ...rest } = e.data;
    await store.update(e.id, { data: rest });
  }
  for (const ev of general) if (ev && ev.time) await make(ev, []);
  if ('events' in store.project.data) await store.updateProject({ data_remove: ['events'] });
}
