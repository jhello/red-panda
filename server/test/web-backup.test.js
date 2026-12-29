import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { chrome, openBrowser } from '../test-support/browser.js';

const backup = createRequire(import.meta.url)('../../web/js/backup.js');
const { DEFAULT_CHUNK_BYTES: chunkSize, saveBackupViaAndroid } = backup;

test('Android 逐块发送 12 MiB 备份，首块无需等待流结束', async () => {
  const size = 12 * 1024 * 1024;
  let read = 0;
  let first;
  let received = 0;
  let chunks = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (read === size) return controller.close();
      const block = new Uint8Array(Math.min(50003, size - read));
      for (let i = 0; i < block.length; i++) block[i] = (read + i) % 251;
      read += block.length;
      controller.enqueue(block);
    },
  });
  const bridge = {
    beginBackup: () => true,
    appendBackupChunk(encoded) {
      first ??= read;
      chunks++;
      const decoded = Buffer.from(encoded, 'base64');
      assert.equal(decoded.length, chunkSize);
      for (let i = 0; i < decoded.length; i++) {
        if (decoded[i] !== (received + i) % 251) assert.fail('chunk boundary corrupt');
      }
      received += decoded.length;
      return true;
    },
    finishBackup() { globalThis.__backupSaveResult(true, 'saved.rpd'); },
  };
  assert.equal(await saveBackupViaAndroid(bridge, 'test.rpd', stream), 'saved.rpd');
  assert.ok(first < size);
  assert.equal(received, size);
  assert.equal(chunks, 32);
  assert.equal(globalThis.__backupSaveResult, null);
});

test('大媒体按段编码，旧 APK 单次保存路径与旧版 JSON 可无损回读', async () => {
  const original = new Uint8Array(chunkSize * 2 + 5);
  for (let i = 0; i < original.length; i++) original[i] = i % 251;
  const blob = new Blob([original], { type: 'video/mp4' });
  blob.arrayBuffer = () => assert.fail('read the whole media');
  const row = { id: '007', name: '换行\n"京都" 🐼' };
  const snapshot = {
    journeys: [row], settings: [{ id: 'profile', locale: 'de' }],
    memories: [{ id: 0, journeyId: row.id, media: [{ id: 42, mime: blob.type, size: blob.size, blob, url: 'blob:stale' }] }],
  };
  let data;
  await saveBackupViaAndroid({
    saveBackup(name, encoded) {
      data = JSON.parse(gunzipSync(Buffer.from(encoded, 'base64')));
      globalThis.__backupSaveResult(true, name);
    },
  }, 'old.rpd', backup.compressedBackup(snapshot));
  assert.equal(data.version, 1);
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(data.journeys, [row]);
  assert.deepEqual(data.settings, snapshot.settings);
  const media = data.memories[0].media[0];
  assert.equal(media.url, undefined);
  assert.equal(media.blob, undefined);
  assert.equal(media.data, Buffer.from(original).toString('base64'));
  assert.deepEqual(new Uint8Array(await backup.decodeBackupMedia(media).blob.arrayBuffer()), original);
  assert.deepEqual(await backup.readBackupFile(new Blob([JSON.stringify(data)])), data);
});

test('桥接失败只取消自己的暂存，回调不能被第二次保存替换', async () => {
  const source = new Blob(['abc']);
  let cancels = 0;
  const bridge = {
    beginBackup: () => false,
    appendBackupChunk: () => false,
    cancelBackup() { cancels++; },
    finishBackup() { throw new Error('unexpected finish'); },
  };
  const save = () => saveBackupViaAndroid(bridge, 'x.rpd', source);
  await assert.rejects(save(), { code: 'streamStartFailed' });
  assert.equal(cancels, 0);
  bridge.beginBackup = () => true;
  await assert.rejects(save(), { code: 'chunkWriteFailed' });
  assert.equal(cancels, 1);
  bridge.appendBackupChunk = () => true;
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  bridge.finishBackup = ready;
  const first = save();
  await started;
  await assert.rejects(save(), { code: 'busy' });
  globalThis.__backupSaveResult(false, 'cancelled');
  await assert.rejects(first, { code: 'cancelled' });
  assert.equal(cancels, 1);
  assert.equal(globalThis.__backupSaveResult, null);
});

