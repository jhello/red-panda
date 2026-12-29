// Run against one or more web/ trees. Alternate their order to distribute
// browser warmup and background load. No test hooks in the app are needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chrome, measureRenderer, openBrowser } from './browser.js';
import { resolveStaticPath, serveFile } from '../src/static.js';

assert.ok(chrome, 'Set CHROME_BIN to a Chrome or Chromium executable');

async function seed() {
  localStorage.setItem('red-panda.token', 'fixture');
  localStorage.setItem('red-panda.user', JSON.stringify({ id: 17 }));
  localStorage.setItem('red-panda.lang', 'zh');
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('red-panda-local-v1-u17', 1);
    open.onupgradeneeded = () => {
      for (const name of ['journeys', 'memories', 'settings']) open.result.createObjectStore(name, { keyPath: 'id' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const image = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
  const tx = db.transaction(['journeys', 'memories'], 'readwrite');
  for (const id of [1, 2]) tx.objectStore('journeys').add({ id, name: '旅程 ' + id, depart_time: '2026-06-01T12:00' });
  for (let i = 0; i < 1000; i++) {
    const media = Array.from({ length: 3 }, (_, n) => ({
      id: i * 3 + n + 1, kind: 'image', blob: new Blob([image], { type: 'image/png' }),
    }));
    tx.objectStore('memories').add({ id: i + 1, journeyId: i ? 2 : 1, note: '第 ' + i + ' 条', media });
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

function instrument() {
  const active = new Set();
  let calls;
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = blob => {
    const url = create(blob);
    active.add(url);
    calls.created++;
    return url;
  };
  URL.revokeObjectURL = url => { active.delete(url); revoke(url); };
  let firstRead;
  for (const method of ['getAll', 'get', 'getKey', 'getAllKeys', 'openCursor', 'openKeyCursor', 'count']) {
    const read = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      const key = this.name + '.' + method;
      calls[key] = (calls[key] || 0) + 1;
      const start = performance.now();
      const request = read.apply(this, args);
      if (this.name === 'memories') {
        firstRead ??= start;
        request.addEventListener('success', () => {
          calls.memoryReadMs = performance.now() - firstRead;
        }, { once: true });
      }
      return request;
    };
  }
  window.measureList = start => {
    calls = { created: 0 };
    firstRead = undefined;
    const result = new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        const images = [...document.querySelectorAll('#memory-list img')];
        if (images.length !== 6) return;
        observer.disconnect();
        const domMs = performance.now() - start;
        // A lazy image can still have no current request at mutation time.
        Promise.all(images.map(async image => {
          if (!image.complete) await new Promise((loaded, failed) => {
            image.onload = loaded;
            image.onerror = () => failed(new Error('Thumbnail failed to load'));
          });
          await image.decode();
          if (!image.isConnected || !image.naturalWidth || !active.has(image.src)) {
            throw new Error('Thumbnail was detached or revoked');
          }
        })).then(() => {
          resolve({ domMs, decodedMs: performance.now() - start, active: active.size, ...calls });
        }, reject);
      });
      observer.observe(document, { subtree: true, childList: true });
    });
    if (start) document.querySelector('[data-nav-name="memories"]').click();
    return result;
  };
  window.coldList = window.measureList(0);
}

async function trial(webDir) {
  let close;
  let apiCalls = 0, appCalls = 0;
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/seed') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Fixture</title>');
    if (pathname.startsWith('/api/')) {
      apiCalls++;
      return res.writeHead(503).end();
    }
    if (pathname.startsWith('/app/')) appCalls++;
    const file = resolveStaticPath(pathname, { webDir });
    if (!file || !serveFile(req, res, file)) res.writeHead(404).end();
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { browser, page, evaluate } = await openBrowser({ after: fn => { close = fn; } }, webDir);
    await page('Page.enable');
    await page('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, mobile: true, deviceScaleFactor: 1 });
    await page('Page.navigate', { url: origin + '/seed' });
    await evaluate('(' + seed.toString() + ')()');
    await page('Page.addScriptToEvaluateOnNewDocument', { source: '(' + instrument.toString() + ')()' });
    const cold = await measureRenderer(browser, page, async () => {
      await page('Page.navigate', { url: origin + '/app/#/memories' });
      return evaluate('window.coldList');
    });
    assert.ok(cold.decodedMs > 0);
    // Count the full first installation, even when it finishes after the
    // photos become visible. The time and RSS samples end at decode.
    await evaluate('navigator.serviceWorker.ready.then(() => true)');
    cold.apiCalls = apiCalls;
    cold.appCalls = appCalls;
    apiCalls = appCalls = 0;
    await evaluate('document.querySelector(\'[data-nav-name="discover"]\').click()');
    assert.equal(await evaluate('!!document.querySelector("#memory-list")'), false);
    const repeat = await measureRenderer(browser, page, () => evaluate('measureList(performance.now())'));
    repeat.apiCalls = apiCalls;
    repeat.appCalls = appCalls;
    assert.ok(repeat.decodedMs > 0);
    return { cold, repeat };
  } finally {
    await close?.();
    server.close();
    server.closeAllConnections();
  }
}

const versions = process.argv.slice(2);
if (!versions.length) versions.push(fileURLToPath(new URL('../../web/', import.meta.url)));
for (let round = 1; round <= 5; round++) {
  for (const webDir of versions) console.log(JSON.stringify({ webDir, round, ...await trial(resolve(webDir)) }));
  versions.reverse();
}
