// Relaciones entre fichas: parentescos, tratos, «vive en»… Una relación puede estar apuntada en la
// ficha de uno (data.relations: [{ id, to, label, mine, both }]), en la del otro o dibujada en los
// mapas de «Relaciones», y a la vez en varios de esos sitios. Aquí se recorren todos una sola vez
// (allRelations) y de ahí sale lo demás: así una relación cuenta igual en el dibujo, en la ficha, en
// lo que se exporta y en las comprobaciones.
//
// Se lee como una flecha: «Ana —madre→ Luis» es «Ana es la madre de Luis». En la ficha de Luis, `label`
// es lo que el OTRO es para él y `mine` lo que él es para el otro. Con `both` es recíproca: `label` vale
// para los dos («Compañeros»).
import { t, getLang } from './i18n.js';
import { store } from './store.js';
import { uid } from './text.js';
import { displayName, entityLabel, kindsFor } from './model.js';
import { linksIn, linksPatch } from './links.js';

/** Tipos de ficha en los que se pueden apuntar relaciones (y con los que se pueden tener). */
export const RELATION_TYPES = kindsFor('relations');

const clean = (text) => String(text || '').trim();
const listOf = (v) => (Array.isArray(v) ? v : []);

/** Las flechas de un mapa entre nodos que se pueden enseñar: add(origen, destino, rótulo, recíproca). */
function readMap(map, add) {
  const byId = new Map();
  for (const n of listOf(map.data.nodes)) {
    const entity = n.ref ? store.get(n.ref) : null;
    const label = entity ? displayName(entity) : clean(n.label);
    if ((n.ref && !entity) || !label) continue; // elemento borrado o nodo vacío
    byId.set(n.id, { key: entity ? entity.id : 'text:' + label.toLowerCase(), entity, label });
  }
  for (const e of listOf(map.data.edges)) {
    const [a, b] = [byId.get(e.from), byId.get(e.to)];
    if (a && b) add(a, b, e.label, !!e.both);
  }
}

/** Las relaciones apuntadas en una ficha. */
function readSheet(owner, add) {
  const nodeOf = (e) => ({ key: e.id, entity: e, label: displayName(e) });
  for (const r of linksIn(owner, 'relations')) {
    const other = store.get(r.to);
    if (!RELATION_TYPES.includes(other.type)) continue;
    const mine = r.both ? '' : clean(r.mine);
    if (clean(r.label) || !mine) add(nodeOf(other), nodeOf(owner), r.label, !!r.both);
    if (mine) add(nodeOf(owner), nodeOf(other), mine, false);
  }
}

/**
 * Todas las relaciones: { nodes, edges }. Cada nodo es { key, entity (o null, si es un texto suelto de
 * un mapa), label }; cada relación, { a, b, label, both, maps: [mapa…], sheets: [ficha…] }, con `a` y
 * `b` claves de nodo (la flecha va de `a` a `b`) y los sitios en los que está. La misma en varios sale
 * una sola vez. Con `maps`, solo las dibujadas en esos mapas.
 */
