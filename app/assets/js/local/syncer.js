// Sincronización de la aplicación: la configuración (con qué destinos), la sincronización
// automática y el emparejamiento de dispositivos por QR. Se sincronizan siempre todos los
// proyectos: estar conectados quiere decir tener los mismos proyectos (ver runSync).
//
// Todo lo que define una conexión (qué equipo es, cómo se conecta y se desconecta, qué pasa si
// ahora no responde) se decide aquí; la pantalla (pages/syncsettings.js) solo pregunta y lo enseña.
//
// Destinos posibles (cada usuario elige los suyos):
//  - un servidor WebDAV (su NAS, Nextcloud, un servicio en la nube…), por http o https, y con
//    certificados no válidos solo si lo marca expresamente;
//  - un equipo emparejado: el PC enseña un código QR y el móvil (u otro equipo) lo escanea o lo
//    escribe; a partir de ahí se sincronizan cuando están en la misma red (o por una VPN);
//  - en el propio PC, la carpeta que comparte con los dispositivos emparejados.
import { isApp, isDesktopApp, isAndroid, tauri, invoke } from '../platform.js';
import { needPermission } from '../permissions.js';
import { openServer } from '../webdavserver.js';
import { reachable, localNetworkAllowed, whyUnreachable, localIp } from './network.js';
import { localEngine } from '../api.js';
import { store } from '../store.js';
import { syncProject, remoteProjects, remoteProjectIds } from './sync.js';
import { webdavTransport, folderTransport } from './transports.js';
import { newId } from './engine.js';
import { md5 } from '../md5.js';

const CONFIG = 'syncConfig';
const EVERY = 3 * 60 * 1000;
const AFTER_CHANGE = 30 * 1000;
export const HUB_PORT = 47823;

const listeners = new Set();
const status = { running: false, at: '', results: {}, errors: {} };

const defaults = () => ({
  name: isAndroid ? 'Android' : 'Windows',
  webdav: { enabled: false, url: '', user: '', password: '', root: 'creabel', insecure: false },
  peers: [],
  hub: { enabled: false, port: HUB_PORT, token: '' },
});

export const syncAvailable = () => isApp && !!localEngine();

/**
 * Añade un equipo a una lista de equipos. El mismo PC puede llegar de dos maneras (por el QR, con
 * el identificador del dispositivo, o escribiendo su dirección y su código): es el mismo si
 * coincide el identificador o el código, y entonces se pone al día el que ya estaba en vez de
 * tenerlo dos veces. Devuelve { peers, peer }.
 */
function mergePeer(list, peer) {
  const same = (p) => p.id === peer.id || (!!peer.token && p.token === peer.token);
  const old = list.find(same);
  if (!old) return { peers: [...list, peer], peer };
  const hosts = [...new Set([...(peer.hosts || []), ...(old.hosts || [])])].slice(0, 6);
  const merged = { ...old, ...peer, id: old.id, hosts };
  const at = list.indexOf(old);
  return { peers: list.map((p, i) => (i === at ? merged : p)).filter((p, i) => i === at || !same(p)), peer: merged };
}

export function syncConfig() {
  const eng = localEngine();
  const saved = (eng && eng.kvGet(CONFIG)) || {};
  const d = defaults();
  const peers = (saved.peers || []).reduce((list, p) => mergePeer(list, p).peers, []);
  return { ...d, ...saved, webdav: { ...d.webdav, ...(saved.webdav || {}) }, hub: { ...d.hub, ...(saved.hub || {}) }, peers };
}

export async function saveSyncConfig(patch) {
  const next = { ...syncConfig(), ...patch };
  await localEngine().kvSet(CONFIG, next);
  emit();
  return next;
}

export const syncStatus = () => ({ ...status, results: { ...status.results }, errors: { ...status.errors } });
export function onSyncStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) { try { fn(syncStatus()); } catch (err) { console.error(err); } } }

// ---------- Destinos ----------

/**
 * La huella del código de emparejamiento con la que el móvil pregunta por el PC en la red (ver
 * hub.rs): el código no viaja por difusión.
 */
const hubKey = (token) => md5('creabel:' + String(token || ''));

/** Busca en la red el PC de este emparejamiento. Devuelve sus direcciones (o [] si no contesta). */
async function discover(peer) {
  try {
    const found = await invoke('discover_peer', { key: hubKey(peer.token), port: Number(peer.port) || HUB_PORT, hints: peer.hosts || [] });
    return Array.isArray(found) ? found.map(String) : [];
  } catch (err) {
    return [];
  }
}

