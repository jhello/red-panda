import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('路由切换、资源清理和请求边界', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 60000,
}, async t => {
  const { run } = await openBrowser(t);

  await t.test('首页菜单的全部行程只导航一次，系统返回仍可回到首页', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/');
      render();
      const before = history.length;
      document.querySelector('[data-action="all-journeys"]').click();
      const result = [location.hash, history.length - before];
      if (location.hash === '#/journeys') {
        await waitFor(() => document.querySelector('[data-journey-id]'));
        result.push(window.__redPandaSystemBack());
        await waitFor(() => location.hash === '#/' && document.getElementById('trip-stage'));
        result.push(window.__redPandaSystemBack());
      }
      return result;
    });
    assert.deepEqual(actual, ['#/journeys', 1, true, false]);
  });

  await t.test('导航过渡没有结束事件时也能清理，离开后不重放旧点击', async () => {
    const actual = await run(async () => {
      const visit = hash => { history.replaceState(null, '', hash); render(); };
      visit('#/discover');
      const bar = document.querySelector('.nav-bar');
      const listeners = new Set();
      const add = bar.addEventListener, remove = bar.removeEventListener;
      bar.addEventListener = function (name, fn, options) {
        if (name === 'transitionend') listeners.add(fn);
        add.call(this, name, fn, options);
      };
      bar.removeEventListener = function (name, fn, options) {
        if (name === 'transitionend') listeners.delete(fn);
        remove.call(this, name, fn, options);
      };
      for (let i = 0; i < 20; i++) setNavCompact(i % 2 === 0);
      const pending = listeners.size;
      await new Promise(resolve => setTimeout(resolve, 390));
      const after = listeners.size;
      setNavCompact(true);
      bar.querySelector('[data-nav-name="memories"]').click();
      visit('#/me');
      await new Promise(resolve => setTimeout(resolve, 420));
      const stale = [listeners.size, location.hash];
      setNavCompact(true);
      const memories = bar.querySelector('[data-nav-name="memories"]');
      let delivered = 0;
      memories.addEventListener('click', () => { if (!bar.parentElement.classList.contains('is-compact')) delivered++; });
      memories.click();
      bar.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'width' }));
      await waitFor(() => location.hash === '#/memories');
      await new Promise(resolve => setTimeout(resolve, 390));
      return [pending, after, ...stale, delivered, listeners.size];
    });
    assert.deepEqual(actual, [1, 0, 0, '#/me', 1, 0]);
  });

  await t.test('从设置返回底栏后，系统返回不再进入旧的历史条目', async () => {
    const result = await run(async () => {
      history.replaceState(null, '', '#/me');
      render();
      document.querySelector('[data-action="settings"]').click();
      await waitFor(() => document.querySelector('.settings-group'));
      const handled = window.__redPandaSystemBack();
      return [handled, location.hash, window.__redPandaSystemBack()];
    });
    assert.deepEqual(result, [true, '#/me', false]);
  });

  await t.test('重新打开我的页面后旧行程查询不能覆盖最新足迹', async () => {
    const actual = await run(async () => {
      let release;
      history.replaceState(null, '', '#/me');
      localRepository.listJourneys = () => new Promise(resolve => { release = resolve; });
      render();
      localRepository.listJourneys = async () => ({ journeys: [{ id: 'current', name: '杭州' }] });
      render();
      await waitFor(() => state.journeys[0]?.id === 'current');
      const count = document.getElementById('footprint-count').textContent;
      release({ journeys: [] });
      await new Promise(resolve => requestAnimationFrame(resolve));
      return [state.journeys[0]?.id, document.getElementById('footprint-count').textContent === count];
    });
    assert.deepEqual(actual, ['current', true]);
  });

  await t.test('登录尚未返回时切换到注册，迟到的成功结果不能替用户登录', async () => {
    const actual = await run(async () => {
      clearToken();
      history.replaceState(null, '', '#/login');
      render();
      let reply;
      window.fetch = url => new URL(url).pathname === '/api/health'
        ? Promise.resolve(new Response('{"ok":true}')) : new Promise(resolve => { reply = resolve; });
      const form = document.getElementById('auth-form');
      form.email.value = 'reader@example.invalid';
      form.password.value = crypto.randomUUID();
      form.requestSubmit();
      await waitFor(() => reply);
      document.querySelector('[data-tab="register"]').click();
      const replacement = document.getElementById('auth-form');
      reply(new Response('{"user":{"id":909},"token":"fixture"}'));
      await new Promise(resolve => requestAnimationFrame(resolve));
      return [location.hash, replacement.isConnected, !!state.user, !!state.token, !!localStorage.getItem(STORAGE.token)];
    });
    assert.deepEqual(actual, ['#/register', true, false, false, false]);
  });

  await t.test('读取本地资料期间改用另一账号登录，第一次登录不会覆盖新表单和缓存', async () => {
    const actual = await run(async () => {
      clearToken();
      history.replaceState(null, '', '#/login');
      render();
      let finishProfile, finishLogin;
      const hydrate = localRepository.hydrateClientProfile;
      localRepository.hydrateClientProfile = user => user.id === 301
        ? new Promise(resolve => { finishProfile = () => resolve(user); }) : hydrate(user);
      window.fetch = async (url, options) => {
        if (new URL(url).pathname === '/api/health') return new Response('{"ok":true}');
        const result = id => new Response(JSON.stringify({ user: { id }, token: 'fixture-' + id }));
        if (JSON.parse(options.body).email.startsWith('a@')) return result(301);
        return new Promise(resolve => { finishLogin = () => resolve(result(302)); });
      };
      const login = name => {
        const form = document.getElementById('auth-form');
        form.email.value = name + '@example.invalid';
        form.password.value = crypto.randomUUID();
        form.requestSubmit();
      };
      login('a');
      await waitFor(() => finishProfile);
      document.querySelector('[data-tab="register"]').click();
      document.querySelector('[data-tab="login"]').click();
      login('b');
      await waitFor(() => finishLogin);
      finishProfile();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const before = [location.hash, !!readCachedUser(), !!document.getElementById('auth-form')];
      finishLogin();
      await waitFor(() => readCachedUser() && location.hash === '#/');
      return [before, state.user.id, readCachedUser().id, localStorage.getItem(STORAGE.token) === 'fixture-302'];
    });
    assert.deepEqual(actual, [['#/login', false, true], 302, 302, true]);
  });

  await t.test('离开规划页后只保留已经发送的草稿，旧 AI 回复和表格不能再追加', async () => {
    const actual = await run(async () => {
      const requests = [];
      window.fetch = url => {
        const path = new URL(url).pathname;
        if (path === '/api/health') return Promise.resolve(new Response('{"ok":true}'));
        return new Promise(resolve => requests.push(() => resolve(new Response(path === '/api/ai/chat'
          ? '{"content":"旧回复"}' : '{"items":[{"destination":"旧地点"}]}'))));
      };
      history.replaceState(null, '', '#/new');
      render();
      document.getElementById('chat-input').value = '杭州';
      document.getElementById('chat-form').requestSubmit();
      await waitFor(() => requests.length === 2 && drafts.loadDrafts().length === 1);
      history.replaceState(null, '', '#/discover');
      render();
      requests.forEach(reply => reply());
      await new Promise(resolve => requestAnimationFrame(resolve));
      const [saved] = await localRepository.readDrafts();
      return [location.hash, planState.busy, saved.messages.map(message => message.content), saved.items.length];
    });
    assert.deepEqual(actual, ['#/discover', false, ['杭州'], 0]);
  });

  await t.test('后台刷新切换账号会重读回忆，详情的返回键仍回到原列表', async () => {
    const actual = await run(async () => {
      const owner = state.user;
      state.user = { id: 501 };
      await putRecord('journeys', { id: 7, name: '当前账号' });
      state.user = owner;
      await putRecord('journeys', { id: 7, name: '旧账号' });
      history.replaceState(null, '', '#/memories');
      render();
      await waitFor(() => document.querySelector('[data-memory-journey="7"]'));
      document.querySelector('[data-memory-journey="7"]').click();
      await waitFor(() => document.querySelector('#memory-detail h1')?.textContent === '旧账号');
      window.fetch = async () => new Response('{"user":{"id":501}}');
      await refreshAccountSettings();
      await waitFor(() => document.querySelector('#memory-detail h1')?.textContent === '当前账号');
      document.querySelector('[data-action="back"]').click();
      await waitFor(() => location.hash !== '#/memories/7');
      const parent = location.hash;
      if (parent === '#/memories') await waitFor(() => document.querySelector('[data-memory-journey="7"]'));
      const card = document.querySelector('[data-memory-journey="7"]');
      clearToken();
      return [parent, card?.textContent.includes('当前账号'), router.depth, router.lastTabHash];
    });
    assert.deepEqual(actual, ['#/memories', true, 0, '#/']);
  });

  await t.test('离开回忆页释放图片，迟到的列表和详情不再创建链接', async () => {
    const actual = await run(async () => {
      await putRecord('journeys', { id: 7, name: '回忆' });
      const media = [{ id: 1, kind: 'image', blob: new Blob(['photo']) }];
      await putRecord('memories', { id: 1, journeyId: 7, note: '旧记录', media });
      const created = [], revoked = [];
      const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
      URL.createObjectURL = blob => { const url = create(blob); created.push(url); return url; };
      URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
      const visit = hash => { history.replaceState(null, '', hash); render(); };
      visit('#/memories/7');
      await waitFor(() => document.querySelector('.memory-grid img'));
      const url = document.querySelector('.memory-grid img').src;
      const photo = await readBlobUrl(url);
      visit('#/discover');
      const after = await readBlobUrl(url);
      for (const [path, method] of [['#/memories', 'memoryOverview'], ['#/memories/7', 'readMemories']]) {
        let release, pending;
        const read = localRepository[method];
        localRepository[method] = (...args) => {
          const gate = new Promise(resolve => { release = resolve; });
          pending = gate.then(() => read(...args));
          return pending;
        };
        visit(path);
        visit('#/discover');
        release();
        await pending;
        localRepository[method] = read;
      }
      return [photo, after, created.length, revoked.length, revoked[0] === url, !!document.getElementById('memory-list')];
    });
    assert.deepEqual(actual, ['photo', 'revoked', 1, 1, true, false]);
  });

  await t.test('离开或重绘账号页会移除到期计时器，其他设置页不重复安排', async () => {
    const actual = await run(async () => {
      const expiresAt = new Date(Date.now() + 120000).toISOString();
      Object.assign(state.user, {
        pendingEmail: 'test@example.invalid', pendingEmailExpiresAt: expiresAt,
        pendingResetExpiresAt: expiresAt,
      });
      const schedule = window.setTimeout, cancel = window.clearTimeout;
      const timers = new Set();
      window.setTimeout = (fn, ms, ...args) => {
        const id = schedule(fn, ms, ...args);
        if (ms > 60000) timers.add(id);
        return id;
      };
      window.clearTimeout = id => { timers.delete(id); cancel(id); };
      const settings = section => {
        history.replaceState(null, '', '#/settings/' + section);
        renderSettings({ refreshProfile: false });
      };
      settings('account-security');
      const first = timers.size;
      for (let i = 0; i < 20; i++) settings('account-security');
      const repeated = timers.size;
      settings('about');
      const about = timers.size;
      settings('account-security');
      history.replaceState(null, '', '#/discover');
      render();
      return [first, repeated, about, timers.size];
    });
    assert.deepEqual(actual, [2, 2, 0, 0]);
  });

  await t.test('离开长按中的行程页立即取消删除倒计时，旧按钮不会删记录', async () => {
    const actual = await run(async () => {
      const journey = { id: 'hold', name: '保留' };
      await putRecord('journeys', journey);
      state.journeys = [journey];
      const schedule = window.setTimeout, cancel = window.clearTimeout;
      const timers = new Set();
      window.setTimeout = (fn, ms, ...args) => {
        const id = schedule(fn, ms, ...args);
        if (ms === 1200) timers.add(id);
        return id;
      };
      window.clearTimeout = id => { timers.delete(id); cancel(id); };
      history.replaceState(null, '', '#/trip/hold');
      render();
      const button = document.getElementById('trip-delete-btn');
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      const before = timers.size;
      history.replaceState(null, '', '#/discover');
      render();
      const after = timers.size;
      const stored = await localRepository.getJourney('hold');
      return [before, after, button.classList.contains('is-holding'), stored.journey.name];
    });
    assert.deepEqual(actual, [1, 0, false, '保留']);
  });

  await t.test('证件读取失败不能用空列表覆盖旧证件，迟到的读取不能重绘新表单', async () => {
    const actual = await run(async () => {
      const visit = hash => { history.replaceState(null, '', hash); render(); };
      await localRepository.saveDocuments({ items: [{ id: 'first', type: 'passport', fields: { fullName: '原证件' } }] });
      const read = localRepository.readDocuments;
      localRepository.readDocuments = async () => { throw new Error('read failed'); };
      visit('#/settings/documents/new/passport');
      await new Promise(resolve => requestAnimationFrame(resolve));
      const failedForm = document.querySelector('.doc-form');
      if (failedForm) {
        failedForm.elements.fullName.value = '不应写入';
        failedForm.requestSubmit();
        await waitFor(() => !failedForm.isConnected);
      }
      const message = document.querySelector('#documents-panel')?.textContent.trim();
      const saved = (await read()).documents.items.map(item => item.id);
      let release;
      localRepository.readDocuments = () => new Promise(resolve => { release = resolve; });
      visit('#/settings/documents/new/passport');
      localRepository.readDocuments = read;
      visit('#/settings/documents/edit/first');
      await waitFor(() => document.querySelector('.doc-form'));
      const form = document.querySelector('.doc-form');
      if (form) form.elements.fullName.value = '正在编辑';
      release({ documents: { items: [] } });
      await new Promise(resolve => requestAnimationFrame(resolve));
      return [!!failedForm, message === t('journeys.loadFailed'), saved, form.isConnected, form.elements.fullName.value];
    });
    assert.deepEqual(actual, [false, true, ['first'], true, '正在编辑']);
  });

  await t.test('保存证件失败后重试只保留一次成功提交', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/settings/documents/new/passport');
      render();
      await waitFor(() => document.querySelector('.doc-form'));
      const save = localRepository.saveDocuments;
      localRepository.saveDocuments = async () => { throw new Error('storage full'); };
      const form = document.querySelector('.doc-form');
      form.elements.fullName.value = '失败草稿';
      form.requestSubmit();
      await waitFor(() => toastEl.textContent === 'storage full');
      localRepository.saveDocuments = save;
      form.elements.fullName.value = '正式记录';
      form.requestSubmit();
      await waitFor(() => location.hash === '#/settings/documents');
      return (await localRepository.readDocuments()).documents.items.map(item => item.fields.fullName);
    });
    assert.deepEqual(actual, ['正式记录']);
  });

  await t.test('退出备份页释放预览并取消旧文件读取，重新打开时只确认本次所选文件', async () => {
    const actual = await run(async () => {
      const visit = hash => { history.replaceState(null, '', hash); render(); };
      const content = JSON.stringify({ format: 'red-panda-backup', version: 1, journeys: [{ id: 7 }], memories: [] });
      const pick = file => {
        const input = document.getElementById('backup-file');
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const preview = () => document.querySelector('#import-review:not([hidden])')?.textContent || '';
      visit('#/database');
      pick(new File([content], 'first.json'));
      await waitFor(() => preview().includes('first.json'));
      visit('#/discover');
      visit('#/database');
      await waitFor(() => document.querySelector('.database-row'));
      const cleared = !preview();
      let release;
      pick({ name: 'old.json', arrayBuffer: () => new Promise(resolve => { release = resolve; }) });
      await waitFor(() => release);
      visit('#/discover');
      visit('#/database');
      pick(new File([content], 'current.json'));
      release(new TextEncoder().encode(content).buffer);
      await waitFor(preview);
      return [cleared, preview().includes('current.json'), (await localRepository.storeAll('journeys')).length];
    });
    assert.deepEqual(actual, [true, true, 0]);
  });

  await t.test('本地记录不会被误发，离线、远端失败和重新联网不改变已保存资料', async () => {
    const actual = await run(async () => {
      const calls = [];
      window.fetch = async url => {
        calls.push(new URL(url).pathname);
        return new Response('{"code":"backend_error"}', { status: 503 });
      };
      const blocked = [];
      const paths = ['/api/journeys/42', '/api/memories', '/api/me/documents', '/api/me/profile',
        '/api/me/locale', '/api/me/region', '/api/me/usual-origin', '/api/unknown'];
      for (const path of paths) {
        blocked.push(await remoteApi(path, { method: 'PATCH', body: { note: '仅本机' } }).catch(e => e.status));
      }
      network.setOnline(false);
      const { journey } = await localRepository.createJourney({ name: '离线行程' });
      await localRepository.updateProfile({ displayName: '本机' });
      await localRepository.saveDocuments({ items: [] });
      await localRepository.saveOrigins([{ name: '杭州' }]);
      const offline = await remoteApi('/api/ai/chat', { method: 'POST' }).catch(e => e.code);
      const before = calls.length;
      network.setOnline(true);
      const failure = await remoteApi('/api/map/config').catch(e => e.status);
      const { journey: stored } = await localRepository.getJourney(journey.id);
      const profile = (await localRepository.storeAll('settings')).find(row => row.id === 'profile');
      const { documents } = await localRepository.readDocuments();
      return [blocked, offline, before, failure, calls, stored.name, profile.displayName, profile.usualOrigin, documents];
    });
    assert.deepEqual(actual, [
      Array(8).fill(405), 'offline', 0, 503, ['/api/map/config'], '离线行程', '本机', [{ name: '杭州' }], { items: [] },
    ]);
  });

  await t.test('后台重连不清空编辑页，路由/底栏状态、回忆重试、选点取消与证件原子合并均正确', async () => {
    const actual = await run(async () => {
      // 1. Editing journey is preserved across background syncSession for same account.
      const { journey } = await localRepository.createJourney({ name: '原行程' });
      history.replaceState(null, '', `#/journey/${journey.id}?edit=1`);
      render();
      await waitFor(() => document.getElementById('edit-name'));
      document.getElementById('edit-name').value = '编辑中未保存';
      window.fetch = async () => new Response(JSON.stringify({ user: { id: state.user.id, email: 'same@example.invalid' } }));
      await syncSession();
      const preservedEdit = document.getElementById('edit-name')?.value;

      // 2. Signed-in #/reset-password hides bottom nav; #/login?reset=1 keeps savedToast; signed-in #/login enters home.
      history.replaceState(null, '', '#/reset-password?token=abc');
      render();
      const navHiddenOnReset = navHost.hidden;
      history.replaceState(null, '', '#/login');
      render();
      const homeActive = router.currentName === 'home' &&
        Boolean(navHost.querySelector('.nav-btn[data-nav-name="home"].is-active'));

      // 3. Sign-out resets navCompact so next login starts expanded.
      setNavCompact(true);
      const savedUser = state.user;
      clearToken();
      toast(t('reset.savedToast'));
      history.replaceState(null, '', '#/login?reset=1');
      render();
      const toastKept = toastEl.classList.contains('show') && toastEl.textContent === t('reset.savedToast');
      state.token = 'fixture';
      state.user = savedUser;
      history.replaceState(null, '', '#/');
      render();
      const navExpanded = !navHost.classList.contains('is-compact');

      // 4. Leaving #/settings/origin without Cancel clears planAddressRequest & snapshot.
      history.replaceState(null, '', '#/new');
      render();
      planState.text = '旧规划';
      planner.requestPlanAddress('depart', 'frequent');
      history.replaceState(null, '', '#/me');
      render();
      const clearedPick = [planner.addressRequest, planner.snapshot];

      // 5. renderMemories resets memoryJourneyId so Retry stays on list.
      await renderMemoryDetail(journey.id);
      const origOverview = localRepository.memoryOverview;
      localRepository.memoryOverview = async () => { throw new Error('disk full'); };
      history.replaceState(null, '', '#/memories');
      render();
      await waitFor(() => document.querySelector('[data-action="retry-memories"]'));
      const memIdReset = state.memoryJourneyId === null;
      localRepository.memoryOverview = origOverview;

      // 6. disposeTripStage clears trip-menu-open from document.body.
      document.body.classList.add('trip-menu-open');
      disposeTripStage();
      const menuCleared = !document.body.classList.contains('trip-menu-open');

      // 7. #/settings/data replaces hash without adding history depth.
      const depthBefore = router.depth;
      history.replaceState(null, '', '#/settings/data');
      render();
      const dataReplaced = location.hash === '#/database' && router.depth === depthBefore;

      // 8. Concurrent document write merges atomically instead of overwriting.
      await localRepository.saveDocuments({ version: 2, items: [{ id: 'd1', category: 'document', type: 'passport', fields: { fullName: 'A' } }] });
      history.replaceState(null, '', '#/settings/documents/new/passport');
      render();
      await waitFor(() => document.querySelector('.doc-form'));
      await localRepository.saveDocuments({
        version: 2,
        items: [
          { id: 'd1', category: 'document', type: 'passport', fields: { fullName: 'A' } },
          { id: 'd2', category: 'document', type: 'passport', fields: { fullName: 'B' } },
        ],
      });
      const form = document.querySelector('.doc-form');
      form.elements.fullName.value = 'C';
      form.requestSubmit();
      await waitFor(() => location.hash === '#/settings/documents');
      const docNames = (await localRepository.readDocuments()).documents.items.map(item => item.fields.fullName);

      // 9. Deleting draft from Trip tab stays on Chat tab after next frame.
      history.replaceState(null, '', '#/new');
      render();
      planState.text = '草稿';
      planState.messages.push({ role: 'user', content: '草稿' });
      await planner.storeDraft();
      planner.paintPlanTab('trip', false);
      document.querySelector('[data-action="plan-delete-draft"]').click();
      await waitFor(() => !planState.draftId);
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 110)));
      const afterDeleteTab = planState.tab;

      return [
        preservedEdit, navHiddenOnReset, homeActive, toastKept, navExpanded,
        clearedPick, memIdReset, menuCleared, dataReplaced, docNames, afterDeleteTab,
      ];
    });
    assert.deepEqual(actual, [
      '编辑中未保存', true, true, true, true,
      [null, null], true, true, true, ['A', 'B', 'C'], 'chat',
    ]);
  });
});