test('备份预览与确认使用真实 IndexedDB', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 60000,
}, async (t) => {
  const { run } = await openBrowser(t);

  await t.test('浏览器流式导出等待关闭，写入或关闭失败、换号均不报成功', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: '007', name: '旅程 🐼' });
      const runExport = async mode => {
        const blocks = [];
        let closed = 0, aborted = 0;
        window.showSaveFilePicker = async () => ({
          name: 'test.rpd',
          createWritable: async () => new WritableStream({
            write(chunk) {
              if (mode === 'full') throw new DOMException('full', 'QuotaExceededError');
              blocks.push(chunk);
              if (mode === 'switch') clearToken();
            },
            close() {
              closed++;
              if (mode === 'close') throw new Error('failed to close');
            },
            abort() { aborted++; },
          }),
        });
        const result = await database.exportBackup().then(() => 'ok', e => e.name === 'QuotaExceededError' ? e.name : e.code || e.message);
        const row = result === 'ok' ? (await RedPandaBackup.readBackupFile(new Blob(blocks))).journeys[0] : null;
        return [result, closed, aborted, database.status.kind === 'success', row?.name || null];
      };
      return [await runExport('ok'), await runExport('full'), await runExport('close'), await runExport('switch')];
    });
    assert.deepEqual(actual, [
      ['ok', 1, 0, true, '旅程 🐼'],
      ['QuotaExceededError', 0, 0, false, null],
      ['failed to close', 1, 0, false, null],
      ['session_changed', 0, 1, false, null],
    ]);
  });

  await t.test('备份内部、与本机之间、预览后出现的主键冲突均不覆盖原件', async () => {
    const result = await run(async () => {
      const file = (journeys, memories = []) => new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys, memories,
      })], 'test.json');
      const codes = [];
      const preview = (...args) => database.prepareImport(file(...args)).then(() => 'unexpected', e => e.code);
      await putRecord('journeys', { id: 7, name: '原行程' });
      await putRecord('memories', { id: 'm', journeyId: 7, note: '原备注', media: [] });
      codes.push(await preview([{ id: 1 }, { id: '1' }]));
      codes.push(await preview([{ id: -1 }, { id: '-1' }]));
      codes.push(await preview([], [{ id: 1 }, { id: '1' }]));
      codes.push(await preview([{ id: '7' }]));
      const memory = { id: 'm', journeyId: 7, note: '改写' };
      const target = await database.prepareImport(file([{ id: 7, name: '修改' }, { id: '007' }], [memory]));
      const linkedOnly = await database.prepareImport(file([], [memory]));
      await putRecord('journeys', { id: '7', name: '其他行程' });
      codes.push(await preview([], [memory]));
      for (const plan of [target, linkedOnly]) {
        codes.push(await database.commitImport(plan).then(() => 'unexpected', e => e.code));
      }
      return [codes, (await localRepository.storeAll('journeys')).map(j => [j.id, j.name]), (await localRepository.storeAll('memories'))[0].note];
    });
    assert.deepEqual(result, [Array(7).fill('id_conflict'), [[7, '原行程'], ['7', '其他行程']], '原备注']);
  });

  await t.test('损坏文件和截断附件预览即拒绝，取消时释放预览，不覆盖旧照片', async () => {
    const result = await run(async () => {
      const file = media => new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [],
        memories: [{ id: 'm', note: '新备注', media: [{ id: 1, ...media }] }],
      })], 'test.json');
      await putRecord('memories', { id: 'm', note: '原备注', media: [{ id: 1, blob: new Blob(['original']) }] });
      await database.renderDatabase();
      const put = IDBObjectStore.prototype.put;
      let writes = 0;
      IDBObjectStore.prototype.put = function (...args) { writes++; return put.apply(this, args); };
      const bad = [file({ size: 8 }), file({ size: 8, data: btoa('orig') }), file({ data: 'not valid!' }),
        new File([new Uint8Array([31, 139, 8])], 'broken.rpd'), new File(['{'], 'broken.json')];
      const errors = [];
      for (const entry of bad) errors.push(await database.prepareImport(entry).then(() => false, e => e.code));
      const good = file({ data: btoa('replacement') });
      good.arrayBuffer = () => { throw new Error('read the whole file'); };
      database.renderImportReview(await database.prepareImport(good));
      const shown = !document.getElementById('import-review').hidden;
      document.querySelector('[data-action="import-review-cancel"]').click();
      const [memory] = await localRepository.storeAll('memories');
      return [errors, writes, shown, database.pendingImport, document.getElementById('import-review').hidden, await memory.media[0].blob.text()];
    });
    assert.deepEqual(result, [Array(5).fill('invalidFile'), 0, true, null, true, 'original']);
  });

  await t.test('同号附件按回忆和出现顺序比对，每个 Blob 只读取一次，同时最多两个', async () => {
    const result = await run(async () => {
      const incoming = [];
      for (const id of [1, 'm']) {
        const values = ['a', 'b', 'c'].map(value => String(id) + value);
        await putRecord('memories', { id, media: values.map(v => ({ id: 42, blob: new Blob([v]) })) });
        incoming.push({ id, media: values.map(v => ({ id: 42, data: btoa(v) })) });
      }
      const read = Blob.prototype.arrayBuffer;
      let active = 0, peak = 0, reads = 0;
      Blob.prototype.arrayBuffer = async function () {
        if (this.size !== 2) return read.call(this);
        reads++;
        peak = Math.max(peak, ++active);
        try { return await read.call(this); } finally { active--; }
      };
      const plan = await database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: incoming,
      })], 'media.json'));
      return [plan.memoryStats.identical, plan.mediaStats.identical, plan.mediaStats.updated, peak, reads];
    });
    // The extra 2-byte read is the compression header.
    assert.deepEqual(result, [2, 6, 0, 2, 13]);
  });
});