/** La conexión con un equipo emparejado en una de sus direcciones. */
const connectTo = (host, peer) => webdavTransport({ url: `http://${host}:${Number(peer.port) || HUB_PORT}`, secret: peer.token, root: '' });

/** ¿Es el equipo emparejado el que está en esa dirección? (Lo demuestra al saludarle: ver hubauth.js.) */
async function isPeer(host, peer) {
  try { await connectTo(host, peer).list(''); return true; } catch (err) { return false; }
}

/**
 * Si el PC ha cambiado de dirección (el router le ha dado otra), la busca en la red y la guarda.
 * Cambia peer.hosts. Devuelve { found, moved } o null si no lo encuentra.
 */
async function relocate(peer) {
  // A la pregunta puede contestar cualquiera: solo cuentan los que demuestran que tienen el código.
  const found = [];
  for (const ip of await discover(peer)) if (await isPeer(ip, peer)) found.push(ip);
  if (!found.length) return null;
  const old = peer.hosts || [];
  const hosts = [...found, ...old.filter((h) => !found.includes(h))].slice(0, 6);
  const moved = found.some((ip) => !old.includes(ip));
  peer.hosts = hosts;
  if (moved) {
    const cfg = syncConfig();
    if (cfg.peers.some((p) => p.id === peer.id)) await saveSyncConfig({ peers: cfg.peers.map((p) => (p.id === peer.id ? { ...p, hosts } : p)) });
  }
  return { found, moved };
}

/**
 * Un equipo emparejado: prueba sus direcciones por orden y se queda con la que responda. Si no
 * responde ninguna, lo busca en la red (una vez) y lo vuelve a intentar con la dirección nueva.
 */
function peerTransport(peer, { ask = false } = {}) {
  let current = 0;
  let relocated = false;
  // Una conexión por dirección: la primera petición a cada una la abre y las demás la aprovechan.
  const open = new Map();
  const make = (host) => {
    if (!open.has(host)) open.set(host, connectTo(host, peer));
    return open.get(host);
  };
  // En esa dirección no hay nadie, o hay otro equipo: se prueba con la siguiente.
  const elsewhere = (err) => err.code === 'sync_network' || err.code === 'sync_old_peer';
  const attempt = async (method, args) => {
    const hosts = peer.hosts || [];
    const details = [];
    let code = 'sync_network';
    for (let n = 0; n < hosts.length; n++) {
      const i = (current + n) % hosts.length;
      try {
        const out = await make(hosts[i])[method](...args);
        current = i;
        return out;
      } catch (err) {
        if (!elsewhere(err)) throw err;
        if (err.code === 'sync_old_peer') code = err.code;
        details.push(err.detail || err.message);
      }
    }
    throw Object.assign(new Error('Sin respuesta'), { code, detail: details.join(' · ') || 'sin direcciones' });
  };
  const tries = (method) => async (...args) => {
    try {
      return await attempt(method, args);
    } catch (err) {
      if (!elsewhere(err) || relocated) throw err;
      relocated = true;
      if (!(await relocate(peer))) throw err;
      current = 0;
      return attempt(method, args);
    }
  };
  return reachable({ list: tries('list'), get: tries('get'), put: tries('put'), del: tries('del'), check: tries('check') }, { local: true, ask });
}

/**
 * Los destinos configurados: [{ key, label, make() }]. El destino se prepara con make() dentro
 * del control de errores de quien lo use: si uno falla, los demás siguen.
 */
export function syncTargets(cfg = syncConfig()) {
  const out = [];
  if (cfg.webdav.enabled && cfg.webdav.url) {
    out.push({ key: 'webdav', label: cfg.webdav.url, make: () => openServer(cfg.webdav) });
  }
  for (const peer of cfg.peers) out.push({ key: 'peer:' + peer.id, label: peer.name || peer.hosts.join(', '), make: () => peerTransport(peer) });
  if (isDesktopApp && cfg.hub.enabled) out.push({ key: 'hub', label: 'hub', make: () => folderTransport('hub') });
  return out;
}

/** Comprueba un servidor WebDAV (sin guardarlo). Lanza un error si no se puede usar. */
export const checkWebdav = (settings) => openServer(settings, { ask: true }).check();

export const saveWebdav = (settings) => saveSyncConfig({ webdav: { ...settings, enabled: true } });

