import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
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

test('流式导入复用分块缓冲，保留旧 JSON 的字段顺序、转义和同名非附件字段', async t => {
  const decode = Uint8Array.prototype.setFromBase64;
  const buffers = new Set();
  let decoded = 0;
  if (decode) {
    t.mock.method(Uint8Array.prototype, 'setFromBase64', function (...args) {
      buffers.add(this.buffer);
      const result = decode.apply(this, args);
      decoded += result.written;
      return result;
    });
  }
  const original = Buffer.alloc(chunkSize * 2 + 5);
  for (let i = 0; i < original.length; i++) original[i] = i % 251;
  const data = original.toString('base64');
  const input = {
    journeys: [{ id: '007', data: '旅行', media: [{ data: 'not base64' }] }],
    settings: [{ id: 'profile', data: '原值', nested: { memories: [{ media: [{ data: '---' }] }] } }],
    format: 'red-panda-backup', version: 1,
    memories: [{ id: 0, note: '🐼"\\\n{"data":"假的"}', media: [
      { data, note: ' } , ["', mime: 'video/mp4', size: original.length },
      { id: 3, comment: { data: '保留' }, data: '/w==' },
    ] }],
  };
  const json = '\ufeff' + JSON.stringify(input, null, 1)
    .replace('"memories": [\n  {', '"memor\\u0069es": [\n  {')
    .replace('"/w=="', '"\\/w\\u003d="');
  const bytes = Buffer.from(json);
  const file = new Blob([bytes]);
  let cursor = 0;
  file.stream = () => new ReadableStream({
    pull(controller) {
      if (cursor === bytes.length) return controller.close();
      const step = cursor < 1000 || cursor >= bytes.length - 500 ? 1 : Math.min(71011, bytes.length - 500 - cursor);
      controller.enqueue(bytes.subarray(cursor, cursor + step));
      cursor += step;
    },
  });
  const result = await backup.readBackupFile(file, { decodeMedia: true });
  if (decode) {
    assert.equal(buffers.size, 1);
    assert.equal(decoded, original.length + 1, 'the last block and the one-byte image share the scratch buffer');
  }
  const [video, image] = result.memories[0].media;
  assert.ok(video.data instanceof Blob);
  assert.ok(image.data instanceof Blob);
  assert.deepEqual(Buffer.from(await backup.decodeBackupMedia(video).blob.arrayBuffer()), original);
  assert.equal(backup.decodeBackupMedia(video).blob.type, 'video/mp4');
  assert.deepEqual(Buffer.from(await image.data.arrayBuffer()), Buffer.from([255]));
  video.data = data;
  image.data = '/w==';
  assert.deepEqual(result, input);
});

test('压缩备份按需读取有限分片，中途取消停止读取，尾部损坏不能预览', async () => {
  const bytes = Buffer.alloc(2 * chunkSize);
  let seed = 77;
  for (let i = 0; i < bytes.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bytes[i] = seed >>> 24;
  }
  const source = gzipSync(JSON.stringify({
    format: 'red-panda-backup', version: 1, journeys: [],
    memories: [{ id: 1, media: [{ data: bytes.toString('base64') }] }],
  }));
  const file = new Blob([source]);
  const sizes = [];
  file.slice = (...args) => {
    const part = Blob.prototype.slice.call(file, ...args);
    sizes.push(part.size);
    return part;
  };
  const check = () => {
    if (sizes.length >= 3) throw new DOMException('Left page', 'AbortError');
  };
  await assert.rejects(backup.readBackupFile(file, { decodeMedia: true, check }), { name: 'AbortError' });
  assert.ok(sizes.reduce((a, b) => a + b, 0) < source.length);
  sizes.length = 0;
  const result = await backup.readBackupFile(file, { decodeMedia: true });
  assert.deepEqual(Buffer.from(await result.memories[0].media[0].data.arrayBuffer()), bytes);
  assert.ok(Math.max(...sizes) <= 96 * 1024);
  assert.equal(sizes.reduce((a, b) => a + b, 0), source.length + 2);
  const broken = new Blob([source.subarray(0, -4)]);
  await assert.rejects(backup.readBackupFile(broken, { decodeMedia: true }), { code: 'invalidFile' });
});

