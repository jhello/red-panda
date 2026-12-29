import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', '..', 'web', 'connection.js'), 'utf8');

// Load the browser script into a sandbox with a fake global.
function loadModule(overrides = {}) {
  const module = { exports: {} };
  const sandbox = {
    module,
    exports: module.exports,
    globalThis: undefined,
    AbortSignal: globalThis.AbortSignal,
    setTimeout,
    clearTimeout,
    fetch: undefined,
    ...overrides,
  };
  sandbox.globalThis = sandbox;
  // eslint-disable-next-line no-new-func
  const run = new Function('module', 'exports', 'globalThis', SOURCE);
  run(module, module.exports, sandbox);
  return module.exports;
}

const { createConnectionManager, MIN_DELAY_MS, MAX_DELAY_MS, STALE_MS } = loadModule();

function jsonResponse(body, ok = true) {
  return {
    ok,
    json: async () => body,
  };
}

test('旧 WebView 没有 AbortSignal.timeout 时仍能连接，超时会中断请求并释放定时器', async () => {
  const active = new Set();
  const legacy = loadModule({
    AbortSignal: {},
    setTimeout(fn, ms) {
      const timer = setTimeout(fn, ms);
      active.add(timer);
      return timer;
    },
    clearTimeout(timer) {
      active.delete(timer);
      clearTimeout(timer);
    },
  });
  const manager = legacy.createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async (_url, init) => jsonResponse({ ok: !init.signal.aborted }),
  });
  assert.equal(await manager.probe(), true);
  assert.equal(active.size, 0);
  const slow = (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
  });
  await assert.rejects(legacy.fetchWithTimeout(slow, '/api/me', {}, 5), { name: 'TimeoutError' });
  await assert.rejects(legacy.fetchWithTimeout(async () => { throw new TypeError('network'); }, '/api/me', {}, 5), TypeError);
  assert.equal(active.size, 0);
});

test('旧 WebView 收到健康检查响应头后继续计时，正文中断后能再次探测', async () => {
  let deadline;
  const legacy = loadModule({
    AbortSignal: {},
    setTimeout(fn) { deadline = fn; return fn; },
    clearTimeout(fn) { assert.equal(fn, deadline); deadline = null; },
  });
  let reading;
  const started = new Promise(resolve => { reading = resolve; });
  let slow = true;
  const manager = legacy.createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async (_url, { signal }) => {
      if (!slow) return jsonResponse({ ok: true });
      return {
        ok: true,
        json: () => new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
          reading();
        }),
      };
    },
  });
  const probe = manager.probe();
  await started;
  assert.equal(typeof deadline, 'function');
  deadline();
  assert.equal(await probe, false);
  assert.equal(deadline, null);
  slow = false;
  assert.equal(await manager.probe(), true);
  assert.equal(deadline, null);
});

test('探测服务器：健康检查通过才算在线', async () => {
  const calls = [];
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async (url) => {
      calls.push(url);
      return jsonResponse({ ok: true });
    },
  });
  assert.equal(await manager.probe(), true);
  assert.deepEqual(calls, ['http://server.test/api/health']);
});

test('探测服务器：500 响应算离线', async () => {
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => jsonResponse({ error: 'boom' }, false),
  });
  assert.equal(await manager.probe(), false);
});

test('探测服务器：网络异常算离线，不会抛错', async () => {
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(await manager.probe(), false);
});

test('探测服务器：没有配置地址时直接算离线', async () => {
  let called = false;
  const manager = createConnectionManager({
    getServer: () => '',
    fetch: async () => {
      called = true;
      return jsonResponse({ ok: true });
    },
  });
  assert.equal(await manager.probe(), false);
  assert.equal(called, false);
});

test('状态变化只在离线与在线之间来回时通知', async () => {
  const events = [];
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => jsonResponse({ ok: true }),
    onStatus: (alive, previous) => events.push([previous, alive]),
  });
  manager.setStatus(false);
  manager.setStatus(false);
  manager.setStatus(true);
  manager.setStatus(true);
  assert.deepEqual(events, [
    [null, false],
    [false, true],
  ]);
  assert.equal(manager.online, true);
});

test('离线时在线功能立即失败，不等待网络超时', async () => {
  let probes = 0;
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => {
      probes += 1;
      return jsonResponse({ ok: true });
    },
  });
  manager.setStatus(false);
  assert.equal(await manager.ensure(), false);
  // 已知离线时不再发探测请求，直接失败返回。
  assert.equal(probes, 0);
});

test('状态未知时先探测一次再决定', async () => {
  let probes = 0;
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => {
      probes += 1;
      return jsonResponse({ ok: true });
    },
  });
  assert.equal(await manager.ensure(), true);
  assert.equal(probes, 1);
  assert.equal(manager.online, true);
});

test('已在线时在线功能直接放行', async () => {
  let probes = 0;
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => {
      probes += 1;
      return jsonResponse({ ok: true });
    },
  });
  manager.setStatus(true);
  assert.equal(await manager.ensure(), true);
  assert.equal(probes, 0);
});

