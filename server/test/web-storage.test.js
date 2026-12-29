import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('本地行程与回忆（真实 IndexedDB）', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 60000,
}, async (t) => {
  const { run, browser, evaluate } = await openBrowser(t);

  await t.test('数字、数字字符串、前导零和普通字符串主键经编辑、恢复、备份往返保持原类型', async () => {
    const actual = await run(async () => {
      const results = [];
      for (const id of [7, '7', '007', 'trip_a']) {
        const path = '/api/journeys/' + id;
        await putRecord('journeys', { id, name: '原行程' });
        await putRecord('memories', { id, journeyId: id, note: '原备注', media: [] });
        const { journey } = await localRepository.localDataApi(path, { method: 'PUT', body: { name: '修改' } });
        const { memory } = await localRepository.localDataApi('/api/memories', { method: 'POST', body: { journeyId: String(id), note: '关联' } });
        await localRepository.localDataApi('/api/memories/' + id + '/media', { method: 'POST', body: new Blob(['photo']) });
        await localRepository.localDataApi(path, { method: 'DELETE' });
        const blocked = await localRepository.readMemories(id).catch(error => error.code);
        await localRepository.localDataApi(path, { method: 'PUT', body: { __restore: true } });

        let file;
        window.showSaveFilePicker = async ({ suggestedName }) => {
          const chunks = [];
          return { name: suggestedName, createWritable: async () => ({
            async write(chunk) { chunks.push(chunk); },
            async close() { file = new File(chunks, suggestedName); },
          }) };
        };
        await database.exportBackup();
        const purge = async () => {
          await localRepository.localDataApi(path, { method: 'DELETE' });
          await localRepository.localDataApi(path + '?force=1', { method: 'DELETE' });
        };
        await purge();
        await database.commitImport(await database.prepareImport(file));
        const [keys, record] = await localRepository.transaction(['journeys', 'memories'], 'readonly', async tx => {
          const keys = await localRepository.recordKeys(tx.objectStore('journeys'));
          const record = await localRepository.findRecord(tx.objectStore('memories'), String(id));
          return [keys, record];
        });
        const photo = await record.media[0].blob.text();
        results.push([journey.id, memory.journeyId, blocked, (await localRepository.localDataApi(path)).journey.name, keys, record.id, record.journeyId, photo]);
        await purge();
      }
      return results;
    });
    assert.deepEqual(actual, [7, '7', '007', 'trip_a'].map(id => [id, id, 'not_found', '修改', [id], id, id, 'photo']));
  });

  await t.test('歧义主键拒绝读写，旧会话和未登录请求不落库、不转发网络', async () => {
    const actual = await run(async () => {
      let requests = 0;
      window.fetch = () => { requests++; throw new Error('network'); };
      for (const id of [7, '7', '007']) {
        await putRecord('journeys', { id, name: typeof id });
        await putRecord('memories', { id, journeyId: id, note: typeof id, media: [] });
      }
      const codes = await Promise.all([
        localRepository.localDataApi('/api/journeys/7'),
        localRepository.localDataApi('/api/journeys/7', { method: 'PUT', body: { name: '错写' } }),
        localRepository.localDataApi('/api/journeys/7', { method: 'DELETE' }),
        localRepository.memoryOverview(),
        localRepository.readMemories(7),
        localRepository.appendMedia('7', [new Blob(['wrong'])]),
        localRepository.localDataApi('/api/memories/7', { method: 'DELETE' }),
        localRepository.storePut('journeys', { id: 7, name: '错写' }),
        localRepository.storeDelete('memories', '7'),
      ].map(p => p.catch(error => error.code)));
      const pending = localRepository.appendMedia('007', [new Blob(['late'])]).catch(error => error.code);
      const owner = state.user;
      clearToken();
      const denied = await localRepository.memoryOverview().catch(error => error.code);
      state.user = owner;
      const journeys = await localRepository.storeAll('journeys');
      const memories = await localRepository.storeAll('memories');
      return [codes, await pending, denied, requests,
        journeys.map(j => [j.id, j.name, !!j.deleted_at]),
        memories.map(m => [m.id, m.journeyId, m.note, m.media.length])];
    });
    const ids = [7, '007', '7'];
    assert.deepEqual(actual, [Array(9).fill('id_conflict'), 'session_changed', 'unauthorized', 0,
      ids.map(id => [id, typeof id, false]), ids.map(id => [id, id, typeof id, 0])]);
  });

  await t.test('回收站不参与预览和计数，未关联、视频、超出三张的文件均不创建链接', async () => {
    const result = await run(async () => {
      const image = text => ({ id: text, kind: 'image', blob: new Blob([text]) });
      await putRecord('journeys', { id: 7, name: '可见' });
      await putRecord('journeys', { id: 'old', name: '回收站', deleted_at: '2026-01-01' });
      await putRecord('memories', { id: 1, journeyId: 7, media: [{ ...image('V'), kind: 'video' }, image('A')] });
      await putRecord('memories', { id: 2, journeyId: 7, media: ['B', 'C', 'D'].map(image) });
      await putRecord('memories', { id: 3, journeyId: 'old', media: [image('hidden')] });
      await putRecord('memories', { id: 4, journeyId: null, media: [image('none')] });
      const create = URL.createObjectURL;
      let urls = 0;
      URL.createObjectURL = blob => { urls++; return create(blob); };
      const { counts, thumbsByJourney } = await localRepository.memoryOverview();
      const contents = await Promise.all(thumbsByJourney.get('7').map(item => readBlobUrl(item.url)));
      const all = await localRepository.readMemories(null, { includeUrls: false });
      await putRecord('journeys', { id: '7', name: '旧副本', deleted_at: '2026-01-01' });
      const conflict = await localRepository.memoryOverview().then(() => 'allowed', error => error.code);
      return [counts, contents, urls, all.memories.map(m => m.id), conflict];
    });
    assert.deepEqual(result, [{ 7: 2 }, ['A', 'B', 'C'], 3, [1, 2, 4], 'id_conflict']);
  });

  await t.test('回忆键同文不同类型时预览不串图，行程键有歧义时所有聚合入口均停止读取', async () => {
    const result = await run(async () => {
      for (const [id, journeyId, note] of [[7, 7, '数字'], ['7', 'b', '字符串']]) {
        await putRecord('journeys', { id: journeyId, name: note });
        const media = [{ id: 1, kind: 'image', blob: new Blob([note]) }];
        await putRecord('memories', { id, journeyId, note, media });
      }
      const { counts, thumbsByJourney } = await localRepository.memoryOverview();
      const previews = await Promise.all(['7', 'b'].map(key => readBlobUrl(thumbsByJourney.get(key)[0].url)));
      clearMediaObjectUrls();
      const again = await localRepository.memoryOverview();
      const repeated = await Promise.all(['7', 'b'].map(key => readBlobUrl(again.thumbsByJourney.get(key)[0].url)));
      const { memories } = await localRepository.localDataApi('/api/memories');
      const rows = await Promise.all(memories.map(async m => [m.id, m.journeyId, await readBlobUrl(m.media[0].url)]));
      const deletion = await localRepository.localDataApi('/api/memories/7', { method: 'DELETE' }).catch(error => error.code);

      await putRecord('journeys', { id: '7', name: '同文本另一行程' });
      clearMediaObjectUrls();
      const create = URL.createObjectURL;
      let urls = 0;
      URL.createObjectURL = blob => { urls++; return create(blob); };
      const failures = await Promise.all([
        localRepository.memoryOverview(), localRepository.readMemories(null), localRepository.readMemories('7'),
        localRepository.localDataApi('/api/memories'), localRepository.localDataApi('/api/memories?journeyId=b'),
      ].map(p => p.catch(error => error.code)));
      return [counts, previews, repeated, rows, deletion, (await localRepository.storeAll('memories')).length, failures, urls];
    });
    assert.deepEqual(result, [
      { 7: 1, b: 1 }, ['数字', '字符串'], ['数字', '字符串'], [[7, 7, '数字'], ['7', 'b', '字符串']],
      'id_conflict', 2, Array(5).fill('id_conflict'), 0,
    ]);
  });

  await t.test('重新打开列表跟随追加、失败回滚、回收、恢复和删除，失效页面不生成链接', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 7, name: '行程' });
      await putRecord('memories', { id: 0, journeyId: 7, note: '初始', media: [] });
      const read = async () => {
        clearMediaObjectUrls();
        const { counts, thumbsByJourney } = await localRepository.memoryOverview();
        const urls = thumbsByJourney.get('7');
        return urls ? [counts[7] || 0, ...await Promise.all(urls.map(item => readBlobUrl(item.url)))] : null;
      };
      const steps = [await read()];
      await localRepository.appendMedia(0, [new Blob(['A'])], 7);
      steps.push(await read());
      const invalid = await localRepository.appendMedia(0, [new Blob(['X']), new Blob([])], 7).catch(e => e.code);
      steps.push(invalid, await read());
      const { memory } = await localRepository.createMemory({ journeyId: 7, blob: new Blob(['B']) });
      steps.push(await read());
      await localRepository.deleteJourney(7);
      steps.push(await read());
      await localRepository.restoreJourney(7);
      steps.push(await read());
      await localRepository.deleteMemory(memory.id, 7);
      steps.push(await read());
      clearMediaObjectUrls();
      let created = 0;
      URL.createObjectURL = () => { created++; return ''; };
      await localRepository.memoryOverview(() => false);
      steps.push(created);
      return steps;
    });
    assert.deepEqual(actual, [[1], [1, 'A'], 'validation_error', [1, 'A'], [2, 'A', 'B'], null, [2, 'A', 'B'], [1, 'A'], 0]);
  });

  await t.test('另一标签页等量替换回忆后立即重读，存储空间不足时也不沿用旧计数', async () => {
    const { url, id, before } = await run(async () => {
      await putRecord('journeys', { id: 'a', name: '甲' });
      await putRecord('journeys', { id: 'b', name: '乙' });
      await putRecord('memories', { id: 1, journeyId: 'a', note: '纯文字' });
      window.readCounts = async () => (await localRepository.memoryOverview()).counts;
      return { url: location.href, id: state.user.id, before: await readCounts() };
    });
    assert.deepEqual(before, { a: 1 });
    const { targetId } = await browser('Target.createTarget', { url: 'about:blank', background: true });
    try {
      const { sessionId } = await browser('Target.attachToTarget', { targetId, flatten: true });
      const other = expression => evaluate(expression, sessionId);
      await browser('Page.navigate', { url }, sessionId);
      await other(`new Promise(resolve => {
        if (document.readyState === 'complete') resolve();
        else window.addEventListener('load', () => resolve(), { once: true });
      })`);
      await other(`window.repo = RedPandaStorage.createLocalStorage({ getUser: () => ({ id: ${id} }) }); void 0`);
      const move = key => other(`repo.transaction(['journeys', 'memories', 'settings'], 'readwrite', tx => {
        tx.objectStore('memories').put({ id: 1, journeyId: '${key}', note: '纯文字' });
      })`);
      await move('b');
      assert.deepEqual(await evaluate('readCounts()'), { b: 1 });
      await other(`const removeItem = Storage.prototype.removeItem;
        Storage.prototype.removeItem = () => { throw new DOMException('disabled', 'SecurityError'); }; void 0`);
      await move('a');
      assert.deepEqual(await evaluate('readCounts()'), { a: 1 });
      const noSpace = "Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; void 0";
      await other(noSpace);
      await move('b');
      assert.deepEqual(await evaluate('readCounts()'), { b: 1 });
      await other('Storage.prototype.removeItem = removeItem; void 0');
      await evaluate(noSpace);
      await move('a');
      assert.deepEqual(await evaluate('readCounts()'), { a: 1 });
      await move('b');
      assert.deepEqual(await evaluate('readCounts()'), { b: 1 });
    } finally {
      await browser('Target.closeTarget', { targetId });
    }
  });

  await t.test('旧版直写改变总数、移走图片或替换为视频时重扫，禁用标记仍能读列表', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 'a', name: '甲' });
      await putRecord('journeys', { id: 'b', name: '乙' });
      const db = await localRepository.localDb();
      const write = (id, journeyId, kind) => new Promise((resolve, reject) => {
        const tx = db.transaction('memories', 'readwrite');
        const media = kind ? [{ id: 1, kind, blob: new Blob([journeyId]) }] : [];
        tx.objectStore('memories').put({ id, journeyId, media });
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      const steps = [];
      const read = async () => {
        clearMediaObjectUrls();
        const { counts, thumbsByJourney } = await localRepository.memoryOverview();
        const photos = [...thumbsByJourney.values()].flat();
        steps.push([counts, ...await Promise.all(photos.map(item => readBlobUrl(item.url)))]);
      };
      await write(1, 'a', 'image');
      await read();
      await write(2, 'a');
      await read();
      await write(1, 'b', 'image');
      await read();
      await write(1, 'b', 'video');
      await read();
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = () => { throw new DOMException('disabled', 'SecurityError'); };
      await write(2, 'b');
      await read();
      Storage.prototype.getItem = getItem;
      window.BroadcastChannel = undefined;
      await read();
      await write(2, 'a');
      await read();
      return steps;
    });
    assert.deepEqual(actual, [
      [{ a: 1 }, 'a'], [{ a: 2 }, 'a'], [{ a: 1, b: 1 }, 'b'], [{ a: 1, b: 1 }],
      [{ b: 2 }], [{ b: 2 }], [{ a: 1, b: 1 }],
    ]);
  });

  await t.test('读写排队时以事务内顺序为准，换号和预览读取失败不会回退到旧图', async () => {
    const actual = await run(async () => {
      const owner = state.user;
      const photo = text => ({ id: 1, kind: 'image', blob: new Blob([text]) });
      for (const user of [{ id: 501 }, owner]) {
        state.user = user;
        await putRecord('journeys', { id: 7, name: '相同主键' });
        await putRecord('memories', { id: 1, journeyId: 7, media: user === owner ? [] : [photo('B')] });
      }
      const read = async () => {
        const { thumbsByJourney } = await localRepository.memoryOverview();
        return Promise.all(thumbsByJourney.get('7').map(({ url }) => readBlobUrl(url)));
      };
      const [before, , after] = await Promise.all([
        read(), putRecord('memories', { id: 1, journeyId: 7, media: [photo('A')] }), read(),
      ]);
      clearMediaObjectUrls();
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (...args) {
        if (this.name === 'memories') throw new DOMException('failed', 'InvalidStateError');
        return get.apply(this, args);
      };
      const failed = await read().catch(e => e.name);
      IDBObjectStore.prototype.get = get;
      const retry = await read();
      clearToken();
      state.user = { id: 501 };
      const other = await read();
      clearToken();
      state.user = owner;
      return [before, after, failed, retry, other, await read()];
    });
    assert.deepEqual(actual, [[], ['A'], 'InvalidStateError', ['A'], ['B'], ['A']]);
  });

  await t.test('同毫秒生成附件主键撞号时仍能分别保存，无效批次整体回滚', async () => {
    const result = await run(async () => {
      await putRecord('journeys', { id: 7, name: '旅程' });
      await putRecord('memories', { id: 1, journeyId: 7, media: [{ id: '50000500', blob: new Blob(['old']) }] });
      const now = Date.now;
      const random = Math.random;
      Date.now = () => 50000;
      Math.random = () => 0.5;
      try {
        await localRepository.appendMedia(1, [new Blob(['A']), new Blob(['B'])]);
      } finally {
        Date.now = now;
        Math.random = random;
      }
      const failure = await localRepository.appendMedia(1, [new Blob(['C']), new Blob([])]).catch(error => error.code);
      const [{ media }] = await localRepository.storeAll('memories');
      return [failure, new Set(media.map(item => String(item.id))).size, await Promise.all(media.map(item => item.blob.text()))];
    });
    assert.deepEqual(result, ['validation_error', 3, ['old', 'A', 'B']]);
  });

  await t.test('新建行程和回忆时避开已导入的同文本主键，并发创建也不会覆盖原件', async () => {
    const result = await run(async () => {
      for (const id of ['50000500', 50000501]) {
        await putRecord('journeys', { id, name: '原行程' });
        await putRecord('memories', { id, journeyId: id, note: '原回忆', media: [] });
      }
      const now = Date.now;
      const random = Math.random;
      Date.now = () => 50000;
      Math.random = () => 0.5;
      try {
        await Promise.all(['A', 'B'].map(async name => {
          const { journey } = await localRepository.localDataApi('/api/journeys', { method: 'POST', body: { name } });
          const { memory } = await localRepository.localDataApi('/api/memories', {
            method: 'POST', body: { journeyId: journey.id, note: name },
          });
          await localRepository.appendMedia(memory.id, [new Blob([name])], journey.id);
        }));
      } finally {
        Date.now = now;
        Math.random = random;
      }
      const { journeys } = await localRepository.localDataApi('/api/journeys');
      const rows = await localRepository.storeAll('memories');
      return [journeys.length, rows.length, new Set(rows.map(row => String(row.id))).size,
        await Promise.all(rows.map(async row => [
          (await localRepository.localDataApi('/api/journeys/' + row.journeyId)).journey.name,
          row.note, row.media.length ? await row.media[0].blob.text() : '',
        ]))];
    });
    assert.deepEqual(result.slice(0, 3), [4, 4, 4]);
    assert.deepEqual(result[3].sort(), [
      ['A', 'A', 'A'], ['B', 'B', 'B'], ['原行程', '原回忆', ''], ['原行程', '原回忆', ''],
    ]);
  });

  await t.test('压缩期间同 ID 回忆换了行程，批量追加和重试备注均不能写进另一段旅程', async () => {
    const result = await run(async () => {
      await putRecord('journeys', { id: 0, name: '原行程' });
      await putRecord('journeys', { id: 'b', name: '另一行程' });
      await renderMemoryDetail('0');
      const dt = new DataTransfer();
      for (const part of ['first', 'second', 'third']) {
        dt.items.add(new File([part], part + '.jpg', { type: 'image/jpeg' }));
      }
      document.getElementById('memory-files').files = dt.files;
      let replaced = false;
      window.RedPandaMedia.compressImageBlob = async file => {
        if (!replaced && file.name === 'second.jpg') {
          const [row] = await localRepository.storeAll('memories');
          await putRecord('memories', { ...row, journeyId: 'b', note: '其他内容', media: [] });
          replaced = true;
        }
        return { blob: file };
      };
      await saveMemory();
      const failed = toastEl.dataset.type;
      document.getElementById('memory-note').value = '不能跨行程覆盖';
      await saveMemory();
      const rows = await localRepository.storeAll('memories');
      return [replaced, failed, toastEl.dataset.type, rows.map(row => [row.journeyId, row.note, row.media.length])];
    });
    assert.deepEqual(result, [true, 'error', 'error', [['b', '其他内容', 0]]]);
  });

  await t.test('旧详情页不能删除被移到其他行程的回忆，也不能写入换了主键类型的行程', async () => {
    const result = await run(async () => {
      await putRecord('journeys', { id: 7, name: '原行程' });
      await putRecord('journeys', { id: 'b', name: '另一行程' });
      await putRecord('memories', { id: 11, journeyId: 7, note: '原回忆', media: [] });
      await renderMemoryDetail('7');
      document.querySelector('[data-action="memory-delete"]').click();
      await putRecord('memories', { id: 11, journeyId: 'b', note: '其他内容', media: [] });
      document.querySelector('[data-action="inline-confirm-yes"]').click();
      await waitFor(() => toastEl.classList.contains('show'));
      const failed = toastEl.dataset.type;
      await localRepository.transaction('journeys', 'readwrite', tx => {
        const store = tx.objectStore('journeys');
        store.delete(7);
        store.add({ id: '7', name: '新行程' });
      });
      document.getElementById('memory-note').value = '不能写入新行程';
      await saveMemory();
      const rows = await localRepository.storeAll('memories');
      return [failed, toastEl.dataset.type, rows.map(row => [row.journeyId, row.note])];
    });
    assert.deepEqual(result, ['error', 'error', [['b', '其他内容']]]);
  });

  await t.test('千条回忆每条三图，列表仅创建六个链接，详情仅三个，追加按主键读写', async () => {
    const actual = await run(async () => {
      await localRepository.transaction(['journeys', 'memories'], 'readwrite', tx => {
        tx.objectStore('journeys').add({ id: 'trip_a', name: '目标' });
        tx.objectStore('journeys').add({ id: 'rest', name: '其他' });
        for (let i = 0; i < 1000; i++) {
          const media = Array.from({ length: 3 }, (_, j) => ({
            id: i * 3 + j, kind: 'image', blob: new Blob(['img' + i + '-' + j], { type: 'image/png' }),
          }));
          tx.objectStore('memories').add({ id: 'm' + i, journeyId: i === 0 ? 'trip_a' : 'rest', media });
        }
      });
      // Each run gets a fresh document. Count primary key reads separately
      // from store scans, including the redraw following a form submission.
      let calls;
      for (const name of ['get', 'getKey', 'getAll', 'getAllKeys', 'openCursor', 'openKeyCursor', 'count', 'put', 'add']) {
        const original = IDBObjectStore.prototype[name];
        IDBObjectStore.prototype[name] = function (...args) {
          const key = this.name + '.' + name;
          calls[key] = (calls[key] || 0) + 1;
          return original.apply(this, args);
        };
      }
      const create = URL.createObjectURL;
      URL.createObjectURL = blob => { calls.urls++; return create(blob); };
      const measure = async fn => {
        clearMediaObjectUrls();
        calls = { urls: 0 };
        await fn();
        return { ...calls };
      };
      const normal = await measure(() => localRepository.localDataApi('/api/journeys'));
      const detail = await measure(() => renderMemoryDetail('trip_a'));
      const visible = await Promise.all([...document.querySelectorAll('.memory-grid img')].map(img => readBlobUrl(img.src)));
      const openList = () => measure(async () => {
        renderMemories();
        await waitFor(() => document.querySelectorAll('.memory-card').length === 2);
      });
      const list = await openList();
      const thumbs = [...document.querySelectorAll('.memory-card')].map(card => card.querySelectorAll('img').length);
      const first = [...document.querySelectorAll('.memory-card img')].map(img => img.src);
      const repeat = await openList();
      const released = await Promise.all(first.map(readBlobUrl));
      const photos = await Promise.all([...document.querySelectorAll('.memory-card img')].map(img => readBlobUrl(img.src)));
      const append = await measure(async () => {
        for (let i = 0; i < 10; i++) {
          await localRepository.localDataApi('/api/memories/m0/media', { method: 'POST', body: new Blob(['data' + i]) });
        }
      });
      await renderMemoryDetail('trip_a');
      const dt = new DataTransfer();
      for (let i = 0; i < 10; i++) dt.items.add(new File(['file' + i], i + '.jpg', { type: 'image/jpeg' }));
      document.getElementById('memory-files').files = dt.files;
      document.getElementById('memory-compress').checked = false;
      const save = await measure(() => saveMemory());
      const { memories } = await localRepository.readMemories('trip_a', { includeUrls: false });
      return { normal, detail, visible, list, thumbs, repeat, released, photos, append, save, sizes: memories.map(m => m.media.length) };
    });
    assert.deepEqual(actual.normal, { urls: 0, 'journeys.getAll': 1 });
    assert.deepEqual(actual.detail, { urls: 3, 'journeys.get': 1, 'memories.getAll': 1 });
    assert.deepEqual(actual.visible, ['img0-0', 'img0-1', 'img0-2']);
    assert.deepEqual(actual.list, { urls: 6, 'journeys.getAll': 1, 'memories.getAll': 1 });
    assert.deepEqual(actual.thumbs, [3, 3]);
    assert.deepEqual(actual.repeat, { urls: 6, 'journeys.getAll': 1, 'memories.count': 1, 'memories.get': 2 });
    assert.deepEqual(actual.released, Array(6).fill('revoked'));
    assert.deepEqual(actual.photos.sort(), ['img0-0', 'img0-1', 'img0-2', 'img1-0', 'img1-1', 'img1-2']);
    assert.deepEqual(actual.append, { urls: 10, 'memories.get': 10, 'journeys.get': 10, 'memories.put': 10 });
    assert.deepEqual(actual.save, { urls: 23, 'journeys.get': 3, 'memories.getKey': 2, 'memories.add': 1, 'memories.get': 2, 'memories.put': 1, 'memories.getAll': 1 });
    assert.deepEqual(actual.sizes, [10, 13]);
  });

  await t.test('批量追加失败时保留能写入的文件，重选并修改备注后只补失败项', async () => {
    const result = await run(async () => {
      await putRecord('journeys', { id: 'a', name: '行程' });
      await renderMemoryDetail('a');
      const select = () => {
        const dt = new DataTransfer();
        for (let i = 0; i < 10; i++) dt.items.add(new File([String(i)], i + '.jpg', { type: 'image/jpeg' }));
        document.getElementById('memory-files').files = dt.files;
      };
      document.getElementById('memory-compress').checked = false;
      const note = document.getElementById('memory-note');
      note.value = '原备注';
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (row) {
        if (this.name === 'memories' && row.media.some(item => item.blob.name === '4.jpg')) {
          throw new DOMException('full', 'QuotaExceededError');
        }
        return put.call(this, row);
      };
      select();
      await saveMemory();
      const [partial] = await localRepository.storeAll('memories');
      IDBObjectStore.prototype.put = put;
      note.value = '新备注';
      select();
      await saveMemory();
      const rows = await localRepository.storeAll('memories');
      return [partial.media.length, rows.length, rows[0].id === partial.id, rows[0].note,
        await Promise.all(rows[0].media.map(item => item.blob.text()))];
    });
    assert.deepEqual(result, [9, 1, true, '新备注', ['0', '1', '2', '3', '5', '6', '7', '8', '9', '4']]);
  });

  await t.test('两个账号首次打开时都不认领设备旧库，原行程、附件和设置不变', async () => {
    const result = await run(async () => {
      const request = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const names = ['journeys', 'memories', 'settings'];
      const open = indexedDB.open(RedPandaStorage.LOCAL_DB, 1);
      open.onupgradeneeded = () => {
        for (const name of names) open.result.createObjectStore(name, { keyPath: 'id' });
      };
      const old = await request(open);
      const write = old.transaction(names, 'readwrite');
      write.objectStore('journeys').add({ id: 7, name: '旧行程' });
      write.objectStore('memories').add({ id: 8, journeyId: 7, media: [{ id: 9, blob: new Blob(['原图']) }] });
      write.objectStore('settings').add({ id: 'profile', usualOrigin: ['旧地址'] });
      await new Promise((resolve, reject) => {
        write.oncomplete = resolve;
        write.onabort = () => reject(write.error);
      });
      const accounts = [];
      for (const id of [310, 311]) {
        clearToken();
        state.user = await hydrateAccount({ id });
        accounts.push([state.user.usualOrigin, (await localRepository.storeAll('journeys')).length,
          (await localRepository.storeAll('memories')).length]);
        await localRepository.storePut('journeys', { id: 7, name: String(id) });
      }
      clearToken();
      state.user = await hydrateAccount({ id: 310 });
      const read = old.transaction(names);
      const [trips, notes, settings] = await Promise.all(names.map(name => request(read.objectStore(name).getAll())));
      old.close();
      return [accounts, (await localRepository.getJourney(7)).journey.name, trips, await notes[0].media[0].blob.text(), settings];
    });
    assert.deepEqual(result, [[[[], 0, 0], [[], 0, 0]], '310', [{ id: 7, name: '旧行程' }], '原图',
      [{ id: 'profile', usualOrigin: ['旧地址'] }]]);
  });

  await t.test('事务读写期间换号在提交前中止回滚，未归属回忆允许显式核对 null', async () => {
    const result = await run(async () => {
      const owner = state.user.id;
      const aborted = await localRepository.transaction('journeys', 'readwrite', async tx => {
        await new Promise((resolve, reject) => {
          const req = tx.objectStore('journeys').get('missing');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        state.session += 1;
        tx.objectStore('journeys').put({ id: 'stale', name: '不应落盘' });
      }).then(() => 'committed', e => e.code);
      const staleRows = await localRepository.storeAll('journeys');
      const { memory } = await localRepository.createMemory({ journeyId: null, note: '随手记' }, null);
      await localRepository.updateMemory(memory.id, '已更新', null);
      const rows = await localRepository.storeAll('memories');
      await localRepository.deleteMemory(memory.id, null);
      const remaining = await localRepository.storeAll('memories');
      return [owner === state.user.id, aborted, staleRows.length, rows.map(r => [r.journeyId, r.note]), remaining.length];
    });
    assert.deepEqual(result, [true, 'session_changed', 0, [[null, '已更新']], 0]);
  });
});
