// Apartado «Relaciones» de una ficha: con quién o con qué se relaciona este elemento y qué es
// cada uno para el otro. Cada relación se ve como una pareja de fichas unidas (las mismas
// tarjetas que en las listas: foto, nombre e identificador): bajo el nombre de cada uno, lo
// que es («Director de vuelo» / «Comandante»); si es lo mismo para los dos («Compañeros»),
// va una sola vez, en la unión entre ambas.
//
// Es una sola lista, esté la relación donde esté: apuntada en esta ficha, en la del otro o
// dibujada en un mapa. Al cambiarla o quitarla desde aquí se pone al día en todos esos sitios
// (relations.js se ocupa de las dos cosas).
import { h, clear, icon } from './dom.js';
import { t, tr } from './i18n.js';
import { api } from './api.js';
import { store } from './store.js';
import { uid } from './text.js';
import { btn, addBtn, modal, pickDialog, confirmDialog, toast, errorText } from './ui.js';
import { displayName, entityHref, ENTITY_TYPES, customType, kindGroup } from './model.js';
import { allRelations, relationPairs, relate, RELATION_TYPES } from './relations.js';
import { pickItem, profileImage, codeTag } from './components.js';

const typeIcon = (e) => (!e ? 'note' : e.type === 'custom' ? (customType(e) || {}).icon || 'grid' : (ENTITY_TYPES[e.type] || {}).icon || 'note');

/** La foto del elemento (o el icono de su tipo). */
function thumb(e) {
  const img = e ? profileImage(e) : null;
  return img ? h('img.pick-thumb', { src: api.imageUrl(img), alt: '', loading: 'lazy' }) : h('span.pick-thumb.placeholder', icon(typeIcon(e), 16));
}

/** Rótulos ya usados en el proyecto (para proponerlos al escribir). */
const usedLabels = () => allRelations().edges.map((e) => e.label).filter(Boolean);

/** Elige el otro elemento entre los que aún no tienen relación con este. Devuelve su ficha o null. */
async function pickOther(entity) {
  const taken = new Set(relationPairs(entity).filter((p) => p.other).map((p) => p.other.id));
  const items = RELATION_TYPES.flatMap((type) => store.list(type)
    .filter((e) => e.id !== entity.id && !taken.has(e.id))
    .map((e) => pickItem(e, { group: kindGroup(e) })));
  const picked = await pickDialog({ title: t('rel.pick'), items, single: true, selected: [], emptyText: t('rel.nobody') });
  return picked && picked[0] ? store.get(picked[0]) : null;
}

/**
 * Pregunta qué es cada uno para el otro: un campo debajo de cada foto. Con uno solo relleno
 * la relación es recíproca. Propone parentescos y tratos habituales y los rótulos ya usados,
 * pero se puede escribir cualquier cosa. Devuelve { mine, theirs } o null.
 */
