// Un personaje es principal (su ficha son secciones: data.sections, { clave: { mode, answers, free,
// status } }) o secundario (un solo texto, en body). Aquí se cambian sus secciones y se pasa de uno a
// otro. El estado de un principal sale siempre del de sus secciones: por eso no se guardan de otra forma.
import { store } from './store.js';
import { t } from './i18n.js';
import { htmlToText, escapeHtml } from './text.js';
import { CHARACTER_SECTIONS, questionsFor } from './model.js';

/** Terminado si lo están todas las secciones, por hacer si no hay ninguna empezada y, si no, en curso. */
function statusOf(sections) {
  const states = CHARACTER_SECTIONS.map((s) => (sections[s.key] && sections[s.key].status) || 0);
  if (states.every((s) => s === 2)) return 2;
  return states.every((s) => s === 0) ? 0 : 1;
}

/** Deja un personaje como principal, con estas secciones. `more`: otros campos que se guardan a la vez. */
export function setSections(c, sections, { delay = 0, ...more } = {}) {
  return store.update(c.id, { ...more, data: { ...c.data, kind: 'main', sections }, status: statusOf(sections) }, delay);
}

/** Cambia algo de una sección: su texto, sus respuestas, su estado… */
export function setSection(c, key, patch, delay = 0) {
  const sections = c.data.sections || {};
  return setSections(c, { ...sections, [key]: { ...(sections[key] || {}), ...patch } }, { delay });
}

/** Texto único con todo lo escrito en las secciones. */
function composeBody(c) {
  let out = '';
  for (const s of CHARACTER_SECTIONS) {
    const sec = (c.data.sections || {})[s.key];
    if (!sec) continue;
    let html = sec.free || '';
    if (s.interview && sec.mode !== 'free') {
      html = questionsFor(s.key).map((q) => ((sec.answers || {})[q.k] ? `<p><b>${escapeHtml(q.text)}</b></p>${sec.answers[q.k]}` : '')).join('');
    }
    if (htmlToText(html)) out += `<p><b>${t('section.' + s.key)}</b></p>${html}`;
  }
  return out;
}

/** Dos textos (HTML) seguidos. Si uno ya está entero dentro del otro, no se repite. */
function joinTexts(a, b) {
  const plain = (html) => htmlToText(html).replace(/\s+/g, ' ').trim();
  const [x, y] = [plain(a), plain(b)];
  if (!y || x.includes(y)) return a || '';
  if (!x || y.includes(x)) return b || '';
  return a + b;
}

/** Pasa a secundario: todo lo escrito va a su texto. Las secciones se guardan, por si vuelve. */
export function toSecondary(c) {
  return store.update(c.id, { body: joinTexts(c.body, composeBody(c)), data: { ...c.data, kind: 'secondary' } });
}

/**
 * Pasa a principal. El texto va a «Datos personales», junto con lo que ya hubiera; si es el que se
 * compuso con las secciones al pasarlo a secundario y no se ha tocado, ya está en ellas.
 */
export function toMain(c) {
  const sections = { ...(c.data.sections || {}) };
  if (htmlToText(c.body) && htmlToText(c.body) !== htmlToText(composeBody(c))) {
    const personal = sections.personal || {};
    sections.personal = { ...personal, mode: 'free', free: joinTexts(personal.free, c.body) };
  }
  return setSections(c, sections, { body: '' });
}
