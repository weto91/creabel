// Lo justo de un navegador para las reglas que leen textos con formato: convierte el HTML que guarda
// Creabel (etiquetas bien cerradas, sin nada raro) en nodos que se pueden recorrer. No limpia ni
// dibuja nada: lo que dependa de eso se prueba en la aplicación.
const VOID = new Set(['BR', 'IMG', 'HR']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00A0' };
const decode = (s) => s.replace(/&(#?\w+);/g, (all, name) => ENTITIES[name] ?? all);

function parse(html) {
  const root = { nodeType: 11, childNodes: [] };
  const open = [root];
  for (const [, close, tag, text] of String(html).matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*>|([^<]+)/g)) {
    const parent = open[open.length - 1];
    if (text !== undefined) parent.childNodes.push({ nodeType: 3, data: decode(text), childNodes: [] });
    else if (close) { if (open.length > 1) open.pop(); }
    else {
      const node = { nodeType: 1, tagName: tag.toUpperCase(), childNodes: [] };
      parent.childNodes.push(node);
      if (!VOID.has(node.tagName)) open.push(node);
    }
  }
  return root;
}

class Template {
  set innerHTML(html) { this.content = parse(html); }
}

globalThis.document = { createElement: (name) => { if (name !== 'template') throw new Error(`tests/html.mjs no sabe crear <${name}>`); return new Template(); } };
// Limpiar el HTML es cosa del navegador: aquí se da por limpio, porque lo ponen las propias pruebas.
globalThis.DOMParser = class { parseFromString(html) { return { body: { childNodes: [], innerHTML: html.replace(/<\/?body>/g, '') } }; } };
