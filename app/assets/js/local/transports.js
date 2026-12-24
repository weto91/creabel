// Destinos de sincronización. Todos ofrecen lo mismo, con rutas relativas a su raíz:
//   list(dir)        → [{ name, dir, size }]  ([] si la carpeta no existe; size, si se sabe)
//   get(path)        → Uint8Array, o null si no existe
//   put(path, bytes) → crea las carpetas que falten
//   del(path)
//   check(dir)       → comprueba que se puede leer y escribir en esa carpeta (al conectar)
// «No existe» y «no se ha podido leer» son cosas distintas: lo segundo es siempre un error. Si
// un fallo de lectura se diera por carpeta vacía, parecería que el destino ha perdido los datos.
import { tauri } from '../platform.js';
import { openSession, SEAL } from './hubauth.js';

const dec = new TextDecoder();
/** Final del nombre de un archivo que aún se está escribiendo (el mismo que usa hub.rs). */
const PARTIAL = '.parcial';

function httpError(status, what) {
  const err = new Error(`${what}: ${status}`);
  err.code = status === 401 || status === 403 ? 'sync_auth' : status === 507 ? 'sync_full' : 'sync_http';
  err.status = status;
  return err;
}

// Lo que se espera a una petición entera. Conectar tiene su propio límite; este es para la que se
// queda a medias (se va la wifi mientras se sube una imagen): sin él no terminaría nunca y, como
// las sincronizaciones van de una en una, no volvería a haber ninguna. Es el tiempo de contestar
// más el de mover los datos por una conexión muy lenta.
const REPLY_MS = 60000;
const SLOWEST = 20; // bytes por milisegundo (20 kB por segundo)
const UNKNOWN_SIZE = 20 * 1024 * 1024; // para lo que llega sin decir cuánto ocupa
const timeFor = (bytes) => REPLY_MS + Math.ceil(bytes / SLOWEST);

