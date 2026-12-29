import assert from 'node:assert/strict';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveStaticPath, serveFile } from '../src/static.js';
import { chrome, openBrowser } from '../test-support/browser.js';

const webDir = fileURLToPath(new URL('../../web/', import.meta.url));
const paintings = ['athens', 'louvre', 'neuschwanstein'];
const wide = paintings.map(name => '/app/paintings/' + name + '-wide.png');

const options = {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
};
const current = 'red-panda-shell-v91';
const previous = 'red-panda-shell-v90';

async function openSite(t, handle) {
  const { page, evaluate } = await openBrowser(t);
  const requests = [];
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    requests.push(req.url);
    handle(req, res, pathname, () => {
      if (pathname === '/api/health') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      const file = resolveStaticPath(pathname, { webDir });
      if (!file || !serveFile(req, res, file)) res.writeHead(404).end();
    });
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const waitFor = async expression => {
    for (let i = 0; i < 200; i++) {
      if (await evaluate(expression).catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for ' + expression);
  };
  const navigate = async path => {
    const url = origin + path;
    const { errorText } = await page('Page.navigate', { url });
    assert.equal(errorText, undefined);
    await waitFor(`location.href.split('#')[0] === ${JSON.stringify(url)} && document.readyState === 'complete'`);
  };
  const ready = () => evaluate(`navigator.serviceWorker.ready.then(async () => {
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
    return true;
  })`);
  return { evaluate, requests, origin, navigate, ready, waitFor };
}

test('真实 Service Worker 安装、离线回退与联网恢复', options, async (t) => {
  let mode = 'online';
  const site = await openSite(t, (req, res, pathname, serve) => {
    if (mode === 'offline') return req.socket.destroy();
    if (mode === 'unavailable') return res.writeHead(503).end('unavailable');
    if (req.url === '/app/styles.css?slow') return; // Wait for the worker's network deadline.
    const broken = mode === 'broken' && req.url === '/app/styles.css';
    if (broken || req.url === '/app/styles.css?stalled') {
      res.writeHead(200, { 'Content-Type': 'text/css', 'Content-Length': 1024 });
      res.write('/*partial*/');
      if (broken) setTimeout(() => req.socket.destroy(), 50);
      return;
    }
    if (req.url === '/app/styles.css?fresh') {
      // Cache.put rejects Vary: *, even when the network body is complete.
      return res.writeHead(203, { 'Content-Type': 'text/css', Vary: '*', ETag: '"fresh"' }).end('/*fresh*/');
    }
    if (req.url === '/app/styles.css?missing') return res.writeHead(404).end();
    if (pathname === '/app/setup') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>setup</title>');
    serve();
  });
  const { evaluate, requests, origin, navigate, ready, waitFor } = site;
  const get = path => evaluate(`fetch(${JSON.stringify(path)}, { cache: 'reload' }).then(async r =>
    [r.status, r.headers.get('content-type')?.split(';')[0], (await r.arrayBuffer()).byteLength]
  ).catch(() => null)`);
  const photos = (paths = wide) => Promise.all(paths.map(get));
  const expected = (ext, mime) => paintings.map(name =>
    [200, mime, statSync(join(webDir, 'paintings', name + ext)).size]);

  await navigate('/app/setup');
  await evaluate(`(async () => {
    await caches.open('red-panda-shell-v89');
    const other = await caches.open('unrelated');
    await other.put('/app/paintings/athens-wide.png', new Response('unrelated'));
  })()`);
  await navigate('/app/');
  await ready();
  const names = (await evaluate('caches.keys()')).sort();
  assert.deepEqual(names, [current, 'unrelated']);
  const paths = `caches.open('${names[0]}').then(async cache =>
    (await cache.keys()).map(request => new URL(request.url).pathname))`;
  const installed = await evaluate(paths);
  assert.deepEqual(installed.filter(path => path.endsWith('.jpg')).sort(), paintings.map(name => '/app/paintings/' + name + '.jpg'));
  assert.equal(requests.some(path => wide.includes(path)), false);
  assert.equal((await get('/api/health'))[0], 200);
  assert.equal((await get('/app/sw.js'))[0], 200);

  mode = 'offline';
  const small = expected('.jpg', 'image/jpeg');
  assert.deepEqual(await photos(), small);
  assert.deepEqual(await get(wide[0] + '?version=2'), small[0]);
  assert.equal(await get('/app/other/athens-wide.png'), null);
  assert.equal(await get('/api/health'), null);
  assert.equal(await get('/app/sw.js'), null);
  assert.equal((await evaluate(paths)).some(path => wide.includes(path)), false);

  mode = 'online';
  requests.length = 0;
  const large = expected('-wide.png', 'image/png');
  const versioned = [wide[0] + '?version=1', ...wide.slice(1)];
  assert.deepEqual(await photos(versioned), large);
  assert.deepEqual(requests.filter(path => path.includes('-wide.png')).sort(), versioned);
  await waitFor(`${paths}.then(paths => paths.filter(path => path.endsWith('-wide.png')).length === 3)`);
  mode = 'offline';
  assert.deepEqual(await photos(), large);
  assert.deepEqual(await get(wide[0] + '?version=2'), large[0]);
  const running = "document.getElementById('app')?.childElementCount > 0 && !!window.RedPandaStorage";
  await navigate('/app/?offline');
  assert.equal(await evaluate(running), true);

  mode = 'unavailable';
  await navigate('/app/uncached');
  assert.equal(await evaluate(running), true);
  assert.equal((await get('/api/health'))[0], 503);
  assert.equal((await get('/app/other/athens-wide.png'))[0], 503);
  const css = [200, 'text/css', statSync(join(webDir, 'styles.css')).size];
  assert.deepEqual(await get('/app/styles.css'), css);
  mode = 'online';
  assert.equal((await get('/app/styles.css?missing'))[0], 404);
  const fresh = await evaluate(`fetch('/app/styles.css?fresh').then(async r =>
    [r.status, r.url, r.headers.get('etag'), await r.text()])`);
  assert.deepEqual(fresh, [203, origin + '/app/styles.css?fresh', '"fresh"', '/*fresh*/']);
  mode = 'broken';
  requests.length = 0;
  const faults = ['/app/styles.css?slow', '/app/styles.css', '/app/styles.css?stalled'];
  assert.deepEqual(await Promise.all(faults.map(get)), [css, css, css]);
  for (const path of faults) assert.equal(requests.filter(url => url === path).length, 1);
  const cached = await evaluate(`caches.open('${names[0]}').then(async cache =>
    (await cache.keys()).filter(req => req.url.includes('styles.css')).map(req => req.url))`);
  assert.deepEqual(cached, [origin + '/app/styles.css']);
  mode = 'offline';
  assert.deepEqual(await get('/app/styles.css'), css);
});

// Only the v90 behavior relevant to upgrades: successful responses replace
// entries one by one, and a navigation can therefore cache a newer index
// before the new worker has installed. No checkout or old build is needed.
const legacyWorker = `
  self.addEventListener('install', event => event.waitUntil((async () => {
    const cache = await caches.open('${previous}');
    await cache.addAll(['./', './index.html', './js/storage.js', './js/sw-register.js', './app.js']);
    await self.skipWaiting();
  })()));
  self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', event => {
    const { request } = event;
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/app/') || url.pathname === '/app/sw.js') return;
    event.respondWith((async () => {
      const cache = await caches.open('${previous}');
      try {
        const response = await fetch(request);
        if (response.status >= 500) return await cache.match(request) || response;
        if (response.ok) {
          // Like v90, a complete response may run even when Cache.put rejects.
          try { await cache.put(request, response.clone()); }
          catch { await response.clone().blob(); }
        }
        return response;
      } catch {
        return await cache.match(request) || await cache.match(url.pathname) || Response.error();
      }
    })());
  });
`;
const legacyHtml = '<div id="app"></div><script src="js/storage.js"></script>' +
  '<script src="js/sw-register.js"></script><script src="app.js"></script>';
const legacyFiles = {
  '/app/': legacyHtml,
  '/app/index.html': legacyHtml,
  '/app/sw.js': legacyWorker,
  '/app/js/storage.js': 'window.RedPandaStorage = { createLocalStorage: () => ({ localDataApi() {} }) };',
  '/app/js/sw-register.js': "window.legacyRegistration = true; navigator.serviceWorker.register('./sw.js').catch(() => {});",
  '/app/app.js': `
    window.legacyStarts = (window.legacyStarts || 0) + 1;
    window.__redPandaSystemBack = () => false;
    document.getElementById('app').textContent = 'v90 ready';
  `,
};

async function checkUpgrade(t, faults) {
  let phase = 'legacy';
  const modulePath = '/app/js/api.js';
  const site = await openSite(t, (req, res, pathname, serve) => {
    if (phase === 'legacy' && legacyFiles[req.url]) {
      return res.writeHead(200, {
        'Content-Type': pathname.endsWith('.js') ? 'text/javascript' : 'text/html',
        'Cache-Control': 'no-store',
      }).end(legacyFiles[req.url]);
    }
    if (phase === 'offline') return req.socket.destroy();
    if (phase === 'entry' && req.url === '/app/app.js?v=91') return res.writeHead(404).end();
    if (phase === 'old-html' && ['/app/', '/app/js/storage.js'].includes(pathname)) return res.writeHead(503).end();
    if (phase === 'disconnect' && [modulePath, '/app/app.js'].includes(pathname)) return req.socket.destroy();
    if (phase === 'stale' && ['/app/js/storage.js', '/app/js/sw-register.js'].includes(pathname)) {
      return res.writeHead(503).end();
    }
    if (pathname === modulePath) {
      if (phase === 'missing') return res.writeHead(404).end();
      if (phase === 'interrupted') {
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': 1024 });
        res.write('/*partial*/');
        return setTimeout(() => req.socket.destroy(), 40);
      }
    }
    serve();
  });
  const { evaluate, requests, navigate, ready, waitFor } = site;
  const oldRunning = "document.getElementById('app')?.textContent === 'v90 ready'";
  const update = () => evaluate(`(async () => {
    const registration = await navigator.serviceWorker.ready;
    const found = new Promise(resolve => {
      registration.addEventListener('updatefound', () => resolve(registration.installing), { once: true });
    });
    await registration.update();
    const worker = registration.installing || await found;
    return new Promise(resolve => {
      const check = () => {
        if (worker.state === 'redundant' || worker.state === 'activated') resolve(worker.state);
      };
      worker.addEventListener('statechange', check);
      check();
    });
  })()`);

  await navigate('/app/index.html');
  await ready();
  assert.equal(await evaluate(oldRunning), true);
  for (const fault of faults) {
    phase = fault;
    requests.length = 0;
    if (fault !== 'interrupted') {
      // A real navigation through the old worker has already cached the
      // split index before the browser discovers that a module is missing.
      await navigate('/app/');
      await waitFor(oldRunning);
      if (fault === 'old-html') {
        assert.ok(requests.includes('/app/app.js') && requests.includes('/app/js/storage.js'));
        assert.equal(await evaluate(`(async () => {
          const entry = await caches.match('./app.js', { cacheName: '${previous}' });
          return (await entry.text()).includes('window.legacyStarts');
        })()`), true, '新脚本不覆盖旧版入口');
      } else {
        assert.ok(requests.includes('/app/app.js?v=91'));
        assert.equal(await evaluate(`!!document.querySelector('script[src="app.js?v=91"]')`), true);
      }
      if (fault === 'stale') {
        assert.ok(requests.includes('/app/js/storage.js') && requests.includes('/app/js/sw-register.js'));
        assert.equal(await evaluate('window.legacyRegistration'), true);
        assert.equal(await evaluate('window.RedPanda.loadFailed'), true);
        assert.equal(await evaluate('typeof RedPandaStorage.createLocalStorage({}).listJourneys'), 'undefined');
      }
    }
    assert.equal(await update(), 'redundant');
    // A failed first resource can abort cache.addAll before it dispatches
    // the module requests. Count both the navigation and the install attempt.
    if (fault === 'old-html') assert.ok(requests.filter(path => path === '/app/').length >= 2);
    else assert.ok(requests.includes(modulePath));
    assert.equal(await evaluate(`caches.has('${previous}')`), true);
    // If both the module and versioned entry failed, v90 itself already
    // served its unversioned app.js. The fallback must not start it twice.
    assert.equal(await evaluate('window.legacyStarts'), 1, fault);
    phase = 'offline';
    await navigate('/app/?retry=' + fault);
    await waitFor(oldRunning);
    assert.equal(await evaluate('window.legacyStarts'), 1, fault);
  }

  phase = 'online';
  assert.equal(await update(), 'activated');
  assert.deepEqual(await evaluate('caches.keys()'), [current]);
  // A subsequent broken deployment must not replace any installed JS.
  phase = 'missing';
  requests.length = 0;
  await navigate('/app/');
  await waitFor("!!document.querySelector('#app .screen')");
  assert.equal(requests.includes(modulePath), false);
  assert.equal(requests.includes('/app/app.js?v=91'), false);
  phase = 'offline';
  await navigate('/app/?installed');
  await waitFor("!!document.querySelector('#app .screen')");
  assert.equal(await evaluate(`(async () => {
    const cache = await caches.open('${current}');
    const scripts = Array.from(document.scripts).filter(script => script.src);
    return (await Promise.all(scripts.map(script => cache.match(script.src)))).every(Boolean);
  })()`), true);
}

test('v90 更新断流或缺少模块时仍能离线重开，v91 安装完整后才切换', options,
  t => checkUpgrade(t, ['interrupted', 'disconnect', 'missing']));

test('仅版本化入口返回 404 时，旧版仍可启动且恢复联网后能升级', options,
  t => checkUpgrade(t, ['entry']));

test('存储和注册脚本返回 503，旧 Worker 返回 200 旧脚本时只启动一次', options,
  t => checkUpgrade(t, ['stale']));

test('首页和存储脚本同时返回 503 时，旧 HTML 仍能用原入口启动及离线重开', options,
  t => checkUpgrade(t, ['old-html']));
