import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('三语页面的取消按钮和数量文案', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async t => {
  const { run } = await openBrowser(t);

  await t.test('行程、回忆、足迹覆盖 0、1、3 条，足迹首屏和异步刷新均只显示一次数量', async () => {
    const actual = await run(async () => {
      const result = {};
      const text = selector => document.querySelector(selector).textContent.trim();
      const visit = hash => {
        history.replaceState(null, '', hash);
        render({ animate: false });
      };
      // Keep one recycled journey so the empty list does not trigger demo data.
      await putRecord('journeys', { id: 'old', name: 'Rome', deleted_at: '2026-01-01' });
      const rows = ['Kyoto', 'Berlin', 'Paris'].map((name, id) => ({ id, name }));
      for (const [previous, n] of [[3, 0], [0, 1], [1, 3]]) {
        for (const row of rows.slice(previous, n)) await putRecord('journeys', row);
        for (const locale of ['zh', 'en', 'de']) {
          currentLocale = locale;
          const entry = result[locale] ||= { journeys: [], cached: [], refreshed: [] };
          const cached = rows.slice(0, previous);
          state.journeys = cached;
          visit('#/me');
          entry.cached.push(text('#footprint-count'));
          await waitFor(() => state.journeys !== cached);
          entry.refreshed.push(text('#footprint-count'));
          visit('#/journeys');
          await waitFor(() => document.querySelector('#journey-list .empty, .journey-card'));
          entry.journeys.push(text('#journey-summary'));
        }
      }
      await putRecord('memories', { id: 1, journeyId: 1, note: 'Berlin' });
      for (const id of [2, 3, 4]) await putRecord('memories', { id, journeyId: 2, note: 'Paris' });
      await putRecord('memories', { id: 5, journeyId: null, note: 'Unlinked' });
      for (const locale of ['zh', 'en', 'de']) {
        currentLocale = locale;
        visit('#/memories');
        await waitFor(() => document.querySelector('.memory-card-count'));
        result[locale].memories = rows.map(row => text('[data-memory-journey="' + row.id + '"] .memory-card-count'));
        visit('#/journey/1?edit=1');
        await waitFor(() => document.querySelector('#edit-form'));
        result[locale].cancel = text('[data-action=cancel-edit]');
        document.querySelector('[data-action=cancel-edit]').click();
        await waitFor(() => document.querySelector('[data-action=edit]'));
      }
      return result;
    });
    assert.deepEqual(actual, {
      zh: {
        journeys: ['共 0 段旅程', '共 1 段旅程', '共 3 段旅程'],
        cached: ['3 个目的地', '0 个目的地', '1 个目的地'],
        refreshed: ['0 个目的地', '1 个目的地', '3 个目的地'],
        memories: ['还没有回忆', '1 条回忆', '3 条回忆'], cancel: '取消',
      },
      en: {
        journeys: ['0 journeys', '1 journey', '3 journeys'],
        cached: ['3 destinations', '0 destinations', '1 destination'],
        refreshed: ['0 destinations', '1 destination', '3 destinations'],
        memories: ['No memories yet', '1 memory', '3 memories'], cancel: 'Cancel',
      },
      de: {
        journeys: ['0 Reisen', '1 Reise', '3 Reisen'],
        cached: ['3 Ziele', '0 Ziele', '1 Ziel'],
        refreshed: ['0 Ziele', '1 Ziel', '3 Ziele'],
        memories: ['Noch keine Erinnerungen', '1 Erinnerung', '3 Erinnerungen'], cancel: 'Abbrechen',
      },
    });
  });

  await t.test('备份明细、导出结果和导入进度在各语言下使用正确的单位', async () => {
    const actual = await run(async () => {
      const result = {};
      window.showSaveFilePicker = async () => ({ name: 'test.rpd', createWritable: async () => new WritableStream() });
      const journeys = [];
      for (const n of [0, 1, 3]) {
        while (journeys.length < n) {
          const id = journeys.length + 1;
          const journey = { id, name: 'Trip ' + id };
          journeys.push(journey);
          await putRecord('journeys', journey);
          await putRecord('memories', { id, journeyId: id, media: [{ id, blob: new Blob(['photo']) }] });
          await putRecord('settings', { id: 's' + id });
        }
        const file = new File([JSON.stringify({
          format: 'red-panda-backup', version: 1, journeys, memories: [],
        })], 'test.json');
        for (const locale of ['zh', 'en', 'de']) {
          await database.exportBackup();
          currentLocale = locale;
          await database.renderDatabase();
          const rowCounts = [...document.querySelectorAll('.database-row span:first-of-type')].map(el => el.textContent);
          const status = document.getElementById('database-status');
          const summary = status.querySelector('p').textContent.split(' · ').slice(1, -1);
          let progress;
          // Several progress updates can share one callback. Inspect the
          // inserted nodes of each update, including the one at 25%.
          const observer = new MutationObserver(records => {
            for (const { addedNodes } of records) {
              const nodes = Array.from(addedNodes);
              if (nodes.some(node => node.nodeName === 'PROGRESS' && node.value === 25)) {
                progress = nodes.find(node => node.nodeName === 'P').textContent;
              }
            }
          });
          observer.observe(status, { childList: true });
          await database.prepareImport(file);
          observer.disconnect();
          (result[locale] ||= []).push({ rowCounts, summary, progress });
        }
      }
      return result;
    });
    const entry = (n, unit, units, progress) => ({
      rowCounts: Array(4).fill(`${n} ${unit}`), summary: units.map(label => `${n} ${label}`), progress,
    });
    assert.deepEqual(actual, {
      zh: [0, 1, 3].map(n => entry(n, '条', ['段行程', '条回忆', '个媒体', '条设置'], `行程数据：已读取 ${n} 条。`)),
      en: [0, 1, 3].map(n => entry(n, n === 1 ? 'item' : 'items', n === 1
        ? ['journey', 'memory', 'media file', 'setting'] : ['journeys', 'memories', 'media files', 'settings'], `Journeys read: ${n}.`)),
      de: [0, 1, 3].map(n => entry(n, n === 1 ? 'Eintrag' : 'Einträge', n === 1
        ? ['Reise', 'Erinnerung', 'Mediendatei', 'Einstellung'] : ['Reisen', 'Erinnerungen', 'Mediendateien', 'Einstellungen'], `Gelesene Reisen: ${n}.`)),
    });
  });

  await t.test('导入预览和成功详情切换语言后显示保留的本机附件数，全部匹配时不显示', async () => {
    const actual = await run(async () => {
      const journey = { id: '007', name: 'Berlin' };
      const memory = { id: 'm', journeyId: journey.id };
      await putRecord('journeys', journey);
      await putRecord('memories', { ...memory, media: [1, 1, 2].map((id, i) => ({
        id, kind: i === 2 ? 'video' : 'image', blob: new Blob(['local-' + i]),
      })) });
      history.replaceState(null, '', '#/database');
      await database.renderDatabase();
      const results = [];
      const locales = ['zh', 'en', 'de'];
      // The first backup has only the second photo with ID 1. Matching it to
      // the first photo by position would keep the right count but lose that photo.
      for (const [step, ids] of [[1], [1, 2], [1, 1, 2]].entries()) {
        const media = ids.map((id, i) => ({
          id, kind: id === 2 ? 'video' : 'image', data: btoa(step === 0 ? 'local-1' : 'saved-' + i),
        }));
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify({
          format: 'red-panda-backup', version: 1, journeys: [journey], memories: [{ ...memory, media }],
        })], 'trip.json'));
        const input = document.getElementById('backup-file');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.querySelector('[data-action=import-review-confirm]'));
        const preview = [], success = [], policy = [];
        for (const locale of locales) {
          setLocale(locale);
          await waitFor(() => document.querySelector('.import-review-list'));
          policy.push(document.querySelector('.import-review-policy').textContent);
          preview.push([...document.querySelectorAll('.import-review-list li')].slice(4).map(li => li.textContent));
        }
        document.querySelector('[data-action=import-review-confirm]').click();
        await waitFor(() => document.querySelector('#database-status[data-kind=success]'));
        for (const locale of locales) {
          setLocale(locale);
          await waitFor(() => document.querySelector('#database-status[data-kind=success] p'));
          success.push(document.querySelector('#database-status p').textContent.split('\n').slice(5));
        }
        const [saved] = await localRepository.storeAll('memories');
        const files = await Promise.all(saved.media.map(async item => [item.id, await item.blob.text()]));
        results.push({ preview, success, policy, files });
      }
      return results;
    });
    assert.deepEqual(actual[0].files.sort(), [[1, 'local-0'], [1, 'local-1'], [2, 'local-2']]);
    // No content match this time. Replace the first photo and the unique video.
    assert.deepEqual(actual[1].files.sort(), [[1, 'local-0'], [1, 'saved-0'], [2, 'saved-1']]);
    for (const [index, n] of [2, 1, 0].entries()) {
      const expected = n ? [
        [`保留 ${n} 项备份未包含的本机照片和视频`],
        [`Local photos and videos kept: ${n} (not in the backup)`],
        [`Lokal behaltene Fotos und Videos: ${n} (nicht in der Sicherung)`],
      ] : [[], [], []];
      assert.deepEqual(actual[index].preview, expected);
      assert.deepEqual(actual[index].success, expected);
      const [zh, en, de] = actual[index].policy;
      assert.match(zh, /每条回忆.*编号.*备份.*同号文件更少.*先.*内容相同.*顺序.*更新.*保留/);
      assert.match(en, /each memory.*ID.*backup.*fewer files.*ID.*identical files.*first.*order.*replace.*kept/);
      assert.match(de, /je Erinnerung.*ID.*Sicherung weniger Dateien.*ID.*Inhalt Vorrang.*Reihenfolge.*ersetzt.*bleiben erhalten/);
    }
  });

  await t.test('行程缺失时切换语言仍提示选择完整备份，不显示确认按钮也不写入行程或回忆', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/database');
      await database.renderDatabase();
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [{ id: 7, name: 'Rome' }],
        memories: [{ id: 'm', journeyId: 8, note: 'Berlin' }],
      })], 'incomplete.json'));
      const input = document.getElementById('backup-file');
      input.files = transfer.files;
      await database.selectFile(input);
      const messages = [];
      for (const locale of ['zh', 'en', 'de']) {
        setLocale(locale);
        await waitFor(() => document.querySelector('#database-status p'));
        const status = document.getElementById('database-status');
        messages.push([status.dataset.kind, status.querySelector('p').textContent,
          Boolean(document.querySelector('[data-action=import-review-confirm]'))]);
      }
      return [messages, await localRepository.storeAll('journeys'), await localRepository.storeAll('memories')];
    });
    assert.deepEqual(actual, [[
      ['error', '导入失败：回忆关联的行程缺失，未写入数据。请选择包含该行程的完整备份。', false],
      ['error', 'Import failed: A journey linked to a memory is missing. Nothing was imported. Choose a complete backup that includes that journey.', false],
      ['error', 'Import fehlgeschlagen: Die zu einer Erinnerung gehörende Reise fehlt. Es wurde nichts importiert. Wähle eine vollständige Sicherung mit dieser Reise.', false],
    ], [], []]);
  });
});
