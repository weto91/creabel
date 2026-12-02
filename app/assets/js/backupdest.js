// Dónde se guardan las copias de seguridad automáticas (y las que se hacen «al destino»). Un destino
// se describe con unos datos que se pueden guardar:
//   { kind: 'folder', path, name }                                una carpeta
//   { kind: 'webdav', url, user, password, root, insecure }       un servidor WebDAV
// y openDest(datos) da lo mismo para todos:
//   label                 cómo se enseña
//   check()               comprueba que se puede escribir (lanza un error si no)
//   list()                nombres de las copias que hay
//   write(nombre, blob)   guarda una copia entera o lanza un error; nunca pisa otra
//   remove(nombre)
//
// Carpetas: en el PC, cualquiera que el sistema pueda abrir (un disco, una unidad de red, una ruta
// como \\nas\copias, la de OneDrive…), con copias.rs. En Android, la que el usuario elige con el
// selector del sistema, que conserva el permiso (MainActivity.kt).
// Para añadir otra clase de servidor basta con otro destino como estos.
import { t } from './i18n.js';
import { uid } from './text.js';
import { tauri, invoke, isApp, isAndroid, isDesktopApp } from './platform.js';
import { webdavTransport } from './local/transports.js';
import { explainNetwork } from './local/syncer.js';
import { pushBlob, waitForAnswer } from './savefile.js';

const CHUNK = 4 * 1024 * 1024;
const isCopy = (name) => /\.creabel\.zip$/.test(name);

const failure = (code, message = '') => Object.assign(new Error(message || code), { code });

/** Las clases de destino que hay en este dispositivo. */
export const destKinds = () => (isApp ? ['folder', 'webdav'] : []);

/** El texto de un error de un destino. */
export function destErrorText(err) {
  const code = (err && err.code) || '';
  if (code === 'dest_not_found') return t('backup.err.notFound');
  if (code === 'dest_denied') return t('backup.err.denied');
  if (code === 'dest_full') return t('backup.err.full');
  if (code === 'sync_auth') return t('sync.error.auth');
  if (code === 'sync_local_network') return t('sync.error.localNetwork');
  if (code === 'sync_network') return t('sync.error.network');
  return (err && err.message) || t('error.unknown');
}

