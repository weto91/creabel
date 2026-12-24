// Una relación cuenta igual en todas partes, esté apuntada en una ficha, en la del otro, dibujada en
// un mapa o en varios de esos sitios a la vez.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openProject, restore } from './ayuda.mjs';
import { store } from '../app/assets/js/store.js';
import { linksIn } from '../app/assets/js/links.js';
import { allRelations, relationPairs, relationsOf, relate, parentPairs } from '../app/assets/js/relations.js';
import { elementData } from '../app/assets/js/export/elements.js';

const make = (type, name, data = {}) => store.create(type, { name, data });

/** «Ana es la madre de Luis», apuntada en la ficha de Luis y dibujada en un mapa. */
async function motherAndSon() {
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  await store.patchData(luis.id, { relations: [{ id: 'r1', to: ana.id, label: 'Madre' }] });
  const map = await make('mindmap', 'Familia', {
    nodes: [{ id: 'a', ref: ana.id, x: 0, y: 0 }, { id: 'l', ref: luis.id, x: 9, y: 9 }],
    edges: [{ id: 'al', from: 'a', to: 'l', label: 'madre' }],
  });
  return { ana, luis, map };
}

test('una relación apuntada en la ficha y dibujada en un mapa sale una vez en la ficha exportada', async (t) => {
  await openProject(t);
  const { ana, luis } = await motherAndSon();
  assert.deepEqual(elementData(luis).relations.map((r) => [r.direction, r.with, r.source]), [['in', 'Ana', 'Familia, ficha']]);
  assert.deepEqual(elementData(ana).relations.map((r) => [r.direction, r.with]), [['out', 'Luis']]);
});

test('todas las vistas cuentan las mismas relaciones', async (t) => {
  await openProject(t);
  const { luis } = await motherAndSon();
  assert.equal(allRelations().edges.length, 1);
  assert.equal(relationsOf(luis).length, 1);
  assert.deepEqual(relationPairs(luis).map((p) => [p.name, p.theirs, p.mine, p.both]), [['Ana', ['madre'], [], []]]);
});

test('lo que es cada uno para el otro sale en su sentido', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  await relate(ana, luis, { mine: 'jefa', theirs: 'piloto' });
  const [pair] = relationPairs(ana);
  assert.deepEqual([pair.mine, pair.theirs], [['jefa'], ['piloto']]);
  const [seen] = relationPairs(luis);
  assert.deepEqual([seen.mine, seen.theirs], [['piloto'], ['jefa']]);
});

test('con un solo rótulo la relación es de los dos', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  await relate(ana, luis, { mine: '', theirs: 'Amigos' });
  assert.deepEqual(relationPairs(luis)[0].both, ['Amigos']);
  assert.equal(allRelations().edges.length, 1);
});

test('cambiar una relación la cambia en las dos fichas y en los mapas', async (t) => {
  await openProject(t);
  const { ana, luis, map } = await motherAndSon();
  await relate(ana, luis, { mine: 'tía', theirs: 'sobrino' });
  assert.deepEqual(relationPairs(luis).map((p) => [p.mine, p.theirs]), [[['sobrino'], ['tía']]]);
  assert.equal(map.data.edges[0].label, 'tía');
  assert.deepEqual(linksIn(luis, 'relations'), []);
});

test('quitar una relación la quita de todas partes', async (t) => {
  await openProject(t);
  const { ana, luis, map } = await motherAndSon();
  await relate(ana, luis, {});
  assert.equal(allRelations().edges.length, 0);
  assert.deepEqual(map.data.edges, []);
  assert.deepEqual(luis.data.relations, []);
});

test('cambiar una relación no olvida la que había con alguien de la papelera', async (t) => {
  await openProject(t);
  const [ana, luis, eva] = [await make('character', 'Ana'), await make('character', 'Luis'), await make('character', 'Eva')];
  await relate(ana, eva, { mine: '', theirs: 'Hermanas' });
  await store.remove(eva.id);
  await relate(ana, luis, { mine: '', theirs: 'Amigos' });
  await restore(eva.id);
  assert.deepEqual(relationPairs(store.get(ana.id)).map((p) => p.name).sort(), ['Eva', 'Luis']);
});

test('un texto suelto de un mapa cuenta como relación, pero no tiene ficha', async (t) => {
  await openProject(t);
  const ana = await make('character', 'Ana');
  await make('mindmap', 'Mapa', { nodes: [{ id: 'a', ref: ana.id }, { id: 'x', ref: null, label: 'El consejo' }], edges: [{ id: 'e', from: 'a', to: 'x', label: 'preside' }] });
  const [pair] = relationPairs(ana);
  assert.deepEqual([pair.other, pair.name, pair.mine, pair.maps.length], [null, 'El consejo', ['preside'], 1]);
});

test('de «madre» se saca quién es hijo de quién', async (t) => {
  await openProject(t);
  await motherAndSon();
  assert.deepEqual(parentPairs().map((p) => [p.parent.name, p.child.name]), [['Ana', 'Luis']]);
});
