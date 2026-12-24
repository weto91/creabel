// Cada módulo de la interfaz se tiene que poder cargar sin navegador: es lo que permite probar sus
// reglas aquí. Lo que necesite una ventana se hace al arrancar o al usarlo, no al importar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../app/assets/js/', import.meta.url));
// main.js es el arranque: importarlo es abrir la aplicación.
const BOOT = ['main.js'];

function modules(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return modules(path);
    return name.endsWith('.js') ? [path] : [];
  });
}

test('todos los módulos se cargan sin navegador', async () => {
  assert.equal(typeof globalThis.document, 'undefined');
  const failed = [];
  for (const path of modules(root)) {
    const name = relative(root, path).replaceAll('\\', '/');
    if (BOOT.includes(name)) continue;
    try { await import(pathToFileURL(path)); } catch (err) { failed.push(`${name}: ${err.message}`); }
  }
  assert.deepEqual(failed, []);
});
