import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('选点和前台重连（真实页面，模拟地图 SDK 与网络）', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async (t) => {
  const { run, page } = await openBrowser(t);
  // The connection manager captures fetch on startup. Keep it pointed at
  // the current case's stub, including for the very first health probe.
  await page('Page.enable');
  await page('Page.addScriptToEvaluateOnNewDocument', {
    source: `let respond;
      Object.defineProperty(window, 'fetch', {
        get: () => (...args) => respond(...args),
        set: fn => { respond = fn; }
      });`,
  });

  await t.test('两种地图各发两次请求，保留成功的一路，两路失败不可确认旧选点', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/settings/origin');
      class StubMap {
        on() {}
        addListener() {}
        setCenter() {}
        setZoom() {}
        getCenter() {
          return { getLat: () => 31, getLng: () => 121, lat: () => 31, lng: () => 121 };
        }
      }
      window.AMap = { Map: StubMap, Marker: StubMap, Icon: StubMap, Size: StubMap };
      window.google = { maps: { Map: StubMap, Marker: StubMap, Point: StubMap, Size: StubMap } };
      Object.defineProperty(navigator, 'geolocation', {
        value: { getCurrentPosition: resolve => resolve({ coords: { latitude: 31, longitude: 121 } }) },
      });

      const results = [];
      for (const provider of ['google', 'amap']) {
        localStorage.setItem(STORAGE.mapProvider, provider);
        renderSettings();
        const list = document.getElementById('origin-picker-pois');
        const confirm = document.getElementById('origin-picker-confirm');
        for (const failure of ['', 'nearby', 'reverse', 'both']) {
          const calls = [];
          window.fetch = async (url, init) => {
            const pathname = new URL(url).pathname;
            const path = pathname.split('/').pop();
            calls.push([pathname, JSON.parse(init.body)]);
            if (failure === 'both' || failure === path) return new Response('{}', { status: 502 });
            // Older servers still include reverse.pois. They must not be
            // appended to the nearby response or replace its list.
            const data = path === 'nearby'
              ? { pois: [{ id: 'tea', name: '茶馆', address: '附近' }] }
              : { address: '中心地址', pois: [{ id: 'old', name: '旧地点' }] };
            return new Response(JSON.stringify(data));
          };
          if (!failure) document.getElementById('origin-add').click();
          else document.querySelector('[data-map-provider="' + provider + '"]').click();
          await waitFor(() => list.querySelector('.origin-poi, .form-error'));
          const nearby = list.querySelector('[data-poi-index="1"]');
          if (nearby) nearby.click();
          results.push([calls, list.textContent.includes('中心地址'), list.textContent.includes('茶馆'),
            list.textContent.includes('旧地点'), !!list.querySelector('.form-error'), confirm.disabled]);
        }
      }
      return results;
    });
    const expected = ['google', 'amap'].flatMap(provider => {
      const coords = { lat: 31, lng: 121, provider };
      const calls = [
        ['/api/me/usual-origin/nearby', coords],
        ['/api/me/usual-origin/reverse', { ...coords, includePois: false }],
      ];
      return [
        [calls, true, true, false, false, false],
        [calls, true, false, false, false, false],
        [calls, false, true, false, false, false],
        [calls, false, false, false, true, true],
      ];
    });
    assert.deepEqual(actual, expected);
  });

  await t.test('旧 WebView 请求正文超时会中断，健康检查区分超时、HTTP 错误与无效 JSON', async () => {
    const actual = await run(async () => {
      Object.defineProperty(AbortSignal, 'timeout', { value: undefined });
      const schedule = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 8000 ? 20 : ms, ...args);
      let aborted = 0;
      window.fetch = async (_url, { signal }) => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"ok":'));
          const finish = schedule(() => controller.close(), 500);
          signal.addEventListener('abort', () => {
            clearTimeout(finish);
            aborted++;
            controller.error(new DOMException('interrupted', 'AbortError'));
          });
        },
      }));
      const timeout = await remoteApi('/api/me', { timeout: 20 }).catch(error => error.code);
      const ping = () => pingServer(state.server).catch(error => error.message);
      const unreachable = await ping();
      window.fetch = async () => new Response('{}', { status: 502 });
      const http = await ping();
      window.fetch = async () => new Response('invalid');
      const invalid = await ping();
      return [timeout, state.online, aborted, unreachable === t('api.pingUnreachable'),
        http === t('api.pingHttp', { status: 502 }), invalid === t('api.pingNotServer')];
    });
    assert.deepEqual(actual, ['timeout', false, 2, true, true, true]);
  });

  await t.test('重连期间另一个请求断网，慢响应正文不覆盖离线状态，下一轮能自动恢复', async () => {
    const actual = await run(async () => {
      const schedule = window.setTimeout;
      let retry;
      window.setTimeout = (fn, ms, ...args) => {
        if (ms !== 4000) return schedule(fn, ms, ...args);
        retry = fn;
        return fn;
      };
      const fire = () => {
        const callback = retry;
        retry = null;
        return callback();
      };
      let release;
      const calls = [];
      window.fetch = async url => {
        const path = new URL(url).pathname;
        calls.push(path);
        if (path === '/api/health') return new Response('{"ok":true}');
        if (path !== '/api/me') throw new TypeError('network');
        const body = JSON.stringify({ user: { id: state.user.id } });
        if (release) return new Response(body);
        return new Response(new ReadableStream({
          start(controller) {
            release = () => {
              controller.enqueue(new TextEncoder().encode(body));
              controller.close();
            };
          },
        }));
      };
      network.setOnline(false);
      const recovery = connection.retry();
      await waitFor(() => release);
      const error = await remoteApi('/api/map/config').catch(e => e.code);
      const concurrent = fire();
      release();
      const results = await Promise.all([recovery, concurrent]);
      const offline = state.online;
      const next = await fire();
      return [error, results, offline, next, state.online, calls];
    });
    assert.deepEqual(actual, ['network', [false, false], false, true, true,
      ['/api/health', '/api/me', '/api/map/config', '/api/health', '/api/me']]);
  });

  await t.test('地图部分断网后仅保留同一会话仍打开的选点，关闭或换号时正常刷新', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/settings/origin');
      class StubMap {
        on() {}
        setCenter() {}
        setZoom() {}
      }
      window.AMap = { Map: StubMap, Marker: StubMap, Icon: StubMap, Size: StubMap };
      localStorage.setItem(STORAGE.mapProvider, 'amap');
      Object.defineProperty(navigator, 'geolocation', {
        value: { getCurrentPosition: resolve => resolve({ coords: { latitude: 31, longitude: 121 } }) },
      });
      let account = state.user.id;
      let failReverse, release;
      const profile = () => new Response(JSON.stringify({ user: { id: account } }));
      window.fetch = async url => {
        const path = new URL(url).pathname;
        if (path === '/api/health') return new Response('{"ok":true}');
        if (path === '/api/me') return new Promise(resolve => { release = resolve; });
        if (path.endsWith('/nearby')) return new Response('{"pois":[{"id":"tea","name":"茶馆","lat":31,"lng":121}]}');
        if (path.endsWith('/reverse')) return new Promise((_, reject) => { failReverse = reject; });
        throw new Error(path);
      };
      const picker = () => document.getElementById('origin-picker');
      const choose = async () => {
        failReverse = null;
        document.getElementById('origin-add').click();
        await waitFor(() => failReverse);
        failReverse(new TypeError('network'));
        await waitFor(() => document.querySelector('[data-poi-index="1"]'));
        document.querySelector('[data-poi-index="1"]').click();
        return picker();
      };
      const recover = async (respond) => {
        release = null;
        const pending = connection.retry();
        await waitFor(() => release);
        release(respond());
        await pending;
      };
      const selected = old => picker() === old && !old.hidden &&
        old.querySelector('.origin-poi.active')?.textContent.includes('茶馆') &&
        !document.getElementById('origin-picker-confirm').disabled;
      network.setOnline(true);
      renderSettings();
      const first = await choose();
      const partial = [state.online, selected(first)];
      await recover(profile);
      const restored = [state.online, selected(first)];
      network.setOnline(false);
      await recover(() => new Response('{}', { status: 502 }));
      const failed = selected(first);
      network.setOnline(false);
      await recover(() => {
        document.getElementById('origin-picker-back').click();
        return profile();
      });
      const closed = [first.isConnected, picker().hidden];
      const second = await choose();
      account = 702;
      await recover(profile);
      return [partial, restored, failed, closed, second.isConnected, picker().hidden, state.user.id];
    });
    assert.deepEqual(actual, [[false, true], [true, true], true, [false, true], false, true, 702]);
  });

  await t.test('离线回前台与并发重连只探测、同步和渲染各一次，账号页不追加请求', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/settings/account-security');
      Object.defineProperty(document, 'visibilityState', { value: 'visible' });
      const calls = [];
      let finish;
      const responseReady = new Promise(resolve => { finish = resolve; });
      const get = IDBObjectStore.prototype.get;
      let resumedDuringRead = false;
      IDBObjectStore.prototype.get = function (key) {
        if (!resumedDuringRead && key === 'profile' && state.user.id === 704) {
          resumedDuringRead = true;
          document.dispatchEvent(new Event('visibilitychange'));
        }
        return get.call(this, key);
      };
      window.fetch = async url => {
        const path = new URL(url).pathname;
        calls.push(path);
        if (path === '/api/health') return new Response('{"ok":true}');
        await responseReady;
        return new Response('{"user":{"id":704,"email":"online@example.invalid"}}');
      };
      network.setOnline(false);
      const before = pageRevision;
      document.dispatchEvent(new Event('visibilitychange'));
      const retry = connection.retry();
      await waitFor(() => calls.includes('/api/me'));
      // The health check has passed but account synchronization is still running.
      document.dispatchEvent(new Event('visibilitychange'));
      finish();
      await retry;
      IDBObjectStore.prototype.get = get;
      return [calls, pageRevision - before, state.user.email, state.online, resumedDuringRead];
    });
    assert.deepEqual(actual, [['/api/health', '/api/me'], 1, 'online@example.invalid', true, true]);
  });

  await t.test('重连失败不影响本地写入，换号后新会话独立刷新且不接收旧响应', async () => {
    const actual = await run(async () => {
      const owner = state.user.id;
      let alive = false;
      let finish;
      let requests = 0;
      window.fetch = async url => {
        if (url.endsWith('/api/health')) return new Response(JSON.stringify({ ok: alive }));
        requests++;
        if (requests === 1) return new Promise(resolve => { finish = resolve; });
        return new Response('{"user":{"id":701,"email":"new@example.invalid"}}');
      };
      network.setOnline(false);
      const failed = await connection.retry();
      const { journey } = await localRepository.localDataApi('/api/journeys', { method: 'POST', body: { name: '离线保存' } });
      const saved = (await localRepository.localDataApi('/api/journeys/' + journey.id)).journey.name;
      const offline = [failed, state.online, saved, requests];
      alive = true;
      const recovery = connection.retry();
      await waitFor(() => finish);
      clearToken();
      state.user = { id: 701 };
      state.token = 'second-session';
      localStorage.setItem(STORAGE.token, state.token);
      const before = pageRevision;
      await refreshAccountSettings();
      finish(new Response(JSON.stringify({ user: { id: owner, email: 'old@example.invalid' } })));
      await recovery;
      return [offline, requests, state.user.id, readCachedUser().email, pageRevision - before];
    });
    assert.deepEqual(actual, [[false, false, '离线保存', 0], 2, 701, 'new@example.invalid', 0]);
  });
});
