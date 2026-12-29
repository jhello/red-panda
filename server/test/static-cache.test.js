import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveStaticPath, serveFile } from '../src/static.js';

test('静态文件按 ETag 和修改时间重新验证，HEAD 与 sw.js 保留原有策略', async (t) => {
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-panda-cache-'));
  const file = path.join(webDir, 'app.js');
  const sw = fileURLToPath(new URL('../../web/sw.js', import.meta.url));
  const server = http.createServer((req, res) => {
    const target = req.url === '/app/sw.js' ? sw : resolveStaticPath(req.url, { webDir });
    if (!target || !serveFile(req, res, target)) res.writeHead(404).end();
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(webDir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/app/';
  const get = (headers, method = 'GET') => fetch(base + 'app.js', { headers, method });
  fs.writeFileSync(file, 'version A');
  fs.utimesSync(file, 1700000000, 1700000000.1);
  const first = await get();
  assert.equal(first.status, 200);
  assert.equal(await first.text(), 'version A');
  const tag = first.headers.get('etag');
  const date = first.headers.get('last-modified');
  assert.ok(tag);
  assert.equal(date, new Date(1700000000000).toUTCString());
  assert.equal(first.headers.get('cache-control'), 'no-cache');

  const head = await get({}, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '9');
  assert.equal(head.headers.get('etag'), tag);
  assert.equal(await head.text(), '');
  for (const headers of [
    { 'If-None-Match': tag },
    { 'If-None-Match': '"other", ' + tag.replace(/^W\//, '') },
    { 'If-None-Match': '*' },
    { 'If-Modified-Since': date },
  ]) {
    const hit = await get(headers);
    assert.equal(hit.status, 304);
    assert.equal(hit.headers.get('etag'), tag);
    assert.equal(hit.headers.get('cache-control'), 'no-cache');
    assert.equal(await hit.text(), '');
  }
  assert.equal((await get({ 'If-None-Match': tag }, 'HEAD')).status, 304);
  for (const value of ['invalid', '2099', '2099-01-01', 'Tue, 31 Feb 2099 00:00:00 GMT', date + ', ' + date]) {
    const invalid = await get({ 'If-Modified-Since': value });
    assert.equal(invalid.status, 200, value);
    assert.equal(await invalid.text(), 'version A');
  }
  for (const value of ['Tuesday, 14-Nov-23 22:13:20 GMT', 'Tue Nov 14 22:13:20 2023']) {
    assert.equal((await get({ 'If-Modified-Since': value }, 'HEAD')).status, 304, value);
  }

  // Same byte length and same HTTP date. The newer tag must win.
  fs.writeFileSync(file, 'version B');
  fs.utimesSync(file, 1700000000, 1700000000.8);
  const updated = await get({ 'If-None-Match': tag, 'If-Modified-Since': date });
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.get('etag'), tag);
  assert.equal(updated.headers.get('last-modified'), date);
  assert.equal(await updated.text(), 'version B');

  const worker = await fetch(base + 'sw.js', { headers: { 'If-None-Match': '*' } });
  assert.equal(worker.status, 200);
  assert.equal(worker.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
  assert.equal(worker.headers.get('service-worker-allowed'), '/app/');
  assert.equal(await worker.text(), fs.readFileSync(sw, 'utf8'));
});
