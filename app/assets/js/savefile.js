// Entregar al usuario lo que se exporta (copias de seguridad, Word, EPUB, hojas de cálculo…). Todo
// pasa por saveFile, que además avisa de dónde ha quedado:
//  - en Android se pregunta dónde guardarlo, con el selector del sistema (el teléfono, una tarjeta,
//    Drive…). La vista web no sabe descargar lo que crea la propia página (no hace nada, ni da
//    error), así que lo escribe la parte nativa (MainActivity.kt), por trozos;
//  - en Windows lo escribe la propia aplicación en la carpeta Descargas, sin pisar uno que ya
//    exista («nombre (1).zip»), y el aviso trae un botón que lo enseña en su carpeta;
//  - en un navegador, la descarga de siempre.
import { h } from './dom.js';
import { t } from './i18n.js';
import { toast } from './ui.js';
import { blobToDataUrl, uid } from './text.js';
import { tauri, isApp, isAndroid, isDesktopApp } from './platform.js';

const CHUNK = 384 * 1024; // múltiplo de 3: cada trozo en base64 va entero

/**
 * Guarda un archivo y avisa. Devuelve true si se ha guardado y false si el usuario lo cancela;
 * lanza un error si no se puede guardar.
 */
export async function saveFile(blob, filename) {
  if (isApp && isAndroid) return saveWithPicker(blob, filename);
  if (isDesktopApp) {
    try {
      await saveToDownloads(blob, filename);
      return true;
    } catch (err) {
      // Falta el permiso, no hay carpeta Descargas…
      console.warn('Creabel: no se ha podido guardar en Descargas; se usa la descarga normal', err);
      browserDownload(blob, filename);
      announce(t('files.saved', { name: filename }));
      return true;
    }
  }
  browserDownload(blob, filename);
  toast(t('export.done'), 'success');
  return true;
}

/** El aviso de «guardado» y, si se puede, el botón que enseña el archivo en su carpeta. */
function announce(text, reveal = null) {
  const node = h('span.toast-saved',
    h('span', text),
    reveal ? h('button.toast-action', { type: 'button', onclick: () => reveal() }, t('files.reveal')) : null);
  toast(node, 'success', reveal ? 12000 : 6000);
}

/** La descarga del navegador: el archivo va a donde el navegador guarde las descargas. */
function browserDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- Windows ----------

/** «novela.creabel.zip» → «novela (2).creabel.zip». */
function numbered(filename, n) {
  const dot = filename.indexOf('.');
  return dot > 0 ? `${filename.slice(0, dot)} (${n})${filename.slice(dot)}` : `${filename} (${n})`;
}

async function saveToDownloads(blob, filename) {
  const T = tauri();
  const fs = T && T.fs;
  if (!fs || !fs.writeFile || !fs.BaseDirectory) throw new Error('fs-unavailable');
  const baseDir = fs.BaseDirectory.Download;
  let name = filename;
  for (let n = 1; n < 500 && await fs.exists(name, { baseDir }); n++) name = numbered(filename, n);
  await fs.writeFile(name, new Uint8Array(await blob.arrayBuffer()), { baseDir });
  let full = '';
  try { full = await T.path.join(await T.path.downloadDir(), name); } catch (err) { full = ''; }
  const canReveal = full && T.opener && T.opener.revealItemInDir;
  announce(t('files.saved', { name }), canReveal ? () => T.opener.revealItemInDir(full).catch((err) => console.error(err)) : null);
}

// ---------- Android ----------

/**
 * Espera a que el usuario elija en un selector de Android (o cancele). `read` da lo que responde la
 * parte nativa: el estado y, en las líneas siguientes, el detalle. Devuelve { state, detail }.
 */
export function waitForAnswer(read) {
  return new Promise((resolve) => {
    const check = () => {
      const [state, ...detail] = String(read() || 'waiting').split('\n');
      if (state === 'waiting') return;
      window.removeEventListener('creabel:save', check);
      clearInterval(timer);
      resolve({ state, detail: detail.join('\n') });
    };
    window.addEventListener('creabel:save', check);
    // Por si el aviso no llegara a la página (estaba en segundo plano mientras se elegía).
    const timer = setInterval(check, 500);
  });
}

