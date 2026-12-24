// Un proyecto de verdad, con el motor y el almacén de la aplicación, guardado en memoria.
import { initApi, api } from '../app/assets/js/api.js';
import { memoryAdapter } from '../app/assets/js/local/adapter-browser.js';
import { loadLang } from '../app/assets/js/i18n.js';
import { store } from '../app/assets/js/store.js';

/** Crea un proyecto y lo deja abierto en el almacén. `t` es la prueba: al terminar, se cierra. */
export async function openProject(t, name = 'Novela') {
  await loadLang('es');
  await initApi({ adapter: memoryAdapter() });
  const project = await api.post('projects', { name });
  await store.open(project.id);
  t.after(async () => { await store.flush(); await store.logWords(); store.close(); });
  return project;
}

/** Devuelve algo de la papelera, como hace su página. */
export async function restore(id) {
  const pid = store.project.id;
  await store.flush();
  await api.post(`entities/${id}/restore`);
  await store.open(pid);
}

/** Lo que escribe otra ventana u otro equipo: va directo al motor, sin pasar por este almacén. */
export const elsewhere = (path, body) => api.post(path, body);
