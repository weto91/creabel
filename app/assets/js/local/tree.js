// Datos con partes: las secciones de un personaje, las respuestas a sus preguntas, las páginas
// preliminares del libro, los nodos y las flechas de un mapa… Cada uno es UNA clave de `data`, pero
// dentro lleva trozos que se editan por separado. Aquí se comparan, se cambian y se juntan trozo a
// trozo, para que tocar uno en un dispositivo no borre lo que se haya escrito en otro.
//
// Un «árbol» es un objeto, o una lista de elementos con `id` (los nodos de un mapa). Lo demás
// (textos, números, listas de identificadores) es una hoja y cambia entero. Un elemento de una
// lista también cuenta entero: medio nodo no sirve de nada.
//
// Las marcas de cambio de una clave van en `_v.sub[clave]`: { ruta: marca }, con dos rutas
// especiales: '' es la marca de todo lo que no tiene una propia, y '#' la del último cambio de la
// clave, que ha de coincidir con la de `_v.data`. Si no coincide, la ha escrito una versión de
// Creabel que no conocía estas marcas: entonces cuenta como si se hubiera cambiado entera.

const SEP = '/';
const join = (path, key) => (path ? path + SEP + key : String(key));
const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 'o' (objeto), 'l' (lista de elementos con id) o '' (una hoja). */
export function kindOf(v) {
  if (plainObject(v)) return 'o';
  if (!Array.isArray(v) || !v.every((x) => plainObject(x) && typeof x.id === 'string' && x.id)) return '';
  return new Set(v.map((x) => x.id)).size === v.length ? 'l' : '';
}

/** Las dos son árboles de la misma clase. */
export const sameTree = (a, b) => !!kindOf(a) && kindOf(a) === kindOf(b);

const keysOf = (v, kind) => (kind === 'l' ? (v || []).map((x) => x.id) : Object.keys(v || {}).filter((k) => k !== '__proto__'));
const childOf = (v, kind, key) => {
  if (!v) return undefined;
  if (kind === 'l') return v.find((x) => x.id === key);
  return Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
};
const build = (entries, kind) => (kind === 'l' ? entries.map(([, v]) => v) : Object.fromEntries(entries));
/** Claves de los dos lados: primero las de `first`, en su orden, y detrás las que solo tiene el otro. */
const union = (first, second) => [...first, ...second.filter((k) => !first.includes(k))];

/**
 * Clase con la que se comparan dos valores: la que comparten, o la del que hay si el otro falta
 * (como si estuviera vacío). '' si alguno es una hoja o son de clases distintas.
 */
function common(a, b, inList) {
  if (inList) return '';
  if (a === undefined) return kindOf(b);
  if (b === undefined) return kindOf(a);
  return sameTree(a, b) ? kindOf(a) : '';
}

/** Rutas de las hojas que cambian entre dos árboles de la misma clase. */
export function changedPaths(before, after) {
  const out = [];
  const walk = (a, b, path, kind) => {
    for (const key of union(keysOf(b, kind), keysOf(a, kind))) {
      const x = childOf(a, kind, key);
      const y = childOf(b, kind, key);
      if (equal(x, y)) continue;
      const inner = common(x, y, kind === 'l');
      if (inner && (keysOf(x, inner).length || keysOf(y, inner).length)) walk(x, y, join(path, key), inner);
      else out.push(join(path, key));
    }
  };
  walk(before, after, '', kindOf(after));
  return out;
}

/** Lo que cambia entre dos árboles de la misma clase, para aplicarlo sobre otra versión (applyTree). */
export function diffTree(before, after) {
  const kind = kindOf(after);
  const set = [];
  const del = [];
  for (const key of keysOf(after, kind)) {
    const x = childOf(before, kind, key);
    const y = childOf(after, kind, key);
    if (equal(x, y)) continue;
    if (kind === 'o' && x !== undefined && sameTree(x, y)) set.push({ key, tree: diffTree(x, y) });
    else set.push({ key, value: y });
  }
  for (const key of keysOf(before, kind)) if (childOf(after, kind, key) === undefined) del.push(key);
  const out = { kind, set, del };
  // En una lista cuenta también el orden (el de la lista de temas propios, por ejemplo).
  if (kind === 'l') out.order = keysOf(after, kind);
  return out;
}

/** Aplica lo que devolvió diffTree sobre un valor, que puede haber cambiado entretanto. */
export function applyTree(value, diff) {
  const base = kindOf(value) === diff.kind ? value : (diff.kind === 'l' ? [] : {});
  const entries = new Map(keysOf(base, diff.kind).map((k) => [k, childOf(base, diff.kind, k)]));
  for (const key of diff.del) entries.delete(key);
  for (const { key, value: v, tree } of diff.set) {
    if (key === '__proto__') continue;
    entries.set(key, tree ? applyTree(entries.get(key), tree) : v);
  }
  let keys = [...entries.keys()];
  if (diff.order) keys = union(diff.order.filter((k) => entries.has(k)), keys);
  return build(keys.map((k) => [k, entries.get(k)]), diff.kind);
}