test('选中的备份在读取途中不可访问时报告读取失败，区别于格式损坏', async () => {
  const error = new DOMException('device unavailable', 'NotReadableError');
  const json = new Blob(['{}']);
  json.stream = () => new ReadableStream({ pull(controller) { controller.error(error); } });
  const gzip = new Blob([gzipSync('{}')]);
  const slice = gzip.slice.bind(gzip);
  gzip.slice = (from, to) => to === 2 ? slice(from, to) : { arrayBuffer: async () => { throw error; } };
  for (const file of [json, gzip]) {
    await assert.rejects(backup.readBackupFile(file, { decodeMedia: true }), { code: 'readFailed' });
  }
});

test('大附件比对只读有限分片，末段变动和截断均有区别', async () => {
  const bytes = new Uint8Array(5 * 1024 * 1024 + 13);
  const file = new Blob([bytes]);
  file.arrayBuffer = () => assert.fail('tried to hash the entire video');
  const signature = await backup.blobFingerprint(file);
  assert.equal(await backup.blobFingerprint(new Blob([bytes])), signature);
  assert.notEqual(await backup.blobFingerprint(file.slice(0, -1)), signature);
  bytes[bytes.length - 1] = 1;
  assert.notEqual(await backup.blobFingerprint(new Blob([bytes])), signature);
});

