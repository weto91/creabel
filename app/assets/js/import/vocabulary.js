// Los rótulos que aparecen en un archivo exportado («Personaje secundario», «Fertig», «Scène»…),
// en todos los idiomas de la interfaz. Se exporta en el idioma de quien lo hace, y el archivo
// puede volver con la interfaz en otro: la importación tiene que entenderlos todos.
import { loadAllLangs, loadedLangs, trAll } from '../i18n.js';
import { plain } from '../dateparse.js';

/** Carga los idiomas. Hay que esperarla antes de leer un archivo. */
export const loadVocabulary = () => loadAllLangs();

/** Rótulos (sin acentos) de unas claves de traducción en todos los idiomas, y otros sueltos. */
export const labelSet = (keys, extra = []) => new Set([...keys.flatMap(trAll), ...extra].filter(Boolean).map(plain));

/** Un vocabulario que se prepara al usarlo (y otra vez si después se carga algún idioma más). */
export function vocabulary(build) {
  let value = null;
  let loaded = -1;
  return () => {
    if (loaded !== loadedLangs()) {
      loaded = loadedLangs();
      value = build();
    }
    return value;
  };
}

/**
 * Qué valor, de una lista, es un texto escrito en cualquier idioma (undefined si ninguno).
 * `keys(valor)` da sus claves de traducción; `also(valor)`, otras formas de escribirlo.
 */
export function oneOf(text, values, keys, also = () => []) {
  const want = plain(text);
  if (!want) return undefined;
  return values.find((v) => [...also(v), ...keys(v).flatMap(trAll)].some((label) => label && plain(label) === want));
}
