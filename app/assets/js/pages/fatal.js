// Pantalla de error de arranque (no se puede leer la base de datos, la ventana principal no responde…).
import { h, clear } from '../dom.js';
import { t } from '../i18n.js';
import { btn, errorText } from '../ui.js';

export function fatalScreen(err) {
  const code = (err && err.code) || '';
  clear(document.getElementById('app')).append(h('div.auth-screen',
    h('div.auth-card',
      h('div.auth-brand', h('img', { src: 'assets/img/favicon.svg', alt: '', width: 44, height: 44 }), h('h1', 'Creabel')),
      h('h2', t('fatal.title')),
      h('pre.error-detail', ((err && err.message) || errorText(err)) + (code ? `  [${code}]` : '')),
      btn(t('common.retry'), { kind: 'primary', icon: 'history', onClick: () => location.reload() }))));
}
