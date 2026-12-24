// Un mapa de relaciones y las páginas del libro guardan solo lo que se cambia aquí: lo que llegue
// entretanto de otra ventana u otro equipo se queda.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openProject, restore, elsewhere } from './ayuda.mjs';
import { store } from '../app/assets/js/store.js';
import { api } from '../app/assets/js/api.js';
import { mapGraph } from '../app/assets/js/mapgraph.js';
import { matterText, saveMatter } from '../app/assets/js/matter.js';

const make = (type, name, data = {}) => store.create(type, { name, data });
const saved = async (id) => { await store.flush(); return (await api.get('entities/' + id)).data; };
const ids = (list) => list.map((x) => x.id);

async function familyMap() {
  const [ana, luis, eva] = [await make('character', 'Ana'), await make('character', 'Luis'), await make('character', 'Eva')];
  const map = await make('mindmap', 'Familia', {
    nodes: [{ id: 'a', ref: ana.id, x: 100, y: 100 }, { id: 'l', ref: luis.id, x: 300, y: 100 }, { id: 'e', ref: eva.id, x: 500, y: 100 }],
    edges: [{ id: 'al', from: 'a', to: 'l', label: 'madre' }],
  });
  return { map, ana, luis, eva };
}

test('una flecha dibujada en otra ventana sigue ahí al mover aquí una ficha', async (t) => {
  await openProject(t);
  const { map } = await familyMap();
  const graph = mapGraph(map);
  await elsewhere('entities/' + map.id, { data_patch: { edges: [...map.data.edges, { id: 'le', from: 'l', to: 'e', label: 'hermano' }] } });
  await store.sync();
  graph.nodes.find((n) => n.id === 'a').x = 150;
  graph.save();
  const data = await saved(map.id);
  assert.deepEqual(ids(data.edges), ['al', 'le']);
  assert.equal(data.nodes[0].x, 150);
});

test('lo llegado de fuera se ve en el mapa después de guardar', async (t) => {
  await openProject(t);
  const { map } = await familyMap();
  const graph = mapGraph(map);
  await elsewhere('entities/' + map.id, { data_patch: { edges: [...map.data.edges, { id: 'le', from: 'l', to: 'e', label: 'hermano' }] } });
  await store.sync();
  const ana = graph.nodes[0];
  ana.x = 150;
  graph.save();
  assert.deepEqual(ids(graph.edges), ['al', 'le']);
  assert.equal(graph.nodes[0], ana, 'la ficha que se está arrastrando sigue siendo la misma');
});

test('la colocación elegida en otra ventana no se deshace', async (t) => {
  await openProject(t);
  const { map } = await familyMap();
  const graph = mapGraph(map);
  await elsewhere('entities/' + map.id, { data_patch: { layout: 'auto' } });
  await store.sync();
  graph.nodes[0].x = 150;
  graph.save();
  assert.equal((await saved(map.id)).layout, 'auto');
});

test('quitar una ficha del mapa la quita con sus flechas', async (t) => {
  await openProject(t);
  const { map } = await familyMap();
  const graph = mapGraph(map);
  graph.removeNode('a');
  graph.save();
  const data = await saved(map.id);
  assert.deepEqual(ids(data.nodes), ['l', 'e']);
  assert.deepEqual(data.edges, []);
});

test('un personaje en la papelera no se dibuja, pero vuelve al mapa con sus flechas', async (t) => {
  await openProject(t);
  const { map, ana } = await familyMap();
  await store.remove(ana.id);
  const graph = mapGraph(map);
  assert.deepEqual(ids(graph.nodes), ['l', 'e']);
  assert.deepEqual(graph.edges, []);
  graph.nodes[0].x = 320;
  graph.save();
  await restore(ana.id);
  const again = mapGraph(store.get(map.id));
  assert.deepEqual(ids(again.nodes).sort(), ['a', 'e', 'l']);
  assert.deepEqual(ids(again.edges), ['al']);
});

test('quitar una ficha se lleva también las flechas a alguien de la papelera', async (t) => {
  await openProject(t);
  const { map, ana } = await familyMap();
  await store.remove(ana.id);
  const graph = mapGraph(map);
  graph.removeNode('l');
  graph.save();
  assert.deepEqual((await saved(map.id)).edges, []);
});

test('escribir la dedicatoria no borra lo que otra ventana ha escrito sobre el autor', async (t) => {
  const project = await openProject(t);
  await store.patchProjectData({ matter: { about: '<p>Texto viejo</p>', dedication: '' } });
  await elsewhere('projects/' + project.id, { data_patch: { matter: { about: '<p>Texto nuevo</p>', dedication: '' } } });
  await store.sync();
  await saveMatter('dedication', '<p>A Eva</p>');
  await store.flush();
  const { matter } = (await api.get('projects/' + project.id)).project.data;
  assert.deepEqual(matter, { about: '<p>Texto nuevo</p>', dedication: '<p>A Eva</p>' });
});

test('lo escrito seguido en dos páginas del libro se guarda entero', async (t) => {
  const project = await openProject(t);
  saveMatter('about', '<p>Autora</p>', 1000);
  saveMatter('dedication', '<p>A Eva</p>', 1000);
  await saveMatter('photo', 'img1');
  await store.flush();
  const { matter } = (await api.get('projects/' + project.id)).project.data;
  assert.deepEqual(matter, { about: '<p>Autora</p>', dedication: '<p>A Eva</p>', photo: 'img1' });
});

test('una página del libro antigua, en texto plano, se lee en párrafos', async (t) => {
  await openProject(t);
  await store.patchProjectData({ matter: { about: 'Uno\nDos' } });
  assert.equal(matterText('about'), '<p>Uno</p><p>Dos</p>');
});
