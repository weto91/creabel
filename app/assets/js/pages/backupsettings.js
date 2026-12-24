// Ajustes → Copias de seguridad. Ver autobackup.js y backupdest.js.
//  - «Hacer una copia ahora»: de todos los proyectos o de uno, eligiendo dónde o en el destino
//    de las automáticas.
//  - «Copias automáticas» (solo en la aplicación): si se hacen, cada cuánto, cuántas se conservan,
//    dónde (una carpeta o un servidor WebDAV) y cuándo fue la última.
// El recordatorio lo pone settings.js: es una preferencia como las demás.
import { h, clear, icon } from '../dom.js';
import { t, tn } from '../i18n.js';
import { api } from '../api.js';
import { btn, toast, errorText } from '../ui.js';
import { formatTimestamp } from '../text.js';
import { isApp, isAndroid, isDesktopApp } from '../platform.js';
import { downloadBackup } from '../backup.js';
import { syncConfig, isLocalServer } from '../local/syncer.js';
import { needLocalNetwork } from './syncsettings.js';
import { destKinds, openDest, pickFolder, releaseDest, destErrorText } from '../backupdest.js';
import { autoBackupAvailable, backupConfig, saveBackupConfig, backupStatus, onBackupStatus, backupNow, runAutoBackups, backupErrorText } from '../autobackup.js';

const EVERY = [1, 2, 3, 7, 14, 30];
const KEEP = [3, 5, 10, 20, 50, 0];

const destLabel = (cfg) => { try { return openDest(cfg).label; } catch (err) { return cfg.name || cfg.path || cfg.url || ''; } };
const fail = (err) => { console.error(err); toast(err && err.code ? destErrorText(err) : errorText(err), 'error', 9000); };
const missingToast = (missing) => { if (missing.length) toast(t('backup.missingToast', { list: missing.join(', ') }), 'error', 10000); };