export function allRelations(maps) {
  const nodes = new Map();
  const edges = new Map();
  const collect = (place, source) => (a, b, text, both) => {
    if (a.key === b.key) return;
    // Una relación recíproca («Amigos») es la misma en los dos sentidos.
    const [x, y] = both && a.key > b.key ? [b, a] : [a, b];
    for (const n of [x, y]) if (!nodes.has(n.key)) nodes.set(n.key, n);
    const label = clean(text);
    const id = `${x.key}|${y.key}|${label.toLowerCase()}|${both ? 1 : 0}`;
    if (!edges.has(id)) edges.set(id, { a: x.key, b: y.key, label, both, maps: [], sheets: [] });
    const places = edges.get(id)[place];
    if (!places.includes(source)) places.push(source);
  };
  for (const map of maps || store.list('mindmap')) readMap(map, collect('maps', map));
  if (!maps) for (const type of RELATION_TYPES) for (const owner of store.list(type)) readSheet(owner, collect('sheets', owner));
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** De dónde sale una relación: [{ entity (mapa o ficha), label: «Familia» o «Ficha de Ana» }]. */
export const relationSources = (edge) => [
  ...edge.maps.map((m) => ({ entity: m, label: displayName(m) })),
  ...edge.sheets.map((s) => ({ entity: s, label: t('rel.sheetOf', { name: displayName(s) }) })),
];

/** Las de un elemento: [{ edge, other (el otro nodo), dir }]. 'out': él es `label` para el otro; 'in': el otro lo es para él. */
function around(entity) {
  const { nodes, edges } = allRelations();
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  return edges.filter((e) => e.a === entity.id || e.b === entity.id).map((edge) => {
    const out = edge.a === entity.id;
    return { edge, other: byKey.get(out ? edge.b : edge.a), dir: edge.both ? 'both' : out ? 'out' : 'in' };
  });
}

/** Las relaciones de un elemento, una a una: [{ other (nombre), label, dir: 'out' | 'in' | 'both', source }]. */
export function relationsOf(entity) {
  return around(entity).map(({ edge, other, dir }) => ({
    other: other.entity ? entityLabel(other.entity) : other.label, label: edge.label, dir,
    source: relationSources(edge).map((s) => (s.entity === entity ? t('rel.sheet') : s.label)).join(', '),
  }));
}

/**
 * Las relaciones de un elemento reunidas por el otro: [{ other (ficha, o null si es un texto suelto
 * de un mapa), name, mine: [lo que este es para el otro], theirs: [lo que el otro es para este],
 * both: [lo que son los dos], maps: [mapas en los que están unidos] }].
 */
export function relationPairs(entity) {
  const pairs = new Map();
  for (const { edge, other, dir } of around(entity)) {
    if (!pairs.has(other.key)) pairs.set(other.key, { other: other.entity, name: other.label, mine: [], theirs: [], both: [], maps: [] });
    const pair = pairs.get(other.key);
    if (edge.label) pair[{ out: 'mine', in: 'theirs', both: 'both' }[dir]].push(edge.label);
    for (const map of edge.maps) if (!pair.maps.includes(map)) pair.maps.push(map);
  }
  return [...pairs.values()];
}

/** Las flechas de un mapa que unen a `entity` con `other`: se cambian con `change(flecha, sale)` (null = quitarla). */
function patchMap(map, entity, other, change) {
  const idsOf = (e) => new Set(listOf(map.data.nodes).filter((n) => n.ref === e.id).map((n) => n.id));
  const [mine, theirs] = [idsOf(entity), idsOf(other)];
  const edges = [];
  for (const e of listOf(map.data.edges)) {
    const out = mine.has(e.from) && theirs.has(e.to);
    const next = out || (theirs.has(e.from) && mine.has(e.to)) ? change(e, out) : e;
    if (next) edges.push(next);
  }
  return store.patchData(map.id, { edges });
}

/**
 * Deja la relación entre dos fichas como se dice, esté donde estuviera: `mine` es lo que `entity` es
 * para `other` y `theirs` al revés; con uno solo, lo son los dos, y sin ninguno se quita de todas
 * partes. Queda una anotación en la ficha de `entity` (ninguna en la del otro) y, en los mapas que
 * los unen, el mismo rótulo en sus flechas.
 */
export async function relate(entity, other, { mine = '', theirs = '' }) {
  const { maps } = relationPairs(entity).find((p) => p.other === other) || { maps: [] };
  const one = !mine || !theirs ? mine || theirs : '';
  const record = !mine && !theirs ? null : one ? { id: uid(), to: other.id, label: one, both: true } : { id: uid(), to: other.id, label: theirs, mine };
  // En esta ficha, en el sitio en el que estaba (o al final si es nueva).
  const own = linksIn(entity, 'relations');
  const at = own.findIndex((r) => r.to === other.id);
  const rest = own.filter((r) => r.to !== other.id);
  if (record) rest.splice(at < 0 ? rest.length : Math.min(at, rest.length), 0, record);
  await store.patchData(entity.id, linksPatch(entity, 'relations', rest));
  const back = linksIn(other, 'relations');
  if (back.some((r) => r.to === entity.id)) await store.patchData(other.id, linksPatch(other, 'relations', back.filter((r) => r.to !== entity.id)));
  for (const map of maps) {
    await patchMap(map, entity, other, (e, out) => (!record ? null : one ? { ...e, label: one, both: true } : { ...e, label: out ? mine : theirs, both: false }));
  }
}

// ---------- Padres e hijos ----------

// Palabras con las que una flecha dice «es padre o madre de» o «es hijo o hija de», por idioma
// (sin tildes ni mayúsculas, como se comparan). Se usan las del español, las del inglés y las
// del idioma de la novela y de la interfaz: juntas todas, alguna chocaría con otra lengua
// («sin» es «hijo» en esloveno y «sin» en español).
const KIN_WORDS = {
  es: ['padre madre progenitor progenitora papa mama', 'hijo hija'],
  en: ['father mother dad mum mom parent', 'son daughter child'],
  pt: ['pai mae', 'filho filha'],
  gl: ['pai nai', 'fillo filla'],
  ca: ['pare mare', 'fill filla'],
  it: ['padre madre papa mamma genitore', 'figlio figlia'],
  fr: ['pere mere papa maman parent', 'fils fille enfant'],
  de: ['vater mutter papa mama elternteil', 'sohn tochter kind'],
  nl: ['vader moeder papa mama ouder', 'zoon dochter kind'],
  pl: ['ojciec matka tata mama rodzic', 'syn corka dziecko'],
  cs: ['otec matka tata mama rodic', 'syn dcera dite'],
  sl: ['oce mati ati mama stars', 'sin hci otrok'],
  sr: ['otac majka tata mama roditelj отац мајка', 'sin cerka kci dete син ћерка кћи'],
  hu: ['apa anya apuka anyuka szulo', 'fia fiu lanya lany gyerek gyermek'],
  tr: ['baba anne ebeveyn', 'ogul oglu kız kızı cocuk'],
  ru: ['отец мать папа мама родитель', 'сын дочь ребенок'],
  uk: ['батько мати тато мама', 'син донька дочка дитина'],
};
const kinCache = new Map();
/** { parent, child }: las palabras de parentesco de los idiomas que tocan. */
function kinWords() {
  const codes = [...new Set(['es', 'en', store.project && store.project.language, getLang()]
    .map((c) => String(c || '').toLowerCase().split('-')[0]).filter((c) => KIN_WORDS[c]))];
  const key = codes.join('|');
  if (!kinCache.has(key)) {
    const set = (i) => new Set(codes.flatMap((c) => KIN_WORDS[c][i].split(' ')));
    kinCache.set(key, { parent: set(0), child: set(1) });
  }
  return kinCache.get(key);
}
// Lo que delante de una de esas palabras la convierte en otra relación: «grand-père»,
// «petite-fille», «beau-père» (abuelo, nieta, suegro o padrastro).
const KIN_PREFIXES = new Set(['grand', 'petit', 'petite', 'arriere', 'beau', 'belle']);

/**
 * Padres e hijos según las relaciones: las que hay entre dos personajes con «madre», «padre»,
 * «hijo»… en su rótulo. Devuelve [{ parent, child }]. Sirve para comprobar fechas.
 */
export function parentPairs() {
  const { nodes, edges } = allRelations();
  const byKey = new Map(nodes.map((n) => [n.key, n.entity]));
  const kin = kinWords();
  const out = [];
  for (const e of edges) {
    const a = byKey.get(e.a);
    const b = byKey.get(e.b);
    if (e.both || !a || !b || a.type !== 'character' || b.type !== 'character') continue;
    const words = e.label.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase().split(/[^\p{L}]+/u);
    const has = (set) => words.some((w, i) => set.has(w) && !KIN_PREFIXES.has(words[i - 1]));
    // «A —madre→ B» se lee «A es madre de B»; «A —hijo→ B», «A es hijo de B».
    if (has(kin.parent)) out.push({ parent: a, child: b });
    else if (has(kin.child)) out.push({ parent: b, child: a });
  }
  return out;
}
