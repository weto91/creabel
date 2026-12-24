// Sincronización de proyectos entre dispositivos, por un «destino» compartido: un servidor
// WebDAV (el NAS, Nextcloud…), el PC emparejado por QR o, en el propio PC, la carpeta que
// comparte con el móvil. A todos se les habla igual (ver transports.js) y se guarda lo mismo:
//
//   <raíz>/proyectos/<id>/info.json                 nombre, palabras… (para verlo antes de traerlo)
//   <raíz>/proyectos/<id>/cambios/origen-<id>.txt   la marca de este destino (ver más abajo)
//   <raíz>/proyectos/<id>/cambios/<marca>.json      lo que cambió un dispositivo en un envío
//   <raíz>/proyectos/<id>/instantaneas/<marca>.json todo el proyecto, resumido
//   <raíz>/proyectos/<id>/archivos/creabel_<md5>.<ext>
//
// Cada dispositivo solo escribe archivos nuevos con su propia marca (nunca toca los de otro al
// escribir), así que da igual el orden en que lleguen: el motor junta campo a campo (ver
// engine.js). Cuando se acumulan muchos, uno de ellos los resume en una instantánea y borra
// los que ha resumido.
//
// Dos reglas para no perder nada:
//  - Lo que se recuerda de un destino (qué se le ha enviado) vale solo para ESE destino. Su marca
//    de origen lo identifica: si no es la que se conocía (otro servidor con la misma
//    configuración, o la carpeta se ha vaciado y otro dispositivo ya la ha vuelto a llenar), se
//    le envía todo el proyecto otra vez.
//  - Un archivo solo se da por recibido si se ha leído entero. El que llega a medias (otro
//    dispositivo lo está escribiendo) se vuelve a pedir en la siguiente sincronización y, mientras
//    tanto, no se borra al resumir. Y el que se quedó a medias en el destino lo vuelve a enviar
//    cualquiera que lo tenga entero.
import { md5 } from '../md5.js';
import { newId } from './engine.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const COMPACT_AT = 40; // archivos de cambios a partir de los cuales se resume

const stateKey = (target, pid) => `sync:${target}:${pid}`;
const isJson = (f) => !f.dir && /\.json$/.test(f.name);
const isOrigin = (f) => !f.dir && /^origen-[a-z0-9]+\.txt$/.test(f.name);

/** Un paquete de cambios, o null si no ha llegado entero. */
function readPack(bytes) {
  try {
    const pack = JSON.parse(dec.decode(bytes));
    return pack && typeof pack === 'object' ? pack : null;
  } catch (err) {
    return null;
  }
}

/** ¿Es el archivo que dice su nombre (creabel_<md5>.<ext>) o ha llegado a medias? */
function isWhole(name, bytes) {
  const m = /^creabel_([0-9a-f]{32})\./.exec(name);
  return !m || md5(bytes) === m[1];
}

/**
 * Sincroniza un proyecto con un destino. `engine` es el motor local; `transport`, el destino;
 * `target`, su nombre (para recordar qué se ha enviado y recibido). Devuelve un resumen.
 */
