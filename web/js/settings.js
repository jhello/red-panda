'use strict';

(window.RedPanda = window.RedPanda || {}).createSettings = function createSettings({
  STORAGE, app, state, localRepository, getLocale, t, themeSwitcher, getRegionPrefs, regionSettingsPanel,
  esc, fmtDate, fmtDay, parseDayLocal, toast, showError, hideError, setBusy, parseRoute, navigate,
  replaceHash, remoteApi, ensureServer, cacheUser, refreshAccountSettings, planner, showInlineConfirm,
  closeInlineConfirm, captureScrollPosition, restoreScrollPosition, render, currentPage,
}) {
  const MAP_PROVIDERS = ['amap', 'google'];
  const MAP_LAYERS = ['standard', 'satellite'];
  function currentMapProvider() {
    const saved = localStorage.getItem(STORAGE.mapProvider);
    return MAP_PROVIDERS.includes(saved) ? saved : 'amap';
  }
  function currentMapLayer() {
    const saved = localStorage.getItem(STORAGE.mapLayer);
    return MAP_LAYERS.includes(saved) ? saved : 'standard';
  }
  function saveMapLayer(layer) {
    localStorage.setItem(STORAGE.mapLayer, MAP_LAYERS.includes(layer) ? layer : 'standard');
  }

  function footprintHexMap(places) {
    // Equal Earth projection (Šavrič/Patterson/Jenny) world-land mask, rendered as a hex mosaic.
    const rows = [
      '...............................#############...............##............................',
      '........................########....######...........#..#.########.##....................',
      '...............####################################.###.##...............................',
      '...............################.#..###...#....###############################............',
      '...............#############...###............############################.#.............',
      '.............##....##########.###..........##.##.######################....#.............',
      '....................##############.........###############################..#............',
      '...................#############.#..........##############################...............',
      '...................##############............#############################...............',
      '..................############.............########..##.##################.#.............',
      '..................###########..............##..#########.################...#............',
      '.................###########...............#.##..#.#####################.#.#.............',
      '..................##########...............#####.....####################..#.............',
      '..................########................###############################................',
      '..................#####...#...............################################...............',
      '..................####...#...............################.###############................',
      '....................##...##..............###################..###########................',
      '...................###.#..##.............##################...###..###.#.................',
      '.....................###.................##################....##...###...#..............',
      '......................###...............#################......#....###...#..............',
      '........................#..#.............###############.#.....##....###.................',
      '........................######...........################......##.....#..................',
      '..........................#####...........################.......#.......................',
      '..........................######...............##########...........##...#...............',
      '..........................#######..............#########.............##.#####............',
      '.........................#########.............########..............##.###..#...........',
      '.........................###########............#######...............##.####.###........',
      '.........................###########............#######...............##.......###.......',
      '..........................###########...........#######.........................##.......',
      '..........................##########............#######......................#.#.........',
      '...........................#########............#######..#..................##.##........',
      '.#######################################################################################.',
      '............................########............######..#.................#######...#....',
      '............................#######.............#####..#................#########........',
      '............................######...............####...................#########........',
      '............................######..............#####..................##########........',
      '.............................#####...............###....................#########........',
      '............................#####................##....................##..####..........',
      '.............................####...........................................###..........',
      '............................###....................................................#.....',
      '.............................###..................................................#......',
      '.............................##..........................................................',
      '..............................##.........................................................',
      '..............................#..........................................................'
    ].map((r) => r.padEnd(89, '.').slice(0, 89));
    const land = [];
    rows.forEach((row, y) => { for (let x = 0; x < row.length; x += 1) if (row[x] === '#') land.push([x, y]); });
    const hash = (text) => {
      let h = 2166136261;
      for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
      return h >>> 0;
    };
    const lit = new Set();
    const labels = new Map();
    (places || []).forEach((journey, idx) => {
      const name = String(journey.destination || journey.name || '').trim();
      if (!name || !land.length) return;
      let pick = hash(name.toLowerCase()) % land.length;
      for (let step = 0; step < land.length && lit.has(`${land[pick][0]}-${land[pick][1]}`); step += 1) pick = (pick + 7) % land.length;
      const key = `${land[pick][0]}-${land[pick][1]}`;
      lit.add(key);
      if (!labels.has(key)) labels.set(key, name);
      // spread a second neighbor for denser feel on later items
      if ((idx % 3) === 2) {
        const [cx, cy] = land[pick];
        const neighbors = [[1,0],[-1,0],[0,1],[0,-1],[1,-1],[-1,1]];
        const n = neighbors[hash(name + '|n') % neighbors.length];
        const nk = `${cx + n[0]}-${cy + n[1]}`;
        if (rows[cy + n[1]] && rows[cy + n[1]][cx + n[0]] === '#') lit.add(nk);
      }
    });
    const r = 4.6;
    const w = Math.sqrt(3) * r;
    const h = 2 * r;
    const pad = 5;
    const width = pad * 2 + w * rows[0].length + w / 2;
    const height = pad * 2 + h * 1.5 * (rows.length - 1) + h;
    const pts = Array.from({ length: 6 }, (_, i) => {
      const a = (Math.PI / 180) * (60 * i - 30);
      return `${(r * Math.cos(a)).toFixed(2)},${(r * Math.sin(a)).toFixed(2)}`;
    }).join(' ');
    let cells = '';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        if (row[x] !== '#') continue;
        const cx = pad + w * (x + (y % 2 ? 0.5 : 0)) + w / 2;
        const cy = pad + h * 0.75 * y + h / 2;
        const key = `${x}-${y}`;
        const on = lit.has(key);
        const label = labels.get(key);
        cells += `<g transform="translate(${cx.toFixed(2)} ${cy.toFixed(2)})"><polygon class="hex-cell${on ? ' lit' : ''}" points="${pts}">${label ? `<title>${esc(label)}</title>` : ''}</polygon></g>`;
      }
    });
    return `<svg class="footprint-hex-map" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" role="img" aria-label="${esc(t('me.worldFootprints'))}" preserveAspectRatio="xMidYMid meet">${cells}</svg>`;
  }

  function renderMe() {
    const session = state.session;
    const current = currentPage();
    const places = (state.journeys || []).filter((journey) => journey.destination || journey.name);
    const destinationCount = n => t(n === 1 ? 'me.destination' : 'me.destinations', { n });
    const displayName = state.user?.displayName || state.user?.email?.split('@')[0] || t('nav.me');
    const quickIcon = (name) => {
      if (name === 'origin') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.2-5.2-6.2-10.1A6.2 6.2 0 0 1 12 4.7a6.2 6.2 0 0 1 6.2 6.2C18.2 15.8 12 21 12 21Z"/><circle cx="12" cy="10.8" r="2.5"/></svg>';
      if (name === 'documents') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.8h7l4.2 4.2v12.2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.8a1 1 0 0 1 1-1Z"/><path d="M14 3.8v4.2h4.2"/><path d="M9 13h6M9 16.5h6"/></svg>';
      if (name === 'language') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5a14 14 0 0 1 0 17M12 3.5a14 14 0 0 0 0 17"/></svg>';
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="4.7" cy="9.9" rx="1.9" ry="2.3" transform="rotate(-28 4.7 9.9)"/><ellipse cx="9.2" cy="5.9" rx="1.9" ry="2.4" transform="rotate(-12 9.2 5.9)"/><ellipse cx="14.8" cy="5.9" rx="1.9" ry="2.4" transform="rotate(12 14.8 5.9)"/><ellipse cx="19.3" cy="9.9" rx="1.9" ry="2.3" transform="rotate(28 19.3 9.9)"/><path d="M12 12c-3.1 0-5.2 2.3-5.2 4.8 0 1.8 1.3 3 3 3 1.1 0 1.6-.7 2.2-.7s1.1.7 2.2.7c1.7 0 3-1.2 3-3 0-2.5-2.1-4.8-5.2-4.8Z"/></svg>';
    };
    app.innerHTML = `<div class="screen me-screen"><header class="me-head"><button type="button" class="me-name-edit" id="me-name-edit">${esc(displayName)}</button></header><main class="page me-page"><div class="me-quick-actions" aria-label="${esc(t('settings.title'))}"><button class="me-quick-action" data-action="settings-section" data-section="origin"><span class="me-quick-icon">${quickIcon('origin')}</span><span class="me-quick-label">${esc(t('settings.originTitle'))}</span></button><button class="me-quick-action" data-action="settings-section" data-section="documents"><span class="me-quick-icon">${quickIcon('documents')}</span><span class="me-quick-label">${esc(t('settings.documentsTitle'))}</span></button><button class="me-quick-action" data-action="settings-section" data-section="language"><span class="me-quick-icon">${quickIcon('language')}</span><span class="me-quick-label">${esc(t('settings.languageTitle'))}</span></button><button class="me-quick-action" data-action="settings"><span class="me-quick-icon">${quickIcon('settings')}</span><span class="me-quick-label">${esc(t('settings.title'))}</span></button></div><button class="footprint-card" data-action="journeys"><div class="footprint-copy"><strong>${t('me.footprints')}</strong><span id="footprint-count">${destinationCount(places.length)}</span></div><div class="footprint-map" id="footprint-map" aria-label="${t('me.worldFootprints')}">${footprintHexMap(places)}</div><p>${t('me.footprintsSub')}</p></button></main></div>`;

    const nameButton = document.getElementById('me-name-edit');
    nameButton?.addEventListener('click', () => {
      const originalName = state.user?.displayName || state.user?.email?.split('@')[0] || t('nav.me');
      const input = document.createElement('input');
      input.className = 'me-name-input';
      input.type = 'text';
      input.maxLength = 40;
      input.autocomplete = 'nickname';
      input.setAttribute('aria-label', t('me.editNickname'));
      input.value = originalName;
      nameButton.hidden = true;
      nameButton.parentElement.insertBefore(input, nameButton.nextSibling);
      input.focus();
      input.select();

      let saving = false;
      const restoreName = (name) => {
        if (input.isConnected) input.remove();
        nameButton.textContent = name;
        nameButton.hidden = false;
      };
      const saveName = async () => {
        if (saving || !input.isConnected) return;
        const nextName = input.value.trim();
        if (!nextName) {
          toast(t('me.nicknameEmpty'), 'error');
          input.focus();
          return;
        }
        if (nextName === originalName) {
          restoreName(originalName);
          return;
        }
        saving = true;
        input.disabled = true;
        try {
          const result = await localRepository.updateProfile({ displayName: nextName });
          if (session !== state.session) return;
          state.user = { ...state.user, displayName: result.displayName };
          cacheUser(state.user);
          if (!current() || !input.isConnected) return;
          restoreName(result.displayName);
          toast(t('me.nicknameSaved'));
        } catch (error) {
          if (session !== state.session || !input.isConnected) return;
          saving = false;
          input.disabled = false;
          toast(error.message, 'error');
          input.focus();
          input.select();
        }
      };
      input.addEventListener('blur', saveName);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        if (event.key === 'Escape') { event.preventDefault(); restoreName(originalName); }
      });
    });

    localRepository.listJourneys().then(({ journeys }) => {
      if (!current() || parseRoute().name !== 'me') return;
      state.journeys = journeys;
      const count = document.getElementById('footprint-count');
      const map = document.getElementById('footprint-map');
      const placesNow = (journeys || []).filter((journey) => journey.destination || journey.name);
      if (count) count.textContent = destinationCount(placesNow.length);
      if (map) map.innerHTML = footprintHexMap(placesNow);
    }).catch(() => {});
  }

  function bindAccountPullRefresh() {
    const session = state.session;
    const page = document.querySelector('.account-security-page');
    const status = document.getElementById('account-refresh-status');
    if (!page || !status) return;
    let startY = null;
    let armed = false;
    const atTop = () => {
      const screen = page.closest('.screen');
      return screen ? screen.scrollTop <= 0 : window.scrollY <= 0 && document.documentElement.scrollTop <= 0;
    };
    page.addEventListener('touchstart', (event) => {
      if (!atTop() || event.target.closest('input,button,textarea,select')) { startY = null; return; }
      startY = event.touches[0]?.clientY ?? null;
      armed = false;
    }, { passive: true });
    page.addEventListener('touchmove', (event) => {
      if (startY === null || !atTop()) return;
      const distance = (event.touches[0]?.clientY ?? startY) - startY;
      if (distance < 0) return;
      if (distance >= 58) {
        armed = true;
        status.hidden = false;
        status.textContent = t('account.pullRefresh');
        if (event.cancelable) event.preventDefault();
      }
    }, { passive: false });
    const finish = async () => {
      if (startY === null) return;
      startY = null;
      if (!armed) { status.hidden = true; return; }
      status.hidden = false;
      status.textContent = t('account.refreshing');
      try {
        await refreshAccountSettings({ notify: true });
        if (session === state.session && status.isConnected) {
          status.textContent = t('account.refreshed');
          settingsTimeout(() => { if (status.isConnected) status.hidden = true; }, 900);
        }
      } catch (error) {
        if (session === state.session && status.isConnected) {
          status.hidden = true;
          toast(error.message, 'error');
        }
      }
    };
    page.addEventListener('touchend', finish, { passive: true });
    page.addEventListener('touchcancel', finish, { passive: true });
  }

  const settingsTimers = new Set();
  function settingsTimeout(callback, ms) {
    const id = setTimeout(() => {
      settingsTimers.delete(id);
      callback();
    }, ms);
    settingsTimers.add(id);
  }

  let documentsPage = null;
  let originPicker = null;
  function disposeSettings() {
    for (const id of settingsTimers) clearTimeout(id);
    settingsTimers.clear();
    documentsPage?.dispose();
    documentsPage = null;
    originPicker?.dispose();
    originPicker = null;
  }

  function renderSettings({ publicView = false, refreshProfile = true } = {}) {
    disposeSettings();
    const session = state.session;
    const route = parseRoute();
    const section = route.section || '';
    if (section === 'data') { replaceHash('#/database'); render(); return; }
    if (publicView) {
      const emailChanged = route.query.emailChanged === '1';
      app.innerHTML = `<div class="screen settings-screen"><main class="page settings-page email-result-page"><section class="email-verified-result" role="status"><span class="email-result-check" aria-hidden="true">✓</span><h1>${emailChanged ? t('settings.emailUpdated') : t('settings.title')}</h1><p>${emailChanged ? t('settings.emailUpdatedBody') : t('settings.publicSub')}</p>${emailChanged ? `<p class="email-result-note">${t('settings.returnToApp')}</p>` : ''}<button class="btn primary block" data-action="login">${emailChanged ? t('settings.goSignIn') : t('settings.goLogin')}</button></section></main></div>`;
      return;
    }
    if (!publicView && !section) {
      const entries = [['theme',t('settings.themeTitle'),'theme'],['account-security',t('settings.accountSecurity'),'person'],['data',t('settings.dataBackup'),'data'],['about',t('settings.aboutTitle'),'about']];
      const iconSvg = (icon) => {
        if (icon === 'globe') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>';
        if (icon === 'theme') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2Z"/></svg>';
        if (icon === 'person') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c.6-4 3.2-6 7.5-6s6.9 2 7.5 6"/></svg>';
        if (icon === 'origin') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/></svg>';
        if (icon === 'data') return '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>';
        if (icon === 'documents') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/></svg>';
        if (icon === 'about') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 10v6M12 7h.01"/></svg>';
        return icon;
      };
      app.innerHTML = `<div class="screen settings-screen"><main class="page settings-page"><div class="settings-group">${entries.map(([id,label,icon])=>`<button class="system-row" data-action="settings-section" data-section="${id}"><span class="system-icon">${iconSvg(icon)}</span><span>${label}</span><b>›</b></button>`).join('')}</div></main></div>`;
      return;
    }
    const sectionTitles = {
      language: t('settings.languageTitle'),
      theme: t('settings.themeTitle'),
      'account-security': t('settings.accountSecurity'),
      origin: t('settings.originTitle'),
      documents: t('settings.documentsTitle'),
      data: t('settings.dataBackup'),
      about: t('settings.aboutTitle'),
    };

    const panel = (id, html) => (section === id || (publicView && id === 'language')) ? html : '';
    const pendingEmailActive = Boolean(state.user?.pendingEmail && Date.parse(state.user.pendingEmailExpiresAt || '') > Date.now());
    const pendingResetActive = Boolean(state.user?.pendingResetExpiresAt && Date.parse(state.user.pendingResetExpiresAt) > Date.now());
    const emailChangedNotice = section === 'account-security' && route.query.emailChanged === '1';
    app.innerHTML = `
      <div class="screen settings-screen">
        <main class="page settings-page settings-detail${section === 'account-security' ? ' account-security-page' : ''}${section === 'about' ? ' about-page' : ''}">
          ${emailChangedNotice ? `<div class="email-updated-banner" role="status"><strong>${t('settings.emailUpdated')}</strong><span>${t('settings.emailUpdatedShort')}</span></div>` : ''}
          ${section === 'account-security' ? `<div class="account-refresh-status" id="account-refresh-status" role="status" hidden></div>` : ''}
          ${panel('language', regionSettingsPanel())}
          ${panel('theme', `<section class="card panel settings-choice-panel theme-panel">${themeSwitcher()}</section>`)}
          ${panel('origin', `<section class="card panel origin-panel">
            <div id="origin-list" class="origin-address-list"></div>
            <button class="btn primary block" type="button" id="origin-add">＋ ${esc(t('settings.originAdd'))}</button>
            <button class="btn ghost block origin-select-cancel" id="origin-select-cancel" type="button" data-action="plan-addr-cancel" hidden>${esc(t('common.cancel'))}</button>
            <p class="form-error" id="origin-error" hidden></p>
          </section>
          <div id="origin-picker" class="origin-picker" hidden>
            <div class="origin-picker-head">
              <button type="button" class="btn ghost" id="origin-picker-back">${esc(t('settings.originPickerCancel'))}</button>
              <div class="origin-picker-provider" role="group" aria-label="${esc(t('settings.originMapProvider'))}">
                <button type="button" class="origin-picker-provider-btn${currentMapProvider() === 'amap' ? ' active' : ''}" data-map-provider="amap">${esc(t('settings.mapProviderAmap'))}</button>
                <button type="button" class="origin-picker-provider-btn${currentMapProvider() === 'google' ? ' active' : ''}" data-map-provider="google">${esc(t('settings.mapProviderGoogle'))}</button>
              </div>
              <button type="button" class="btn primary" id="origin-picker-confirm" disabled>${esc(t('settings.originPickerConfirm'))}</button>
            </div>
            <div id="origin-picker-body" class="origin-picker-body">
              <div class="origin-picker-map-wrap">
                <div id="origin-picker-map" class="origin-picker-map"></div>
                <div class="origin-picker-center-pin" aria-hidden="true"></div>
                <button type="button" class="origin-picker-layer${currentMapLayer() === 'satellite' ? ' is-satellite' : ''}" id="origin-picker-layer" aria-label="${esc(currentMapLayer() === 'satellite' ? t('settings.mapLayerSwitchToStandard') : t('settings.mapLayerSwitchToSatellite'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg><span class="origin-picker-layer-text">${esc(currentMapLayer() === 'satellite' ? t('settings.mapLayerSatellite') : t('settings.mapLayerStandard'))}</span></button>
                <button type="button" class="origin-picker-locate" id="origin-picker-locate" aria-label="${esc(t('settings.originLocateCurrent'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
              </div>
              <div id="origin-picker-drag" class="origin-picker-drag" role="separator" aria-label="${esc(t('settings.originDragAdjust'))}"><span></span></div>
              <div class="origin-picker-list-panel">
                <div class="origin-picker-search"><input id="origin-picker-query" type="search" placeholder="${esc(t('settings.originSearchPlaceholder'))}" /></div>
                <div class="origin-picker-list-body">
                  <div id="origin-picker-pois" class="origin-picker-pois"></div>
                  <div id="origin-picker-search-results" class="origin-picker-search-results" hidden></div>
                </div>
              </div>
            </div>
          </div>`)}
          ${publicView ? `<section class="card panel"><p class="panel-sub">${t('settings.publicSub')}</p><button class="btn primary block" data-action="login">${t('settings.goLogin')}</button></section>` : ''}
          ${panel('account-security', `<section class="account-settings-group account-profile-group"><h2 class="settings-group-heading">${t('settings.accountInfo')}</h2><div class="current-email-block"><span class="account-field-title">${t('settings.email')}</span><strong>${esc(state.user.email || '—')}</strong></div><form id="email-form" class="account-edit-form" novalidate><label class="account-edit-field"><span>${t('settings.newEmail')}</span><input name="email" type="email" maxlength="254" inputmode="email" autocomplete="email" placeholder="${t('settings.newEmailPlaceholder')}" required /></label><p class="form-error" id="email-error" hidden></p><button class="btn primary account-action" type="submit">${t('settings.sendVerificationEmail')}</button></form><div id="pending-email-status" class="pending-email-status" ${pendingEmailActive?'':'hidden'}><button class="status-close-btn" type="button" data-dismiss-status="pending-email-status" aria-label="${t('settings.close')}">×</button><strong>${t('settings.verificationSentTo')} ${esc(pendingEmailActive ? state.user.pendingEmail : '')}</strong><p>${t('settings.verificationHint', { date: pendingEmailActive ? fmtDate(state.user.pendingEmailExpiresAt) : '' })}</p><small>${t('settings.verificationNote')}</small><p>${t('pending.resendHint')}</p><button class="btn ghost block account-action" id="resend-email-btn" type="button">${t('pending.resend')}</button></div></section><section class="account-settings-group"><h2 class="settings-group-heading">${t('settings.passwordTitle')}</h2><p class="panel-sub">${t('settings.passwordSub')}</p><form id="password-form" class="form compact" novalidate><label class="field"><span>${t('settings.currentPassword')}</span><input name="currentPassword" type="password" maxlength="128" autocomplete="current-password" placeholder="${t('settings.currentPlaceholder')}" required /></label><label class="field"><span>${t('reset.newPasswordLabel')}</span><input name="newPassword" type="password" minlength="8" maxlength="128" autocomplete="new-password" placeholder="${t('auth.passwordPlaceholderRegister')}" required /></label><label class="field"><span>${t('reset.confirmLabel')}</span><input name="confirm" type="password" maxlength="128" autocomplete="new-password" placeholder="${t('auth.confirmPlaceholder')}" required /></label><p class="form-error" id="password-error" hidden></p><p class="form-ok" id="password-ok" hidden></p><button class="btn primary block account-action" type="submit">${t('settings.updatePassword')}</button></form></section><section class="account-settings-group"><h2 class="settings-group-heading">${t('settings.resetPassword')}</h2><p class="panel-sub">${t('settings.resetPasswordSub')}</p><div id="pending-reset-status" class="pending-email-status pending-reset-status" ${pendingResetActive?'':'hidden'}><button class="status-close-btn" type="button" data-dismiss-status="pending-reset-status" aria-label="${t('settings.close')}">×</button><strong>${t('forgot.sentTo',{email:state.user.email || ''})}</strong><p>${t('forgot.expires',{date:fmtDate(state.user.pendingResetExpiresAt)})}</p><small>${t('forgot.notReceived')}</small><button class="btn ghost block account-action" id="resend-reset-btn" type="button">${t('forgot.resend')}</button></div><button class="btn ghost block account-action" id="reset-password-btn" type="button">${t('forgot.submit')}</button></section><section class="account-settings-group account-logout-group"><button class="btn account-logout block" data-action="logout">${t('home.logout')}</button></section>`) }
          ${panel('documents', '<section id="documents-panel"></section>')}
          ${panel('data', `<section class="card panel"><p class="panel-sub">${t('settings.dataSub')}</p><button class="btn ghost block" data-action="database-open">${t('settings.openDatabase')}</button></section>`)}
          ${panel('about', `<section class="card panel about-panel"><img class="about-icon" src="logo.png" alt="${esc(t('settings.aboutTitle'))}" /><h2 class="about-name">${esc(t('settings.aboutName'))}</h2><p class="about-tagline">${esc(t('auth.tagline'))}</p><p class="about-meta">${esc(t('settings.versionLabel'))}<br>${esc(window.REDPANDA_CONFIG?.version || '1.0.0')}</p><div class="about-links"><span class="about-link-label">${esc(t('settings.projectHome'))}</span><a class="about-link-value about-link-open" href="https://github.com/jhello/red-panda" target="_blank" rel="noopener noreferrer">https://github.com/jhello/red-panda</a><span class="about-link-label">${esc(t('settings.contactAuthor'))}</span><button class="about-link-value about-link-copy" type="button" data-action="copy-text" data-value="jianghang2020@gmail.com">jianghang2020@gmail.com</button></div></section>`)}
        </main>
      </div>`;

    const settingsScreen = app.firstElementChild;
    const current = currentPage();
    const settingsActive = () => current() && settingsScreen.isConnected;
    if (section === 'documents') {
      documentsPage = window.RedPanda.bindDocuments({
        settingsActive, localRepository, getLocale, t, getRegionPrefs, esc, fmtDay, parseDayLocal, toast,
        parseRoute, navigate, replaceHash, showInlineConfirm, closeInlineConfirm, render,
      });
    }

    app.querySelectorAll('[data-dismiss-status]').forEach((button) => {
      button.addEventListener('click', () => {
        const target = document.getElementById(button.dataset.dismissStatus);
        if (target) target.hidden = true;
      });
    });

    if (!publicView && section === 'account-security') {
      if (refreshProfile && state.token) refreshAccountSettings().catch(() => {});
      bindAccountPullRefresh();
    }

    const emailForm = document.getElementById('email-form');
    emailForm?.addEventListener('submit', async (event) => {
      event.preventDefault(); hideError('email-error');
      const email = emailForm.elements.email.value.trim();
      if (!email) { showError('email-error', t('settings.errEmailEmpty')); return; }
      const button = emailForm.querySelector('button[type="submit"]'); setBusy(button, true, t('busy.sending'));
      try {
        if (!(await ensureServer()) || !settingsActive()) return;
        const result = await remoteApi('/api/me/email', { method: 'PUT', body: { email, locale: getLocale() } });
        if (session !== state.session) return;
        state.user = { ...state.user, pendingEmail: result.pendingEmail || null, pendingEmailExpiresAt: result.pendingEmailExpiresAt || null };
        cacheUser(state.user);
        if (!settingsActive()) return;
        emailForm.reset();
        if (result.pendingEmail) { toast(t('settings.emailSentToast')); renderSettings({ refreshProfile: false }); }
        else { toast(t('settings.emailCancelledToast')); renderSettings({ refreshProfile: false }); }
      } catch (error) { if (settingsActive()) showError('email-error', error.message); }
      finally { if (button.isConnected) setBusy(button, false); }
    });

    const resendEmailButton = document.getElementById('resend-email-btn');
    resendEmailButton?.addEventListener('click', async () => {
      const email = state.user?.pendingEmail;
      if (!email) return;
      const scroll = captureScrollPosition();
      setBusy(resendEmailButton, true, t('pending.sending'));
      try {
        if (!(await ensureServer()) || !settingsActive()) return;
        const result = await remoteApi('/api/me/email', { method: 'PUT', body: { email, locale: getLocale() } });
        if (session !== state.session) return;
        state.user = { ...state.user, pendingEmail: result.pendingEmail || null, pendingEmailExpiresAt: result.pendingEmailExpiresAt || null };
        cacheUser(state.user);
        if (!settingsActive()) return;
        toast(t('settings.emailResentToast'));
        renderSettings({ refreshProfile: false });
        restoreScrollPosition(scroll);
      } catch (error) {
        if (settingsActive()) toast(error.message, 'error');
      } finally {
        if (resendEmailButton.isConnected) setBusy(resendEmailButton, false);
      }
    });

    if (section === 'account-security' && pendingEmailActive) {
      const pendingEmail = state.user.pendingEmail;
      const pendingExpiresAt = Date.parse(state.user.pendingEmailExpiresAt);
      settingsTimeout(() => {
        if (!settingsActive() || state.user?.pendingEmail !== pendingEmail ||
            Date.parse(state.user.pendingEmailExpiresAt) !== pendingExpiresAt || Date.now() < pendingExpiresAt) return;
        state.user = { ...state.user, pendingEmail: null, pendingEmailExpiresAt: null };
        cacheUser(state.user);
        if (parseRoute().name === 'settings' && parseRoute().section === 'account-security') renderSettings({ refreshProfile: false });
      }, Math.max(1, pendingExpiresAt - Date.now() + 50));
    }

    if (section === 'account-security' && pendingResetActive) {
      const resetExpiry = state.user.pendingResetExpiresAt;
      const resetExpiresAt = Date.parse(resetExpiry);
      settingsTimeout(() => {
        if (!settingsActive() || state.user?.pendingResetExpiresAt !== resetExpiry || Date.now() < resetExpiresAt) return;
        state.user = { ...state.user, pendingResetExpiresAt: null };
        cacheUser(state.user);
        if (parseRoute().name === 'settings' && parseRoute().section === 'account-security') renderSettings({ refreshProfile: false });
      }, Math.max(1, resetExpiresAt - Date.now() + 50));
    }

    const passwordForm = document.getElementById('password-form');
    if (section === 'origin') {
      originPicker = window.RedPanda.bindOriginPicker({
        state, session, settingsActive, t, esc, STORAGE, MAP_PROVIDERS,
        currentMapProvider, currentMapLayer, saveMapLayer, cacheUser, showError, hideError, toast,
        applyPlanAddressPick: planner.applyPlanAddressPick, getPlanAddressRequest: () => planner.addressRequest,
        cancelPlanAddressPick: planner.cancelPlanAddressPick,
        localRepository, remoteApi,
      });
    }

    if (passwordForm) {
      passwordForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        hideError('password-error');
        const ok = document.getElementById('password-ok');
        ok.hidden = true;

        const currentPassword = passwordForm.currentPassword.value;
        const newPassword = passwordForm.newPassword.value;
        if (!currentPassword) return showError('password-error', t('settings.errCurrent'));
        if (newPassword.length < 8) return showError('password-error', t('settings.errNewLength'));
        if (newPassword !== passwordForm.confirm.value) {
          return showError('password-error', t('settings.errNewConfirm'));
        }

        const button = passwordForm.querySelector('button[type="submit"]');
        setBusy(button, true, t('busy.updating'));
        try {
          await remoteApi('/api/me/password', {
            method: 'PUT',
            body: { currentPassword, newPassword },
          });
          if (!settingsActive()) return;
          passwordForm.reset();
          ok.textContent = t('settings.updatedOk');
          ok.hidden = false;
          toast(t('settings.updatedToast'));
        } catch (error) {
          if (settingsActive()) showError('password-error', error.message);
        } finally {
          setBusy(button, false);
        }
      });
    }

    const resetPasswordButtons = [
      document.getElementById('reset-password-btn'),
      document.getElementById('resend-reset-btn'),
    ].filter(Boolean);
    resetPasswordButtons.forEach((resetPasswordButton) => {
      resetPasswordButton.addEventListener('click', async () => {
        const email = state.user?.email;
        if (!email) return;
        const scroll = captureScrollPosition();
        setBusy(resetPasswordButton, true, t('forgot.sending'));
        try {
          if (!(await ensureServer()) || !settingsActive()) return;
          const result = await remoteApi('/api/me/password-reset', {
            method: 'POST',
            body: { locale: getLocale() },
          });
          if (session !== state.session) return;
          state.user = { ...state.user, pendingResetExpiresAt: result.pendingResetExpiresAt };
          cacheUser(state.user);
          if (!settingsActive()) return;
          toast(t('forgot.sent'));
          renderSettings({ refreshProfile: false });
          restoreScrollPosition(scroll);
        } catch (error) {
          if (settingsActive()) toast(error.message, 'error');
        } finally {
          if (resetPasswordButton.isConnected) setBusy(resetPasswordButton, false);
        }
      });
    });
  }

  return {
    renderMe, renderSettings, disposeSettings,
    closePicker: () => originPicker?.closePicker(),
    closeOpenDocCountryPickers: () => documentsPage?.closeOpenDocCountryPickers(),
  };
};
