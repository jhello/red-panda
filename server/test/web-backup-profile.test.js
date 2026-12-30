import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { chrome, openBrowser } from '../test-support/browser.js';

test('离线导入账号资料与常用地址（真实 IndexedDB）', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async (t) => {
  const { run, browser, evaluate } = await openBrowser(t);

  await t.test('只在提交后同步昵称与地址，保留本人身份和地区偏好，继续编辑基于新列表', async () => {
    const actual = await run(async () => {
      state.online = false;
      currentLocale = 'zh';
      localStorage.setItem(STORAGE.token, state.token);
      localStorage.setItem(STORAGE.lang, 'zh');
      localStorage.setItem(STORAGE.currency, 'CNY');
      await putRecord('settings', { id: 'profile', displayName: '旧昵称', displayNameCustom: true, usualOrigin: [{ name: '旧地址' }] });
      state.user = await hydrateAccount({ ...state.user, email: 'owner@example.test', locale: 'zh' });
      cacheUser(state.user);
      const originalId = state.user.id;
      const profile = {
        id: 'profile', displayName: '新昵称', displayNameCustom: true,
        usualOrigin: [{ name: '新地址' }, { name: '保留', lat: 0, lng: 0 }],
        email: 'other@example.test', locale: 'de', currency: 'EUR',
      };
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [], settings: [profile],
      })], 'offline.json');
      const snapshot = user => [user.displayName, user.usualOrigin.map(o => o.name)];
      const saved = async () => (await localRepository.storeAll('settings')).find(row => row.id === 'profile');
      const put = IDBObjectStore.prototype.put;
      let writes = 0;
      IDBObjectStore.prototype.put = function (row, ...args) {
        if (this.name === 'settings' && row.id === 'profile') writes++;
        return put.call(this, row, ...args);
      };
      const plan = await database.prepareImport(file);
      const preview = [snapshot(state.user), snapshot(readCachedUser()), writes];
      await database.commitImport(plan);
      const imported = [snapshot(state.user), snapshot(readCachedUser()), snapshot(await saved()), writes];
      const identity = [state.user.id === originalId, state.user.email, readCachedUser().email,
        state.user.locale, localStorage.getItem(STORAGE.lang), localStorage.getItem(STORAGE.currency)];
      history.replaceState(null, '', '#/me');
      render();
      const name = document.querySelector('#me-name-edit').textContent;
      history.replaceState(null, '', '#/settings/origin');
      render();
      const visible = [...document.querySelectorAll('#origin-list strong')].map(el => el.textContent);
      document.querySelector('[data-origin-delete]').click();
      await waitFor(() => state.user.usualOrigin.length !== visible.length);
      const row = await saved();
      return [preview, imported, identity, name, visible, snapshot(state.user), snapshot(readCachedUser()), row.usualOrigin,
        row.displayName, row.locale, row.currency, writes];
    });
    const previous = ['旧昵称', ['旧地址']];
    const next = ['新昵称', ['新地址', '保留']];
    const edited = ['新昵称', ['保留']];
    assert.deepEqual(actual, [
      [previous, previous, 0], [next, next, next, 1],
      [true, 'owner@example.test', 'owner@example.test', 'zh', 'zh', 'CNY'],
      '新昵称', ['新地址', '保留'], edited, edited, [{ name: '保留', lat: 0, lng: 0 }], '新昵称', 'de', 'EUR', 2,
    ]);
  });

  await t.test('已渲染的旧地址行不能按原下标删除刚导入的新地址', async () => {
    const actual = await run(async () => {
      await localRepository.saveOrigins([{ name: 'A' }]);
      state.user = await hydrateAccount(state.user);
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      const button = document.querySelector('[data-origin-delete]');
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [],
        settings: [{ id: 'profile', usualOrigin: [{ name: 'B' }] }],
      })], 'addresses.json');
      await database.commitImport(await database.prepareImport(file));
      button.click();
      const error = document.getElementById('origin-error');
      await waitFor(() => !error.hidden || !state.user.usualOrigin.length);
      const [row] = await localRepository.storeAll('settings');
      return [error.textContent === t('api.recordChanged'), row.usualOrigin, state.user.usualOrigin,
        document.querySelector('#origin-list strong')?.textContent];
    });
    assert.deepEqual(actual, [true, [{ name: 'B' }], [{ name: 'B' }], 'B']);
  });

  await t.test('相同资料不重写，提交时读到预览后的新资料，缺失地址与显式清空区分处理', async () => {
    const actual = await run(async () => {
      state.online = false;
      state.user = { ...state.user, displayName: 'A', usualOrigin: [{ name: 'A' }] };
      localStorage.setItem(STORAGE.token, state.token);
      cacheUser(state.user);
      const profile = (displayName, usualOrigin) => ({ id: 'profile', displayName, displayNameCustom: true, usualOrigin });
      const preview = record => database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [], settings: [record],
      })], 'partial.json'));
      const initial = profile('B', [{ name: 'B' }]);
      await putRecord('settings', initial);
      const put = IDBObjectStore.prototype.put;
      let writes = 0;
      IDBObjectStore.prototype.put = function (row, ...args) {
        if (this.name === 'settings' && row.id === 'profile') writes++;
        return put.call(this, row, ...args);
      };
      const steps = [];
      const commit = async plan => {
        writes = 0;
        await database.commitImport(plan);
        const [saved] = await localRepository.storeAll('settings');
        steps.push([writes, ...[state.user, readCachedUser(), saved].map(user => [user.displayName, user.usualOrigin])]);
      };
      await commit(await preview(initial));
      const same = await preview(initial);
      await putRecord('settings', profile('C', [{ name: 'C' }]));
      await commit(same);
      await commit(await preview(profile('D')));
      await commit(await preview(profile('E', null)));
      await commit(await preview(profile('F', [])));
      return steps;
    });
    const result = (writes, name, origins) => [writes, ...Array(3).fill([name, origins])];
    assert.deepEqual(actual, [
      result(0, 'B', [{ name: 'B' }]), result(0, 'C', [{ name: 'C' }]),
      result(1, 'D', [{ name: 'C' }]), result(1, 'E', [{ name: 'C' }]), result(1, 'F', []),
    ]);
  });

  await t.test('同账号另一标签页导入后，旧页面删除和规划页更新使用时间都不能覆盖新地址', async () => {
    await run(async () => {
      state.online = false;
      localStorage.setItem(STORAGE.token, state.token);
      localStorage.setItem(STORAGE.server, state.server);
      await localRepository.saveOrigins([{ name: 'A' }]);
      state.user = await hydrateAccount(state.user);
      cacheUser(state.user);
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      window.tryOldList = async () => {
        const saved = async () => (await localRepository.storeAll('settings')).find(row => row.id === 'profile').usualOrigin;
        const before = await saved();
        history.replaceState(null, '', '#/new');
        planState.addressPrompt = 'depart';
        planState.addressChoice = { type: 'frequent', address: { name: 'A' } };
        await planner.submitPlanAddressChoice();
        const afterPlan = await saved();
        history.replaceState(null, '', '#/settings/origin');
        renderSettings();
        document.querySelector('[data-origin-delete]').click();
        const error = document.getElementById('origin-error');
        await waitFor(() => !error.hidden || !state.user.usualOrigin.length);
        return [before, error.textContent === t('api.recordChanged'), afterPlan, await saved(), planState.departAddress.name,
          document.querySelector('#origin-list strong')?.textContent];
      };
    });
    const { targetId } = await browser('Target.createTarget', { url: 'about:blank', background: true });
    try {
      const { sessionId } = await browser('Target.attachToTarget', { targetId, flatten: true });
      const other = expression => evaluate(expression, sessionId);
      const waitFor = async expression => {
        for (let i = 0; i < 150; i++) {
          if (await other(expression)) return;
          await wait(20);
        }
        throw new Error('Timed out waiting for ' + expression);
      };
      await browser('Page.addScriptToEvaluateOnNewDocument', {
        source: "window.fetch = async () => new Response('', { status: 503 })",
      }, sessionId);
      await browser('Page.navigate', { url: new URL('../../web/index.html#/database', import.meta.url).href }, sessionId);
      await waitFor('!!document.getElementById("backup-file")');
      await other(`{
        const input = document.getElementById('backup-file');
        const dt = new DataTransfer();
        dt.items.add(new File([JSON.stringify({
          format: 'red-panda-backup', version: 1, journeys: [], memories: [],
          settings: [{ id: 'profile', usualOrigin: [{ name: 'B' }] }],
        })], 'addresses.json'));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }`);
      await waitFor('!!document.querySelector("[data-action=import-review-confirm]")');
      await other('document.querySelector("[data-action=import-review-confirm]").click()');
      await waitFor('document.getElementById("database-status").dataset.kind === "success"');
      const expected = [{ name: 'B' }];
      assert.deepEqual(await evaluate('tryOldList()'), [expected, true, expected, expected, 'A', 'B']);
    } finally {
      await browser('Target.closeTarget', { targetId });
    }
  });

  await t.test('同账号的旧刷新晚于导入完成时保留新地址和昵称，仍接收新的账号邮箱', async () => {
    const actual = await run(async () => {
      localStorage.setItem(STORAGE.token, state.token);
      await putRecord('settings', { id: 'profile', displayName: 'A', displayNameCustom: true, usualOrigin: [{ name: 'A' }] });
      state.user = await hydrateAccount({ ...state.user, email: 'old@example.test' });
      cacheUser(state.user);
      let release, captured = false;
      const hydrate = localRepository.hydrateClientProfile;
      localRepository.hydrateClientProfile = async user => {
        const result = await hydrate(user);
        captured = true;
        return result;
      };
      localRepository.readDrafts = () => new Promise(resolve => { release = resolve; });
      window.fetch = async () => new Response(JSON.stringify({ user: { id: state.user.id, email: 'new@example.test' } }));
      const pending = refreshAccountSettings();
      await waitFor(() => captured);
      await database.commitImport(await database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [],
        settings: [{ id: 'profile', displayName: 'B', displayNameCustom: true, usualOrigin: [{ name: 'B' }] }],
      })], 'profile.json')));
      release([]);
      await pending;
      return [state.user, readCachedUser()].map(user => [user.email, user.displayName, user.usualOrigin]);
    });
    assert.deepEqual(actual, Array(2).fill(['new@example.test', 'B', [{ name: 'B' }]]));
  });

  await t.test('无效地址、事务中止、预览过期和切换账号均不发布未提交的资料', async () => {
    const actual = await run(async () => {
      localStorage.setItem(STORAGE.token, state.token);
      await putRecord('settings', { id: 'profile', displayName: 'A', displayNameCustom: true, usualOrigin: [{ name: 'A' }] });
      state.user = await hydrateAccount(state.user);
      cacheUser(state.user);
      const preview = usualOrigin => database.prepareImport(new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [],
        settings: [{ id: 'profile', displayName: 'B', displayNameCustom: true, usualOrigin }],
      })], 'profile.json'));
      const invalid = await preview([null]).then(() => 'accepted', e => e.code);
      const plan = await preview([{ name: 'B' }]);
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (row, ...args) {
        const request = put.call(this, row, ...args);
        if (this.name === 'settings' && row.id === 'profile') {
          request.addEventListener('success', () => this.transaction.abort());
        }
        return request;
      };
      const aborted = await database.commitImport(plan).then(() => false, () => true);
      IDBObjectStore.prototype.put = put;
      const [original] = await localRepository.storeAll('settings');
      await localRepository.saveOrigins([{ name: 'C' }]);
      const expired = await database.commitImport(plan).then(() => 'accepted', e => e.code);
      const [current] = await localRepository.storeAll('settings');
      const names = [original, state.user, readCachedUser(), current].map(row => [row.displayName, row.usualOrigin[0].name]);
      const late = await preview([{ name: 'B' }]);
      IDBObjectStore.prototype.put = function (row, ...args) {
        const request = put.call(this, row, ...args);
        if (this.name === 'settings' && row.id === 'profile') {
          request.addEventListener('success', () => {
            clearToken();
            state.user = { id: 879, displayName: '另一个账号' };
          });
        }
        return request;
      };
      const switched = await database.commitImport(late).then(() => 'accepted', e => e.code);
      IDBObjectStore.prototype.put = put;
      const changed = await database.commitImport(plan).then(() => 'accepted', e => e.code);
      return [invalid, aborted, expired, names, switched, changed, state.user.displayName, readCachedUser()];
    });
    assert.deepEqual(actual, [
      'invalidFile', true, 'preview_changed', [['A', 'A'], ['A', 'A'], ['A', 'A'], ['A', 'C']],
      'session_changed', 'session_changed', '另一个账号', null,
    ]);
  });

  await t.test('未显式保存的旧昵称按本人邮箱回退，旧字符串地址仍可保留和删除', async () => {
    const actual = await run(async () => {
      state.user = { ...state.user, email: 'self@example.test', displayName: '旧昵称' };
      const file = new File([JSON.stringify({
        format: 'red-panda-backup', version: 1, journeys: [], memories: [],
        settings: [{ id: 'profile', displayName: '其他设备', usualOrigin: ['旧地址', { name: '新地址' }] }],
      })], 'legacy.json');
      await database.commitImport(await database.prepareImport(file));
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      const visible = document.querySelector('#origin-list strong').textContent;
      document.querySelector('[data-origin-delete="1"]').click();
      await waitFor(() => state.user.usualOrigin.length === 1);
      history.replaceState(null, '', '#/new');
      planState.addressPrompt = 'depart';
      planner.handleAction({ dataset: { action: 'plan-addr-option', option: 'frequent' } });
      await planner.submitPlanAddressChoice();
      const retained = (await localRepository.storeAll('settings')).find(row => row.id === 'profile').usualOrigin;
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      document.querySelector('[data-origin-delete="0"]').click();
      await waitFor(() => !state.user.usualOrigin.length);
      const saved = (await localRepository.storeAll('settings')).find(row => row.id === 'profile');
      return [state.user.displayName, saved.displayName, saved.displayNameCustom, visible, planState.departAddress, retained, saved.usualOrigin];
    });
    assert.deepEqual(actual, ['self', '', false, '旧地址', { name: '旧地址' }, ['旧地址'], []]);
  });
});
