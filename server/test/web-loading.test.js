import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('file:// 使用实际入口和普通脚本冷启动', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async (t) => {
  const { page, evaluate } = await openBrowser(t);
  const entry = new URL('../../web/index.html', import.meta.url).href;
  await page('Page.enable');
  await page('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('red-panda.user', JSON.stringify({ id: 701, email: 'traveller@example.invalid' }));
    localStorage.setItem('red-panda.token', 'fixture');
    localStorage.setItem('red-panda.server', 'http://127.0.0.1');
    localStorage.setItem('red-panda.lang', 'zh');
    window.scriptErrors = [];
    window.addEventListener('error', e => scriptErrors.push(e.message));
    window.addEventListener('unhandledrejection', e => scriptErrors.push(String(e.reason)));
    window.configCalls = 0;
    window.fetch = async url => {
      const path = new URL(url).pathname;
      if (path === '/api/health') return new Response('{"ok":true}');
      if (path === '/api/map/config' && ++configCalls === 1) {
        return new Response('{"error":"fixture unavailable"}', { status: 502 });
      }
      return new Response('{}', { status: path === '/api/map/config' ? 200 : 503 });
    };
  ` });
  const waitFor = async expression => {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(expression).catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Timed out waiting for ' + expression + ': ' + await evaluate('scriptErrors.join()'));
  };
  let load = 0;
  const open = async (route, selector) => {
    const url = entry + '?load=' + ++load + '#/' + route;
    const { errorText } = await page('Page.navigate', { url });
    assert.equal(errorText, undefined);
    await waitFor(`location.href === ${JSON.stringify(url)} && !!document.querySelector(${JSON.stringify(selector)})`);
    assert.deepEqual(await evaluate('scriptErrors'), []);
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

  await t.test('导入先预览，旧昵称不覆盖邮箱前缀，明确保存后重开保留昵称', async () => {
    await open('database', '#backup-file');
    const profile = () => evaluate(`RedPandaStorage.createLocalStorage({
      getUser: () => JSON.parse(localStorage.getItem('red-panda.user')),
      getSession: () => 0,
    }).storeAll('settings').then(rows => rows.find(row => row.id === 'profile'))`);
    const original = await profile();
    await evaluate(`
      window.selectBackup = name => {
        const input = document.getElementById('backup-file');
        const data = new DataTransfer();
        data.items.add(new File([JSON.stringify({
          format: 'red-panda-backup', version: 1, journeys: [], memories: [],
          settings: [{ id: 'profile', displayName: '旧设备' }],
        })], name));
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      selectBackup('invalid.txt');
    `);
    assert.match(await evaluate("document.getElementById('database-status').textContent"), /\.rpd.*\.json/);
    await evaluate("selectBackup('legacy.json')");
    await waitFor(`!!document.querySelector('#import-review:not([hidden]) [data-action="import-review-confirm"]')`);
    assert.deepEqual(await profile(), original);
    await click('[data-action="import-review-confirm"]');
    await waitFor(`document.getElementById('database-status').dataset.kind === 'success'`);
    const imported = await profile();
    assert.equal(imported.displayName, '');
    assert.equal(imported.displayNameCustom, false);
    await open('me', '#me-name-edit');
    assert.equal(await evaluate("document.getElementById('me-name-edit').textContent"), 'traveller');
    await click('#me-name-edit');
    await evaluate("const input = document.querySelector('.me-name-input'); input.value = '小熊猫'; input.blur()");
    await waitFor("document.getElementById('me-name-edit').textContent === '小熊猫'");
    await open('me', '#me-name-edit');
    assert.equal(await evaluate("document.getElementById('me-name-edit').textContent"), '小熊猫');
  });

  await t.test('窄屏与宽屏创建页分别解码文档目录下的 JPG 和 PNG', async () => {
    for (const width of [390, 900]) {
      await page('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: true });
      await open('new', '.plan-screen.has-bg');
      const path = await evaluate(`(async () => {
        const bg = getComputedStyle(document.querySelector('.plan-screen'), '::before').backgroundImage;
        const image = new Image();
        image.src = bg.split('"')[1];
        await image.decode();
        return image.src.slice(new URL('./', document.baseURI).href.length);
      })()`);
      assert.match(path, width < 600 ? /^paintings\/\w+\.jpg$/ : /^paintings\/\w+-wide\.png$/);
    }
  });

  await t.test('地图配置失败显示原始错误，重试会重新读取配置', async () => {
    await open('settings/origin', '#origin-add');
    await click('#origin-add');
    const message = "document.getElementById('origin-picker-pois').textContent";
    await waitFor(message + ".includes('fixture unavailable')");
    assert.match(await evaluate(message), /fixture unavailable.*重试/);
    assert.equal(await evaluate('window.__redPandaSystemBack()'), true);
    await click('#origin-add');
    await waitFor(message + ".includes('Key')");
    assert.equal(await evaluate('configCalls'), 2);
  });

  await t.test('证件与签证添加页由系统返回逐级退出，直接打开时能返回列表', async () => {
    for (const category of ['document', 'visa']) {
      await open('settings/documents', '.doc-add-btn');
      await click(`[data-doc-category="${category}"]`);
      await waitFor("!!document.querySelector('.doc-type-option')");
      await click('.doc-type-option');
      await waitFor("!!document.querySelector('.doc-form')");
      assert.equal(await evaluate(`!!document.querySelector('[data-doc-action="back"], .doc-back')`), false);
      assert.equal(await evaluate('window.__redPandaSystemBack()'), true);
      await waitFor(`location.hash === '#/settings/documents/choose/${category}'`);
      assert.equal(await evaluate('window.__redPandaSystemBack()'), true);
      await waitFor("location.hash === '#/settings/documents'");
    }
    await open('settings/documents/new/passport', '.doc-form');
    assert.equal(await evaluate('window.__redPandaSystemBack()'), true);
    await waitFor("location.hash === '#/settings/documents' && !!document.querySelector('.doc-add-btn')");
  });
});
