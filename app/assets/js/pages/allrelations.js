// Pestaña «Relaciones» de Personajes, Lugares…: todas las relaciones en las que interviene un tipo
// de ficha, estén dibujadas en un mapa o apuntadas en una ficha, en un solo diagrama y, debajo, la
// lista de cada elemento con las suyas. No se edita aquí: se edita en los mapas y en las fichas.
import { h } from '../dom.js';
import { t, tn } from '../i18n.js';
import { btn, emptyState } from '../ui.js';
import { manualRelations } from '../autorelations.js';
import { graphView } from '../graphview.js';
import { exportRelationsDialog } from '../export/relations.js';

/**
 * Las relaciones en las que interviene algún elemento de un tipo (personajes, lugares…), con todos
 * los elementos que tocan. Sin relaciones, la pestaña no se enseña.
 */
export function relationsAbout(type) {
  const { nodes, edges } = manualRelations();
  const own = new Set(nodes.filter((n) => n.type === type).map((n) => n.key));
  const kept = edges.filter((e) => own.has(e.a) || own.has(e.b));
  const used = new Set(kept.flatMap((e) => [e.a, e.b]));
  return { nodes: nodes.filter((n) => used.has(n.key)), edges: kept };
}

export function relationsOverview(body, pid, type) {
  const { nodes, edges } = relationsAbout(type);
  const mapsHref = `#/p/${pid}/relationships?tab=maps`;
  if (!edges.length) {
    body.append(emptyState(t('relall.empty'), btn(t('nav.relationships'), { icon: 'share', kind: 'primary', href: mapsHref }), 'share'));
    return;
  }
  const maps = new Set(edges.flatMap((e) => e.sources).map((s) => s.entity).filter((e) => e.type === 'mindmap'));
  body.append(
    h('div.filter-row', h('p.muted', t('relall.hint', { what: t(type + '.plural').toLowerCase() })), h('span.spacer'),
      btn(t('relexp.button'), { icon: 'download', small: true, onClick: () => exportRelationsDialog(null) }),
      btn(t('relall.edit'), { icon: 'share', small: true, href: mapsHref })),
    h('p.muted.small', `${tn('relall.count', edges.length)} · ${tn('relall.items', nodes.length)} · ${tn('relall.maps', maps.size)}`),
    graphView({ nodes, edges }));
}
