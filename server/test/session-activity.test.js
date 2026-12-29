import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { hashToken, newSessionToken } from '../src/auth.js';

const START = Date.UTC(2026, 0, 1);
const DAY = 24 * 60 * 60 * 1000;
const iso = ms => new Date(ms).toISOString();

async function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-panda-activity-'));
  const adminToken = newSessionToken();
  const dbPath = path.join(dataDir, 'sessions.db');
  const app = createApp({
    dataDir, dbPath, port: 0,
    sessionDays: 1, adminToken, ai: { mock: true },
  }, { mailer: {} });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const { db } = app;
  const userId = db.createUser({ email: 'device@example.invalid', passwordHash: '', now: iso(START) });
  const changes = db.raw.prepare('SELECT total_changes() AS n');
  function issue(expiry = Date.now() + DAY, owner = userId) {
    const token = newSessionToken();
    db.createSession({ tokenHash: hashToken(token), userId: owner, now: iso(Date.now()), expiresAt: iso(expiry) });
    return token;
  }
  async function request(token, logout = false) {
    const response = await fetch(base + (logout ? '/api/auth/logout' : '/api/me'), {
      method: logout ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token },
    });
    await response.text();
    return response.status;
  }
  async function dashboard() {
    const response = await fetch(base + '/api/admin/status', { headers: { 'X-Admin-Token': adminToken } });
    assert.equal(response.status, 200);
    const { users: [user], stats } = await response.json();
    return [user.lastSeenAt, user.online, stats.activeSessions];
  }
  return {
    db, dbPath, userId, issue, request, dashboard,
    session: token => db.findSession(hashToken(token)),
    seen: () => db.findUserById(userId).last_seen_at,
    changes: () => changes.get().n,
  };
}

test('过期前一毫秒续期，重复认证不重复写，精确到期后不可复活', async t => {
  const { issue, request, seen, session, changes } = await fixture(t);
  const token = issue();
  t.mock.timers.setTime(START + DAY - 1);
  assert.equal(await request(token), 200);
  assert.equal(seen(), iso(START + DAY - 1));
  assert.equal(session(token).last_seen_at, seen());
  assert.equal(session(token).expires_at, iso(START + 2 * DAY - 1));
  const before = changes();
  assert.equal(await request(token), 200);
  assert.equal(changes(), before);
  t.mock.timers.setTime(START + DAY);
  assert.equal(await request(token), 200);
  assert.equal(session(token).expires_at, iso(START + 2 * DAY));
  t.mock.timers.setTime(START + 2 * DAY);
  assert.equal(await request(token), 401);
  assert.equal(session(token), undefined);
  assert.equal(await request(token), 401);
  assert.equal(seen(), iso(START + DAY));
});

test('同毫秒仍会纠正过期时间，多设备续期、退出及撤销互相隔离', async t => {
  const { db, userId, issue, request, session, changes, dashboard } = await fixture(t);
  const first = issue(START + 1000);
  const second = issue();
  let before = changes();
  assert.equal(await request(first), 200);
  assert.equal(session(first).expires_at, iso(START + DAY));
  assert.equal(changes() - before, 1);
  t.mock.timers.setTime(START + 1000);
  assert.equal(await request(first), 200);
  assert.equal(session(second).last_seen_at, iso(START));
  before = changes();
  assert.equal(await request(second), 200);
  assert.equal(changes() - before, 1);
  assert.deepEqual(await dashboard(), [iso(START + 1000), true, 2]);
  const logout = START + 2000;
  t.mock.timers.setTime(logout);
  assert.equal(await request(first, true), 204);
  assert.equal(await request(first), 401);
  assert.equal(session(second).expires_at, iso(START + DAY + 1000));
  t.mock.timers.setTime(logout + 300000 - 1);
  assert.deepEqual(await dashboard(), [iso(logout), true, 1]);
  t.mock.timers.setTime(logout + 300000);
  assert.deepEqual(await dashboard(), [iso(logout), false, 1]);
  const third = issue();
  db.deleteOtherSessions(userId, hashToken(third));
  assert.equal(await request(second), 401);
  assert.equal(await request(third), 200);
  db.deleteSessionsForUser(userId);
  assert.equal(await request(third), 401);
  assert.deepEqual(await dashboard(), [iso(Date.now()), true, 0]);
});