export const disconnectWebdav = () => saveSyncConfig({ webdav: { ...syncConfig().webdav, enabled: false, url: '', user: '', password: '' } });

/**
 * Diagnóstico de un equipo emparejado: prueba cada una de sus direcciones por separado y, si no
 * responde ninguna, lo busca en la red (y guarda la dirección nueva si la tiene).
 * Devuelve { results: [{ host, ok, projects, reason, code, detail, found }], localIp, searched }.
 * found: la dirección se ha encontrado preguntando a la red. searched: se ha buscado en la red.
 * Con `ask` falso no pide el permiso de red (se acaba de pedir).
 */
export async function probePeer(peer, { ask = true } = {}) {
  const port = Number(peer.port) || HUB_PORT;
  const probeHost = async (host) => {
    const tcp = await whyUnreachable(host, port);
    if (tcp) return { host, ok: false, reason: tcp.reason, code: 'sync_network', detail: tcp.message };
    try {
      const shared = await remoteProjects(connectTo(host, peer));
      return { host, ok: true, projects: shared.filter((p) => !p.deleted).map((p) => p.name || p.id), reason: '', detail: '' };
    } catch (err) {
      return { host, ok: false, reason: err.code === 'sync_auth' ? 'auth' : err.code === 'sync_old_peer' ? 'old' : 'other', code: err.code || '', detail: String(err.detail || err.message || err) };
    }
  };
  // Sin el permiso de red local (Android 17), Android no deja ni intentarlo.
  if (ask) await needPermission('localNetwork');
  if (!localNetworkAllowed()) {
    return { results: (peer.hosts || []).map((host) => ({ host, ok: false, reason: 'permission', code: 'sync_local_network', detail: '' })), localIp: '', searched: false };
  }
  const results = [];
  for (const host of peer.hosts || []) results.push(await probeHost(host));
  let searched = false;
  if (!results.some((r) => r.ok)) {
    searched = true;
    const r = await relocate(peer);
    if (r) {
      for (const host of r.found) {
        const res = { ...(await probeHost(host)), found: true };
        const i = results.findIndex((x) => x.host === host);
        if (i >= 0) results.splice(i, 1);
        results.unshift(res);
      }
    }
  }
  return { results, localIp: await localIp(), searched };
}

/**
 * En el PC: comprueba que la carpeta compartida responde, desde el propio equipo, y dice qué
 * proyectos ofrece a los demás dispositivos (nombres).
 */
export async function probeHub() {
  const cfg = syncConfig();
  const shared = await remoteProjects(connectTo('127.0.0.1', { port: cfg.hub.port, token: cfg.hub.token }));
  return shared.filter((p) => !p.deleted).map((p) => p.name || p.id);
}

// ---------- Sincronizar ----------

let running = null; // la sincronización en marcha
let waiting = null; // la siguiente (las peticiones que llegan mientras tanto se juntan en una)

/**
 * Sincroniza ahora con todos los destinos (o solo con `target`, la clave de una conexión).
 * Devuelve una promesa que se cumple cuando ha terminado (si ya había una en marcha, cuando
 * termine la siguiente, que es completa e incluye lo pedido).
 */
export function syncNow({ target = null } = {}) {
  if (!syncAvailable()) return Promise.resolve(status);
  if (!running) {
    running = runSync({ target }).finally(() => { running = null; });
    return running;
  }
  if (!waiting) waiting = running.then(() => { waiting = null; return syncNow(); });
  return waiting;
}

/**
 * Se sincroniza TODO: estar conectados quiere decir tener los mismos proyectos. Con cada destino,
 * los proyectos de este dispositivo (también los de la papelera), los que hay en el destino
 * (así llegan solos los nuevos de los demás) y los borrados definitivamente aquí que sigan allí
 * (para que el borrado llegue a los demás y no vuelvan a aparecer).
 */