test('流式导入提前取消时停止拉取，破损或伪装的附件不能通过校验', async () => {
  const file = new Blob(['{}']);
  const start = '{"memories":[{"media":[{"data":"';
  const end = '"}]}]}';
  let reads = 0, cancelled = false;
  file.stream = () => new ReadableStream({
    pull(controller) {
      if (reads === 20) return controller.close();
      controller.enqueue(Buffer.from(reads++ ? 'AAAA'.repeat(4096) : start));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(backup.readBackupFile(file, {
    decodeMedia: true,
    check() { if (reads > 3) throw new DOMException('Left page', 'AbortError'); },
  }), { name: 'AbortError' });
  assert.ok(cancelled && reads < 20);
  // Media encoding is checked after the envelope. Invalid JSON must fail
  // even before looking at the first media record.
  for (const data of ['YQ==YQ==', 'AA!A', 'A', 'A'.repeat(chunkSize * 4 / 3) + 'A=']) {
    const parsed = await backup.readBackupFile(new Blob([start, data, end]), { decodeMedia: true });
    assert.throws(() => backup.decodeBackupMedia(parsed.memories[0].media[0]), { code: 'invalidFile' });
  }
  for (const content of [
    start + 'AA\\x3d=' + end,
    start + 'AQ==\n' + end, start + 'AQ==' + end + 'x', start + 'AQ==',
    start + 'AA==","data":"YQ==' + end,
  ]) {
    await assert.rejects(backup.readBackupFile(new Blob([content]), { decodeMedia: true }), { code: 'invalidFile' });
  }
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

  await t.test('预览后新增、编辑、删除或替换同尺寸照片均使整份导入失效，无关修改可保留', async () => {
    const result = await run(async () => {
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1,
        journeys: [{ id: 7, name: '来自备份' }, { id: 8, name: '另一条' }],
        memories: [{ id: 9, journeyId: 7, note: '来自备份', media: [{ id: 10, data: btoa('C') }] }],
        settings: [{ id: 'documents', documents: ['来自备份'] }],
      })], 'demo.json');
      const preview = () => database.prepareImport(file);
      const statuses = [];
      const confirm = async plan => {
        const outcome = await database.commitImport(plan).then(() => 'ok', e => e.code);
        const rows = await localRepository.storeAll('journeys');
        statuses.push([outcome, rows.find(j => j.id === 7)?.name ?? null, rows.some(j => j.id === 8)]);
      };
      const add = await preview();
      await putRecord('journeys', { id: 7, name: '新建' });
      await confirm(add);
      const edit = await preview();
      await localRepository.updateJourney(7, { name: '刚编辑' });
      await confirm(edit);
      const remove = await preview();
      await localRepository.storeDelete('journeys', 7);
      await confirm(remove);
      const doc = await preview();
      await localRepository.saveDocuments(['新证件']);
      await confirm(doc);
      const photo = value => putRecord('memories', {
        id: 9, journeyId: 7, note: '同一备注', media: [{ id: 10, blob: new Blob([value]) }],
      });
      await photo('A');
      const media = await preview();
      await photo('B');
      await confirm(media);
      const kept = (await localRepository.storeAll('memories'))[0];
      const docs = await localRepository.readDocuments();
      const fresh = await preview();
      await putRecord('journeys', { id: 99, name: '其他行程' });
      await confirm(fresh);
      return [statuses, await kept.media[0].blob.text(), docs.documents, (await localRepository.getJourney(99)).journey.name];
    });
    assert.deepEqual(result, [[
      ['preview_changed', '新建', false], ['preview_changed', '刚编辑', false],
      ['preview_changed', null, false], ['preview_changed', null, false], ['preview_changed', null, false],
      ['ok', '来自备份', true],
    ], 'B', ['新证件'], '其他行程']);
  });

  await t.test('同时确认两份仅照片内容不同的备份只提交一份，复核期间退出也不写入', async () => {
    const result = await run(async () => {
      const preview = value => database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [],
        memories: [{ id: 1, media: [{ id: 2, data: btoa(value) }] }],
      })], 'image.json'));
      const commit = plan => database.commitImport(plan).then(() => 'ok', e => e.code);
      await database.commitImport(await preview('A'));
      const plans = await Promise.all([preview('B'), preview('C')]);
      const outcomes = await Promise.all(plans.map(commit));
      const photo = async () => (await localRepository.storeAll('memories'))[0].media[0].blob.text();
      const first = await photo();
      // Plain HTTP deployments may not expose the Web Locks API.
      Object.defineProperty(navigator, 'locks', { value: undefined });
      const offline = await Promise.all([preview('E'), preview('F')]);
      const fallback = await Promise.all(offline.map(commit));
      const saved = await photo();
      const owner = state.user;
      const next = await preview('D');
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        clearToken();
        return read.call(this);
      };
      const expired = await commit(next);
      state.user = owner;
      return [outcomes.sort(), ['B', 'C'].includes(first), fallback.sort(), ['E', 'F'].includes(saved),
        expired, await photo() === saved];
    });
    assert.deepEqual(result, [['ok', 'preview_changed'], true, ['ok', 'preview_changed'], true, 'session_changed', true]);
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

  await t.test('损坏的附件列表、元数据、文本都不能替换已有照片，先报告无法识别的版本', async () => {
    const result = await run(async () => {
      const input = media => ({
        format: 'red-panda-backup', version: 1, journeys: [],
        memories: [{ id: 7, media, note: 'incoming' }],
      });
      const outcome = value => {
        const parts = Array.isArray(value) ? value : [JSON.stringify(value)];
        const file = new File(parts, 'backup.json');
        return database.prepareImport(file).then(() => 'ok', e => e.localizedKey || e.code);
      };
      await putRecord('memories', { id: 7, media: [{ id: 1, blob: new Blob(['original']) }] });
      const bad = input([{ data: '!' }]);
      const [start, end] = JSON.stringify(input([])).split('incoming');
      const failures = await Promise.all([
        ...[false, 0, ''].map(media => outcome(input(media))),
        ...[{ size: true }, { size: [1] }, { mime: {} }, { id: [1] }, { id: {} }]
          .map(meta => outcome(input([{ ...meta, data: 'YQ==' }]))),
        outcome([start, new Uint8Array([255]), end]), outcome({ ...input([]), settings: [null] }),
        outcome({ ...bad, version: 2 }), outcome({ ...bad, format: 'unrelated' }), outcome({ ...bad, journeys: null }),
      ]);
      const old = await Promise.all([null, undefined, []].map(media => outcome(input(media))));
      return [failures, old, await (await localRepository.storeAll('memories'))[0].media[0].blob.text()];
    });
    assert.deepEqual(result, [
      [...Array(10).fill('invalidFile'), 'backup.unsupportedVersion', 'backup.notBackup', 'backup.incomplete'],
      ['ok', 'ok', 'ok'], 'original',
    ]);
  });

  await t.test('本机附件不可读时中止导入与导出，不把有效备份报成损坏', async () => {
    const result = await run(async () => {
      const original = new Blob(['local attachment']);
      await putRecord('memories', { id: 1, note: '原件', media: [{ id: 1, blob: original }] });
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [],
        memories: [{ id: 1, note: '备份', media: [{ id: 1, data: btoa('saved') }] }],
      })], 'restorable.json');
      await database.renderDatabase();
      const valid = await database.prepareImport(file);
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        if (this.size === original.size) return Promise.reject(new DOMException('test', 'NotReadableError'));
        return read.call(this);
      };
      const outcome = promise => promise.then(() => 'ok', e => e.code);
      const commit = await outcome(database.commitImport(valid));
      let aborted = false, closed = false;
      window.showSaveFilePicker = async () => ({ createWritable: async () => ({
        write() {}, close() { closed = true; }, abort() { aborted = true; },
      }) });
      const exported = await outcome(database.exportBackup());
      const labels = [];
      const input = document.querySelector('#backup-file');
      Object.defineProperty(input, 'files', { value: [file] });
      for (const language of ['zh', 'en', 'de']) {
        currentLocale = language;
        await database.selectFile(input);
        labels.push([database.status.kind, database.status.text(), !database.pendingImport]);
      }
      Blob.prototype.arrayBuffer = read;
      const [row] = await localRepository.storeAll('memories');
      return [commit, exported, aborted, closed, row.note, await row.media[0].blob.text(), labels];
    });
    assert.deepEqual(result.slice(0, 6), ['mediaUnavailable', 'mediaUnavailable', true, false, '原件', 'local attachment']);
    for (const [i, [kind, message, noReview]] of result[6].entries()) {
      assert.equal(kind, 'error');
      assert.equal(noReview, true);
      assert.match(message, [/照片或视频/, /photo or video/i, /Foto oder Video/i][i]);
    }
  });

  await t.test('本机附件缺失、为空或长度异常时，不能预览覆盖该回忆或导出残缺备份', async () => {
    const result = await run(async () => {
      const file = id => new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [],
        memories: [{ id, note: 'replacement', media: [] }],
      })], 'backup.json');
      const outcome = promise => promise.then(() => 'ok', e => e.code);
      const errors = [];
      for (const attachment of [{}, { blob: new Blob() }, { blob: new Blob(['x']), size: 2 }]) {
        const row = { id: 11, note: 'original', media: [{ id: 1, ...attachment }] };
        await putRecord('memories', row);
        const stream = RedPandaBackup.compressedBackup({ journeys: [], memories: [row], settings: [] });
        errors.push(await outcome(database.prepareImport(file(11))), await outcome(RedPandaBackup.collectBackup(stream)));
      }
      const other = await database.prepareImport(file(12));
      const [row] = await localRepository.storeAll('memories');
      return [errors, row.note, other.memoryStats.added];
    });
    assert.deepEqual(result, [Array(6).fill('mediaUnavailable'), 'original', 1]);
  });

  await t.test('Android 系统选择的压缩文件只探测文件头，其余内容打开一次连续读完', async () => {
    const result = await run(async () => {
      window.AndroidBars = {};
      const stream = RedPandaBackup.compressedBackup({ journeys: [{ id: 'a', name: '湖边' }], memories: [], settings: [] });
      const file = new File([await new Response(stream).blob()], 'portable.rpd');
      let streams = 0;
      const slices = [];
      file.stream = () => { streams++; return Blob.prototype.stream.call(file); };
      file.slice = (...args) => {
        const part = Blob.prototype.slice.call(file, ...args);
        slices.push(part.size);
        return part;
      };
      const plan = await database.prepareImport(file);
      return [plan.journeyStats.records[0].name, streams, slices];
    });
    assert.deepEqual(result, ['湖边', 1, [2]]);
  });

  await t.test('单个大视频跨分片往返，末段被同尺寸替换会中止整笔导入，重复导入只读', async () => {
    const result = await run(async () => {
      const bytes = new Uint8Array(4 * 1024 * 1024 + 17);
      const row = (note, last) => {
        bytes[0] = 123;
        bytes[bytes.length - 1] = last;
        const blob = new Blob([bytes], { type: 'video/mp4' });
        return { id: '007', note, media: [{ id: 1, kind: 'video', size: bytes.length, mime: blob.type, blob }] };
      };
      const stream = RedPandaBackup.compressedBackup({ journeys: [], memories: [row('恢复', 7)], settings: [] });
      const file = new File([await new Response(stream).blob()], 'video.rpd');
      const save = (note, last) => putRecord('memories', row(note, last));
      const snapshot = async () => {
        const [memory] = await localRepository.storeAll('memories');
        const { blob } = memory.media[0];
        const first = new Uint8Array(await blob.slice(0, 1).arrayBuffer())[0];
        const last = new Uint8Array(await blob.slice(-1).arrayBuffer())[0];
        return [memory.id, memory.note, blob.type, blob.size, first, last];
      };
      await save('原件', 3);
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        if (this.size > 2 * 1024 * 1024) throw new Error('oversized ArrayBuffer');
        return read.call(this);
      };
      Response.prototype.json = () => { throw new Error('decoded entire document'); };
      const preview = () => database.prepareImport(file);
      const conflict = await preview();
      await save('原件', 4);
      const tx = IDBDatabase.prototype.transaction;
      const writes = [];
      IDBDatabase.prototype.transaction = function (...args) {
        const result = tx.apply(this, args);
        if (result.mode === 'readwrite') writes.push(Array.from(result.objectStoreNames));
        return result;
      };
      const rejected = await database.commitImport(conflict).then(() => 'unexpected', e => e.code);
      const kept = await snapshot();
      // Test the old WebView fallback without a BYOB reader or typed Base64 APIs.
      const blobStream = Blob.prototype.stream;
      Blob.prototype.stream = function () {
        if (this.size === bytes.length) return { getReader() { throw new TypeError('BYOB unavailable'); } };
        return blobStream.call(this);
      };
      Object.defineProperty(Uint8Array, 'fromBase64', { value: undefined });
      Object.defineProperty(Uint8Array.prototype, 'setFromBase64', { value: undefined });
      await database.commitImport(await preview());
      const restored = await snapshot();
      const repeat = await preview();
      await database.commitImport(repeat);
      return [rejected, kept, restored, repeat.memoryStats.identical, repeat.mediaStats.identical, writes];
    });
    const size = 4 * 1024 * 1024 + 17;
    assert.deepEqual(result, [
      'preview_changed', ['007', '原件', 'video/mp4', size, 123, 4], ['007', '恢复', 'video/mp4', size, 123, 7],
      1, 1, [['memories'], ['memories']],
    ]);
  });

  await t.test('旧备份没有附件时保留本机图文关联，不改写相同记录，取消和重导均安全', async () => {
    const result = await run(async () => {
      await putRecord('journeys', { id: '007', name: '城市' });
      const original = { id: 0, journeyId: '007', note: '原文', media: [
        { id: 9, kind: 'image', blob: new Blob(['photo']) },
        { id: 9, kind: 'video', blob: new Blob(['video']) },
      ] };
      await putRecord('memories', original);
      const read = async () => {
        const [row] = await localRepository.storeAll('memories');
        return [row.id, row.journeyId, row.note, ...await Promise.all(row.media.map(x => x.blob.text()))];
      };
      const preview = (note, extra) => database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [{ id: 0, note, ...extra }],
      })], 'old.json'));
      await database.renderDatabase();
      database.renderImportReview(await preview('取消的导入', { media: [] }));
      document.querySelector('[data-action="import-review-cancel"]').click();
      const cancelled = await read();
      const put = IDBObjectStore.prototype.put;
      let writes = 0;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'memories') writes++;
        return put.apply(this, args);
      };
      const details = [];
      for (const extra of [{ media: [] }, { media: null, journeyId: null }, {}]) {
        const plan = await preview('改文', extra);
        await database.commitImport(plan);
        details.push([plan.memoryStats.updated, plan.mediaStats.retained, plan.mediaStats.updated, await read()]);
      }
      return [cancelled, details, writes];
    });
    const kept = [0, '007', '改文', 'photo', 'video'];
    assert.deepEqual(result, [[0, '007', '原文', 'photo', 'video'], [
      [1, 2, 0, kept], [0, 2, 0, kept], [0, 2, 0, kept],
    ], 1]);
  });

  await t.test('部分附件按类型、编号和出现次序合并，只保留本条回忆中未匹配的原件', async () => {
    const result = await run(async () => {
      const local = (id, text) => ({ id, blob: new Blob([text]) });
      const incoming = (id, text) => ({ id, data: btoa(text) });
      await putRecord('memories', { id: '1', media: [local(0, 'one'), local(0, 'two'), local('0', 'three')] });
      await putRecord('memories', { id: 2, media: [local(0, 'unrelated')] });
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [],
        memories: [{ id: '1', media: [incoming(0, 'new-one'), incoming(3, 'four')] }],
      })], 'partial.json');
      const preview = await database.prepareImport(file);
      await database.commitImport(preview);
      const { added, updated, retained, identical } = preview.mediaStats;
      const rows = await localRepository.storeAll('memories');
      const contents = await Promise.all(rows.map(async row => [row.id, ...await Promise.all(
        row.media.map(async item => [item.id, await item.blob.text()]),
      )]));
      const again = await database.prepareImport(file);
      return [[added, updated, retained, identical], contents, again.memoryStats.identical, again.mediaStats.retained];
    });
    assert.deepEqual(result, [[1, 1, 2, 0], [
      [2, [0, 'unrelated']], ['1', [0, 'new-one'], [3, 'four'], [0, 'two'], ['0', 'three']],
    ], 1, 2]);
  });

  await t.test('同号附件只导入后面的原件时，先匹配相同内容，再按顺序更新其余文件', async () => {
    const result = await run(async () => {
      const original = (value, kind = 'image') => ({ id: 0, kind, blob: new Blob([value]) });
      const saved = (value, kind = 'image') => ({ id: 0, kind, data: btoa(value) });
      await putRecord('memories', { id: 'a', media: [original('photo'), original('video', 'video')] });
      await putRecord('memories', { id: 'b', media: ['first', 'second', 'third', 'third'].map(v => original(v)) });
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [
          { id: 'a', media: [saved('video', 'video')] },
          { id: 'b', media: [saved('changed'), saved('first'), saved('third')] },
        ],
      })], 'subset.json');
      const plan = await database.prepareImport(file);
      await database.commitImport(plan);
      const rows = await localRepository.storeAll('memories');
      const bytes = await Promise.all(rows.map(row => Promise.all(row.media.map(item => item.blob.text()))));
      const again = await database.prepareImport(file);
      return [plan.mediaStats, bytes, again.memoryStats.identical, again.mediaStats.identical];
    });
    assert.deepEqual(result, [
      { old: 6, added: 0, identical: 3, updated: 1, retained: 2 },
      [['video', 'photo'], ['changed', 'first', 'third', 'third']], 2, 4,
    ]);
  });

  await t.test('预览后保留的原图被等长替换，文案与其他记录均不提交', async () => {
    const result = await run(async () => {
      const save = text => putRecord('memories', { id: 'm', note: '旧', media: [{ id: 1, blob: new Blob([text]) }] });
      await save('AAA');
      const plan = await database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [{ id: 42, name: '新' }],
        memories: [{ id: 'm', note: '新', media: [] }],
      })], 'old.json'));
      await save('BBB');
      const code = await database.commitImport(plan).then(() => 'unexpected', e => e.code);
      const [row] = await localRepository.storeAll('memories');
      return [plan.mediaStats.retained, code, row.note, await row.media[0].blob.text(),
        (await localRepository.storeAll('journeys')).length];
    });
    assert.deepEqual(result, [1, 'preview_changed', '旧', 'BBB', 0]);
  });

  await t.test('保留的无编号原件预览只读一次，导出后仍能在空库恢复照片和视频', async () => {
    const result = await run(async () => {
      const original = { id: 'old', note: '旧', media: [
        { kind: 'image', blob: new Blob(['photo']) },
        { kind: 'video', blob: new Blob(['video']) },
      ] };
      await putRecord('memories', original);
      const read = Blob.prototype.arrayBuffer;
      let reads = 0;
      Blob.prototype.arrayBuffer = function () {
        if (this.size === 5) reads++;
        return read.call(this);
      };
      const plan = await database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [{ id: 'old', note: '新' }],
      })], 'old.json'));
      Blob.prototype.arrayBuffer = read;
      await database.commitImport(plan);
      const memories = await localRepository.storeAll('memories');
      const stream = RedPandaBackup.compressedBackup({ journeys: [], settings: [], memories });
      const file = new File([await new Response(stream).blob()], 'export.rpd');
      state.user = { id: 'empty' };
      const restored = await database.prepareImport(file);
      await database.commitImport(restored);
      const [row] = await localRepository.storeAll('memories');
      return [reads, plan.mediaStats.retained, restored.mediaStats.added, row.note, ...await Promise.all(
        row.media.map(async item => [item.kind, await item.blob.text()]),
      )];
    });
    assert.deepEqual(result, [2, 2, 2, '新', ['image', 'photo'], ['video', 'video']]);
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

  await t.test('信封校验拒绝非法 settings 项与主键冲突，提交期间阻止并发导出和选文件', async () => {
    const result = await run(async () => {
      const envelope = settings => RedPandaBackup.parseBackupEnvelope({
        format: 'red-panda-backup', schemaVersion: 1, journeys: [], memories: [], settings,
      });
      const checks = await Promise.all([
        envelope([null]),
        envelope([{ foo: 1 }]),
        envelope([{ id: {} }]),
        envelope([{ id: 1 }, { id: '1' }]),
        envelope([{ id: 'profile', displayName: '正常' }]),
      ]);
      const content = JSON.stringify({
        format: 'red-panda-backup', schemaVersion: 1, journeys: [{ id: 55, name: '京都' }], memories: [], settings: [],
      });
      await database.renderDatabase();
      const input = document.getElementById('backup-file');
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [new File([content], 'ok.json')],
      });
      await database.selectFile(input);
      let release;
      const originalCommit = database.commitImport;
      const put = IDBObjectStore.prototype.put;
      let held = false;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (!held && this.name === 'journeys' && value?.id === 55) {
          held = true;
          database.handleAction('backup-export');
          Object.defineProperty(input, 'files', {
            configurable: true,
            value: [new File([content], 'second.json')],
          });
          database.selectFile(input);
        }
        return put.call(this, value, ...args);
      };
      database.handleAction('import-review-confirm');
      await waitFor(() => document.getElementById('database-status')?.dataset.kind === 'success');
      IDBObjectStore.prototype.put = put;
      return [
        checks.map(r => (r.ok ? 'ok' : r.errorCode)),
        held,
        !document.querySelector('#import-review:not([hidden])'),
        typeof originalCommit === 'function',
      ];
    });
    assert.deepEqual(result, [
      ['invalidFile', 'invalidFile', 'invalidFile', 'id_conflict', 'ok'],
      true, true, true,
    ]);
  });
});
