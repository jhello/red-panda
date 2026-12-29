// Optional local benchmark. Pass a second checkout's web/ directory to run
// the exact same workload on an older frontend. Requires Chrome and POSIX ps.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chrome, openBrowser } from './browser.js';

const exec = promisify(execFile);
const MiB = 1024 * 1024;
assert.ok(chrome, 'Set CHROME_BIN to a Chrome or Chromium executable');

async function setup() {
  // Three memories, four independent 1 MiB media files per memory.
  let seed = 123;
  await putRecord('journeys', { id: 'trip_a', name: '杭州' });
  await putRecord('settings', { id: 'profile', locale: 'zh' });
  for (let i = 0; i < 3; i++) {
    const media = [];
    for (let j = 0; j < 4; j++) {
      const bytes = new Uint8Array(1024 * 1024);
      for (let k = 0; k < bytes.length; k++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        bytes[k] = seed >>> 24;
      }
      media.push({ id: i * 4 + j, size: bytes.length, mime: 'image/jpeg', blob: new Blob([bytes]) });
    }
    await putRecord('memories', { id: i, journeyId: 'trip_a', note: '原记录', media });
  }
  // Older checkouts kept these functions in the entry script.
  const operations = typeof database === 'undefined' ? { renderDatabase, exportBackup, prepareImport, commitImport } : database;
  const readAll = typeof localRepository === 'undefined' ? storeAll : localRepository.storeAll;
  await operations.renderDatabase();
  let file, plan, start, first, parts;
  window.AndroidBackup = {
    beginBackup() { parts = []; return true; },
    appendBackupChunk(chunk) {
      if (!parts.length) first = performance.now() - start;
      parts.push(new Blob([RedPandaBackup.base64ToUint8Array(chunk)]));
      return true;
    },
    finishBackup() {
      file = new File(parts, 'test.rpd');
      parts = null;
      window.__backupSaveResult(true, file.name);
    },
  };
  window.measureBackup = async (phase) => {
    start = performance.now();
    if (phase === 'export') await operations.exportBackup();
    if (phase === 'preview') plan = await operations.prepareImport(file);
    if (phase === 'commit') await operations.commitImport(plan);
    const ms = performance.now() - start;
    return { ms, ...(phase === 'export' ? { first, bytes: file.size } : {}) };
  };
  window.editBackupFixture = async () => {
    for (const memory of await readAll('memories')) {
      await putRecord('memories', { ...memory, note: '待恢复' });
    }
  };
  window.checkBackupFixture = async () => (await readAll('memories')).map(m =>
    [m.note, m.media.reduce((sum, item) => sum + item.blob.size, 0)]);
}

async function trial() {
  let close;
  try {
    const { browser, page, run, evaluate } = await openBrowser({ after: fn => { close = fn; } }, process.argv[2]);
    await run(setup);
    const { processInfo } = await browser('SystemInfo.getProcessInfo');
    const pids = processInfo.filter(p => p.type === 'renderer').map(p => p.id);
    // Sample outside V8 so JSON parsing and other synchronous work cannot
    // block observation. Excludes the browser process and OS file cache.
    const resident = async () => {
      const { stdout } = await exec('ps', ['-o', 'rss=', '-p', pids.join(',')]);
      return Math.max(...stdout.trim().split(/\s+/).map(Number)) * 1024 / MiB;
    };
    const result = {};
    for (const phase of ['export', 'preview', 'commit']) {
      if (phase === 'preview') await evaluate('editBackupFixture()');
      await page('HeapProfiler.collectGarbage');
      const base = await resident();
      let peak = base;
      let running = true;
      const work = evaluate(`measureBackup("${phase}")`).finally(() => { running = false; });
      const sample = async () => {
        do {
          peak = Math.max(peak, await resident());
          if (running) await wait(3);
        } while (running);
      };
      const [times] = await Promise.all([work, sample()]);
      result[phase] = { ...times, baseMiB: base, peakMiB: peak, deltaMiB: peak - base };
    }
    assert.deepEqual(await evaluate('checkBackupFixture()'), Array(3).fill(['原记录', 4 * MiB]));
    return result;
  } finally {
    await close?.();
  }
}

for (let i = 0; i < 3; i++) console.log(JSON.stringify(await trial()));
