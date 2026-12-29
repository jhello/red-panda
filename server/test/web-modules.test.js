import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '..', '..', 'web');
const entry = new URL('../../web/index.html', import.meta.url);
const html = fs.readFileSync(entry, 'utf8');
const scriptTags = [...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']+)["'][^>]*>/gi)];
const scripts = scriptTags.map(([, src]) => new URL(src, entry));
const appSource = scripts.map(script => fs.readFileSync(script, 'utf8')).join('\n');

const i18n = require(path.join(WEB_DIR, 'js', 'i18n.js'));
const region = require(path.join(WEB_DIR, 'js', 'region.js'));
const countries = require(path.join(WEB_DIR, 'js', 'countries.js'));
const storage = require(path.join(WEB_DIR, 'js', 'storage.js'));
const media = require(path.join(WEB_DIR, 'js', 'media.js'));
const backup = require(path.join(WEB_DIR, 'js', 'backup.js'));

function leafKeys(obj, prefix = '') {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...leafKeys(v, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

test('前端三语词典 zh / en / de 所有文案键完全对齐', () => {
  const zhKeys = leafKeys(i18n.I18N.zh);
  const enKeys = leafKeys(i18n.I18N.en);
  const deKeys = leafKeys(i18n.I18N.de);

  assert.deepEqual(enKeys, zhKeys, 'en 词典与 zh 词典键不一致');
  assert.deepEqual(deKeys, zhKeys, 'de 词典与 zh 词典键不一致');

  assert.equal(i18n.normalizeLocaleTag('zh-Hans-CN'), 'zh');
  assert.equal(i18n.normalizeLocaleTag('de-AT'), 'de');
  assert.equal(i18n.normalizeLocaleTag('en-GB'), 'en');
  assert.equal(i18n.normalizeLocaleTag('ja-JP'), '');

  assert.equal(
    i18n.formatTranslation('en', 'backup.storageUsage', { used: '12.0 MB', quota: '100.0 MB', percent: 12 }),
    '12.0 MB used of ~100.0 MB (12%)',
  );
});

test('国家与地区选项遵循 ISO 3166-1，并按界面语言置顶常用国家', () => {
  assert.equal(countries.ISO_CODES.length, 249);
  assert.equal(new Set(countries.ISO_CODES).size, 249);

  const zh = countries.listCountries('zh');
  assert.equal(zh.length, 249);
  assert.deepEqual(zh.slice(0, 5).map((item) => item.code), ['CN', 'SG', 'HK', 'MO', 'TW']);

  const de = countries.listCountries('de');
  assert.deepEqual(de.slice(0, 6).map((item) => item.code), ['DE', 'AT', 'CH', 'BE', 'LI', 'LU']);

  const en = countries.listCountries('en');
  assert.equal(en[0].code, 'US');
  assert.equal(en.filter((item) => item.priority === 1).length, 56);
  assert.deepEqual(
    en.filter((item) => item.priority === 2).map((item) => item.code),
    ['IE', 'LR', 'MH', 'FM', 'PW', 'PH', 'SS', 'SD', 'ZW'],
  );

  assert.equal(countries.searchCountries('zh', '德国')[0].code, 'DE');
  assert.equal(countries.searchCountries('en', 'germany')[0].code, 'DE');
  assert.equal(countries.searchCountries('de', 'deutschland')[0].code, 'DE');
  assert.equal(countries.toCode('中国'), 'CN');
  assert.equal(countries.toCode('United States'), 'US');
  assert.equal(countries.toCode('Vereinigte Staaten'), 'US');
  assert.equal(countries.displayName('CN', 'zh'), '中国');
});

test('语言与地区偏好按语言取默认值并正确格式化日期、时间、数字与货币', () => {
  assert.deepEqual(region.defaultsForLocale('de'), {
    dateFormat: 'locale',
    timeFormat: '24h',
    currency: 'EUR',
    groupSeparator: '.',
    decimalSeparator: ',',
  });
  assert.equal(region.defaultsForLocale('zh').currency, 'CNY');
  assert.equal(region.defaultsForLocale('en').currency, 'USD');

  const german = region.normalizePreferences({
    dateFormat: 'dmy',
    timeFormat: '12h',
    currency: 'EUR',
    groupSeparator: '.',
    decimalSeparator: ',',
  }, 'de');
  assert.deepEqual(german, {
    dateFormat: 'dmy',
    timeFormat: '12h',
    currency: 'EUR',
    groupSeparator: '.',
    decimalSeparator: ',',
  });

  // A raw conflict keeps the decimal point and moves grouping to the alternative.
  const conflict = region.normalizePreferences({ groupSeparator: ',', decimalSeparator: ',' }, 'en');
  assert.equal(conflict.groupSeparator, '.');
  assert.equal(conflict.decimalSeparator, ',');
  assert.deepEqual(region.normalizePreferences({ dateFormat: 'iso', timeFormat: 'invalid', currency: 'GBP' }, 'zh'), {
    dateFormat: 'locale',
    timeFormat: '24h',
    currency: 'CNY',
    groupSeparator: ',',
    decimalSeparator: '.',
  });

  assert.equal(region.formatNumber(1234567.89, { groupSeparator: ',', decimalSeparator: '.' }), '1,234,567.89');
  assert.equal(region.formatNumber(1234567.89, { groupSeparator: '.', decimalSeparator: ',' }), '1.234.567,89');
  assert.equal(region.formatCurrency(1234.5, { currency: 'CNY', groupSeparator: ',', decimalSeparator: '.' }), '¥1,234.50');
  assert.equal(region.formatCurrency(1234.5, { currency: 'USD', groupSeparator: ',', decimalSeparator: '.' }), '$1,234.50');
  assert.equal(region.formatCurrency(1234.5, { currency: 'EUR', groupSeparator: '.', decimalSeparator: ',' }), '1.234,50\u00a0€');
  assert.equal(region.formatCurrency(1234.5, { currency: 'CHF', groupSeparator: ',', decimalSeparator: '.' }), 'CHF\u00a01,234.50');

  const sample = new Date(2026, 11, 1, 15, 45);
  assert.match(region.formatDate(sample, { locale: 'en-US', dateFormat: 'locale' }), /December 1, 2026/);
  assert.equal(region.formatDate(sample, { locale: 'en-US', dateFormat: 'ymd' }), '2026/12/01');
  assert.equal(region.formatDate(sample, { locale: 'en-US', dateFormat: 'dmy' }), '01/12/2026');
  assert.equal(region.formatDate(sample, { locale: 'en-US', dateFormat: 'mdy' }), '12/01/2026');
  assert.match(region.formatDateTime(sample, { locale: 'en-US', timeFormat: '12h' }), /03:45\s*PM/);
  assert.match(region.formatDateTime(sample, { locale: 'en-US', timeFormat: '24h' }), /15:45/);
  assert.doesNotMatch(region.formatDateTime(sample, { locale: 'en-US', timeFormat: '24h' }), /AM|PM/);
  assert.equal(region.formatDateTime(sample, { locale: 'en-US', dateFormat: 'ymd', timeFormat: '24h' }), '2026/12/01 15:45');
  assert.match(region.formatDateTime(sample, { locale: 'en-US', dateFormat: 'dmy', timeFormat: '12h' }), /^01\/12\/2026 03:45\s*PM$/);
});

test('前端本地存储模块按账号隔离数据库名并归一化行程计划', () => {
  assert.equal(storage.localDbNameForUser({ id: 7 }), 'red-panda-local-v1-u7');
  assert.equal(storage.localDbNameForUser({ email: 'Alice+1@Example.com' }), 'red-panda-local-v1-ealice_1_example.com');
  assert.equal(storage.localDbNameForUser(null), 'red-panda-local-v1-guest');

  const plan = storage.normalizeLocalPlan({
    items: [
      { destination: '  京都  ', departTime: '2026-11-10T08:00', returnTime: '2026-11-12T18:00' },
      { destination: '', departTime: '2026-11-01T08:00', returnTime: '2026-11-02T18:00' },
      { destination: '奈良', departTime: '2026-11-12T09:00', returnTime: '2026-11-15T20:00' },
    ],
  });
  assert.equal(plan.items.length, 2);
  assert.equal(plan.departTime, '2026-11-10T08:00');
  assert.equal(plan.returnTime, '2026-11-15T20:00');

  const journey = storage.buildLocalJourney({ name: '关西之行', plan }, {}, { id: 99, now: '2026-11-01T00:00:00.000Z' });
  assert.equal(journey.id, 99);
  assert.equal(journey.depart_time, '2026-11-10T08:00');
  assert.equal(journey.return_time, '2026-11-15T20:00');

  // 聊天询问的出发 / 返回地址也要能在没有目的地条目的情况下单独保存。
  const addressOnly = storage.normalizeLocalPlan({
    items: [],
    departAddress: { name: '家', address: '北京市东城区', lat: 39.9, lng: 116.4 },
    returnAddress: { name: '公司', address: '北京市海淀区', lat: 39.98, lng: 116.3 },
  });
  assert.equal(addressOnly.items.length, 0);
  assert.equal(addressOnly.departAddress.name, '家');
  assert.equal(addressOnly.returnAddress.name, '公司');
  assert.equal(storage.normalizeLocalPlan({ items: [] }), null);
});

test('时间选择保留四个原始区间，优先于 AI，往返与编辑不改变边界', async () => {
  const ranges = {
    departDateRange: { start: '2026-12-12', end: '2026-12-13' },
    departTimeRange: { start: '22:00', end: '02:00' },
    returnDateRange: { start: '2026-12-15', end: '2026-12-15' },
    returnTimeRange: { allDay: true },
  };
  for (const items of [[], [{ destination: '杭州', departTime: '2026-11-10T08:00', returnTime: '2026-11-12T18:00' }]]) {
    const journey = storage.buildLocalJourney({ name: '周末', plan: { ...ranges, items } });
    assert.equal(journey.depart_time, '2026-12-12T22:00');
    assert.equal(journey.return_time, '2026-12-15T23:59');
    const parsed = await backup.parseBackupEnvelope(JSON.parse(JSON.stringify({
      format: 'red-panda-backup', version: 1, journeys: [journey], memories: [],
    })));
    const edited = storage.buildLocalJourney({ description: '笔记' }, parsed.data.journeys[0]);
    for (const [field, range] of Object.entries(ranges)) assert.deepEqual(edited.plan[field], range);
    assert.equal(edited.depart_time, journey.depart_time);
    assert.equal(edited.return_time, journey.return_time);
    assert.deepEqual(storage.normalizeLocalPlan(edited.plan), edited.plan);
  }
});

test('明确未定的日期不能被 AI 覆盖，缺失的选择仍兼容旧条目', () => {
  const items = [{ destination: '北京', departTime: '2026-12-02T10:00', returnTime: '2026-12-03T16:00' }];
  const plan = storage.normalizeLocalPlan({ items, departDateRange: { uncertain: true } });
  assert.equal(plan.departTime, '');
  assert.deepEqual(plan.departDateRange, { uncertain: true });
  assert.equal(plan.returnTime, items[0].returnTime);
  assert.equal(storage.normalizeLocalPlan({ departDateRange: { start: '2026-02-30' } }), null);
  assert.equal(storage.normalizeLocalPlan({ returnDateRange: { start: '2026-02-21', end: '2026-02-20' } }), null);
  assert.equal(storage.normalizeLocalPlan({ returnTimeRange: { start: '24:30', end: '99:70' } }), null);
});

test('编辑或恢复旧行程不拿空值或过期的计划时间覆盖原始时间', () => {
  const original = {
    id: 0,
    name: '旧行程',
    depart_time: '2026-10-01T18:55',
    return_time: '2026-10-04T20:05',
    plan: { items: [], departTime: '', returnTime: '2026-10-02T14:05', extra: '旧版字段' },
  };
  for (const change of [{ description: '笔记' }, { __restore: true }]) {
    const updated = storage.buildLocalJourney(change, original);
    assert.equal(updated.id, 0);
    assert.equal(updated.depart_time, original.depart_time);
    assert.equal(updated.return_time, original.return_time);
    assert.deepEqual(updated.plan, original.plan);
  }
  const replaced = storage.buildLocalJourney({ plan: { departDateRange: { uncertain: true } } }, original);
  assert.equal(replaced.depart_time, '');
  assert.equal(replaced.return_time, '');
});

test('单日倒序时段无效，跨日时段及已知日期上的未定时间仍保留', () => {
  const overnight = { start: '21:00', end: '07:00' };
  for (const kind of ['depart', 'return']) {
    const dates = kind + 'DateRange';
    const times = kind + 'TimeRange';
    const singleDay = { start: '2026-12-15' };
    const plan = storage.normalizeLocalPlan({ [dates]: singleDay, [times]: overnight });
    assert.equal(plan[times], null);
    assert.equal(plan[kind + 'Time'], singleDay.start);
    const multipleDays = { start: '2026-12-15', end: '2026-12-16' };
    const next = storage.normalizeLocalPlan({ [dates]: multipleDays, [times]: overnight });
    assert.deepEqual(next[times], overnight);
    const unknown = storage.normalizeLocalPlan({ [dates]: singleDay, [times]: { uncertain: true } });
    assert.equal(unknown[kind + 'Time'], singleDay.start);
    assert.deepEqual(unknown[times], { uncertain: true });
  }
});

test('旧资料中的昵称不会覆盖当前账号的邮箱前缀', () => {
  // Legacy device-wide storage used to leave a previous account's display name
  // in the profile. Only an explicitly saved nickname is authoritative.
  assert.deepEqual(
    storage.resolveDisplayName({ id: 'profile', displayName: 'phone-test' }, { email: 'jhello@126.com' }),
    { displayName: 'jhello', custom: false },
  );
  assert.deepEqual(
    storage.resolveDisplayName({ id: 'profile', displayName: '' }, { email: 'jhello@126.com' }, '我的'),
    { displayName: 'jhello', custom: false },
  );
  assert.deepEqual(
    storage.resolveDisplayName({ id: 'profile', displayName: '小熊猫', displayNameCustom: true }, { email: 'jhello@126.com' }),
    { displayName: '小熊猫', custom: true },
  );
  assert.deepEqual(
    storage.resolveDisplayName({ id: 'profile', displayName: '' }, { email: '' }, '我的'),
    { displayName: '我的', custom: false },
  );

  const storageSource = fs.readFileSync(path.join(WEB_DIR, 'js', 'storage.js'), 'utf8');
  assert.match(storageSource, /existing\.displayNameCustom = true/);
  assert.match(appSource, /displayNameCustom !== true/);
});

test('前端照片压缩决策与等比缩放计算正确', () => {
  assert.equal(media.shouldCompressImage({ type: 'image/jpeg', size: 500_000 }), true);
  assert.equal(media.shouldCompressImage({ type: 'image/png', size: 300_000 }), true);
  assert.equal(media.shouldCompressImage({ type: 'image/jpeg', size: 50_000 }), false);
  assert.equal(media.shouldCompressImage({ type: 'image/gif', size: 2_000_000 }), false);
  assert.equal(media.shouldCompressImage({ type: 'video/mp4', size: 10_000_000 }), false);

  assert.deepEqual(media.computeScaledDimensions(4000, 3000, 1920), { width: 1920, height: 1440, scaled: true });
  assert.deepEqual(media.computeScaledDimensions(1200, 800, 1920), { width: 1200, height: 800, scaled: false });
});

test('前端备份工具支持分块 Base64 无损往返、信封校验、记录比对与存储空间估算', async () => {
  // 1. Chunked Base64 round-trip across non-multiple sizes
  const sample = new Uint8Array(1000);
  for (let i = 0; i < sample.length; i++) sample[i] = (i * 37) & 0xff;
  const chunks = backup.arrayBufferToBase64Chunks(sample, 100);
  assert.ok(chunks.length > 1);
  const restored = Buffer.concat(chunks.map((chunk) => Buffer.from(backup.base64ToUint8Array(chunk))));
  assert.deepEqual(new Uint8Array(restored), sample);

  // 2. Envelope validation
  assert.equal((await backup.parseBackupEnvelope({ format: 'other' })).errorCode, 'notBackup');
  assert.equal((await backup.parseBackupEnvelope({ format: 'red-panda-backup', schemaVersion: 99 })).errorCode, 'unsupportedVersion');
  const valid = await backup.parseBackupEnvelope({
    format: 'red-panda-backup',
    schemaVersion: 1,
    journeys: [{ id: 1, name: 'A' }],
    memories: [],
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.data.settings, []);

  const dirty = await backup.parseBackupEnvelope({
    format: 'red-panda-backup',
    schemaVersion: 1,
    journeys: [
      { id: '1" onmouseover="alert(1)', name: 'A' },
      { id: '2" onmouseover="alert(2)', name: 'B' },
    ],
    memories: [{ id: 'm" onfocus="x', journeyId: '1" onmouseover="alert(1)' }],
  });
  assert.equal(dirty.ok, true);
  assert.match(String(dirty.data.journeys[0].id), /^[0-9]+$/);
  assert.notEqual(dirty.data.journeys[0].id, dirty.data.journeys[1].id);
  assert.equal(dirty.data.memories[0].journeyId, dirty.data.journeys[0].id);
  assert.equal(
    (await backup.parseBackupEnvelope({ format: 'red-panda-backup', schemaVersion: 1, journeys: [], memories: [], settings: {} })).errorCode,
    'incomplete',
  );

  // 3. Record diffing
  const stats = await backup.compareBackupRecords(
    [
      { id: 1, name: 'Same' },
      { id: 2, name: 'Updated' },
      { id: 3, name: 'Added' },
    ],
    [
      { id: 1, name: 'Same' },
      { id: 2, name: 'Old' },
    ],
  );
  assert.equal(stats.old, 2);
  assert.equal(stats.identical, 1);
  assert.equal(stats.updated, 1);
  assert.equal(stats.added, 1);
  assert.equal(stats.records.length, 2);

  // 4. Device storage estimate
  const est = await backup.estimateDeviceStorage({
    storage: { estimate: async () => ({ usage: 850, quota: 1000 }) },
  });
  assert.equal(est.percent, 85);
  assert.equal(est.high, true);
});

test('Service Worker 预缓存列表中的每个静态文件都真实存在', () => {
  const swSource = fs.readFileSync(path.join(WEB_DIR, 'sw.js'), 'utf8');
  const match = /PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]/.exec(swSource);
  assert.ok(match, 'sw.js 缺少 PRECACHE_URLS');
  const urls = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(urls.length >= 10);
  for (const [tag] of scriptTags) assert.doesNotMatch(tag, /\s(?:async\b|type\s*=\s*["']?module\b)/i);
  const sources = scripts.map(script => script.href);
  assert.equal(new Set(sources).size, sources.length, '每个脚本只加载一次');
  assert.equal(path.basename(scripts.at(-1).pathname), 'app.js');
  assert.deepEqual(urls.filter(rel => /\.js(?:[?#]|$)/.test(rel)).map(rel => new URL(rel, entry).href), sources,
    '预缓存脚本应与 index.html 的实际加载清单一致');
  const app = fs.readFileSync(scripts.at(-1), 'utf8');
  const fallback = /const modules = \[([^\]]+)\]/.exec(app);
  const split = scripts.findIndex(script => script.pathname.endsWith('/js/sw-register.js'));
  assert.ok(fallback && split > 0, '缺少旧版 HTML 用的顺序加载入口');
  assert.deepEqual([...fallback[1].matchAll(/'([^']+)'/g)].map(([, name]) => new URL(`js/${name}.js`, entry).href),
    sources.slice(split + 1, -1), '旧版 HTML 回退入口应加载同样的模块');
  assert.ok(app.includes(`'${scriptTags.at(-1)[1]}'`), '回退入口应使用相同版本的 app.js');

  for (const rel of urls) {
    if (rel === './') continue;
    const full = fileURLToPath(new URL(rel, entry));
    assert.equal(fs.existsSync(full), true, `Service Worker 预缓存文件不存在: ${rel}`);
  }
});

test('业务模块只用本地仓库或远端请求入口，旧本地路径只留在存储适配器', () => {
  for (const script of scripts) {
    const name = path.basename(script.pathname);
    const source = fs.readFileSync(script, 'utf8');
    if (name !== 'storage.js') {
      assert.doesNotMatch(source, /\blocalDataApi\b|\/api\/(?:journeys|memories|me\/(?:documents|profile|locale|region|usual-origin(?!\/)))(?:\b|\/)/,
        `${name} 不应使用旧本地路径`);
    }
    if (name !== 'api.js' && name !== 'connection.js') {
      assert.doesNotMatch(source, /\bfetch(?:WithTimeout)?\s*\(/, `${name} 应通过统一的远端请求入口访问服务器`);
    }
  }
});

test('创建旅程背景图按文档基址解析，拆分 CSS 后仍指向 paintings/ 而非 css/paintings/', () => {
  assert.match(appSource, /function planBackgroundUrl\([^)]*\)\s*\{[\s\S]*?new URL\(path, document\.baseURI\)/);
  assert.match(appSource, /const background = planBackgroundUrl\(plan\.backgroundIndex\)/);

  const cssSource = fs.readFileSync(path.join(WEB_DIR, 'css', 'journey-memories.css'), 'utf8');
  assert.match(cssSource, /\.plan-screen\.has-bg::before\s*\{[\s\S]*?var\(--plan-bg\)/);

  for (const name of ['athens.jpg', 'louvre.jpg', 'neuschwanstein.jpg']) {
    assert.equal(fs.existsSync(path.join(WEB_DIR, 'paintings', name)), true);
  }
});

test('地图配置请求失败时透传错误，不再误报为未配置 Key', () => {
  const match = /const mapConfig = \(\) => \{([\s\S]*?)\n    \};/.exec(appSource);
  assert.ok(match, '找不到 mapConfig');
  assert.doesNotMatch(match[1], /\.catch\(\(\) => \(\{\}\)\)/);
  assert.match(match[1], /mapConfigPromise = null/);
  assert.match(match[1], /throw err/);
  assert.match(appSource, /function pickerErrorMessage\(err, fallbackKey\)[\s\S]*?t\('settings\.retrySuffix'\)/);
  assert.doesNotMatch(appSource, /msg\.includes\('重试'\)/);
});

test('备份失败码全部本地化，导入改为页面确认卡片并按后缀筛选', () => {
  const backupSource = fs.readFileSync(path.join(WEB_DIR, 'js', 'backup.js'), 'utf8');
  const javaSource = fs.readFileSync(
    path.resolve(HERE, '..', '..', 'android', 'app', 'src', 'main', 'java', 'com', 'redpanda', 'app', 'MainActivity.java'),
    'utf8',
  );

  for (const key of [
    'exportFailedDetail', 'importFailedDetail', 'exportBusy', 'saveFailed', 'streamStartFailed',
    'chunkWriteFailed', 'bufferMissing', 'openFailed', 'invalidExtension', 'invalidFile', 'readFailed',
  ]) {
    for (const locale of ['zh', 'en', 'de']) {
      assert.equal(typeof i18n.resolveKey(i18n.I18N[locale], `backup.${key}`), 'string', `${locale} 缺少 backup.${key}`);
    }
  }

  // No raw English / Chinese system text leaks into a localized status message.
  assert.doesNotMatch(backupSource, /Save failed|Unable to start device backup stream|Failed to write backup chunk/);
  assert.doesNotMatch(javaSource, /Save cancelled|Unable to open selected file|Backup buffer missing|备份正在进行中/);
  assert.match(javaSource, /reportBackupSave\(false, "cancelled"\)/);
  assert.match(appSource, /function backupErrorText\(error, fallbackKey\)/);
  assert.doesNotMatch(appSource, /\$\{t\('backup\.exportFailed'\)\}: \$\{error\.message\}/);
  assert.doesNotMatch(appSource, /\$\{t\('backup\.importFailed'\)\}: \$\{error\.message\}/);

  // Import no longer uses a native confirm dialog; details are shown in-page.
  assert.doesNotMatch(appSource, /confirm\(t\('backup\.importConfirm'\)\)/);
  assert.match(appSource, /data-action="import-review-confirm"/);
  assert.match(appSource, /async function prepareImport\(file, current = \(\) => true\)/);
  assert.match(appSource, /async function commitImport\(plan\)/);

  // Statuses and the pending review card are rendered from factories, so switching
  // locale cannot leave a stale "Import cancelled" in the new language's UI.
  assert.match(appSource, /function statusText\(key, vars = \{\}\)/);
  assert.match(appSource, /function renderBackupStatus\(\)/);
  assert.match(appSource, /function setLocale\(locale\)[\s\S]*?renderBackupStatus\(\)/);
  assert.match(appSource, /function importResults\(plan\)/);
  assert.doesNotMatch(appSource, /backupStatus\(t\('backup\./);
  assert.doesNotMatch(appSource, /databaseStatus\.message/);

  // Only backup suffixes may be selected; unrelated files stay hidden in the native picker.
  assert.match(appSource, /accept="\.rpd,\.json"/);
  assert.doesNotMatch(appSource, /accept="[^"]*application\/octet-stream/);
  assert.match(javaSource, /EXTRA_MIME_TYPES, new String\[\]\{"application\/json", "application\/octet-stream"\}/);
});

test('证件与签证添加页不保留应用内返回按钮，交由系统返回调用', () => {
  assert.doesNotMatch(appSource, /data-doc-action="back"/);
  assert.doesNotMatch(appSource, /class="btn ghost doc-back"/);
  assert.match(appSource, /Documents & visas have no in-page back button/);
  assert.match(appSource, /window\.__redPandaSystemBack = \(\) =>/);
  assert.match(appSource, /route\.section === 'documents'[\s\S]*?history\.back\(\)/);
  // Android already forwards system back to __redPandaSystemBack; iOS can use history.
  const javaSource = fs.readFileSync(
    path.resolve(HERE, '..', '..', 'android', 'app', 'src', 'main', 'java', 'com', 'redpanda', 'app', 'MainActivity.java'),
    'utf8',
  );
  assert.match(javaSource, /window\.__redPandaSystemBack && window\.__redPandaSystemBack\(\)/);
});

test('应用内流程不使用阻断对话框，系统权限走标准授权页', () => {
  const jsDir = path.join(WEB_DIR, 'js');
  const webFiles = new Set([
    fileURLToPath(entry),
    ...scripts.map(script => fileURLToPath(script)),
    ...fs.readdirSync(jsDir).filter((file) => file.endsWith('.js')).map((file) => path.join(jsDir, file)),
  ]);
  const webSource = [...webFiles].map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  const javaSource = fs.readFileSync(
    path.resolve(HERE, '..', '..', 'android', 'app', 'src', 'main', 'java', 'com', 'redpanda', 'app', 'MainActivity.java'),
    'utf8',
  );

  // Native window dialogs and modal elements are forbidden everywhere in the web app.
  assert.doesNotMatch(webSource, /(?:^|[^\w.])(?:window\.)?(?:confirm|alert|prompt)\s*\(/i);
  assert.doesNotMatch(webSource, /showModal\s*\(|<dialog\b|role=["']dialog["']/i);
  assert.match(webSource, /id="delete-confirm" class="inline-confirm-host"/g);
  assert.match(webSource, /data-action="inline-confirm-yes"/);
  assert.match(webSource, /data-action="inline-confirm-no"/);
  // Check each owner even on hosts without a browser. web-flows.test.js
  // additionally clicks the mounted controls and verifies their effects.
  for (const name of ['renderJourneyView', 'renderMemoryDetail', 'renderRecycleBin']) {
    const start = webSource.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, name);
    const view = webSource.slice(start, webSource.indexOf('\n  }', start));
    assert.equal((view.match(/id="delete-confirm" class="inline-confirm-host"/g) || []).length, 1, name);
    assert.match(view, /renderInlineConfirm\(\)/, name);
  }
  assert.equal(typeof i18n.resolveKey(i18n.I18N.zh, 'common.confirm'), 'string');
  assert.equal(typeof i18n.resolveKey(i18n.I18N.de, 'common.cancel'), 'string');

  // WebView JavaScript dialogs are answered immediately instead of being
  // rendered as native AlertDialog popups.
  assert.doesNotMatch(javaSource, /AlertDialog|Dialog|PopupWindow|dialogBuilder|\.show\s*\(/);
  assert.match(javaSource, /public boolean onJsAlert[\s\S]*?result\.confirm\(\)/);
  assert.match(javaSource, /public boolean onJsConfirm[\s\S]*?result\.cancel\(\)/);
  assert.match(javaSource, /public boolean onJsPrompt[\s\S]*?result\.cancel\(\)/);
  assert.match(javaSource, /public boolean onJsBeforeUnload[\s\S]*?result\.confirm\(\)/);

  // Runtime permissions are requested through the standard Android system sheet,
  // matching the toggles in system settings. WebView JavaScript dialogs remain
  // auto-handled; no in-app AlertDialog is involved.
  assert.match(javaSource, /private static final int GEOLOCATION_REQUEST_CODE = 7101/);
  assert.match(javaSource, /requestPermissions\(new String\[\] \{[\s\S]*?Manifest\.permission\.ACCESS_COARSE_LOCATION[\s\S]*?Manifest\.permission\.ACCESS_FINE_LOCATION/);
  assert.match(javaSource, /public void onRequestPermissionsResult\([\s\S]*?geolocationCallback\.invoke\(geolocationOrigin, hasLocationPermission\(\), false\)/);
  assert.match(javaSource, /if \(hasLocationPermission\(\)\) \{[\s\S]*?callback\.invoke\(origin, true, false\)/);
});
