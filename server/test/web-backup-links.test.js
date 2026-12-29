import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('导入回忆时核对关联行程', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async t => {
  const { run } = await openBrowser(t);

  await t.test('预览拒绝缺失行程，0 与前导零不丢失，存在同号歧义时优先提示冲突', async () => {
    const result = await run(async () => {
      const file = ids => new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [{ id: 'new' }, { id: 'true' }],
        memories: ids.map((journeyId, id) => ({ id, journeyId, note: '备份' })),
      })], 'links.json');
      const preview = ids => database.prepareImport(file(ids)).then(() => 'ok', e => e.code);
      await putRecord('journeys', { id: 7, name: '原行程' });
      await putRecord('memories', { id: 0, journeyId: 7, note: '原备注', media: [] });
      const codes = await Promise.all([[0], ['007'], ['new', 'missing'], [[7]], [true]].map(preview));
      await database.renderDatabase();
      const input = document.getElementById('backup-file');
      Object.defineProperty(input, 'files', { value: [file(['missing'])] });
      await database.selectFile(input);
      const review = [database.status.kind, !database.pendingImport, document.getElementById('import-review').hidden];
      await putRecord('journeys', { id: '7', name: '同号行程' });
      codes.push(await preview(['missing', 7]));
      return [codes, review,
        (await localRepository.storeAll('journeys')).map(row => row.id),
        (await localRepository.storeAll('memories')).map(row => [row.journeyId, row.note])];
    });
    assert.deepEqual(result, [
      [...Array(5).fill('missing_journey'), 'id_conflict'],
      ['error', true, true], [7, '7'], [[7, '原备注']],
    ]);
  });

  await t.test('完整压缩备份保留回收站图文和未关联记录，恢复行程后附件可读', async () => {
    const result = await run(async () => {
      const stream = RedPandaBackup.compressedBackup({
        journeys: [{ id: 0 }, { id: '007' }, { id: 7, name: '湖边', deleted_at: '2026-11-01' },
          { id: 'legacy/id', name: '旧行程' }],
        memories: [
          { id: 1, journeyId: '0' }, { id: 2, journeyId: '007' },
          { id: 3, journeyId: '7', media: [{ id: 1, blob: new Blob(['photo']) }] },
          { id: 4, journeyId: null }, { id: 5 }, { id: 6, journeyId: 'legacy/id' },
        ],
        settings: [],
      });
      const file = new File([await new Response(stream).blob()], 'complete.rpd');
      await database.commitImport(await database.prepareImport(file));
      const read = async id => (await localRepository.readMemories(id, { includeUrls: false })).memories;
      const ids = async id => (await read(id)).map(row => row.id);
      const visible = await ids(null);
      const deleted = (await localRepository.listJourneys({ onlyDeleted: true })).journeys.map(j => j.id);
      const legacy = (await localRepository.storeAll('journeys')).find(j => j.name === '旧行程');
      await localRepository.restoreJourney(7);
      const [photo] = await read(7);
      return [visible, deleted, await ids(0), await ids('007'), photo.id, await photo.media[0].blob.text(),
        Number.isSafeInteger(legacy.id), await ids(legacy.id)];
    });
    assert.deepEqual(result, [[1, 2, 4, 5, 6], [7], [1], [2], 3, 'photo', true, [6]]);
  });

  await t.test('旧备份沿用本机回忆的归属，缺行程时拒绝，补齐后仍防止回收和永久删除被覆盖', async () => {
    const result = await run(async () => {
      await putRecord('memories', { id: 'old', journeyId: 0, note: '原件', media: [{ id: 1, blob: new Blob(['photo']) }] });
      const preview = (note, fields = {}, journeys = []) => database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys, memories: [{ id: 'old', note, ...fields }],
      })], 'legacy.json'));
      const outcome = promise => promise.then(() => 'ok', e => e.code);
      const missing = await outcome(preview('缺字段'));
      const empty = await outcome(preview('空关联', { journeyId: null }));
      await database.commitImport(await preview('补齐', {}, [{ id: 0, name: '行程' }]));
      const beforeTrash = await preview('空关联', { journeyId: null });
      await localRepository.deleteJourney(0);
      const trashed = await outcome(database.commitImport(beforeTrash));
      const [kept] = await localRepository.storeAll('memories');
      await localRepository.restoreJourney(0);
      const beforePurge = await preview('缺字段');
      const { journey } = await localRepository.deleteJourney(0);
      await localRepository.purgeJourney(0, journey.deleted_at);
      const purged = await outcome(database.commitImport(beforePurge));
      return [missing, empty, trashed, kept.journeyId, kept.note, await kept.media[0]?.blob.text(), purged,
        (await localRepository.storeAll('journeys')).length, (await localRepository.storeAll('memories')).length];
    });
    assert.deepEqual(result, ['missing_journey', 'missing_journey', 'preview_changed', 0, '补齐', 'photo', 'preview_changed', 0, 0]);
  });

  await t.test('仅回忆备份接受类型不同的唯一关联，保留行程编辑，重复导入只读，空文件不提交事务', async () => {
    const result = await run(async () => {
      await putRecord('journeys', { id: '7', name: '原名' });
      await putRecord('journeys', { id: 0, name: '出发' });
      const preview = memories => database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories,
      })], 'memories.json'));
      const memories = [{ id: 1, journeyId: 7 }, { id: 2, journeyId: '0' }, { id: 3, journeyId: 0 }];
      const plan = await preview(memories);
      await localRepository.updateJourney('7', { name: '新名' });
      await putRecord('journeys', { id: 'other' });
      const tx = IDBDatabase.prototype.transaction;
      const modes = [];
      IDBDatabase.prototype.transaction = function (...args) {
        const result = tx.apply(this, args);
        if (result.objectStoreNames.length > 1 || result.mode === 'readwrite') {
          modes.push(result.mode);
          result.objectStore('memories').getAll = () => { throw new Error('Full scan during import'); };
        }
        return result;
      };
      await database.commitImport(plan);
      await database.commitImport(await preview(memories));
      await database.commitImport(await preview([]));
      IDBDatabase.prototype.transaction = tx;
      return [modes, (await localRepository.getJourney('7')).journey.name,
        (await localRepository.readMemories(7)).memories.map(m => m.id),
        (await localRepository.readMemories(0)).memories.map(m => m.id)];
    });
    assert.deepEqual(result, [['readwrite', 'readonly'], '新名', [1], [2, 3]]);
  });

  await t.test('预览后移除、回收或换主键类型，新增回忆和完整备份中的改写均整笔中止', async () => {
    const cases = await run(async () => {
      const cases = [];
      for (const full of [false, true]) {
        for (const change of ['remove', 'trash', 'retype']) {
          const id = cases.length + 1;
          const journey = { id, name: '行程' };
          const memory = { id, journeyId: String(id), note: '备份' };
          await putRecord('journeys', journey);
          if (full) await putRecord('memories', { ...memory, note: '原件', media: [] });
          const plan = await database.prepareImport(new File([JSON.stringify({
            format: 'red-panda-backup', version: 1,
            journeys: full ? [journey, { id: 'new' + id }] : [], memories: [memory],
            settings: full ? [{ id: 'pref' + id, value: true }] : [],
          })], 'race.json'));
          if (change === 'remove') {
            // Queue a deletion immediately ahead of the import transaction,
            // after any checks done outside its lock would have passed.
            const start = IDBDatabase.prototype.transaction;
            IDBDatabase.prototype.transaction = function (...args) {
              if (args[1] === 'readwrite') {
                IDBDatabase.prototype.transaction = start;
                start.call(this, 'journeys', 'readwrite').objectStore('journeys').delete(id);
              }
              return start.apply(this, args);
            };
          } else if (change === 'trash') {
            await localRepository.deleteJourney(id);
          } else {
            await localRepository.storeDelete('journeys', id);
            await putRecord('journeys', { id: String(id), name: '另一个行程' });
          }
          const outcome = await database.commitImport(plan).then(() => 'ok', e => e.code);
          const rows = await localRepository.storeAll('journeys');
          const row = rows.find(j => String(j.id) === String(id));
          const note = (await localRepository.storeAll('memories')).find(m => m.id === id)?.note;
          const setting = (await localRepository.storeAll('settings')).some(s => s.id === 'pref' + id);
          cases.push({ full, change, outcome, key: row?.id ?? null, trashed: !!row?.deleted_at,
            note: note ?? null, extra: rows.some(j => j.id === 'new' + id) || setting });
        }
      }
      return cases;
    });
    assert.deepEqual(cases.map(row => row.outcome), [...Array(5).fill('preview_changed'), 'id_conflict']);
    for (const [index, { full, change, key, trashed, note, extra }] of cases.entries()) {
      assert.equal(key, change === 'remove' ? null : change === 'trash' ? index + 1 : String(index + 1));
      assert.equal(trashed, change === 'trash');
      assert.equal(note, full ? '原件' : null);
      assert.equal(extra, false);
    }
  });
});
