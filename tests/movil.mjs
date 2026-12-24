// Un Android de mentira: lo que MainActivity.kt ofrece a la página (window.CreabelAndroid), con las
// carpetas y los archivos en memoria. Se importa antes que nada de la aplicación, para que esta crea
// que está en un teléfono.
const events = new EventTarget();
globalThis.window = globalThis;
globalThis.__TAURI__ = {}; // dentro de la aplicación
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[name] = events[name].bind(events);
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Linux; Android 17)', language: 'es' }, configurable: true });
globalThis.FileReader = class {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((data) => { this.result = 'data:;base64,' + Buffer.from(data).toString('base64'); this.onload(); });
  }
};

/** Lo que pasa en el teléfono. Las pruebas lo leen y lo cambian. */
export const phone = {
  pick: 'novela.zip', // el nombre que elige el usuario al guardar, o null si cancela
  files: new Map(), // lo guardado con el selector: nombre → texto
  folders: new Map(), // carpetas con permiso: dirección → Map(nombre → texto)
  chooses: null, // la carpeta que elige el usuario, o null si cancela
  opened: [], printed: [],
  fail: '', // el error que da al escribir (sin espacio, sin permiso…)
  printFails: '',
  network: 'granted', // el permiso de red local
  answers: 'granted', // lo que contesta el usuario cuando se le pide
  asked: 0, // cuántas veces se le ha pedido
  open: new Map(), // lo que está a medio escribir
  crash: '',
};

const later = (name) => setTimeout(() => dispatchEvent(new Event(name)), 1);
const start = (id, done) => { phone.open.set(id, { parts: [], done }); };
const states = new Map();

globalThis.CreabelAndroid = {
  saveStart(id, name) {
    setTimeout(() => {
      if (phone.pick === null) states.set(id, 'cancelled');
      else { states.set(id, 'ready\n' + (phone.pick || name)); start(id, (text) => phone.files.set(phone.pick || name, text)); }
      dispatchEvent(new Event('creabel:save'));
    }, 1);
  },
  saveState: (id) => states.get(id) || 'waiting',
  saveChunk(id, base64) {
    if (phone.fail) return phone.fail;
    phone.open.get(id).parts.push(Buffer.from(base64, 'base64'));
    return '';
  },
  saveEnd(id) {
    const file = phone.open.get(id);
    file.done(Buffer.concat(file.parts).toString());
    phone.open.delete(id);
    return '';
  },
  saveAbort(id) { phone.open.delete(id); },
  tempStart(id, name) { start(id, (text) => states.set(id, { name, text })); return ''; },
  tempOpen(id) { if (phone.fail) return phone.fail; phone.opened.push(states.get(id)); return ''; },
  tempPrint(id, title, width, height) {
    if (!phone.printFails) phone.printed.push({ title, width, height, text: states.get(id).text });
    states.set(id, phone.printFails ? 'error\n' + phone.printFails : 'done');
    later('creabel:save');
  },
  treePick(id) { states.set(id, phone.chooses ? `ready\n${phone.chooses}\nCopias` : 'cancelled'); later('creabel:save'); },
  treeState: (id) => states.get(id) || 'waiting',
  treeCheck: (uri) => (phone.folders.has(uri) ? phone.fail : 'java.io.FileNotFoundException: ' + uri),
  treeList: (uri) => (phone.folders.has(uri) ? ['ok', ...phone.folders.get(uri).keys()].join('\n') : 'error\njava.io.FileNotFoundException'),
  treeStart(id, uri, name) {
    if (!phone.folders.has(uri)) return 'java.io.FileNotFoundException';
    start(id, (text) => phone.folders.get(uri).set(name, text));
    return '';
  },
  treeRemove(uri, name) { phone.folders.get(uri).delete(name); return ''; },
  treeRelease(uri) { phone.folders.delete(uri); },
  lastCrash: () => phone.crash,
  clearLastCrash() { phone.crash = ''; },
  localNetworkState: () => phone.network,
  requestLocalNetwork() { phone.asked++; phone.network = phone.answers; later('creabel:local-network'); },
  openAppSettings() {},
};
