// Copias de seguridad automáticas. Se hacen desde la ventana principal, al abrir Creabel y mientras
// está abierta, en el destino elegido (backupdest.js), solo de los proyectos que han cambiado desde
// su última copia y cuando ya les toca. También hacen las copias a mano hacia un destino.
//
// Todo se guarda en este dispositivo (no se sincroniza: la carpeta de un PC no existe en el móvil):
//   backupConfig  { auto, every (días), keep (cuántas por proyecto; 0 = todas), dest }
//   backupState   { projects: { id: { at, files: [nombres] } }, lastAt, error: { at, code, message } }
// `files` son las copias automáticas que ESTE dispositivo ha dejado en el destino actual: al pasar
// de `keep` se borran las más antiguas de esa lista y ninguna otra (ni las hechas a mano, ni las de
// otro dispositivo que use la misma carpeta).
import { api, localEngine } from './api.js';
import { store } from './store.js';
import { t } from './i18n.js';
import { slugify, today, dayOffset } from './text.js';
import { toast } from './ui.js';
import { isApp } from './platform.js';
import { buildBackupZip, markBackup, stamp } from './backup.js';
import { openDest, freeName, releaseDest, destErrorText } from './backupdest.js';

const CONFIG = 'backupConfig';
const STATE = 'backupState';
const FIRST = 60 * 1000; // al abrir, se deja primero que el usuario se ponga a lo suyo
const EVERY = 10 * 60 * 1000; // cada cuánto se mira si toca
const RETRY = 60 * 60 * 1000; // tras un fallo, cuándo se vuelve a intentar
const QUIET = 20 * 1000; // sin escribir, para no molestar: preparar una copia grande se nota

const defaults = () => ({ auto: false, every: 1, keep: 10, dest: null });
const listeners = new Set();
let running = false;
let queue = Promise.resolve();
let warned = false;

export const autoBackupAvailable = () => isApp && !!localEngine();

export function backupConfig() {
  const eng = localEngine();
  return { ...defaults(), ...((eng && eng.kvGet(CONFIG)) || {}) };
}

function state() {
  const eng = localEngine();
  const saved = (eng && eng.kvGet(STATE)) || {};
  return { lastAt: '', error: null, ...saved, projects: { ...(saved.projects || {}) } };
}

async function saveState(patch) {
  await localEngine().kvSet(STATE, { ...state(), ...patch });
  emit();
}

/** Qué sitio es un destino (cambiar solo la contraseña no es otro sitio). */
const placeOf = (d) => (!d ? '' : d.kind === 'webdav' ? ['webdav', d.url, d.root, d.user].join('|') : ['folder', d.path].join('|'));

export async function saveBackupConfig(patch) {
  const before = backupConfig();
  const next = { ...before, ...patch };
  await localEngine().kvSet(CONFIG, next);
  if ('dest' in patch && placeOf(before.dest) !== placeOf(next.dest)) {
    // Otro sitio: allí no hay ninguna copia de este dispositivo, así que toca hacerlas todas. Las
    // que hubiera en el anterior se quedan como están.
    releaseDest(before.dest);
    await localEngine().kvSet(STATE, { projects: {}, lastAt: '', error: null });
  }
  emit();
  return next;
}

/**
 * Cómo van: { running, lastAt, error, projects: { id: { at, files, partial, missing } } }. Las
 * fechas, en UTC. partial: copias a las que les falta algún archivo; missing: los que faltan en la última.
 */
export const backupStatus = () => ({ ...state(), running });
export function onBackupStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of [...listeners]) { try { fn(backupStatus()); } catch (err) { console.error(err); } } }

// ---------- Hacer copias ----------

/** Solo se hace una tanda a la vez: la siguiente espera. */
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

const clock = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0'); };
const fileName = (name) => `${slugify(name).slice(0, 60)}-${today()}-${clock()}.creabel.zip`;

/** Copia un proyecto a un destino abierto. Devuelve { name, at, missing }. */
async function copyTo(dest, pid, { open }) {
  const at = stamp(); // antes de leer: lo que se cambie mientras tanto entrará en la siguiente
  const out = await buildBackupZip(pid, { open });
  const name = freeName(fileName(out.name), await dest.list());
  await dest.write(name, out.blob);
  await markBackup(pid, at);
  return { name, at, missing: out.missing };
}

/**
 * Copias a mano de unos proyectos hacia un destino ({ kind… }). Devuelve
 * { names, missing: [archivos que no se han podido leer] }; si algo falla, lanza el error.
 */
export function backupNow(cfg, pids) {
  return serial(async () => {
    running = true;
    emit();
    try {
      const dest = openDest(cfg);
      await dest.check();
      const names = [];
      const missing = [];
      for (const pid of pids) {
        const done = await copyTo(dest, pid, { open: true });
        names.push(done.name);
        missing.push(...done.missing);
      }
      return { names, missing, label: dest.label };
    } finally {
      running = false;
      emit();
    }
  });
}

