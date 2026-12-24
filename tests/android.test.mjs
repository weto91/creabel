// Lo que se le pide a Android: guardar, abrir, imprimir, elegir carpeta y el permiso de red.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { phone } from './movil.mjs';
import * as android from '../app/assets/js/android.js';
import { openDest, pickFolder, destErrorText } from '../app/assets/js/backupdest.js';
import { loadLang } from '../app/assets/js/i18n.js';

const COPIES = 'content://copias';
beforeEach(async () => {
  await loadLang('es');
  Object.assign(phone, { pick: 'novela.zip', files: new Map(), folders: new Map([[COPIES, new Map()]]), chooses: null, opened: [], printed: [], fail: '', printFails: '', open: new Map() });
});

test('guarda donde dice el usuario, también un archivo que no cabe de una vez', async () => {
  const text = 'creabel '.repeat(100000); // 800 kB: van varios trozos
  assert.equal(await android.save(new Blob([text]), 'otro nombre.zip'), 'novela.zip');
  assert.equal(phone.files.get('novela.zip'), text);
});

test('si el usuario cancela, no se guarda nada', async () => {
  phone.pick = null;
  assert.equal(await android.save(new Blob(['x']), 'novela.zip'), null);
  assert.equal(phone.files.size, 0);
});

test('si falla a mitad, lo dice y no deja el archivo a medias', async () => {
  phone.fail = 'ENOSPC (No space left on device)';
  await assert.rejects(android.save(new Blob(['x']), 'novela.zip'), /No space left/);
  assert.equal(phone.open.size, 0);
  assert.equal(phone.files.size, 0);
});

test('abre un archivo con otro programa y, si no hay ninguno, lo dice', async () => {
  await android.open(new Blob(['pdf']), 'mapa.pdf');
  assert.deepEqual(phone.opened, [{ name: 'mapa.pdf', text: 'pdf' }]);
  phone.fail = 'ActivityNotFoundException';
  await assert.rejects(android.open(new Blob(['pdf']), 'mapa.pdf'), /ActivityNotFound/);
});

test('imprime un documento con su medida y dice si no ha podido', async () => {
  await android.print(new Blob(['<p>Hola</p>']), 'Novela', { width: 148, height: 210 });
  assert.deepEqual(phone.printed, [{ title: 'Novela', width: 148, height: 210, text: '<p>Hola</p>' }]);
  phone.printFails = 'sin impresora';
  await assert.rejects(android.print(new Blob(['x']), 'Novela'), /sin impresora/);
});

test('las copias van a la carpeta elegida', async () => {
  phone.chooses = COPIES;
  const folder = await pickFolder();
  assert.deepEqual(folder, { kind: 'folder', path: COPIES, name: 'Copias' });
  const dest = openDest(folder);
  await dest.check();
  await dest.write('a.creabel.zip', new Blob(['uno']));
  phone.folders.get(COPIES).set('foto.jpg', 'x');
  assert.deepEqual(await dest.list(), ['a.creabel.zip']);
  await dest.remove('a.creabel.zip');
  assert.deepEqual(await dest.list(), []);
});

test('si se cancela al elegir carpeta, no hay carpeta', async () => {
  assert.equal(await pickFolder(), null);
});

test('un fallo de la carpeta se explica', async () => {
  const dest = openDest({ kind: 'folder', path: COPIES, name: 'Copias' });
  phone.fail = 'ENOSPC (No space left on device)';
  await assert.rejects(dest.write('a.creabel.zip', new Blob(['uno'])), (err) => destErrorText(err) === 'No queda espacio.');
  phone.folders.clear();
  await assert.rejects(dest.list(), (err) => destErrorText(err) === 'La carpeta no existe o no está conectada.');
});

test('lo que falló la última vez se enseña hasta que se borra', () => {
  phone.crash = 'java.lang.IllegalStateException';
  assert.equal(android.lastCrash(), 'java.lang.IllegalStateException');
  android.forgetCrash();
  assert.equal(android.lastCrash(), '');
});
