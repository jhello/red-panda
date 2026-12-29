// Optional local benchmark. Arguments: web/ directory, single attachment
// size in MiB (0 for twelve 1 MiB fixtures), optional second web/ directory.
// When comparing two versions, alternate the running order across rounds.
// Requires Chrome and POSIX ps.
import assert from 'node:assert/strict';
import { chrome, openBrowser, measureRenderer } from './browser.js';

const MiB = 1024 * 1024;
const videoMiB = Number(process.argv[3] || 0);
assert.ok(Number.isSafeInteger(videoMiB) && videoMiB >= 0);
assert.ok(chrome, 'Set CHROME_BIN to a Chrome or Chromium executable');

async function setup() {
  let seed = 123;
  await putRecord('journeys', { id: 'trip_a', name: '杭州' });
  await putRecord('settings', { id: 'profile', locale: 'zh' });
  window.seedBackupFixture = async videoMiB => {
    for (let i = 0; i < (videoMiB ? 1 : 3); i++) {
      const media = [];
      for (let j = 0; j < (videoMiB ? 1 : 4); j++) {
        const bytes = new Uint8Array((videoMiB || 1) * 1024 * 1024);
        for (let k = 0; k < bytes.length; k++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          bytes[k] = seed >>> 24;
        }
        const mime = videoMiB ? 'video/mp4' : 'image/jpeg';
        media.push({ id: i * 4 + j, size: bytes.length, mime, blob: new Blob([bytes]) });
      }
      await putRecord('memories', { id: i, journeyId: 'trip_a', note: '原记录', media });
    }
    await operations.renderDatabase();
  };
  // Older checkouts kept these functions in the entry script.
  const operations = typeof database === 'undefined' ? { renderDatabase, exportBackup, prepareImport, commitImport } : database;
  const readAll = typeof localRepository === 'undefined' ? storeAll : localRepository.storeAll;
  let file, plan, start, first, parts;
  let maxReadBytes, writeMs, probes;
  const read = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = function () {
    maxReadBytes = Math.max(maxReadBytes, this.size);
    return read.call(this);
  };
  if (typeof ReadableStreamBYOBReader !== 'undefined') {
    const readInto = ReadableStreamBYOBReader.prototype.read;
    ReadableStreamBYOBReader.prototype.read = function (buffer, options) {
      maxReadBytes = Math.max(maxReadBytes, buffer.byteLength);
      return readInto.call(this, buffer, options);
    };
  }
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...args) {
    const tx = transaction.apply(this, args);
    if (tx.mode === 'readwrite') {
      const started = performance.now();
      tx.addEventListener('complete', () => { writeMs += performance.now() - started; });
    }
    return tx;
  };
  const getKey = IDBObjectStore.prototype.getKey;
  IDBObjectStore.prototype.getKey = function (key) {
    if (this.name === 'memories' && key === '') probes++;
    return getKey.call(this, key);
  };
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
    maxReadBytes = writeMs = probes = 0;
    start = performance.now();
    if (phase === 'export') await operations.exportBackup();
    if (phase === 'preview') plan = await operations.prepareImport(file);
    if (phase === 'commit') await operations.commitImport(plan);
    const ms = performance.now() - start;
    return { ms, maxReadBytes, writeMs, probes, ...(phase === 'export' ? { first, bytes: file.size } : {}) };
  };
  window.editBackupFixture = async () => {
    for (const memory of await readAll('memories')) {
      await putRecord('memories', { ...memory, note: '待恢复' });
    }
  };
  // Verify bytes after measuring, without holding duplicate image buffers
  // in memory during export or import.
  window.checkBackupFixture = async () => {
    seed = 123;
    const memories = await readAll('memories');
    for (const memory of memories) {
      for (const { blob } of memory.media) {
        for (const byte of new Uint8Array(await blob.arrayBuffer())) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          if (byte !== (seed >>> 24)) throw new Error('Restored media differs');
        }
      }
    }
    return memories.map(m => [m.note, m.media.reduce((sum, item) => sum + item.blob.size, 0)]);
  };
}

async function trial(webDir) {
  let close;
  try {
    const { browser, page, run, evaluate } = await openBrowser({ after: fn => { close = fn; } }, webDir);
    await run(setup);
    await evaluate(`seedBackupFixture(${videoMiB})`);
    const result = {};
    for (const phase of ['export', 'preview', 'commit']) {
      if (phase === 'preview') await evaluate('editBackupFixture()');
      result[phase] = await measureRenderer(browser, page, () => evaluate(`measureBackup("${phase}")`));
    }
    const expected = videoMiB ? [['原记录', videoMiB * MiB]] : Array(3).fill(['原记录', 4 * MiB]);
    assert.deepEqual(await evaluate('checkBackupFixture()'), expected);
    return result;
  } finally {
    await close?.();
  }
}

const versions = [process.argv[2]];
if (process.argv[4]) versions.push(process.argv[4]);
for (let round = 1; round <= 3; round++) {
  for (const webDir of versions) console.log(JSON.stringify({ webDir, round, ...await trial(webDir) }));
  versions.reverse();
}
