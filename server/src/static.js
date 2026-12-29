import fs from 'node:fs';
import path from 'node:path';

import { sendJson } from './http-utils.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function safeJoin(baseDir, relativePath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    return null;
  }
  const resolved = path.resolve(baseDir, `.${path.sep}${decoded}`);
  const base = path.resolve(baseDir);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) return null;
  return resolved;
}

// HTTP also accepts the two legacy date forms. Date.parse alone would
// treat bare years or ISO dates as valid validators and return a false 304.
function httpDate(value) {
  const old = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d\d)-(\w{3})-(\d\d) (\d\d:\d\d:\d\d) GMT$/.exec(value);
  const ascii = /^(\w{3}) (\w{3}) ([ \d]\d) (\d\d:\d\d:\d\d) (\d{4})$/.exec(value);
  if (old) {
    const limit = new Date().getUTCFullYear() + 50;
    const year = limit - ((limit - Number(old[4])) % 100);
    value = `${old[1].slice(0, 3)}, ${old[2]} ${old[3]} ${year} ${old[5]} GMT`;
  } else if (ascii) {
    value = `${ascii[1]}, ${ascii[3].replace(' ', '0')} ${ascii[2]} ${ascii[5]} ${ascii[4]} GMT`;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toUTCString() === value ? ms : NaN;
}

function notModified(req, tag, modified) {
  const candidates = req.headers['if-none-match'];
  if (candidates !== undefined) {
    // GET and HEAD use weak comparison. An ETag takes priority over the
    // second-resolution date, including when both headers are present.
    return candidates.trim() === '*' ||
      candidates.split(',').some((value) => value.trim().replace(/^W\//, '') === tag);
  }
  const since = req.headers['if-modified-since'];
  return since && Math.floor(modified / 1000) * 1000 <= httpDate(since);
}

export function serveFile(req, res, filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const isServiceWorker = path.basename(filePath) === 'sw.js';
  const headers = {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': isServiceWorker ? 'no-cache, no-store, must-revalidate' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
  // A v90 document still requests the old, unversioned entry. Its worker
  // overwrites that Cache API key on every successful network response.
  // Prevent the replacement until v91 has installed all its split scripts.
  // The worker forwards a classic script as a no-cors fetch. The original
  // installation's cache.addAll() uses CORS, as do normal API requests.
  if (req.url === '/app/app.js' && req.headers['sec-fetch-mode'] === 'no-cors' &&
      req.headers['sec-fetch-dest'] === 'empty') {
    headers.Vary = '*';
  }
  if (isServiceWorker) {
    headers['Service-Worker-Allowed'] = '/app/';
  } else {
    // Revalidate without reading large images. ctime also changes when a
    // deployment replaces a file while preserving its size and mtime.
    const tag = `"${stat.size}-${stat.mtimeMs}-${stat.ctimeMs}"`;
    headers.ETag = 'W/' + tag;
    headers['Last-Modified'] = stat.mtime.toUTCString();
    if (notModified(req, tag, stat.mtimeMs)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
  }

  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
  } else {
    fs.createReadStream(filePath).pipe(res);
  }
  return true;
}

export function notFound(req, res) {
  if (req.url?.startsWith('/api/')) {
    sendJson(res, 404, { error: '接口不存在', code: 'not_found' });
    return;
  }
  const body = Buffer.from(
    '<!doctype html><meta charset="utf-8"><title>404</title>' +
      '<style>body{font-family:system-ui;background:#f7f2e8;color:#22282b;display:grid;place-items:center;height:100vh;margin:0}' +
      'div{text-align:center}h1{font-size:64px;margin:0;color:#a83a2c}p{color:#6b7375}</style>' +
      '<div><h1>404</h1><p>这一页山海尚未写成。</p><p><a href="/">返回控制台</a> · <a href="/app/">打开应用</a></p></div>',
  );
  res.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

export function resolveStaticPath(pathname, config) {
  if (pathname === '/' || pathname === '/dashboard' || pathname === '/dashboard/') {
    return path.join(config.dashboardDir, 'index.html');
  }
  if (pathname.startsWith('/dashboard/')) {
    return safeJoin(config.dashboardDir, pathname.slice('/dashboard/'.length));
  }
  if (pathname === '/app/') {
    return path.join(config.webDir, 'index.html');
  }
  if (pathname.startsWith('/app/')) {
    return safeJoin(config.webDir, pathname.slice('/app/'.length));
  }
  if (pathname === '/favicon.ico') {
    return path.join(config.webDir, 'icon-192.png');
  }
  return null;
}
