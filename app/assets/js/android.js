// Lo que Creabel le pide a Android: guardar un archivo donde diga el usuario, abrirlo con otro
// programa, imprimir, usar una carpeta elegida y el permiso de red local. Es lo único que habla con la
// parte nativa (src-tauri/android/MainActivity.kt, que se ofrece a la página como
// window.CreabelAndroid): los identificadores, los trozos y las esperas se quedan aquí.
//
// Todo lanza un error, con el mensaje que da Android, si no se puede hacer.
import { blobToDataUrl, uid } from './text.js';

const CHUNK = 384 * 1024; // múltiplo de 3: cada trozo en base64 va entero

const native = () => globalThis.CreabelAndroid || null;
function bridge() {
  const b = native();
  if (!b) throw new Error('CreabelAndroid');
  return b;
}
const orFail = (error) => { if (error) throw new Error(error); };

/**
 * Espera a que el usuario conteste a algo que ha puesto Android en pantalla. Android avisa con el
 * evento `event`; por si el aviso no llegara (la página estaba en segundo plano), se mira también
 * cada `every` milisegundos. `read(avisado)` da la respuesta, o undefined si aún no la hay.
 */
function answer(event, read, every = 500) {
  return new Promise((resolve) => {
    const check = (notified) => {
      const out = read(notified);
      if (out === undefined) return;
      globalThis.removeEventListener(event, onEvent);
      clearInterval(timer);
      resolve(out);
    };
    const onEvent = () => check(true);
    globalThis.addEventListener(event, onEvent);
    const timer = setInterval(() => check(false), every);
  });
}

/** Lo que responde un selector: { state, detail }. (El estado y, en las líneas siguientes, el detalle.) */
const chosen = (read) => answer('creabel:save', () => {
  const [state, ...detail] = String(read() || 'waiting').split('\n');
  return state === 'waiting' ? undefined : { state, detail: detail.join('\n') };
});

/** Escribe un archivo, por trozos, en lo que Android tiene abierto con ese `id`. Si falla, no queda a medias. */
async function push(id, blob) {
  const b = bridge();
  try {
    for (let at = 0; at < blob.size; at += CHUNK) {
      const url = await blobToDataUrl(blob.slice(at, at + CHUNK));
      orFail(b.saveChunk(id, url.slice(url.indexOf(',') + 1)));
    }
    orFail(b.saveEnd(id));
  } catch (err) {
    b.saveAbort(id);
    throw err;
  }
}

/** Deja un archivo en la carpeta temporal de la aplicación. Devuelve su identificador. */
async function temporary(blob, name) {
  const id = uid();
  orFail(bridge().tempStart(id, name));
  await push(id, blob);
  return id;
}

// ---------- Archivos ----------

/** Pregunta dónde guardar un archivo (el teléfono, una tarjeta, Drive…) y lo guarda. Devuelve con qué nombre, o null si se cancela. */
export async function save(blob, name) {
  const b = bridge();
  const id = uid();
  b.saveStart(id, name);
  const { state, detail } = await chosen(() => b.saveState(id));
  if (state !== 'ready') {
    b.saveAbort(id);
    if (state === 'cancelled') return null;
    throw new Error(detail || state);
  }
  await push(id, blob);
  return detail || name;
}

/** Abre un archivo con el programa que haya para él. */
export async function open(blob, name) {
  orFail(bridge().tempOpen(await temporary(blob, name)));
}

/** Abre el diálogo de impresión (desde ahí se guarda como PDF) con un documento HTML. Medidas de la página en mm. */
export async function print(html, title, { width = 0, height = 0 } = {}) {
  const b = bridge();
  const id = await temporary(html, 'imprimir.html');
  b.tempPrint(id, title, width, height);
  const { state, detail } = await chosen(() => b.saveState(id));
  b.saveAbort(id);
  if (state === 'error') throw new Error(detail || state);
}

// ---------- Una carpeta elegida ----------

/** El usuario elige una carpeta; Android conserva el permiso. Devuelve { path, name }, o null si cancela. */
export async function pickFolder() {
  const b = bridge();
  const id = uid();
  b.treePick(id);
  const { state, detail } = await chosen(() => b.treeState(id));
  if (state === 'cancelled') return null;
  if (state !== 'ready') throw new Error(detail || state);
  const [path, ...name] = detail.split('\n');
  return { path, name: name.join('\n') };
}

/** Una carpeta de las que ha elegido el usuario. */
export const folder = (path) => ({
  /** Comprueba que se puede escribir. */
  async check() { orFail(bridge().treeCheck(path)); },
  /** Los nombres de lo que hay. */
  async list() {
    const [state, ...lines] = bridge().treeList(path).split('\n');
    if (state !== 'ok') throw new Error(lines.join('\n'));
    return lines;
  },
  async write(name, blob) {
    const id = uid();
    orFail(bridge().treeStart(id, path, name));
    await push(id, blob);
  },
  async remove(name) { orFail(bridge().treeRemove(path, name)); },
  /** Devuelve el permiso: ya no se va a usar. */
  release() { bridge().treeRelease(path); },
});

// ---------- Permisos ----------

/**
 * El permiso de red local. Desde Android 17, sin él se bloquean sin avisar las conexiones con la red
 * de casa (el PC emparejado, un NAS): se quedan sin respuesta. 'granted' (o no hace falta: Windows,
 * Android 16 o anterior), 'prompt' (aún no se ha preguntado), 'prompt-with-rationale' (se dijo que no
 * una vez) o 'denied' (para siempre).
 */
export function localNetworkState() {
  try { return String(native().localNetworkState() || 'granted'); } catch (err) { return 'granted'; }
}

/** Enseña el aviso de Android y espera la respuesta (dos minutos como mucho). Devuelve el estado nuevo. */
export function requestLocalNetwork() {
  let looks = 0;
  const waiting = answer('creabel:local-network', (notified) => {
    const state = localNetworkState();
    return notified || state === 'granted' || ++looks > 120 ? state : undefined;
  }, 1000);
  bridge().requestLocalNetwork();
  return waiting;
}

/** Abre los ajustes de Creabel en Android (para dar a mano un permiso denegado para siempre). */
export const openAppSettings = () => bridge().openAppSettings();

// ---------- Si se cerró sola ----------

/** El error por el que se cerró sola la última vez, o '' si no lo hubo (o no es Android). */
export function lastCrash() {
  try { return String(native().lastCrash() || ''); } catch (err) { return ''; }
}

export function forgetCrash() {
  try { native().clearLastCrash(); } catch (err) { /* se borrará la próxima vez */ }
}