/**
 * Escribe un archivo, por trozos, en lo que la parte nativa tiene abierto con ese `id`. Devuelve ''
 * o el error; si falla, no queda a medias.
 */
export async function pushBlob(bridge, id, blob) {
  let error = '';
  try {
    for (let at = 0; at < blob.size && !error; at += CHUNK) {
      const url = await blobToDataUrl(blob.slice(at, at + CHUNK));
      error = bridge.saveChunk(id, url.slice(url.indexOf(',') + 1));
    }
    if (!error) error = bridge.saveEnd(id);
  } catch (err) {
    error = String((err && err.message) || err);
  }
  if (error) bridge.saveAbort(id);
  return error;
}

// ---------- Abrir e imprimir ----------

// Lo que se abre con otro programa. Lo demás que hubiera entre los adjuntos (llegado de una copia o
// de otro equipo) se ofrece solo para guardar.
const OPENABLE = /\.(pdf|png|jpe?g|gif|webp)$/i;

/**
 * Abre un archivo del proyecto con el programa que el sistema tenga para él. Si no se puede (no hay
 * ninguno, no es de los conocidos), se ofrece guardarlo. `blob` es una función que da su contenido.
 */
export async function openFile({ name, url, blob }) {
  try {
    if (isDesktopApp) {
      // De http://asset.localhost/C%3A%5C… a la ruta del archivo.
      const path = decodeURIComponent(new URL(url).pathname.slice(1));
      if (OPENABLE.test(path)) { await tauri().opener.openPath(path); return; }
    } else if (isAndroid && OPENABLE.test(name || '')) {
      const bridge = window.CreabelAndroid;
      const error = bridge.tempOpen(await tempFile(bridge, name, await blob()));
      if (!error) return;
      throw new Error(error);
    }
  } catch (err) {
    console.warn('Creabel: no se ha podido abrir el archivo; se guarda', err);
  }
  await saveFile(await blob(), name || 'archivo');
}

/** Android: deja un archivo en la carpeta temporal de la aplicación. Devuelve su identificador. */
async function tempFile(bridge, name, blob) {
  const id = uid();
  const error = bridge.tempStart(id, name) || await pushBlob(bridge, id, blob);
  if (error) throw new Error(error);
  return id;
}

/**
 * Android: abre el diálogo de impresión del sistema (desde ahí se guarda como PDF) con un documento
 * HTML. La vista web no tiene window.print(): lo imprime la parte nativa. Medidas de la página en mm.
 */
export async function printOnAndroid(html, title, { width = 0, height = 0 } = {}) {
  const bridge = window.CreabelAndroid;
  if (!bridge || typeof bridge.tempPrint !== 'function') throw new Error(t('error.unknown'));
  const id = await tempFile(bridge, 'imprimir.html', html);
  bridge.tempPrint(id, title, width, height);
  const { state, detail } = await waitForAnswer(() => bridge.saveState(id));
  bridge.saveAbort(id);
  if (state === 'error') throw new Error(detail || t('error.unknown'));
}

async function saveWithPicker(blob, filename) {
  const bridge = window.CreabelAndroid;
  const fail = (error) => new Error(t('files.saveFailed', { name: filename, error: error || '' }));
  if (!bridge || typeof bridge.saveStart !== 'function') throw fail('CreabelAndroid');
  const id = uid();
  bridge.saveStart(id, filename);
  const place = await waitForAnswer(() => bridge.saveState(id));
  if (place.state !== 'ready') {
    bridge.saveAbort(id);
    if (place.state === 'cancelled') return false;
    throw fail(place.detail || place.state);
  }
  const error = await pushBlob(bridge, id, blob);
  if (error) throw fail(error);
  announce(t('files.savedAs', { name: place.detail || filename }));
  return true;
}
