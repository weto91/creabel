// Cómo se reconocen el PC que comparte y el dispositivo emparejado (la otra mitad está en hub.rs).
// Los dos conocen el código del emparejamiento, pero el código no viaja nunca:
//
//  1. El dispositivo saluda con un número al azar (n) y el PC contesta con otro (s) y una prueba:
//     HMAC(código, «hello», n, s). Solo quien tiene el código puede hacerla, así que otro equipo de
//     la red que se haga pasar por el PC se queda en el saludo: no recibe ni el código ni datos.
//  2. Con los dos números, cada parte calcula la misma clave para esa conexión, y con ella se firman
//     todas las peticiones (método, ruta, un número que no se repite y la huella de lo enviado) y
//     todas las respuestas. Repetir o cambiar una petición no sirve de nada.
import { hmac, sha256, hex } from '../sha256.js';

const SCHEME = 'Creabel1';
export const HELLO = 'creabel-hello';
/** Cabecera con la que el PC firma sus respuestas. */
export const SEAL = 'x-creabel-mac';

const message = (...parts) => parts.join('\n');
const random = () => hex(crypto.getRandomValues(new Uint8Array(16)));

/** El que contesta en esa dirección no es el PC emparejado, o es una versión que no sabe demostrarlo. */
function stranger(detail) {
  return Object.assign(new Error('El equipo no ha demostrado que es el emparejado'), { code: 'sync_old_peer', detail });
}

/**
 * Abre una conexión reconocida. `ask(path)` hace una petición GET sin firmar y devuelve
 * { status, text }. Devuelve { sign(method, path, body), check(sealed, status, body, count) }.
 */
export async function openSession(secret, ask) {
  const n = random();
  const res = await ask(`${HELLO}?n=${n}`);
  let hello = null;
  if (res.status === 200) { try { hello = JSON.parse(res.text); } catch (err) { hello = null; } }
  if (!hello || typeof hello.s !== 'string' || typeof hello.proof !== 'string') throw stranger(`estado ${res.status}`);
  // Es una Creabel, pero con otro código (se ha cambiado, o es otro PC).
  if (hello.proof !== hex(hmac(secret, message('hello', n, hello.s)))) throw Object.assign(new Error('Código no válido'), { code: 'sync_auth', status: 401 });
  const key = hmac(secret, message('session', n, hello.s));
  let count = 0;
  return {
    sign(method, path, body) {
      const at = ++count;
      const print = hex(sha256(body || ''));
      const mac = hex(hmac(key, message('req', method, path, at, print)));
      return { at, header: `${SCHEME} ${hello.s}.${at}.${print}.${mac}` };
    },
    /** ¿Es la respuesta a la petición `at`, tal como la envió el PC? */
    check: (seal, at, status, body) => seal === hex(hmac(key, message('res', at, status, hex(sha256(body || ''))))),
  };
}
