import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('浏览器行为回归（独立配置和真实 IndexedDB）', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 60000,
}, async (t) => {
  const { run } = await openBrowser(t);

  await t.test('并发空库初始化只写一组，数字主键、字符串主键和歧义键分开处理', async () => {
    const actual = await run(async () => {
      const lists = await Promise.all([localRepository.localDataApi('/api/journeys'), localRepository.localDataApi('/api/journeys')]);
      const seeded = await localRepository.storeAll('journeys');
      const sample = seeded[0];
      const { journey } = await localRepository.localDataApi('/api/journeys/' + sample.id);
      await putRecord('journeys', { id: '007', name: '文本' });
      await putRecord('journeys', { id: 7, name: '数字' });
      const text = await localRepository.localDataApi('/api/journeys/007');
      await putRecord('journeys', { id: '7', name: '冲突' });
      const conflict = await localRepository.localDataApi('/api/journeys/7', { method: 'DELETE' }).catch((e) => e.code);
      return [lists[0].journeys.length, lists[1].journeys.length, seeded.length,
        journey.id === sample.id, text.journey.id, conflict, (await localRepository.storeAll('journeys')).some(j => j.deleted_at)];
    });
    assert.deepEqual(actual, [5, 5, 5, true, '007', 'id_conflict', false]);
  });

  await t.test('重复删除仅移入回收站，旧路径不可读写，恢复后不能强删', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 'trip_a', name: '杭州' });
      const path = '/api/journeys/trip_a';
      const remove = () => localRepository.localDataApi(path, { method: 'DELETE' });
      const purge = () => localRepository.localDataApi(path + '?force=1', { method: 'DELETE' });
      await localRepository.localDataApi('/api/memories', { method: 'POST', body: { journeyId: 'trip_a', note: '原记录', blob: new Blob(['original']) } });
      const first = await remove();
      const again = await remove();
      const statuses = await Promise.all([localRepository.localDataApi(path), localRepository.localDataApi(path, { method: 'PUT', body: { name: '改名' } }),
        localRepository.localDataApi('/api/memories?journeyId=trip_a')].map(p => p.catch(e => e.status)));
      const hidden = await localRepository.localDataApi('/api/journeys?deletedOnly=1');
      await localRepository.localDataApi(path, { method: 'PUT', body: { __restore: true } });
      const rejected = await purge().catch(e => e.status);
      const { memories } = await localRepository.localDataApi('/api/memories?journeyId=trip_a');
      return [first.journey.deleted_at === again.journey.deleted_at, statuses, hidden.journeys.length, rejected,
        (await localRepository.localDataApi(path)).journey.name, memories[0].note, await memories[0].media[0].blob.text()];
    });
    assert.deepEqual(actual, [true, [404, 404, 404], 1, 404, '杭州', '原记录', 'original']);
  });

  await t.test('行程恢复后再次进回收站，第一次的确认不能删除新回忆', async () => {
    const result = await run(async () => {
      const id = 'trip_a';
      await putRecord('journeys', { id, name: '第一次', deleted_at: '2026-01-01T00:00:00Z' });
      history.replaceState(null, '', '#/recycle-bin');
      await renderRecycleBin();
      const click = action => document.querySelector('[data-action="' + action + '"]').click();
      click('recycle-delete-forever');

      // Simulate a second tab writing to this account while the prompt stays open.
      await localRepository.restoreJourney(id);
      await localRepository.updateJourney(id, { name: '第二次' });
      await localRepository.createMemory({ journeyId: id, note: '新回忆', blob: new Blob(['new']) });
      const { journey } = await localRepository.deleteJourney(id);
      click('inline-confirm-yes');
      await waitFor(() => toastEl.textContent);
      const [kept] = await localRepository.storeAll('journeys');
      const [memory] = await localRepository.storeAll('memories');
      const saved = [kept?.deleted_at === journey.deleted_at, memory?.note, await memory?.media[0].blob.text()];
      if (kept) {
        await renderRecycleBin();
        click('recycle-delete-forever');
        click('inline-confirm-yes');
        await waitFor(() => document.querySelector('#recycle-list .empty'));
      }
      return [saved, (await localRepository.storeAll('journeys')).length, (await localRepository.storeAll('memories')).length];
    });
    assert.deepEqual(result, [[true, '新回忆', 'new'], 0, 0]);
  });

  await t.test('级联删除中途失败整笔回滚，仅在提交成功后释放媒体链接', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 'trip_a', name: '杭州' });
      await localRepository.localDataApi('/api/memories', { method: 'POST', body: { journeyId: 'trip_a', blob: new Blob(['original']) } });
      const path = '/api/journeys/trip_a';
      const purge = () => localRepository.localDataApi(path + '?force=1', { method: 'DELETE' });
      const { memories } = await localRepository.localDataApi('/api/memories?journeyId=trip_a');
      const url = memories[0].media[0].url;
      const revoked = [];
      const revoke = URL.revokeObjectURL;
      const remove = IDBObjectStore.prototype.delete;
      try {
        URL.revokeObjectURL = (value) => { revoked.push(value); revoke(value); };
        await localRepository.localDataApi(path, { method: 'DELETE' });
        IDBObjectStore.prototype.delete = function (id) {
          if (this.name === 'journeys') throw new Error('Injected failure');
          return remove.call(this, id);
        };
        const error = await purge().catch(e => e.message);
        const kept = (await localRepository.storeAll('journeys')).some(j => j.id === 'trip_a' && j.deleted_at);
        const count = (await localRepository.storeAll('memories')).length;
        const released = revoked.length;
        IDBObjectStore.prototype.delete = remove;
        await purge();
        return [error, kept, count, released, revoked.includes(url), (await localRepository.storeAll('memories')).length,
          (await localRepository.storeAll('journeys')).some(j => j.id === 'trip_a')];
      } finally {
        IDBObjectStore.prototype.delete = remove;
        URL.revokeObjectURL = revoke;
      }
    });
    assert.deepEqual(actual, ['Injected failure', true, 1, 0, true, 0, false]);
  });

  await t.test('旧密码错误保留会话，失效才退出，过期回复不能影响新账号', async () => {
    const actual = await run(async () => {
      const denied = code => new Response(JSON.stringify({ code }), { status: 401 });
      window.fetch = async () => denied('invalid_password');
      const code = await remoteApi('/api/me/password', { method: 'PUT' }).catch(e => e.code);
      const kept = !!state.user;
      let release;
      window.fetch = () => new Promise(resolve => { release = resolve; });
      const old = remoteApi('/api/me').catch(e => e.code);
      clearToken();
      state.user = { id: 54 };
      state.token = 'new-session';
      release(denied('unauthorized'));
      const stale = await old;
      const current = state.user?.id;
      window.fetch = async () => denied('unauthorized');
      await remoteApi('/api/me').catch(() => {});
      return [code, kept, stale, current, !!state.user, !!state.token];
    });
    assert.deepEqual(actual, ['invalid_password', true, 'session_changed', 54, false, false]);
  });

  await t.test('设置页切号后不转发旧地址搜索，旧密码错误不会显示给新账号', async () => {
    const actual = await run(async () => {
      const settings = section => {
        history.replaceState(null, '', '#/settings/' + section);
        renderSettings({ refreshProfile: false });
      };
      settings('account-security');
      let reply;
      window.fetch = () => new Promise(resolve => { reply = resolve; });
      const form = document.getElementById('password-form');
      const button = form.querySelector('button');
      form.currentPassword.value = crypto.randomUUID();
      form.newPassword.value = form.confirm.value = crypto.randomUUID();
      form.requestSubmit();
      await waitFor(() => reply);
      settings('origin');
      const input = document.getElementById('origin-picker-query');
      const timer = window.setTimeout;
      let search;
      window.setTimeout = callback => { search = callback; };
      input.value = 'A 的地址';
      input.dispatchEvent(new Event('input'));
      window.setTimeout = timer;
      clearToken();
      state.user = { id: 75 };
      state.token = 'fixture';
      settings('account-security');
      let calls = 0;
      window.fetch = async () => { calls++; return new Response('{}'); };
      await search();
      reply(new Response('{"code":"invalid_password"}', { status: 401 }));
      await waitFor(() => !button.disabled);
      return [calls, state.user.id, document.getElementById('password-error').hidden];
    });
    assert.deepEqual(actual, [0, 75, true]);
  });

  await t.test('存储成功、未实现方法及写入失败不发网络请求，地图子路径照常转发', async () => {
    const actual = await run(async () => {
      let calls = 0;
      window.fetch = async () => { calls++; return new Response('{}'); };
      await localRepository.localDataApi('/api/me/usual-origin', { method: 'PUT', body: { origins: [] } });
      const invalid = await localRepository.localDataApi('/api/journeys/42', { method: 'PATCH' }).catch(e => e.status);
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = () => { throw new DOMException('full', 'QuotaExceededError'); };
      const failed = await localRepository.localDataApi('/api/journeys', { method: 'POST', body: { name: '失败' } }).catch(e => e.name);
      IDBObjectStore.prototype.add = add;
      const local = calls;
      await remoteApi('/api/me/usual-origin/nearby', { method: 'POST', body: {} });
      return [invalid, failed, local, calls];
    });
    assert.deepEqual(actual, [405, 'QuotaExceededError', 0, 1]);
  });

  await t.test('导入预览与异步读取绑定账号和会话，同账号重登也会失效', async () => {
    const actual = await run(async () => {
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [{ id: 7, name: '来自 A' }], memories: [],
      })], 'demo.json');
      const plan = await database.prepareImport(file);
      await database.renderDatabase();
      database.renderImportReview(plan);
      const id = state.user.id;
      let release;
      const read = database.prepareImport({ name: file.name, arrayBuffer: () => new Promise(resolve => { release = resolve; }) })
        .catch(e => e.code);
      const previous = localRepository.storeAll('journeys').catch(e => e.code);
      clearToken();
      state.user = { id: 51 };
      state.token = 'next-login';
      await putRecord('journeys', { id: 7, name: '属于 B' });
      release(await file.arrayBuffer());
      const expired = await read;
      const blocked = await database.commitImport(plan).catch(e => e.code);
      await database.renderDatabase();
      database.renderImportReview(plan);
      const hidden = document.getElementById('import-review').hidden;
      const name = (await localRepository.localDataApi('/api/journeys/7')).journey.name;
      clearToken();
      state.user = { id };
      state.token = 're-login';
      const same = await database.commitImport(plan).catch(e => e.code);
      return [expired, await previous, blocked, hidden, name, same, database.pendingImport, (await localRepository.storeAll('journeys')).length];
    });
    assert.deepEqual(actual, ['session_changed', 'session_changed', 'session_changed', true, '属于 B', 'session_changed', null, 0]);
  });

  await t.test('直接登录其他账号时草稿、笔记、旧 AI 回调和预览互相隔离', async () => {
    const actual = await run(async () => {
      const owner = state.user.id;
      localStorage.setItem('red-panda.drafts', '[{"id":"legacy"}]');
      localStorage.setItem('trip-notes:7', '无归属');
      await putRecord('journeys', { id: 7, name: 'A', description: 'A 的笔记' });
      planState.text = 'A 的草稿';
      await planner.storeDraft();
      const oldTurn = planState.turn;
      history.replaceState(null, '', '#/settings/origin');
      planner.requestPlanAddress('depart', 'frequent');
      state.recycleJourneys = [{ id: 8 }];
      database.renderImportReview({ owner: localRepository.localDbName(), session: state.session });
      await renderMemoryDetail('7');
      let reply;
      window.fetch = () => new Promise(resolve => { reply = resolve; });
      const recap = generateRecap();
      await waitFor(() => reply);
      const login = async id => {
        window.fetch = async () => new Response(JSON.stringify({ user: { id }, token: 'fixture-' + id }));
        renderAuth('login');
        const form = document.getElementById('auth-form');
        form.email.value = 'fixture@example.invalid';
        form.password.value = crypto.randomUUID();
        form.requestSubmit();
        await waitFor(() => state.user?.id === id && !form.isConnected);
      };
      await login(52);
      toast('B');
      reply(new Response('{"recap":"A"}'));
      await recap;
      const message = toastEl.textContent;
      planner.finishChatTurn({ reply: '来自 A 的迟到回复' }, oldTurn);
      await putRecord('journeys', { id: 7, name: 'B', description: 'B 的笔记' });
      await renderTripNotes('7');
      const shown = document.querySelector('#trip-notes-text').value;
      document.querySelector('#trip-notes-text').value = '只保存给 B';
      document.querySelector('#trip-notes-save').click();
      await waitFor(async () => (await localRepository.localDataApi('/api/journeys/7')).journey.description === '只保存给 B');
      const b = [drafts.loadDrafts().length, (await localRepository.readDrafts()).length, planState.messages.length, planner.snapshot,
        planner.addressRequest, database.pendingImport, state.recycleJourneys.length, shown, message];
      // A failed profile write must not leave B signed in on disk or hide A's drafts.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (row) {
        if (this.name === 'settings' && row.id === 'profile') throw new DOMException('full', 'QuotaExceededError');
        return put.call(this, row);
      };
      await login(owner);
      IDBObjectStore.prototype.put = put;
      const restored = readCachedUser()?.id === owner && localStorage.getItem(STORAGE.token) === 'fixture-' + owner;
      const a = [restored, drafts.loadDrafts()[0].text, (await localRepository.localDataApi('/api/journeys/7')).journey.description];
      history.replaceState(null, '', '#/notes/7');
      await renderTripNotes('7');
      const oldEditor = document.getElementById('trip-notes-text');
      const previous = oldEditor.value;
      window.fetch = async () => new Response('{"user":{"id":52}}');
      await refreshAccountSettings();
      await waitFor(() => document.getElementById('trip-notes-text')?.value === '只保存给 B');
      return [b, a, [previous, oldEditor.isConnected, state.user.id],
        localStorage.getItem('trip-notes:7'), JSON.parse(localStorage.getItem('red-panda.drafts'))[0].id];
    });
    assert.deepEqual(actual, [[0, 0, 0, null, null, null, 0, 'B 的笔记', 'B'],
      [true, 'A 的草稿', 'A 的笔记'], ['A 的笔记', false, 52], '无归属', 'legacy']);
  });

  await t.test('详情、回忆与回收站各有一个确认区，取消不写库，返回旧详情不能再删除', async () => {
    const actual = await run(async () => {
      const click = (action) => document.querySelector('[data-action="' + action + '"]').click();
      const visible = () => document.querySelectorAll('#delete-confirm').length === 1 &&
        !!document.querySelector('#delete-confirm:not([hidden]) [data-action="inline-confirm-yes"]');
      await putRecord('journeys', { id: 31, name: '一段旅程' });
      await localRepository.localDataApi('/api/memories', { method: 'POST', body: { journeyId: 31, note: '回忆' } });
      await renderMemoryDetail('31');
      click('memory-delete');
      const memoryConfirm = visible();
      click('inline-confirm-no');
      history.replaceState(null, '', '#/journey/31');
      await renderJourneyDetail('31');
      click('delete');
      const detailConfirm = visible();
      click('inline-confirm-yes');
      await waitFor(() => document.querySelector('#journey-list'));
      history.back();
      await waitFor(() => document.querySelector('[data-action="retry-detail"]'));
      const blocked = !document.querySelector('[data-action="delete"]');
      await renderRecycleBin();
      click('recycle-delete-forever');
      const recycleConfirm = visible();
      click('inline-confirm-no');
      const retained = (await localRepository.storeAll('memories')).length;
      click('recycle-delete-forever');
      navigate('#/journeys');
      await waitFor(() => document.querySelector('#journey-list'));
      await renderRecycleBin();
      const closed = !visible();
      click('recycle-delete-forever');
      const confirmButton = document.querySelector('[data-action="inline-confirm-yes"]');
      let deletes = 0;
      const original = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (id) {
        if (this.name === 'journeys') deletes++;
        return original.call(this, id);
      };
      confirmButton.click();
      confirmButton.click();
      await waitFor(() => document.querySelector('#recycle-list .empty'));
      return [memoryConfirm, detailConfirm, blocked, recycleConfirm, retained, closed, deletes,
        (await localRepository.storeAll('memories')).length, (await localRepository.storeAll('journeys')).length];
    });
    assert.deepEqual(actual, [true, true, true, true, 1, true, 1, 0, 0]);
  });

  await t.test('地址确认、四步选时、AI 超时、正式保存及重新打开行程', async () => {
    const actual = await run(async () => {
      currentLocale = 'zh';
      localStorage.setItem(STORAGE.timeFormat, '24');
      history.replaceState(null, '', '#/new');
      render();
      planState.text = '周末去杭州';
      planState.addressPrompt = 'return-confirm';
      planState.addressChoice = { type: 'modify-no' };
      window.fetch = async () => { throw new DOMException('timeout', 'TimeoutError'); };
      await planner.submitPlanAddressChoice();
      const kinds = [];
      function answer(start, end, mode) {
        const kind = document.querySelector('[data-time-kind]').dataset.timeKind;
        kinds.push(kind);
        if (mode) document.querySelector('[data-option="' + mode + '"]').click();
        else {
          const [a, b] = document.querySelectorAll('[data-time-field]');
          a.value = start;
          b.value = end;
        }
        document.querySelector('[data-action="plan-time-submit"]').click();
      }
      answer('2026-12-04', '2026-12-05');
      answer('22:00', '05:00');
      answer('2026-12-07', '2026-12-07');
      answer(null, null, 'all-day');
      await waitFor(() => !planState.busy);
      await planner.savePlanAsJourney();
      await waitFor(() => document.querySelector('.detail-title'));
      const [row] = await localRepository.storeAll('journeys');
      await renderJourneyDetail(String(row.id));
      const times = document.querySelector('.plan-table tbody').textContent;
      return [kinds, row.plan.items.length, row.depart_time, row.return_time, row.plan.departTimeRange.end,
        row.plan.returnTimeRange.allDay, times.includes('22:00'), times.includes(t('plan.timeOptAllDay')),
        (await localRepository.readDrafts()).length, isJourneyOngoing(row, new Date(2026, 11, 7, 23, 59, 59).getTime())];
    });
    assert.deepEqual(actual, [
      ['depart-date', 'depart-time', 'return-date', 'return-time'], 0,
      '2026-12-04T22:00', '2026-12-07T23:59', '05:00', true, true, true, 0, true,
    ]);
  });

  await t.test('编辑后导出并重新导入压缩备份，保留时间边界和排序，不携带草稿', async () => {
    const actual = await run(async () => {
      const plan = {
        items: [{ destination: '京都', departTime: '2026-01-01T00:00', returnTime: '2026-01-04T15:00' }],
        departDateRange: { start: '2027-01-04', end: '2027-01-05' },
        departTimeRange: { start: '22:00', end: '03:00' },
        returnDateRange: { start: '2027-01-08', end: '2027-01-08' },
        returnTimeRange: { allDay: true },
      };
      const { journey } = await localRepository.localDataApi('/api/journeys', { method: 'POST', body: { name: '京都', plan } });
      const path = '/api/journeys/' + journey.id;
      await localRepository.localDataApi(path, { method: 'PUT', body: { description: '编辑后的笔记' } });
      await updateDraft('local', { id: 'local', text: '仅属于原账号' });
      // Capture only the save destination. Use the application's own
      // serialization, gzip stream, preview, transaction and detail view.
      let file;
      window.showSaveFilePicker = async ({ suggestedName }) => ({
        name: suggestedName,
        createWritable: async () => ({
          async write(blob) { file = new File([blob], suggestedName); },
          async close() {},
        }),
      });
      await database.exportBackup();
      const bytes = [...new Uint8Array(await file.slice(0, 2).arrayBuffer())];
      const data = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).json();
      clearToken();
      state.user = { id: 97 };
      state.token = 'fresh';
      await updateDraft('other', { id: 'other', text: '当前账号' });
      await database.commitImport(await database.prepareImport(file));
      const { journey: loaded } = await localRepository.localDataApi(path);
      const earlier = { name: '更早', depart_time: '2027-01-04T21:59' };
      await renderJourneyDetail(String(loaded.id));
      const text = document.querySelector('.plan-table tbody').textContent;
      return [bytes, data.settings.some(s => s.id === 'drafts'), (await localRepository.readDrafts()).map(d => d.text),
        loaded.description, loaded.depart_time, loaded.return_time, JSON.stringify(loaded.plan) === JSON.stringify(journey.plan),
        journeys.sortJourneysByStart([loaded, earlier]).map(row => row.name),
        isJourneyFuture(loaded, new Date(2027, 0, 4, 21, 59).getTime()),
        journeys.isJourneyPast(loaded, new Date(2027, 0, 9).getTime()), text.includes(t('plan.timeOptAllDay')), text.includes('2026')];
    });
    assert.deepEqual(actual, [[31, 139], false, ['当前账号'], '编辑后的笔记', '2027-01-04T22:00',
      '2027-01-08T23:59', true, ['更早', '京都'], true, true, true, false]);
  });

  await t.test('出发已知、返程未定时不会刚出发就显示已结束，旧数据仍按原规则判断', async () => {
    const status = await run(async () => {
      const { journey } = await localRepository.createJourney({
        name: '未定归期',
        plan: {
          departDateRange: { start: '2026-12-01' },
          departTimeRange: { start: '08:00', end: '08:30' },
          returnDateRange: { uncertain: true },
          items: [{ destination: '杭州', returnTime: '2026-12-01T08:00' }],
        },
      });
      const before = new Date(2026, 11, 1, 7, 59).getTime();
      const after = new Date(2026, 11, 1, 8, 1).getTime();
      const legacy = { depart_time: journey.depart_time };
      return [journey.return_time, isJourneyFuture(journey, before), isJourneyOngoing(journey, after),
        journeys.isJourneyPast(journey, after), journeys.isJourneyPast(legacy, after)];
    });
    assert.deepEqual(status, ['', true, true, false, true]);
  });

  await t.test('首页优先展示明确进行中的行程，其次是最近出发且未定归期的行程', async () => {
    const result = await run(async () => {
      Date.now = () => new Date(2026, 11, 15, 12).getTime();
      const open = { returnDateRange: { uncertain: true } };
      await putRecord('journeys', { id: 1, name: '较早出发', depart_time: '2020-01-01', plan: open });
      await putRecord('journeys', { id: 2, name: '本月出发', depart_time: '2026-12-02', plan: open });
      await putRecord('journeys', { id: 3, name: '本周出发', depart_time: '2026-12-14', return_time: '2026-12-18' });
      history.replaceState(null, '', '#/');
      const home = async () => {
        state.journeys = (await localRepository.listJourneys()).journeys;
        render();
        return document.getElementById('trip-stage').dataset.anchorId;
      };
      const current = await home();
      await localRepository.deleteJourney(3);
      return [current, await home()];
    });
    assert.deepEqual(result, ['3', '2']);
  });

  await t.test('时间控件保留预选项，非法输入不能提交，日期未定时跳过时段', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/new');
      render();
      planner.startTimeFlow();
      const [start, end] = document.querySelectorAll('[data-time-field]');
      start.value = '2026-12-14';
      end.value = '2026-12-10';
      planner.submitPlanTimeChoice();
      const invalid = planState.timePrompt;
      document.querySelector('[data-option="uncertain"]').click();
      planner.submitPlanTimeChoice();
      const skipped = planState.timePrompt;
      planner.askTime('depart-date');
      const preset = document.querySelector('.chat-addr-option.active').dataset.option;
      document.querySelector('[data-option="range"]').click();
      return [invalid, skipped, preset, document.querySelector('.chat-addr-option.active').dataset.option];
    });
    assert.deepEqual(actual, ['depart-date', 'return-date', 'uncertain', 'range']);
  });

  await t.test('存储满时不误报草稿成功，行程写入失败仍可重试并恢复原草稿', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/new');
      render();
      planState.text = '草稿原文';
      planState.messages.push({ role: 'user', content: planState.text });
      await planner.savePlanAsDraft();
      const stored = toastEl.textContent === t('plan.draftSavedToast');
      const put = IDBObjectStore.prototype.put;
      const add = IDBObjectStore.prototype.add;
      const full = () => { throw new DOMException('fixture quota', 'QuotaExceededError'); };
      IDBObjectStore.prototype.put = full;
      planState.text = '未能保存';
      await planner.savePlanAsDraft();
      const notified = toastEl.dataset.type === 'error' && toastEl.textContent === t('plan.draftSaveFailed');
      IDBObjectStore.prototype.put = put;
      IDBObjectStore.prototype.add = full;
      await planner.savePlanAsJourney();
      const before = (await localRepository.readDrafts())[0].text;
      const failed = (await localRepository.storeAll('journeys')).length;
      IDBObjectStore.prototype.add = add;
      await planner.savePlanAsJourney();
      return [stored, notified, before, failed, (await localRepository.readDrafts()).length, (await localRepository.storeAll('journeys')).length];
    });
    assert.deepEqual(actual, [true, true, '草稿原文', 0, 0, 1]);
  });

  await t.test('删除草稿或转为正式行程期间，迟到的 AI 回复不重建草稿或阻止跳转', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/new');
      render();
      const start = async () => {
        planState.text = '杭州';
        planState.messages.push({ role: 'user', content: planState.text });
        await planner.storeDraft();
        renderNewJourney();
        planState.busy = true;
        return planState.turn;
      };
      const deleting = await start();
      document.querySelector('[data-action="plan-delete-draft"]').click();
      planner.finishChatTurn({ reply: '删除后迟到' }, deleting);
      await waitFor(() => !planState.draftId);
      const deleted = [drafts.loadDrafts().length, (await localRepository.readDrafts()).length];
      const saving = await start();
      const pending = planner.savePlanAsJourney();
      planner.finishChatTurn({ reply: '保存中迟到' }, saving);
      await Promise.all([pending, planner.savePlanAsJourney()]);
      const rows = await localRepository.storeAll('journeys');
      return [deleted, rows.length, (await localRepository.readDrafts()).length, location.hash === '#/journey/' + rows[0].id];
    });
    assert.deepEqual(actual, [[0, 0], 1, 0, true]);
  });

  await t.test('纯媒体失败不留空记录，部分写入失败可重试，字符串 ID 保留到回顾', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 'trip_a', name: '杭州' });
      await putRecord('journeys', { id: 2, name: '其他' });
      await renderMemoryDetail('trip_a');
      const select = (...parts) => {
        const files = document.getElementById('memory-files');
        const dt = new DataTransfer();
        for (const part of parts) dt.items.add(new File([part], 'same.jpg', { type: 'image/jpeg', lastModified: 1000 }));
        files.files = dt.files;
        files.dispatchEvent(new Event('change'));
      };
      const put = IDBObjectStore.prototype.put;
      const failSecond = function (row) {
        if (row.media?.length === 2) throw new DOMException('full', 'QuotaExceededError');
        return put.call(this, row);
      };
      select('');
      await saveMemory();
      const empty = (await localRepository.storeAll('memories')).length;
      select('first', 'second');
      IDBObjectStore.prototype.put = failSecond;
      await saveMemory();
      const partial = (await localRepository.storeAll('memories'))[0];
      const canRetry = !document.querySelector('[data-action="memory-save"]').disabled;
      IDBObjectStore.prototype.put = put;
      select('first', 'second'); // The picker returns new File objects for the same files.
      await saveMemory();
      const saved = await localRepository.storeAll('memories');
      const note = document.getElementById('memory-note');
      note.value = '旧备注';
      select('orig', 'next');
      IDBObjectStore.prototype.put = failSecond;
      await saveMemory();
      IDBObjectStore.prototype.put = put;
      const original = (await localRepository.storeAll('memories')).find(m => m.note === '旧备注');
      note.value = '西湖';
      select('next', 'orig'); // Same metadata, different bytes, different order.
      await saveMemory();
      const rows = await localRepository.storeAll('memories');
      const edited = rows.find(m => m.id === original.id);
      const contents = row => Promise.all(row.media.map(m => m.blob.text()));
      await localRepository.localDataApi('/api/memories', { method: 'POST', body: { journeyId: '2', note: '不要带入' } });
      const calls = [];
      window.fetch = async (_, options) => {
        calls.push(JSON.parse(options.body));
        return new Response('{"recap":"ok"}');
      };
      await generateRecap();
      await renderMemoryDetail('2');
      await generateRecap();
      return [[empty, partial.media.length, canRetry, saved.length, saved[0].id === partial.id, saved[0].journeyId, await contents(saved[0])],
        [original.media.length, rows.length, edited.note, await contents(edited)],
        calls.map(c => [c.journeyId, c.context.notes, c.context.photos])];
    });
    assert.deepEqual(actual, [[0, 1, true, 1, true, 'trip_a', ['first', 'second']],
      [1, 2, '西湖', ['orig', 'next']], [['trip_a', ['西湖'], 4], [2, ['不要带入'], 0]]]);
  });

  await t.test('行程 0 的同 ID 照片独立回收，行程字符串 null 不会关联未归属的回忆', async () => {
    const actual = await run(async () => {
      const photo = text => ({ id: 0, kind: 'image', blob: new Blob([text], { type: 'image/jpeg' }) });
      await putRecord('journeys', { id: 0, name: '数字' });
      await putRecord('journeys', { id: 'null', name: '文本' });
      await putRecord('memories', { id: 0, journeyId: 0, media: [photo('A'), photo('B')] });
      await putRecord('memories', { id: 1, journeyId: 0, media: [photo('C')] });
      await putRecord('memories', { id: 2, journeyId: 'null', note: '文本' });
      await putRecord('memories', { id: 3, journeyId: null, note: '未关联' });
      renderMemories();
      await waitFor(() => document.querySelector('[data-memory-journey="0"]'));
      const urls = [...document.querySelectorAll('[data-memory-journey="0"] img')].map(img => img.src);
      const before = await Promise.all(urls.map(readBlobUrl));
      await localRepository.localDataApi('/api/memories/0', { method: 'DELETE' });
      const after = await Promise.all(urls.map(readBlobUrl));
      const { counts, memories } = await localRepository.localDataApi('/api/memories?journeyId=null');
      await localRepository.localDataApi('/api/journeys/null', { method: 'DELETE' });
      await localRepository.localDataApi('/api/journeys/null?force=1', { method: 'DELETE' });
      return [before, after, counts.null, memories.map(m => m.note), (await localRepository.storeAll('memories')).map(m => m.id)];
    });
    assert.deepEqual(actual, [['A', 'B', 'C'], ['revoked', 'revoked', 'C'], 1, ['文本'], [1, 3]]);
  });

  await t.test('导入事务中止时保留原行程和媒体，提交或换号才释放旧链接', async () => {
    const actual = await run(async () => {
      const owner = state.user.id;
      const read = () => localRepository.localDataApi('/api/memories?journeyId=7').then(x => x.memories[0].media[0].url);
      const putMedia = async (text) => {
        await putRecord('journeys', { id: 7, name: '测试' });
        await putRecord('memories', { id: 11, journeyId: 7, media: [{ id: 12, blob: new Blob([text]) }] });
        return read();
      };
      const before = await putMedia('A');
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [{ id: 7, name: '合并' }],
        memories: [{ id: 11, journeyId: 7, media: [{ id: 12, data: btoa('B') }] }],
      })], 'photo.json');
      const plan = await database.prepareImport(file);
      const preview = await read();
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (row) {
        const request = put.call(this, row);
        if (this.name === 'memories') request.addEventListener('success', () => this.transaction.abort());
        return request;
      };
      const aborted = await database.commitImport(plan).then(() => false, () => true);
      IDBObjectStore.prototype.put = put;
      const retained = [(await localRepository.localDataApi('/api/journeys/7')).journey.name, await readBlobUrl(before), await read() === before,
        await (await localRepository.storeAll('memories'))[0].media[0].blob.text()];
      await database.commitImport(plan);
      const after = await read();
      const imported = [(await localRepository.localDataApi('/api/journeys/7')).journey.name, await readBlobUrl(before), await readBlobUrl(after)];
      clearToken();
      state.user = { id: 82 };
      state.token = 'next';
      const other = await putMedia('C');
      const switched = [await readBlobUrl(after), await readBlobUrl(other)];
      clearToken();
      state.user = await hydrateAccount({ id: owner });
      return [before === preview, aborted, retained, imported, switched, await readBlobUrl(await read())];
    });
    assert.deepEqual(actual, [true, true, ['测试', 'A', true, 'A'], ['合并', 'revoked', 'B'], ['revoked', 'C'], 'B']);
  });

  await t.test('旧详情读取晚于新请求返回，成功或失败均不覆盖新页面', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 'B', name: '最新详情' });
      const original = localRepository.getJourney;
      let settle;
      localRepository.getJourney = id => id === 'A'
        ? new Promise((resolve, reject) => { settle = { resolve, reject }; })
        : original(id);
      const result = [];
      for (const fail of [false, true]) {
        const old = renderJourneyDetail('A');
        await renderJourneyDetail('B');
        if (fail) settle.reject(new Error('旧失败'));
        else settle.resolve({ journey: { id: 'A', name: '过期内容' } });
        await old;
        result.push(state.currentJourney?.id, document.querySelector('.detail-title')?.textContent);
      }
      return result;
    });
    assert.deepEqual(actual, ['B', '最新详情', 'B', '最新详情']);
  });
});
