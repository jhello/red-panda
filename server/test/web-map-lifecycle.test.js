import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

// These SDKs retain callbacks and markers until the application detaches them.
// No geolocation prompt, vendor requests or credentials are needed.
function installMaps(locate = resolve => resolve({ coords: { latitude: 31, longitude: 121 } })) {
  const maps = [], markers = new Set();
  class BaseMap {
    constructor() { this.listeners = new Map(); maps.push(this); }
    setCenter() {}
    setZoom() {}
    getCenter() { return { getLat: () => 31, getLng: () => 121, lat: () => 31, lng: () => 121 }; }
  }
  class AMap extends BaseMap {
    on(name, handler) { this.listeners.set(name, handler); }
    off(name, handler) { if (this.listeners.get(name) === handler) this.listeners.delete(name); }
    destroy() { this.destroyed = !this.listeners.size; }
  }
  class GoogleMap extends BaseMap {
    addListener(name, handler) {
      this.listeners.set(name, handler);
      return { remove: () => this.listeners.delete(name) };
    }
  }
  class Marker {
    constructor() { markers.add(this); }
    setMap(map) { if (map === null) markers.delete(this); }
    setPosition() {}
  }
  class ImageOption {}
  window.AMap = { Map: AMap, Marker, Icon: ImageOption, Size: ImageOption };
  window.google = { maps: { Map: GoogleMap, Marker, Point: ImageOption, Size: ImageOption } };
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: locate } });
  return { maps, markers };
}