export async function syncProject(engine, transport, target, pid) {
  const base = `proyectos/${pid}`;
  const st = engine.kvGet(stateKey(target, pid)) || { published: '', applied: [] };
  const applied = new Set(st.applied || []);
  const wanted = new Set(st.wanted || []); // imágenes que aún no se han podido traer
  const sentFiles = new Set(); // archivos enviados en esta pasada
  const result = { pid, sent: 0, received: 0, merged: 0, files: 0, partial: 0 };

  // 1. Lo que hay en el destino, y si es el de la última vez.
  const listing = await transport.list(`${base}/cambios`);
  const changes = listing.filter(isJson).map((f) => 'cambios/' + f.name);
  const snaps = (await transport.list(`${base}/instantaneas`)).filter(isJson).map((f) => 'instantaneas/' + f.name);
  const remoteFiles = new Map((await transport.list(`${base}/archivos`)).filter((f) => !f.dir).map((f) => [f.name, f.size]));
  const present = new Set([...changes, ...snaps]);
  // Si dos dispositivos la ponen a la vez quedan dos: cuenta siempre la primera.
  let origin = listing.filter(isOrigin).map((f) => f.name).sort()[0];
  if (!origin) {
    origin = `origen-${newId(12)}.txt`;
    await transport.put(`${base}/cambios/${origin}`, enc.encode('creabel'));
  }
  const unknown = origin !== st.origin;
  if (unknown) st.published = '';

  /** Trae una imagen del destino. Si no está o ha llegado a medias, queda apuntada en `wanted`. */
  const fetchFile = async (file) => {
    if (await engine.files.has(file)) { wanted.delete(file); return; }
    const data = remoteFiles.has(file) ? await transport.get(`${base}/archivos/${file}`) : null;
    if (!data || !isWhole(file, data)) { wanted.add(file); return; }
    await engine.files.save(file, data);
    wanted.delete(file);
    result.files++;
  };

  /**
   * Vuelve a enviar los archivos que en el destino faltan o se quedaron a medias, si aquí están
   * enteros. Lo que se compara es el tamaño, cuando el destino lo dice. `st.resent` recuerda el
   * que decía al reenviar cada uno: hay servidores que no dan el real, y no hay que insistir.
   */
  const repair = async () => {
    const resent = {};
    for (const { name, size } of engine.projectFiles(pid)) {
      if (sentFiles.has(name)) continue;
      const there = remoteFiles.has(name);
      const seen = remoteFiles.get(name);
      if (there && (seen == null || !size || seen === size)) continue;
      if (there && (st.resent || {})[name] === seen) { resent[name] = seen; continue; }
      if (!(await engine.files.has(name))) continue;
      const bytes = await engine.files.read(name);
      if (!isWhole(name, bytes) || (there && bytes.length === seen)) continue;
      await transport.put(`${base}/archivos/${name}`, bytes);
      sentFiles.add(name);
      if (there) resent[name] = seen;
      result.files++;
    }
    st.resent = resent;
  };

  /** Envía lo cambiado aquí desde el último envío. */
  const send = async () => {
    const out = await engine.syncCollect(pid, st.published || '');
    if (!out.count) return out;
    for (const name of out.files) {
      if (remoteFiles.has(name) || sentFiles.has(name) || !(await engine.files.has(name))) continue;
      await transport.put(`${base}/archivos/${name}`, await engine.files.read(name));
      sentFiles.add(name);
      result.files++;
    }
    // Un envío completo lleva en su nombre a qué destino es: quien ya tuviera de otro sitio un
    // paquete con la misma marca (que no lo llevaba todo) no lo confunde con aquel.
    const full = st.published ? '' : '-' + origin.slice('origen-'.length, -'.txt'.length);
    const name = `cambios/${out.mark}${full}.json`;
    await transport.put(`${base}/${name}`, enc.encode(JSON.stringify({ format: 'creabel-sync', version: 1, project: pid, from: engine.device, ...out.pack })));
    applied.add(name);
    present.add(name);
    result.sent = out.count;
    return out;
  };

  /** Recibe lo que falta, las instantáneas primero y en el orden de sus marcas. */
  const receive = async () => {
    const pending = [...snaps.sort(), ...changes.sort()].filter((n) => !applied.has(n));
    for (const name of pending) {
      const bytes = await transport.get(`${base}/${name}`);
      if (!bytes) continue; // lo ha resumido otro dispositivo mientras tanto
      const pack = readPack(bytes);
      if (!pack) { result.partial++; continue; } // a medias: se vuelve a pedir la próxima vez
      // Los archivos que nombra, antes de juntar: así las imágenes se ven en cuanto aparecen.
      for (const img of pack.images || []) if (img.filename) await fetchFile(img.filename);
      const merged = await engine.syncMerge(pid, pack);
      if (merged.missingProject) continue; // llegará antes el paquete con el proyecto; se reintenta
      result.merged += merged.changed;
      applied.add(name);
      result.received++;
    }
    for (const file of [...wanted]) await fetchFile(file);
  };

  if (unknown) {
    // A un destino nuevo (o vaciado) se le envía todo después de recibir lo que tenga: así lo que
    // se envía ya va junto con lo de los demás. Si aquí no había nada de este proyecto, no hay
    // nada que enviar: lo acaba de dar el propio destino.
    const had = await engine.syncCollect(pid, '');
    await receive();
    if (had.count) st.published = (await send()).mark;
    else st.published = engine.localMark() === had.local ? engine.mark() : '';
  } else {
    // 2. Enviar (antes de recibir: así no se reenvía lo que se va a recibir ahora).
    const out = await send();
    // 3. Recibir. Lo recibido no hace falta reenviarlo a este mismo destino: se da por enviado, si
    //    aquí no se ha tocado nada desde que se reunió lo que se ha enviado. Lo escrito mientras se
    //    enviaba no iba en el paquete: entonces solo cuenta como enviado lo que sí iba.
    await receive();
    st.published = engine.localMark() === out.local ? engine.mark() : out.mark;
  }
  st.origin = origin;
  await repair();

  // 4. Resumen para quien vea el proyecto desde otro dispositivo.
  const info = engine.projectInfo(pid);
  if (info) await transport.put(`${base}/info.json`, enc.encode(JSON.stringify(info)));

  // 5. Resumir si se han acumulado muchos cambios. Solo se borra lo que ya está junto aquí, y
  //    cuando se ha comprobado que el resumen ha llegado entero.
  const ownList = [...present].filter((n) => applied.has(n));
  if (ownList.length > COMPACT_AT && info) {
    const all = await engine.syncCollect(pid, '');
    const snap = `instantaneas/${all.mark}.json`;
    const bytes = enc.encode(JSON.stringify({ format: 'creabel-sync', version: 1, project: pid, from: engine.device, snapshot: true, ...all.pack }));
    await transport.put(`${base}/${snap}`, bytes);
    const back = await transport.get(`${base}/${snap}`);
    if (back && back.length === bytes.length) {
      for (const name of ownList) {
        if (name === snap) continue;
        try { await transport.del(`${base}/${name}`); } catch (err) { /* otro dispositivo ya lo ha borrado */ }
        applied.delete(name);
        present.delete(name);
      }
    }
    applied.add(snap);
    present.add(snap);
  }

  // Se olvidan los nombres que ya no existen en el destino.
  st.applied = [...applied].filter((n) => present.has(n));
  st.wanted = [...wanted];
  st.last = new Date().toISOString();
  await engine.kvSet(stateKey(target, pid), st);
  return result;
}

/** Identificadores de los proyectos que hay en un destino (sin descargar nada más). */
export async function remoteProjectIds(transport) {
  return (await transport.list('proyectos')).filter((f) => f.dir).map((f) => f.name);
}

/** Proyectos que hay en un destino: [{ id, name, author, words, chapters, deleted }]. */
export async function remoteProjects(transport) {
  const out = [];
  for (const dir of (await transport.list('proyectos')).filter((f) => f.dir)) {
    const bytes = await transport.get(`proyectos/${dir.name}/info.json`);
    if (!bytes) continue;
    try { out.push({ ...JSON.parse(dec.decode(bytes)), id: dir.name }); } catch (err) { /* resumen ilegible */ }
  }
  return out;
}
