// La red de este dispositivo: si puede llegar a una dirección de casa y, si no, por qué. En Android
// hace falta un permiso (ver android.js); en Windows, que el cortafuegos deje entrar a los demás.
import { t } from '../i18n.js';
import { isDesktopApp, invoke } from '../platform.js';
import { localNetworkState } from '../android.js';
import { needPermission } from '../permissions.js';

/** ¿Es una dirección de la red de casa? (IPv4 privada o de enlace local, o un nombre .local) */
export function isLocalUrl(url) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch (err) { return false; }
  if (host.endsWith('.local')) return true;
  const o = host.split('.').map(Number);
  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 169 && o[1] === 254);
}

/** ¿Deja Android usar la red de casa? (En Windows, siempre.) */
export const localNetworkAllowed = () => localNetworkState() === 'granted';

/**
 * Una conexión (ver transports.js) que se ocupa del permiso. Si va por la red de casa (`local`) y hay
 * alguien delante para contestar (`ask`), lo pide antes de la primera petición. Sin él, el error lo dice.
 */
export function reachable(transport, { local, ask = false }) {
  let asked = null;
  const out = {};
  for (const method of ['list', 'get', 'put', 'del', 'check']) {
    out[method] = async (...args) => {
      if (local && ask) await (asked = asked || needPermission('localNetwork'));
      try {
        return await transport[method](...args);
      } catch (err) {
        if (local && err.code === 'sync_network' && !localNetworkAllowed()) err.code = 'sync_local_network';
        throw err;
      }
    };
  }
  return out;
}

/** El texto de un error de conexión, o '' si no es de los conocidos. */
export function networkErrorText(err) {
  const code = (err && err.code) || '';
  if (code === 'sync_auth') return t('sync.error.auth');
  if (code === 'sync_full') return t('backup.err.full');
  if (code === 'sync_local_network') return t('sync.error.localNetwork');
  if (code === 'sync_network') return t('sync.error.network') + (err.detail ? ' ' + t('sync.error.detail', { detail: err.detail }) : '');
  if (code === 'sync_old_peer') return t('sync.error.oldPeer');
  if (code === 'sync_unavailable') return t('sync.error.unavailable');
  return '';
}

/** La dirección de este dispositivo en su red ('' si no se sabe). */
export async function localIp() {
  try { return String((await invoke('local_ip')) || ''); } catch (err) { return ''; }
}

/**
 * Por qué no se puede abrir una conexión con un equipo (lo dice la parte nativa, net.rs):
 * 'refused' (está en la red, pero nada escucha), 'timeout' (no contesta: cortafuegos u otra red),
 * 'unreachable' (esa dirección no está en esta red) u 'other'. null si conecta o no se sabe.
 */
export async function whyUnreachable(host, port) {
  let r;
  try { r = await invoke('tcp_probe', { host, port }); } catch (err) { return null; }
  if (!r || r.ok) return null;
  const kind = String(r.kind || '');
  if (kind === 'ConnectionRefused') return { reason: 'refused', message: r.message };
  if (kind === 'TimedOut' || kind === 'WouldBlock') return { reason: 'timeout', message: r.message };
  if (/Unreachable|AddrNotAvailable|NetworkDown/.test(kind)) return { reason: 'unreachable', message: r.message };
  return { reason: 'other', message: r.message || kind };
}

// ---------- Windows ----------

/**
 * En Windows: las redes a las que está conectado el equipo y su tipo:
 * [{ name, alias, category: 'public' | 'private' | 'domain' | '' }]. Vacío si no se sabe.
 */
export async function networkProfiles() {
  if (!isDesktopApp) return [];
  try {
    const raw = await invoke('network_profiles');
    const data = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(data) ? data : [data];
    const kind = (c) => {
      const v = String(c == null ? '' : c);
      if (v === 'Public' || v === '0') return 'public';
      if (v === 'Private' || v === '1') return 'private';
      if (v === 'DomainAuthenticated' || v === '2') return 'domain';
      return '';
    };
    return list.filter(Boolean).map((n) => ({ name: String(n.name || n.Name || ''), alias: String(n.alias || n.InterfaceAlias || ''), category: kind(n.category != null ? n.category : n.NetworkCategory) }));
  } catch (err) {
    console.warn('Creabel: redes de Windows', err);
    return [];
  }
}

/**
 * En Windows: ¿bloquea el cortafuegos a Creabel en alguna de las redes conectadas?
 * { checked: si se ha podido saber, blocked: [{ name, alias, category: 'public'|'private'|'domain' }] }.
 */
export async function firewallStatus() {
  if (!isDesktopApp) return { checked: false, blocked: [] };
  try {
    const data = JSON.parse((await invoke('firewall_status')) || '{}');
    const kind = (c) => ({ Public: 'public', Private: 'private', DomainAuthenticated: 'domain' }[String(c)] || '');
    const list = Array.isArray(data.blocked) ? data.blocked : data.blocked ? [data.blocked] : [];
    return { checked: !!data.checked, blocked: list.map((n) => ({ name: String(n.name || ''), alias: String(n.alias || ''), category: kind(n.category) })) };
  } catch (err) {
    console.warn('Creabel: cortafuegos', err);
    return { checked: false, blocked: [] };
  }
}

/**
 * En Windows: deja a Creabel recibir conexiones de los otros dispositivos (Windows pide permiso
 * de administrador una vez). `publicToo`: también en redes públicas. `makePrivate`: redes
 * (InterfaceAlias) que marcar como privadas. Devuelve 'ok', 'cancelled' o 'failed'.
 */
export async function allowInFirewall({ publicToo = false, makePrivate = [] } = {}) {
  return String(await invoke('firewall_allow', { public: !!publicToo, privateAliases: makePrivate }));
}
