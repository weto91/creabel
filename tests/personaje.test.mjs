// El estado de un personaje principal sale siempre de sus secciones, se cambien desde donde se cambien.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './html.mjs';
import { openProject } from './ayuda.mjs';
import { store } from '../app/assets/js/store.js';
import { CHARACTER_SECTIONS } from '../app/assets/js/model.js';
import { setSection, toMain, toSecondary } from '../app/assets/js/charactersheet.js';
import { elementData } from '../app/assets/js/export/elements.js';
import { readElementsFile, planElementsImport, applyElementsImport } from '../app/assets/js/import/elements.js';

const finished = () => Object.fromEntries(CHARACTER_SECTIONS.map((s) => [s.key, { mode: 'free', free: `<p>${s.key}</p>`, status: 2 }]));
const make = (data, fields = {}) => store.create('character', { name: 'Ana', data, ...fields });

test('al terminar la última sección, el personaje queda terminado', async (t) => {
  await openProject(t);
  const sections = finished();
  sections.conflict = { status: 1 };
  const ana = await make({ kind: 'main', sections });
  await setSection(ana, 'conflict', { status: 2 });
  assert.equal(ana.status, 2);
});

test('un personaje con todas sus secciones terminadas se importa terminado, aunque el archivo no lo diga', async (t) => {
  await openProject(t);
  const ana = await make({ kind: 'main', sections: finished() }, { status: 2 });
  const file = new File([JSON.stringify({ type: 'character', items: [{ ...elementData(ana), status: undefined }] })], 'personajes.json', { type: 'application/json' });
  await store.remove(ana.id);
  const plan = planElementsImport('character', await readElementsFile(file, 'character'));
  await applyElementsImport('character', plan);
  const [again] = store.list('character');
  assert.equal(again.data.sections.conflict.status, 2);
  assert.equal(again.status, 2);
});

test('un secundario que pasa a principal toma el estado de sus secciones', async (t) => {
  await openProject(t);
  const ana = await make({ kind: 'secondary', sections: { personal: { status: 1 } } }, { body: '<p>Capitana</p>', status: 2 });
  await toMain(ana);
  assert.equal(ana.data.kind, 'main');
  assert.equal(ana.status, 1);
  assert.equal(ana.body, '');
  assert.equal(ana.data.sections.personal.free, '<p>Capitana</p>');
});

test('ir a secundario y volver no repite los textos', async (t) => {
  await openProject(t);
  const ana = await make({ kind: 'main', sections: { conflict: { free: '<p>Quiere volver</p>', status: 1 } } });
  await toSecondary(ana);
  assert.match(ana.body, /Quiere volver/);
  await toMain(ana);
  assert.deepEqual(ana.data.sections, { conflict: { free: '<p>Quiere volver</p>', status: 1 } });
  assert.equal(ana.status, 1);
});
