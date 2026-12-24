// El contenido de un mapa de relaciones mientras está abierto: las fichas y las flechas que se
// dibujan, para moverlas, añadirlas y quitarlas con libertad, y save() para guardarlas.
//
//  - Solo están las que se pueden dibujar. Las de elementos de la papelera se guardan aparte: si se
//    restauran, vuelven al mapa.
//  - save() guarda lo que se ha cambiado aquí, no el mapa entero: lo que haya llegado entretanto de
//    otra ventana u otro equipo se queda, y pasa a estar también aquí.
import { store } from './store.js';
import { rebase } from './local/tree.js';

const SAVE_DELAY = 700; // al arrastrar o escribir se guarda de una vez
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const contentOf = (map) => ({ nodes: map.data.nodes || [], edges: map.data.edges || [], layout: map.data.layout === 'auto' ? 'auto' : 'free' });

/** El contenido de `map`: { nodes, edges, layout ('free' | 'auto'), removeNode(id), removeEdge(id), save() }. */
export function mapGraph(map) {
  const graph = { nodes: [], edges: [], layout: 'free' };
  let base; // el mapa tal como estaba guardado la última vez que se miró
  let hidden; // lo que no se puede dibujar: { nodes, edges }

  /** Trae lo guardado. Las fichas y flechas que ya estaban siguen siendo los mismos objetos. */
  const load = () => {
    base = clone(contentOf(map));
    const keep = (now, before) => now.map((x) => Object.assign(before.find((b) => b.id === x.id) || {}, clone(x)));
    const nodes = base.nodes.filter((n) => !n.ref || store.get(n.ref));
    const drawn = new Set(nodes.map((n) => n.id));
    const edges = base.edges.filter((e) => drawn.has(e.from) && drawn.has(e.to));
    hidden = { nodes: base.nodes.filter((n) => !nodes.includes(n)), edges: base.edges.filter((e) => !edges.includes(e)) };
    graph.nodes = keep(nodes, graph.nodes);
    graph.edges = keep(edges, graph.edges);
    graph.layout = base.layout;
  };
  load();

  return Object.assign(graph, {
    removeNode(id) {
      graph.nodes = graph.nodes.filter((n) => n.id !== id);
      graph.edges = graph.edges.filter((e) => e.from !== id && e.to !== id);
      hidden.edges = hidden.edges.filter((e) => e.from !== id && e.to !== id);
    },
    removeEdge(id) {
      graph.edges = graph.edges.filter((e) => e.id !== id);
    },
    save() {
      const mine = { nodes: [...graph.nodes, ...hidden.nodes], edges: [...graph.edges, ...hidden.edges], layout: graph.layout };
      for (const key of Object.keys(mine)) if (same(mine[key], base[key])) delete mine[key];
      const saved = store.patchData(map.id, clone(rebase(base, mine, contentOf(map))), SAVE_DELAY);
      load();
      return saved;
    },
  });
}