async function runSync({ target: only = null } = {}) {
  const eng = localEngine();
  const cfg = syncConfig();
  const all = syncTargets(cfg);
  const targets = only ? all.filter((x) => x.key === only) : all;
  status.noTargets = !all.length;
  if (!targets.length) { emit(); return status; }
  status.running = only || true;
  emit();
  let merged = 0;
  const known = new Set(eng.projects().map((p) => p.id));
  for (const target of targets) {
    try {
      const results = [];
      const failed = []; // proyectos que no se han podido sincronizar: [{ pid, err }]
      const transport = target.make();
      const remote = await remoteProjectIds(transport);
      const buried = new Set(eng.buriedProjects());
      const pids = [...new Set([
        ...eng.projects().map((p) => p.id),
        ...remote,
        ...[...buried].filter((pid) => remote.includes(pid)),
      ])];
      for (const pid of pids) {
        try {
          const r = await syncProject(eng, transport, target.key, pid);
          merged += r.merged;
          results.push(r);
        } catch (err) {
          // Si lo que falla es el destino no hay nada más que hacer con él; si es este proyecto,
          // los demás se sincronizan igual y al final se dice cuáles no.
          if (err && err.code === 'sync_auth') throw err;
          if (!(err && err.status)) await remoteProjectIds(transport);
          console.warn('Creabel: sincronización del proyecto', pid, err);
          failed.push({ pid, err });
        }
      }
      status.results[target.key] = { at: new Date().toISOString(), results };
      delete status.errors[target.key];
      if (failed.length) {
        const nameOf = new Map(eng.projects().map((p) => [p.id, p.name]));
        throw Object.assign(new Error(String(failed[0].err.message || failed[0].err)), {
          code: failed[0].err.code || '', detail: failed[0].err.detail || '', projects: failed.map((f) => nameOf.get(f.pid) || f.pid),
        });
      }
    } catch (err) {
      console.warn('Creabel: sincronización con', target.key, err);
      status.errors[target.key] = { at: new Date().toISOString(), code: err.code || '', message: String(err.message || err), detail: err.detail || '', projects: err.projects || [] };
    }
  }
  status.running = false;
  status.at = new Date().toISOString();
  emit();
  if (merged) {
    // Lo abierto se pone al día; si ha llegado un proyecto nuevo, la lista también.
    if (store.project) store.sync();
    const arrived = eng.projects().some((p) => !known.has(p.id));
    window.dispatchEvent(new CustomEvent('creabel:synced', { detail: { merged, arrived } }));
  }
  return status;
}

/** Los proyectos de este dispositivo (sin los de la papelera): [{ id, name }]. */
export const localProjects = () => {
  const eng = localEngine();
  return eng ? eng.projects().filter((p) => !p.deleted) : [];
};

// ---------- Emparejar (QR) ----------

const prettyCode = (token) => token.toUpperCase().match(/.{1,4}/g).join('-');
const cleanCode = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Abre la carpeta compartida (o, si ya lo está, le cambia el código). */
const startHub = (hub) => invoke('hub_start', { port: Number(hub.port) || HUB_PORT, token: hub.token, key: hubKey(hub.token) });

/**
 * En el PC: abre (o cierra) la carpeta compartida con los dispositivos emparejados. Si no se
 * puede abrir, queda desactivada y lanza el error.
 */
export async function setHub(enabled) {
  const cfg = syncConfig();
  const hub = { ...cfg.hub, enabled };
  if (enabled && !hub.token) hub.token = newId(20);
  await saveSyncConfig({ hub });
  if (enabled) {
    try {
      await startHub(hub);
    } catch (err) {
      await saveSyncConfig({ hub: { ...syncConfig().hub, enabled: false } });
      // Lo que falla en la parte nativa llega como texto.
      const e = err instanceof Error ? err : new Error(String(err));
      throw Object.assign(e, { code: e.code || 'hub' });
    }
    // Se rellena ya la carpeta compartida con los proyectos: si no, el otro dispositivo no
    // encontraría nada hasta la siguiente sincronización automática.
    syncNow();
  } else {
    await invoke('hub_stop');
  }
  return hub;
}

/** Cambia el código: los dispositivos ya emparejados tendrán que volver a emparejarse. */
export async function renewHubCode() {
  const cfg = syncConfig();
  const hub = { ...cfg.hub, token: newId(20) };
  await saveSyncConfig({ hub });
  if (hub.enabled) await startHub(hub);
  return hub;
}

/**
 * Lo que enseña el PC para emparejar: { text (para el QR), addresses: [{ ip, name }], port, code, svg }.
 * Las direcciones vienen sin los adaptadores virtuales (máquinas virtuales, WSL…) y con las de la
 * red de casa primero.
 */
