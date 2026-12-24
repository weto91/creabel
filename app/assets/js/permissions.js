// Los permisos que Android da uno a uno, pedidos al ir a usarlos. Si nunca se ha preguntado, sale
// directamente el aviso de Android; si se dijo que no una vez, antes se explica para qué; si está
// denegado para siempre, se ofrece abrir los ajustes. En Windows están siempre dados.
//
// Estados: 'granted', 'prompt' (aún no se ha preguntado), 'prompt-with-rationale' (se dijo que no una
// vez), 'denied' o 'unknown' (no se sabe: se intenta y, si no, ya lo dirá).
import { t } from './i18n.js';
import { confirmDialog } from './ui.js';
import { invoke } from './platform.js';
import * as android from './android.js';

const cameraState = (r) => String((r && typeof r === 'object' ? r.camera : r) || 'prompt');

const PERMISSIONS = {
  localNetwork: {
    state: android.localNetworkState, ask: android.requestLocalNetwork,
    title: 'sync.lanTitle', why: 'sync.lanWhy', denied: 'sync.lanDenied',
  },
  // El lector de QR no pide el de la cámara por su cuenta: falla si no lo tiene.
  camera: {
    state: () => invoke('plugin:barcode-scanner|check_permissions').then(cameraState, () => 'unknown'),
    ask: () => invoke('plugin:barcode-scanner|request_permissions').then(cameraState, () => 'denied'),
    title: 'sync.cameraTitle', why: 'sync.cameraWhy', denied: 'sync.cameraDenied',
  },
};

/** Consigue un permiso ('localNetwork' o 'camera'), preguntando lo que haga falta. Devuelve si se tiene. */
export async function needPermission(name) {
  const p = PERMISSIONS[name];
  const usable = (state) => state === 'granted' || state === 'unknown';
  const state = await p.state();
  if (usable(state)) return true;
  if (state === 'prompt-with-rationale' && !(await confirmDialog(t(p.why), { title: t(p.title), confirmLabel: t('sync.cameraContinue') }))) return false;
  // También si estaba denegado: Android puede volver a preguntar (y, si no, responde enseguida).
  if (usable(await p.ask())) return true;
  if (await confirmDialog(t(p.denied), { title: t(p.title), confirmLabel: t('sync.openSettings') })) android.openAppSettings();
  return false;
}
