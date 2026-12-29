import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chrome, openBrowser } from '../test-support/browser.js';

test('状态栏、吸顶栏和底部提示的实际位置', {
  skip: chrome ? false : '需要 Chrome / Chromium，可通过 CHROME_BIN 指定',
  timeout: 30000,
}, async t => {
  const { page, run } = await openBrowser(t);
  const viewport = (width, height) => page('Emulation.setDeviceMetricsOverride', {
    width, height, mobile: true, deviceScaleFactor: 1,
  });

  await t.test('行程、回收站和回忆详情只避让一次状态栏，滚动后顶栏仍在原位', async () => {
    await viewport(393, 851);
    const pages = await run(async () => {
      document.documentElement.setAttribute('data-android-webview', '');
      window.__redPandaInsets({ top: 52.7273, bottom: 48 });
      const date = '2026-11-12T08:00:00Z';
      for (let i = 0; i < 10; i++) {
        await putRecord('journeys', { id: 'lake' + i, name: '西湖', depart_time: date, updated_at: date });
      }
      await putRecord('journeys', { id: 'past', name: '日落', deleted_at: date });
      const result = [];
      for (const [route, selector] of [
        ['journeys', '#journey-list .journey-card'],
        ['recycle-bin', '#recycle-list .journey-card'],
        ['memories/lake0', '#memory-composer'],
      ]) {
        history.replaceState(null, '', '#/' + route);
        render();
        await waitFor(() => document.querySelector(selector));
        const screen = document.querySelector('.screen-scroll');
        const header = screen.querySelector('.topbar');
        const { top, bottom } = header.getBoundingClientRect();
        const gap = screen.querySelector('.page').getBoundingClientRect().top - bottom;
        screen.scrollTop = screen.scrollHeight;
        result.push({ route, top, gap, scroll: screen.scrollTop, sticky: header.getBoundingClientRect().top });
      }
      return result;
    });
    assert.ok(pages[0].scroll > 100);
    for (const { route, top, gap, sticky } of pages) {
      assert.ok(Math.abs(top - 52.7273) < 1, `${route} 顶栏起点 ${top}`);
      assert.ok(gap >= 0, `${route} 正文和顶栏间距 ${gap}`);
      assert.ok(Math.abs(sticky - top) < 1, `${route} 滚动后顶栏起点 ${sticky}`);
    }
  });

  await t.test('提示进场和停留时均在导航上方，横屏、平板与原生底栏也留出间距', async () => {
    for (const [width, height] of [[412, 915], [851, 393], [820, 1180]]) {
      await viewport(width, height);
      const { enter, shown, inset, withoutNav } = await run(async () => {
        await putRecord('journeys', { id: 'lake', name: '西湖' });
        history.replaceState(null, '', '#/memories/lake');
        render();
        await waitFor(() => document.querySelector('#memory-composer'));
        const gap = () => document.getElementById('app-nav').getBoundingClientRect().top
          - toastEl.getBoundingClientRect().bottom;
        const enter = gap();
        document.querySelector('[data-action="memory-save"]').click();
        await waitFor(() => toastEl.classList.contains('show') && toastEl.dataset.type === 'error');
        await Promise.all(toastEl.getAnimations().map(animation => animation.finished));
        const shown = gap();
        window.__redPandaInsets({ top: 0, bottom: 48 });
        const inset = gap();
        history.replaceState(null, '', '#/settings');
        render();
        const withoutNav = innerHeight - 48 - toastEl.getBoundingClientRect().bottom;
        return { enter, shown, inset, withoutNav };
      });
      assert.ok(enter >= 0 && shown > 0 && inset > 0, `${width} × ${height} 提示与导航的间距为 ${enter} / ${shown} / ${inset}`);
      assert.equal(withoutNav, 26, '无导航时只避让底部安全区，保留原来的提示间距');
    }
  });

  await t.test('窄屏的德语备份错误提示在圆角背景内换行', async () => {
    await viewport(360, 740);
    const metrics = await run(async () => {
      currentLocale = 'de';
      toast(t('backup.importFailedDetail', { message: t('backup.mediaUnavailable') }), 'error');
      await document.fonts.ready;
      const box = toastEl.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(toastEl);
      const lines = [...range.getClientRects()];
      const radius = Math.min(parseFloat(getComputedStyle(toastEl).borderTopLeftRadius), box.height / 2, box.width / 2);
      const inside = lines.every(line => {
        const x = Math.min(line.left - box.left, box.right - line.right);
        const y = Math.min(line.top - box.top, box.bottom - line.bottom);
        return x >= 0 && y >= 0 && Math.hypot(Math.max(0, radius - x), Math.max(0, radius - y)) <= radius;
      });
      return { inside, lines: lines.length, width: box.width, height: box.height };
    });
    assert.ok(metrics.lines > 1 && metrics.inside, JSON.stringify(metrics));
  });
});