function pairDialog(entity, other, value = { mine: '', theirs: '' }, editing = false) {
  return new Promise((resolve) => {
    let done = false;
    const listId = 'rel-labels-' + uid();
    const common = tr('rel.common') || [];
    const options = [...new Set([...usedLabels(), ...common])];
    const field = (e, text) => {
      const input = h('input.input', { type: 'text', maxlength: 80, autocomplete: 'off', list: listId, placeholder: t('rel.placeholder'), 'aria-label': t('rel.is', { name: displayName(e) }) });
      input.value = text;
      return input;
    };
    const mine = field(entity, value.mine);
    const theirs = field(other, value.theirs);
    let last = mine;
    const note = h('p.rel-both-note.small');
    const sync = () => {
      const [a, b] = [mine.value.trim(), theirs.value.trim()];
      const one = !a || !b ? a || b : '';
      note.textContent = one ? t('rel.bothNote', { label: one }) : '';
      note.hidden = !one;
      for (const input of [mine, theirs]) input.setCustomValidity(a || b ? '' : t('rel.need'));
    };
    for (const input of [mine, theirs]) {
      input.addEventListener('input', sync);
      input.addEventListener('focus', () => { last = input; });
    }
    const submit = () => {
      sync();
      if (!form.reportValidity()) return;
      done = true;
      m.close();
      resolve({ mine: mine.value.trim(), theirs: theirs.value.trim() });
    };
    const side = (e, input) => h('label.rel-edit-side', h('span.rel-edit-who', thumb(e), h('span', t('rel.is', { name: displayName(e) }))), input);
    const form = h('form.form', { onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('p.muted.small.rel-edit-hint', t('rel.pairHint')),
      h('div.rel-edit', side(entity, mine), side(other, theirs)),
      note,
      h('datalist', { id: listId }, options.map((o) => h('option', { value: o }))),
      // Los más habituales, a un clic: van al campo en el que se esté escribiendo.
      h('div.rel-quick', common.slice(0, 12).map((o) => h('button.chip', { type: 'button', onclick: () => { last.value = o; last.focus(); sync(); } }, o))),
      h('button', { type: 'submit', hidden: true }));
    const m = modal({
      title: t(editing ? 'rel.edit' : 'rel.add'), body: form,
      actions: [btn(t('common.cancel'), { onClick: () => m.close() }), btn(t('common.save'), { kind: 'primary', onClick: submit })],
      onClose: () => { if (!done) resolve(null); },
    });
    sync();
    setTimeout(() => mine.focus(), 0);
  });
}

/** El panel de la ficha. `onChange` avisa cuando se añade, cambia o quita una relación. */
export function relationsPanel(entity, { onChange } = {}) {
  const wrap = h('section.panel.rel-panel');
  const run = async (work) => {
    try { await work(); } catch (err) { toast(errorText(err), 'error'); }
    draw();
    if (onChange) onChange();
  };
  const add = async () => {
    const other = await pickOther(entity);
    if (!other) return;
    const value = await pairDialog(entity, other);
    if (value) await run(() => relate(entity, other, value));
  };
  const edit = async (p) => {
    // Lo que hay ahora: lo de cada uno y, si además hay algo recíproco, en los dos.
    const join = (list) => [...list, ...(p.mine.length || p.theirs.length ? p.both : [])].join(', ');
    const now = p.mine.length || p.theirs.length ? { mine: join(p.mine), theirs: join(p.theirs) } : { mine: p.both.join(', '), theirs: '' };
    const value = await pairDialog(entity, p.other, now, true);
    if (!value || (value.mine === now.mine && value.theirs === now.theirs)) return;
    await run(() => relate(entity, p.other, value));
  };
  const remove = async (p) => {
    const maps = p.maps.map((x) => displayName(x));
    const message = t('rel.removeConfirm', { a: displayName(entity), b: p.name }) + (maps.length ? ' ' + t('rel.removeMaps', { maps: maps.map((x) => `«${x}»`).join(', ') }) : '');
    if (!(await confirmDialog(message, { danger: true, confirmLabel: t('common.remove') }))) return;
    await run(() => relate(entity, p.other, {}));
  };

  // Una ficha de la pareja, como las tarjetas de las listas: foto, nombre, identificador y,
  // en el sitio del papel, lo que es para el otro.
  const ficha = (e, name, roles, link) => {
    const img = e ? profileImage(e) : null;
    return h(link ? 'a.rel-ficha' : 'div.rel-ficha', link ? { href: entityHref(e) } : {},
      img ? h('img.entity-thumb', { src: api.imageUrl(img), alt: '', loading: 'lazy' })
        : h('span.entity-thumb.placeholder', { style: e && e.data.color ? { background: e.data.color, color: '#fff' } : null }, icon(typeIcon(e), 20)),
      h('div.entity-card-body',
        h('div.entity-card-title', h('span.entity-card-name', { title: name }, name), e ? codeTag(e) : null),
        roles.length ? h('p.rel-role', roles.join(' · ')) : null));
  };

  function draw() {
    clear(wrap);
    const pairs = relationPairs(entity);
    wrap.append(h('div.panel-head', h('h3', t('rel.title'), pairs.length ? h('span.count-badge', String(pairs.length)) : null), addBtn(add, t('rel.add'))));
    if (!pairs.length) {
      wrap.append(h('p.muted.small', t('rel.empty')));
      return;
    }
    wrap.append(h('div.rel-pairs', pairs.map((p) => {
      const empty = !p.mine.length && !p.theirs.length && !p.both.length;
      // Un texto suelto de un mapa no tiene ficha: se cambia en el mapa.
      const tools = p.other
        ? [btn('', { icon: 'edit', small: true, kind: 'ghost', title: t('common.edit'), onClick: () => edit(p) }),
          btn('', { icon: 'x', small: true, kind: 'ghost', title: t('common.remove'), onClick: () => remove(p) })]
        : [btn('', { icon: 'share', small: true, kind: 'ghost', title: t('rel.inMap', { name: displayName(p.maps[0]) }), href: entityHref(p.maps[0]) })];
      // Entre las dos fichas, la unión: en ella va lo que son los dos, si la relación es
      // recíproca, y los botones para cambiarla o quitarla.
      const tie = h('div', { class: 'rel-tie' + (p.both.length ? ' is-mutual' : '') },
        h('span.rel-tie-mark', p.both.length ? '↔' : null),
        p.both.length ? h('span.rel-role', { title: t('rel.bothTitle') }, p.both.join(' · ')) : empty ? h('span.muted.small', t('mindmap.noLabel')) : null,
        h('div.rel-tools', tools));
      return h('div.rel-pair', ficha(entity, displayName(entity), p.mine, false), tie, ficha(p.other, p.name, p.theirs, !!p.other));
    })));
  }
  draw();
  return wrap;
}