export async function pairingInfo() {
  const cfg = syncConfig();
  const eng = localEngine();
  let addresses = [];
  try { addresses = await invoke('hub_addresses'); } catch (err) { addresses = []; }
  addresses = (addresses || []).map((a) => (typeof a === 'string' ? { ip: a, name: '' } : { ip: String(a.ip), name: String(a.name || '') }));
  const port = Number(cfg.hub.port) || HUB_PORT;
  const text = `creabel://emparejar?v=1&d=${eng.device}&n=${encodeURIComponent(cfg.name)}&h=${addresses.map((a) => a.ip).join(',')}&p=${port}&k=${cfg.hub.token}`;
  let svg = '';
  try { svg = await invoke('qr_svg', { text }); } catch (err) { svg = ''; }
  return { text, addresses, port, code: prettyCode(cfg.hub.token), svg };
}

/** Lee un código de emparejamiento (el texto del QR). */
export function parsePairing(text) {
  const m = /^creabel:\/\/emparejar\?(.*)$/.exec(String(text || '').trim());
  if (!m) return null;
  const q = new URLSearchParams(m[1]);
  const hosts = (q.get('h') || '').split(',').map((h) => h.trim()).filter(Boolean);
  if (!hosts.length || !q.get('k')) return null;
  return { id: q.get('d') || newId(8), name: q.get('n') || hosts[0], hosts, port: Number(q.get('p')) || HUB_PORT, token: cleanCode(q.get('k')) };
}

/** Lo escrito a mano (dirección, código y nombre) como equipo, o null si no vale. */
export function typedPairing({ address, code, name }) {
  const m = /^\s*([^:\s]+)(?::(\d+))?\s*$/.exec(address || '');
  const token = cleanCode(code);
  if (!m || token.length < 12) return null;
  return { id: 'm' + token.slice(0, 7), name: String(name || '').trim() || m[1], hosts: [m[1]], port: Number(m[2]) || HUB_PORT, token };
}

/**
 * Empareja un equipo: lo comprueba y lo guarda. Si ahora no responde se guarda igualmente (se le
 * seguirá buscando en cada sincronización, también si cambia de dirección); con cualquier otro
 * error no se guarda. Devuelve { peer, reached, key }: el equipo tal como ha quedado guardado, si
 * ha respondido y la clave de su conexión, para sincronizarla ya (syncNow).
 */
export async function connectPeer(candidate) {
  let reached = true;
  try {
    await peerTransport(candidate, { ask: true }).check();
  } catch (err) {
    if (err.code !== 'sync_network' && err.code !== 'sync_local_network') throw err;
    reached = false;
  }
  const { peers, peer } = mergePeer(syncConfig().peers, candidate);
  await saveSyncConfig({ peers });
  return { peer, reached, key: 'peer:' + peer.id };
}

export async function removePeer(id) {
  const cfg = syncConfig();
  await saveSyncConfig({ peers: cfg.peers.filter((p) => p.id !== id) });
}

/** En Android: escanea el QR con la cámara. Devuelve el texto leído, o null si se cancela o no hay permiso. */
export async function scanCode() {
  if (!(await needPermission('camera'))) return null;
  const T = tauri();
  const scanner = T && T.barcodeScanner;
  let result;
  try {
    result = scanner && scanner.scan
      ? await scanner.scan({ formats: [scanner.Format ? scanner.Format.QRCode : 'QR_CODE'], windowed: false })
      : await invoke('plugin:barcode-scanner|scan', { formats: ['QR_CODE'], windowed: false });
  } catch (err) {
    if (/cancel/i.test(String((err && err.message) || err))) return null;
    throw err;
  }
  return result && result.content ? result.content : null;
}

// ---------- Arranque ----------

let started = false;
let changeTimer = null;

export function startAutoSync() {
  if (started || !syncAvailable()) return;
  started = true;
  const eng = localEngine();
  const cfg = syncConfig();
  // En el PC, la carpeta compartida vuelve a abrirse al arrancar si estaba activada.
  if (isDesktopApp && cfg.hub.enabled && cfg.hub.token) {
    startHub(cfg.hub).catch((err) => {
      status.errors.hub = { at: new Date().toISOString(), code: 'hub', message: String(err.message || err) };
      emit();
    });
  }
  setTimeout(() => syncNow(), 4000);
  setInterval(() => syncNow(), EVERY);
  eng.on((evt) => {
    if (evt.type !== 'local') return;
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => syncNow(), AFTER_CHANGE);
  });
  // Al dejar la aplicación en segundo plano (o cerrarla en el móvil), se envía lo pendiente.
  document.addEventListener('visibilitychange', () => { if (document.hidden) syncNow(); });
  window.addEventListener('online', () => syncNow());
}
