'use strict';

(window.RedPanda ||= {}).createDatabase = function createDatabase({
  app, state, ApiError, t, esc, toast, checkSession, localRepository, currentPage,
}) {
  const {
    formatBytes,
    byteSize,
    formatBackupFilename,
    compressedBackup,
    readBackupFile,
    decodeBackupMedia,
    checkBackupKeys,
    mediaForComparison,
    compareBackupRecords,
    parseBackupEnvelope,
    estimateDeviceStorage,
    backupError,
    saveBackupViaAndroid,
  } = window.RedPandaBackup;

  const { localDbName, storeAll, transaction, clearMediaObjectUrls } = localRepository;
  let databaseSort = 'count';
  // The status message is stored as a factory so every redraw uses the current
  // locale. Storing rendered text made "Import cancelled" survive a locale switch.
  let databaseStatus = { text: () => '', percent: null, kind: '' };
  let databaseSnapshotCache = null;
  let backupExportInProgress = false;
  let pendingImport = null;
  let importPreparing = null;

  function leave() {
    if (pendingImport || importPreparing) databaseStatus = { text: () => '', percent: null, kind: '' };
    pendingImport = null;
    importPreparing = null;
    databaseSnapshotCache = null;
  }

  function reset() {
    leave();
    databaseStatus = { text: () => '', percent: null, kind: '' };
  }

  const BACKUP_ERROR_KEYS = {
    cancelled: 'backup.exportCancelled',
    busy: 'backup.exportBusy',
    saveFailed: 'backup.saveFailed',
    streamStartFailed: 'backup.streamStartFailed',
    chunkWriteFailed: 'backup.chunkWriteFailed',
    bufferMissing: 'backup.bufferMissing',
    openFailed: 'backup.openFailed',
    invalidExtension: 'backup.invalidExtension',
    invalidFile: 'backup.invalidFile',
    readFailed: 'backup.readFailed',
    notBackup: 'backup.notBackup',
    incomplete: 'backup.incomplete',
    id_conflict: 'api.idConflict',
  };

  // Wrap a t() call so the status can be regenerated after a locale change.
  function statusText(key, vars = {}) {
    return () => t(key, vars);
  }

  function localizedError(key, vars = {}) {
    const error = new Error(key);
    error.localizedKey = key;
    error.localizedVars = vars;
    return error;
  }

  function backupErrorText(error, fallbackKey) {
    if (error?.localizedKey) return t(error.localizedKey, error.localizedVars);
    const code = error?.code || error?.message;
    if (BACKUP_ERROR_KEYS[code]) return t(BACKUP_ERROR_KEYS[code]);
    if (code && typeof code === 'string' && code.startsWith('backup.')) return t(code);
    // Unknown engine / platform errors are never shown verbatim: they may be
    // in a different language than the rest of the interface.
    return t(fallbackKey);
  }

  function invalidExtensionMessage() {
    return t('backup.importFailedDetail', { message: t('backup.invalidExtension') });
  }

  function isBackupCancelled(error) {
    return (error?.code || error?.message) === 'cancelled';
  }

  function backupStatus(text, percent = null, kind = '') {
    databaseStatus = { text: typeof text === 'function' ? text : () => String(text ?? ''), percent, kind };
    renderBackupStatus();
  }

  function renderBackupStatus() {
    const host = document.getElementById('database-status');
    if (!host) return;
    const { text, percent, kind } = databaseStatus;
    const message = text();
    host.dataset.kind = kind;
    host.innerHTML = `<p>${esc(message)}</p>${percent === null ? '' : `<progress max="100" value="${Math.max(0, Math.min(100, percent))}"></progress><span>${Math.round(percent)}%</span>`}`;
  }
  async function databaseSnapshot() {
    const session = state.session;
    const [journeys, memories, entries] = await Promise.all([storeAll('journeys'), storeAll('memories'), storeAll('settings')]);
    checkSession(session);
    // Draft chats were never part of the portable backup.
    const settings = entries.filter((entry) => entry.id !== 'drafts');
    const media = memories.flatMap((m) => m.media || []);
    const types = [
      { key: 'journeys', name: t('backup.journeys'), count: journeys.length, size: byteSize(journeys) },
      { key: 'memories', name: t('backup.memories'), count: memories.length, size: byteSize(memories.map(({ media: _m, ...m }) => m)) },
      { key: 'media', name: t('backup.media'), count: media.length, size: media.reduce((n, x) => n + Number(x.blob?.size || x.size || 0), 0) },
      { key: 'settings', name: t('backup.preferences'), count: settings.length, size: byteSize(settings) },
    ];
    return {
      journeys,
      memories,
      settings,
      types,
      totalCount: types.reduce((n, x) => n + x.count, 0),
      totalSize: types.reduce((n, x) => n + x.size, 0),
    };
  }
  function drawDatabaseSummary(snapshot) {
    const summary = document.getElementById('database-summary');
    if (!summary) return;
    summary.innerHTML = `<div><span>${t('backup.records')}</span><strong>${snapshot.totalCount}</strong></div><div><span>${t('backup.estimatedTotal')}</span><strong>${formatBytes(snapshot.totalSize)}</strong></div><div><span>${t('backup.types')}</span><strong>${snapshot.types.length}</strong></div>`;
  }
  function drawDatabaseTypes() {
    if (!databaseSnapshotCache) return;
    const rows = databaseSnapshotCache.types.slice().sort((a, b) => (databaseSort === 'size' ? b.size - a.size : b.count - a.count));
    const list = document.getElementById('database-types');
    if (list) {
      list.innerHTML = rows
        .map((x) => `<div class="database-row"><strong>${esc(x.name)}</strong><span>${x.count} ${t('backup.items')}</span><span>${formatBytes(x.size)}</span></div>`)
        .join('');
    }
    document.querySelectorAll('[data-action^="database-sort-"]').forEach((button) => {
      const active = button.dataset.action === `database-sort-${databaseSort}`;
      button.classList.toggle('is-active', active);
      const arrow = button.querySelector('.database-sort-arrow');
      if (arrow) arrow.textContent = active ? '▼' : '';
    });
  }
  async function drawDeviceQuota() {
    const host = document.getElementById('database-quota');
    if (!host) return;
    const estimate = await estimateDeviceStorage();
    if (!host.isConnected) return;
    if (!estimate) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.innerHTML = `
      <div class="database-quota-head">
        <strong>${t('backup.deviceStorage')}</strong>
        <span>${esc(t('backup.storageUsage', { used: formatBytes(estimate.usage), quota: formatBytes(estimate.quota), percent: estimate.percent }))}</span>
      </div>
      <div class="database-quota-bar"><div class="database-quota-fill" style="width:${Math.min(100, estimate.percent)}%"></div></div>
      ${estimate.high ? `<p class="database-quota-warn">${t('backup.storageHighWarning')}</p>` : ''}`;
  }
  async function refreshDatabaseStats() {
    const current = currentPage();
    let snapshot;
    try {
      snapshot = await databaseSnapshot();
    } catch (error) {
      if (current()) backupStatus(statusText('backup.readFailed'), null, 'error');
      return;
    }
    if (!current()) return;
    const { types, totalCount, totalSize } = snapshot;
    databaseSnapshotCache = { types, totalCount, totalSize };
    drawDatabaseSummary(databaseSnapshotCache);
    drawDatabaseTypes();
    drawDeviceQuota();
  }
  async function renderDatabase() {
    app.innerHTML = `<div class="screen settings-screen"><main class="page database-page">
      <div id="database-summary" class="database-summary"><div class="skeleton-block"></div></div>
      <div id="database-quota" class="database-quota" hidden></div>
      <div class="database-actions"><button class="btn ghost" data-action="backup-export">${t('backup.exportData')}</button><label class="btn ghost" for="backup-file">${t('backup.chooseFile')}</label><input id="backup-file" type="file" accept=".rpd,.json" hidden /></div>
      <div id="import-review" class="import-review" role="group" aria-label="${t('backup.reviewTitle')}" hidden></div>
      <div id="database-status" class="backup-status" role="status" aria-live="polite"></div>
      <section class="database-table"><div class="database-table-head"><strong>${t('backup.details')}</strong><div><button class="link subtle" data-action="database-sort-count">${t('backup.byCount')}<span class="database-sort-arrow" aria-hidden="true"></span></button><button class="link subtle" data-action="database-sort-size">${t('backup.bySize')}<span class="database-sort-arrow" aria-hidden="true"></span></button></div></div><div id="database-types"><div class="skeleton-block"></div></div></section>
      <p class="panel-sub">${t('backup.sizeNote')}</p>
    </main></div>`;
    const current = currentPage();
    await refreshDatabaseStats();
    if (!current()) return;
    renderBackupStatus();
    renderImportReview();
  }
  async function exportBackup() {
    const session = state.session;
    // Invoke the destination picker during the user gesture where supported.
    const filename = formatBackupFilename();
    let destination = null;
    const androidSave = typeof window.AndroidBackup?.saveBackup === 'function' || typeof window.AndroidBackup?.beginBackup === 'function';
    if (!androidSave && window.showSaveFilePicker) {
      try {
        destination = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: 'Red Panda backup', accept: { 'application/gzip': ['.rpd'] } }],
        });
      } catch (error) {
        checkSession(session);
        if (error.name === 'AbortError') {
          backupStatus(statusText('backup.exportCancelled'));
          return;
        }
        destination = null;
      }
    }
    checkSession(session);
    const snapshot = await databaseSnapshot();
    const journeyCount = snapshot.journeys.length;
    const memoryCount = snapshot.memories.length;
    const settingCount = snapshot.settings.length;
    const mediaTotal = snapshot.types.find(row => row.key === 'media').count;
    const check = () => checkSession(session);
    const summaryText = () => `${t('backup.exportSuccess')} · ${journeyCount} ${t('backup.journeyUnit')} · ${memoryCount} ${t('backup.memoryUnit')} · ${mediaTotal} ${t('backup.mediaUnit')} · ${settingCount} ${t('backup.settingUnit')}`;
    backupStatus(statusText('backup.exportingJourneys', { done: journeyCount, total: journeyCount }), 8);
    const stream = compressedBackup(snapshot, check, (i, done) => {
      check();
      backupStatus(
        statusText('backup.memoriesExporting', { i, n: memoryCount, done, total: mediaTotal }),
        25 + (mediaTotal ? (55 * done) / mediaTotal : 55),
      );
      if (i === memoryCount && done === mediaTotal) backupStatus(statusText('backup.compressing'), 85);
    });
    if (destination) {
      let writer;
      try {
        writer = await destination.createWritable();
        check();
        if (typeof writer.getWriter === 'function') {
          // Check the session once more before the file becomes visible.
          await stream.pipeTo(writer, { preventClose: true, preventAbort: true });
        } else {
          const file = await new Response(stream).blob();
          check();
          await writer.write(file);
        }
        check();
        await writer.close();
      } catch (error) {
        if (!stream.locked) await stream.cancel().catch(() => {});
        try { await writer?.abort?.(); } catch { /* Preserve the original write error. */ }
        throw error;
      }
      check();
      backupStatus(() => `${summaryText()} · ${destination.name}`, 100, 'success');
    } else if (androidSave) {
      const savedName = await saveBackupViaAndroid(window.AndroidBackup, filename, stream, (pct) => {
        check();
        backupStatus(statusText('backup.sendingToDevice', { percent: pct }), 92 + Math.round(pct * 0.06));
      }, check);
      check();
      backupStatus(() => `${summaryText()} · ${savedName}`, 100, 'success');
    } else {
      const file = await new Response(stream).blob();
      check();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      backupStatus(statusText('backup.downloadStarted', { file: filename, size: formatBytes(file.size) }), 100, 'pending');
    }
  }
  const importStatsText = (label, s) => t('backup.stats', { label, old: s.old, added: s.added, identical: s.identical, updated: s.updated });

  // Stats are recomputed from the plan on every render so a pending review card
  // follows the selected language too.
  function importResults(plan) {
    return [
      importStatsText(t('backup.statsJourney'), plan.journeyStats),
      importStatsText(t('backup.statsMemory'), plan.memoryStats),
      importStatsText(t('backup.statsMedia'), plan.mediaStats),
      importStatsText(t('backup.statsSettings'), plan.settingStats),
    ];
  }

  // In-page review card: no native confirm dialog interrupts the user, and
  // nothing is written to IndexedDB until they press the confirm button.
  function renderImportReview(plan = pendingImport) {
    if (plan && (plan.session !== state.session || plan.owner !== localDbName())) return;
    pendingImport = plan || null;
    const host = document.getElementById('import-review');
    if (!host) return;
    if (!plan) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    host.innerHTML = `
      <div class="import-review-head"><strong>${esc(t('backup.reviewTitle'))}</strong><span>${esc(plan.filename)}</span></div>
      <p class="import-review-policy">${esc(t('backup.importConfirm'))}</p>
      <div class="import-review-subtitle">${esc(t('backup.reviewDetails'))}</div>
      <ul class="import-review-list">${importResults(plan).map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
      <div class="import-review-actions">
        <button type="button" class="btn ghost" data-action="import-review-cancel">${esc(t('backup.reviewCancel'))}</button>
        <button type="button" class="btn primary" data-action="import-review-confirm">${esc(t('backup.reviewConfirm'))}</button>
      </div>`;
  }

  // Read and compare only. The returned plan is held until the user confirms.
  async function prepareImport(file, current = () => true) {
    const session = state.session;
    const owner = localDbName();
    const check = () => {
      checkSession(session);
      if (!current()) throw new DOMException('Import preview closed', 'AbortError');
    };
    backupStatus(statusText('backup.readingFile', { file: file.name }), 0);
    const parsed = await parseBackupEnvelope(await readBackupFile(file));
    check();
    if (!parsed.ok) {
      if (parsed.errorCode === 'id_conflict') throw backupError('id_conflict');
      if (parsed.errorCode === 'unsupportedVersion') {
        throw localizedError('backup.unsupportedVersion', { version: parsed.version });
      }
      throw localizedError(`backup.${parsed.errorCode}`);
    }
    const { journeys, memories } = parsed.data;
    const settings = parsed.data.settings.filter((entry) => entry.id !== 'drafts');
    backupStatus(statusText('backup.journeysRead', { n: journeys.length }), 25);
    const [oldJourneys, oldMemories, oldSettings] = await Promise.all([
      storeAll('journeys'), storeAll('memories'), storeAll('settings'),
    ]);
    check();
    const keys = {
      journeys: journeys.map(j => j.id),
      memories: memories.map(m => m.id),
      settings: settings.map(s => s.id),
    };
    const linked = memories.map(m => m.journeyId).filter(id => id != null);
    checkBackupKeys(keys.journeys, oldJourneys.map(j => j.id), linked);
    checkBackupKeys(keys.memories, oldMemories.map(m => m.id));
    checkBackupKeys(keys.settings, oldSettings.map(s => s.id));

    let count = 0;
    const total = memories.reduce((n, m) => n + (m.media || []).length, 0);
    for (let i = 0; i < memories.length; i++) {
      const media = memories[i].media || [];
      if (!Array.isArray(media)) throw backupError('invalidFile');
      backupStatus(statusText('backup.readingMemories', { i: i + 1, n: memories.length }), 25 + 10 * (i + 1) / memories.length);
      for (let j = 0; j < media.length; j++) {
        // Replace the Base64 entry so the preview only retains decoded Blobs.
        media[j] = decodeBackupMedia(media[j]);
        count++;
        backupStatus(statusText('backup.readingMedia', { done: count, total }), 35 + 35 * count / total);
      }
      memories[i].media = media;
    }
    backupStatus(statusText('backup.mediaRead', { c: count, s: settings.length }), 75);
    const fingerprints = new WeakMap();
    const [journeyStats, memoryStats, settingStats] = await Promise.all([
      compareBackupRecords(journeys, oldJourneys),
      compareBackupRecords(memories, oldMemories, true, fingerprints),
      compareBackupRecords(settings, oldSettings.filter((entry) => entry.id !== 'drafts')),
    ]);
    check();
    backupStatus(statusText('backup.comparing'), 82);
    const oldMedia = mediaForComparison(oldMemories);
    const newMedia = mediaForComparison(memories);
    const { records: _media, ...mediaStats } = await compareBackupRecords(newMedia, oldMedia, false, fingerprints);
    check();
    return { session, owner, filename: file.name, keys, linked, journeyStats, memoryStats, settingStats, mediaStats };
  }

  async function commitImport(plan) {
    checkSession(plan.session);
    if (!state.user || plan.owner !== localDbName()) throw new ApiError(t('api.sessionExpired'), 0, 'session_changed');
    backupStatus(statusText('backup.importing'), 85);
    await transaction(['journeys', 'memories', 'settings'], 'readwrite', async (tx) => {
      await Promise.all(Object.entries(plan.keys).map(async ([name, keys]) => {
        const linked = name === 'journeys' ? plan.linked : [];
        if (keys.length || linked.length) {
          checkBackupKeys(keys, await localRepository.recordKeys(tx.objectStore(name)), linked);
        }
      }));
      checkSession(plan.session);
      for (const j of plan.journeyStats.records) tx.objectStore('journeys').put(j);
      for (const m of plan.memoryStats.records) tx.objectStore('memories').put(m);
      for (const s of plan.settingStats.records) {
        // A backup from an older build may carry a legacy profile name with no
        // explicit-save marker. Let hydration recompute it from the current account.
        const record = s.id === 'profile' && s.displayNameCustom !== true
          ? { ...s, displayName: '', displayNameCustom: false }
          : s;
        tx.objectStore('settings').put(record);
      }
    });
    checkSession(plan.session);
    if (plan.memoryStats.records.length) clearMediaObjectUrls();
    if (pendingImport === plan) renderImportReview(null);
    await refreshDatabaseStats();
    checkSession(plan.session);
    const counts = {};
    for (const name of ['journeyStats', 'memoryStats', 'settingStats', 'mediaStats']) {
      const { records, ...stats } = plan[name];
      counts[name] = stats;
    }
    backupStatus(() => t('backup.mergeComplete', { results: importResults(counts).join('\n') }), 100, 'success');
  }

  function handleAction(action) {
    switch (action) {
      case 'backup-export': {
        if (backupExportInProgress) break;
        const session = state.session;
        backupExportInProgress = true;
        exportBackup()
          .catch((error) => {
            if (session !== state.session) return;
            if (isBackupCancelled(error)) {
              backupStatus(statusText('backup.exportCancelled'), null, 'pending');
              return;
            }
            const message = () => t('backup.exportFailedDetail', { message: backupErrorText(error, 'backup.saveFailed') });
            backupStatus(message, null, 'error');
            toast(message(), 'error');
          })
          .finally(() => { backupExportInProgress = false; });
        break;
      }
      case 'import-review-confirm': {
        if (!pendingImport) break;
        const plan = pendingImport;
        renderImportReview(null);
        commitImport(plan)
          .then(() => { if (plan.session === state.session) toast(t('backup.imported')); })
          .catch((error) => {
            if (plan.session !== state.session) return;
            const message = () => t('backup.importFailedDetail', { message: backupErrorText(error, 'backup.importFailed') });
            backupStatus(message, null, 'error');
            toast(message(), 'error');
          });
        break;
      }
      case 'import-review-cancel':
        renderImportReview(null);
        backupStatus(statusText('backup.importCancelled'));
        break;
      case 'database-sort-count':
      case 'database-sort-size':
        databaseSort = action === 'database-sort-count' ? 'count' : 'size';
        drawDatabaseTypes();
        break;
      default:
        return false;
    }
    return true;
  }

  async function selectFile(input) {
    const file = input.files?.[0];
    if (!file || !input.isConnected) return;
    input.value = '';
    if (!/\.(rpd|json)$/i.test(file.name)) {
      invalidImportFile();
      return;
    }
    if (importPreparing) return;
    const session = state.session;
    importPreparing = file;
    const current = () => importPreparing === file && state.session === session;
    try {
      renderImportReview(null);
      backupStatus(statusText('backup.selectedFileDetail', { file: file.name }));
      const plan = await prepareImport(file, current);
      if (!current()) return;
      renderImportReview(plan);
      backupStatus(statusText('backup.reviewReady'), 100, 'pending');
    } catch (error) {
      if (!current()) return;
      const message = () => t('backup.importFailedDetail', { message: backupErrorText(error, 'backup.invalidFile') });
      backupStatus(message, null, 'error');
      toast(message(), 'error');
    } finally {
      if (current()) importPreparing = null;
    }
  }

  function invalidImportFile() {
    if (!document.getElementById('backup-file')) return;
    importPreparing = null;
    renderImportReview(null);
    backupStatus(invalidExtensionMessage, null, 'error');
    toast(invalidExtensionMessage(), 'error');
  }

  // Android calls this when the system picker returns a file with a wrong suffix.
  window.__redPandaInvalidImportFile = invalidImportFile;

  return {
    renderDatabase, renderBackupStatus, handleAction, selectFile, leave, reset,
    exportBackup, prepareImport, commitImport, renderImportReview,
    get pendingImport() { return pendingImport; },
    get status() { return databaseStatus; },
  };
};