/** Nombre libre: si ya hay una copia que se llama así, «nombre (2).creabel.zip». */
export function freeName(name, taken) {
  const used = new Set(taken.map((x) => x.toLowerCase()));
  const base = name.replace(/\.creabel\.zip$/, '');
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${base} (${n}).creabel.zip`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

// ---------- Una carpeta del PC ----------

/** Los errores de copias.rs llegan como «tipo|mensaje». */
function nativeError(err) {
  const [kind, ...rest] = String((err && err.message) || err).split('|');
  const message = rest.join('|');
  if (kind === 'NotFound' || kind === 'InvalidPath' || kind === 'NotADirectory' || /Unreachable|NetworkDown|HostUnreachable/.test(kind)) return failure('dest_not_found', message);
  if (kind === 'PermissionDenied' || kind === 'ReadOnlyFilesystem') return failure('dest_denied', message);
  if (kind === 'StorageFull' || kind === 'QuotaExceeded' || kind === 'FilesystemQuotaExceeded') return failure('dest_full', message);
  return failure('dest_other', message || kind);
}

const native = async (command, args, options) => {
  try {
    return await tauri().core.invoke(command, args, options);
  } catch (err) {
    throw nativeError(err);
  }
};

function desktopFolder({ path }) {
  return {
    label: path,
    check: () => native('backup_check', { dir: path }),
    list: async () => (await native('backup_list', { dir: path })).filter(isCopy),
    async write(name, blob) {
      for (let at = 0; ; at += CHUNK) {
        const last = at + CHUNK >= blob.size;
        const bytes = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
        await native('backup_write', bytes, {
          headers: { 'x-dir': encodeURIComponent(path), 'x-name': encodeURIComponent(name), 'x-at': String(at), 'x-last': last ? '1' : '0' },
        });
        if (last) return;
      }
    },
    remove: (name) => native('backup_remove', { dir: path, name }),
  };
}

// ---------- Una carpeta de Android ----------

const bridge = () => {
  const b = typeof window !== 'undefined' ? window.CreabelAndroid : null;
  if (!b || typeof b.treePick !== 'function') throw failure('dest_other', 'CreabelAndroid');
  return b;
};

function androidError(message) {
  if (/ENOSPC|No space/i.test(message)) return failure('dest_full', message);
  if (/Permission|denied|SecurityException/i.test(message)) return failure('dest_denied', message);
  if (/not found|FileNotFound|ENOENT|Missing file/i.test(message)) return failure('dest_not_found', message);
  return failure('dest_other', message);
}
const orFail = (message) => { if (message) throw androidError(message); };

function androidFolder({ path, name: label }) {
  return {
    label: label || path,
    check: async () => orFail(bridge().treeCheck(path)),
    async list() {
      const [state, ...lines] = bridge().treeList(path).split('\n');
      if (state !== 'ok') throw androidError(lines.join('\n'));
      return lines.filter(isCopy);
    },
    async write(name, blob) {
      const b = bridge();
      const id = uid();
      orFail(b.treeStart(id, path, name));
      orFail(await pushBlob(b, id, blob));
    },
    remove: async (name) => orFail(bridge().treeRemove(path, name)),
  };
}

// ---------- Un servidor WebDAV ----------

function webdavDest(cfg) {
  const make = () => webdavTransport({ ...cfg, fetchImpl: (tauri() && tauri().http && tauri().http.fetch) || null });
  const explain = async (fn) => {
    try { return await fn(make()); } catch (err) { throw explainNetwork(err); }
  };
  return {
    label: [cfg.url.replace(/\/+$/, ''), cfg.root].filter(Boolean).join('/'),
    check: () => explain(async (w) => {
      const probe = `.creabel-prueba-${Date.now()}.txt`;
      await w.put(probe, new TextEncoder().encode('creabel'));
      const back = await w.get(probe);
      await w.del(probe);
      if (!back || new TextDecoder().decode(back) !== 'creabel') throw failure('dest_other', t('sync.error.other', { message: 'GET' }));
    }),
    list: () => explain(async (w) => (await w.list('')).filter((f) => !f.dir && isCopy(f.name)).map((f) => f.name)),
    write: (name, blob) => explain(async (w) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      try {
        await w.put(name, bytes);
      } catch (err) {
        // Si la conexión se ha cortado a mitad, que no quede una copia incompleta.
        try { await w.del(name); } catch (e) { /* tampoco responde */ }
        throw err;
      }
    }),
    remove: (name) => explain((w) => w.del(name)),
  };
}

/** Abre un destino a partir de sus datos. */
export function openDest(cfg) {
  if (cfg.kind === 'webdav') return webdavDest(cfg);
  return isAndroid ? androidFolder(cfg) : desktopFolder(cfg);
}

/** El usuario elige una carpeta con el selector del sistema. Devuelve sus datos, o null si cancela. */
export async function pickFolder() {
  if (isDesktopApp) {
    const options = { directory: true, multiple: false, title: t('backup.pickFolder') };
    const path = await invoke('plugin:dialog|open', { options });
    return path ? { kind: 'folder', path: String(path), name: '' } : null;
  }
  const b = bridge();
  const id = uid();
  b.treePick(id);
  const { state, detail } = await waitForAnswer(() => b.treeState(id));
  if (state === 'cancelled') return null;
  if (state !== 'ready') throw androidError(detail);
  const [path, ...name] = detail.split('\n');
  return { kind: 'folder', path, name: name.join('\n') };
}

/** Deja de usar un destino (en Android, devuelve el permiso para esa carpeta). */
export function releaseDest(cfg) {
  if (!cfg || cfg.kind !== 'folder' || !isAndroid) return;
  try { bridge().treeRelease(cfg.path); } catch (err) { /* ya no lo tenía */ }
}
