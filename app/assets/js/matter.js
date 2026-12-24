// Páginas preliminares y finales del libro (créditos, dedicatoria, cita, agradecimientos, sobre el
// autor), la foto del autor y sus datos de contacto. Todo va junto en los datos del proyecto (data.matter), pero
// cada cosa se lee y se guarda por su cuenta: escribir una no toca las demás, que pueden haber
// cambiado desde otra ventana u otro equipo.
import { store } from './store.js';
import { textToHtml } from './text.js';

/** Las páginas, en el orden en el que se escriben. */
export const MATTER = ['copyright', 'dedication', 'epigraph', 'acknowledgments', 'about'];

const matter = () => store.project.data.matter || {};

/** Texto de una página como HTML (las primeras versiones lo guardaban como texto plano). */
export function matterHtml(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  return /<\/?[a-z][^>]*>/i.test(v) ? v : textToHtml(v);
}

export const matterText = (key) => matterHtml(matter()[key]);

/** Lo que va con ellas sin ser una página: 'photo' (id de la imagen) y 'contact' (texto). */
export const matterValue = (key) => matter()[key] || '';

/** ¿Hay algo escrito en esa página? */
export const matterFilled = (key) => !!String(matter()[key] || '').trim();

/** Guarda una página o uno de esos datos. Con delay > 0 se agrupa, como al escribir. */
export const saveMatter = (key, value, delay = 0) => store.patchProjectData({ matter: { ...matter(), [key]: value } }, delay);