/** Hace algo con un límite de tiempo. `fn` recibe la señal que corta la petición al pasarse. */
async function within(ms, fn) {
  const stop = new AbortController();
  let timer;
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`sin respuesta en ${Math.round(ms / 1000)} s`));
      stop.abort();
    }, ms);
  });
  try {
    return await Promise.race([fn(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

const b64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/**
 * WebDAV (también el PC emparejado, que habla lo mismo). `fetchImpl` es el fetch de Tauri (sin
 * las restricciones del navegador) o uno simulado en las pruebas. `insecure` acepta
 * certificados no válidos: solo si el usuario lo ha elegido. `secret`: el código del
 * emparejamiento con un PC; no se envía, se firma con él (ver hubauth.js).
 */
export function webdavTransport({ url, user = '', password = '', secret = '', root = '', insecure = false, fetchImpl }) {
  const doFetch = fetchImpl || (tauri() && tauri().http && tauri().http.fetch);
  if (!doFetch) throw Object.assign(new Error('Sin cliente HTTP'), { code: 'sync_unavailable' });
  const segments = String(root || '').split('/').map((s) => s.trim()).filter(Boolean);
  const server = String(url || '').trim().replace(/\/+$/, '');
  const base = server + '/' + segments.map(encodeURIComponent).join('/') + (segments.length ? '/' : '');
  const auth = !secret && user ? { Authorization: 'Basic ' + b64(user + ':' + password) } : {};
  const made = new Set();
  let session = null; // la conexión reconocida con el PC emparejado (una promesa mientras se abre)

  const enc = (path) => path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const headerOf = (res, name) => (res.headers && res.headers.get && res.headers.get(name)) || '';

  /**
   * Hace una petición y lee la respuesta: { ok, status, data (Uint8Array), seal }. Con `reads`
   * falso no se lee, porque no interesa (salvo la del PC emparejado, que va firmada entera).
   */
  async function send(target, { method, body, headers, reads }) {
    const size = body ? body.length || 0 : 0;
    try {
      const res = await within(timeFor(size), (signal) => doFetch(target, {
        method, body, headers,
        connectTimeout: 15000, signal,
        ...(insecure ? { danger: { acceptInvalidCerts: true, acceptInvalidHostnames: false } } : {}),
      }));
      const coming = Number(headerOf(res, 'content-length')) || UNKNOWN_SIZE;
      const data = secret || (reads && res.ok) ? new Uint8Array(await within(timeFor(coming), () => res.arrayBuffer())) : new Uint8Array(0);
      return { ok: res.ok, status: res.status, data, seal: headerOf(res, SEAL) };
    } catch (err) {
      // La causa real (sin respuesta, rechazada por el equipo, no permitida…), para enseñarla.
      const detail = String((err && (err.message || err)) || '').trim();
      const e = new Error(detail || 'sin respuesta');
      e.code = 'sync_network';
      e.detail = `${target.split('/').slice(0, 3).join('/')}: ${detail || 'sin respuesta'}`;
      throw e;
    }
  }

  /** Saluda al PC emparejado (una vez por conexión): hasta que no demuestra que lo es, no se le envía nada. */
  function greet() {
    if (!session) {
      const opening = openSession(secret, async (path) => {
        const res = await send(`${server}/${path}`, { method: 'GET', headers: {}, reads: true });
        return { status: res.status, text: dec.decode(res.data) };
      });
      session = opening;
      opening.catch(() => { if (session === opening) session = null; });
    }
    return session;
  }

  async function request(method, path, { body, headers = {}, dir = false, absolute = '', reads = false } = {}) {
    const target = absolute || base + enc(path) + (dir && path ? '/' : '');
    if (!secret) return send(target, { method, body, headers: { ...auth, ...headers }, reads });
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    for (let again = false; ; again = true) {
      const mine = greet();
      const known = await mine;
      const { at, header } = known.sign(method, new URL(target).pathname, bytes);
      const res = await send(target, { method, body: bytes, headers: { ...headers, Authorization: header }, reads });
      // El PC se ha reiniciado o ha olvidado esta conexión: se le vuelve a saludar, una vez.
      if (res.status === 401 && !again) { if (session === mine) session = null; continue; }
      if (res.status !== 401 && !known.check(res.seal, at, res.status, res.data)) {
        throw Object.assign(new Error('Respuesta sin firmar'), { code: 'sync_network', detail: `${server}: la respuesta no es del equipo emparejado` });
      }
      return res;
    }
  }

  async function mkdirs(path) {
    const parts = path.split('/').filter(Boolean);
    const all = [''];
    for (let i = 1; i <= parts.length; i++) all.push(parts.slice(0, i).join('/'));
    for (const dir of all) {
      if (made.has(dir)) continue;
      if (dir === '') {
        // La carpeta propia, nivel a nivel («Mis novelas/creabel»); la dirección del servidor ya existe.
        for (let i = 1; i <= segments.length; i++) {
          const res = await request('MKCOL', '', { absolute: server + '/' + segments.slice(0, i).map(encodeURIComponent).join('/') + '/' });
          if (!(res.status === 201 || res.status === 405 || res.status === 301 || res.status === 200)) throw httpError(res.status, 'MKCOL ' + segments.slice(0, i).join('/'));
        }
        made.add(dir);
        continue;
      }
      const res = await request('MKCOL', dir, { dir: true });
      // 201 creada; 405 o 301 ya existía.
      if (!(res.status === 201 || res.status === 405 || res.status === 301 || res.status === 200)) throw httpError(res.status, 'MKCOL ' + dir);
      made.add(dir);
    }
  }

  return {
    async list(dir) {
      const res = await request('PROPFIND', dir, {
        dir: true, headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
        body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>',
        reads: true,
      });
      if (res.status === 404) return [];
      if (res.status !== 207 && res.status !== 200) throw httpError(res.status, 'PROPFIND ' + dir);
      const xml = new DOMParser().parseFromString(dec.decode(res.data), 'application/xml');
      const out = [];
      const own = decodeURIComponent(new URL(base + enc(dir) + '/', 'http://x/').pathname).replace(/\/+$/, '');
      for (const r of xml.getElementsByTagNameNS('DAV:', 'response')) {
        const href = (r.getElementsByTagNameNS('DAV:', 'href')[0] || {}).textContent || '';
        let path;
        try { path = decodeURIComponent(new URL(href, base).pathname).replace(/\/+$/, ''); } catch (err) { continue; }
        if (!path || path === own) continue;
        const name = path.split('/').pop();
        const isDir = r.getElementsByTagNameNS('DAV:', 'collection').length > 0;
        const length = (r.getElementsByTagNameNS('DAV:', 'getcontentlength')[0] || {}).textContent;
        if (name) out.push({ name, dir: isDir, ...(!isDir && /^\s*\d+\s*$/.test(length || '') ? { size: Number(length) } : {}) });
      }
      return out;
    },
    async get(path) {
      const res = await request('GET', path, { reads: true });
      if (res.status === 404) return null;
      if (!res.ok) throw httpError(res.status, 'GET ' + path);
      return res.data;
    },
    async put(path, bytes) {
      const parent = path.split('/').slice(0, -1).join('/');
      await mkdirs(parent);
      const res = await request('PUT', path, { body: bytes, headers: { 'Content-Type': 'application/octet-stream' } });
      if (!(res.status >= 200 && res.status < 300)) throw httpError(res.status, 'PUT ' + path);
    },
    async del(path) {
      const res = await request('DELETE', path);
      if (!(res.ok || res.status === 404)) throw httpError(res.status, 'DELETE ' + path);
    },
    async check(dir = 'proyectos') {
      await mkdirs(dir);
      const probe = `${dir ? dir + '/' : ''}.prueba-${Date.now()}.txt`;
      await this.put(probe, new TextEncoder().encode('creabel'));
      const back = await this.get(probe);
      await this.del(probe);
      if (!back || dec.decode(back) !== 'creabel') throw Object.assign(new Error('No se ha podido leer lo escrito'), { code: 'sync_http' });
      return true;
    },
  };
}

/**
 * Carpeta de los datos de la aplicación (en el PC, la que comparte con el móvil emparejado).
 * `root` es relativa a la carpeta de datos de la aplicación.
 */
export function folderTransport(root) {
  const T = tauri();
  const fs = T && T.fs;
  if (!fs) throw Object.assign(new Error('Sin acceso a los archivos'), { code: 'sync_unavailable' });
  const baseDir = fs.BaseDirectory.AppLocalData;
  const full = (path) => [root, ...path.split('/').filter(Boolean)].join('/');
  const exists = (path) => fs.exists(full(path), { baseDir });
  /** Lee algo que puede no estar: `none` si no existe; si existe y no se puede leer, un error. */
  const read = async (path, none, fn) => {
    if (!(await exists(path))) return none;
    try {
      return await fn(full(path));
    } catch (err) {
      if (!(await exists(path))) return none; // se ha borrado mientras tanto
      throw Object.assign(new Error(`${path}: ${String((err && err.message) || err)}`), { code: 'sync_folder' });
    }
  };
  return {
    list: (dir) => read(dir, [], async (path) => (await fs.readDir(path, { baseDir }))
      .filter((e) => !e.name.endsWith(PARTIAL))
      .map((e) => ({ name: e.name, dir: !!e.isDirectory }))),
    get: (path) => read(path, null, (p) => fs.readFile(p, { baseDir })),
    async put(path, bytes) {
      const target = full(path);
      await fs.mkdir(target.split('/').slice(0, -1).join('/'), { baseDir, recursive: true });
      // Como en hub.rs: se escribe aparte y se cambia de nombre al final, para que el dispositivo
      // que esté leyendo la carpeta en ese momento no encuentre nunca un archivo a medias.
      const tmp = target + PARTIAL;
      try {
        await fs.writeFile(tmp, bytes, { baseDir });
        await fs.rename(tmp, target, { oldPathBaseDir: baseDir, newPathBaseDir: baseDir });
      } catch (err) {
        await fs.writeFile(target, bytes, { baseDir });
        try { await fs.remove(tmp, { baseDir }); } catch (e) { /* no llegó a crearse */ }
      }
    },
    async del(path) {
      try { await fs.remove(full(path), { baseDir, recursive: true }); } catch (err) { /* ya no estaba */ }
    },
    async check() { await fs.mkdir(full('proyectos'), { baseDir, recursive: true }); return true; },
  };
}

/** Destino en memoria, para las pruebas (un «servidor» compartido entre motores de prueba). */
export function memoryTransport(store = new Map()) {
  const norm = (p) => p.split('/').filter(Boolean).join('/');
  return {
    store,
    async list(dir) {
      const prefix = norm(dir) ? norm(dir) + '/' : '';
      const names = new Map();
      for (const [key, bytes] of store) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length).split('/');
        names.set(rest[0], rest.length > 1 ? { dir: true } : { dir: false, size: bytes.length });
      }
      return [...names].map(([name, x]) => ({ name, ...x }));
    },
    async get(path) { const v = store.get(norm(path)); return v ? new Uint8Array(v) : null; },
    async put(path, bytes) { store.set(norm(path), new Uint8Array(bytes)); },
    async del(path) { for (const key of [...store.keys()]) if (key === norm(path) || key.startsWith(norm(path) + '/')) store.delete(key); },
    async check() { return true; },
  };
}
