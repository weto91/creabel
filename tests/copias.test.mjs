// El historial de copias de cada proyecto: cuándo se hizo la última, si toca otra y cuáles sobran. El
// recordatorio y las copias automáticas preguntan aquí, así que cuentan igual.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phone } from './movil.mjs';
import './html.mjs';
import { openProject } from './ayuda.mjs';
import { api } from '../app/assets/js/api.js';
import { pendingCopy, addCopy, backupsDue, lastCopy } from '../app/assets/js/backuphistory.js';
import { saveBackupConfig, runAutoBackups, backupStatus, backupNow } from '../app/assets/js/autobackup.js';

// Las fechas se guardan en UTC; los días que cuentan son los del usuario.
const utc = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm).toISOString().slice(0, 19).replace('T', ' ');
const now = new Date(2026, 4, 10, 9, 0);
const project = (more) => ({ id: 'p', words: 100, chapters: 1, created_at: utc(2026, 5, 1, 10), updated_at: utc(2026, 5, 10, 8), ...more });

test('los días se cuentan por el calendario: copiado anoche es ayer', () => {
  assert.deepEqual(pendingCopy(project(), utc(2026, 5, 9, 23), now), { days: 1, never: false });
});

test('sin cambios desde la última copia no hay nada pendiente', () => {
  assert.equal(pendingCopy(project(), utc(2026, 5, 10, 8, 30), now), null);
});

test('sin ninguna copia se cuenta desde que se creó', () => {
  assert.deepEqual(pendingCopy(project(), '', now), { days: 9, never: true });
});

test('un proyecto recién creado y vacío no tiene nada que copiar; uno con personajes, sí', () => {
  const empty = project({ words: 0, chapters: 0, updated_at: utc(2026, 5, 1, 10) });
  assert.equal(pendingCopy(empty, '', now), null);
  assert.notEqual(pendingCopy({ ...empty, updated_at: utc(2026, 5, 2, 10) }, '', now), null);
});

test('al pasar del número de copias sobran las más antiguas', () => {
  const { record, surplus } = addCopy({ files: ['a', 'b', 'c'] }, { name: 'd', at: 'hoy', missing: [] }, 3);
  assert.deepEqual(surplus, ['a']);
  assert.deepEqual(record, { at: 'hoy', files: ['a', 'b', 'c', 'd'] });
  assert.deepEqual(addCopy({ files: ['a', 'b', 'c'] }, { name: 'd', at: 'hoy', missing: [] }, 0).surplus, []);
});

test('una copia a la que le faltan archivos no borra ninguna completa', () => {
  const before = { files: ['a', 'b', 'c'], partial: ['b'] };
  const { record, surplus } = addCopy(before, { name: 'd', at: 'hoy', missing: ['mapa.png'] }, 2);
  assert.deepEqual(surplus, ['b']);
  assert.deepEqual(record, { at: 'hoy', files: ['a', 'b', 'c', 'd'], partial: ['b', 'd'], missing: ['mapa.png'] });
});

const FOLDER = { kind: 'folder', path: 'content://copias', name: 'Copias' };

test('las copias automáticas se hacen si toca, borran las que sobran y cuentan para el recordatorio', async (t) => {
  const { id } = await openProject(t, 'La isla');
  const folder = new Map([['de otro.creabel.zip', 'x']]);
  phone.folders.set(FOLDER.path, folder);
  await saveBackupConfig({ auto: true, every: 1, keep: 1, dest: FOLDER });
  assert.equal(await runAutoBackups(), 0, 'vacío: nada que copiar');
  await api.post(`projects/${id}/entities`, { type: 'chapter', name: 'Uno' });
  assert.equal(await runAutoBackups(), 1);
  assert.equal(await runAutoBackups(), 0, 'ya está copiado');
  assert.deepEqual([...folder.keys()].filter((n) => n.startsWith('la-isla')).length, 1);
  assert.ok(lastCopy(id), 'el recordatorio lo sabe');
  assert.deepEqual(backupsDue(await api.get('projects')), []);
  assert.equal(backupStatus().projects[id].files.length, 1);
  assert.ok(folder.has('de otro.creabel.zip'));
});

test('una copia a mano cuenta para el recordatorio, pero no para las que se borran solas', async (t) => {
  const { id } = await openProject(t, 'El faro');
  phone.folders.set(FOLDER.path, new Map());
  await saveBackupConfig({ auto: false, dest: FOLDER });
  await backupNow(FOLDER, [id]);
  assert.ok(lastCopy(id));
  assert.equal(backupStatus().projects[id], undefined);
});
