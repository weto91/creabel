// Los enlaces entre fichas (quién sale en una escena, los miembros de un grupo…) sobreviven a la
// papelera: lo que apunta a algo borrado no se ve, pero vuelve si se restaura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openProject, restore } from './ayuda.mjs';
import { store } from '../app/assets/js/store.js';
import { linksIn, linksPatch } from '../app/assets/js/links.js';
import { sceneLocationIds, scenePeople, eventLinks } from '../app/assets/js/model.js';
import { computeAutoTags, buildDetector } from '../app/assets/js/mentions.js';
import { saveEvent } from '../app/assets/js/components.js';

const make = (type, name, data = {}) => store.create(type, { name, data });
const ids = (list) => list.map((e) => e.id);

test('abrir una escena no olvida a un personaje que está en la papelera', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  const scene = await make('scene', 'Llegada', { characters: ids([ana, luis]) });
  await store.remove(ana.id);
  const patch = computeAutoTags(scene, buildDetector()('Nadie dice ningún nombre.'));
  if (patch) await store.patchData(scene.id, patch);
  await restore(ana.id);
  assert.deepEqual(scenePeople(store.get(scene.id)).map((e) => e.name), ['Ana', 'Luis']);
});

test('lo que puso la detección y está en la papelera sigue siendo automático al restaurarlo', async (t) => {
  await openProject(t);
  const ana = await make('character', 'Ana');
  const scene = await make('scene', 'Llegada');
  const see = async (text) => { const patch = computeAutoTags(store.get(scene.id), buildDetector()(text)); if (patch) await store.patchData(scene.id, patch); };
  await see('Llega Ana.');
  await store.remove(ana.id);
  await see('Llega Ana.');
  await restore(ana.id);
  assert.deepEqual(scenePeople(store.get(scene.id)).map((e) => e.name), ['Ana']);
  await see('No llega nadie.');
  assert.deepEqual(scenePeople(store.get(scene.id)), []);
});

test('una lista solo enseña lo que existe', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  const group = await make('group', 'Tripulación', { members: ids([ana, luis]) });
  await store.remove(ana.id);
  assert.deepEqual(linksIn(group, 'members'), [luis.id]);
});

test('al cambiar una lista, lo que está en la papelera se queda en su sitio', async (t) => {
  await openProject(t);
  const [ana, luis, eva] = [await make('character', 'Ana'), await make('character', 'Luis'), await make('character', 'Eva')];
  const group = await make('group', 'Tripulación', { members: ids([ana, luis]) });
  await store.remove(ana.id);
  await store.patchData(group.id, linksPatch(group, 'members', [luis.id, eva.id]));
  await restore(ana.id);
  assert.deepEqual(linksIn(store.get(group.id), 'members'), ids([ana, luis, eva]));
});

test('quitar un elemento que se ve lo quita de verdad', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  const group = await make('group', 'Tripulación', { members: ids([ana, luis]) });
  await store.patchData(group.id, linksPatch(group, 'members', [luis.id]));
  assert.deepEqual(store.get(group.id).data.members, [luis.id]);
});

test('una revelación se oculta si falta la escena o el personaje, y vuelve con ellos', async (t) => {
  await openProject(t);
  const ana = await make('character', 'Ana');
  const scene = await make('scene', 'Llegada');
  const reveals = [{ id: 'r1', who: ana.id, scene: scene.id }, { id: 'r2', who: 'reader', scene: scene.id }];
  const secret = await make('secret', 'La herencia', { reveals });
  await store.remove(ana.id);
  assert.deepEqual(linksIn(secret, 'reveals').map((r) => r.id), ['r2']);
  await store.patchData(secret.id, linksPatch(secret, 'reveals', []));
  await restore(ana.id);
  assert.deepEqual(linksIn(store.get(secret.id), 'reveals').map((r) => r.id), ['r1']);
});

test('los lugares de una escena conservan el oculto y su primero visible', async (t) => {
  await openProject(t);
  const [puerto, faro, isla] = [await make('location', 'Puerto'), await make('location', 'Faro'), await make('location', 'Isla')];
  const scene = await make('scene', 'Travesía', { locations: ids([puerto, faro]), locationId: puerto.id });
  await store.remove(puerto.id);
  await store.patchData(scene.id, linksPatch(scene, 'locations', ids([isla, faro])));
  assert.equal(store.get(scene.id).data.locationId, isla.id);
  await restore(puerto.id);
  assert.deepEqual(sceneLocationIds(store.get(scene.id)), ids([puerto, isla, faro]));
});

test('una escena antigua, con un solo lugar, también lo conserva', async (t) => {
  await openProject(t);
  const [puerto, faro] = [await make('location', 'Puerto'), await make('location', 'Faro')];
  const scene = await make('scene', 'Travesía', { locationId: puerto.id });
  await store.remove(puerto.id);
  await store.patchData(scene.id, linksPatch(scene, 'locations', [faro.id]));
  await restore(puerto.id);
  assert.deepEqual(sceneLocationIds(store.get(scene.id)), ids([puerto, faro]));
});

test('editar un evento conserva a quién pertenece y dónde ocurre aunque estén en la papelera', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  const [llegada, cena] = [await make('scene', 'Llegada'), await make('scene', 'Cena')];
  const ev = await make('event', 'Eclipse', { time: '2020-01-01T10:00', targets: ids([ana, luis]), scenes: [{ id: llegada.id, mode: 'told' }, { id: cena.id, mode: 'told' }] });
  await store.remove(ana.id);
  await store.remove(llegada.id);
  await saveEvent(ev, { title: 'Eclipse total', time: '2020-01-01T10:00', description: '', targets: [luis.id], scenes: [{ id: cena.id, mode: 'told' }] });
  await restore(ana.id);
  await restore(llegada.id);
  const now = store.get(ev.id);
  assert.equal(now.name, 'Eclipse total');
  assert.deepEqual(linksIn(now, 'targets'), ids([ana, luis]));
  assert.deepEqual(eventLinks(now).map((l) => l.scene.name), ['Llegada', 'Cena']);
});

test('quitar a todos los que se ven de un evento lo hace general, también para los de la papelera', async (t) => {
  await openProject(t);
  const [ana, luis] = [await make('character', 'Ana'), await make('character', 'Luis')];
  const ev = await make('event', 'Eclipse', { time: '2020-01-01T10:00', targets: ids([ana, luis]) });
  await store.remove(ana.id);
  await saveEvent(ev, { title: 'Eclipse', time: '2020-01-01T10:00', description: '', targets: [], scenes: [] });
  assert.deepEqual(store.get(ev.id).data.targets, []);
});

test('retocar un evento cuyo único personaje está en la papelera no lo desliga de él', async (t) => {
  await openProject(t);
  const ana = await make('character', 'Ana');
  const ev = await make('event', 'Eclipse', { time: '2020-01-01T10:00', targets: [ana.id] });
  await store.remove(ana.id);
  await saveEvent(ev, { title: 'Eclipse total', time: '2020-01-01T10:00', description: '', targets: [], scenes: [] });
  await restore(ana.id);
  assert.deepEqual(linksIn(store.get(ev.id), 'targets'), [ana.id]);
});
