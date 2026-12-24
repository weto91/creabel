// SHA-256 y HMAC-SHA-256, sin dependencias. Los usa el emparejamiento con el PC (local/hubauth.js)
// para firmar las peticiones: hub.rs hace la misma cuenta. (No se usa crypto.subtle porque solo
// existe en páginas «seguras» y no todos los WebView dan por segura la de la aplicación.)

const K = new Uint32Array(64);
const START = new Uint32Array(8);
(() => {
  // Las constantes son los primeros bits de las raíces cúbica y cuadrada de los primeros primos.
  const bits = (x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  let found = 0;
  for (let n = 2; found < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (found < 8) START[found] = bits(Math.sqrt(n));
    K[found++] = bits(Math.cbrt(n));
  }
})();

const encoder = new TextEncoder();
const bytesOf = (v) => (typeof v === 'string' ? encoder.encode(v) : v instanceof Uint8Array ? v : new Uint8Array(v || 0));

/** La huella SHA-256 de unos bytes (o de un texto), como Uint8Array de 32. */
export function sha256(input) {
  const data = bytesOf(input);
  const state = START.slice();
  const w = new Uint32Array(64);
  const block = (view, at) => {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e; state[5] += f; state[6] += g; state[7] += h;
  };
  const whole = data.length - (data.length % 64);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < whole; i += 64) block(view, i);
  // El final: lo que queda, un bit a 1, ceros y la longitud en bits.
  const rest = data.length - whole;
  const tail = new Uint8Array(rest < 56 ? 64 : 128);
  tail.set(data.subarray(whole));
  tail[rest] = 0x80;
  const tailView = new DataView(tail.buffer);
  tailView.setUint32(tail.length - 8, Math.floor(data.length / 0x20000000));
  tailView.setUint32(tail.length - 4, (data.length << 3) >>> 0);
  for (let i = 0; i < tail.length; i += 64) block(tailView, i);
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  state.forEach((v, i) => outView.setUint32(i * 4, v));
  return out;
}

/** HMAC-SHA-256 de un mensaje con una clave (bytes o texto), como Uint8Array de 32. */
export function hmac(key, message) {
  let k = bytesOf(key);
  if (k.length > 64) k = sha256(k);
  const msg = bytesOf(message);
  const inner = new Uint8Array(64 + msg.length).fill(0x36, 0, 64);
  const outer = new Uint8Array(96).fill(0x5c, 0, 64);
  for (let i = 0; i < k.length; i++) { inner[i] ^= k[i]; outer[i] ^= k[i]; }
  inner.set(msg, 64);
  outer.set(sha256(inner), 64);
  return sha256(outer);
}

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
