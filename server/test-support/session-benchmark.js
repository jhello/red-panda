// Usage: node server/test-support/session-benchmark.js [other-checkout/server]
// Run the real /api/me dispatcher on a new disk database, without HTTP I/O.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const server = process.argv[2] || fileURLToPath(new URL('../', import.meta.url));
const { createApp } = await import(pathToFileURL(path.resolve(server, 'src/app.js')));
const { hashToken, newSessionToken } = await import(pathToFileURL(path.resolve(server, 'src/auth.js')));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-panda-session-'));
const dbPath = path.join(dataDir, 'sessions.db');
const start = Date.now() - 60000;
const log = console.log;
let app;
try {
  mock.timers.enable({ apis: ['Date'], now: start });
  app = createApp({ dataDir, dbPath, port: 0, sessionDays: 1 }, { mailer: {} });
  const { db } = app;
  const token = newSessionToken();
  const now = new Date(start).toISOString();
  const userId = db.createUser({ email: 'session@example.invalid', passwordHash: '', now });
  db.createSession({ tokenHash: hashToken(token), userId, now, expiresAt: new Date(start + 86400000).toISOString() });
  const dispatch = app.server.listeners('request')[0];
  const req = { method: 'GET', url: '/api/me', headers: { authorization: 'Bearer ' + token } };
  const res = { setHeader() {}, writeHead(status) { this.status = status; }, end() {} };
  const changes = db.raw.prepare('SELECT total_changes() AS n');

  // Measure the same section in both versions, from the session lookup
  // through renewal, stopping before the first route-specific query.
  const first = db.authenticateSession ? 'authenticateSession' : 'findSession';
  const lookup = db[first];
  const pending = db.pendingEmailChange;
  let began, elapsed;
  db[first] = (...args) => { began = performance.now(); return lookup(...args); };
  db.pendingEmailChange = (...args) => { elapsed += performance.now() - began; return pending(...args); };
  console.log = () => {};
  let clock = start;
  for (const requestsPerMs of [1, 10, 100, 'wall']) {
    const live = requestsPerMs === 'wall';
    if (live) mock.timers.reset();
    const trials = [];
    for (let round = 0; round < 8; round++) {
      clock += 1000;
      db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const before = changes.get().n;
      elapsed = 0;
      for (let i = 0; i < 100; i++) {
        if (!live) mock.timers.setTime(clock + Math.floor(i / requestsPerMs));
        await dispatch(req, res);
        assert.equal(res.status, 200);
      }
      if (!live) assert.equal(db.findUserById(userId).last_seen_at, new Date().toISOString());
      if (round) trials.push({
        ms: Number(elapsed.toFixed(3)),
        updates: changes.get().n - before,
        walBytes: fs.statSync(dbPath + '-wal').size,
      });
    }
    trials.sort((a, b) => a.ms - b.ms);
    log(JSON.stringify({ requests: 100, requestsPerMs, median: trials[3], timesMs: trials.map(row => row.ms) }));
  }
} finally {
  console.log = log;
  mock.timers.reset();
  await app?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