test('第二次更新失败时用户和会话一起回滚，后续请求可重试', async t => {
  const { issue, request, session, seen } = await fixture(t);
  const token = issue();
  const original = session(token);
  t.mock.timers.setTime(START + 321);
  const run = StatementSync.prototype.run;
  let updates = 0;
  const injected = t.mock.method(StatementSync.prototype, 'run', function (...args) {
    if (/^UPDATE (users|sessions) /i.test(this.sourceSQL) && ++updates === 2) throw new Error('injected write failure');
    return run.apply(this, args);
  });
  const logged = t.mock.method(console, 'error', () => {});
  assert.equal(await request(token), 500);
  injected.mock.restore();
  logged.mock.restore();
  assert.equal(updates, 2);
  assert.equal(seen(), iso(START));
  assert.deepEqual(session(token), original);
  assert.equal(await request(token), 200);
  assert.equal(seen(), iso(START + 321));
  assert.equal(session(token).expires_at, iso(START + DAY + 321));
});

test('同一时刻多个用户、多个设备并发认证，仅合并同一用户的重复活跃写入', async t => {
  const { db, userId, issue, request, session, seen, changes } = await fixture(t);
  const other = db.createUser({ email: 'other@example.invalid', passwordHash: '', now: iso(START) });
  const phone = issue();
  const desktop = issue();
  const unrelated = issue(START + DAY, other);
  const before = changes();
  t.mock.timers.setTime(START + 77);
  const concurrent = [phone, desktop, unrelated, phone, unrelated].map(token => request(token));
  assert.deepEqual(await Promise.all(concurrent), [200, 200, 200, 200, 200]);
  assert.equal(changes() - before, 5); // Three distinct sessions, two users.
  for (const token of [phone, desktop, unrelated]) {
    assert.equal(session(token).last_seen_at, iso(START + 77));
    assert.equal(session(token).expires_at, iso(START + DAY + 77));
  }
  db.deleteSessionsForUser(userId);
  t.mock.timers.setTime(START + 78);
  assert.equal(await request(phone), 401);
  assert.equal(await request(desktop), 401);
  assert.equal(await request(unrelated), 200);
  assert.equal(seen(), iso(START + 77));
  assert.equal(db.findUserById(other).last_seen_at, iso(START + 78));
});

test('无变化认证不争写锁，等待写锁期间过期或被另一连接撤销的会话不会复活', async t => {
  const { db, dbPath, issue, request, session, seen } = await fixture(t);
  const revoked = issue();
  const expires = issue(START + 2);
  const other = new DatabaseSync(dbPath);
  try {
    other.exec('BEGIN IMMEDIATE');
    assert.equal(await request(revoked), 200);
    assert.equal(await request(newSessionToken()), 401);
    other.exec('ROLLBACK');

    // Deterministically interleave the competing writer between the optimistic
    // read and lock acquisition without relying on scheduler timing.
    t.mock.timers.setTime(START + 1);
    const exec = db.raw.exec;
    let beforeLock = () => other.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(revoked));
    t.mock.method(db.raw, 'exec', function (sql) {
      if (sql === 'BEGIN IMMEDIATE') beforeLock();
      return exec.call(this, sql);
    });
    assert.equal(await request(revoked), 401);
    assert.equal(session(revoked), undefined);
    beforeLock = () => t.mock.timers.setTime(START + 2);
    assert.equal(await request(expires), 401);
    assert.equal(session(expires), undefined);
    assert.equal(seen(), iso(START));
  } finally {
    other.close();
  }
});
