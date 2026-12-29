'use strict';

(window.RedPanda = window.RedPanda || {}).createNavigation = function createNavigation({
  navHost, state, t, router, drafts, activeScreen,
}) {
  const { parseRoute } = router;
  const { paintCreateLabel, positionDraftLayer } = drafts;
  let cancelCompact = null;
  let cancelTap = null;
  let tapFrame = null;
  let indicatorFrame = null;
  let navCompact = false;
  let navScrollRaf = 0;
  let navScrollY = 0;
  let navIgnoreScrollUntil = 0;
  let navResizeRaf = 0;
  let navResizeTimer = null;
  let navScrollSource = null;
  function unbindNavScroll() {
    navScrollSource?.removeEventListener('scroll', onNavScroll);
    navScrollSource = null;
    if (navScrollRaf) cancelAnimationFrame(navScrollRaf);
    navScrollRaf = 0;
  }

  function disposeView() {
    unbindNavScroll();
    cancelCompact?.();
    cancelTap?.();
    cancelCompact = cancelTap = null;
    cancelAnimationFrame(tapFrame);
    cancelAnimationFrame(indicatorFrame);
    cancelAnimationFrame(navResizeRaf);
    clearTimeout(navResizeTimer);
    navResizeRaf = 0;
    navResizeTimer = tapFrame = indicatorFrame = null;
  }

  // Transition events can be skipped (including reduced motion). Either
  // completion path must release the other one, even across a page change.
  function afterTransition(bar, finish, includeGap = false) {
    const timer = setTimeout(done, 340);
    function onEnd(event) {
      if (event.target !== bar) return;
      const prop = event.propertyName;
      if (['width', 'max-width', 'padding-left', 'padding-right'].includes(prop) || (includeGap && prop === 'gap')) done();
    }
    function cancel() {
      clearTimeout(timer);
      bar?.removeEventListener('transitionend', onEnd);
    }
    function done() {
      cancel();
      finish();
    }
    bar?.addEventListener('transitionend', onEnd);
    return cancel;
  }

  function updateNavLayoutMetrics() {
    if (!navHost?.querySelector('.nav-bar')) return;
    updateNavHeight();
    repositionNavIndicator(false);
    positionDraftLayer();
  }

  /** Rotation / viewport changes can reach resize before CSS layout transitions settle. */
  function scheduleNavIndicatorReposition() {
    if (navResizeRaf) cancelAnimationFrame(navResizeRaf);
    if (navResizeTimer) clearTimeout(navResizeTimer);
    navResizeRaf = requestAnimationFrame(() => {
      navResizeRaf = 0;
      updateNavLayoutMetrics();
    });
    // .nav-bar / .nav-btn use .32s layout transitions in landscape and compact states.
    navResizeTimer = setTimeout(() => {
      navResizeTimer = null;
      updateNavLayoutMetrics();
    }, 340);
  }

  /**
   * 常驻底部导航：渲染在 #app-nav 宿主里（不随页面内容重绘），
   * fixed 定位 + 高 z-index，永远悬浮在底部且不被任何页面遮盖。
   */
  function renderNavBar() {
    if (!navHost) return;
    const route = parseRoute();
    if (['database', 'settings', 'new', 'reset-password'].includes(route.name)) {
      navHost.innerHTML = '';
      navHost.hidden = true;
      navHost.classList.remove('is-compact');
      navCompact = false;
      navIndicatorVisible = false;
      updateNavHeight();
      return;
    }
    // 只要已登录就常驻显示：任何页面（含等待服务器时）都不会缺失。
    const show = Boolean(state.user);
    navHost.hidden = !show;
    // 记录上一次背景框停留的位置；复用 DOM 时从当前位置平滑过渡。
    const renderedRect = readRenderedIndicatorRect();
    const previousRect = renderedRect || navIndicatorRect;
    const previousVisible = renderedRect !== null || navIndicatorVisible;
    let bar = show ? navHost.querySelector('.nav-bar') : null;
    if (show) {
      if (bar) {
        const labelKeys = { home: 'nav.current', memories: 'nav.memories', discover: 'nav.discover', me: 'nav.me' };
        for (const button of bar.querySelectorAll('.nav-btn[data-nav-name]')) {
          const name = button.dataset.navName;
          button.classList.toggle('is-active', name === router.currentName);
          const label = button.querySelector('.nav-label');
          if (label && labelKeys[name]) label.textContent = t(labelKeys[name]);
        }
      } else {
        navHost.innerHTML = navBar();
        bar = navHost.querySelector('.nav-bar');
      }
    } else {
      navHost.innerHTML = '';
    }
    navHost.classList.toggle('is-compact', show && navCompact);
    if (show) {
      // 同步「草稿 / ＋」标签状态；已有按钮与 SVG 不重建。
      paintCreateLabel();
      positionNavIndicator(true, previousRect, previousVisible);
      pulseActiveNavIcon();
    } else {
      navCompact = false;
      navIndicatorRect = null;
      navIndicatorVisible = false;
      navHost.classList.remove('is-compact');
    }
    updateNavHeight();
  }

  /** 实测底部悬浮导航栏高度，页面和草稿浮层据此让位。 */
  function updateNavHeight() {
    const bar = navHost?.querySelector('.nav-bar');
    const create = navHost?.querySelector('.nav-create');
    const barH = bar ? bar.getBoundingClientRect().height : 0;
    const createH = create ? create.getBoundingClientRect().height : 0;
    const height = Math.round(Math.max(barH, createH));
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--nav-h', `${height}px`);
    // 导航收缩只改变浮层自身高度，不能缩短页面；底部留白始终按展开高度预留。
    if (!navCompact && height > 0) rootStyle.setProperty('--nav-h-expanded', `${height}px`);
  }

  function setNavCompact(compact, targetBtn = null) {
    if (navCompact === compact) return;
    cancelCompact?.();
    cancelCompact = null;
    navCompact = compact;
    if (!navHost || navHost.hidden) return;
    const bar = navHost.querySelector('.nav-bar');
    const indicator = navIndicatorEl(bar);
    const activeBtn = targetBtn || bar?.querySelector('.nav-btn.is-active[data-nav-name]');
    const fromRect = indicator && !indicator.classList.contains('is-hidden') ? readRenderedIndicatorRect() : null;

    // 先测出目标布局（禁用过渡），再切回起始状态并让 CSS 自己平滑过渡，避免逐帧读写布局造成卡顿。
    let targetRect = null;
    if (bar && activeBtn) {
      const els = [bar, ...bar.querySelectorAll('.nav-btn,.nav-label,.nav-icon,.nav-indicator')];
      const prevs = els.map((el) => el.style.transition);
      els.forEach((el) => { el.style.transition = 'none'; });
      navHost.classList.toggle('is-compact', compact);
      targetRect = measureNavButtonRect(bar, activeBtn);
      // 回到起始状态
      navHost.classList.toggle('is-compact', !compact);
      // 强制应用起始布局
      void bar.offsetWidth;
      // 恢复过渡并触发真实动画
      els.forEach((el, i) => { el.style.transition = prevs[i]; });
      navHost.classList.toggle('is-compact', compact);
    } else {
      navHost.classList.toggle('is-compact', compact);
    }

    // 导航高度变化会影响页面留白/滚动位置，短暂忽略由此产生的滚动事件。
    navIgnoreScrollUntil = Date.now() + 360;
    const scrollEl = navScrollSource || activeScreen();
    if (scrollEl) navScrollY = scrollEl.scrollTop || 0;

    if (indicator && targetRect && fromRect) {
      setNavIndicatorRect(indicator, fromRect, false);
      void indicator.offsetWidth;
      setNavIndicatorRect(indicator, targetRect, true);
      navIndicatorRect = targetRect;
      navIndicatorVisible = true;
    } else {
      repositionNavIndicator(false);
    }

    cancelCompact = afterTransition(bar, () => {
      cancelCompact = null;
      if (navHost.hidden || navHost.classList.contains('is-compact') !== compact) return;
      updateNavHeight();
      repositionNavIndicator(false);
      positionDraftLayer();
      const s = navScrollSource || activeScreen();
      if (s) navScrollY = s.scrollTop || 0;
    });
  }

  function bindNavScrollBehavior() {
    const screen = activeScreen();
    if (!screen) return;
    // Trip page scrolls inside the current trip panel, not the outer screen.
    const tripSide = screen.querySelector('#trip-side-current');
    const scrollSource = tripSide || screen;
    navScrollY = scrollSource.scrollTop || 0;
    if (navScrollSource === scrollSource) return;
    unbindNavScroll();
    navScrollSource = scrollSource;
    scrollSource.addEventListener('scroll', onNavScroll, { passive: true });
  }

  function onNavScroll() {
    const scrollSource = navScrollSource;
    if (navScrollRaf) return;
    navScrollRaf = requestAnimationFrame(() => {
      navScrollRaf = 0;
      const current = scrollSource.scrollTop || 0;
      if (Date.now() < navIgnoreScrollUntil) {
        navScrollY = current;
        return;
      }
      const delta = current - navScrollY;
      if (Math.abs(delta) < 8) return;
      const maxScroll = Math.max(0, scrollSource.scrollHeight - scrollSource.clientHeight);
      if (delta > 0) {
        setNavCompact(true);   // 上划页面（内容上移）时收起
      } else if (delta < 0) {
        // 底部回弹时 scrollTop 会向上抖动，但仍贴着底部；这种情况不恢复导航条。
        if (current < maxScroll - 4) setNavCompact(false);
      }
      navScrollY = current;
    });
  }

  // ---- 导航图标：未选中线框、选中填充 --------------------------------------
  const NAV_ICONS = {
    journeys: {
      lineViewBox: '0 0 305 300',
      fillViewBox: '0 0 305 300',
      line: `
<path d="M 146 204 L 141 210 L 141 213 L 140 214 L 141 221 L 143 225 L 148 229 L 151 230 L 159 230 L 162 229 L 168 223 L 169 220 L 169 212 L 167 207 L 164 204 L 160 202 L 150 202 Z M 92 202 L 90 203 L 84 210 L 83 213 L 83 219 L 84 222 L 89 228 L 93 230 L 102 230 L 106 228 L 111 222 L 112 219 L 112 213 L 110 208 L 103 202 Z M 206 202 L 200 207 L 197 214 L 198 221 L 202 227 L 207 230 L 216 230 L 219 229 L 223 226 L 226 220 L 226 212 L 225 209 L 221 204 L 217 202 L 214 202 L 213 201 Z M 203 153 L 200 156 L 197 163 L 198 170 L 201 175 L 207 179 L 216 179 L 221 177 L 225 172 L 226 169 L 226 160 L 224 156 L 221 153 L 216 151 L 208 151 Z M 148 152 L 144 155 L 141 160 L 140 166 L 142 172 L 145 176 L 150 179 L 160 179 L 164 177 L 169 170 L 169 160 L 165 154 L 159 151 L 151 151 Z M 94 151 L 91 152 L 86 156 L 84 160 L 84 169 L 88 176 L 93 179 L 99 180 L 107 177 L 110 174 L 113 165 L 112 164 L 112 160 L 110 156 L 107 153 L 102 151 Z M 43 63 L 33 78 L 31 84 L 31 88 L 30 89 L 30 96 L 29 97 L 29 141 L 30 142 L 30 145 L 29 146 L 29 199 L 30 200 L 29 228 L 30 229 L 31 239 L 35 249 L 37 251 L 38 254 L 47 263 L 58 269 L 64 271 L 70 271 L 71 272 L 237 272 L 238 271 L 243 271 L 244 270 L 250 269 L 258 265 L 268 257 L 272 252 L 277 243 L 278 237 L 279 236 L 279 229 L 280 228 L 280 94 L 279 93 L 279 87 L 278 86 L 277 80 L 273 72 L 265 62 L 257 56 L 251 53 L 242 50 L 237 50 L 236 49 L 226 49 L 224 44 L 224 31 L 219 24 L 212 21 L 204 21 L 200 23 L 195 28 L 193 33 L 193 48 L 192 49 L 118 49 L 117 48 L 117 35 L 114 27 L 111 24 L 105 21 L 97 21 L 92 23 L 86 30 L 85 33 L 85 48 L 84 49 L 68 50 L 67 51 L 61 52 L 49 58 Z M 50 126 L 260 126 L 261 127 L 261 229 L 257 240 L 245 251 L 240 253 L 236 253 L 235 254 L 73 254 L 62 250 L 59 248 L 52 240 L 48 228 L 48 130 Z M 49 90 L 54 80 L 62 72 L 72 68 L 84 68 L 85 69 L 85 81 L 89 89 L 95 93 L 103 94 L 109 92 L 114 87 L 117 80 L 117 68 L 118 67 L 156 67 L 157 68 L 160 67 L 191 67 L 193 69 L 193 82 L 196 88 L 203 93 L 210 94 L 218 91 L 222 87 L 224 83 L 225 68 L 226 67 L 230 67 L 231 68 L 238 68 L 249 73 L 255 79 L 259 86 L 259 89 L 260 90 L 260 95 L 261 96 L 261 108 L 260 109 L 50 109 L 49 108 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
      fill: `
<path d="M 41 70 L 35 81 L 33 87 L 33 90 L 32 91 L 32 96 L 31 97 L 31 234 L 32 235 L 33 244 L 38 254 L 46 263 L 59 270 L 67 271 L 68 272 L 240 272 L 241 271 L 250 270 L 260 265 L 269 257 L 276 245 L 277 238 L 278 237 L 278 93 L 277 92 L 276 85 L 272 76 L 268 70 L 257 59 L 246 53 L 240 51 L 237 51 L 236 50 L 226 49 L 225 48 L 225 35 L 222 29 L 218 25 L 213 23 L 205 23 L 200 25 L 196 29 L 193 36 L 193 48 L 192 49 L 118 49 L 117 48 L 117 37 L 114 29 L 111 26 L 104 23 L 97 23 L 92 25 L 87 30 L 85 35 L 85 47 L 83 49 L 74 50 L 73 51 L 70 51 L 61 54 L 51 60 Z M 150 206 L 159 206 L 163 208 L 167 212 L 169 217 L 169 224 L 167 228 L 163 232 L 156 235 L 149 234 L 146 232 L 141 227 L 140 224 L 140 216 L 142 212 L 146 208 Z M 211 205 L 212 206 L 217 206 L 219 207 L 225 213 L 227 218 L 227 222 L 225 227 L 219 233 L 213 235 L 205 233 L 198 225 L 198 215 L 203 208 Z M 95 205 L 101 206 L 105 208 L 110 214 L 112 220 L 111 221 L 110 227 L 105 232 L 97 235 L 90 233 L 84 227 L 82 222 L 82 218 L 85 211 L 88 208 Z M 209 152 L 215 152 L 220 154 L 225 159 L 227 165 L 227 169 L 225 174 L 220 179 L 216 181 L 208 181 L 204 179 L 200 175 L 198 171 L 198 162 L 200 158 L 204 154 Z M 152 152 L 157 152 L 162 154 L 167 159 L 169 163 L 169 170 L 168 173 L 161 180 L 158 181 L 151 181 L 148 180 L 142 175 L 140 171 L 140 163 L 141 160 L 147 154 Z M 96 152 L 104 154 L 110 160 L 111 163 L 111 170 L 110 173 L 106 178 L 101 181 L 93 181 L 89 179 L 84 174 L 82 168 L 82 165 L 85 158 L 88 155 Z M 58 98 L 59 97 L 60 91 L 63 86 L 71 79 L 78 76 L 84 76 L 85 77 L 84 78 L 85 79 L 85 85 L 87 90 L 92 95 L 96 97 L 105 97 L 110 95 L 114 91 L 117 84 L 117 76 L 118 75 L 192 75 L 193 76 L 193 84 L 196 91 L 200 95 L 205 97 L 213 97 L 220 94 L 223 90 L 225 85 L 225 77 L 226 76 L 231 76 L 240 80 L 247 87 L 251 97 L 251 110 L 246 112 L 182 112 L 181 111 L 142 111 L 141 112 L 95 112 L 94 111 L 72 111 L 71 112 L 65 112 L 64 111 L 59 111 L 58 110 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
    },
    memories: {
      lineViewBox: '0 0 335 300',
      fillViewBox: '0 0 335 280',
      line: `
<path d="M 40 75 L 37 82 L 36 90 L 35 91 L 35 218 L 39 230 L 43 235 L 48 239 L 56 243 L 61 243 L 62 244 L 67 244 L 68 243 L 114 243 L 115 244 L 120 244 L 121 245 L 129 246 L 138 250 L 140 250 L 144 253 L 151 256 L 161 263 L 164 264 L 177 264 L 184 261 L 186 259 L 204 249 L 216 245 L 220 245 L 226 243 L 285 243 L 295 238 L 303 229 L 306 220 L 306 88 L 305 87 L 304 81 L 299 72 L 289 62 L 283 58 L 266 51 L 263 51 L 262 50 L 258 50 L 257 49 L 252 49 L 251 48 L 226 48 L 225 49 L 219 49 L 218 50 L 211 51 L 202 54 L 199 56 L 197 56 L 189 60 L 170 74 L 156 63 L 143 56 L 138 55 L 135 53 L 125 51 L 124 50 L 120 50 L 119 49 L 113 49 L 112 48 L 93 48 L 92 49 L 85 49 L 84 50 L 76 51 L 58 58 L 51 63 Z M 273 77 L 282 86 L 285 94 L 285 211 L 283 216 L 279 220 L 276 221 L 229 221 L 228 222 L 216 223 L 215 224 L 212 224 L 203 227 L 195 231 L 193 231 L 189 234 L 182 237 L 181 236 L 181 95 L 186 89 L 199 79 L 211 73 L 217 71 L 220 71 L 221 70 L 227 70 L 228 69 L 248 69 L 249 70 L 259 71 Z M 69 77 L 80 72 L 88 71 L 89 70 L 95 70 L 96 69 L 118 70 L 119 71 L 122 71 L 123 72 L 126 72 L 132 74 L 144 80 L 152 86 L 160 94 L 161 96 L 161 235 L 159 237 L 157 235 L 142 228 L 133 225 L 122 223 L 121 222 L 110 222 L 109 221 L 80 221 L 79 222 L 69 222 L 63 220 L 58 215 L 57 212 L 57 92 L 60 85 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
      fill: `
<path d="M 300 60 L 295 53 L 289 47 L 282 42 L 262 34 L 258 34 L 253 32 L 246 32 L 245 31 L 227 31 L 226 32 L 219 32 L 218 33 L 207 35 L 187 44 L 170 58 L 166 56 L 157 48 L 143 40 L 138 39 L 129 35 L 121 34 L 120 33 L 114 33 L 113 32 L 92 32 L 91 33 L 84 33 L 83 34 L 79 34 L 78 35 L 71 36 L 55 43 L 48 48 L 40 57 L 37 63 L 35 69 L 35 73 L 34 74 L 34 208 L 35 209 L 36 216 L 39 222 L 44 228 L 48 231 L 55 234 L 58 234 L 59 235 L 115 235 L 116 236 L 122 236 L 123 237 L 130 238 L 136 241 L 138 241 L 158 252 L 165 253 L 166 254 L 179 253 L 204 240 L 216 236 L 221 236 L 222 235 L 278 235 L 279 234 L 286 233 L 292 230 L 296 227 L 300 222 L 304 212 L 304 207 L 305 206 L 305 186 L 304 185 L 304 177 L 305 176 L 305 153 L 304 152 L 304 144 L 305 143 L 305 129 L 304 128 L 305 78 L 304 77 L 303 67 Z M 74 68 L 80 65 L 86 64 L 87 63 L 91 63 L 92 62 L 115 62 L 116 63 L 120 63 L 124 65 L 130 66 L 143 73 L 158 87 L 159 89 L 159 217 L 158 218 L 141 209 L 126 204 L 122 204 L 116 202 L 77 202 L 72 200 L 69 197 L 67 192 L 67 79 L 70 72 Z M 262 66 L 269 72 L 272 77 L 272 95 L 273 96 L 273 106 L 272 107 L 273 168 L 272 169 L 272 192 L 271 194 L 267 198 L 262 200 L 232 200 L 231 201 L 223 201 L 222 202 L 214 203 L 208 206 L 203 207 L 183 218 L 182 217 L 182 87 L 193 75 L 202 69 L 213 64 L 216 64 L 221 62 L 225 62 L 226 61 L 244 61 L 245 62 L 249 62 L 250 63 L 253 63 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
    },
    discover: {
      lineViewBox: '0 0 355 300',
      fillViewBox: '0 0 355 260',
      line: `
<path d="M 36 166 L 36 170 L 34 176 L 34 195 L 35 196 L 35 200 L 36 201 L 36 204 L 39 213 L 48 228 L 59 239 L 63 241 L 66 244 L 74 248 L 86 252 L 101 253 L 102 254 L 103 253 L 114 253 L 115 252 L 123 251 L 129 249 L 134 246 L 136 246 L 144 241 L 158 228 L 168 210 L 170 203 L 172 201 L 177 199 L 182 199 L 188 201 L 190 203 L 192 210 L 201 226 L 215 240 L 223 244 L 225 246 L 227 246 L 230 248 L 239 251 L 242 251 L 243 252 L 252 252 L 253 253 L 260 253 L 261 252 L 267 252 L 268 251 L 276 250 L 294 242 L 309 229 L 315 221 L 321 209 L 323 203 L 323 200 L 324 199 L 324 195 L 325 194 L 325 175 L 324 174 L 324 169 L 321 160 L 319 157 L 319 155 L 314 146 L 304 135 L 301 130 L 286 113 L 282 107 L 255 77 L 243 70 L 234 67 L 230 67 L 229 66 L 219 66 L 218 67 L 210 68 L 199 74 L 193 80 L 192 83 L 190 85 L 187 94 L 185 96 L 174 96 L 172 94 L 168 84 L 159 74 L 152 70 L 150 70 L 144 67 L 139 67 L 138 66 L 123 67 L 107 74 L 95 85 L 59 130 L 49 141 L 43 150 Z M 250 138 L 266 139 L 272 141 L 283 147 L 292 155 L 297 162 L 301 170 L 302 178 L 303 179 L 303 193 L 302 194 L 302 197 L 299 203 L 299 205 L 294 213 L 280 226 L 269 231 L 265 231 L 264 232 L 247 232 L 246 231 L 240 230 L 229 224 L 222 218 L 215 209 L 212 203 L 210 197 L 210 194 L 209 193 L 209 176 L 210 175 L 211 169 L 217 158 L 224 150 L 234 143 L 241 140 L 249 139 Z M 98 138 L 115 139 L 127 144 L 134 149 L 142 157 L 147 165 L 150 173 L 150 177 L 151 178 L 151 192 L 150 193 L 149 200 L 143 212 L 128 226 L 120 230 L 114 231 L 113 232 L 108 232 L 107 233 L 100 233 L 99 232 L 90 231 L 84 229 L 77 225 L 72 221 L 63 211 L 59 203 L 56 194 L 56 177 L 57 176 L 57 173 L 62 162 L 66 156 L 72 150 L 79 145 L 87 141 L 93 139 L 97 139 Z M 92 119 L 115 92 L 126 86 L 139 86 L 140 87 L 143 87 L 146 89 L 154 98 L 155 105 L 156 106 L 156 114 L 157 116 L 163 119 L 172 116 L 187 116 L 194 119 L 197 119 L 201 117 L 203 113 L 203 103 L 207 94 L 212 89 L 219 86 L 232 86 L 242 91 L 267 119 L 266 120 L 243 120 L 242 121 L 234 122 L 222 127 L 209 136 L 201 145 L 194 156 L 194 158 L 191 164 L 191 168 L 189 173 L 189 178 L 187 181 L 173 181 L 171 179 L 170 168 L 167 159 L 161 148 L 151 136 L 140 128 L 129 123 L 123 122 L 122 121 L 118 121 L 117 120 L 93 120 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
      fill: `
<path d="M 36 141 L 36 147 L 35 148 L 35 160 L 36 161 L 36 166 L 37 167 L 37 170 L 41 182 L 49 195 L 59 205 L 71 213 L 92 220 L 116 220 L 117 219 L 121 219 L 133 215 L 145 208 L 153 202 L 160 194 L 168 181 L 173 165 L 176 163 L 183 163 L 186 165 L 190 179 L 199 194 L 210 205 L 217 210 L 229 216 L 235 218 L 244 219 L 245 220 L 264 220 L 265 219 L 270 219 L 271 218 L 278 217 L 291 211 L 307 198 L 315 187 L 319 179 L 323 167 L 323 161 L 324 160 L 324 146 L 323 145 L 322 135 L 314 117 L 309 110 L 290 89 L 284 81 L 275 72 L 269 64 L 249 43 L 238 37 L 232 36 L 231 35 L 225 35 L 224 34 L 210 36 L 198 43 L 193 49 L 190 55 L 189 61 L 187 65 L 169 65 L 167 63 L 167 59 L 161 47 L 155 41 L 145 36 L 137 35 L 136 34 L 130 34 L 129 35 L 120 36 L 111 40 L 103 46 L 74 82 L 64 93 L 60 99 L 49 111 L 40 127 L 38 133 L 38 136 L 37 137 L 37 140 Z M 241 107 L 246 107 L 247 106 L 259 106 L 260 107 L 266 108 L 274 112 L 281 117 L 287 123 L 293 132 L 297 142 L 297 145 L 298 146 L 298 156 L 297 157 L 296 166 L 292 174 L 282 186 L 269 194 L 266 194 L 261 196 L 246 196 L 232 191 L 226 187 L 217 178 L 210 164 L 210 160 L 209 159 L 209 143 L 214 129 L 219 122 L 227 114 Z M 100 106 L 114 106 L 115 107 L 119 107 L 128 111 L 134 115 L 144 126 L 149 137 L 150 145 L 151 146 L 150 160 L 147 169 L 141 179 L 135 185 L 125 192 L 113 196 L 97 196 L 96 195 L 90 194 L 79 188 L 72 182 L 66 174 L 61 159 L 61 146 L 62 145 L 62 142 L 64 136 L 69 127 L 82 114 L 93 108 L 99 107 Z M 157 95 L 162 89 L 194 89 L 199 94 L 199 99 L 193 104 L 163 104 L 158 100 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
    },
    me: {
      lineViewBox: '0 0 300 300',
      fillViewBox: '0 0 300 305',
      line: `
<path d="M 40 242 L 40 258 L 44 266 L 49 271 L 57 275 L 65 275 L 66 276 L 79 276 L 80 275 L 87 275 L 88 276 L 143 276 L 144 275 L 151 275 L 152 276 L 182 276 L 183 275 L 189 275 L 190 276 L 207 276 L 208 275 L 251 275 L 260 271 L 265 266 L 269 257 L 269 242 L 268 241 L 268 238 L 266 232 L 258 218 L 250 210 L 250 209 L 242 202 L 224 192 L 222 192 L 213 188 L 205 187 L 204 186 L 199 186 L 198 185 L 110 185 L 109 186 L 103 186 L 102 187 L 99 187 L 98 188 L 95 188 L 86 191 L 68 201 L 58 210 L 58 211 L 52 217 L 43 233 Z M 58 245 L 60 239 L 67 227 L 80 214 L 88 209 L 99 204 L 102 204 L 106 202 L 111 202 L 112 201 L 196 201 L 197 202 L 202 202 L 203 203 L 207 203 L 213 205 L 223 210 L 232 216 L 239 223 L 246 232 L 251 244 L 252 252 L 250 256 L 244 260 L 65 260 L 61 258 L 58 254 Z M 145 26 L 144 27 L 134 28 L 125 31 L 119 35 L 112 38 L 104 44 L 91 58 L 84 71 L 80 83 L 80 87 L 78 93 L 78 111 L 79 112 L 79 117 L 80 118 L 80 121 L 83 130 L 90 144 L 95 151 L 108 163 L 122 171 L 124 171 L 133 175 L 142 176 L 143 177 L 164 177 L 165 176 L 170 176 L 171 175 L 175 175 L 181 173 L 197 165 L 215 148 L 219 142 L 222 135 L 224 133 L 224 131 L 227 125 L 227 122 L 229 117 L 229 113 L 230 112 L 230 90 L 229 89 L 229 85 L 228 84 L 228 81 L 225 72 L 221 64 L 215 55 L 202 42 L 191 35 L 183 31 L 174 28 L 165 27 L 164 26 Z M 144 46 L 164 46 L 165 47 L 168 47 L 174 49 L 187 56 L 202 72 L 204 77 L 207 81 L 210 90 L 210 94 L 211 95 L 211 110 L 210 111 L 209 119 L 203 132 L 199 138 L 190 147 L 183 152 L 170 158 L 162 159 L 161 160 L 146 160 L 145 159 L 141 159 L 132 156 L 121 150 L 115 144 L 114 144 L 107 136 L 101 126 L 101 124 L 97 115 L 97 107 L 96 106 L 97 91 L 98 90 L 99 84 L 108 68 L 118 58 L 125 53 L 133 49 L 143 47 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
      fill: `
<path d="M 41 247 L 41 260 L 44 267 L 50 273 L 59 277 L 245 277 L 246 276 L 249 276 L 256 272 L 260 268 L 264 260 L 264 246 L 263 245 L 261 235 L 256 224 L 247 211 L 240 204 L 228 195 L 215 189 L 209 188 L 208 187 L 204 187 L 203 186 L 185 186 L 184 187 L 168 188 L 167 189 L 137 189 L 136 188 L 128 188 L 127 187 L 122 187 L 121 186 L 101 186 L 100 187 L 97 187 L 96 188 L 93 188 L 87 190 L 74 197 L 66 203 L 59 210 L 47 228 L 47 230 L 45 233 L 42 242 L 42 246 Z M 141 31 L 140 32 L 137 32 L 136 33 L 133 33 L 127 35 L 117 40 L 107 47 L 100 54 L 94 62 L 89 71 L 88 76 L 86 79 L 85 87 L 84 88 L 84 94 L 83 95 L 84 113 L 85 114 L 85 118 L 87 124 L 93 137 L 99 145 L 108 154 L 119 161 L 133 167 L 136 167 L 141 169 L 164 169 L 165 168 L 169 168 L 173 166 L 176 166 L 190 159 L 196 155 L 211 139 L 216 131 L 221 116 L 221 112 L 222 111 L 222 89 L 221 88 L 221 84 L 220 83 L 220 80 L 218 74 L 212 62 L 196 45 L 181 36 L 169 32 L 165 32 L 164 31 Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/>
`,
    },
  };

  /** 线框 / 填充两套图标，随 is-active 切换显示。保留各 SVG 原始 viewBox 与镂空路径。 */
  function navIcon(name) {
    const icon = NAV_ICONS[name] || { line: '', fill: '', lineViewBox: '0 0 24 24', fillViewBox: '0 0 24 24' };
    const lineViewBox = icon.lineViewBox || '0 0 24 24';
    const fillViewBox = icon.fillViewBox || '0 0 24 24';
    return `
      <span class="nav-icon" aria-hidden="true">
        <svg class="icon-line" viewBox="${lineViewBox}" focusable="false" aria-hidden="true">${icon.line}</svg>
        <svg class="icon-fill" viewBox="${fillViewBox}" focusable="false" aria-hidden="true">${icon.fill}</svg>
      </span>`;
  }

  // ---- 背景框滑动 ------------------------------------------------------------
  // 记录背景框上次停留的位置与尺寸；切换按钮时从这里平滑滑到下一个按钮。
  let navIndicatorRect = null; // { left, top, width, height }
  let navIndicatorVisible = false;

  function navIndicatorEl(bar) {
    return bar ? bar.querySelector('.nav-indicator') : null;
  }

  function applyNavIndicatorRect(el, rect) {
    el.style.width = `${rect.width}px`;
    el.style.height = `${rect.height}px`;
    el.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
  }

  /**
   * 把背景框放到某个矩形。
   * animate=false 时瞬间落位（语言 / 尺寸变化、首次出现）；
   * animate=true 时依赖 CSS transition 平滑过渡。
   */
  function setNavIndicatorRect(el, rect, animate) {
    el.classList.remove('is-hidden');
    if (animate) {
      applyNavIndicatorRect(el, rect);
      return;
    }
    const previousTransition = el.style.transition;
    el.style.transition = 'none';
    applyNavIndicatorRect(el, rect);
    // 强制 reflow，确保“瞬移”先生效，之后恢复过渡。
    void el.offsetWidth;
    el.style.transition = previousTransition || '';
  }

  function measureNavButtonRect(bar, button) {
    const fallback = {
      left: button.offsetLeft,
      top: button.offsetTop,
      width: button.offsetWidth,
      height: button.offsetHeight,
    };
    try {
      const barMatrix = new DOMMatrixReadOnly(getComputedStyle(bar).transform || 'none');
      const buttonMatrix = new DOMMatrixReadOnly(getComputedStyle(button).transform || 'none');
      if (!barMatrix.isIdentity || !buttonMatrix.isIdentity) return fallback;

      const barRect = bar.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const barStyle = getComputedStyle(bar);
      return {
        left: rect.left - barRect.left - (Number.parseFloat(barStyle.borderLeftWidth) || 0),
        top: rect.top - barRect.top - (Number.parseFloat(barStyle.borderTopWidth) || 0),
        width: rect.width,
        height: rect.height,
      };
    } catch {
      return fallback;
    }
  }

  /** 重建 DOM 前读取背景框此刻的实际位置（支持切换中再切换）。 */
  function readRenderedIndicatorRect() {
    const bar = navHost ? navHost.querySelector('.nav-bar') : null;
    const indicator = navIndicatorEl(bar);
    if (!bar || !indicator || indicator.classList.contains('is-hidden')) return null;
    const barRect = bar.getBoundingClientRect();
    const rect = indicator.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      left: rect.left - barRect.left,
      top: rect.top - barRect.top,
      width: rect.width,
      height: rect.height,
    };
  }

  /**
   * 让背景框滑到当前选中的按钮。
   * fromRect / fromVisible 描述它上一次停留的位置；
   * 有上一个按钮时先瞬间放回原处，再过渡到新按钮，实现“从上一个滑过来”。
   */
  function positionNavIndicator(animate = true, fromRect = null, fromVisible = false) {
    const bar = navHost ? navHost.querySelector('.nav-bar') : null;
    const indicator = navIndicatorEl(bar);
    if (!bar || !indicator) return;
    const activeBtn = bar.querySelector('.nav-btn.is-active[data-nav-name]');
    if (!activeBtn) {
      indicator.classList.add('is-hidden');
      navIndicatorVisible = false;
      return;
    }
    const targetRect = measureNavButtonRect(bar, activeBtn);
    cancelAnimationFrame(indicatorFrame);
    const canSlide = Boolean(animate && fromVisible && fromRect);
    if (canSlide) {
      // 先回到上一个按钮的位置（不过渡），下一帧再滑到新按钮。
      setNavIndicatorRect(indicator, fromRect, false);
      void indicator.offsetWidth;
      indicatorFrame = requestAnimationFrame(() => {
        indicatorFrame = null;
        if (!indicator.isConnected) return;
        setNavIndicatorRect(indicator, targetRect, true);
      });
    } else {
      setNavIndicatorRect(indicator, targetRect, false);
    }
    navIndicatorRect = targetRect;
    navIndicatorVisible = true;
  }

  /** 导航栏会重建；选中图标先落在普通大小，下一帧平滑放大。 */
  function pulseActiveNavIcon() {
    const bar = navHost ? navHost.querySelector('.nav-bar') : null;
    const icon = bar ? bar.querySelector('.nav-btn.is-active:not(.nav-journeys) .nav-icon') : null;
    if (!icon) return;
    icon.style.transform = 'scale(0.92)';
    void icon.offsetWidth;
    window.requestAnimationFrame(() => {
      if (icon.isConnected) icon.style.transform = '';
    });
  }

  /** 窗口尺寸 / 语言 / 字体变化后，把背景框重新对齐到当前按钮。 */
  function repositionNavIndicator(animate = false) {
    if (!navHost || navHost.hidden) return;
    const bar = navHost.querySelector('.nav-bar');
    if (!bar) return;
    const activeBtn = bar.querySelector('.nav-btn.is-active[data-nav-name]');
    const indicator = navIndicatorEl(bar);
    if (!indicator) return;
    if (!activeBtn) {
      indicator.classList.add('is-hidden');
      navIndicatorVisible = false;
      return;
    }
    const targetRect = measureNavButtonRect(bar, activeBtn);
    setNavIndicatorRect(indicator, targetRect, animate);
    navIndicatorRect = targetRect;
    navIndicatorVisible = true;
  }

  function navBar() {
    const active = router.currentName;
    const isActive = (name) => (active === name ? ' is-active' : '');
    const createInner = drafts.labelActive
      ? t('draft.title')
      : '<img class="nav-create-icon" src="./logo.png" alt="" draggable="false">';
    const createClass = drafts.labelActive ? ' is-draft' : '';
    return `
      <button class="nav-create${createClass}" data-action="new" aria-label="${t('new.title')}">${createInner}</button>
      <nav class="nav-bar">
        <span class="nav-indicator is-hidden" aria-hidden="true"></span>
        <button class="nav-btn nav-journeys${isActive('home')}" data-action="current-journey" data-nav-name="home">
          ${navIcon('journeys')}<span class="nav-label">${t('nav.current')}</span>
        </button>
        <button class="nav-btn nav-memories${isActive('memories')}" data-action="memories" data-nav-name="memories">
          ${navIcon('memories')}<span class="nav-label">${t('nav.memories')}</span>
        </button>
        <button class="nav-btn nav-discover${isActive('discover')}" data-action="discover" data-nav-name="discover">
          ${navIcon('discover')}<span class="nav-label">${t('nav.discover')}</span>
        </button>
        <button class="nav-btn nav-me${isActive('me')}" data-action="me" data-nav-name="me">
          ${navIcon('me')}<span class="nav-label">${t('nav.me')}</span>
        </button>
      </nav>`;
  }

  /**
   * 发现页：展示当前或最近行程目的地里的有趣去处。
   * 想法还没定下来，先留白。
   */
  // 点击非“+”导航按钮时，导航条整体短时放大；松手后回弹，模拟实体按压感。
  const pressNavBar = () => {
    const bar = navHost?.querySelector('.nav-bar');
    if (bar) bar.classList.add('is-pressing');
  };
  const releaseNavBar = () => {
    const bar = navHost?.querySelector('.nav-bar');
    if (bar) bar.classList.remove('is-pressing');
  };
  navHost?.addEventListener('pointerdown', (event) => {
    const btn = event.target.closest('.nav-btn:not(.nav-create)');
    if (!btn || !navHost?.contains(btn)) return;
    pressNavBar();
  });
  navHost?.addEventListener('pointerup', releaseNavBar);
  navHost?.addEventListener('pointercancel', releaseNavBar);
  navHost?.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse' || event.buttons === 0) releaseNavBar();
  });


  function expandForAction(target) {
    const bar = target.closest('.nav-bar');
    if (!bar || !navCompact) return false;
    const navBtn = target.closest('.nav-btn[data-nav-name]');
    cancelTap?.();
    cancelAnimationFrame(tapFrame);
    cancelTap = afterTransition(bar, () => {
      cancelTap = null;
      // 等导航展开并完成布局后再触发一次，离开页面会取消。
      tapFrame = requestAnimationFrame(() => {
        tapFrame = null;
        if (target.isConnected) target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
    }, true);
    setNavCompact(false, navBtn);
    if (navBtn) {
      for (const item of bar.querySelectorAll('.nav-btn[data-nav-name]')) {
        item.classList.toggle('is-active', item === navBtn);
      }
    }
    return true;
  }

  function reset() {
    disposeView();
    navCompact = false;
    navIndicatorRect = null;
    navIndicatorVisible = false;
    navHost?.classList.remove('is-compact');
  }

  return {
    renderNavBar, setNavCompact, bindNavScrollBehavior, updateNavHeight, repositionNavIndicator,
    scheduleNavIndicatorReposition, expandForAction, disposeView, reset,
  };
};