const dayOf = (utc) => {
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** ¿Le toca a este proyecto? Ha cambiado desde su última copia y han pasado los días (de calendario). */
export function isDue(project, last, every) {
  if (!last) return true;
  if (project.updated_at <= last) return false;
  const day = dayOf(last);
  return !day || dayOffset(day, Math.max(1, Number(every) || 1)) <= today();
}

/** El texto de un error de las copias automáticas, con los proyectos que no se han copiado. */
export function backupErrorText(error) {
  const names = (error && error.projects) || [];
  return (names.length ? names.join(', ') + ': ' : '') + destErrorText(error);
}

/**
 * Apunta una copia automática hecha y borra las que sobran: primero se guarda la nueva y después se
 * borran las más antiguas. Si a la nueva le faltan archivos (no se han podido leer), se dice, y las
 * completas se conservan todas: solo se borran otras a las que también les faltaba algo.
 */
async function keepRecord(dest, p, done, keep, stale) {
  const before = state().projects[p.id] || {};
  const files = [...(before.files || []), done.name];
  let partial = (before.partial || []).filter((name) => files.includes(name));
  if (done.missing.length) partial = [...partial, done.name];
  while (keep > 0 && files.length > keep) {
    const old = done.missing.length ? partial.find((name) => name !== done.name) : files[0];
    if (!old) break;
    try { await dest.remove(old); } catch (err) { break; /* se intentará la próxima vez */ }
    files.splice(files.indexOf(old), 1);
    partial = partial.filter((name) => name !== old);
  }
  if (stale()) return; // ha cambiado el sitio mientras se borraban
  const record = { at: done.at, files, ...(partial.length ? { partial } : {}), ...(done.missing.length ? { missing: done.missing } : {}) };
  await saveState({ projects: { ...state().projects, [p.id]: record }, lastAt: done.at });
  if (done.missing.length && done.missing.join('\n') !== (before.missing || []).join('\n')) {
    toast(t('backup.autoMissing', { name: p.name, list: done.missing.join(', ') }), 'error', 12000);
  }
}

/** Las copias automáticas que toquen. Devuelve cuántas se han hecho. */
export function runAutoBackups() {
  return serial(async () => {
    const cfg = backupConfig();
    if (!autoBackupAvailable() || !cfg.auto || !cfg.dest) return 0;
    const due = (await api.get('projects')).filter((p) => isDue(p, (state().projects[p.id] || {}).at, cfg.every));
    if (!due.length) return 0;
    running = true;
    emit();
    let made = 0;
    try {
      const dest = openDest(cfg.dest);
      // Si a mitad se cambia el sitio o se apagan las copias, esta tanda ya no vale: lo que se
      // apuntara como copiado no estaría en el sitio nuevo.
      const stale = () => { const now = backupConfig(); return !now.auto || placeOf(now.dest) !== placeOf(cfg.dest); };
      const failed = [];
      let failure = null;
      for (const p of due) {
        if (stale()) break;
        let done;
        try {
          done = await copyTo(dest, p.id, { open: false });
        } catch (err) {
          // Si falla el sitio, falla para todos (check lanza el error). Si es este proyecto, los
          // demás se copian igual y al final se dice cuál no.
          if (stale()) break;
          await dest.check();
          console.warn('Creabel: copia de seguridad automática de', p.id, err);
          failed.push(p.name);
          failure = failure || err;
          continue;
        }
        if (stale()) break;
        made++;
        await keepRecord(dest, p, done, cfg.keep, stale);
      }
      if (failure) throw Object.assign(new Error(String(failure.message || failure)), { code: failure.code || '', projects: failed });
      if (state().error) await saveState({ error: null });
      warned = false;
    } catch (err) {
      console.warn('Creabel: copia de seguridad automática', err);
      const error = { at: stamp(), code: (err && err.code) || '', message: String((err && err.message) || err), projects: (err && err.projects) || [] };
      await saveState({ error });
      // Una copia que falla en silencio no sirve: se dice (una vez) y queda dicho en Ajustes.
      if (!warned) toast(t('backup.autoFailed', { error: backupErrorText(error) }), 'error', 9000);
      warned = true;
    } finally {
      running = false;
      emit();
    }
    return made;
  });
}

// ---------- Cuándo ----------

let started = false;
let lastKey = 0;

function tick() {
  if (running || document.hidden || Date.now() - lastKey < QUIET || store.saveState() === 'saving') return;
  const { error } = state();
  if (error && Date.now() - Date.parse(error.at.replace(' ', 'T') + 'Z') < RETRY) return;
  runAutoBackups().catch((err) => console.error(err));
}

export function startAutoBackups() {
  if (started || !autoBackupAvailable()) return;
  started = true;
  document.addEventListener('input', () => { lastKey = Date.now(); }, true);
  setTimeout(tick, FIRST);
  setInterval(tick, EVERY);
  // En el móvil, al volver a Creabel (puede llevar días en segundo plano).
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(tick, FIRST); });
}
