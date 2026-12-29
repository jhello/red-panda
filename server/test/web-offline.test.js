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

test('真实 Service Worker 安装、离线回退与联网恢复', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async (t) => {
  const { page, evaluate } = await openBrowser(t);
  let mode = 'online';
  const requests = [];
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    requests.push(req.url);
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
    if (pathname === '/api/health') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    const file = resolveStaticPath(pathname, { webDir });
    if (!file || !serveFile(req, res, file)) res.writeHead(404).end();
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
  await evaluate(`navigator.serviceWorker.ready.then(async () => {
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
    return true;
  })`);
  const names = (await evaluate('caches.keys()')).sort();
  assert.deepEqual(names, ['red-panda-shell-v90', 'unrelated']);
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
