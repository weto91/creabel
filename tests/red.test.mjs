// Quien se conecta a algo de la red de casa no tiene que acordarse del permiso de Android: lo pide la
// conexión, solo si hay alguien delante para contestar. Y un servidor WebDAV se comprueba y se explica
// igual para sincronizar que para las copias.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { phone } from './movil.mjs';
import { openProject } from './ayuda.mjs';
import { openDest, destErrorText } from '../app/assets/js/backupdest.js';
import { checkWebdav, saveWebdav, connectPeer, syncNow, syncStatus } from '../app/assets/js/local/syncer.js';
import { syncErrorText } from '../app/assets/js/pages/syncsettings.js';

const NAS = { url: 'http://192.168.1.5:5005/webdav', user: 'ana', password: 'x', root: 'copias', insecure: false };

/** Un servidor de mentira: guarda en memoria o contesta siempre lo mismo (`status`). */
const server = { files: new Map(), status: 0 };
Object.assign(globalThis.__TAURI__, {
  core: { invoke: async () => { throw new Error('no disponible'); } },
  http: {
    async fetch(url, { method, body }) {
      if (phone.network !== 'granted') throw new Error('EPERM');
      const reply = (status, data = '') => new Response(status === 204 ? null : data, { status });
      if (method === 'MKCOL') return reply(201);
      if (server.status) return reply(server.status);
      if (method === 'PUT') { server.files.set(url, body); return reply(201); }
      if (method === 'DELETE') { server.files.delete(url); return reply(204); }
      return server.files.has(url) ? reply(200, server.files.get(url)) : reply(404);
    },
  },
});

beforeEach(() => {
  Object.assign(phone, { network: 'prompt', answers: 'granted', asked: 0 });
  server.files.clear();
  server.status = 0;
});

test('al comprobar un servidor de casa se pide el permiso, una vez', async () => {
  await checkWebdav(NAS);
  assert.equal(phone.asked, 1);
  assert.equal(server.files.size, 0, 'la prueba no deja nada en el servidor');
});

test('también al hacer una copia a mano en él', async () => {
  const dest = openDest({ kind: 'webdav', ...NAS }, { ask: true });
  await dest.check();
  await dest.write('a.creabel.zip', new Blob(['uno']));
  assert.equal(phone.asked, 1);
  assert.deepEqual([...server.files.keys()], ['http://192.168.1.5:5005/webdav/copias/a.creabel.zip']);
});

test('un servidor de internet no necesita ese permiso', async () => {
  phone.network = 'granted';
  await checkWebdav({ ...NAS, url: 'https://nube.ejemplo.com/dav' });
  phone.network = 'prompt';
  await assert.rejects(checkWebdav({ ...NAS, url: 'https://nube.ejemplo.com/dav' }));
  assert.equal(phone.asked, 0);
});

test('las copias automáticas y la sincronización automática no preguntan: dicen qué falta', async (t) => {
  await openProject(t);
  await assert.rejects(openDest({ kind: 'webdav', ...NAS }).check(), (err) => destErrorText(err) === syncErrorText({ code: 'sync_local_network' }));
  await saveWebdav(NAS);
  await syncNow();
  assert.equal(syncStatus().errors.webdav.code, 'sync_local_network');
  assert.equal(phone.asked, 0);
});

test('emparejar un equipo pide el permiso', async (t) => {
  await openProject(t);
  const { reached } = await connectPeer({ id: 'pc', name: 'PC', hosts: ['192.168.1.20'], port: 47823, token: 'abcdefghijklmnop' }).catch((err) => ({ reached: err.code }));
  assert.equal(phone.asked, 1);
  assert.notEqual(reached, true);
});

test('un servidor lleno lo dice igual en los dos sitios', async () => {
  phone.network = 'granted';
  server.status = 507;
  await assert.rejects(checkWebdav(NAS), (err) => syncErrorText(err) === 'No queda espacio.');
  await assert.rejects(openDest({ kind: 'webdav', ...NAS }).write('a.creabel.zip', new Blob(['x'])), (err) => destErrorText(err) === 'No queda espacio.');
});

test('un usuario que no vale se explica igual en los dos sitios', async () => {
  phone.network = 'granted';
  server.status = 401;
  const texts = [];
  await checkWebdav(NAS).catch((err) => texts.push(syncErrorText(err)));
  await openDest({ kind: 'webdav', ...NAS }).check().catch((err) => texts.push(destErrorText(err)));
  assert.equal(texts.length, 2);
  assert.equal(texts[0], texts[1]);
});
