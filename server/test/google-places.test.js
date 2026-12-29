import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-panda-google-places-'));
const config = loadConfig({
  ...process.env,
  RED_PANDA_DATA_DIR: tempDir,
  RED_PANDA_DB: path.join(tempDir, 'test.db'),
  RED_PANDA_ADMIN_TOKEN: 'test-admin-token',
  RED_PANDA_EMAIL_RATE_LIMIT: '100',
  AMAP_MAP_KEY: 'test-amap-key',
  GOOGLE_MAPS_API_KEY: 'test-google-key',
  PORT: '0',
  HOST: '127.0.0.1',
});

const outbox = [];
const app = createApp(config, {
  mailer: {
    mode: 'test',
    async send(message) {
      outbox.push(message);
    },
  },
});
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
const realFetch = globalThis.fetch;

function json(data) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function linkFrom(message) {
  const match = /https?:\/\/\S+/.exec(message.text);
  assert.ok(match, '验证邮件里没有链接');
  return match[0];
}

function tokenFrom(link) {
  const match = /[?&]token=([^&\s]+)/.exec(link);
  assert.ok(match, `验证链接里没有令牌: ${link}`);
  return decodeURIComponent(match[1]);
}

async function request(pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await realFetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status: response.status, data };
}

const place = {
  id: 'place-1',
  displayName: { text: '附近茶馆' },
  formattedAddress: '北京市东城区1号',
  location: { latitude: 39.909, longitude: 116.3975 },
  addressComponents: [
    { longText: '北京市', shortText: '京', types: ['administrative_area_level_1', 'political'] },
    { shortText: '北京', types: ['locality'] },
    { longText: '东城区', shortText: '东城', types: ['administrative_area_level_2'] },
  ],
  types: ['cafe'],
};

after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('高德和 Google 的地点与逆地理编码保留地址字段，选点时不重复查附近地点', async () => {
  await request('/api/auth/register', {
    method: 'POST',
    body: { email: 'googleplaces@example.com', password: 'password123' },
  });
  const verifyToken = tokenFrom(linkFrom(outbox.find((m) => m.to === 'googleplaces@example.com')));
  await request(`/api/auth/verify?token=${encodeURIComponent(verifyToken)}`);
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'googleplaces@example.com', password: 'password123' },
  });
  const token = login.data.token;

  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input.url || input);
    if (url.origin === base) return realFetch(input, init);
    calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : null });
    if (url.pathname === '/v1/places:searchNearby' || url.pathname === '/v1/places:searchText') return json({ places: [place] });
    if (url.pathname === '/maps/api/geocode/json') {
      return json({
        status: 'OK',
        results: [{
          formatted_address: '北京市东城区1号',
          address_components: [
            { long_name: '北京市', short_name: '京', types: ['administrative_area_level_1'] },
            { short_name: '北京', types: ['locality'] },
            { long_name: '东城区', short_name: '东城', types: ['administrative_area_level_2'] },
            { long_name: '东街', types: ['route'] },
            { short_name: '1号', types: ['street_number'] },
          ],
        }],
      });
    }
    const poi = { id: 'a1', name: '附近茶馆', location: '116.3975,39.909', address: '北京市东城区1号' };
    if (url.pathname === '/v3/place/around') {
      return json({ status: '1', pois: [{ ...poi, pname: '北京市', cityname: '北京', adname: '东城区' }] });
    }
    if (url.pathname === '/v3/geocode/regeo') {
      return json({
        status: '1',
        regeocode: {
          formatted_address: '北京市东城区1号',
          addressComponent: { province: '北京市', city: ['北京'], district: '东城区', streetNumber: { number: '1号' } },
          roads: [{ name: '东街' }],
          pois: [poi],
        },
      });
    }
    throw new Error(`未预期的外部请求: ${url.pathname}`);
  };

  async function query(provider, action, options = {}) {
    const start = calls.length;
    const { status, data } = await request(`/api/me/usual-origin/${action}`, {
      method: 'POST', token, body: { lat: 39.908823, lng: 116.39747, provider, ...options },
    });
    assert.equal(status, 200);
    const upstream = calls.slice(start);
    return { data, upstream, paths: upstream.map(call => call.url.pathname) };
  }
  function checkPlace({ name, province, city, district }) {
    assert.deepEqual([name, province, city, district], ['附近茶馆', '北京市', '北京', '东城区']);
  }
  function checkNearby(call) {
    assert.deepEqual(call.body.locationRestriction, {
      circle: { center: { latitude: 39.908823, longitude: 116.39747 }, radius: 1000 },
    });
    assert.equal(call.body.locationBias, undefined, 'searchNearby 不接受 locationBias');
    assert.equal(call.headers['X-Goog-Api-Key'], 'test-google-key');
    assert.ok(call.headers['X-Goog-FieldMask'].split(',').includes('places.addressComponents'));
  }
  for (const provider of ['google', 'amap']) {
    const google = provider === 'google';
    const nearby = await query(provider, 'nearby');
    assert.deepEqual(nearby.paths, [google ? '/v1/places:searchNearby' : '/v3/place/around']);
    checkPlace(nearby.data.pois[0]);
    if (google) checkNearby(nearby.upstream[0]);

    for (const options of [{}, { includePois: true }, { includePois: false }]) {
      const reverse = await query(provider, 'reverse', options);
      const expected = [google ? '/maps/api/geocode/json' : '/v3/geocode/regeo'];
      if (google && options.includePois !== false) expected.push('/v1/places:searchNearby');
      assert.deepEqual(reverse.paths, expected);
      assert.equal(reverse.data.address, '北京市东城区1号');
      assert.deepEqual(reverse.data.component, {
        province: '北京市', city: '北京', district: '东城区', street: '东街', street_number: '1号',
      });
      if (google) assert.equal(reverse.upstream[0].url.searchParams.get('key'), 'test-google-key');
      if (options.includePois === false) {
        assert.deepEqual(reverse.data.pois, []);
      } else {
        assert.equal(reverse.data.pois.length, 1);
        checkPlace(reverse.data.pois[0]);
        if (google) checkNearby(reverse.upstream[1]);
      }
    }
  }
  const search = await query('google', 'search', { keyword: '茶馆' });
  assert.deepEqual(search.paths, ['/v1/places:searchText']);
  checkPlace(search.data.pois[0]);
  const [searchCall] = search.upstream;
  assert.ok(searchCall.body.locationBias, 'searchText 应使用 locationBias');
  assert.equal(searchCall.body.locationRestriction, undefined);
});