test('地图与常用地址生命周期（真实 Chrome，模拟 SDK 与网络）', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async (t) => {
  const { page, run } = await openBrowser(t);
  await page('Page.enable');
  await page('Page.addScriptToEvaluateOnNewDocument', { source: `window.installMaps = ${installMaps};` });

  await t.test('重绘关于、进出地图各 20 次，未结束的拖动、地图事件和定位标记均释放', async () => {
    const actual = await run(async () => {
      const { maps, markers } = window.installMaps();
      const live = {};
      for (const [target, types] of [[document, ['click', 'touchend']], [window, ['pointermove', 'pointerup', 'pointercancel']]]) {
        for (const type of types) live[type] = new Set();
        for (const op of ['add', 'remove']) {
          const name = op + 'EventListener';
          const original = target[name];
          target[name] = function (type, handler, options) {
            if (types.includes(type)) live[type][op === 'add' ? 'add' : 'delete'](handler);
            return original.call(this, type, handler, options);
          };
        }
      }
      const go = section => {
        history.replaceState(null, '', '#/settings/' + section);
        renderSettings();
      };
      go('about');
      const counts = () => Object.values(live).map(set => set.size);
      const first = counts();
      for (let i = 0; i < 20; i++) renderSettings();
      const about = counts();
      let requests = 0;
      window.fetch = async () => { requests++; return new Response('{}'); };
      for (let i = 0; i < 20; i++) {
        localStorage.setItem(STORAGE.mapProvider, i % 2 ? 'google' : 'amap');
        go('origin');
        document.getElementById('origin-add').click();
        await waitFor(() => document.querySelector('.origin-poi'));
        document.getElementById('origin-picker-drag').dispatchEvent(new PointerEvent('pointerdown'));
        if (i % 3 === 0) document.getElementById('origin-picker-back').click();
        if (i % 3 === 1) window.__redPandaSystemBack();
        if (i % 3 !== 2 && (!document.getElementById('origin-picker').hidden || markers.size)) {
          throw new Error('关闭选点时仍有地图资源');
        }
        go('about');
      }
      return [first, about, counts(), maps.length, maps.filter(map => map.destroyed).length,
        maps.reduce((sum, map) => sum + map.listeners.size, 0), markers.size, requests];
    });
    const none = [0, 0, 0, 0, 0];
    assert.deepEqual(actual, [none, none, none, 20, 10, 0, 0, 40]);
  });

  await t.test('切换地图与关闭后重开，迟到的定位、移动、搜索和选点响应不会替换新地址', async () => {
    const actual = await run(async () => {
      const locations = [], pending = [], calls = [];
      const { maps, markers } = window.installMaps(resolve => locations.push(resolve));
      window.fetch = async (url, init) => {
        const { provider, lat } = JSON.parse(init.body);
        const path = url.split('/').pop();
        calls.push([provider, path, lat]);
        if (provider === 'google') return new Promise(resolve => pending.push(resolve));
        return new Response(JSON.stringify({ address: '当前地址' }));
      };
      history.replaceState(null, '', '#/settings/origin');
      localStorage.setItem(STORAGE.mapProvider, 'amap');
      renderSettings();
      const add = document.getElementById('origin-add');
      const input = document.getElementById('origin-picker-query');
      const change = provider => document.querySelector('[data-map-provider="' + provider + '"]').click();
      const position = latitude => ({ coords: { latitude, longitude: 121 } });
      add.click();
      await waitFor(() => locations.length === 1);
      const oldMove = maps[0].listeners.get('moveend');
      change('google');
      await waitFor(() => locations.length === 2);
      locations[0](position(10));
      locations[1](position(20));
      await waitFor(() => pending.length === 2);
      input.value = '旧搜索';
      input.dispatchEvent(new Event('input'));
      await waitFor(() => pending.length === 3);
      change('amap');
      await waitFor(() => locations.length === 3);
      window.__redPandaSystemBack();
      add.click();
      await waitFor(() => locations.length === 4);
      locations[2](position(30));
      locations[3](position(40));
      await waitFor(() => document.querySelector('.origin-poi'));
      for (const resolve of pending) resolve(new Response('{"address":"旧中心","pois":[{"name":"旧结果"}]}'));
      oldMove();
      await new Promise(resolve => setTimeout(resolve, 400));
      const current = document.getElementById('origin-picker-pois').textContent;
      const selected = [current.includes('当前地址'), current.includes('旧'), document.getElementById('origin-picker-search-results').hidden,
        document.getElementById('origin-picker-confirm').disabled, markers.size];
      const timers = new Set();
      const schedule = window.setTimeout, cancel = window.clearTimeout;
      window.setTimeout = (...args) => {
        const id = schedule(...args);
        timers.add(id);
        return id;
      };
      window.clearTimeout = id => { timers.delete(id); cancel(id); };
      maps[3].listeners.get('moveend')();
      input.value = '取消搜索';
      input.dispatchEvent(new Event('input'));
      const queued = timers.size;
      window.__redPandaSystemBack();
      return [calls, selected, queued, timers.size, markers.size];
    });
    assert.deepEqual(actual, [[
      ['google', 'nearby', 20], ['google', 'reverse', 20], ['google', 'search', 31],
      ['amap', 'nearby', 40], ['amap', 'reverse', 40],
    ], [true, false, true, false, 1], 2, 0, 0]);
  });

  await t.test('重开面板不复用上次未完成的配置请求，成功的配置可继续复用', async () => {
    const actual = await run(async () => {
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      let release, calls = 0;
      window.fetch = async () => {
        if (++calls === 1) return new Promise(resolve => { release = resolve; });
        return new Response('{}');
      };
      const open = () => document.getElementById('origin-add').click();
      const failed = () => document.querySelector('#origin-picker-pois .form-error');
      open();
      await waitFor(() => release);
      window.__redPandaSystemBack();
      open();
      release(new Response('{"error":"旧配置失败"}', { status: 502 }));
      await waitFor(failed);
      const stale = failed().textContent.includes('旧配置失败');
      window.__redPandaSystemBack();
      open();
      await waitFor(failed);
      return [calls, stale];
    });
    assert.deepEqual(actual, [2, false]);
  });

  await t.test('离开后不再插入 SDK，取消加载会解绑脚本、回调和超时，旧回调不命中新页面', async () => {
    const actual = await run(async () => {
      const scripts = [], timers = new Set();
      const schedule = window.setTimeout, cancel = window.clearTimeout;
      window.setTimeout = (fn, ms, ...args) => {
        const id = schedule(fn, ms, ...args);
        if (ms === 15000) timers.add(id);
        return id;
      };
      window.clearTimeout = id => { timers.delete(id); cancel(id); };
      const append = document.head.appendChild;
      document.head.appendChild = function (node) {
        if (node.tagName !== 'SCRIPT') return append.call(this, node);
        const name = new URL(node.src).searchParams.get('callback');
        scripts.push({ node, name, ready: name ? window[name] : node.onload });
        return node;
      };
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      window.fetch = async () => {
        await gate;
        return new Response('{"googleKey":"fixture","amapKey":"fixture"}');
      };
      history.replaceState(null, '', '#/settings/origin');
      localStorage.setItem(STORAGE.mapProvider, 'google');
      const open = () => { renderSettings(); document.getElementById('origin-add').click(); };
      open();
      window.__redPandaSystemBack();
      release();
      await new Promise(resolve => setTimeout(resolve, 40));
      const afterClose = scripts.length;
      open();
      await waitFor(() => scripts.length === 1);
      document.querySelector('[data-map-provider="amap"]').click();
      await waitFor(() => scripts.length === 2);
      localStorage.setItem(STORAGE.mapProvider, 'google');
      open();
      await waitFor(() => scripts.length === 3);
      const before = document.getElementById('origin-picker-pois').textContent;
      scripts[0].ready();
      scripts[1].ready();
      await new Promise(resolve => setTimeout(resolve, 20));
      const unchanged = before === document.getElementById('origin-picker-pois').textContent;
      history.replaceState(null, '', '#/settings/about');
      renderSettings();
      return [afterClose, scripts[0].name !== scripts[2].name, unchanged, timers.size,
        scripts.every(({ node, name }) => !node.onload && !node.onerror && (!name || !(name in window)))];
    });
    assert.deepEqual(actual, [0, true, true, 0, true]);
  });

  await t.test('触摸确认兼容后续点击，离线只保存一次，常用地址可回填和删除', async () => {
    const actual = await run(async () => {
      window.installMaps();
      let requests = 0, writes = 0;
      window.fetch = async () => { requests++; return new Response('{"address":"保存地址"}'); };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (record, ...args) {
        if (this.name === 'settings' && record.id === 'profile' && record.usualOrigin) writes++;
        return put.call(this, record, ...args);
      };
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      document.getElementById('origin-add').click();
      await waitFor(() => document.querySelector('.origin-poi'));
      state.online = false;
      const confirm = document.getElementById('origin-picker-confirm');
      for (const type of ['touchend', 'pointerup', 'click']) {
        confirm.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      }
      await waitFor(() => document.querySelector('[data-origin-delete]'));
      const saved = [writes, state.user.usualOrigin.length, document.getElementById('origin-picker').hidden];
      planner.requestPlanAddress('depart', 'frequent');
      document.querySelector('[data-origin-select]').click();
      const chosen = planState.addressChoice.address.address;
      renderSettings();
      document.querySelector('[data-origin-delete]').click();
      await waitFor(() => !state.user.usualOrigin.length);
      return [saved, chosen, writes, requests];
    });
    assert.deepEqual(actual, [[1, 1, true], '保存地址', 2, 2]);
  });

  await t.test('聊天选点自动打开，地图绑定失败释放已建实例，重试成功只回填聊天', async () => {
    const actual = await run(async () => {
      const { maps, markers } = window.installMaps();
      const start = window.AMap.Map.prototype.on;
      window.AMap.Map.prototype.on = function (name, handler) {
        if (name === 'zoomend') throw new Error('binding failed');
        start.call(this, name, handler);
      };
      window.fetch = async () => new Response('{"address":"聊天选点"}');
      history.replaceState(null, '', '#/settings/origin');
      planner.requestPlanAddress('depart', 'new');
      await waitFor(() => document.querySelector('#origin-picker-pois .form-error'));
      const released = maps[0].destroyed && !maps[0].listeners.size;
      window.AMap.Map.prototype.on = start;
      document.querySelector('[data-map-provider="amap"]').click();
      await waitFor(() => document.querySelector('.origin-poi'));
      document.getElementById('origin-picker-confirm').click();
      return [released, maps[1].destroyed, markers.size, planState.addressChoice.address.address,
        planner.addressRequest, state.user.usualOrigin?.length || 0];
    });
    assert.deepEqual(actual, [true, true, 0, '聊天选点', null, 0]);
  });

  await t.test('Google Maps 引导桩恢复加载、定位失败仍拉中心地点、逆地理失败保底坐标且确认不重入', async () => {
    const actual = await run(async () => {
      class StubGoogleMap {
        addListener() { return { remove() {} }; }
        getCenter() { return { lat: () => 31.2, lng: () => 121.4 }; }
        setCenter() {}
        setZoom() {}
        setMapTypeId() {}
      }
      let imported = 0;
      window.google = {
        maps: {
          importLibrary: async () => {
            imported++;
            window.google.maps.Map = StubGoogleMap;
          },
        },
      };
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: { getCurrentPosition: (_ok, err) => err(new Error('denied')) },
      });
      localStorage.setItem(STORAGE.mapProvider, 'google');
      let saveCalls = 0;
      let releaseSave;
      const origSave = localRepository.saveOrigins;
      localRepository.saveOrigins = (origins, expected) => {
        saveCalls++;
        return new Promise((resolve, reject) => {
          releaseSave = () => origSave(origins, expected).then(resolve, reject);
        });
      };
      window.fetch = async url => {
        const path = new URL(url).pathname;
        if (path.endsWith('/nearby')) return new Response('{"pois":[{"id":"p1","name":"外滩","lat":31.2,"lng":121.4}]}');
        if (path.endsWith('/reverse')) return new Response('{"error":"fail"}', { status: 500 });
        return new Response('{"googleKey":"fixture"}');
      };
      history.replaceState(null, '', '#/settings/origin');
      renderSettings();
      document.getElementById('origin-add').click();
      await waitFor(() => document.querySelector('[data-poi-index="0"]'));
      const centerText = document.querySelector('[data-poi-index="0"] small')?.textContent;
      const confirm = document.getElementById('origin-picker-confirm');
      confirm.click();
      await waitFor(() => releaseSave);
      await new Promise(resolve => setTimeout(resolve, 460));
      confirm.click();
      releaseSave();
      await waitFor(() => document.getElementById('origin-picker').hidden);
      localRepository.saveOrigins = origSave;
      return [imported, centerText, saveCalls, state.user.usualOrigin.length, state.user.usualOrigin[0].address];
    });
    assert.deepEqual(actual, [1, '31.200000, 121.400000', 1, 1, '31.200000, 121.400000']);
  });
});