export function backupSection() {
  const row = (label, control, hint) => h('label.form-row', h('span.form-label', label), control, hint ? h('span.form-hint', hint) : null);
  const input = (value, attrs = {}) => { const el = h('input.input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs }); el.value = value == null ? '' : value; return el; };
  const choice = (options, value) => { const el = h('select.input', options.map(([v, label]) => h('option', { value: String(v) }, label))); el.value = String(value); return el; };
  let projects = [];
  let busy = ''; // qué se está haciendo: 'copy', 'check' o nada

  // ---------- Hacer una copia ahora ----------

  const nowPanel = h('section.panel');
  const which = h('select.input', { 'aria-label': t('backup.which') });
  const fillWhich = () => {
    const before = which.value;
    clear(which);
    if (projects.length !== 1) which.append(h('option', { value: '' }, t('backup.allProjects')));
    which.append(...projects.map((p) => h('option', { value: p.id }, p.name)));
    which.value = projects.some((p) => p.id === before) ? before : which.options.length ? which.options[0].value : '';
  };
  const chosen = () => (which.value ? [which.value] : projects.map((p) => p.id));

  /** Hace algo que tarda, con los botones parados. Al hacer una copia, se dice. */
  const work = async (what, fn) => {
    if (busy) return;
    busy = what;
    drawNow();
    try { await fn(); } catch (err) { fail(err); }
    busy = '';
    drawNow();
  };
  const toDest = (cfg) => work('copy', async () => {
    if (cfg.kind === 'webdav' && isLocalServer(cfg.url)) await needLocalNetwork();
    const out = await backupNow(cfg, chosen());
    toast(t('backup.savedIn', { where: out.label }), 'success', 8000);
    missingToast(out.missing);
  });
  const chooseWhere = async () => {
    const pids = chosen();
    if (!pids.length) return;
    // En un navegador, o un solo proyecto en Android: un archivo, donde se diga (también Drive…).
    if (!isApp || !autoBackupAvailable() || (isAndroid && pids.length === 1)) {
      await work('copy', async () => { for (const pid of pids) await downloadBackup(pid); });
      return;
    }
    let folder = null;
    try { folder = await pickFolder(); } catch (err) { fail(err); }
    if (!folder) return;
    await toDest(folder);
    const { dest } = backupConfig();
    if (!dest || dest.path !== folder.path) releaseDest(folder); // era solo para esta vez
  };
  const drawNow = () => {
    const { dest } = backupConfig();
    clear(nowPanel);
    nowPanel.append(
      h('h3', t('backup.nowTitle')),
      projects.length
        ? h('div.backup-now', row(t('backup.which'), which),
          h('div.btn-row',
            btn(t('backup.chooseWhere'), { icon: 'folder', kind: dest ? 'default' : 'primary', onClick: chooseWhere }),
            dest ? btn(t('backup.toDest'), { icon: 'download', kind: 'primary', title: destLabel(dest), onClick: () => toDest(dest) }) : null),
          busy === 'copy' ? h('p.sync-state', icon('sync', 15), t('projects.exporting')) : null)
        : h('p.muted', t('backup.noProjects')));
    for (const b of nowPanel.querySelectorAll('button')) b.disabled = !!busy;
  };

  // ---------- Copias automáticas ----------

  const statusBox = h('div.backup-status');
  const drawStatus = () => {
    const cfg = backupConfig();
    const s = backupStatus();
    clear(statusBox);
    if (s.running) statusBox.append(h('p.sync-state', icon('sync', 15), t('projects.exporting')));
    else if (s.error) statusBox.append(h('p.sync-state.is-error', t('backup.autoError', { date: formatTimestamp(s.error.at), error: backupErrorText(s.error) })));
    if (s.lastAt) statusBox.append(h('p.sync-state' + (s.error ? '' : '.is-ok'), t('backup.lastAuto', { date: formatTimestamp(s.lastAt) })));
    else if (cfg.auto && !s.running && !s.error) statusBox.append(h('p.sync-state', t('backup.neverAuto')));
    for (const p of projects) {
      const { missing } = s.projects[p.id] || {};
      if (missing && missing.length) statusBox.append(h('p.sync-state.is-error', t('backup.autoMissing', { name: p.name, list: missing.join(', ') })));
    }
    const rows = projects.filter((p) => (s.projects[p.id] || {}).at);
    if (rows.length) {
      statusBox.append(h('details.sync-help', h('summary', t('backup.perProject')),
        h('ul', rows.map((p) => h('li', h('strong', p.name), ' · ', formatTimestamp(s.projects[p.id].at))))));
    }
  };

  const autoPanel = h('section.panel');
  const drawAuto = () => {
    clear(autoPanel);
    autoPanel.append(h('h3', t('backup.auto')));
    if (!autoBackupAvailable()) {
      autoPanel.append(h('p.muted', t('backup.appOnly')));
      return;
    }
    const cfg = backupConfig();
    const on = h('input', { type: 'checkbox' });
    on.checked = !!cfg.auto;
    on.addEventListener('change', async () => {
      if (on.checked && !backupConfig().dest) {
        on.checked = false;
        toast(t('backup.destMissing'), 'info', 5000);
        return;
      }
      await saveBackupConfig({ auto: on.checked });
      drawStatus();
      if (on.checked) runAutoBackups().catch(fail); // la primera, ya: así se ve que funciona
    });
    const every = choice(EVERY.map((n) => [n, tn('stats.days', n)]), EVERY.includes(cfg.every) ? cfg.every : 1);
    every.addEventListener('change', () => saveBackupConfig({ every: Number(every.value) }));
    const keep = choice(KEEP.map((n) => [n, n ? String(n) : t('backup.keepAll')]), KEEP.includes(cfg.keep) ? cfg.keep : 10);
    keep.addEventListener('change', () => saveBackupConfig({ keep: Number(keep.value) }));
    autoPanel.append(
      h('p.muted', t('backup.autoHint')),
      statusBox,
      h('label.form-check', on, h('span', t('backup.autoOn'))),
      row(t('backup.every'), every),
      row(t('backup.keep'), keep, t('backup.keepHint')),
      destBox);
    drawDest();
  };

  // ---------- Dónde ----------

  const destBox = h('div.backup-dest');
  const drawDest = () => {
    const saved = backupConfig().dest;
    const kinds = destKinds();
    let kind = saved ? saved.kind : kinds[0];
    const fields = h('div');
    const kindSel = choice(kinds.map((k) => [k, t('backup.dest.' + k)]), kind);
    kindSel.addEventListener('change', () => { kind = kindSel.value; drawFields(); });
    let read = () => null; // lo que hay escrito, como datos de un destino

    const save = (cfg) => work('check', async () => {
      if (cfg.kind === 'webdav' && isLocalServer(cfg.url)) await needLocalNetwork();
      await openDest(cfg).check();
      await saveBackupConfig({ dest: cfg });
      toast(t('backup.destSaved'), 'success', 6000);
      drawDest();
      drawStatus();
      if (backupConfig().auto) runAutoBackups().catch(fail);
    });

    const drawFields = () => {
      clear(fields);
      if (kind === 'webdav') {
        // Si aún no hay nada, se parte del servidor con el que ya se sincroniza.
        const own = saved && saved.kind === 'webdav' ? saved : null;
        const w = own || { ...syncConfig().webdav, root: 'creabel-copias' };
        const url = input(w.url, { type: 'url', placeholder: 'https://servidor.ejemplo:5006/webdav' });
        const user = input(w.user);
        const password = input(w.password, { type: 'password', autocomplete: 'new-password' });
        const root = input(w.root);
        const insecure = h('input', { type: 'checkbox' });
        insecure.checked = !!w.insecure;
        const warn = h('p.notice.small', t('sync.insecureWarn'));
        const showWarn = () => { warn.hidden = !insecure.checked; };
        insecure.addEventListener('change', showWarn);
        showWarn();
        read = () => {
          if (!url.value.trim()) { toast(t('sync.urlMissing'), 'error'); url.focus(); return null; }
          return { kind: 'webdav', url: url.value.trim(), user: user.value.trim(), password: password.value, root: root.value.trim().replace(/^\/+|\/+$/g, ''), insecure: insecure.checked };
        };
        fields.append(h('p.form-hint', t('backup.webdavHint')), row(t('sync.url'), url), row(t('sync.user'), user), row(t('sync.password'), password), row(t('sync.root'), root),
          h('label.form-check', insecure, h('span', t('sync.insecure'))), warn,
          h('div.btn-row', btn(t('backup.saveDest'), { icon: 'check', onClick: () => { const cfg = read(); if (cfg) save(cfg); } })));
        return;
      }
      // Una carpeta: en el PC se puede escribir (\\nas\copias); en Android, solo elegir.
      let folder = saved && saved.kind === 'folder' ? saved : null;
      const path = input(folder ? (isAndroid ? destLabel(folder) : folder.path) : '', { placeholder: isDesktopApp ? 'D:\\Copias · \\\\nas\\copias' : '', readonly: isAndroid ? '' : null });
      read = () => {
        if (!isAndroid) folder = path.value.trim() ? { kind: 'folder', path: path.value.trim(), name: '' } : null;
        if (!folder) toast(t('backup.destMissing'), 'info', 5000);
        return folder;
      };
      const pick = async () => {
        try {
          const picked = await pickFolder();
          if (!picked) return;
          folder = picked;
          path.value = isAndroid ? destLabel(picked) : picked.path;
          await save(picked);
        } catch (err) { fail(err); }
      };
      fields.append(row(t('backup.folder'), path, t(isAndroid ? 'backup.folderHintAndroid' : 'backup.folderHint')),
        h('div.btn-row',
          btn(t('backup.pickFolder'), { icon: 'folder', kind: saved ? 'default' : 'primary', onClick: pick }),
          isAndroid ? null : btn(t('backup.saveDest'), { icon: 'check', onClick: () => { const cfg = read(); if (cfg) save(cfg); } })));
    };

    clear(destBox);
    destBox.append(...[
      h('h4', t('backup.dest')),
      saved ? h('p.sync-state', icon(saved.kind === 'webdav' ? 'server' : 'folder', 15), destLabel(saved)) : null,
      row(t('backup.destKind'), kindSel),
      fields,
    ].filter(Boolean));
    drawFields();
    drawNow();
  };

  // ---------- Al día ----------

  const load = async () => {
    try { projects = await api.get('projects'); } catch (err) { projects = []; }
    fillWhich();
    drawNow();
    drawStatus();
  };
  let mounted = false;
  const off = onBackupStatus(() => {
    if (mounted && !autoPanel.isConnected) { off(); return; }
    drawStatus();
  });
  setTimeout(() => { mounted = true; }, 0);

  drawAuto();
  drawNow();
  drawStatus();
  load();
  return [nowPanel, autoPanel];
}
