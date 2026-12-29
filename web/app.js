(() => {
  'use strict';

  if (window.RedPanda?.loadFailed) return;

  const scriptBase = document.currentScript?.src || location.href;

  // If an older worker or HTTP cache served pre-split HTML, start its matching
  // entry while v94 installs, or load the split modules when no worker owns it.
  if (!window.RedPanda) {
    if (navigator.serviceWorker?.controller) startOldDocument().catch(loadModules);
    else loadModules();
    return;
  }

  async function matchLegacyEntry() {
    const names = (await caches.keys())
      .filter((name) => /^red-panda-shell-v\d+$/.test(name) && name !== 'red-panda-shell-v94')
      .sort((a, b) => Number(b.slice(17)) - Number(a.slice(17)));
    const entryUrl = new URL('app.js', scriptBase).href;
    for (const cacheName of names) {
      const match = await caches.match(entryUrl, { cacheName }) || await caches.match('./app.js', { cacheName });
      if (match?.ok) return match;
    }
    return null;
  }

  async function startOldDocument() {
    if (!scriptBase.startsWith('http')) return loadModules();
    const previous = await matchLegacyEntry();
    if (!previous?.ok) return loadModules();
    const script = document.createElement('script');
    script.src = URL.createObjectURL(await previous.blob());
    script.onload = () => URL.revokeObjectURL(script.src);
    script.onerror = () => {
      URL.revokeObjectURL(script.src);
      loadModules();
    };
    document.body.appendChild(script);
  }

  function loadModules() {
    const ns = (window.RedPanda = {});
    const modules = ['api', 'maps', 'router', 'session', 'documents', 'journeys', 'memories', 'drafts', 'planner', 'database', 'auth', 'settings', 'navigation'];
    for (const path of [...modules.map(name => `js/${name}.js`), 'app.js?v=94']) {
      const script = document.createElement('script');
      script.async = false;
      script.onerror = () => { ns.loadFailed = true; };
      script.src = new URL(path, scriptBase).href;
      document.body.appendChild(script);
    }
  }

  const STORAGE = {
    token: 'red-panda.token',
    server: 'red-panda.server',
    user: 'red-panda.user',
    lang: 'red-panda.lang',
    theme: 'red-panda.theme',
    dateFormat: 'red-panda.date-format',
    timeFormat: 'red-panda.time-format',
    currency: 'red-panda.currency',
    groupSeparator: 'red-panda.group-separator',
    decimalSeparator: 'red-panda.decimal-separator',
    mapProvider: 'red-panda.map-provider',
    mapLayer: 'red-panda.map-layer',
  };

  const app = document.getElementById('app');
  const overlayHost = document.getElementById('app-overlay');
  const navHost = document.getElementById('app-nav');
  const toastEl = document.getElementById('toast');

  const state = {
    ready: false,
    session: 0,
    token: localStorage.getItem(STORAGE.token) || '',
    user: null,
    server: '',
    journeys: [],
    currentJourney: null,
    currentJourneyId: null,
    memoryJourneyId: null,
    authTab: 'login',
    tripAnchorId: null,
    recycleJourneys: [],
    // null = unknown, true = reachable, false = offline.
    online: null,
  };

  class ApiError extends Error {
    constructor(message, status = 0, code = 'error') {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
  }

  const {
    I18N,
    LOCALE_KEYS,
    resolveKey,
    normalizeLocaleTag,
  } = window.RedPandaI18n;

  const {
    normalizePreferences: normalizeRegionPreferences,
    formatCurrency: formatRegionCurrency,
    formatDate: formatRegionDate,
    formatDateTime: formatRegionDateTime,
    formatNumber: formatRegionNumber,
  } = window.RedPandaRegion;

  const REGION_STORAGE_KEYS = {
    dateFormat: STORAGE.dateFormat,
    timeFormat: STORAGE.timeFormat,
    currency: STORAGE.currency,
    groupSeparator: STORAGE.groupSeparator,
    decimalSeparator: STORAGE.decimalSeparator,
  };
  const REGION_KEYS = Object.keys(REGION_STORAGE_KEYS);
  const REGION_SYSTEM = 'system';

  const localRepository = window.RedPandaStorage.createLocalStorage({
    getUser: () => state.user,
    getSession: () => state.session,
    getLocale: () => getLocale(),
    applySavedLocale: (savedLocale) => {
      const rawSaved = localStorage.getItem(STORAGE.lang);
      if (!rawSaved && savedLocale) {
        const normalized = savedLocale === 'system' ? 'system' : normalizeLocaleTag(savedLocale);
        if (normalized) {
          currentLocale = normalized === 'system' ? detectSystemLocale() : normalized;
          localStorage.setItem(STORAGE.lang, normalized);
          applyDocumentLocale();
        }
      } else if (rawSaved === 'system') {
        currentLocale = detectSystemLocale();
        applyDocumentLocale();
      }
    },
    applySavedRegion: (savedProfile) => applySavedRegionFromProfile(savedProfile),
    t: (key, vars) => t(key, vars),
    ApiError,
  });
  // A legacy worker or partial load may leave an older storage.js or missing module.
  // Stop before binding events and let the HTML load its matching entry.
  const requiredFactories = [
    'createRouter', 'createNavigation', 'createRemoteApi', 'createSession', 'createDrafts',
    'createJourneys', 'createMemories', 'createPlanner', 'createAuth', 'createDatabase', 'createSettings',
  ];
  if (!localRepository.listJourneys || requiredFactories.some(name => typeof window.RedPanda?.[name] !== 'function')) {
    if (window.RedPanda) window.RedPanda.loadFailed = true;
    return;
  }
  const {
    updateDraft,
    clearMediaObjectUrls,
  } = localRepository;

  // ---- i18n ----------------------------------------------------------------

  let currentLocale = null;

  function detectSystemLocale() {
    const tags = [
      navigator.languages?.[0],
      navigator.language,
      (() => { try { return new Intl.DateTimeFormat().resolvedOptions().locale; } catch { return ''; } })(),
    ];
    for (const tag of tags) {
      const match = normalizeLocaleTag(tag);
      if (match) return match;
    }
    // Unknown system languages fall back to English.
    return 'en';
  }

  function detectLocale() {
    const rawSaved = localStorage.getItem(STORAGE.lang);
    if (rawSaved === 'system') return detectSystemLocale();
    const saved = normalizeLocaleTag(rawSaved);
    if (saved) return saved;
    // No explicit choice means follow the system language.
    return detectSystemLocale();
  }

  function getLocale() {
    if (!currentLocale) currentLocale = detectLocale();
    return currentLocale;
  }

  function applyDocumentLocale() {
    const dict = I18N[getLocale()] || I18N.zh;
    document.documentElement.lang = dict.documentLang;
    document.title = dict.documentTitle;
  }

  // ---- theme --------------------------------------------------------------

  const THEME_MODES = ['system', 'light', 'dark'];
  const THEME_META = { light: '#f6f6f4', dark: '#121212' };
  const systemThemeQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function normalizeThemeMode(mode) {
    return THEME_MODES.includes(mode) ? mode : 'system';
  }

  function getThemeMode() {
    return normalizeThemeMode(localStorage.getItem(STORAGE.theme));
  }

  function systemPrefersDark() {
    try {
      if (window.AndroidTheme?.isSystemDark) return Boolean(window.AndroidTheme.isSystemDark());
    } catch {
      // Fall through to the Web API when the native bridge is unavailable.
    }
    return Boolean(systemThemeQuery?.matches);
  }

  function resolvedTheme() {
    const mode = getThemeMode();
    return mode === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : mode;
  }

  /** Apply the saved appearance to the document, status bar and HTML meta tag. */
  function applyTheme() {
    const mode = getThemeMode();
    const theme = resolvedTheme();
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.themeMode = mode;
    root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META[theme]);
    try {
      window.AndroidTheme?.apply?.(mode, theme === 'dark');
    } catch {
      // A missing or older native bridge must never break the web UI.
    }
  }

  function setThemeMode(mode) {
    if (!THEME_MODES.includes(mode) || mode === getThemeMode()) return;
    const scroll = captureScrollPosition();
    const focusedMode = document.activeElement?.dataset?.themeChoice || '';
    localStorage.setItem(STORAGE.theme, mode);
    applyTheme();
    // 主题切换只换配色，不需要播放页面入场动画，也不应该丢失滚动位置。
    render({ animate: false });
    restoreScrollPosition(scroll);
    if (focusedMode) {
      app.querySelector(`[data-theme-choice="${focusedMode}"]`)?.focus({ preventScroll: true });
    }
  }

  if (systemThemeQuery) {
    const onSystemThemeChange = () => {
      if (getThemeMode() === 'system') applyTheme();
    };
    if (systemThemeQuery.addEventListener) systemThemeQuery.addEventListener('change', onSystemThemeChange);
    else if (systemThemeQuery.addListener) systemThemeQuery.addListener(onSystemThemeChange);
  }

  // Android tells the page when the system switches between light and dark while
  // the app stays alive (the activity keeps uiMode in configChanges).
  window.__redPandaSystemThemeChanged = () => {
    if (getThemeMode() === 'system') applyTheme();
  };

  // Android reports the status-bar height when the plan page goes full bleed.
  window.__redPandaTopInset = (dp) => {
    const value = Math.max(0, Number(dp) || 0);
    document.documentElement.style.setProperty('--status-h', `${value}px`);
  };

  // 系统/输入法改变 insets（输入法开合、系统栏出现消失）后，导航栏的底部
  // 留白可能变化，重新实测导航高度并重新贴位离线提示条与草稿浮层。
  (function wrapRedPandaInsets() {
    const previous = window.__redPandaInsets;
    let lastInsetsKey = null;
    window.__redPandaInsets = function (insets) {
      if (typeof previous === 'function') previous(insets);
      if (typeof requestAnimationFrame !== 'function') return;
      const insetsKey = ['left', 'right', 'bottom']
        .map((key) => Math.max(0, Number(insets?.[key]) || 0))
        .join(':');
      const insetsChanged = insetsKey !== lastInsetsKey;
      lastInsetsKey = insetsKey;
      requestAnimationFrame(() => {
        if (!navHost?.querySelector('.nav-bar')) return;
        updateNavHeight();
        // 路由切换也会重复发送 insets；不能因此打断正在滑动的选中背景。
        if (insetsChanged) repositionNavIndicator(false);
        positionDraftLayer();
      });
    };
  })();

  function setLocale(locale) {
    const followingSystem = locale === 'system';
    if (!followingSystem && !LOCALE_KEYS.includes(locale)) return;
    const scroll = captureScrollPosition();
    const focusedLang = document.activeElement?.dataset?.lang || '';
    currentLocale = followingSystem ? detectSystemLocale() : locale;
    localStorage.setItem(STORAGE.lang, followingSystem ? 'system' : locale);
    applyDocumentLocale();
    // 状态区保存的是取文案的函数，而不是已经渲染好的字符串；切换语言后立即重绘，
    // 避免出现「德语界面里残留英文 Import cancelled」之类的混合文案。
    database.renderBackupStatus();
    if (state.token && state.user) {
      state.user = { ...state.user, locale: currentLocale };
      cacheUser(state.user);
      localRepository.updateProfile({ locale: currentLocale }).catch(() => {});
    }
    // 语言切换只是换一套文案，不需要播放页面入场动画，也不应该丢失滚动位置。
    render({ animate: false });
    renderInlineConfirm();
    restoreScrollPosition(scroll);
    if (focusedLang) {
      app.querySelector(`[data-lang="${focusedLang}"]`)?.focus({ preventScroll: true });
    }
  }

  function t(key, vars = {}) {
    const dict = I18N[getLocale()] || I18N.zh;
    let text = resolveKey(dict, key);
    if (text === undefined) text = resolveKey(I18N.zh, key);
    if (text === undefined || typeof text === 'object') text = key;
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
    return text;
  }

  function systemSwitchMarkup(kind, key, title, active) {
    return `
      <label class="region-switch">
        <input type="checkbox" role="switch" data-system-switch data-system-kind="${kind}" data-system-key="${key}" aria-checked="${active}" aria-label="${esc(title)}" ${active ? 'checked' : ''} />
        <span class="region-switch-track" aria-hidden="true"><span class="region-switch-thumb"></span></span>
        <span class="region-switch-label">${esc(t('settings.regionFollowSystem'))}</span>
      </label>`;
  }

  function languageSwitcher() {
    const rawSaved = localStorage.getItem(STORAGE.lang);
    const followingSystem = rawSaved === null || rawSaved === 'system';
    const active = getLocale();
    return `
      ${systemSwitchMarkup('language', '', t('lang.label'), followingSystem)}
      ${followingSystem ? '' : `<div class="language-choice-list" role="radiogroup" aria-label="${esc(t('lang.label'))}">
        ${LOCALE_KEYS.map((key) => `<button type="button" class="language-choice${key === active ? ' is-selected' : ''}" data-lang="${key}" role="radio" aria-checked="${key === active}"><span class="language-choice-name">${I18N[key].langName}</span><span class="language-radio" aria-hidden="true"></span></button>`).join('')}
      </div>`}
    `;
  }

  function authLanguageSwitcher() {
    const active = getLocale();
    return `<div class="lang-switch auth-language-switch" role="group" aria-label="${t('lang.label')}">${LOCALE_KEYS.map((key) => `<button type="button" class="lang-opt${key === active ? ' active' : ''}" data-lang="${key}" aria-pressed="${key === active}">${I18N[key].langName}</button>`).join('')}</div>`;
  }

  function themeSwitcher() {
    const active = getThemeMode();
    const options = [
      ['system', t('settings.themeSystem')],
      ['light', t('settings.themeLight')],
      ['dark', t('settings.themeDark')],
    ];
    return `
      <div class="language-choice-list" role="radiogroup" aria-label="${t('settings.themeTitle')}">
        ${options.map(([mode, label]) => `<button type="button" class="language-choice${mode === active ? ' is-selected' : ''}" data-theme-choice="${mode}" role="radio" aria-checked="${mode === active}"><span class="language-choice-name">${label}</span><span class="language-radio" aria-hidden="true"></span></button>`).join('')}
      </div>`;
  }

  // ---- language & region --------------------------------------------------

  function getRawRegionPreferences() {
    const raw = {};
    for (const [key, storageKey] of Object.entries(REGION_STORAGE_KEYS)) {
      const value = localStorage.getItem(storageKey);
      if (value) raw[key] = value;
    }
    return raw;
  }

  function isRegionFollowingSystem(key) {
    if (!Object.prototype.hasOwnProperty.call(REGION_STORAGE_KEYS, key)) return false;
    const value = localStorage.getItem(REGION_STORAGE_KEYS[key]);
    return value === null || value === '' || value === REGION_SYSTEM || (key === 'dateFormat' && value === 'locale');
  }

  function getRegionPrefs() {
    // Missing values follow the system. Explicit choices are never overwritten
    // when the user switches app language.
    const stored = getRawRegionPreferences();
    for (const key of REGION_KEYS) if (!stored[key]) stored[key] = REGION_SYSTEM;
    return normalizeRegionPreferences(stored, getLocale());
  }

  function applySavedRegionFromProfile(profile) {
    if (!profile) return;
    for (const [key, storageKey] of Object.entries(REGION_STORAGE_KEYS)) {
      const saved = profile[key];
      if (!localStorage.getItem(storageKey) && saved) localStorage.setItem(storageKey, saved);
    }
  }

  function saveRegionPreferences(rawPrefs, prefs) {
    for (const key of REGION_KEYS) {
      const raw = rawPrefs[key] || REGION_SYSTEM;
      localStorage.setItem(REGION_STORAGE_KEYS[key], raw);
    }
    if (state.token && state.user) {
      localRepository.updateProfile(prefs).catch(() => {});
    }
  }

  function setRegionPreference(key, value) {
    if (!Object.prototype.hasOwnProperty.call(REGION_STORAGE_KEYS, key)) return;
    const current = getRegionPrefs();
    const raw = getRawRegionPreferences();
    const desired = { ...raw };
    for (const name of REGION_KEYS) if (!desired[name]) desired[name] = REGION_SYSTEM;
    desired[key] = value;
    // Whichever control the user just touched wins; move the other role to the
    // alternative symbol so grouping and decimals stay distinguishable.
    if (key === 'groupSeparator' && value !== REGION_SYSTEM && desired.groupSeparator === current.decimalSeparator) {
      desired.decimalSeparator = value === ',' ? '.' : ',';
    }
    if (key === 'decimalSeparator' && value !== REGION_SYSTEM && desired.decimalSeparator === current.groupSeparator) {
      desired.groupSeparator = value === ',' ? '.' : ',';
    }
    const next = normalizeRegionPreferences(desired, getLocale());
    const scroll = captureScrollPosition();
    saveRegionPreferences(desired, next);
    // Region choices only change display formatting, so redraw without the
    // page entrance animation and keep the current scroll position.
    render({ animate: false });
    restoreScrollPosition(scroll);
    const selector = {
      dateFormat: '[data-region-date].is-selected',
      timeFormat: '[data-region-time].is-selected',
      currency: '[data-region-currency].is-selected',
      groupSeparator: '[data-region-group].is-selected',
      decimalSeparator: '[data-region-decimal].is-selected',
    }[key];
    app.querySelector(selector)?.focus({ preventScroll: true });
  }

  function regionChoiceList(attribute, title, active, options) {
    return `
      <div class="language-choice-list region-choice-list" role="radiogroup" aria-label="${esc(title)}">
        ${options.map(([value, label]) => `<button type="button" class="language-choice${value === active ? ' is-selected' : ''}" data-region-${attribute}="${esc(value)}" role="radio" aria-checked="${value === active}"><span class="language-choice-name">${label}</span><span class="language-radio" aria-hidden="true"></span></button>`).join('')}
      </div>`;
  }

  function isNumberFormatFollowingSystem() {
    return isRegionFollowingSystem('groupSeparator') && isRegionFollowingSystem('decimalSeparator');
  }

  function setNumberFormat(mode) {
    const current = getRegionPrefs();
    const raw = getRawRegionPreferences();
    const desired = { ...raw };
    for (const name of REGION_KEYS) if (!desired[name]) desired[name] = REGION_SYSTEM;
    const locale = getLocale();
    if (mode === 'system') {
      desired.groupSeparator = REGION_SYSTEM;
      desired.decimalSeparator = REGION_SYSTEM;
    } else {
      const systemNext = normalizeRegionPreferences({ ...desired, groupSeparator: REGION_SYSTEM, decimalSeparator: REGION_SYSTEM }, locale);
      desired.groupSeparator = desired.groupSeparator === REGION_SYSTEM || !desired.groupSeparator
        ? systemNext.groupSeparator
        : desired.groupSeparator;
      desired.decimalSeparator = desired.decimalSeparator === REGION_SYSTEM || !desired.decimalSeparator
        ? systemNext.decimalSeparator
        : desired.decimalSeparator;
      if (desired.groupSeparator === desired.decimalSeparator) {
        desired.groupSeparator = current.groupSeparator === ',' ? '.' : ',';
      }
    }
    const next = normalizeRegionPreferences(desired, locale);
    const scroll = captureScrollPosition();
    saveRegionPreferences(desired, next);
    render({ animate: false });
    restoreScrollPosition(scroll);
  }

  function regionNumberFormatSetting() {
    const active = isNumberFormatFollowingSystem();
    return `
      <div class="region-setting">
        ${systemSwitchMarkup('number', '', t('settings.regionNumberTitle'), active)}
        ${active ? '' : `
          <div class="region-number-row">
            <span class="region-number-label">${esc(t('settings.regionGroupSeparatorTitle'))}</span>
            ${regionChoiceList('group', t('settings.regionGroupSeparatorTitle'), getRegionPrefs().groupSeparator, [
              [',', esc(t('settings.regionSeparatorComma'))],
              ['.', esc(t('settings.regionSeparatorDot'))],
            ])}
            <span class="region-number-label">${esc(t('settings.regionDecimalSeparatorTitle'))}</span>
            ${regionChoiceList('decimal', t('settings.regionDecimalSeparatorTitle'), getRegionPrefs().decimalSeparator, [
              [',', esc(t('settings.regionSeparatorComma'))],
              ['.', esc(t('settings.regionSeparatorDot'))],
            ])}
          </div>`}
      </div>`;
  }

  function regionSetting(key, title, customMarkup) {
    const active = isRegionFollowingSystem(key);
    return `
      <div class="region-setting">
        ${systemSwitchMarkup('region', key, title, active)}
        ${active ? '' : customMarkup}
      </div>`;
  }

  function regionSettingsPanel() {
    const prefs = getRegionPrefs();
    const locale = I18N[getLocale()].dateLocale;
    const sampleDate = new Date(2026, 11, 1, 15, 45);
    const previewDateTime = formatRegionDateTime(sampleDate, {
      locale,
      dateFormat: prefs.dateFormat,
      timeFormat: prefs.timeFormat,
    });
    const previewAmount = formatRegionCurrency(1234567.89, { ...prefs, locale });
    return `
      <section class="card panel settings-choice-panel region-panel">
        <div class="region-section">
          <h2 class="settings-group-heading">${esc(t('settings.regionLanguageTitle'))}</h2>
          ${languageSwitcher()}
        </div>
        <div class="region-section">
          <h2 class="settings-group-heading">${esc(t('settings.regionDateFormatTitle'))}</h2>
          ${regionSetting('dateFormat', t('settings.regionDateFormatTitle'), regionChoiceList('date', t('settings.regionDateFormatTitle'), prefs.dateFormat, [
            ['ymd', esc(t('settings.regionDateFormatYmd'))],
            ['dmy', esc(t('settings.regionDateFormatDmy'))],
            ['mdy', esc(t('settings.regionDateFormatMdy'))],
          ]))}
        </div>
        <div class="region-section">
          <h2 class="settings-group-heading">${esc(t('settings.regionTimeFormatTitle'))}</h2>
          ${regionSetting('timeFormat', t('settings.regionTimeFormatTitle'), regionChoiceList('time', t('settings.regionTimeFormatTitle'), prefs.timeFormat, [
            ['24h', esc(t('settings.regionTimeFormat24'))],
            ['12h', esc(t('settings.regionTimeFormat12'))],
          ]))}
        </div>
        <div class="region-section">
          <h2 class="settings-group-heading">${esc(t('settings.regionCurrencyTitle'))}</h2>
          ${regionSetting('currency', t('settings.regionCurrencyTitle'), regionChoiceList('currency', t('settings.regionCurrencyTitle'), prefs.currency, [
            ['CNY', esc(t('settings.regionCurrencyCny'))],
            ['EUR', esc(t('settings.regionCurrencyEur'))],
            ['USD', esc(t('settings.regionCurrencyUsd'))],
            ['CHF', esc(t('settings.regionCurrencyChf'))],
          ]))}
        </div>
        <div class="region-section">
          <h2 class="settings-group-heading">${esc(t('settings.regionNumberTitle'))}</h2>
          ${regionNumberFormatSetting()}
        </div>
        <div class="region-preview" role="group" aria-label="${esc(t('settings.regionPreviewTitle'))}">
          <h2 class="settings-group-heading">${esc(t('settings.regionPreviewTitle'))}</h2>
          <div class="region-preview-row"><span>${esc(t('settings.regionPreviewDateTime'))}</span><strong>${esc(previewDateTime)}</strong></div>
          <div class="region-preview-row"><span>${esc(t('settings.regionPreviewAmount'))}</span><strong>${esc(previewAmount)}</strong></div>
        </div>
      </section>`;
  }

  // ---- utilities ----------------------------------------------------------

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => {
      switch (char) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        case "'":
          return '&#39;';
        default:
          return char;
      }
    });
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return fmtDay(iso);
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    const prefs = getRegionPrefs();
    return formatRegionDateTime(date, {
      locale: I18N[getLocale()].dateLocale,
      dateFormat: prefs.dateFormat,
      timeFormat: prefs.timeFormat,
    });
  }

  function fmtDay(iso) {
    if (!iso) return '';
    const date = parseDayLocal(iso);
    if (Number.isNaN(date.getTime())) return '';
    return formatRegionDate(date, {
      locale: I18N[getLocale()].dateLocale,
      dateFormat: getRegionPrefs().dateFormat,
    });
  }

  /** Parse a plain `YYYY-MM-DD` as a local calendar day to avoid UTC off-by-one. */
  function parseDayLocal(iso) {
    const raw = String(iso ?? '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? new Date(NaN) : d;
  }

  /** Format a date + 24h time as local `YYYY-MM-DDTHH:mm`, then apply region settings. */
  function fmtDateTimeSetting(day, time) {
    const d = String(day || '').trim();
    const tm = String(time || '').trim();
    if (!d) return tm;
    const dt = new Date(`${d}T${tm || '00:00'}`);
    if (Number.isNaN(dt.getTime())) return `${d} ${tm}`.trim();
    const prefs = getRegionPrefs();
    return formatRegionDateTime(dt, {
      locale: I18N[getLocale()].dateLocale,
      dateFormat: prefs.dateFormat,
      timeFormat: prefs.timeFormat,
    });
  }

  /** Number formatted with the user's decimal + grouping settings. */
  function fmtNumber(value, options = {}) {
    const prefs = getRegionPrefs();
    return formatRegionNumber(value, {
      ...prefs,
      locale: I18N[getLocale()].dateLocale,
      ...options,
    });
  }

  /** Currency formatted with the user's currency + number settings. */
  function fmtCurrency(value, options = {}) {
    const prefs = getRegionPrefs();
    return formatRegionCurrency(value, {
      ...prefs,
      locale: I18N[getLocale()].dateLocale,
      ...options,
    });
  }

  function normalizeServer(value) {
    let text = String(value ?? '').trim();
    if (!text) return '';
    if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
    try {
      const url = new URL(text);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    } catch {
      return '';
    }
  }

  function defaultServer() {
    const configured = normalizeServer(window.REDPANDA_CONFIG?.defaultServer || '');
    if (configured) return configured;
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      return normalizeServer(location.origin);
    }
    return '';
  }

  function currentServer() {
    return normalizeServer(localStorage.getItem(STORAGE.server) || defaultServer());
  }

  function toast(message, type = 'info') {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.dataset.type = type;
    toastEl.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toastEl.classList.remove('show'), 2800);
  }

  function copyText(text) {
    if (!text) return;
    if (window.AndroidClipboard && typeof window.AndroidClipboard.copyToClipboard === 'function') {
      try { window.AndroidClipboard.copyToClipboard(text); return; } catch (error) {}
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
      return;
    }
    fallbackCopyText(text);
  }

  function fallbackCopyText(text) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '0';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    } catch (error) {}
  }

  function showError(id, message) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
  }

  function hideError(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }

  function setBusy(button, busy, label = t('common.pleaseWait')) {
    if (!button) return;
    if (busy) {
      button.dataset.idleLabel = button.textContent;
      button.textContent = label;
      button.disabled = true;
    } else {
      button.textContent = button.dataset.idleLabel || button.textContent;
      button.disabled = false;
    }
  }

  const router = window.RedPanda.createRouter({ render, closeInlineConfirm });
  const { parseRoute, navigate, navigateTab, goBack, replaceHash, isTabHash } = router;

  const network = window.RedPanda.createRemoteApi({
    state, ApiError, getLocale, t, toast, render,
    checkSession: session => checkSession(session),
    clearToken: () => clearToken(),
    syncSession: () => syncSession(),
  });
  const { remoteApi, pingServer, ensureServer, connection, logoutRemote, resetNetworkToast } = network;

  const {
    readCachedUser, cacheUser, applyImportedProfile, checkSession, hydrateAccount, clearToken, signIn, cancelLogin,
    syncSession, refreshAccountSettings, hasSyncedSession, doLogout,
  } = window.RedPanda.createSession({
    state, STORAGE, ApiError, app, navHost, t, toast, router, render, renderSettings: options => renderSettings(options),
    remoteApi, logoutRemote, resetNetworkToast, localRepository, resetAccountViews,
    setDrafts: items => drafts.setDrafts(items),
  });

  const drafts = window.RedPanda.createDrafts({
    overlayHost, navHost, state, updateDraft, t, esc, fmtDate, toast, navigate, navigateTab, isTabHash,
  });
  const { renderDraftOverlay, leaveOverlayTo, positionDraftLayer } = drafts;

  const navigation = window.RedPanda.createNavigation({ navHost, state, t, router, drafts, activeScreen });
  const {
    renderNavBar, setNavCompact, bindNavScrollBehavior, updateNavHeight, repositionNavIndicator,
    scheduleNavIndicatorReposition,
  } = navigation;

  const journeys = window.RedPanda.createJourneys({
    app, state, localRepository, getLocale, t, esc, fmtDate, fmtDay, parseDayLocal, fmtDateTimeSetting,
    toast, showError, hideError, setBusy, parseRoute, navigate, remoteApi, ensureServer, renderInlineConfirm,
    showInlineConfirm, topbar, syncScreenFade, originLabel, bindNavScrollBehavior, currentPage,
  });
  const {
    journeyRange, selectedTimeText, journeyDestinations, isJourneyOngoing, isJourneyFuture,
    renderTrip, disposeTripStage, renderTripStage, renderBorderCheck, renderTripLuggage,
    renderTripShare, renderTripNotes, renderRecycleBin, renderJourneys, renderJourneyDetail,
    renderJourneyView, renderJourneyEdit, deleteCurrentJourney,
  } = journeys;

  const { renderMemories, renderMemoryDetail, saveMemory, generateRecap, deleteMemory } = window.RedPanda.createMemories({
    app, state, ApiError, localRepository, getLocale, t, esc, fmtDate, fmtDay, toast, setBusy,
    navigate, remoteApi, renderInlineConfirm, showInlineConfirm, ensureServer, topbar,
    journeyRange, journeyDestinations, currentPage,
  });

  const planner = window.RedPanda.createPlanner({
    app, state, ApiError, I18N, formatRegionDate, localRepository, getLocale, t, getRegionPrefs,
    esc, fmtDay, fmtDateTimeSetting, toast, setBusy, router, navigate, goBack, remoteApi, ensureServer,
    cacheUser, selectedTimeText, drafts, originLabel, renderNavBar, currentPage,
  });
  const {
    planState, resetPlanState, renderNewJourney, paintPlanTab, disposePlanView,
  } = planner;

  const { renderSetup, renderAuth, renderPending, renderForgot, renderResetPassword } = window.RedPanda.createAuth({
    STORAGE, app, toastEl, state, getLocale, t, authLanguageSwitcher, esc, fmtDate, normalizeServer,
    defaultServer, toast, showError, hideError, setBusy, router, parseRoute, navigate, replaceHash,
    remoteApi, pingServer, ensureServer, signIn, cancelLogin, clearToken, render, init, currentPage,
  });

  const database = window.RedPanda.createDatabase({
    app, state, ApiError, t, esc, toast, checkSession, localRepository, currentPage, applyImportedProfile,
  });

  const settings = window.RedPanda.createSettings({
    STORAGE, app, state, localRepository, getLocale, t, themeSwitcher, getRegionPrefs, regionSettingsPanel,
    esc, fmtDate, fmtDay, parseDayLocal, toast, showError, hideError, setBusy, parseRoute, navigate,
    replaceHash, remoteApi, ensureServer, cacheUser, refreshAccountSettings, planner, showInlineConfirm,
    closeInlineConfirm, captureScrollPosition, restoreScrollPosition, render, currentPage,
  });
  const { renderMe, renderSettings, disposeSettings } = settings;

  function resetAccountViews() {
    leavePage();
    navigation.reset();
    clearTimeout(toast._timer);
    toastEl?.classList.remove('show');
    database.reset();
    planner.reset();
    drafts.closeDraftOverlay();
    closeInlineConfirm();
    if (overlayHost) overlayHost.replaceChildren();
  }

  // Inline confirmation replaces every native blocking prompt. It is just a
  // card in the current page, so the rest of the app stays usable.
  let pendingInlineConfirm = null;

  function renderInlineConfirm() {
    const host = document.getElementById('delete-confirm');
    if (!host) return;
    if (!pendingInlineConfirm) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    host.innerHTML = `
      <div class="inline-confirm">
        <p>${esc(pendingInlineConfirm.message())}</p>
        <div class="inline-confirm-actions">
          <button type="button" class="btn ghost" data-action="inline-confirm-no">${esc(t('common.cancel'))}</button>
          <button type="button" class="btn danger" data-action="inline-confirm-yes">${esc(t('common.confirm'))}</button>
        </div>
      </div>`;
  }

  function showInlineConfirm(message, onConfirm) {
    pendingInlineConfirm = { message, onConfirm, session: state.session, hash: location.hash };
    renderInlineConfirm();
  }

  function closeInlineConfirm() {
    pendingInlineConfirm = null;
    renderInlineConfirm();
  }

  // ---- shared markup ------------------------------------------------------

  const brand = `
    <div class="brand">
      <img class="seal" src="logo.png" alt="${t('brand.alt')}" />
      <div class="brand-text">
        <span class="brand-cn">${t('brand.big')}</span>
      </div>
    </div>`;

  function topbar({ title = '', back = false, backAction = 'back', right = '' } = {}) {
    return `
      <header class="topbar">
        ${back ? `<button class="icon-btn" data-action="${backAction}" aria-label="${t('common.back')}">←</button>` : '<span class="topbar-lead"></span>'}
        <span class="topbar-title">${esc(title)}</span>
        <div class="topbar-right">${right}</div>
      </header>`;
  }

  function loadingScreen() {
    return `
      <div class="screen center-screen">
        <div class="loading">
          <img class="seal seal-lg pulse" src="logo.png" alt="${t('brand.alt')}" />
          <p class="muted">${t('loading')}</p>
        </div>
      </div>`;
  }

  // ---- page edge fade -----------------------------------------------------

  const SCREEN_FADE = 28;
  let fadeScreen = null;
  let fadeScrollSource = null;
  let screenResizeObserver = null;

  function activeScreen() {
    return app.querySelector(':scope > .screen');
  }

  /** 只给真正被截断的上下边缘加渐隐；短页面保持原样。 */
  function syncScreenFade() {
    const screen = fadeScreen;
    if (!screen) return;
    // Trip page scrolls inside current trip; apply the same edge fades to that panel.
    const tripSide = screen.querySelector('#trip-side-current');
    const scrollSource = tripSide || screen;
    const fadeTarget = tripSide || screen;
    const stage = screen.querySelector('#trip-stage');
    const tripPulling = stage && (stage.dataset.pullZone || stage.classList.contains('menu-mode'));
    const overflow = Math.max(0, scrollSource.scrollHeight - scrollSource.clientHeight);
    const scrollable = overflow > 2;
    if (fadeTarget !== screen) screen.classList.remove('screen-edge-fade');
    fadeTarget.classList.toggle('screen-edge-fade', scrollable && !tripPulling);
    if (!scrollable || tripPulling) {
      fadeTarget.style.setProperty('--screen-fade-bottom', '0px');
      if (tripPulling) fadeTarget.style.setProperty('--screen-fade-top', '0px');
      return;
    }
    // 顶部固定从通知栏处淡入；只有底部随滚动位置变化。
    const bottom = Math.min(SCREEN_FADE, Math.max(0, overflow - scrollSource.scrollTop));
    fadeTarget.style.setProperty('--screen-fade-bottom', `${bottom}px`);
  }

  function bindScreenFade(screen) {
    if (screen === fadeScreen) return;
    if (fadeScrollSource) {
      fadeScrollSource.removeEventListener('scroll', syncScreenFade);
      fadeScrollSource.classList.remove('screen-edge-fade');
    } else if (fadeScreen) {
      fadeScreen.removeEventListener('scroll', syncScreenFade);
    }
    if (fadeScreen) {
      fadeScreen.classList.remove('screen-scroll', 'screen-edge-fade');
    }
    fadeScrollSource = null;
    if (screenResizeObserver) {
      screenResizeObserver.disconnect();
      screenResizeObserver = null;
    }
    fadeScreen = null;
    // 登录、加载和创建旅程页有自己的布局，保持原样。
    if (!screen || screen.matches('.auth-screen, .center-screen, .plan-screen')) return;
    fadeScreen = screen;
    const scrollSource = screen.querySelector('#trip-side-current') || screen;
    const isTrip = Boolean(screen.querySelector('#trip-side-current'));
    fadeScrollSource = scrollSource;
    screen.classList.add('screen-scroll');
    if (isTrip) screen.classList.remove('screen-edge-fade');
    scrollSource.addEventListener('scroll', syncScreenFade, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      screenResizeObserver = new ResizeObserver(syncScreenFade);
      for (const child of screen.children) screenResizeObserver.observe(child);
      if (isTrip) {
        screenResizeObserver.observe(scrollSource);
        for (const child of scrollSource.children) screenResizeObserver.observe(child);
      }
    }
  }

  function applyScreenFade() {
    bindScreenFade(activeScreen());
    syncScreenFade();
  }

  function captureScrollPosition() {
    return {
      x: window.scrollX,
      y: window.scrollY,
      screenTop: (fadeScreen || activeScreen())?.scrollTop || 0,
    };
  }

  function restoreScrollPosition(position) {
    if (!position) return;
    applyScreenFade();
    window.scrollTo(position.x || 0, position.y || 0);
    if (fadeScreen) fadeScreen.scrollTop = position.screenTop || 0;
    syncScreenFade();
  }

  // 直接调用 renderSettings() 等函数也会替换页面，统一在下一帧补上渐隐。
  new MutationObserver(() => requestAnimationFrame(applyScreenFade)).observe(app, { childList: true });

  // ---- rendering ----------------------------------------------------------

  let pageRevision = 0;
  function leavePage() {
    disposeSettings();
    disposeTripStage();
    disposePlanView();
    clearMediaObjectUrls();
    navigation.disposeView();
    bindScreenFade(null);
  }

  function render({ animate = true } = {}) {
    cancelLogin();
    pageRevision += 1;
    leavePage();
    document.body.classList.remove('trip-menu-open');
    document.documentElement.classList.toggle('is-locale-switching', !animate);
    if (!state.ready) {
      app.innerHTML = loadingScreen();
      renderNavBar();
      renderDraftOverlay();
      return;
    }

    const route = parseRoute();

    if (router.currentName === 'database' && route.name !== 'database') database.leave();
    if (router.currentName === 'new' && route.name !== 'new') planner.leave();
    planner.leaveOriginRoute(route);
    if (route.name === 'new') planner.enter();
    router.enter(route);

    if (!state.server) {
      renderNavBar();
      renderSetup();
      renderDraftOverlay();
      return;
    }
    // Password reset links work whether or not someone is signed in.
    if (route.name === 'reset-password') {
      renderNavBar();
      renderResetPassword(route.query);
      renderDraftOverlay();
      return;
    }
    // Arriving from a verification or reset email should show the signed-out screen.
    if (route.name === 'login' && (route.query.verified || route.query.verify || route.query.reset) && (state.token || state.user)) {
      clearToken();
      router.enter(route);
    }
    if (!state.token) {
      renderNavBar();
      switch (route.name) {
        case 'settings':
          renderSettings({ publicView: true });
          break;
        case 'register':
          renderAuth('register');
          break;
        case 'pending':
          renderPending(route.query);
          break;
        case 'forgot':
          renderForgot();
          break;
        default:
          renderAuth('login');
          break;
      }
      renderDraftOverlay();
      return;
    }
    if (!state.user) {
      // We could not verify the cached session (for example offline on first
      // launch after upgrading). Fall back to the login screen instead of an
      // error page; the token is kept and will be re-checked on next launch.
      renderNavBar();
      renderAuth('login');
      renderDraftOverlay();
      return;
    }

    switch (route.name) {
      case 'home':
        renderTrip();
        break;
      case 'trip': {
        const j = (state.journeys || []).find(x => String(x.id) === String(route.id));
        const mode = j ? (isJourneyOngoing(j) ? 'current' : (isJourneyFuture(j) ? 'future' : 'past')) : 'past';
        renderTripStage({ anchorId: route.id, mode });
        break;
      }
      case 'new':
        renderNewJourney();
        break;
      case 'journeys':
        renderJourneys();
        break;
      case 'journey':
        renderJourneyDetail(route.id, { edit: route.query.edit === '1' });
        break;
      case 'memories':
        if (route.id) renderMemoryDetail(route.id);
        else renderMemories();
        break;
      case 'me':
        renderMe();
        break;
      case 'settings':
        renderSettings();
        break;
      case 'database':
        database.renderDatabase();
        break;
      case 'discover':
        renderDiscover();
        break;
      case 'border-check':
        renderBorderCheck(route.id);
        break;
      case 'share':
        renderTripShare(route.id);
        break;
      case 'notes':
        renderTripNotes(route.id);
        break;
      case 'luggage':
        renderTripLuggage(route.id);
        break;
      case 'recycle-bin':
        renderRecycleBin();
        break;
      case 'login':
        history.replaceState(null, '', '#/');
        router.enter({ name: 'home', query: {} });
        renderTrip();
        break;
      default:
        history.replaceState(null, '', '#/');
        router.enter({ name: 'home', query: {} });
        renderTrip();
        break;
    }
    renderNavBar();
    // 草稿浮层浮在页面之上，每次重绘都要跟着刷新（语言切换、页面切换等）。
    renderDraftOverlay();
    bindNavScrollBehavior();
    applyScreenFade();
  }

  /** 单击加号：进入新建行程。 */
  function handleCreateTap() {
    setNavCompact(false);
    resetPlanState();
    navigate('#/new');
  }

  function originLabel(origin) {
    if (!origin) return '';
    return String(
      origin.name || origin.address ||
        [origin.district, origin.city, origin.province].filter(Boolean).join('') ||
        t('settings.positionFallback'),
    ).trim();
  }

  function renderDiscover() {
    app.innerHTML = `
      <div class="screen">
        <main class="page has-nav">
          <h1 class="page-title">${t('nav.discover')}</h1>
          <div class="empty">
            <span class="empty-mark">${t('nav.discoverMark')}</span>
            <p>${t('nav.discoverSoon')}</p>
          </div>
        </main>
      </div>`;
  }

  // Ignore work that finishes after navigation, re-render or account switch.
  function currentPage() {
    const session = state.session;
    const hash = location.hash;
    const revision = pageRevision;
    return () => session === state.session && hash === location.hash && revision === pageRevision;
  }

  function handleAction(event) {
    const langTarget = event.target.closest('[data-lang]');
    if (langTarget) {
      setLocale(langTarget.dataset.lang);
      return;
    }
    const langModeTarget = event.target.closest('[data-lang-mode="custom"]');
    if (langModeTarget) {
      setLocale(langModeTarget.dataset.langValue || getLocale());
      return;
    }
    const themeTarget = event.target.closest('[data-theme-choice]');
    if (themeTarget) {
      setThemeMode(themeTarget.dataset.themeChoice);
      return;
    }
    const regionNumberModeTarget = event.target.closest('[data-region-number-mode]');
    if (regionNumberModeTarget) {
      setNumberFormat(regionNumberModeTarget.dataset.regionNumberMode);
      return;
    }
    const regionModeTarget = event.target.closest('[data-region-mode]');
    if (regionModeTarget) {
      const key = regionModeTarget.dataset.regionKey;
      if (regionModeTarget.dataset.regionMode === 'system') setRegionPreference(key, REGION_SYSTEM);
      else {
        const current = getRegionPrefs()[key];
        setRegionPreference(key, key === 'dateFormat' && current === 'locale' ? 'ymd' : current);
      }
      return;
    }
    const regionTarget = event.target.closest('[data-region-date],[data-region-time],[data-region-currency],[data-region-group],[data-region-decimal]');
    if (regionTarget) {
      const { regionDate, regionTime, regionCurrency, regionGroup, regionDecimal } = regionTarget.dataset;
      if (regionDate !== undefined) setRegionPreference('dateFormat', regionDate);
      else if (regionTime !== undefined) setRegionPreference('timeFormat', regionTime);
      else if (regionCurrency !== undefined) setRegionPreference('currency', regionCurrency);
      else if (regionGroup !== undefined) setRegionPreference('groupSeparator', regionGroup);
      else if (regionDecimal !== undefined) setRegionPreference('decimalSeparator', regionDecimal);
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (navigation.expandForAction(target)) return;
    if (target.dataset.action.startsWith('plan-')) return planner.handleAction(target, event);
    if (database.handleAction(target.dataset.action)) return;
    switch (target.dataset.action) {
      case 'inline-confirm-no':
        closeInlineConfirm();
        break;
      case 'inline-confirm-yes': {
        const confirmation = pendingInlineConfirm;
        closeInlineConfirm();
        if (confirmation?.session === state.session && confirmation.hash === location.hash) confirmation.onConfirm();
        break;
      }
      case 'database-open':
        navigate('#/database');
        break;
      case 'settings-section':
        if (target.dataset.section === 'data') { navigate('#/database'); break; }
        replaceHash(`#/settings/${target.dataset.section}`);
        render();
        break;
      case 'settings-home':
        replaceHash('#/settings');
        render();
        break;
      case 'settings':
        navigate('#/settings');
        break;
      case 'copy-text': {
        const value = target.dataset.value || target.textContent.trim();
        copyText(value);
        toast(t('settings.copied'));
        break;
      }
      case 'me':
        if (drafts.isOpen) leaveOverlayTo('#/me');
        else navigateTab('#/me');
        break;
      case 'new': {
        if (target.classList.contains('nav-create')) {
          handleCreateTap();
          break;
        }
        resetPlanState();
        navigate('#/new');
        break;
      }
      case 'all-journeys':
      case 'journeys':
        if (drafts.isOpen) leaveOverlayTo('#/journeys');
        else navigate('#/journeys');
        break;
      case 'memories':
        if (drafts.isOpen) leaveOverlayTo('#/memories');
        else navigateTab('#/memories');
        break;
      case 'discover':
        if (drafts.isOpen) leaveOverlayTo('#/discover');
        else navigateTab('#/discover');
        break;
      case 'current-journey':
        // 行程页就是默认页面，和加号浮出草稿时的背景是同一页。
        state.tripAnchorId = null;
        if (drafts.isOpen) leaveOverlayTo('#/');
        else navigateTab('#/');
        break;
      case 'trip-open': {
        const id = target.dataset.journeyId;
        if (id) navigate(`#/journey/${id}`);
        break;
      }
      case 'trip-luggage': {
        const id = target.dataset.journeyId;
        navigate(id ? `#/luggage/${id}` : '#/luggage');
        break;
      }
      case 'trip-border-check': {
        const id = target.dataset.journeyId;
        navigate(id ? `#/border-check/${id}` : '#/border-check');
        break;
      }
      case 'trip-share': {
        const id = target.dataset.journeyId;
        navigate(id ? `#/share/${id}` : '#/share');
        break;
      }
      case 'trip-notes': {
        const id = target.dataset.journeyId;
        navigate(id ? `#/notes/${id}` : '#/notes');
        break;
      }
      case 'trip-delete-hold':
        // handled by pointer hold binding
        break;
      case 'recycle-bin':
        if (drafts.isOpen) leaveOverlayTo('#/recycle-bin');
        else navigate('#/recycle-bin');
        break;
      case 'recycle-restore': {
        const id = target.dataset.journeyId;
        if (!id) break;
        closeInlineConfirm();
        const current = currentPage();
        (async () => {
          try {
            await localRepository.restoreJourney(id);
            if (!current()) return;
            toast(t('trip.restoredToast'));
            renderRecycleBin();
          } catch (error) { if (current()) toast(error.message, 'error'); }
        })();
        break;
      }
      case 'recycle-delete-forever': {
        const id = target.dataset.journeyId;
        const j = (state.recycleJourneys || []).find(x=>String(x.id)===String(id));
        if (!j?.deleted_at) break;
        const current = currentPage();
        const name = j?.name || '';
        showInlineConfirm(() => t('trip.deleteForeverConfirm', { name }), async () => {
          try {
            await localRepository.purgeJourney(j.id, j.deleted_at);
            if (!current()) return;
            state.recycleJourneys = (state.recycleJourneys || []).filter(x=>String(x.id)!==String(id));
            state.journeys = (state.journeys || []).filter(x=>String(x.id)!==String(id));
            toast(t('trip.deletedForeverToast'));
            renderRecycleBin();
          } catch (error) {
            if (!current()) return;
            toast(error.message, 'error');
            if (error.code === 'record_changed') renderRecycleBin();
          }
        });
        break;
      }
      case 'memory-save':
        saveMemory();
        break;
      case 'memory-recap':
        generateRecap();
        break;
      case 'memory-delete':
        deleteMemory(target.dataset.memoryId);
        break;
      case 'home':
        navigateTab('#/');
        break;
      case 'back':
        goBack();
        break;
      case 'logout':
        doLogout();
        break;
      case 'login':
        navigate('#/login');
        break;
      case 'register':
        navigate('#/register');
        break;
      case 'forgot':
        navigate('#/forgot');
        break;
      case 'retry':
        init();
        break;
      case 'retry-journeys':
        renderJourneys();
        break;
      case 'retry-memories':
        if (state.memoryJourneyId != null) renderMemoryDetail(state.memoryJourneyId);
        else renderMemories();
        break;
      case 'retry-detail':
        if (state.currentJourneyId) renderJourneyDetail(state.currentJourneyId);
        break;
      case 'edit':
        if (state.currentJourney) renderJourneyEdit(state.currentJourney);
        break;
      case 'cancel-edit':
        if (state.currentJourney) renderJourneyView(state.currentJourney);
        else navigate('#/journeys');
        break;
      case 'delete':
        deleteCurrentJourney();
        break;
      default:
        break;
    }
  }

  app.addEventListener('click', handleAction);
  app.addEventListener('change', event => {
    const systemSwitch = event.target.closest('[data-system-switch]');
    if (systemSwitch) {
      const kind = systemSwitch.dataset.systemKind;
      const key = systemSwitch.dataset.systemKey;
      const active = systemSwitch.checked;
      if (kind === 'language') {
        setLocale(active ? 'system' : (getLocale() || 'zh'));
      } else if (kind === 'number') {
        setNumberFormat(active ? 'system' : 'custom');
      } else if (kind === 'region') {
        if (active) setRegionPreference(key, REGION_SYSTEM);
        else {
          const current = getRegionPrefs()[key];
          setRegionPreference(key, key === 'dateFormat' && current === 'locale' ? 'ymd' : current);
        }
      }
      return;
    }
    if (event.target.id === 'backup-file') database.selectFile(event.target);
  });
  navHost?.addEventListener('click', handleAction);

  // 草稿浮层在 #app 之外，列表里的打开 / 展开 / 删除都要能触发动作。
  overlayHost?.addEventListener('click', handleAction);

  window.__redPandaSystemBack = () => {
    const picker = document.getElementById('origin-picker');
    if (picker && !picker.hidden) {
      settings.closePicker();
      planner.cancelPlanAddressPick();
      return true;
    }
    const route = parseRoute();
    if (route.name === 'settings' && planner.cancelPlanAddressPick()) return true;
    // Documents & visas have no in-page back button. Android uses the system
    // back callback; iOS uses its edge-swipe history. On the add/edit sub-pages
    // step back in history, with a hash fallback for directly opened links.
    if (route.name === 'settings' && route.section === 'documents' && (route.detail || []).length) {
      settings.closeOpenDocCountryPickers();
      if (pendingInlineConfirm) { closeInlineConfirm(); return true; }
      if (router.depth > 0) {
        try { history.back(); return true; } catch {}
      }
      const fallback = '#/settings/documents';
      replaceHash(fallback);
      render();
      return true;
    }
    if (route.name === 'settings') {
      if (!route.section || ['origin', 'documents', 'language'].includes(route.section)) replaceHash('#/me');
      else replaceHash('#/settings');
      render();
      return true;
    }
    if (route.name === 'new') {
      // 行程子页面先退回聊天子页面，再退出创建页。
      if (planState.tab === 'trip') {
        paintPlanTab('chat');
        return true;
      }
      // 创建草稿页没有底部导航，也不该退出应用：回到最近的主页面。
      navigateTab(router.lastTabHash);
      return true;
    }
    if (drafts.handleBack()) return true;
    // A replaced settings entry or a previous login can leave older URLs
    // behind this root tab. They are not destinations for system back.
    if (isTabHash(location.hash || '#/')) return false;
    if (router.depth > 0) {
      try { history.back(); } catch {}
      return true;
    }
    return false;
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) localRepository.clearMemoryOverview?.();
    if (document.visibilityState !== 'visible' || !state.server) return;
    // Coming back to the foreground is a good moment to check the server:
    // the network may have changed while the app was in the background.
    if (state.online !== true) {
      connection.retry();
      return;
    }
    if (!state.token) return;
    refreshAccountSettings().catch(() => {});
  });

  window.addEventListener('resize', () => {
    positionDraftLayer();
    updateNavHeight();
    repositionNavIndicator(false);
    syncScreenFade();
    scheduleNavIndicatorReposition();
    if (router.currentName === 'new' && planner.resize()) render();
  });

  // 字体加载完成后重新对齐背景框。
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => repositionNavIndicator(false)).catch(() => {});
  }

  // ---- boot ---------------------------------------------------------------

  async function init() {
    state.server = currentServer();
    state.token = localStorage.getItem(STORAGE.token) || '';
    state.user = state.token ? readCachedUser() : null;

    // The profile lives in IndexedDB, so it is available without the server.
    try {
      if (state.user) state.user = await hydrateAccount(state.user);
    } catch { /* IndexedDB can be unavailable in restricted browser modes. */ }

    // Draw the first screen from local data right away. Waiting for the
    // server here is what used to leave the app on a blank screen offline.
    state.ready = true;
    render();

    // Then talk to the server in the background and layer the online
    // features on top once it answers.
    if (state.server) {
      connection.start();
      const session = state.session;
      const alive = await connection.retry();
      // If another request already proved reachability before retry() finished,
      // retry() sees no status transition and skips onReconnect; still sync once.
      if (alive && state.token && session === state.session && !hasSyncedSession(session)) {
        await syncSession();
      }
    }
  }

  applyTheme();
  applyDocumentLocale();
  init();
})();
