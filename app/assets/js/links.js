// Enlaces de una ficha con otras: quién sale en una escena, los miembros de un grupo, a quién
// pertenece un evento… Son listas guardadas en los datos del elemento, de ids o de anotaciones que
// llevan alguno dentro.
//
// Lo enlazado puede estar en la papelera. Entonces no se enseña, pero el enlace sigue apuntado: si
// se restaura, vuelve a donde estaba. Por eso estas listas se leen siempre con linksIn y se guardan
// con linksPatch; quien guardase lo que ve borraría los enlaces de lo que está en la papelera.
import { store } from './store.js';

/** De las listas de anotaciones, a qué apunta cada una. En las demás, cada entrada es ya un id. */
const POINTS_TO = {
  scenes: (x) => [x.id], // de un evento: { id (de la escena), mode }
  states: (x) => [x.entity], // de una escena: { id, entity, text, holder, gone }
  reveals: (x) => (x.who === 'reader' ? [x.scene] : [x.scene, x.who]), // de un secreto: { id, who, scene }
  relations: (x) => [x.to], // de una ficha: { id, to, label, mine, both }
  pins: (x) => [x.target], // de un plano: { id, target, x, y }
};

const idOf = (entry) => (entry && typeof entry === 'object' ? entry.id : entry);

/** Todo lo apuntado, se vea o no. */
function saved(e, key) {
  const d = e.data;
  // Las escenas antiguas tenían un solo lugar, en locationId.
  const list = key === 'locations' && !Array.isArray(d.locations) && d.locationId ? [d.locationId] : d[key];
  return Array.isArray(list) ? list.filter(Boolean) : [];
}

const exists = (key, entry) => (POINTS_TO[key] ? POINTS_TO[key](entry) : [entry]).every((id) => store.get(id));

/** Los enlaces de una lista que se pueden enseñar, en su orden: lo que apuntan sigue existiendo. */
export function linksIn(e, key) {
  return saved(e, key).filter((entry) => exists(key, entry));
}

/**
 * Los datos que hay que guardar para que en esa lista se vea `next`. Lo que no se veía se queda, en
 * el sitio en el que estaba.
 */
export function linksPatch(e, key, next) {
  const list = [...next];
  const listed = new Set(next.map(idOf));
  saved(e, key).forEach((entry, i) => {
    if (!exists(key, entry) && !listed.has(idOf(entry))) list.splice(Math.min(i, list.length), 0, entry);
  });
  // Las versiones anteriores de Creabel leen el lugar de una escena en locationId.
  return key === 'locations' ? { locations: list, locationId: next[0] || null } : { [key]: list };
}