test('很久没确认过状态时会重新探测，避免服务器中途挂掉还在干等', async () => {
  let probes = 0;
  let clock = 1_000_000;
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => {
      probes += 1;
      return jsonResponse({ ok: true });
    },
    now: () => clock,
  });
  manager.setStatus(true);
  // 刚确认过：直接放行。
  assert.equal(await manager.ensure(), true);
  assert.equal(probes, 0);
  // 时间过去、状态过期：重新探测一次。
  clock += STALE_MS + 1;
  assert.equal(await manager.ensure(), true);
  assert.equal(probes, 1);
});

test('重新连接成功后会回调，把在线功能带回来', async () => {
  let alive = false;
  let reconnected = 0;
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => jsonResponse({ ok: alive }),
    onReconnect: async () => {
      reconnected += 1;
    },
  });
  manager.setStatus(false);
  alive = true;
  assert.equal(await manager.retry(), true);
  assert.equal(reconnected, 1);
  assert.equal(manager.online, true);
});

test('重新连接失败时保持离线', async () => {
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => jsonResponse({ ok: false }, false),
  });
  manager.setStatus(false);
  assert.equal(await manager.retry(), false);
  assert.equal(manager.online, false);
});

test('定时重连、前台重试和会话恢复期间的重试共用一次探测和一次恢复', async () => {
  let scheduled;
  const { createConnectionManager } = loadModule({
    setTimeout(fn) { scheduled = fn; return fn; },
  });
  let probes = 0;
  let reconnects = 0;
  let startSync;
  let finishSync;
  const started = new Promise(resolve => { startSync = resolve; });
  const synchronized = new Promise(resolve => { finishSync = resolve; });
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => {
      probes++;
      return jsonResponse({ ok: true });
    },
    onReconnect: async () => {
      reconnects++;
      startSync();
      await synchronized;
    },
  });
  manager.setStatus(false);
  manager.schedule();
  const background = scheduled();
  const foreground = manager.retry();
  await started;
  const duringSync = manager.retry();
  finishSync();
  assert.deepEqual(await Promise.all([background, foreground, duringSync]), [true, true, true]);
  assert.equal(probes, 1);
  assert.equal(reconnects, 1);
  assert.equal(manager.online, true);
  assert.equal(await manager.retry(), true);
  assert.equal(reconnects, 1, '已经在线时不重复恢复会话');
});

test('会话恢复中再次断网，已触发的定时器不能吞掉下一轮重试', async () => {
  let timer;
  const { createConnectionManager } = loadModule({
    setTimeout(fn, ms) {
      assert.equal(timer, undefined);
      assert.equal(ms, MIN_DELAY_MS);
      timer = fn;
      return fn;
    },
    clearTimeout() { timer = undefined; },
  });
  const fire = () => {
    const fn = timer;
    timer = undefined;
    return fn();
  };
  let syncs = 0;
  let joined;
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => jsonResponse({ ok: true }),
    onReconnect: () => {
      if (++syncs !== 1) return;
      manager.setStatus(false);
      manager.schedule();
      joined = fire();
    },
  });
  manager.setStatus(false);
  assert.equal(await manager.retry(), false);
  assert.equal(await joined, false);
  assert.equal(manager.online, false);
  assert.equal(typeof timer, 'function');
  assert.equal(await fire(), true);
  assert.equal(syncs, 2);
  assert.equal(manager.online, true);
  assert.equal(timer, undefined);
});

test('退避延迟在上限内翻倍，前台恢复后取消旧定时器并重置延迟', async () => {
  let timer;
  let alive = false;
  const { createConnectionManager } = loadModule({
    setTimeout(fn, ms) {
      assert.equal(timer, undefined, '只允许一个重试定时器');
      timer = { fn, ms };
      return timer;
    },
    clearTimeout(handle) {
      assert.equal(handle, timer);
      timer = undefined;
    },
  });
  const manager = createConnectionManager({
    getServer: () => 'http://server.test',
    fetch: async () => jsonResponse({ ok: alive }, alive),
  });
  manager.setStatus(false);
  assert.equal(manager.delay, MIN_DELAY_MS);
  manager.schedule();
  assert.equal(manager.delay, MIN_DELAY_MS);
  assert.ok(MAX_DELAY_MS > MIN_DELAY_MS);
  for (const ms of [MIN_DELAY_MS, MIN_DELAY_MS * 2, MIN_DELAY_MS * 4, MAX_DELAY_MS, MAX_DELAY_MS]) {
    assert.equal(timer.ms, ms);
    const { fn } = timer;
    timer = undefined;
    assert.equal(await fn(), false);
  }
  alive = true;
  assert.equal(await manager.retry(), true);
  assert.equal(manager.delay, MIN_DELAY_MS);
  assert.equal(timer, undefined);
});
