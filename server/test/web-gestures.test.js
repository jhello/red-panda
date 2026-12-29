import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('手机触摸、行程卡片与底栏过渡', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async t => {
  const { page, run, evaluate } = await openBrowser(t);
  await page('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, mobile: true, deviceScaleFactor: 1 });
  await page('Emulation.setTouchEmulationEnabled', { enabled: true });

  const home = async (futureOnly = false) => {
    await run(() => {
      window.until = waitFor;
      window.rows = () => localRepository.storeAll('journeys');
      window.rect = selector => document.querySelector(selector).getBoundingClientRect();
      window.transitions = new Set();
      document.addEventListener('transitionend', event => {
        if (event.isTrusted && event.propertyName === 'transform') transitions.add(event.target);
      });
      window.enterHome = async futureOnly => {
        if (futureOnly) await putRecord('journeys', { id: 'next', name: '下次出发', depart_time: '2099-01-10' });
        history.replaceState(null, '', '#/');
        render();
        await waitFor(() => document.querySelector('#trip-side-future [data-neighbor-id]'));
        await document.fonts.ready;
        return document.querySelector('#trip-stage').dataset.anchorId;
      };
    });
    return evaluate(`enterHome(${futureOnly})`);
  };
  const until = check => evaluate(`until(() => ${check})`);
  const touch = (type, x, y) => page('Input.dispatchTouchEvent', {
    type, touchPoints: x == null ? [] : [{ x, y, id: 1 }],
  });
  const down = (x, y) => touch('touchStart', x, y);
  const move = (x, y) => touch('touchMove', x, y);
  const press = async selector => {
    const [x, y] = await evaluate(`(() => {
      const r = rect('${selector}');
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
    await down(x, y);
  };
  const settle = async (type = 'touchEnd') => {
    await evaluate('transitions.clear()');
    await touch(type);
    await until("transitions.has(document.querySelector('#trip-side-current'))");
  };
  const openMenu = async () => {
    await down(206, 320);
    await move(206, 460);
    await settle();
    assert.ok(await evaluate(`(() => {
      const item = document.querySelector('#trip-stage.menu-mode [data-action=all-journeys]');
      const r = item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`));
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#app-nav')).visibility"), 'hidden');
  };
  const swipe = async (x, end, expected) => {
    await down(x, 320);
    await move(x, 385);
    await move(end, 385);
    await touch('touchEnd');
    await until(`document.querySelector('#trip-stage')?.dataset.anchorId === '${expected}'`);
  };

  await t.test('下拉分区跟手，取消回弹，松手打开菜单后能从底部上滑收起', async () => {
    const anchor = await home();
    const card = () => evaluate(`(() => {
      const r = rect('#trip-side-current');
      return [document.querySelector('#trip-stage').dataset.pullZone || '', Math.round(r.left + r.width / 2),
        Math.round(r.width), Math.round(r.height)];
    })()`);
    await down(206, 320);
    await move(206, 360);
    await move(276, 360); // Below 5%: shrink in place, ignore the horizontal drag.
    const [zone, center, width, height] = await card();
    assert.deepEqual([zone, center], ['shrink', 206]);
    assert.ok(width > 206 && width < 412 && Math.abs(width / 412 - height / 915) < 0.005);
    await move(276, 368);
    await move(206, 409); // Between 5% and 10%: follow only the new horizontal movement.
    assert.deepEqual(await card(), ['switch', 136, 206, 458]);
    await move(206, 415);
    assert.equal((await card())[0], 'menu');
    await settle('touchCancel');
    assert.deepEqual(await card(), ['', 206, 412, 915]);
    assert.equal(await evaluate("rect('#trip-side-current').top"), 0);
    assert.equal(await evaluate("document.querySelector('#trip-stage').dataset.anchorId"), anchor);

    await openMenu();
    const peek = await evaluate("rect('#trip-side-current').top");
    assert.ok(peek > 0.8 * 915 && peek < 915);
    await down(206, peek + 45);
    await move(206, peek - 55);
    await settle();
    assert.deepEqual(await card(), ['', 206, 412, 915]);
    assert.equal(await evaluate("rect('#trip-side-current').top"), 0);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#app-nav')).visibility"), 'visible');
  });

  await t.test('横移不足半屏回弹，切到前后相邻行程后可反向滑回，恢复当前行程菜单', async () => {
    for (const [side, x, end] of [['past', 62, 350], ['future', 350, 62]]) {
      const anchor = await home();
      const neighbor = await evaluate(`document.querySelector('#trip-side-${side} [data-neighbor-id]').dataset.neighborId`);
      await down(x, 320);
      await move(x, 385);
      await move(206, 385);
      await settle();
      assert.equal(await evaluate("document.querySelector('#trip-stage').dataset.anchorId"), anchor);
      await swipe(x, end, neighbor);
      assert.equal(await evaluate("document.querySelector('#trip-stage').dataset.mode"), side);
      await swipe(end, x, anchor);
      await openMenu();
    }
  });

  await t.test('重按行程标签回到进行中的行程或空卡，两种情况下都能打开菜单', async () => {
    for (const futureOnly of [false, true]) {
      const anchor = await home(futureOnly);
      assert.equal(anchor === '', futureOnly);
      const neighbor = await evaluate("document.querySelector('#trip-side-future [data-neighbor-id]').dataset.neighborId");
      await swipe(350, 62, neighbor);
      await press('[data-nav-name="home"]');
      await touch('touchEnd');
      await until(`document.querySelector('#trip-stage')?.dataset.anchorId === '${anchor}'`);
      assert.equal(await evaluate("!!document.querySelector('#trip-side-current .home-empty')"), futureOnly);
      await openMenu();
    }
  });

  await t.test('底部短拉收回，长拉显示删除，系统中断长按后进度清零且保留原记录', async () => {
    await home();
    const before = await evaluate('rows()');
    const reveal = () => evaluate("document.querySelector('#trip-delete-reveal').getAttribute('aria-hidden')");
    await down(206, 650);
    await move(206, 582);
    assert.equal(await reveal(), 'false');
    await touch('touchEnd');
    await until("rect('#trip-delete-reveal').height === 0");
    assert.equal(await reveal(), 'true');
    await down(206, 650);
    await move(206, 280);
    await touch('touchEnd');
    await until("document.querySelector('#trip-delete-reveal').classList.contains('is-revealed')");
    const progress = "parseFloat(document.querySelector('.trip-delete-progress-bar').style.strokeDashoffset)";
    const initial = await evaluate(progress);
    await press('#trip-delete-btn');
    await until(`document.querySelector('#trip-delete-btn.is-holding') && ${progress} < ${initial}`);
    await touch('touchCancel');
    await until("!document.querySelector('#trip-delete-btn.is-holding')");
    assert.equal(await evaluate(progress), initial);
    assert.deepEqual(await evaluate('rows()'), before);
  });

  await t.test('触摸切换底栏有真实滑动过渡，开启减少动态效果后也能对齐', async () => {
    await home();
    const aligned = `(() => {
      const button = rect('.nav-btn.is-active'), indicator = rect('.nav-indicator');
      return ['left', 'top', 'width', 'height'].every(key => Math.abs(button[key] - indicator[key]) < 1);
    })()`;
    await until(aligned);
    const start = await evaluate("rect('.nav-indicator').left");
    await press('[data-nav-name="memories"]');
    await touch('touchEnd');
    await until("location.hash === '#/memories' && transitions.has(document.querySelector('.nav-indicator'))");
    await until(aligned);
    assert.ok(await evaluate("rect('.nav-indicator').left") > start);
    await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await press('[data-nav-name="discover"]');
    await touch('touchEnd');
    await until(`location.hash === '#/discover' && ${aligned}`);
    assert.equal(await evaluate("document.querySelector('.nav-btn.is-active').dataset.navName"), 'discover');
  });
});
