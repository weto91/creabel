// Un servidor WebDAV elegido por el usuario (su NAS, Nextcloud, un servicio en la nube…): sus datos en
// pantalla y la conexión. Lo usan igual la sincronización y las copias de seguridad.
//   { url, user, password, root (carpeta), insecure (acepta certificados no válidos) }
import { h } from './dom.js';
import { t } from './i18n.js';
import { toast } from './ui.js';
import { webdavTransport } from './local/transports.js';
import { isLocalUrl, reachable } from './local/network.js';

/** La conexión con un servidor (ver transports.js). `ask`: hay alguien delante a quien pedir permisos. */
export const openServer = (settings, { ask = false } = {}) => reachable(webdavTransport(settings), { local: isLocalUrl(settings.url), ask });

/** Los campos de un servidor, con sus datos actuales: { nodes, read() }. read() da lo escrito, o null si falta la dirección (y lo dice). */
export function serverFields(settings) {
  const input = (value, attrs = {}) => { const el = h('input.input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs }); el.value = value || ''; return el; };
  const row = (label, control) => h('label.form-row', h('span.form-label', label), control);
  const url = input(settings.url, { type: 'url', placeholder: 'https://servidor.ejemplo:5006/webdav' });
  const user = input(settings.user);
  const password = input(settings.password, { type: 'password', autocomplete: 'new-password' });
  const root = input(settings.root);
  const insecure = h('input', { type: 'checkbox' });
  insecure.checked = !!settings.insecure;
  const warn = h('p.notice.small', t('sync.insecureWarn'));
  const showWarn = () => { warn.hidden = !insecure.checked; };
  insecure.addEventListener('change', showWarn);
  showWarn();
  return {
    nodes: [
      row(t('sync.url'), url), row(t('sync.user'), user), row(t('sync.password'), password), row(t('sync.root'), root),
      h('label.form-check', insecure, h('span', t('sync.insecure'))), warn,
    ],
    read() {
      if (!url.value.trim()) { toast(t('sync.urlMissing'), 'error'); url.focus(); return null; }
      return { url: url.value.trim(), user: user.value.trim(), password: password.value, root: root.value.trim().replace(/^\/+|\/+$/g, ''), insecure: insecure.checked };
    },
  };
}
