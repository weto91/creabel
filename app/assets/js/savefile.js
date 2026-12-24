// Entregar al usuario lo que se exporta (copias de seguridad, Word, EPUB, hojas de cálculo…). Todo
// pasa por saveFile, que además avisa de dónde ha quedado:
//  - en Android se pregunta dónde guardarlo, con el selector del sistema (el teléfono, una tarjeta,
//    Drive…). La vista web no sabe descargar lo que crea la propia página (no hace nada, ni da
//    error), así que lo escribe la parte nativa (android.js);
//  - en Windows lo escribe la propia aplicación en la carpeta Descargas, sin pisar uno que ya
//    exista («nombre (1).zip»), y el aviso trae un botón que lo enseña en su carpeta;
//  - en un navegador, la descarga de siempre.
import { h } from './dom.js';
import { t } from './i18n.js';
import { toast } from './ui.js';
import { tauri, isApp, isAndroid, isDesktopApp } from './platform.js';
import * as android from './android.js';

/**
 * Guarda un archivo y avisa. Devuelve true si se ha guardado y false si el usuario lo cancela;
 * lanza un error si no se puede guardar.
 */
export async function saveFile(blob, filename) {
  if (isApp && isAndroid) {
    let name;
    try { name = await android.save(blob, filename); } catch (err) { throw new Error(t('files.saveFailed', { name: filename, error: err.message })); }
    if (name === null) return false;
    announce(t('files.savedAs', { name }));
    return true;
  }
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

// ---------- Abrir ----------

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
      await android.open(await blob(), name);
      return;
    }
  } catch (err) {
    console.warn('Creabel: no se ha podido abrir el archivo; se guarda', err);
  }
  await saveFile(await blob(), name || 'archivo');
}