/**
 * Los cambios `mine`, hechos sobre `base`, puestos encima de `theirs`: una clave cada vez y, en los
 * árboles, solo los trozos cambiados. Devuelve el valor que queda en cada clave de `mine`.
 */
export function rebase(base, mine, theirs) {
  const out = {};
  for (const [key, value] of Object.entries(mine)) {
    const from = (base || {})[key];
    const other = (theirs || {})[key];
    out[key] = sameTree(from, value) && sameTree(value, other) ? applyTree(other, diffTree(from, value)) : value;
  }
  return out;
}

/** Separa un cambio en claves enteras (`patch`) y claves de las que solo cambian trozos (`deep`). */
export function splitPatch(base, data) {
  const patch = {};
  const deep = {};
  for (const [key, value] of Object.entries(data)) {
    if (sameTree((base || {})[key], value)) deep[key] = diffTree(base[key], value);
    else patch[key] = value;
  }
  return { patch, deep };
}

// ---------- Marcas ----------

const max = (a, b) => ((a || '') > (b || '') ? a || '' : b || '');

/** Marcas de una clave: las suyas, si valen, o la de la clave entera. */
export function stampsOf(v, key) {
  const whole = ((v && v.data) || {})[key] || '';
  const own = ((v && v.sub) || {})[key];
  return own && own['#'] === whole ? own : { '': whole, '#': whole };
}

/** La marca de una ruta: la mayor entre la suya, las de los tramos que la contienen y la general. */
function at(stamps, path) {
  let out = stamps[''] || '';
  let part = '';
  for (const step of path.split(SEP)) {
    part = join(part, step);
    if (stamps[part]) out = max(out, stamps[part]);
  }
  return out;
}
/** La marca más reciente de una ruta y de lo que cuelga de ella. */
function under(stamps, path) {
  let out = at(stamps, path);
  for (const [p, t] of Object.entries(stamps)) if (p.startsWith(path + SEP)) out = max(out, t);
  return out;
}

/** Apunta en `row._v` un cambio local de la clave `key`, de `before` a `after`, con la marca `t`. */
export function stampKey(row, key, before, after, t) {
  const v = row._v;
  if (sameTree(before, after)) {
    const stamps = { ...stampsOf(v, key), '#': t };
    for (const path of changedPaths(before, after)) stamps[path] = t;
    v.sub = { ...(v.sub || {}), [key]: stamps };
  } else if (v.sub) {
    delete v.sub[key];
  }
  v.data[key] = t;
}

/**
 * Junta la clave `key` de una fila recibida (R) con la propia (L): dos árboles de la misma clase.
 * De cada trozo queda el más reciente. Devuelve si ha cambiado algo.
 */
export function mergeKey(L, R, key) {
  const ls = stampsOf(L._v, key);
  const rs = stampsOf(R._v, key);
  if (equal(ls, rs)) return false;
  const rNewer = rs['#'] > ls['#'];

  const walk = (l, r, path, kind) => {
    const keys = rNewer ? union(keysOf(r, kind), keysOf(l, kind)) : union(keysOf(l, kind), keysOf(r, kind));
    const entries = [];
    for (const k of keys) {
      const p = join(path, k);
      const x = childOf(l, kind, k);
      const y = childOf(r, kind, k);
      const inner = common(x, y, kind === 'l');
      let value;
      if (inner) {
        value = walk(x, y, p, inner);
        // Un grupo que se ha quedado sin nada: lo que diga quien lo cambió el último.
        if (!keysOf(value, inner).length) value = under(rs, p) > under(ls, p) ? y : x;
      } else {
        value = under(rs, p) > under(ls, p) ? y : x;
      }
      if (value !== undefined) entries.push([k, value]);
    }
    return build(entries, kind);
  };
  const value = walk(L.data[key], R.data[key], '', kindOf(L.data[key]));

  const base = max(ls[''], rs['']);
  const whole = max(ls['#'], rs['#']);
  const stamps = { '': base, '#': whole };
  let own = 0;
  for (const path of new Set([...Object.keys(ls), ...Object.keys(rs)])) {
    if (path === '' || path === '#') continue;
    const t = max(at(ls, path), at(rs, path));
    if (t !== base) { stamps[path] = t; own++; }
  }
  const same = equal(L.data[key], value);
  const known = same && whole === ls['#'] && base === ls['']
    && Object.keys(stamps).length === Object.keys(ls).length && Object.keys(stamps).every((p) => stamps[p] === ls[p]);
  if (known) return false;
  L.data[key] = JSON.parse(JSON.stringify(value));
  L._v.data[key] = whole;
  if (own || base !== whole) L._v.sub = { ...(L._v.sub || {}), [key]: stamps };
  else if (L._v.sub) delete L._v.sub[key];
  return true;
}
