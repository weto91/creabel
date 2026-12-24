// Cliente de la API. Todas las llamadas pasan por aquí, y quien responde es el motor local
// (local/engine.js): en la aplicación (Windows y Android) guarda en SQLite y en el disco del
// dispositivo; en un navegador, con ?mock en la URL, en el almacenamiento del navegador (solo para
// probar la interfaz).
//
// En Windows puede haber varias ventanas abiertas: solo la principal tiene el motor; las demás
// le mandan cada llamada y esperan su respuesta (windows.js), como si fuera un servidor.
import { isApp, isSecondaryWindow } from './platform.js';

let local = null;
let remote = null; // en una ventana secundaria: { call(method, route, body, query), imageBlob(img) }
let afterWrite = null; // en la principal: aviso a las demás ventanas de que algo ha cambiado

export class ApiError extends Error {
  constructor(code, message, status) {
    super(message || code);
    this.code = code;
    this.status = status || 0;
  }
}

/** `adapter`: dónde guardar, si no es el sitio de siempre (las pruebas usan memoryAdapter). */
export async function initApi({ adapter = null } = {}) {
  if (isSecondaryWindow) {
    remote = (await import('./windows.js')).remoteEngine();
    return;
  }
  if (!adapter && !isApp && !new URLSearchParams(location.search).has('mock')) {
    throw new ApiError('not_app', 'Fuera de la aplicación, la interfaz solo se abre en modo de prueba: añade ?mock a la dirección.');
  }
  const { createEngine } = await import('./local/engine.js');
  // La página de pruebas del navegador imita Tauri, pero guarda como el modo de prueba.
  const real = isApp && !window.__CREABEL_TEST__;
  const usual = async () => (real
    ? (await import('./local/adapter-tauri.js')).tauriAdapter()
    : (await import('./local/adapter-browser.js')).browserAdapter());
  local = createEngine({ adapter: adapter || await usual() });
  await local.ready;
}

/** El motor local, o null en una ventana secundaria. */
export const localEngine = () => local;

/** En la ventana principal: a quién avisar después de cada cambio (lo pone windows.js). */
export function onLocalWrite(fn) {
  afterWrite = fn;
}

async function call(method, route, body, query) {
  try {
    if (remote) return await remote.call(method, route, body, query || {});
    const out = await local.handle(method, route, body, query || {});
    if (method === 'POST' && afterWrite) afterWrite(route);
    return out;
  } catch (err) {
    if (err && err.code) throw new ApiError(err.code, err.message, err.status);
    throw err;
  }
}

export const api = {
  get: (route, query) => call('GET', route, null, query),
  post: (route, body) => call('POST', route, body),
  imageUrl: (img) => (img && img.url) || '',
  imageBlob: (img) => (remote || local).imageBlob(img),
};
