// Historial de copias de seguridad de cada proyecto, en este dispositivo: cuándo se hizo la última, si
// toca otra y cuáles sobran. Aquí se decide para todos: el recordatorio de «Tus proyectos» y las copias
// automáticas solo preguntan. Las fechas se guardan en UTC y los días son los del calendario del usuario.
//
// Se guarda en dos sitios porque son dos cosas:
//  - la fecha de la última copia de cada proyecto, se hiciera como se hiciera (preferencias, como texto
//    JSON { idProyecto: fecha });
//  - las automáticas que hay en el destino actual: { projects: { id: { at, files: [nombres], partial,
//    missing } }, lastAt, error }. `files` son las que ha dejado ESTE dispositivo: al pasar de las que
//    se conservan se borran las más antiguas de esa lista y ninguna otra (ni las hechas a mano, ni las
//    de otro dispositivo que use la misma carpeta). `partial`: a cuáles les falta algún archivo;
//    `missing`: los que faltan en la última.
import { localEngine } from './api.js';
import { getPrefs, savePrefs } from './prefs.js';
import { stampOf } from './text.js';
import { isApp, isAndroid } from './platform.js';

export const stamp = () => stampOf(new Date());

// ---------- La última copia ----------

// En Android va en otra clave: hasta la 0.1.1 apuntaba como hechas copias que no se guardaban.
const DATES = isApp && isAndroid ? 'savedBackups' : 'lastBackups';

function dates() {
  try {
    const map = JSON.parse(getPrefs()[DATES] || '{}');
    return map && typeof map === 'object' ? map : {};
  } catch (err) {
    return {};
  }
}

/** Cuándo se hizo la última copia de un proyecto, automática o a mano ('' si no hay ninguna). */
export const lastCopy = (pid) => dates()[pid] || '';

/** Apunta que se ha hecho una copia de un proyecto (`at`: cuándo, si no es ahora mismo). */
export async function noteCopy(pid, at = stamp()) {
  try {
    await savePrefs({ [DATES]: JSON.stringify({ ...dates(), [pid]: at }) });
  } catch (err) {
    // La copia ya se ha guardado; si no se puede anotar la fecha, solo se repetirá el aviso.
  }
}

// ---------- ¿Le toca? ----------

/** Los días de calendario entre dos momentos (de anoche a esta mañana hay uno). */
function daysBetween(from, to) {
  const day = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(to) - day(from)) / 86400000);
}

/**
 * Lo que un proyecto lleva sin copiar: { days, never }, o null si no hay nada que copiar (está vacío o
 * no ha cambiado desde la última copia, `last`). Sin ninguna copia, los días son los que lleva creado.
 * `project` es como lo da la lista de proyectos.
 */
export function pendingCopy(project, last, now = new Date()) {
  const empty = !project.words && !project.chapters && project.updated_at <= project.created_at;
  if (last ? project.updated_at <= last : empty) return null;
  const from = new Date((last || project.created_at).replace(' ', 'T') + 'Z');
  // Una fecha que no se entiende no puede dejar un proyecto sin copias.
  return { days: Number.isNaN(from.getTime()) ? Infinity : daysBetween(from, now), never: !last };
}

/**
 * El recordatorio: los proyectos que llevan demasiados días sin copia: [{ project, days, never }].
 */
export function backupsDue(projects) {
  const prefs = getPrefs();
  if (prefs.backupReminder === false) return [];
  const limit = Math.max(1, Math.min(60, Number(prefs.backupReminderDays) || 5));
  return projects.map((project) => ({ project, ...pendingCopy(project, lastCopy(project.id)) }))
    .filter((p) => p.days >= limit && Number.isFinite(p.days));
}

// ---------- Las automáticas ----------

const AUTO = 'backupState';

export function autoCopies() {
  const eng = localEngine();
  const saved = (eng && eng.kvGet(AUTO)) || {};
  return { lastAt: '', error: null, ...saved, projects: { ...(saved.projects || {}) } };
}

export const saveAutoCopies = (patch) => localEngine().kvSet(AUTO, { ...autoCopies(), ...patch });

/** Se empieza de nuevo: en otro sitio no hay ninguna copia de este dispositivo. */
export const forgetAutoCopies = () => localEngine().kvSet(AUTO, { projects: {}, lastAt: '', error: null });

/** ¿Le toca la copia automática? La primera, en cuanto haya algo; las demás, cada `every` días. */
export function autoCopyDue(project, every) {
  const pending = pendingCopy(project, (autoCopies().projects[project.id] || {}).at);
  return !!pending && (pending.never || pending.days >= Math.max(1, Number(every) || 1));
}

/**
 * Añade una copia automática recién hecha ({ name, at, missing }) a las de un proyecto (`before`).
 * Devuelve { record: cómo quedan, surplus: las que sobran para quedarse con `keep` (0 = todas) }. Si a
 * la nueva le faltan archivos (no se han podido leer), las completas se conservan todas: solo sobran
 * otras a las que también les faltaba algo.
 */
export function addCopy(before, copy, keep) {
  const files = [...((before && before.files) || []), copy.name];
  const partial = ((before && before.partial) || []).filter((name) => files.includes(name));
  const incomplete = copy.missing.length > 0;
  const surplus = keep > 0 ? (incomplete ? partial : files).slice(0, Math.max(0, files.length - keep)) : [];
  if (incomplete) partial.push(copy.name);
  return {
    record: { at: copy.at, files, ...(partial.length ? { partial } : {}), ...(incomplete ? { missing: copy.missing } : {}) },
    surplus,
  };
}

/** Lo mismo sin una copia que ya se ha borrado. */
export function withoutCopy(record, name) {
  const { partial, ...rest } = record;
  const left = (partial || []).filter((x) => x !== name);
  return { ...rest, files: record.files.filter((x) => x !== name), ...(left.length ? { partial: left } : {}) };
}
