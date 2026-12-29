(() => {
  'use strict';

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

  const {
    listCountries: listCountryOptions,
    searchCountries: searchCountryOptions,
    displayName: countryDisplayName,
    toCode: countryCode,
  } = window.RedPandaCountries;

  const REGION_STORAGE_KEYS = {
    dateFormat: STORAGE.dateFormat,
    timeFormat: STORAGE.timeFormat,
    currency: STORAGE.currency,
    groupSeparator: STORAGE.groupSeparator,
    decimalSeparator: STORAGE.decimalSeparator,
  };
  const REGION_KEYS = Object.keys(REGION_STORAGE_KEYS);
  const REGION_SYSTEM = 'system';

  const {
    formatBytes,
    byteSize,
    formatBackupFilename,
    compressedBackup,
    readBackupFile,
    decodeBackupMedia,
    checkBackupKeys,
    mediaForComparison,
    compareBackupRecords,
    parseBackupEnvelope,
    estimateDeviceStorage,
    backupError,
    saveBackupViaAndroid,
  } = window.RedPandaBackup;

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
  const {
    localDbName,
    storeAll,
    transaction,
    readDrafts,
    updateDraft,
    clearMediaObjectUrls,
    hydrateClientProfile,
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
    renderBackupStatus();
    if (state.token && state.user) {
      state.user = { ...state.user, locale: currentLocale };
      cacheUser(state.user);
      api('/api/me/locale', { method: 'PUT', body: { locale: currentLocale } }).catch(() => {});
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
      api('/api/me/region', { method: 'PUT', body: prefs }).catch(() => {});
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

  /**
   * 四个主页面（行程 / 回忆 / 发现 / 我）共用同一条历史记录，
   * 子页面（详情、编辑、回忆详情…）在这条记录之上叠一层。
   * 这样在主页面上按返回，系统会直接退出应用，而不是回到上一个标签页。
   */
  let historyDepth = 0;
  let pendingTabHash = '';
  let pendingTabAfter = null;

  const TAB_HASHES = ['#/', '#/memories', '#/discover', '#/me'];
  const TAB_HASH_BY_NAME = { home: '#/', memories: '#/memories', discover: '#/discover', me: '#/me' };

  function isTabHash(hash) {
    return TAB_HASHES.includes(String(hash ?? '').split('?')[0]);
  }

  /** 切换主页面：不新增历史记录，返回键依然直接退出应用。 */
  function navigateTab(hash, after = null) {
    closeInlineConfirm();
    pendingTabAfter = after;
    if (historyDepth === 0) {
      if (location.hash === hash) {
        render();
        runPendingTabAfter();
      } else if (replaceHash(hash)) {
        render();
        runPendingTabAfter();
      } else {
        // 极少数环境不允许改写历史，退回普通跳转（会多出一条历史）。
        location.hash = hash;
      }
      return;
    }
    // 先退回主页面那条记录，再把它改成新的标签页。
    pendingTabHash = hash;
    suppressPopCount += 1;
    history.go(-historyDepth);
  }

  /** 改写当前历史条目的地址（不新增条目）。 */
  function replaceHash(hash) {
    try {
      history.replaceState(null, '', hash);
      return true;
    } catch {
      return false;
    }
  }

  /** 主页面切换完成之后，再做一件事（比如接着进入「创建旅程」）。 */
  function runPendingTabAfter() {
    const after = pendingTabAfter;
    pendingTabAfter = null;
    if (typeof after === 'function') after();
  }

  /** 进入子页面：在主页面之上叠一层历史记录。 */
  function navigate(hash) {
    closeInlineConfirm();
    if (location.hash === hash) {
      render();
    } else {
      location.hash = hash;
      historyDepth += 1;
    }
  }

  function goBack() {
    if (historyDepth > 0) {
      history.back();
    } else {
      navigateTab('#/');
    }
  }

  function readCachedUser() {
    try {
      const raw = localStorage.getItem(STORAGE.user);
      if (!raw) return null;
      const user = JSON.parse(raw);
      return user && typeof user === 'object' ? user : null;
    } catch {
      return null;
    }
  }

  function cacheUser(user) {
    if (!user) {
      localStorage.removeItem(STORAGE.user);
      return;
    }
    try {
      localStorage.setItem(STORAGE.user, JSON.stringify(user));
    } catch {
      // Private mode or a full quota should not break login.
    }
  }

  // A new login, including re-login to the same account, invalidates any
  // outstanding previews, confirmations and AI turns from the old session.
  function resetAccountState() {
    state.session += 1;
    toastEl?.classList.remove('show');
    lastNetworkToast = 0;
    state.journeys = [];
    state.currentJourney = null;
    state.currentJourneyId = null;
    state.memoryJourneyId = null;
    state.tripAnchorId = null;
    state.recycleJourneys = [];
    renderTripStage._loading = false;
    pendingImport = null;
    importPreparing = false;
    databaseStatus = { text: () => '', percent: null, kind: '' };
    databaseSnapshotCache = null;
    resetPlanState();
    planStateSnapshot = null;
    planAddressRequest = null;
    pendingDraft = null;
    accountDrafts = [];
    draftOverlayOpen = false;
    expandedDraftId = null;
    pendingTabHash = '';
    pendingTabAfter = null;
    closeInlineConfirm();
    clearMediaObjectUrls();
    if (overlayHost) overlayHost.replaceChildren();
  }

  function checkSession(session) {
    if (session !== state.session) throw new ApiError(t('api.sessionExpired'), 0, 'session_changed');
  }

  async function hydrateAccount(user) {
    const changed = window.RedPandaStorage.localDbNameForUser(user) !== localDbName();
    if (changed) {
      resetAccountState();
      cacheUser(null);
      // A background /me refresh can replace the account while a private
      // form is still on screen. Detach it before reading the new database.
      app.replaceChildren();
      navHost?.replaceChildren();
    }
    const session = state.session;
    if (changed || !state.user) state.user = user;
    // A full profile store must not hide readable drafts or prevent login.
    const [profile, drafts] = await Promise.allSettled([hydrateClientProfile(user), readDrafts()]);
    checkSession(session);
    if (drafts.status === 'fulfilled') accountDrafts = drafts.value;
    if (drafts.status === 'rejected' || profile.status === 'rejected') toast(t('api.localLoadFailed'), 'error');
    return profile.status === 'fulfilled' ? profile.value : { ...state.user, ...user };
  }

  function clearToken() {
    resetAccountState();
    state.token = '';
    state.user = null;
    localStorage.removeItem(STORAGE.token);
    localStorage.removeItem(STORAGE.user);
  }

  function parseRoute() {
    const raw = location.hash.replace(/^#/, '') || '/';
    const [pathPart, queryPart = ''] = raw.split('?');
    const parts = pathPart.split('/').filter(Boolean);
    const query = {};
    for (const [key, value] of new URLSearchParams(queryPart)) query[key] = value;
    if (parts.length === 0) return { name: 'home', query };
    if (parts[0] === 'trip' && parts[1]) return { name: 'trip', id: parts[1], query };
    if (parts[0] === 'journey' && parts[1]) return { name: 'journey', id: parts[1], query };
    if (parts[0] === 'settings' && parts[1]) return { name: 'settings', section: ['security','account'].includes(parts[1]) ? 'account-security' : parts[1], detail: parts.slice(2), query };
    if (parts[0] === 'memories' && parts[1]) return { name: 'memories', id: parts[1], query };
    if (parts[0] === 'border-check') return { name: 'border-check', id: parts[1] || null, query };
    if (parts[0] === 'share') return { name: 'share', id: parts[1] || null, query };
    if (parts[0] === 'notes') return { name: 'notes', id: parts[1] || null, query };
    if (parts[0] === 'luggage') return { name: 'luggage', id: parts[1] || null, query };
    if (parts[0] === 'recycle-bin') return { name: 'recycle-bin', query };
    return { name: parts[0], query };
  }

  // ---- API ----------------------------------------------------------------

  let lastNetworkToast = 0;

  function localizedApiError(data, status) {
    const code = data?.code;
    if (code) {
      const translated = resolveKey(I18N[getLocale()] || I18N.zh, `api.${code}`);
      if (translated !== undefined) return translated;
    }
    return data?.error || t('api.requestFailed', { status });
  }

  async function api(path, options = {}) {
    const session = state.session;
    const { method = 'GET', body, auth = true, timeout = 30000, raw = false, contentType = '' } = options;
    const pathname = path.split('?')[0];
    if (/^\/api\/(journeys|memories)(\/|$)/.test(pathname) || ['/api/me/profile', '/api/me/locale', '/api/me/usual-origin', '/api/me/region', '/api/me/documents'].includes(pathname)) {
      if (!state.user) throw new ApiError(t('api.sessionExpired'), 401, 'unauthorized');
      const local = await localRepository.localDataApi(path, options);
      checkSession(session);
      if (local === null) throw new ApiError(t('api.not_found'), 405, 'method_not_allowed');
      return local;
    }
    if (!state.server) throw new ApiError(t('api.noServer'), 0, 'no_server');
    // The server is known to be unreachable: fail immediately instead of
    // waiting for the network timeout, and keep retrying in the background.
    if (state.online === false) {
      scheduleReconnect();
      throw new ApiError(t('offline.error'), 0, 'offline');
    }

    const headers = { Accept: 'application/json' };
    if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;
    if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
    if (raw && contentType) headers['Content-Type'] = contentType;

    let response, text;
    try {
      text = await RedPandaConnection.fetchWithTimeout(fetch, `${state.server}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      }, timeout, result => {
        checkSession(session);
        response = result;
        // The headers prove reachability now. A slow body must not undo
        // another request's later transition to offline.
        if (state.online !== true) setOnline(true);
        return result.text();
      });
    } catch (error) {
      checkSession(session);
      const timedOut = error.name === 'TimeoutError';
      if (state.ready) {
        if (timedOut) {
          toast(t('api.timeout'), 'error');
        } else if (Date.now() - lastNetworkToast > 4000) {
          lastNetworkToast = Date.now();
          toast(t('api.networkToast'), 'error');
        }
      }
      // The server did not answer: switch to offline mode and keep retrying.
      setOnline(false);
      scheduleReconnect();
      if (timedOut) {
        throw new ApiError(t('api.timeout'), 0, 'timeout');
      }
      throw new ApiError(t('api.network'), 0, 'network');
    }
    checkSession(session);
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      if (response.status === 401 && auth && data?.code === 'unauthorized') {
        clearToken();
        state.authTab = 'login';
        if (state.ready) toast(t('api.sessionExpired'), 'error');
        setTimeout(() => {
          if (state.ready && !state.token) render();
        }, 0);
      }
      throw new ApiError(localizedApiError(data, response.status), response.status, data?.code);
    }
    return data ?? {};
  }

  let databaseSort = 'count';
  // The status message is stored as a factory so every redraw uses the current
  // locale. Storing rendered text made "Import cancelled" survive a locale switch.
  let databaseStatus = { text: () => '', percent: null, kind: '' };
  let databaseSnapshotCache = null;
  let backupExportInProgress = false;
  let pendingImport = null;
  let importPreparing = false;

  const BACKUP_ERROR_KEYS = {
    cancelled: 'backup.exportCancelled',
    busy: 'backup.exportBusy',
    saveFailed: 'backup.saveFailed',
    streamStartFailed: 'backup.streamStartFailed',
    chunkWriteFailed: 'backup.chunkWriteFailed',
    bufferMissing: 'backup.bufferMissing',
    openFailed: 'backup.openFailed',
    invalidExtension: 'backup.invalidExtension',
    invalidFile: 'backup.invalidFile',
    readFailed: 'backup.readFailed',
    notBackup: 'backup.notBackup',
    incomplete: 'backup.incomplete',
    id_conflict: 'api.idConflict',
  };

  // Wrap a t() call so the status can be regenerated after a locale change.
  function statusText(key, vars = {}) {
    return () => t(key, vars);
  }

  function localizedError(key, vars = {}) {
    const error = new Error(key);
    error.localizedKey = key;
    error.localizedVars = vars;
    return error;
  }

  function backupErrorText(error, fallbackKey) {
    if (error?.localizedKey) return t(error.localizedKey, error.localizedVars);
    const code = error?.code || error?.message;
    if (BACKUP_ERROR_KEYS[code]) return t(BACKUP_ERROR_KEYS[code]);
    if (code && typeof code === 'string' && code.startsWith('backup.')) return t(code);
    // Unknown engine / platform errors are never shown verbatim: they may be
    // in a different language than the rest of the interface.
    return t(fallbackKey);
  }

  function invalidExtensionMessage() {
    return t('backup.importFailedDetail', { message: t('backup.invalidExtension') });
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

  function isBackupCancelled(error) {
    return (error?.code || error?.message) === 'cancelled';
  }

  function backupStatus(text, percent = null, kind = '') {
    databaseStatus = { text: typeof text === 'function' ? text : () => String(text ?? ''), percent, kind };
    renderBackupStatus();
  }

  function renderBackupStatus() {
    const host = document.getElementById('database-status');
    if (!host) return;
    const { text, percent, kind } = databaseStatus;
    const message = text();
    host.dataset.kind = kind;
    host.innerHTML = `<p>${esc(message)}</p>${percent === null ? '' : `<progress max="100" value="${Math.max(0, Math.min(100, percent))}"></progress><span>${Math.round(percent)}%</span>`}`;
  }
  async function databaseSnapshot() {
    const session = state.session;
    const [journeys, memories, entries] = await Promise.all([storeAll('journeys'), storeAll('memories'), storeAll('settings')]);
    checkSession(session);
    // Draft chats were never part of the portable backup.
    const settings = entries.filter((entry) => entry.id !== 'drafts');
    const media = memories.flatMap((m) => m.media || []);
    const types = [
      { key: 'journeys', name: t('backup.journeys'), count: journeys.length, size: byteSize(journeys) },
      { key: 'memories', name: t('backup.memories'), count: memories.length, size: byteSize(memories.map(({ media: _m, ...m }) => m)) },
      { key: 'media', name: t('backup.media'), count: media.length, size: media.reduce((n, x) => n + Number(x.blob?.size || x.size || 0), 0) },
      { key: 'settings', name: t('backup.preferences'), count: settings.length, size: byteSize(settings) },
    ];
    return {
      journeys,
      memories,
      settings,
      types,
      totalCount: types.reduce((n, x) => n + x.count, 0),
      totalSize: types.reduce((n, x) => n + x.size, 0),
    };
  }
  function drawDatabaseSummary(snapshot) {
    const summary = document.getElementById('database-summary');
    if (!summary) return;
    summary.innerHTML = `<div><span>${t('backup.records')}</span><strong>${snapshot.totalCount}</strong></div><div><span>${t('backup.estimatedTotal')}</span><strong>${formatBytes(snapshot.totalSize)}</strong></div><div><span>${t('backup.types')}</span><strong>${snapshot.types.length}</strong></div>`;
  }
  function drawDatabaseTypes() {
    if (!databaseSnapshotCache) return;
    const rows = databaseSnapshotCache.types.slice().sort((a, b) => (databaseSort === 'size' ? b.size - a.size : b.count - a.count));
    const list = document.getElementById('database-types');
    if (list) {
      list.innerHTML = rows
        .map((x) => `<div class="database-row"><strong>${esc(x.name)}</strong><span>${x.count} ${t('backup.items')}</span><span>${formatBytes(x.size)}</span></div>`)
        .join('');
    }
    document.querySelectorAll('[data-action^="database-sort-"]').forEach((button) => {
      const active = button.dataset.action === `database-sort-${databaseSort}`;
      button.classList.toggle('is-active', active);
      const arrow = button.querySelector('.database-sort-arrow');
      if (arrow) arrow.textContent = active ? '▼' : '';
    });
  }
  async function drawDeviceQuota() {
    const host = document.getElementById('database-quota');
    if (!host) return;
    const estimate = await estimateDeviceStorage();
    if (!estimate) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.innerHTML = `
      <div class="database-quota-head">
        <strong>${t('backup.deviceStorage')}</strong>
        <span>${esc(t('backup.storageUsage', { used: formatBytes(estimate.usage), quota: formatBytes(estimate.quota), percent: estimate.percent }))}</span>
      </div>
      <div class="database-quota-bar"><div class="database-quota-fill" style="width:${Math.min(100, estimate.percent)}%"></div></div>
      ${estimate.high ? `<p class="database-quota-warn">${t('backup.storageHighWarning')}</p>` : ''}`;
  }
  async function refreshDatabaseStats() {
    const session = state.session;
    let snapshot;
    try {
      snapshot = await databaseSnapshot();
    } catch (error) {
      if (session === state.session) backupStatus(statusText('backup.readFailed'), null, 'error');
      return;
    }
    if (session !== state.session) return;
    const { types, totalCount, totalSize } = snapshot;
    databaseSnapshotCache = { types, totalCount, totalSize };
    drawDatabaseSummary(databaseSnapshotCache);
    drawDatabaseTypes();
    drawDeviceQuota();
  }
  async function renderDatabase() {
    app.innerHTML = `<div class="screen settings-screen"><main class="page database-page">
      <div id="database-summary" class="database-summary"><div class="skeleton-block"></div></div>
      <div id="database-quota" class="database-quota" hidden></div>
      <div class="database-actions"><button class="btn ghost" data-action="backup-export">${t('backup.exportData')}</button><label class="btn ghost" for="backup-file">${t('backup.chooseFile')}</label><input id="backup-file" type="file" accept=".rpd,.json" hidden /></div>
      <div id="import-review" class="import-review" role="group" aria-label="${t('backup.reviewTitle')}" hidden></div>
      <div id="database-status" class="backup-status" role="status" aria-live="polite"></div>
      <section class="database-table"><div class="database-table-head"><strong>${t('backup.details')}</strong><div><button class="link subtle" data-action="database-sort-count">${t('backup.byCount')}<span class="database-sort-arrow" aria-hidden="true"></span></button><button class="link subtle" data-action="database-sort-size">${t('backup.bySize')}<span class="database-sort-arrow" aria-hidden="true"></span></button></div></div><div id="database-types"><div class="skeleton-block"></div></div></section>
      <p class="panel-sub">${t('backup.sizeNote')}</p>
    </main></div>`;
    const session = state.session;
    await refreshDatabaseStats();
    if (session !== state.session) return;
    renderBackupStatus();
    renderImportReview();
  }
  async function exportBackup() {
    const session = state.session;
    // Invoke the destination picker during the user gesture where supported.
    const filename = formatBackupFilename();
    let destination = null;
    const androidSave = typeof window.AndroidBackup?.saveBackup === 'function' || typeof window.AndroidBackup?.beginBackup === 'function';
    if (!androidSave && window.showSaveFilePicker) {
      try {
        destination = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: 'Red Panda backup', accept: { 'application/gzip': ['.rpd'] } }],
        });
      } catch (error) {
        checkSession(session);
        if (error.name === 'AbortError') {
          backupStatus(statusText('backup.exportCancelled'));
          return;
        }
        destination = null;
      }
    }
    checkSession(session);
    const snapshot = await databaseSnapshot();
    const journeyCount = snapshot.journeys.length;
    const memoryCount = snapshot.memories.length;
    const settingCount = snapshot.settings.length;
    const mediaTotal = snapshot.types.find(row => row.key === 'media').count;
    const check = () => checkSession(session);
    const summaryText = () => `${t('backup.exportSuccess')} · ${journeyCount} ${t('backup.journeyUnit')} · ${memoryCount} ${t('backup.memoryUnit')} · ${mediaTotal} ${t('backup.mediaUnit')} · ${settingCount} ${t('backup.settingUnit')}`;
    backupStatus(statusText('backup.exportingJourneys', { done: journeyCount, total: journeyCount }), 8);
    const stream = compressedBackup(snapshot, check, (i, done) => {
      check();
      backupStatus(
        statusText('backup.memoriesExporting', { i, n: memoryCount, done, total: mediaTotal }),
        25 + (mediaTotal ? (55 * done) / mediaTotal : 55),
      );
      if (i === memoryCount && done === mediaTotal) backupStatus(statusText('backup.compressing'), 85);
    });
    if (destination) {
      let writer;
      try {
        writer = await destination.createWritable();
        check();
        if (typeof writer.getWriter === 'function') {
          // Check the session once more before the file becomes visible.
          await stream.pipeTo(writer, { preventClose: true, preventAbort: true });
        } else {
          const file = await new Response(stream).blob();
          check();
          await writer.write(file);
        }
        check();
        await writer.close();
      } catch (error) {
        if (!stream.locked) await stream.cancel().catch(() => {});
        try { await writer?.abort?.(); } catch { /* Preserve the original write error. */ }
        throw error;
      }
      check();
      backupStatus(() => `${summaryText()} · ${destination.name}`, 100, 'success');
    } else if (androidSave) {
      const savedName = await saveBackupViaAndroid(window.AndroidBackup, filename, stream, (pct) => {
        check();
        backupStatus(statusText('backup.sendingToDevice', { percent: pct }), 92 + Math.round(pct * 0.06));
      }, check);
      check();
      backupStatus(() => `${summaryText()} · ${savedName}`, 100, 'success');
    } else {
      const file = await new Response(stream).blob();
      check();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      backupStatus(statusText('backup.downloadStarted', { file: filename, size: formatBytes(file.size) }), 100, 'pending');
    }
  }
  const importStatsText = (label, s) => t('backup.stats', { label, old: s.old, added: s.added, identical: s.identical, updated: s.updated });

  // Stats are recomputed from the plan on every render so a pending review card
  // follows the selected language too.
  function importResults(plan) {
    return [
      importStatsText(t('backup.statsJourney'), plan.journeyStats),
      importStatsText(t('backup.statsMemory'), plan.memoryStats),
      importStatsText(t('backup.statsMedia'), plan.mediaStats),
      importStatsText(t('backup.statsSettings'), plan.settingStats),
    ];
  }

  // In-page review card: no native confirm dialog interrupts the user, and
  // nothing is written to IndexedDB until they press the confirm button.
  function renderImportReview(plan = pendingImport) {
    if (plan && (plan.session !== state.session || plan.owner !== localDbName())) return;
    pendingImport = plan || null;
    const host = document.getElementById('import-review');
    if (!host) return;
    if (!plan) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    host.innerHTML = `
      <div class="import-review-head"><strong>${esc(t('backup.reviewTitle'))}</strong><span>${esc(plan.filename)}</span></div>
      <p class="import-review-policy">${esc(t('backup.importConfirm'))}</p>
      <div class="import-review-subtitle">${esc(t('backup.reviewDetails'))}</div>
      <ul class="import-review-list">${importResults(plan).map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
      <div class="import-review-actions">
        <button type="button" class="btn ghost" data-action="import-review-cancel">${esc(t('backup.reviewCancel'))}</button>
        <button type="button" class="btn primary" data-action="import-review-confirm">${esc(t('backup.reviewConfirm'))}</button>
      </div>`;
  }

  // Read and compare only. The returned plan is held until the user confirms.
  async function prepareImport(file) {
    const session = state.session;
    const owner = localDbName();
    backupStatus(statusText('backup.readingFile', { file: file.name }), 0);
    const parsed = await parseBackupEnvelope(await readBackupFile(file));
    checkSession(session);
    if (!parsed.ok) {
      if (parsed.errorCode === 'id_conflict') throw backupError('id_conflict');
      if (parsed.errorCode === 'unsupportedVersion') {
        throw localizedError('backup.unsupportedVersion', { version: parsed.version });
      }
      throw localizedError(`backup.${parsed.errorCode}`);
    }
    const { journeys, memories } = parsed.data;
    const settings = parsed.data.settings.filter((entry) => entry.id !== 'drafts');
    backupStatus(statusText('backup.journeysRead', { n: journeys.length }), 25);
    const [oldJourneys, oldMemories, oldSettings] = await Promise.all([
      storeAll('journeys'), storeAll('memories'), storeAll('settings'),
    ]);
    checkSession(session);
    const keys = {
      journeys: journeys.map(j => j.id),
      memories: memories.map(m => m.id),
      settings: settings.map(s => s.id),
    };
    const linked = memories.map(m => m.journeyId).filter(id => id != null);
    checkBackupKeys(keys.journeys, oldJourneys.map(j => j.id), linked);
    checkBackupKeys(keys.memories, oldMemories.map(m => m.id));
    checkBackupKeys(keys.settings, oldSettings.map(s => s.id));

    let count = 0;
    const total = memories.reduce((n, m) => n + (m.media || []).length, 0);
    for (let i = 0; i < memories.length; i++) {
      const media = memories[i].media || [];
      if (!Array.isArray(media)) throw backupError('invalidFile');
      backupStatus(statusText('backup.readingMemories', { i: i + 1, n: memories.length }), 25 + 10 * (i + 1) / memories.length);
      for (let j = 0; j < media.length; j++) {
        // Replace the Base64 entry so the preview only retains decoded Blobs.
        media[j] = decodeBackupMedia(media[j]);
        count++;
        backupStatus(statusText('backup.readingMedia', { done: count, total }), 35 + 35 * count / total);
      }
      memories[i].media = media;
    }
    backupStatus(statusText('backup.mediaRead', { c: count, s: settings.length }), 75);
    const fingerprints = new WeakMap();
    const [journeyStats, memoryStats, settingStats] = await Promise.all([
      compareBackupRecords(journeys, oldJourneys),
      compareBackupRecords(memories, oldMemories, true, fingerprints),
      compareBackupRecords(settings, oldSettings.filter((entry) => entry.id !== 'drafts')),
    ]);
    checkSession(session);
    backupStatus(statusText('backup.comparing'), 82);
    const oldMedia = mediaForComparison(oldMemories);
    const newMedia = mediaForComparison(memories);
    const { records: _media, ...mediaStats } = await compareBackupRecords(newMedia, oldMedia, false, fingerprints);
    checkSession(session);
    return { session, owner, filename: file.name, keys, linked, journeyStats, memoryStats, settingStats, mediaStats };
  }

  async function commitImport(plan) {
    checkSession(plan.session);
    if (!state.user || plan.owner !== localDbName()) throw new ApiError(t('api.sessionExpired'), 0, 'session_changed');
    backupStatus(statusText('backup.importing'), 85);
    await transaction(['journeys', 'memories', 'settings'], 'readwrite', async (tx) => {
      await Promise.all(Object.entries(plan.keys).map(async ([name, keys]) => {
        const linked = name === 'journeys' ? plan.linked : [];
        if (keys.length || linked.length) {
          checkBackupKeys(keys, await localRepository.recordKeys(tx.objectStore(name)), linked);
        }
      }));
      checkSession(plan.session);
      for (const j of plan.journeyStats.records) tx.objectStore('journeys').put(j);
      for (const m of plan.memoryStats.records) tx.objectStore('memories').put(m);
      for (const s of plan.settingStats.records) {
        // A backup from an older build may carry a legacy profile name with no
        // explicit-save marker. Let hydration recompute it from the current account.
        const record = s.id === 'profile' && s.displayNameCustom !== true
          ? { ...s, displayName: '', displayNameCustom: false }
          : s;
        tx.objectStore('settings').put(record);
      }
    });
    checkSession(plan.session);
    if (plan.memoryStats.records.length) clearMediaObjectUrls();
    if (pendingImport === plan) renderImportReview(null);
    await refreshDatabaseStats();
    checkSession(plan.session);
    const counts = {};
    for (const name of ['journeyStats', 'memoryStats', 'settingStats', 'mediaStats']) {
      const { records, ...stats } = plan[name];
      counts[name] = stats;
    }
    backupStatus(() => t('backup.mergeComplete', { results: importResults(counts).join('\n') }), 100, 'success');
  }
  async function pingServer(server) {
    let response, data;
    try {
      data = await RedPandaConnection.fetchWithTimeout(fetch, `${server}/api/health`, {
        headers: { Accept: 'application/json' },
      }, 8000, result => {
        response = result;
        return result.ok ? result.json() : null;
      });
    } catch (error) {
      if (error.name === 'SyntaxError') throw new Error(t('api.pingNotServer'));
      throw new Error(t('api.pingUnreachable'));
    }
    if (!response.ok) throw new Error(t('api.pingHttp', { status: response.status }));
    if (!data || data.ok !== true) throw new Error(t('api.pingNotServer'));
    return data;
  }

  // ---- connection state ----------------------------------------------------
  // 连接状态只用于在线能力（AI/同步/地图等）；本地数据始终可用。
  const connection = RedPandaConnection.createConnectionManager({
    getServer: () => state.server,
    onStatus: (alive) => { state.online = alive; },
    onReconnect: syncSession,
  });

  function setOnline(online) {
    const previous = state.online;
    connection.setStatus(online);
    state.online = connection.online;
    return previous !== state.online;
  }

  function scheduleReconnect() { connection.schedule(); }

  /** 在线功能前置检查：连不上就直接提示，不让按钮空转。 */
  async function ensureServer({ timeout = 3000 } = {}) {
    if (!state.server) { toast(t('api.noServer'), 'error'); return false; }
    if (state.online === true) return true;
    if (state.online === false) { toast(t('offline.error'), 'error'); scheduleReconnect(); return false; }
    const session = state.session;
    const alive = await connection.ensure(timeout);
    if (session !== state.session) return false;
    state.online = connection.online;
    if (!alive) { toast(t('offline.error'), 'error'); scheduleReconnect(); return false; }
    return true;
  }

  /** Pull the account state from the server. Safe to call while offline. */
  async function syncSession() {
    if (!state.server || !state.token) return;
    try {
      await refreshAccountSettings({ renderPage: true });
    } catch {
      // api() handles connection failures and expiration. Keep local data
      // available when the server cannot refresh the account.
    }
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
  function render({ animate = true } = {}) {
    pageRevision += 1;
    document.body.classList.remove('trip-menu-open');
    document.documentElement.classList.toggle('is-locale-switching', !animate);
    if (!state.ready) {
      app.innerHTML = loadingScreen();
      renderNavBar();
      renderDraftOverlay();
      return;
    }

    const route = parseRoute();

    // Entering "create journey" from another page always starts a fresh plan,
    // unless the user picked one of the cached drafts.
    if (route.name === 'new') {
      if (planStateSnapshot) {
        Object.assign(planState, planStateSnapshot);
        planStateSnapshot = null;
      } else if (pendingDraft) {
        const draft = pendingDraft;
        pendingDraft = null;
        resetPlanState();
        planState.text = draft.text || '';
        planState.items = Array.isArray(draft.items) ? draft.items : [];
        planState.messages = Array.isArray(draft.messages)
          ? draft.messages.map((message) => ({
              role: message.role,
              content: message.content,
              ...(message.displayContent ? { displayContent: message.displayContent } : {}),
              ...(message.displayDetail ? { displayDetail: message.displayDetail } : {}),
              ...(message.addressReply ? { addressReply: true } : {}),
              ...(message.timeReply ? { timeReply: true } : {}),
            }))
          : draft.text
            ? [{ role: 'user', content: draft.text }]
            : [];
        planState.draftId = draft.id || '';
        planState.draftCreatedAt = draft.createdAt || '';
        // 背景跟着草稿走，重新打开时不能再随机换一张。
        planState.backgroundIndex = backgroundIndexForDraft(draft);
        planState.suggestion = draft.suggestion || planPlaceholders()[planState.backgroundIndex] || '';
        planState.title = draft.title || '';
        planState.departAddress = draft.departAddress || null;
        planState.returnAddress = draft.returnAddress || null;
        planState.addressStage = draft.addressStage || 'idle';
        planState.timeStage = draft.timeStage || 'idle';
        planState.timePrompt = draft.timePrompt || null;
        planState.departDateRange = draft.departDateRange || null;
        planState.departTimeRange = draft.departTimeRange || null;
        planState.returnDateRange = draft.returnDateRange || null;
        planState.returnTimeRange = draft.returnTimeRange || null;
      } else if (currentRouteName !== 'new') {
        resetPlanState();
      }
    }
    currentRouteName = route.name;
    if (TAB_HASH_BY_NAME[route.name] && !route.id) lastTabHash = TAB_HASH_BY_NAME[route.name];

    if (!state.server) {
      renderSetup();
      renderDraftOverlay();
      return;
    }
    // Password reset links work whether or not someone is signed in.
    if (route.name === 'reset-password') {
      renderResetPassword(route.query);
      renderDraftOverlay();
      return;
    }
    // Arriving from a verification or reset email should show the signed-out screen.
    if (route.name === 'login' && (route.query.verified || route.query.verify || route.query.reset)) {
      clearToken();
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
        renderDatabase();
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
        renderTrip();
        break;
      default:
        history.replaceState(null, '', '#/');
        renderTrip();
        break;
    }
    renderNavBar();
    // 草稿浮层浮在页面之上，每次重绘都要跟着刷新（语言切换、页面切换等）。
    renderDraftOverlay();
    bindNavScrollBehavior();
    applyScreenFade();
  }

  function renderSetup() {
    app.innerHTML = `
      <div class="screen setup-screen auth-screen auth-login-screen">
        <div class="auth-hero">
          <img class="seal seal-lg" src="logo.png" alt="${t('brand.alt')}" />
          <h1 class="auth-title">${t('brand.big')}</h1>
        </div>
        <div class="card auth-card">
          <h2 class="setup-title">${t('setup.title')}</h2>
          <p class="setup-sub">${t('setup.sub')}</p>
          <form id="setup-form" class="form" novalidate>
            <label class="field">
              <span>${t('setup.serverLabel')}</span>
              <input id="setup-url" value="${esc(defaultServer() || 'http://127.0.0.1:8787')}"
                placeholder="http://192.168.1.10:8787" inputmode="url"
                autocapitalize="off" spellcheck="false" />
            </label>
            <p class="form-error" id="setup-error" hidden></p>
            <button class="btn primary block" type="submit">${t('setup.submit')}</button>
          </form>
          <p class="hint">${t('setup.hint')}</p>
        </div>
        ${authLanguageSwitcher()}
      </div>`;

    const form = document.getElementById('setup-form');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      hideError('setup-error');
      const button = form.querySelector('button[type="submit"]');
      const server = normalizeServer(document.getElementById('setup-url').value);
      if (!server) {
        showError('setup-error', t('setup.urlError'));
        return;
      }
      setBusy(button, true, t('setup.connecting'));
      try {
        const health = await pingServer(server);
        localStorage.setItem(STORAGE.server, server);
        state.server = server;
        toast(t('setup.connectedToast', { name: health.name || t('brand.name'), version: health.version || '' }));
        state.authTab = 'login';
        location.hash = '#/login';
        await init();
      } catch (error) {
        showError('setup-error', t('setup.connectFailed', { message: error.message }));
        setBusy(button, false);
      }
    });
  }

  function authCardHTML(active, notice = '') {
    return `
          <div class="tabs" role="tablist">
            <button class="tab ${active === 'login' ? 'active' : ''}" data-tab="login" role="tab">${t('auth.tabLogin')}</button>
            <button class="tab ${active === 'register' ? 'active' : ''}" data-tab="register" role="tab">${t('auth.tabRegister')}</button>
          </div>
          <form id="auth-form" class="form" novalidate>
            <label class="field">
              <span>${t('auth.emailLabel')}</span>
              <input name="email" type="email" autocomplete="username" inputmode="email"
                maxlength="254" placeholder="you@example.com" autocapitalize="off" spellcheck="false" required />
            </label>
            <label class="field">
              <span>${t('auth.passwordLabel')}</span>
              <div class="password-field">
                <input name="password" type="password" maxlength="128"
                  autocomplete="${active === 'login' ? 'current-password' : 'new-password'}"
                  placeholder="${active === 'login' ? t('auth.passwordPlaceholderLogin') : t('auth.passwordPlaceholderRegister')}" required />
                ${
                  active === 'login'
                    ? `<button type="button" class="password-toggle" data-toggle-password
                         aria-label="${t('auth.showPassword')}" title="${t('auth.showPassword')}">
                        <svg class="eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                          stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
                          <circle cx="12" cy="12" r="2.6" />
                        </svg>
                        <svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                          stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M2.5 12s3.5-6 9.5-6c2 0 3.8.6 5.3 1.5M21.5 12s-3.5 6-9.5 6c-2 0-3.8-.6-5.3-1.5" />
                          <path d="M4 4l16 16" />
                        </svg>
                      </button>`
                    : ''
                }
              </div>
            </label>
            ${
              active === 'register'
                ? `<label class="field">
                    <span>${t('auth.confirmLabel')}</span>
                    <input name="confirm" type="password" maxlength="128" autocomplete="new-password" placeholder="${t('auth.confirmPlaceholder')}" required />
                  </label>`
                : ''
            }
            ${notice}
            <p class="form-error" id="auth-error" hidden></p>
            <button class="btn primary block" type="submit">${active === 'login' ? t('auth.loginSubmit') : t('auth.registerSubmit')}</button>
          </form>
          ${
            active === 'login'
              ? `<p class="auth-foot">
                  <button class="link" data-action="forgot">${t('auth.forgot')}</button>
                </p>`
              : ''
          }
          <p class="auth-foot">
            ${active === 'login' ? t('auth.noAccount') : t('auth.haveAccount')}
            <button class="link" data-tab-switch="${active === 'login' ? 'register' : 'login'}">
              ${active === 'login' ? t('auth.registerLink') : t('auth.loginLink')}
            </button>
          </p>`;
  }

  function bindAuthCard() {
    const switchTab = (tab) => {
      const screen = app.querySelector('.screen.auth-screen');
      const card = screen?.querySelector('.auth-card');
      if (!screen || !card) {
        navigate(tab === 'register' ? '#/register' : '#/login');
        return;
      }
      const form = card.querySelector('#auth-form');
      const email = form?.email?.value || '';
      state.authTab = tab;
      replaceHash(tab === 'register' ? '#/register' : '#/login');
      card.innerHTML = authCardHTML(tab);
      const newForm = card.querySelector('#auth-form');
      if (newForm?.email) newForm.email.value = email;
      bindAuthCard();
    };

    app.querySelectorAll('.auth-card [data-tab], .auth-card [data-tab-switch]').forEach((button) => {
      button.addEventListener('click', () => {
        const tab = (button.dataset.tab || button.dataset.tabSwitch) === 'register' ? 'register' : 'login';
        switchTab(tab);
      });
    });

    const form = document.getElementById('auth-form');
    if (!form) return;
    const passwordInput = form.querySelector('input[name="password"]');
    const passwordToggle = form.querySelector('[data-toggle-password]');
    if (passwordToggle && passwordInput) {
      passwordToggle.addEventListener('click', () => {
        const show = passwordInput.type === 'password';
        passwordInput.type = show ? 'text' : 'password';
        passwordToggle.classList.toggle('is-visible', show);
        passwordToggle.setAttribute('aria-label', show ? t('auth.hidePassword') : t('auth.showPassword'));
        passwordToggle.setAttribute('title', show ? t('auth.hidePassword') : t('auth.showPassword'));
        passwordInput.focus({ preventScroll: true });
      });
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      hideError('auth-error');
      const email = form.email.value.trim();
      const password = form.password.value;
      const current = state.authTab === 'register' ? 'register' : 'login';
      if (!email) return showError('auth-error', t('auth.errEmail'));
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showError('auth-error', t('auth.errEmailInvalid'));
      if (!password) return showError('auth-error', t('auth.errPassword'));
      if (current === 'register') {
        if (password.length < 8) return showError('auth-error', t('auth.errPasswordLength'));
        if (password !== form.confirm.value) return showError('auth-error', t('auth.errConfirm'));
      }

      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, current === 'login' ? t('auth.busyLogin') : t('auth.busyRegister'));
      try {
        // 登录与注册都要连服务器，离线时直接提示，不要干等网络超时。
        if (!(await ensureServer())) {
          setBusy(button, false);
          return;
        }
        if (current === 'register') {
          const data = await api('/api/auth/register', {
            method: 'POST',
            auth: false,
            body: { email, password, locale: getLocale() },
          });
          toast(data.message || t('auth.mailSentToast'));
          navigate(`#/pending?email=${encodeURIComponent(data.email || email)}`);
          return;
        }
        const data = await api('/api/auth/login', {
          method: 'POST',
          auth: false,
          body: { email, password, locale: getLocale() },
        });
        // Never pair a previous user's cached profile with a new token, even
        // when the device has no room to persist the replacement profile.
        clearToken();
        state.token = data.token;
        state.user = data.user;
        state.user = await hydrateAccount(data.user);
        try {
          localStorage.setItem(STORAGE.token, data.token);
          cacheUser(state.user);
        } catch {
          toast(t('api.localWriteFailed'), 'error');
        }
        if (!toastEl?.classList.contains('show')) toast(t('auth.welcome'));
        // 登录后回到默认的行程页，并且不留下多余的历史记录。
        historyDepth = 0;
        history.replaceState(null, '', '#/');
        render();
      } catch (error) {
        if (error.code === 'session_changed' || !form.isConnected) return;
        if (error.code === 'email_not_verified') {
          toast(t('auth.verifyFirst'));
          navigate(`#/pending?email=${encodeURIComponent(email)}`);
          return;
        }
        showError('auth-error', error.message);
        setBusy(button, false);
      }
    });
  }

  function renderAuth(tab = 'login') {
    state.authTab = tab === 'register' ? 'register' : 'login';
    const active = state.authTab;
    const route = parseRoute();
    let notice = '';
    if (active === 'login') {
      if (route.query.verified === '1') {
        notice = `<p class="form-ok">${t('auth.noticeVerified')}</p>`;
      } else if (route.query.verify === 'invalid') {
        notice = `<p class="form-error">${t('auth.noticeInvalidLink')}</p>`;
      } else if (route.query.reset === '1') {
        notice = `<p class="form-ok">${t('auth.noticeResetDone')}</p>`;
      }
    }

    app.innerHTML = `
      <div class="screen auth-screen auth-login-screen">
        <div class="auth-hero">
          <img class="seal seal-lg" src="logo.png" alt="${t('brand.alt')}" />
          <h1 class="auth-title">${t('brand.big')}</h1>
          <p class="auth-tag">${t('auth.tagline')}</p>
        </div>

        <div class="card auth-card">${authCardHTML(active, notice)}</div>
        ${authLanguageSwitcher()}
      </div>`;

    bindAuthCard();
  }

  function renderPending(query = {}) {
    const email = query.email || '';
    app.innerHTML = `
      <div class="screen auth-screen auth-login-screen">
        <div class="auth-hero">
          <img class="seal seal-lg" src="logo.png" alt="${t('brand.alt')}" />
          <h1 class="auth-title">${t('brand.big')}</h1>
          <p class="auth-tag">${t('auth.tagline')}</p>
        </div>

        <div class="card auth-card">
          <h2 class="setup-title">${t('pending.title')}</h2>
          <p class="setup-sub">
            ${t('pending.body', { email: email ? `<b>${esc(email)}</b>` : esc(t('pending.yourEmail')) })}
          </p>
          <p class="form-ok" id="pending-ok" hidden></p>
          <p class="form-error" id="pending-error" hidden></p>
          <form id="resend-form" class="form compact" novalidate>
            <label class="field">
              <span>${t('auth.emailLabel')}</span>
              <input name="email" type="email" value="${esc(email)}" inputmode="email"
                maxlength="254" placeholder="you@example.com" autocapitalize="off" spellcheck="false" required />
            </label>
            <button class="btn primary block" type="button" data-action="login">${t('pending.backLogin')}</button>
            <button class="btn ghost block" type="submit">${t('pending.resend')}</button>
          </form>
          <p class="hint">${t('pending.hint')}</p>
        </div>
        ${authLanguageSwitcher()}
      </div>`;

    const form = document.getElementById('resend-form');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      hideError('pending-error');
      const ok = document.getElementById('pending-ok');
      ok.hidden = true;
      const target = form.email.value.trim();
      if (!target) return showError('pending-error', t('auth.errEmail'));
      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, t('pending.sending'));
      try {
        if (!(await ensureServer())) { setBusy(button, false); return; }
        const data = await api('/api/auth/resend-verification', {
          method: 'POST',
          auth: false,
          body: { email: target, locale: getLocale() },
        });
        ok.textContent = data.message || t('auth.mailSentToast');
        ok.hidden = false;
      } catch (error) {
        showError('pending-error', error.message);
      } finally {
        setBusy(button, false);
      }
    });
  }

  function renderForgot() {
    app.innerHTML = `
      <div class="screen auth-screen auth-login-screen">
        <div class="auth-hero">
          <img class="seal seal-lg" src="logo.png" alt="${t('brand.alt')}" />
          <h1 class="auth-title">${t('brand.big')}</h1>
        </div>

        <div class="card auth-card">
          <h2 class="setup-title">${t('forgot.title')}</h2>
          <p class="setup-sub">${t('forgot.sub')}</p>
          <form id="forgot-form" class="form" novalidate>
            <label class="field">
              <span>${t('auth.emailLabel')}</span>
              <input name="email" type="email" inputmode="email" maxlength="254"
                placeholder="you@example.com" autocapitalize="off" spellcheck="false" required />
            </label>
            <p class="form-error" id="forgot-error" hidden></p>
            <button class="btn primary block" type="submit">${t('forgot.submit')}</button>
          </form>
          <div class="pending-email-status forgot-status" id="forgot-status" hidden>
            <strong id="forgot-status-title"></strong>
            <p id="forgot-status-detail"></p>
          </div>
          <p class="auth-foot" id="forgot-register-row" hidden>
            <button class="link" data-action="register">${t('forgot.goRegister')}</button>
          </p>
          <p class="auth-foot">
            <button class="link" data-action="login">${t('pending.backLogin')}</button>
          </p>
        </div>
        ${authLanguageSwitcher()}
      </div>`;

    const form = document.getElementById('forgot-form');
    const errorBox = document.getElementById('forgot-error');
    const registerRow = document.getElementById('forgot-register-row');
    const statusBox = document.getElementById('forgot-status');
    const statusTitle = document.getElementById('forgot-status-title');
    const statusDetail = document.getElementById('forgot-status-detail');
    const submitButton = form.querySelector('button[type="submit"]');

    function clearFeedback() {
      errorBox.hidden = true;
      statusBox.hidden = true;
      registerRow.hidden = true;
    }

    function showResult(data) {
      const unverified = data.status === 'unverified';
      const sentEmail = data.email || form.email.value.trim();
      statusTitle.textContent = unverified
        ? t('forgot.unverifiedTo')
        : t('forgot.sentTo', { email: sentEmail });
      statusDetail.textContent = unverified
        ? t('forgot.unverifiedDetail', { email: sentEmail })
        : t('forgot.expires', { date: fmtDate(data.pendingResetExpiresAt) });
      errorBox.hidden = true;
      registerRow.hidden = true;
      statusBox.hidden = false;
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = form.email.value.trim();
      if (!email) return showError('forgot-error', t('auth.errEmail'));
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showError('forgot-error', t('auth.errEmailInvalid'));
      setBusy(submitButton, true, t('forgot.sending'));
      errorBox.hidden = true;
      try {
        if (!(await ensureServer())) return;
        const data = await api('/api/auth/forgot-password', {
          method: 'POST',
          auth: false,
          body: { email, locale: getLocale() },
        });
        if (data.status === 'not_registered') {
          clearFeedback();
          registerRow.hidden = false;
          showError('forgot-error', t('forgot.notRegistered'));
          return;
        }
        showResult(data);
      } catch (error) {
        showError('forgot-error', error.message);
      } finally {
        setBusy(submitButton, false);
      }
    });

    // Editing the address invalidates the previous result.
    form.email.addEventListener('input', clearFeedback);
  }

  function renderResetPassword(query = {}) {
    const token = query.token || '';
    if (!token) {
      app.innerHTML = `
        <div class="screen auth-screen auth-login-screen">
          <div class="auth-hero">
            <img class="seal seal-lg" src="logo.png" alt="${t('brand.alt')}" />
            <h1 class="auth-title">${t('brand.big')}</h1>
            <p class="auth-tag">${t('home.sub')}</p>
          </div>
          <div class="card auth-card">
            <h2 class="setup-title">${t('reset.invalidTitle')}</h2>
            <p class="setup-sub">${t('reset.invalidBody')}</p>
            <button class="btn primary block" data-action="forgot">${t('reset.reapply')}</button>
            <p class="auth-foot"><button class="link" data-action="login">${t('pending.backLogin')}</button></p>
          </div>
          ${authLanguageSwitcher()}
        </div>`;
      return;
    }

    app.innerHTML = `
      <div class="screen auth-screen auth-login-screen">
        <div class="auth-hero">
          <img class="seal seal-lg" src="logo.png" alt="${t('brand.alt')}" />
          <h1 class="auth-title">${t('brand.big')}</h1>
        </div>

        <div class="card auth-card">
          <h2 class="setup-title">${t('reset.title')}</h2>
          <p class="setup-sub">${t('reset.sub')}</p>
          <form id="reset-form" class="form" novalidate>
            <label class="field">
              <span>${t('reset.newPasswordLabel')}</span>
              <input name="password" type="password" minlength="8" maxlength="128"
                autocomplete="new-password" placeholder="${t('auth.passwordPlaceholderRegister')}" required />
            </label>
            <label class="field">
              <span>${t('reset.confirmLabel')}</span>
              <input name="confirm" type="password" maxlength="128" autocomplete="new-password" placeholder="${t('auth.confirmPlaceholder')}" required />
            </label>
            <p class="form-error" id="reset-error" hidden></p>
            <button class="btn primary block" type="submit">${t('reset.save')}</button>
          </form>
          <p class="auth-foot"><button class="link" data-action="login">${t('pending.backLogin')}</button></p>
        </div>
        ${authLanguageSwitcher()}
      </div>`;

    const form = document.getElementById('reset-form');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      hideError('reset-error');
      const password = form.password.value;
      if (password.length < 8) return showError('reset-error', t('auth.errPasswordLength'));
      if (password !== form.confirm.value) return showError('reset-error', t('auth.errConfirm'));
      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, t('busy.saving'));
      try {
        await api('/api/auth/reset-password', {
          method: 'POST',
          auth: false,
          body: { token, password },
        });
        clearToken();
        toast(t('reset.savedToast'));
        navigate('#/login?reset=1');
      } catch (error) {
        showError('reset-error', error.message);
        setBusy(button, false);
      }
    });
  }

  /** 未定日期不能用创建时间或 AI 猜测的日期替代。 */
  function journeyRange(journey) {
    const plan = journey?.plan;
    const depart = plan?.departDateRange?.uncertain ? ''
      : journey?.depart_time || plan?.departTime || journey?.created_at || '';
    const ret = plan?.returnDateRange?.uncertain ? ''
      : journey?.return_time || plan?.returnTime || '';
    return { depart, ret };
  }

  function selectedTimeText(plan, kind) {
    const dates = plan?.[kind + 'DateRange'];
    const times = plan?.[kind + 'TimeRange'];
    if (!dates && !times) return '';
    if (dates?.uncertain) return t('plan.timeOptUncertain');
    const first = dates?.start || plan[kind + 'Time']?.slice(0, 10) || '';
    const last = dates?.end || first;
    const join = (a, b) => !b || a === b ? a : `${a} ${t('plan.timeJoin')} ${b}`;
    if (times?.allDay || times?.uncertain || !times) {
      const label = times?.allDay ? t('plan.timeOptAllDay') : times?.uncertain ? t('plan.timeOptUncertain') : '';
      return [join(fmtDay(first), fmtDay(last)), label].filter(Boolean).join(' ');
    }
    return join(fmtDateTimeSetting(first, times.start), fmtDateTimeSetting(last, times.end));
  }

  function journeyDestinations(journey) {
    const items = journey?.plan?.items;
    if (!Array.isArray(items) || !items.length) return '';
    return items
      .map((item) => String(item?.destination ?? '').trim())
      .filter(Boolean)
      .join(' · ');
  }

  function journeyStartMs(journey) {
    const { depart } = journeyRange(journey);
    const t = depart ? parseDayLocal(depart).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  }
  function journeyEndMs(journey) {
    const { depart, ret } = journeyRange(journey);
    const end = ret ? parseDayLocal(ret).getTime() : NaN;
    if (Number.isFinite(end) && (ret.length === 10 || journey.plan?.returnTimeRange?.allDay)) {
      const day = new Date(end);
      return day.setHours(23, 59, 59, 999);
    }
    if (Number.isFinite(end)) return end;
    const start = depart ? parseDayLocal(depart).getTime() : NaN;
    return Number.isFinite(start) ? start : null;
  }
  function isJourneyOngoing(journey, now = Date.now()) {
    const start = journeyStartMs(journey);
    if (start === null || start > now) return false;
    const end = journeyEndMs(journey);
    return end === null || now <= end;
  }
  function isJourneyFuture(journey, now = Date.now()) {
    const start = journeyStartMs(journey);
    return start !== null && start > now;
  }
  function isJourneyPast(journey, now = Date.now()) {
    const start = journeyStartMs(journey);
    if (start === null) return false;
    const end = journeyEndMs(journey);
    return end !== null && end < now;
  }
  function sortJourneysByStart(journeys) {
    return (Array.isArray(journeys) ? journeys : []).slice().sort((a, b) => {
      const sa = journeyStartMs(a); const sb = journeyStartMs(b);
      if (sa === null && sb === null) return String(a.created_at||'').localeCompare(String(b.created_at||''));
      if (sa === null) return 1;
      if (sb === null) return -1;
      return sa - sb;
    });
  }
  /**
   * 行程页默认展示的那一段：只展示当前正在进行的行程。
   */
  function pickTrip(journeys) {
    const list = Array.isArray(journeys) ? journeys : [];
    const now = Date.now();
    const ongoing = list.find((j) => isJourneyOngoing(j, now)) || null;
    if (ongoing) return { journey: ongoing, status: 'ongoing' };
    return { journey: null, status: '' };
  }
  function tripNeighbors(journeys, anchorJourney, now = Date.now()) {
    const sorted = sortJourneysByStart((journeys || []).filter((j) => !j.deleted_at));
    if (!sorted.length) return { past: null, future: null, index: -1, sorted };
    const anchorId = anchorJourney?.id != null ? String(anchorJourney.id) : null;
    let index = anchorId ? sorted.findIndex((j) => String(j.id) === anchorId) : -1;
    if (index < 0) {
      // no anchor (no current trip): pick nearest future as "future", latest past as "past"
      const futureIdx = sorted.findIndex((j) => isJourneyFuture(j, now));
      if (futureIdx >= 0) {
        return { past: futureIdx > 0 ? sorted[futureIdx - 1] : null, future: sorted[futureIdx], index: -1, sorted };
      }
      return { past: sorted[sorted.length - 1] || null, future: null, index: -1, sorted };
    }
    return { past: index > 0 ? sorted[index - 1] : null, future: index < sorted.length - 1 ? sorted[index + 1] : null, index, sorted };
  }

  function tripStatusLabel(status) {
    if (status === 'ongoing') return t('trip.ongoing');
    if (status === 'upcoming') return t('trip.upcoming');
    return t('trip.ended');
  }

  function tripStatusLabelForJourney(journey, now = Date.now()) {
    if (!journey) return '';
    if (journey.plan?.departDateRange?.uncertain) return t('plan.timeOptUncertain');
    if (isJourneyOngoing(journey, now)) return t('trip.ongoing');
    if (isJourneyFuture(journey, now)) return t('trip.upcoming');
    return t('trip.ended');
  }

  /** 行程页顶部的大卡片：当前行程（或空状态）。 */
  function tripHeroMarkup(trip) {
    const journey = trip?.journey;
    if (!journey) {
      return `
        <section class="trip-hero is-empty">
          <div class="home-empty">
            <p>${esc(t('trip.emptyTitle'))}</p>
            <p class="muted">${esc(t('trip.emptySub'))}</p>
          </div>
        </section>`;
    }
    const { depart, ret } = journeyRange(journey);
    const destinations = journeyDestinations(journey);
    const status = trip.status || (isJourneyOngoing(journey) ? 'ongoing' : (isJourneyFuture(journey) ? 'upcoming' : 'ended'));
    return `
      <section class="trip-hero">
        <p class="eyebrow">${esc(tripStatusLabel(status))}</p>
        <h1 class="trip-title">${esc(journey.name)}</h1>
        ${destinations ? `<p class="trip-dest">${esc(destinations)}</p>` : ''}
        <div class="trip-times">
          <div>
            <span>${t('plan.fieldDepart')}</span>
            <b>${esc(selectedTimeText(journey.plan, 'depart') || fmtDate(depart))}</b>
          </div>
          <div>
            <span>${t('plan.fieldReturn')}</span>
            <b>${esc(selectedTimeText(journey.plan, 'return') || (ret ? fmtDate(ret) : '—'))}</b>
          </div>
        </div>
      </section>`;
  }

  function tripActionButtonsMarkup(journey) {
    if (!journey) return '';
    const id = esc(journey.id);
    return `
      <div class="trip-actions" aria-label="${esc(t('trip.menuTitle'))}">
        <button class="trip-action-btn" type="button" data-action="trip-luggage" data-journey-id="${id}">
          <span class="trip-action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false"><path d="M7 7V5.5A1.5 1.5 0 0 1 8.5 4h7A1.5 1.5 0 0 1 17 5.5V7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="4" y="7" width="16" height="13" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 7v13M15 7v13" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
          </span>
          <span class="trip-action-label">${esc(t('trip.luggage'))}</span>
        </button>
        <button class="trip-action-btn" type="button" data-action="trip-border-check" data-journey-id="${id}">
          <span class="trip-action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false"><path d="M12 3 5 6v5c0 4.4 3 7.4 7 9 4-1.6 7-4.6 7-9V6l-7-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m9 12 2 2 4-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </span>
          <span class="trip-action-label">${esc(t('trip.borderCheck'))}</span>
        </button>
        <button class="trip-action-btn" type="button" data-action="trip-share" data-journey-id="${id}">
          <span class="trip-action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false"><path d="M12 16V4m0 0 4 4m-4-4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 15v3h14v-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          </span>
          <span class="trip-action-label">${esc(t('trip.share'))}</span>
        </button>
        <button class="trip-action-btn" type="button" data-action="trip-notes" data-journey-id="${id}">
          <span class="trip-action-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false"><path d="M6 4h9l3 3v13H6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 4v4h4M9 12h6M9 16h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          </span>
          <span class="trip-action-label">${esc(t('trip.notes'))}</span>
        </button>
      </div>`;
  }

  function tripDeleteButtonMarkup(journey) {
    if (!journey) return '';
    return `
      <div class="trip-delete-wrap">
        <button class="trip-delete-btn" type="button" id="trip-delete-btn" data-action="trip-delete-hold" data-journey-id="${esc(journey.id)}" aria-label="${esc(t('trip.delete'))}">
          <svg class="trip-delete-progress" viewBox="0 0 44 44" aria-hidden="true">
            <circle class="trip-delete-progress-track" cx="22" cy="22" r="20"></circle>
            <circle class="trip-delete-progress-bar" cx="22" cy="22" r="20"></circle>
          </svg>
          <span class="trip-delete-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false"><path d="M5 7h14M9 7V5h6v2M8 7l1 12h6l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </span>
        </button>
        <span class="trip-delete-label">${esc(t('trip.delete'))}</span>
      </div>`;
  }

  /** 行程页里「暂时还没有」的信息格子。 */
  function soonCell(label) {
    return `
      <div class="info-cell">
        <span>${esc(label)}</span>
        <b class="is-soon">${t('trip.soon')}</b>
      </div>`;
  }

  function otherJourneysMarkup(journeys, currentId) {
    const others = (Array.isArray(journeys) ? journeys : [])
      .filter((journey) => String(journey.id) !== String(currentId))
      .slice(0, 4);
    if (!others.length) return '';
    return `
      <section class="trip-others">
        <h2 class="section-title">${t('trip.otherTitle')}</h2>
        <div class="journey-list">
          ${others.map(journeyCard).join('')}
        </div>
        <button class="link trip-all" data-action="all-journeys">${t('trip.allJourneys')} →</button>
      </section>`;
  }

  /** One draft row; `expanded` turns it into a long pill with preview + delete. */
  function draftRowMarkup(draft, expanded) {
    if (expanded) {
      const items = Array.isArray(draft.items) ? draft.items : [];
      return `
        <div class="draft-expanded" data-draft-id="${esc(draft.id)}">
          <button class="draft-preview" type="button" data-action="plan-draft" data-draft-id="${esc(draft.id)}">
            <p class="draft-preview-text">${esc(draft.text || '')}</p>
            ${
              items.length
                ? `<ul class="draft-preview-list">${items
                    .map(
                      (item) => `<li>${esc(item.destination)}${
                        item.departTime ? ` · ${esc(fmtDate(item.departTime))}` : ''
                      }</li>`,
                    )
                    .join('')}</ul>`
                : `<p class="draft-preview-empty">${t('draft.previewEmpty')}</p>`
            }
          </button>
          <button class="draft-delete" type="button" data-action="plan-draft-delete" data-draft-id="${esc(draft.id)}">
            ${t('draft.delete')}
          </button>
        </div>`;
    }
    return `
      <div class="draft-swipe" data-draft-id="${esc(draft.id)}">
        <button class="draft-swipe-delete" type="button" data-action="plan-draft-expand" data-draft-id="${esc(draft.id)}">
          ${t('draft.delete')}
        </button>
        <div class="draft-row">
          <button class="draft-open" type="button" data-action="plan-draft-expand" data-draft-id="${esc(draft.id)}">
            ${esc(draftTitle(draft))}
          </button>
        </div>
      </div>`;
  }

  function tripCardMarkup(journey, { showActions = false, emptyTitleKey = 'trip.emptyTitle', emptySubKey = 'trip.emptySub', compact = false } = {}) {
    if (!journey) {
      return `
        <div class="trip-stack">
          <section class="trip-hero is-empty">
            <div class="home-empty">
              <p>${esc(t(emptyTitleKey))}</p>
              <p class="muted">${esc(t(emptySubKey))}</p>
            </div>
          </section>
        </div>`;
    }
    const trip = { journey, status: isJourneyOngoing(journey) ? 'ongoing' : (isJourneyFuture(journey) ? 'upcoming' : 'ended') };
    const { depart, ret } = journeyRange(journey);
    const departDate = fmtDay(depart) || '—';
    const returnDate = fmtDay(ret) || '—';
    const compactHeader = compact ? `
        <div class="trip-compact-header" id="trip-compact-header" aria-hidden="true">
          <span class="trip-peek-handle" aria-hidden="true"></span>
          <span class="trip-compact-title">${esc(journey.name || t('trip.currentTrip'))}</span>
          <span class="trip-compact-dates">
            <span class="trip-compact-date"><span>${esc(t('plan.fieldDeparture'))}</span><b>${esc(departDate)}</b></span>
            <span class="trip-compact-date"><span>${esc(t('plan.fieldReturnTrip'))}</span><b>${esc(returnDate)}</b></span>
          </span>
        </div>` : '';
    return `
      <div class="trip-stack${compact ? ' has-compact-header' : ''}">
        ${compactHeader}
        <div class="trip-detail-body">
          ${showActions ? tripActionButtonsMarkup(journey) : ''}
          <section id="trip-hero">
            ${tripHeroMarkup(trip)}
          </section>

          <section class="card panel">
            <h2 class="panel-title">${esc(t('trip.infoTitle'))}</h2>
            <p class="panel-sub">${esc(t('trip.soonHint'))}</p>
            <div class="info-grid">
              ${soonCell(t('trip.weather'))}
              ${soonCell(t('trip.traffic'))}
            </div>
          </section>

          <section class="card panel">
            <h2 class="panel-title">${esc(t('trip.filesTitle'))}</h2>
            <div class="info-grid">
              ${soonCell(t('trip.ticket'))}
              ${soonCell(t('trip.trainTicket'))}
            </div>
          </section>
        </div>
      </div>`;
  }

  function tripMenuMarkup(showMenu) {
    if (!showMenu) return `<div class="trip-menu-layer" aria-hidden="true"></div>`;
    return `
      <div class="trip-menu-layer">
        <div class="trip-menu-inner">
          <div class="trip-menu-grid">
            <button class="trip-menu-btn" type="button" data-action="all-journeys">
              <span class="trip-menu-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false"><path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
              </span>
              <span class="trip-menu-label">${esc(t('trip.allJourneys'))}</span>
            </button>
            <button class="trip-menu-btn" type="button" data-action="recycle-bin">
              <span class="trip-menu-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false"><path d="M5 7h14M9 7V5h6v2M8 7l1 12h6l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </span>
              <span class="trip-menu-label">${esc(t('trip.recycleBin'))}</span>
            </button>
          </div>
        </div>
      </div>`;
  }

  function tripPeekMarkup(journey) {
    const name = journey?.name ? esc(journey.name) : esc(t('trip.currentTrip'));
    const { depart, ret } = journey ? journeyRange(journey) : { depart: '', ret: '' };
    const departDate = fmtDay(depart) || '—';
    const returnDate = fmtDay(ret) || '—';
    return `
      <div class="trip-peek" id="trip-peek">
        <button class="trip-peek-card" type="button" id="trip-peek-card" aria-label="${esc(t('trip.currentTrip'))}">
          <span class="trip-peek-handle" aria-hidden="true"></span>
          <span class="trip-peek-title">${name}</span>
          <span class="trip-peek-dates">
            <span class="trip-peek-date"><span>${esc(t('plan.fieldDeparture'))}</span><b>${esc(departDate)}</b></span>
            <span class="trip-peek-date"><span>${esc(t('plan.fieldReturnTrip'))}</span><b>${esc(returnDate)}</b></span>
          </span>
        </button>
      </div>`;
  }

  function tripNeighborMarkup(journey, side) {
    if (!journey) {
      const msg = side === 'past' ? t('trip.noEarlier') : t('trip.noLater');
      return `<div class="trip-neighbor trip-neighbor-empty"><p>${esc(msg)}</p></div>`;
    }
    return `<div class="trip-neighbor" data-neighbor-id="${esc(journey.id)}">${tripCardMarkup(journey, { showActions: false, compact: true })}</div>`;
  }

  /** 行程页：默认页面，展示当前正在进行的行程。 */
  function renderTrip() {
    renderTripStage({ anchorId: state.tripAnchorId ?? null, mode: 'current' });
  }

  function tripStageSig(journeys, anchorId, mode) {
    // Signature only changes when rendered trip content changes; avoid re-render on unrelated updates.
    const list = (journeys || []).filter((j) => !j.deleted_at).map((j) => `${j.id}:${j.deleted_at || ''}:${j.depart_time || ''}:${j.return_time || ''}:${j.name || ''}:${j.description || ''}`);
    return `${mode}|${anchorId ?? ''}|${list.join(',')}`;
  }

  function renderTripStage({ anchorId = null, mode = 'current', preserveScroll = false } = {}) {
    const journeys = (state.journeys || []).filter((j) => !j.deleted_at);
    const now = Date.now();
    let anchor = null;
    if (anchorId != null) anchor = journeys.find((j) => String(j.id) === String(anchorId)) || null;
    if (!anchor && mode === 'current') {
      anchor = pickTrip(journeys).journey;
    }
    // For past/future mode, anchorId is required; if missing fall back to current.
    if (!anchor && mode !== 'current') {
      anchor = pickTrip(journeys).journey;
      mode = 'current';
    }

    const isCurrent = mode === 'current' && (!anchor || isJourneyOngoing(anchor, now));
    const neighbors = tripNeighbors(journeys, anchor, now);
    // When showing "current" but there is no ongoing trip, anchor is null.
    // neighbors based on null anchor gives nearest future/past around "now".
    const displayAnchor = anchor;
    const past = neighbors.past;
    const future = neighbors.future;
    const showMenu = isCurrent; // menu only meaningful for current context; for past/future top reveals empty
    const sig = tripStageSig(journeys, displayAnchor?.id ?? null, mode);
    const existing = document.getElementById('trip-stage');
    if (existing && existing.dataset.sig === sig && existing.dataset.dragging !== '1') {
      return; // no visual change
    }
    const prevScroll = preserveScroll ? (document.getElementById('trip-side-current')?.scrollTop || 0) : 0;

    app.innerHTML = `
      <div class="screen trip-screen">
        <main class="page trip-page has-nav" id="trip-page">
          <div class="trip-stage" id="trip-stage" data-mode="${esc(mode)}" data-anchor-id="${esc(displayAnchor?.id ?? '')}" data-sig="${esc(sig)}">
            ${tripMenuMarkup(showMenu)}
            <div class="trip-stage-viewport" id="trip-viewport">
              <div class="trip-stage-track" id="trip-track">
                <div class="trip-card-edge" id="trip-card-edge" aria-hidden="true"></div>
                <div class="trip-side trip-side-past" id="trip-side-past">
                  ${tripNeighborMarkup(past, 'past')}
                </div>
                <div class="trip-side trip-side-current" id="trip-side-current">
                  ${tripCardMarkup(displayAnchor, { showActions: true, emptyTitleKey: 'trip.emptyTitle', emptySubKey: 'trip.emptySub', compact: true })}
                </div>
                <div class="trip-side trip-side-future" id="trip-side-future">
                  ${tripNeighborMarkup(future, 'future')}
                </div>
              </div>
            </div>
            ${displayAnchor ? `
              <div class="trip-delete-reveal" id="trip-delete-reveal" aria-hidden="true">
                ${tripDeleteButtonMarkup(displayAnchor)}
              </div>` : ''}
          </div>
        </main>
      </div>`;

    bindJourneyCards(app);
    bindTripDeleteHold(displayAnchor);
    bindTripStageGesture({ anchor: displayAnchor, past, future, mode, isCurrent });
    if (preserveScroll) {
      const side = document.getElementById('trip-side-current');
      if (side) side.scrollTop = prevScroll;
    }

    // refresh from storage (only once per render)
    if (renderTripStage._loading) return;
    const session = state.session;
    renderTripStage._loading = true;
    api('/api/journeys')
      .then(({ journeys: fresh }) => {
        if (session !== state.session) return;
        renderTripStage._loading = false;
        const route = parseRoute();
        if (route.name !== 'home' && route.name !== 'trip') return;
        if (route.name === 'trip' && String(route.id ?? '') !== String(displayAnchor?.id ?? '')) return;
        if (route.name === 'home' && mode !== 'current') return;
        const stage = document.getElementById('trip-stage');
        if (!stage || stage.dataset.dragging === '1') return;
        if (stage.dataset.anchorId !== String(displayAnchor?.id ?? '')) return;
        const nextSig = tripStageSig(fresh, displayAnchor?.id ?? null, mode);
        if (stage.dataset.sig === nextSig) {
          state.journeys = fresh; // keep data fresh without rerender
          return;
        }
        const scrollTop = document.getElementById('trip-side-current')?.scrollTop || 0;
        state.journeys = fresh;
        renderTripStage({ anchorId: displayAnchor?.id ?? null, mode, preserveScroll: true });
        bindNavScrollBehavior();
        const side = document.getElementById('trip-side-current');
        if (side && scrollTop) side.scrollTop = scrollTop;
      })
      .catch(() => { if (session === state.session) renderTripStage._loading = false; });
  }


  /** 行程卡片点开详情。 */
  function bindJourneyCards(root) {
    root?.querySelectorAll('[data-journey-id]').forEach((card) => {
      card.addEventListener('click', () => navigate(`#/journey/${card.dataset.journeyId}`));
    });
  }

  function bindTripDeleteHold(journey) {
    const session = state.session;
    const btn = document.getElementById('trip-delete-btn');
    if (!btn || !journey) return;
    const bar = btn.querySelector('.trip-delete-progress-bar');
    const circumference = 2 * Math.PI * 20;
    if (bar) {
      bar.style.strokeDasharray = String(circumference);
      bar.style.strokeDashoffset = String(circumference);
    }
    let timer = null;
    let raf = null;
    let start = 0;
    const duration = 1200;
    let holding = false;

    const setProgress = (p) => {
      if (!bar) return;
      const clamped = Math.max(0, Math.min(1, p));
      bar.style.strokeDashoffset = String(circumference * (1 - clamped));
    };
    const cleanup = () => {
      holding = false;
      btn.classList.remove('is-holding');
      if (timer) { clearTimeout(timer); timer = null; }
      if (raf) { cancelAnimationFrame(raf); raf = null; }
      setProgress(0);
    };
    const finish = async () => {
      if (!holding || !btn.isConnected || session !== state.session) return cleanup();
      holding = false;
      btn.classList.add('is-holding');
      setProgress(1);
      if (raf) { cancelAnimationFrame(raf); raf = null; }
      if (timer) { clearTimeout(timer); timer = null; }
      try {
        await api(`/api/journeys/${journey.id}`, { method: 'DELETE' });
        if (!btn.isConnected || session !== state.session) return;
        state.journeys = (state.journeys || []).map((j) => String(j.id) === String(journey.id) ? { ...j, deleted_at: new Date().toISOString() } : j);
        toast(t('trip.deletedToast'));
        renderTripStage({ anchorId: null, mode: 'current' });
      } catch (error) {
        if (btn.isConnected && session === state.session) toast(error.message, 'error');
        cleanup();
      }
    };
    const tick = () => {
      if (!holding) return;
      const p = (performance.now() - start) / duration;
      setProgress(p);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    const onDown = (e) => {
      if (holding) return;
      e.preventDefault();
      holding = true;
      start = performance.now();
      btn.classList.add('is-holding');
      setProgress(0);
      tick();
      timer = setTimeout(finish, duration);
      if (btn.setPointerCapture && e.pointerId != null) {
        try { btn.setPointerCapture(e.pointerId); } catch {}
      }
    };
    const onUp = (e) => {
      if (!holding) return;
      e.preventDefault();
      cleanup();
    };
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerup', onUp);
    btn.addEventListener('pointerleave', onUp);
    btn.addEventListener('pointercancel', onUp);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    // prevent click action default
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  }

  function bindTripStageGesture({ anchor, past, future, mode, isCurrent }) {
    const stage = document.getElementById('trip-stage');
    const viewport = document.getElementById('trip-viewport');
    const track = document.getElementById('trip-track');
    if (!stage || !viewport || !track) return;

    const width = () => viewport.clientWidth || window.innerWidth || 1;
    const height = () => viewport.clientHeight || window.innerHeight || 1;
    const canGoPast = Boolean(past);
    const canGoFuture = Boolean(future);
    const currentSide = () => document.getElementById('trip-side-current');
    const cardEdge = () => document.getElementById('trip-card-edge');
    const getPeekHeight = () => Math.max(118, Math.min(146, height() * 0.155));
    const ease = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
    const transformTransition = `transform .32s ${ease}, border-radius .32s ease, opacity .32s ease, box-shadow .32s ease, height .32s ease, clip-path .32s ease, border-color .2s ease`;
    let scrollMomentumRaf = 0;
    let scrollMomentumSide = null;
    let pullAnchorY = 0;

    function setDeleteReveal(progress, animate = false) {
      const reveal = document.getElementById('trip-delete-reveal');
      if (!reveal) return;
      const p = Math.max(0, Math.min(1, Number(progress) || 0));
      // 间隙与揭示容器同步按同一进度增长，删除按钮只出现在被拉开的空隙里，不与原内容重叠。
      const cardGap = 16; // 与 .trip-stack 卡片间距保持一致
      const revealSpace = 92 + cardGap; // 按钮区域 + 顶部间距，贴合导航上沿
      const ease = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
      reveal.style.transition = animate ? `opacity .18s ease, height .28s ${ease}` : 'none';
      reveal.style.opacity = String(p);
      reveal.style.height = `${p * revealSpace}px`;
      reveal.style.pointerEvents = p > 0.02 ? 'auto' : 'none';
      reveal.classList.toggle('is-revealing', p > 0.02);
      reveal.classList.toggle('is-revealed', p >= 0.98);
      reveal.setAttribute('aria-hidden', p > 0.02 ? 'false' : 'true');
      const side = currentSide();
      const stack = side?.querySelector?.('.trip-stack');
      if (stack) {
        stack.style.transition = animate ? `transform .28s ${ease}` : 'none';
        stack.style.transform = p > 0 ? `translateY(${-p * revealSpace}px)` : '';
      }
    }

    function cancelMomentumScroll() {
      if (scrollMomentumRaf) cancelAnimationFrame(scrollMomentumRaf);
      scrollMomentumRaf = 0;
      scrollMomentumSide = null;
    }

    function momentumScroll(side, velocityPxPerMs) {
      cancelMomentumScroll();
      if (!side) return;
      let v = Math.max(-4, Math.min(4, Number(velocityPxPerMs) || 0)); // px/ms
      if (Math.abs(v) < 0.01) return;
      scrollMomentumSide = side;
      let lastT = performance.now();
      const step = (now) => {
        if (!scrollMomentumSide || scrollMomentumSide !== side) return;
        if (stage.dataset.dragging === '1') { cancelMomentumScroll(); return; }
        if (!side.isConnected) { cancelMomentumScroll(); return; }
        const dt = Math.min(32, Math.max(1, now - lastT || 16));
        lastT = now;
        const maxScroll = Math.max(0, side.scrollHeight - side.clientHeight);
        const current = side.scrollTop || 0;
        if (maxScroll <= 0 || (v > 0 && current >= maxScroll - 0.5) || (v < 0 && current <= 0.5)) {
          cancelMomentumScroll();
          return;
        }
        side.scrollTop = current + v * dt;
        // Softer exponential decay, matching native inertia on regular scroll pages.
        v *= Math.pow(0.96, dt / 16.7);
        if (Math.abs(v) < 0.01) { cancelMomentumScroll(); return; }
        scrollMomentumRaf = requestAnimationFrame(step);
      };
      scrollMomentumRaf = requestAnimationFrame(step);
    }

    function setTrack(dx, dy, animate = false) {
      track.style.transition = animate ? `transform .32s ${ease}` : 'none';
      const w = width();
      const h = height();
      const baseX = -w;
      const current = currentSide();
      const pastSide = document.getElementById('trip-side-past');
      const futureSide = document.getElementById('trip-side-future');
      const menu = stage.querySelector('.trip-menu-layer');
      const progressY = Math.max(0, dy);
      // Zones (by pull-down distance):
      // 0..5%   : shrink 1 -> 0.5, top fade becomes solid; NO horizontal follow.
      // 5..10%  : keep scale 0.5, fully opaque, horizontal follow enabled.
      // >10%    : keep scale 0.5, all trips fade out gradually, menu reveals;
      //           horizontal follow continues, on release auto-fall to menu.
      const pullP = Math.min(progressY / Math.max(1, h * 0.05), 1);
      const scale = 1 - pullP * 0.5;
      const inSwitchZone = progressY > h * 0.05 && progressY <= h * 0.1;
      const inMenuZone = progressY > h * 0.1;
      const menuP = inMenuZone ? Math.min((progressY - h * 0.1) / Math.max(1, h * 0.18), 1) : 0;
      // 从第一个像素起就标记下拉状态，避免 syncScreenFade 把顶部渐隐遮罩加回来。
      if (progressY > 0) stage.dataset.pullZone = inMenuZone ? 'menu' : (inSwitchZone ? 'switch' : 'shrink');
      else delete stage.dataset.pullZone;
      // 仅 0..5% 区间禁用水平跟随；达到 5% 后一直跟随手指，包括 >10% 的菜单区。
      const effectiveDx = progressY <= h * 0.05 ? 0 : dx;
      // Shrink track horizontally + each panel vertically with the same scale,
      // preserving aspect ratio. Reveal adjacent trips without distortion.
      const trackScaleX = progressY > 0 ? scale : 1;
      const baseTx = progressY > 0 ? w * (1 - 3 * trackScaleX) / 2 : baseX;
      let tx = baseTx + effectiveDx;
      if (effectiveDx > 0 && !canGoPast) tx = baseTx + effectiveDx * 0.25;
      if (effectiveDx < 0 && !canGoFuture) tx = baseTx + effectiveDx * 0.25;
      track.style.transform = `translateX(${tx}px) scaleX(${trackScaleX})`;

      // Every panel shrinks in both axes and moves down together; aspect ratio + heights stay synced.
      // In menu zone, cap the fall so the card settles toward the bottom peek position (not off-screen).
      const maxPullY = Math.max(0, h - getPeekHeight());
      const visualProgressY = inMenuZone ? Math.min(progressY, maxPullY) : progressY;
      // 补偿缩放带来的锚点漂移：让手指按下位置的内容在竖直方向始终跟手。
      const rawVisualY = visualProgressY > 0 ? (pullAnchorY * (1 - scale) + visualProgressY) : 0;
      // 限制整张缩小卡片始终完整留在视口内，避免底边被导航/屏幕底部裁切导致“下边缘没实线”。
      const navReserve = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h-expanded')) || 96;
      const safeB = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')) || 0;
      const bottomInset = navReserve + safeB + 24;
      const maxVisualY = Math.max(0, h * (1 - scale) - bottomInset);
      const visualY = Math.min(rawVisualY, maxVisualY);
      const verticalTransform = visualProgressY > 0 ? `translateY(${visualY}px) scaleY(${scale})` : '';
      // >20%: all trips gradually become transparent to reveal menu behind.
      const sideOpacity = inMenuZone ? String(Math.max(0, 1 - menuP)) : (progressY > 0 ? '1' : '');
      for (const [side, canGo] of [[pastSide, canGoPast], [futureSide, canGoFuture]]) {
        if (!side) continue;
        side.style.transition = animate ? `transform .32s ${ease}, opacity .2s ease` : 'none';
        side.style.transform = verticalTransform;
        side.style.transformOrigin = 'top center';
        side.style.opacity = progressY > 0 ? sideOpacity : '';
      }
      // 卡片边缘由独立层绘制：下拖第一像素就有可见的圆角、描边和均匀阴影，
      // 上边缘保留完整水平直线段；不再依赖滚动容器的 mask/clip-path。
      const edge = cardEdge();
      if (edge) {
        const edgeP = Math.min(1, progressY / Math.max(1, h * 0.04));
        edge.style.transition = animate ? transformTransition : 'none';
        edge.style.transform = progressY > 0 ? verticalTransform : '';
        edge.style.transformOrigin = 'top center';
        edge.style.height = progressY > 0 ? '100%' : '';
        edge.style.borderColor = progressY > 0 ? 'var(--line-strong)' : '';
        edge.style.borderRadius = progressY > 0 ? '26px' : '';
        edge.style.boxShadow = progressY > 0
          ? `0 0 18px rgba(0,0,0,${(0.07 + edgeP * 0.09).toFixed(3)})`
          : '';
        // 边缘一旦出现就保持可见，直到松手回弹/落位后再由状态控制隐藏。
        edge.style.opacity = progressY > 0 ? '1' : '0';
      }
      if (current) {
        current.style.transition = animate ? transformTransition : 'none';
        current.style.transform = verticalTransform;
        current.style.transformOrigin = 'top center';
        // 内容容器不再承担卡片边框/背景；保留页面自身的滚动与渐隐行为。
        current.style.borderRadius = '';
        current.style.boxShadow = '';
        current.style.background = '';
        current.style.overflowY = '';
        current.style.clipPath = '';
        current.style.webkitMaskImage = '';
        current.style.maskImage = '';
        current.style.removeProperty('--screen-fade-top');
        current.style.removeProperty('--screen-fade-bottom');
        // 下拖时顶部内容不应被状态栏渐隐遮住，但只在拖动期间临时关闭，松手后由 syncScreenFade 恢复。
        if (progressY > 0) current.classList.remove('screen-edge-fade');
        // 下拉过程中始终保持卡片原内容；摘要模式只在松手落到底部后切换。
        const detail = current.querySelector('.trip-detail-body');
        const compact = current.querySelector('.trip-compact-header');
        if (detail) {
          detail.style.transition = 'none';
          detail.style.opacity = '1';
          detail.style.pointerEvents = '';
        }
        if (compact) {
          compact.style.transition = 'none';
          compact.style.opacity = '0';
          compact.style.transform = 'translateY(8px)';
          compact.style.maxHeight = '0px';
          compact.style.pointerEvents = 'none';
        }
        current.style.opacity = progressY > 0 ? '1' : '';
        if (progressY > 0) {
          current.style.paddingTop = '';
          current.style.paddingBottom = '';
        }
      }
      if (menu && isCurrent) {
        // 卡片一开始下移就把菜单按钮放到卡片下方，露出完全由卡片位置决定，不做渐显渐隐。
        if (progressY > 0) stage.classList.add('show-menu');
        else stage.classList.remove('show-menu');
      }
      // In menu zone keep current card's top edge visible (no mask fade) so rounded corners show.
      if (inMenuZone && current) {
        current.style.setProperty('--screen-fade-top', '0px');
        current.style.setProperty('--screen-fade-bottom', '0px');
        current.classList.remove('screen-edge-fade');
      }
      // Side peeks appear in switching zone and menu zone.
      if (progressY > h * 0.05 && Math.abs(effectiveDx) > 10) stage.classList.add('peek-side');
      else stage.classList.remove('peek-side');
    }

    function resetVisual(animate = true) {
      const current = currentSide();
      const edge = cardEdge();
      const pastSide = document.getElementById('trip-side-past');
      const futureSide = document.getElementById('trip-side-future');
      const menu = stage.querySelector('.trip-menu-layer');
      track.style.transition = animate ? `transform .32s ${ease}` : 'none';
      track.style.transform = `translateX(${-width()}px)`;
      if (edge) {
        edge.style.transition = animate ? transformTransition : 'none';
        edge.style.transform = '';
        edge.style.transformOrigin = '';
        edge.style.height = '';
        edge.style.borderColor = '';
        edge.style.borderRadius = '';
        edge.style.boxShadow = '';
        edge.style.opacity = '0';
      }
      for (const side of [pastSide, futureSide]) {
        if (!side) continue;
        side.style.transition = animate ? `transform .32s ${ease}, opacity .2s ease` : 'none';
        side.style.transform = '';
        side.style.transformOrigin = '';
        side.style.opacity = '';
        side.style.height = '';
        side.style.overflowY = '';
      }
      if (current) {
        current.style.transition = animate ? transformTransition : 'none';
        current.style.transform = '';
        current.style.borderRadius = '';
        current.style.boxShadow = '';
        current.style.background = '';
        current.style.overflowY = '';
        current.style.height = '';
        current.style.opacity = '';
        current.style.paddingTop = '';
        current.style.paddingBottom = '';
        current.style.clipPath = '';
        current.style.webkitMaskImage = '';
        current.style.maskImage = '';
        current.style.removeProperty('--screen-fade-top');
        current.style.removeProperty('--screen-fade-bottom');
        const detail = current.querySelector('.trip-detail-body');
        const compact = current.querySelector('.trip-compact-header');
        if (detail) { detail.style.transition = ''; detail.style.opacity = ''; detail.style.pointerEvents = ''; }
        if (compact) { compact.style.transition = ''; compact.style.opacity = ''; compact.style.transform = ''; compact.style.maxHeight = ''; compact.style.pointerEvents = ''; }
      }
      if (menu) { menu.style.opacity = ''; menu.style.transform = ''; }
      stage.classList.remove('peek-side');
      stage.classList.remove('show-menu');
      delete stage.dataset.pullZone;
      syncScreenFade();
    }

    function openMenuMode(fromPull = false) {
      cancelMomentumScroll();
      stage.classList.add('menu-mode');
      stage.classList.add('show-menu');
      stage.classList.remove('peek-side');
      document.body.classList.add('trip-menu-open');
      const current = currentSide();
      const edge = cardEdge();
      const pastSide = document.getElementById('trip-side-past');
      const futureSide = document.getElementById('trip-side-future');
      const w = width();
      const h = height();
      const peekY = Math.max(0, h - getPeekHeight());
      const cardRadius = '26px 26px 0 0';
      if (edge) {
        edge.style.transition = transformTransition;
        edge.style.transform = `translateY(${peekY}px) scaleY(1)`;
        edge.style.transformOrigin = 'top center';
        // 整张行程卡片保持满屏高度并下移到屏幕底部，下边缘自然落在屏幕外。
        edge.style.height = '100%';
        edge.style.borderColor = 'var(--line-strong)';
        edge.style.borderRadius = cardRadius;
        edge.style.boxShadow = '0 0 18px rgba(0,0,0,0.14)';
        edge.style.opacity = '1';
      }
      track.style.transition = `transform .32s ${ease}`;
      // Restore to full-size card at bottom peek (100% width/height).
      track.style.transform = `translateX(${-w}px) scaleX(1)`;
      for (const side of [pastSide, futureSide]) {
        if (!side) continue;
        side.style.transition = `transform .32s ${ease}, opacity .32s ease`;
        side.style.transform = `translateY(${peekY}px) scaleY(1)`;
        side.style.transformOrigin = 'top center';
        side.style.opacity = '0';
        side.style.height = '';
        side.style.overflowY = '';
      }
      if (current) {
        current.style.transition = transformTransition;
        // Land as a full-size card translated to the bottom; only its rounded top edge is visible.
        current.style.transform = `translateY(${peekY}px) scaleY(1)`;
        current.style.transformOrigin = 'top center';
        current.style.clipPath = '';
        current.style.overflowY = 'hidden';
        current.style.height = '';
        current.style.opacity = '1';
        current.style.setProperty('--screen-fade-top', '0px');
        current.style.setProperty('--screen-fade-bottom', '0px');
        current.classList.remove('screen-edge-fade');
        // Remove large top padding so the rounded top edge + handle are visible in the peek.
        current.style.paddingTop = '4px';
        // Pull the content closer to the bottom edge (return date nearly flush).
        current.style.paddingBottom = '0px';
        const detail = current.querySelector('.trip-detail-body');
        const compact = current.querySelector('.trip-compact-header');
        if (detail) { detail.style.transition = 'opacity .24s ease'; detail.style.opacity = '0'; detail.style.pointerEvents = 'none'; }
        if (compact) { compact.style.transition = 'opacity .24s ease, transform .24s ease, max-height .24s ease'; compact.style.opacity = '1'; compact.style.transform = 'translateY(0)'; compact.style.maxHeight = '150px'; compact.style.pointerEvents = 'none'; }
      }
      delete stage.dataset.pullZone;
    }

    function closeMenuMode(animate = true) {
      cancelMomentumScroll();
      stage.classList.remove('menu-mode');
      document.body.classList.remove('trip-menu-open');
      resetVisual(animate);
    }

    let gest = null;

    viewport.addEventListener('touchstart', (e) => {
      cancelMomentumScroll(); // a new touch interrupts inertia
      if (stage.classList.contains('menu-mode')) return;
      if (!e.touches || e.touches.length !== 1) return;
      const t = e.touches[0];
      const target = e.target;
      if (target && target.closest && target.closest('button, a, input, textarea, select, .trip-delete-btn')) return;
      const side = currentSide();
      // We emulate scroll/pull/switch ourselves (touch-action:none); stop native from also acting.
      e.preventDefault();
      const startScrollTop = side?.scrollTop || 0;
      const startMaxScroll = Math.max(0, (side?.scrollHeight || 0) - (side?.clientHeight || 0));
      gest = {
        id: t.identifier,
        type: null,
        startX: t.clientX,
        startY: t.clientY,
        switchBaseX: t.clientX,
        dx: 0,
        dy: 0,
        startScrollTop,
        startMaxScroll,
        startedAtTop: startScrollTop <= 1,
        lastY: e.touches[0].clientY,
        lastT: performance.now(),
        scrollVelocity: 0, // scrollTop px/ms
        deleteReveal: 0,
      };
      setDeleteReveal(0, true);
    }, { passive: false });

    viewport.addEventListener('touchmove', (e) => {
      if (!gest || !e.touches) return;
      const t = Array.from(e.touches).find((tt) => tt.identifier === gest.id);
      if (!t) return;
      const dx = t.clientX - gest.startX;
      const dy = t.clientY - gest.startY;
      const side = currentSide();
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);

      if (!gest.type || gest.type === 'scroll') {
        if (adx < 8 && ady < 8) return;
        const atTopNow = (side?.scrollTop || 0) <= 1;
        const canStartPull = isCurrent && (gest.startedAtTop || atTopNow) && dy > 6 && ady >= adx;
        if (canStartPull && gest.type !== 'pull') {
          // Horizontal switching is only considered after pulling down from top.
          const switchingFromScroll = gest.type === 'scroll';
          gest.type = 'pull';
          gest.startedAtTop = true;
          gest.startScrollTop = side?.scrollTop || 0;
          if (switchingFromScroll) {
            // 从滚动切换到下拖：以当前位置为基准，避免累计滚动距离造成跳变。
            gest.startY = t.clientY;
            gest.startX = t.clientX;
            gest.dy = 0;
          } else {
            // 从顶端直接下拖：保留自然位移，让边缘立即随手指出现。
            gest.dy = Math.max(0, t.clientY - gest.startY);
          }
          // 记录下拖锚点（屏幕Y）。缩放时用它补偿，使手指下的内容点保持跟手。
          pullAnchorY = gest.startY;
          // 水平切换从下拖达到 10% 屏幕高度时才开始计算；之前的横向滑移不累积。
          gest.switchBaseX = t.clientX;
          gest.dx = 0;
          stage.dataset.dragging = '1';
          track.style.transition = 'none';
          if (side) {
            side.style.transition = 'none';
            side.scrollTop = gest.startScrollTop;
          }
        } else if (!gest.type) {
          gest.type = 'scroll';
          stage.dataset.dragging = '1';
        }
      }

      if (gest.type === 'pull') {
        // Once pulled down from top, horizontal drag switches neighbor only after 5% pull.
        e.preventDefault();
        // 使用 gest.startY（scroll->pull 切换时会重置为当前手指位置）计算竖向位移。
        const pullY = Math.max(0, t.clientY - gest.startY);
        if (pullY <= height() * 0.05) {
          // 未到 5% 前持续重置水平基准，手指的横向滑移不会累积到卡片位置。
          gest.switchBaseX = t.clientX;
          gest.dx = 0;
        } else {
          // 到达 5% 后才从当前基准开始计算水平位移，避免突然跳移。
          const baseX = Number.isFinite(gest.switchBaseX) ? gest.switchBaseX : t.clientX;
          gest.dx = t.clientX - baseX;
        }
        gest.dy = pullY;
        setTrack(gest.dx, pullY, false);
        return;
      }

      if (gest.type === 'scroll') {
        e.preventDefault();
        gest.dx = dx;
        gest.dy = dy;
        const now = performance.now();
        const lastT = Number(gest.lastT) || now;
        const lastY = Number(gest.lastY);
        const currentY = t.clientY;
        const dt = Math.max(1, now - lastT);
        if (Number.isFinite(lastY)) {
          const fingerVelocity = (currentY - lastY) / dt; // px/ms
          const sampledVelocity = -fingerVelocity; // scrollTop px/ms
          const previousVelocity = Number(gest.scrollVelocity) || 0;
          // Blend recent samples like native scrollers; don't let one jittery frame kill inertia.
          const blended = previousVelocity ? previousVelocity * 0.55 + sampledVelocity * 0.45 : sampledVelocity;
          gest.scrollVelocity = Math.max(-4, Math.min(4, blended));
        }
        gest.lastY = currentY;
        gest.lastT = now;
        if (side) side.scrollTop = gest.startScrollTop - dy;

        // Reveal delete after user keeps scrolling upward past current trip bottom.
        if (isCurrent) {
          const revealDistance = Math.max(96, height() * 0.18);
          const remainingToBottom = Math.max(0, (gest.startMaxScroll || 0) - (gest.startScrollTop || 0));
          const upwardDistance = Math.max(0, -dy); // dy < 0 means finger swiped up
          const extraBottomScroll = Math.max(0, upwardDistance - remainingToBottom);
          const deleteReveal = Math.max(0, Math.min(1, extraBottomScroll / revealDistance));
          gest.deleteReveal = deleteReveal;
          setDeleteReveal(deleteReveal);
        }
      }
    }, { passive: false });

    function endGestureFromTouch(t) {
      if (!gest || t.identifier !== gest.id) return;
      const { type, dx, dy } = gest;
      const releasedAt = performance.now();
      const scrollVelocity = releasedAt - (gest.lastT || releasedAt) <= 100 ? (gest.scrollVelocity || 0) : 0;
      const deleteReveal = Number(gest.deleteReveal) || 0;
      const side = currentSide();
      gest = null;
      stage.dataset.dragging = '0';
      if (!type) return;
      const w = width();
      const h = height();
      if (type === 'scroll') {
        // Bottom delete reveal only stays if it was fully revealed before release;
        // otherwise current trip snaps back and delete hides together.
        if (isCurrent && deleteReveal > 0 && deleteReveal < 1) {
          cancelMomentumScroll();
          setDeleteReveal(0, true);
          return;
        }
        if (isCurrent && deleteReveal >= 1) {
          cancelMomentumScroll();
          setDeleteReveal(1, true);
          return;
        }
        momentumScroll(side, scrollVelocity);
        return;
      }

      if (type === 'pull') {
        const pullY = Math.max(0, dy);
        // >10% screen height: auto-fall into menu mode (regardless of horizontal offset).
        if (isCurrent && pullY > h * 0.1) {
          openMenuMode(true);
          return;
        }
        // 5%..10%: horizontal switching is enabled; decide based on which trip's
        // centerline is closest to the screen centerline at release.
        if (pullY > h * 0.05) {
          // Snap to the trip whose visual center is closest to screen center.
          // At rest current center is screen center (offset 0). Each neighbor is offset by w.
          const offset = dx; // current center offset from screen center
          const distCurrent = Math.abs(offset);
          const distPast = canGoPast ? Math.abs(offset - w) : Infinity;
          const distFuture = canGoFuture ? Math.abs(offset + w) : Infinity;
          const min = Math.min(distCurrent, distPast, distFuture);
          let target = 'current';
          if (min === distPast) target = 'past';
          else if (min === distFuture) target = 'future';
          if (target === 'past' || target === 'future') {
            const next = target === 'past' ? past : future;
            const current = currentPage();
            setTrack(target === 'past' ? w : -w, 0, true);
            setTimeout(() => {
              if (!current() || !stage.isConnected) return;
              state.tripAnchorId = String(next.id);
              renderTripStage({ anchorId: next.id, mode: target });
            }, 280);
            return;
          }
          // Snap back to current.
          resetVisual(true);
          return;
        }
        // 0..5%: no horizontal switching / no menu commit; snap back.
        resetVisual(true);
      }
    }

    viewport.addEventListener('touchend', (e) => {
      if (!gest) return;
      const t = Array.from(e.changedTouches || []).find((tt) => tt.identifier === gest.id);
      if (!t) { gest = null; stage.dataset.dragging = '0'; return; }
      endGestureFromTouch(t);
    }, { passive: true });
    viewport.addEventListener('touchcancel', () => {
      if (!gest) return;
      gest = null;
      stage.dataset.dragging = '0';
      cancelMomentumScroll();
      setDeleteReveal(0, true);
      resetVisual(true);
    }, { passive: true });

    // Menu mode: drag current trip itself upward from bottom peek; no separate peek card.
    const menuPeek = currentSide();
    if (menuPeek) {
      let pDrag = null;
      const peekHeight = () => getPeekHeight();
      const applyMenuPeekDrag = (dy) => {
        const current = currentSide();
        if (!current) return;
        const edge = cardEdge();
        const h = height();
        const ph = peekHeight();
        const w = width();
        const navReserve = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h-expanded')) || 96;
        const safeB = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')) || 0;
        const bottomInset = navReserve + safeB + 24;
        const restY = Math.max(0, h - bottomInset - ph);
        const cardRadius = '26px 26px 0 0';
        const p = Math.min(1, Math.abs(dy) / (h * 0.05));
        // 1:1 跟随手指竖直位移；上拖超过屏幕高度 5% 松手后自动恢复。
        const y = dy < 0 ? Math.max(0, restY + dy) : restY + dy * 0.12;
        track.style.transition = 'none';
        track.style.transform = `translateX(${-w}px) scaleX(1)`;
        current.style.transition = 'none';
        current.style.transform = `translateY(${y}px) scaleY(1)`;
        current.style.clipPath = '';
        current.style.overflowY = 'hidden';
        current.style.height = '100%';
        current.style.opacity = '1';
        for (const side of [document.getElementById('trip-side-past'), document.getElementById('trip-side-future')]) {
          if (side) { side.style.height = '100%'; side.style.overflowY = ''; }
        }
        if (edge) {
          edge.style.transition = 'none';
          edge.style.transform = `translateY(${y}px) scaleY(1)`;
          edge.style.height = '100%';
          edge.style.borderColor = 'var(--line-strong)';
          edge.style.borderRadius = cardRadius;
          edge.style.boxShadow = '0 0 18px rgba(0,0,0,0.14)';
          edge.style.opacity = '1';
        }
        // Fade details back in a bit while pulling up; compact fades out.
        const detail = current.querySelector('.trip-detail-body');
        const compact = current.querySelector('.trip-compact-header');
        if (detail) { detail.style.opacity = String(Math.min(1, p * 1.2)); }
        if (compact) { compact.style.opacity = String(Math.max(0, 1 - p * 1.2)); compact.style.maxHeight = '160px'; }
      };
      const settleMenuPeek = (dy) => {
        const h = height();
        if (dy < -(h * 0.05)) {
          closeMenuMode(true);
        } else {
          // Snap back to menu peek.
          openMenuMode(false);
        }
      };
      menuPeek.addEventListener('touchstart', (e) => {
        if (!stage.classList.contains('menu-mode')) return;
        if (!e.touches || e.touches.length !== 1) return;
        const t = e.touches[0];
        pDrag = { id: t.identifier, startY: t.clientY, dy: 0, dx: 0, startX: t.clientX };
        menuPeek.style.transition = 'none';
      }, { passive: true });
      menuPeek.addEventListener('touchmove', (e) => {
        if (!pDrag || !e.touches) return;
        const t = Array.from(e.touches).find((tt) => tt.identifier === pDrag.id);
        if (!t) return;
        const dy = t.clientY - pDrag.startY;
        const dx = t.clientX - pDrag.startX;
        pDrag.dy = dy;
        pDrag.dx = dx;
        e.preventDefault();
        applyMenuPeekDrag(dy);
      }, { passive: false });
      const endPeek = () => {
        if (!pDrag) return;
        const dy = pDrag.dy;
        pDrag = null;
        menuPeek.style.transition = '';
        settleMenuPeek(dy);
      };
      menuPeek.addEventListener('touchend', endPeek, { passive: true });
      menuPeek.addEventListener('touchcancel', endPeek, { passive: true });

      // Pointer fallback for mouse/devtools; avoid double-handling on touch.
      let pPointer = null;
      menuPeek.addEventListener('pointerdown', (e) => {
        if (!stage.classList.contains('menu-mode')) return;
        if (e.pointerType === 'touch') return;
        if (e.button !== 0) return;
        pPointer = { startY: e.clientY, dy: 0, pointerId: e.pointerId };
        try { menuPeek.setPointerCapture(e.pointerId); } catch {}
        menuPeek.style.transition = 'none';
      });
      menuPeek.addEventListener('pointermove', (e) => {
        if (!pPointer || e.pointerId !== pPointer.pointerId || e.pointerType === 'touch') return;
        const dy = e.clientY - pPointer.startY;
        pPointer.dy = dy;
        applyMenuPeekDrag(dy);
      });
      const endPeekPointer = (e) => {
        if (!pPointer || (e && e.pointerId !== pPointer.pointerId) || e?.pointerType === 'touch') return;
        const dy = pPointer.dy;
        pPointer = null;
        menuPeek.style.transition = '';
        settleMenuPeek(dy);
      };
      menuPeek.addEventListener('pointerup', endPeekPointer);
      menuPeek.addEventListener('pointercancel', endPeekPointer);
    }

    resetVisual(false);
  }

  let draftLabelTimer = null;
  let draftLabelActive = false;

  /** Restore create-button label after temporary draft label. */
  function paintCreateLabel() {
    const btn = navHost?.querySelector('.nav-create');
    if (!btn) return;
    if (draftLabelActive) {
      btn.classList.add('is-draft');
      btn.textContent = t('draft.title');
    } else {
      btn.classList.remove('is-draft');
      btn.innerHTML = '<img class="nav-create-icon" src="./logo.png" alt="" draggable="false">';
    }
  }

  /** 浮层收起或离开时立刻恢复加号。 */
  function resetDraftLabel() {
    if (draftLabelTimer) {
      clearTimeout(draftLabelTimer);
      draftLabelTimer = null;
    }
    draftLabelActive = false;
    paintCreateLabel();
  }

  /** 单击加号：进入新建行程。 */
  function handleCreateTap() {
    setNavCompact(false);
    resetPlanState();
    navigate('#/new');
  }

  // 草稿浮层只是 UI 状态，系统返回键由 window.__redPandaSystemBack 直接处理，
  // 不需要往浏览器历史里压条目。压条目会让 back()/pushState() 异步打架，
  // 把浮层下面的主页面历史记录弄乱（例如切换预览后主页面莫名跟着切换）。

  // ---- draft swipe-to-delete ---------------------------------------------
  let openSwipeEl = null;
  let swipeTracking = null;
  let suppressSwipeClick = false;

  // 左划至少露出 64px；删除按键文案更长时（如德语 "Löschen"）按按键实际宽度加大，避免遮挡。
  const DRAFT_SWIPE_MIN_REVEAL = 64;
  const DRAFT_SWIPE_EDGE = 5; // 与 .draft-swipe-delete 的 right 一致
  const DRAFT_SWIPE_GAP = 6; // 按键与行缘之间留一点空隙

  function draftSwipeRow(el) {
    return el?.querySelector?.('.draft-row') || null;
  }

  function draftSwipeDelete(el) {
    return el?.querySelector?.('.draft-swipe-delete') || null;
  }

  /** 左划露出宽度 = 删除按键实际宽度 + 右边距 + 空隙，至少 64px；同步写入 CSS 变量供 CSS/JS 共用。 */
  function draftSwipeReveal(el) {
    const del = draftSwipeDelete(el);
    const width = del ? Math.ceil(del.offsetWidth || 0) : 0;
    const reveal = Math.max(DRAFT_SWIPE_MIN_REVEAL, width + DRAFT_SWIPE_EDGE + DRAFT_SWIPE_GAP);
    el?.style?.setProperty('--swipe-reveal', `${reveal}px`);
    return reveal;
  }

  function closeDraftSwipe(el = openSwipeEl, animate = true) {
    if (!el) return;
    const row = draftSwipeRow(el);
    const del = draftSwipeDelete(el);
    if (row) {
      if (!animate) row.style.transition = 'none';
      row.style.transform = '';
      if (!animate) {
        void row.offsetWidth;
        row.style.transition = '';
      }
    }
    if (del) del.style.opacity = '';
    el.classList.remove('is-open');
    if (openSwipeEl === el) openSwipeEl = null;
  }

  function openDraftSwipe(el) {
    if (!el) return;
    if (openSwipeEl && openSwipeEl !== el) closeDraftSwipe(openSwipeEl);
    const row = draftSwipeRow(el);
    const del = draftSwipeDelete(el);
    if (row) row.style.transform = '';
    if (del) del.style.opacity = '';
    el.classList.add('is-open');
    draftSwipeReveal(el);
    openSwipeEl = el;
  }

  function resetDraftSwipe() {
    if (openSwipeEl) {
      const row = draftSwipeRow(openSwipeEl);
      const del = draftSwipeDelete(openSwipeEl);
      if (row) row.style.transform = '';
      if (del) del.style.opacity = '';
      openSwipeEl.classList.remove('is-open');
      openSwipeEl = null;
    }
    swipeTracking = null;
  }

  /**
   * 草稿浮层：悬浮在任意页面之上（不随页面重绘消失），
   * 所以四个标签页点加号都能就地浮出草稿列表。
   */
  function renderDraftOverlay() {
    resetDraftSwipe();
    if (!overlayHost) return;
    const drafts = sortedDrafts();
    overlayHost.innerHTML = `
      <div class="draft-layer" id="draft-layer"${draftOverlayOpen ? '' : ' hidden'}>
        <div class="draft-list" id="draft-list">
          ${
            drafts.length
              ? drafts.map((draft) => draftRowMarkup(draft, expandedDraftId === draft.id)).join('')
              : `<p class="draft-none">${t('draft.none')}</p>`
          }
        </div>
      </div>`;
    positionDraftLayer();
    document.getElementById('draft-layer')?.addEventListener('scroll', syncDraftFade, { passive: true });
  }

  function openDraftOverlay() {
    draftOverlayOpen = true;
    renderDraftOverlay();
    flashDraftLabel();
  }

  function closeDraftOverlay() {
    draftOverlayOpen = false;
    expandedDraftId = null;
    resetDraftSwipe();
    resetDraftLabel();
    const veil = document.getElementById('draft-layer');
    if (veil) veil.hidden = true;
  }

  /** 展开的草稿收回成列表（浮层保持打开）。 */
  function collapseExpanded() {
    if (!expandedDraftId) return;
    expandedDraftId = null;
    refreshDraftList();
  }

  /** 从浮层跳到别的路由：浮层没有历史记录，直接按普通导航处理。 */
  function leaveOverlayTo(hash) {
    draftOverlayOpen = false;
    expandedDraftId = null;
    resetDraftLabel();
    const veil = document.getElementById('draft-layer');
    if (veil) veil.hidden = true;
    if (isTabHash(hash)) navigateTab(hash);
    else navigate(hash);
  }

  /** 草稿列表紧贴悬浮导航上方（留一点间隙），内容向上生长。 */
  function positionDraftLayer() {
    const layer = document.getElementById('draft-layer');
    const nav = document.querySelector('.nav-bar');
    if (!layer || !nav) return;
    const navRect = nav.getBoundingClientRect();
    // 贴着导航栏上边再让出一点，最后一条标题不要挨着「行程 / 回忆」。
    const bottom = Math.round(window.innerHeight - navRect.top) + 12;
    layer.style.top = 'auto';
    layer.style.bottom = `${bottom}px`;
    // 允许列表使用到状态栏以下的可用范围，避免浮层顶部钻到状态栏里。
    const topSafe = Math.max(0, document.getElementById('app')?.getBoundingClientRect().top || 0);
    layer.style.maxHeight = `${Math.max(120, Math.round(window.innerHeight - bottom - topSafe))}px`;
    syncDraftFade();
  }

  /** 只给真正被截断的上下边缘加渐隐，短列表不淡化。 */
  function syncDraftFade() {
    const layer = document.getElementById('draft-layer');
    if (!layer || layer.hidden) return;
    const overflow = Math.max(0, layer.scrollHeight - layer.clientHeight);
    const top = Math.min(28, layer.scrollTop);
    const bottom = Math.min(28, overflow - layer.scrollTop);
    layer.style.setProperty('--draft-fade-top', `${top > 0 ? top : 0}px`);
    layer.style.setProperty('--draft-fade-bottom', `${bottom > 0 ? bottom : 0}px`);
  }

  // FLIP 时长与缓动，与 `.draft-row` / `.draft-swipe-delete` 的过渡风格一致。
  const DRAFT_FLIP_MS = 240;
  const DRAFT_FLIP_EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)';

  /** 记录草稿顶层元素（`.draft-swipe` / `.draft-expanded`）当前位置，用于 FLIP 平滑过渡。 */
  function snapshotDraftRects(list) {
    const map = new Map();
    if (!list) return map;
    for (const el of list.children) {
      const key = el?.dataset?.draftId;
      if (key != null) map.set(String(key), el.getBoundingClientRect());
    }
    return map;
  }

  /** FLIP：重渲染后把元素从旧位置/尺寸平滑过渡到新位置/尺寸，新增项淡入，删除项由布局自然补位。 */
  function playDraftFlip(list, firstRects) {
    if (!list) return;
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const el of list.children) {
      const key = el?.dataset?.draftId;
      if (key == null) continue;
      // 清掉可能残留的 FLIP 内联样式，测量真实“末位”。
      el.style.transition = 'none';
      el.style.transform = '';
      el.style.transformOrigin = '';
      el.style.opacity = '';
      const last = el.getBoundingClientRect();
      const first = firstRects.get(String(key));
      if (reduceMotion) {
        el.style.transition = '';
        continue;
      }
      if (first) {
        const dx = first.left - last.left;
        const dy = first.top - last.top;
        const sx = last.width ? first.width / last.width : 1;
        const sy = last.height ? first.height / last.height : 1;
        const moved =
          Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01;
        if (moved) {
          el.style.transformOrigin = 'top left';
          el.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
          // 强制 reflow，确保“假”起点先生效，再过渡回真实位置。
          void el.offsetWidth;
          el.style.transition = `transform ${DRAFT_FLIP_MS}ms ${DRAFT_FLIP_EASE}`;
          el.style.transform = '';
          const onEnd = (event) => {
            if (event.propertyName !== 'transform') return;
            el.style.transition = '';
            el.style.transformOrigin = '';
            el.removeEventListener('transitionend', onEnd);
          };
          el.addEventListener('transitionend', onEnd);
        } else {
          el.style.transition = '';
        }
      } else {
        // 新出现的项（如刚展开的预览）淡入。
        el.style.opacity = '0';
        void el.offsetWidth;
        el.style.transition = `opacity ${DRAFT_FLIP_MS}ms ease`;
        el.style.opacity = '';
        const onEnd = (event) => {
          if (event.propertyName !== 'opacity') return;
          el.style.transition = '';
          el.removeEventListener('transitionend', onEnd);
        };
        el.addEventListener('transitionend', onEnd);
      }
    }
  }

  function refreshDraftList() {
    const list = document.getElementById('draft-list');
    if (!list) return;
    const drafts = sortedDrafts();
    // FIRST：重渲染前记录每条草稿的位置/尺寸。
    const firstRects = snapshotDraftRects(list);
    resetDraftSwipe();
    list.innerHTML = drafts.length
      ? drafts.map((draft) => draftRowMarkup(draft, expandedDraftId === draft.id)).join('')
      : `<p class="draft-none">${t('draft.none')}</p>`;
    if (!drafts.length) {
      closeDraftOverlay();
      return;
    }
    // PLAY：用 FLIP 把“重渲染后的突变”平滑过渡到位。
    playDraftFlip(list, firstRects);
    requestAnimationFrame(syncDraftFade);
    if (expandedDraftId) {
      const escaped =
        typeof CSS !== 'undefined' && CSS.escape
          ? CSS.escape(String(expandedDraftId))
          : String(expandedDraftId).replace(/["\\]/g, '\\$&');
      const expanded = list.querySelector(`[data-draft-id="${escaped}"]`);
      if (expanded && typeof expanded.scrollIntoView === 'function') {
        requestAnimationFrame(() => {
          try {
            expanded.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
          } catch {
            // ignore
          }
        });
      }
    }
  }

  // ---- journey plan: prompt → AI plan → read-only table --------------------

  const planState = {
    text: '',
    messages: [],
    busy: false,
    items: [],
    suggestion: '',
    title: '',
    editingTitle: false,
    backgroundIndex: -1,
    draftId: '',
    draftCreatedAt: '',
    tab: 'chat',
    // 每次新建或发送都递增，离开页面后丢弃还在路上的 AI 回复。
    turn: 0,
    splitView: false,
    splitPreferred: false,
    // 聊天里询问的出发 / 返回地址，以及当前选项列表的选中态。
    departAddress: null,
    returnAddress: null,
    addressPrompt: null,
    addressChoice: null,
    addressStage: 'idle',
    // 日期时间询问：出发日期 / 出发时间 / 返回日期 / 返回时间，分开四次用专用控件询问。
    timeStage: 'idle',
    timePrompt: null,
    timeChoice: null,
    departDateRange: null,
    departTimeRange: null,
    returnDateRange: null,
    returnTimeRange: null,
  };
  // 跳去常用地址页 / 地图选点时暂存整个计划，返回后原样恢复。
  let planStateSnapshot = null;
  let planAddressRequest = null;
  let planScrollSettleTimer = null;
  let savingPlan = null;

  /** Full-screen painting behind the plan page, in the same order as the suggestions. */
  const PLAN_BACKGROUNDS = ['paintings/athens.jpg', 'paintings/louvre.jpg', 'paintings/neuschwanstein.jpg'];
  const PLAN_BACKGROUNDS_WIDE = ['paintings/athens-wide.png', 'paintings/louvre-wide.png', 'paintings/neuschwanstein-wide.png'];

  function resetPlanState() {
    savingPlan = null;
    planState.turn += 1;
    planState.text = '';
    planState.messages = [];
    planState.busy = false;
    planState.items = [];
    planState.suggestion = '';
    planState.title = '';
    planState.editingTitle = false;
    planState.backgroundIndex = -1;
    planState.draftId = '';
    planState.draftCreatedAt = '';
    planState.tab = 'chat';
    planState.splitView = false;
    planState.departAddress = null;
    planState.returnAddress = null;
    planState.addressPrompt = null;
    planState.addressChoice = null;
    planState.addressStage = 'idle';
    planState.timeStage = 'idle';
    planState.timePrompt = null;
    planState.timeChoice = null;
    planState.departDateRange = null;
    planState.departTimeRange = null;
    planState.returnDateRange = null;
    planState.returnTimeRange = null;
    // splitPreferred 保留用户偏好，不在每次重置时清掉
  }

  let currentRouteName = '';
  // 记下最近的主页面，创建草稿页没有底部导航，返回键要能回到这里。
  let lastTabHash = '#/';
  let pendingDraft = null;
  let draftOverlayOpen = false;
  let expandedDraftId = null;
  let suppressPopCount = 0;

  /**
   * 旧草稿没有保存背景序号，按草稿 ID 推导出固定的一张，
   * 这样首次重新打开也不会换来换去。
   */
  function backgroundIndexForDraft(draft) {
    const saved = draft?.backgroundIndex;
    if (Number.isInteger(saved) && saved >= 0 && saved < PLAN_BACKGROUNDS.length) return saved;
    const seed = String(draft?.id || draft?.createdAt || '');
    let hash = 0;
    for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
    return hash % PLAN_BACKGROUNDS.length;
  }

  /**
   * Resolve against the document, not the stylesheet: the background-image
   * rule lives in css/journey-memories.css, so a relative URL here would be
   * looked up under /css/ instead of / (and break file:// WebView too).
   */
  function planBackgroundUrl(index) {
    const useWide = (window.matchMedia && window.matchMedia('(min-width: 600px)').matches) || (typeof window.innerWidth === 'number' && window.innerWidth >= 600);
    const list = useWide ? PLAN_BACKGROUNDS_WIDE : PLAN_BACKGROUNDS;
    const path = list[index];
    return path ? new URL(path, document.baseURI).href : '';
  }

  /** Pick a fresh hint together with the painting that goes with it. */
  function pickPlanSuggestion() {
    const pool = planPlaceholders();
    const index = Math.floor(Math.random() * pool.length);
    return { index, text: pool[index] || '' };
  }

  function planPlaceholders() {
    const dict = I18N[getLocale()] || I18N.zh;
    const list = Array.isArray(dict.plan?.placeholders) ? dict.plan.placeholders : [];
    return list.length ? list : I18N.zh.plan.placeholders;
  }

  // 主题/主题词的判断交给 AI：`/api/ai/journey-plan` 以三语提取 `destination`，
  // 不再用硬编码中文 `PLAN_TITLE_THEMES` 关键词匹配；标题从目的地 + `titleSuffix` 生成。
  /** 从已提取的目的地里提炼一个短标题；目的地无可用时用首条消息兜底。 */
  function autoPlanTitle() {
    const items = Array.isArray(planState.items) ? planState.items : [];
    const destinations = items
      .map((item) => String(item?.destination ?? '').trim())
      .filter(Boolean);

    let base;
    if (destinations.length) {
      base = destinations.slice(0, 2).join('·');
      if (destinations.length > 2) base += t('plan.listMore');
    } else {
      // 无 AI 提取目的地时的代码兜底；中文口语剥离只作用于这一分支。
      base = String(
        planState.messages.find((message) => message.role === 'user')?.content || planState.text || '',
      ).trim();
      base = base
        .replace(/^(?:我)?(?:想要|想|要|打算|计划|准备)/, '')
        .replace(/^(?:去|到|前往|看看?|逛逛?|游)/, '')
        .replace(/[，。！？!?].*$/, '')
        .trim();
      if (base.length > 14) base = `${base.slice(0, 14)}…`;
    }
    if (!base) return t('plan.title');
    const title = `${base}${t('plan.titleSuffix')}`;
    return title.length > 24 ? `${title.slice(0, 24)}…` : title;
  }

  function planTitle() {
    return String(planState.title || '').trim() || autoPlanTitle();
  }

  // 时间线索的识别交给 AI：`/api/ai/journey-plan` 以三语提取 `departTime` / `returnTime`，
  // 明确指示「只在用户确实提到日期 / 星期 / 相对时间 / 时刻时才填、否则留空、不要推测或编造」，
  // 并由 `normalizePlanTime` 规范化。这里不再用硬编码中英文关键词表 `PLAN_TIME_CUE` 二次过滤。
  function sanitizePlanItems(items, _prompt) {
    return Array.isArray(items) ? items : [];
  }

  // ---- address prompts: frequent addresses / map pick / submit ----------

  function planOrigins() {
    return Array.isArray(state.user?.usualOrigin) ? [...state.user.usualOrigin] : [];
  }

  function originLabel(origin) {
    if (!origin) return '';
    return String(
      origin.name || origin.address ||
        [origin.district, origin.city, origin.province].filter(Boolean).join('') ||
        t('settings.positionFallback'),
    ).trim();
  }

  /** 同名地点可能很多，补充完整地址与坐标供 AI 消歧，聊天气泡只作为小字备注。 */
  function addressDetailLabel(address) {
    if (!address) return '';
    const name = originLabel(address);
    const parts = [];
    const full = String(address.address || '').trim();
    if (full && full !== name) parts.push(full);
    const region = [address.province, address.city, address.district].filter(Boolean).join('');
    if (region && region !== name && region !== full) parts.push(region);
    if (Number.isFinite(address.lat) && Number.isFinite(address.lng)) {
      parts.push(`${Number(address.lat).toFixed(6)}, ${Number(address.lng).toFixed(6)}`);
    }
    return parts.join(' · ');
  }

  function samePlanAddress(a, b) {
    if (!a || !b) return false;
    if ([a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) {
      return Math.abs(a.lat - b.lat) < 0.0001 && Math.abs(a.lng - b.lng) < 0.0001;
    }
    return originLabel(a) === originLabel(b);
  }

  /** Most recently chosen address, or the newest saved one when no pick exists. */
  function latestPlanOrigin(origins) {
    const list = Array.isArray(origins) ? origins : [];
    if (!list.length) return null;
    const stamped = list.filter((item) => item && Number.isFinite(Date.parse(item.lastUsedAt || '')));
    if (stamped.length) {
      return stamped.reduce((best, item) =>
        Date.parse(item.lastUsedAt) > Date.parse(best.lastUsedAt) ? item : best);
    }
    return list[list.length - 1] || null;
  }

  async function savePlanOrigins(origins) {
    const result = await api('/api/me/usual-origin', { method: 'PUT', body: { origins } });
    state.user.usualOrigin = result.usualOrigin || origins;
    cacheUser(state.user);
  }

  async function recordPlanOrigin(address, addToFrequent) {
    const origins = planOrigins();
    const stamp = new Date().toISOString();
    const idx = origins.findIndex((item) => samePlanAddress(item, address));
    if (idx >= 0) {
      origins[idx] = { ...origins[idx], lastUsedAt: stamp };
    } else if (addToFrequent) {
      origins.push({ ...address, lastUsedAt: stamp });
    } else {
      return;
    }
    try { await savePlanOrigins(origins); } catch { /* keep the choice even if saving fails */ }
  }

  function snapshotPlanState() {
    planStateSnapshot = {
      ...planState,
      messages: planState.messages.map((message) => ({ ...message })),
      items: planState.items.map((item) => ({ ...item })),
      addressChoice: planState.addressChoice ? { ...planState.addressChoice } : null,
    };
  }

  function requestPlanAddress(kind, source, choiceType = source) {
    snapshotPlanState();
    planAddressRequest = { kind, source, choiceType, returnHash: location.hash || '#/new' };
    navigate('#/settings/origin');
  }

  function applyPlanAddressPick(kind, source, address) {
    const choice = {
      type: planAddressRequest?.choiceType || source,
      address: address ? { ...address } : null,
      addToFrequent: false,
    };
    planState.addressChoice = choice;
    // 返回创建页时 render() 会用快照覆盖 planState，选中项也要一起带回去。
    if (planStateSnapshot) planStateSnapshot.addressChoice = { ...choice };
    const target = planAddressRequest?.returnHash || '#/new';
    planAddressRequest = null;
    navigate(target);
  }

  function planAddressOptions(kind) {
    if (kind === 'plan') {
      return [
        { key: 'plan-yes', label: t('plan.planAskYes') },
        { key: 'plan-no', label: t('plan.planAskNo') },
      ];
    }
    // 修改地址前先问「是否要改」，这也是一个控件；选「要改」才展开地址选择。
    if (kind === 'return-confirm' || kind === 'depart-confirm') {
      return [
        { key: 'modify-yes', label: t('plan.modifyYes') },
        { key: 'modify-no', label: t('plan.modifyNo') },
      ];
    }
    const origins = planOrigins();
    const recent = latestPlanOrigin(origins);
    const options = [];
    // 「与之前相同，不修改」：用户答过该问题时，提供保留原答案的选项
    if (kind === 'return' || kind === 'depart') options.push({ key: 'same', label: t('plan.addrOptSame') });
    if (recent) {
      options.push({ key: 'frequent', label: t('plan.addrOptFrequent'), detail: originLabel(recent), address: recent });
    }
    if (origins.length >= 2) options.push({ key: 'other', label: t('plan.addrOptOther') });
    options.push({ key: 'new', label: kind === 'depart' ? t('plan.addrOptNewDepart') : t('plan.addrOptNewReturn') });
    options.push({ key: 'skip', label: t('plan.addrOptSkip') });
    return options;
  }

  function addressChoiceMarkup(kind) {
    const choice = planState.addressChoice || {};
    const rows = planAddressOptions(kind).map((option) => {
      const active = choice.type === option.key;
      let detail = '';
      if (option.key === 'frequent' && option.detail) {
        detail = `<span class="chat-addr-detail">${esc(option.detail)}</span>`;
      } else if (active && choice.address && (option.key === 'other' || option.key === 'new')) {
        detail = `<span class="chat-addr-detail">${esc(t('plan.addrSelected', { name: originLabel(choice.address) }))}</span>`;
      }
      if (active && option.key === 'new' && choice.address) {
        detail += `<label class="chat-addr-check" data-action="plan-addr-check"><input type="checkbox" ${choice.addToFrequent ? 'checked' : ''} /> ${esc(t('plan.addrAddToFrequent'))}</label>`;
      }
      return `<div class="chat-addr-option${active ? ' active' : ''}" role="button" tabindex="0" data-action="plan-addr-option" data-option="${option.key}" data-kind="${kind}">
        <span class="chat-addr-radio" aria-hidden="true"></span>
        <span class="chat-addr-label">${esc(option.label)}</span>
        ${detail}
      </div>`;
    }).join('');
    return `<div class="chat-address-options">
      <div class="chat-addr-list">${rows}</div>
      <button type="button" class="btn primary chat-addr-submit" data-action="plan-addr-submit" ${choice.type ? '' : 'disabled'}>${esc(t('plan.addrSubmit'))}</button>
    </div>`;
  }

  function extractAddressMarker(content) {
    const text = String(content || '');
    const depart = text.includes('[[ASK_DEPART]]');
    const ret = text.includes('[[ASK_RETURN]]');
    const plan = text.includes('[[ASK_PLAN]]');
    return {
      content: text
        .replace(/\[\[ASK_(?:DEPART|RETURN|PLAN)\]\]/g, '')
        .replace(/\s+([。！？!?，,.;；])/g, '$1')
        .trim(),
      prompt: depart ? 'depart' : ret ? 'return' : plan ? 'plan' : null,
    };
  }

  async function submitPlanAddressChoice() {
    const session = state.session;
    const turn = planState.turn;
    const choice = planState.addressChoice;
    const kind = planState.addressPrompt;
    if (!choice || !kind || planState.busy) return;

    if (kind === 'plan') {
      const yes = choice.type === 'plan-yes';
      const text = yes ? t('plan.planAskMsgYes') : t('plan.planAskMsgNo');
      planState.addressChoice = null;
      planState.addressPrompt = null;
      planState.addressStage = yes ? 'await-depart' : 'plan-declined';
      planState.messages.push({ role: 'user', content: text });
      planState.busy = true;
      storeDraft();
      renderNewJourney();
      runChatTurn();
      return;
    }

    // 「是否要改地址」控件：选「要改」才展开地址选择；选「不改」则保留原地址。
    if (kind === 'return-confirm' || kind === 'depart-confirm') {
      const yes = choice.type === 'modify-yes';
      planState.addressChoice = null;
      planState.addressPrompt = null;
      if (yes) {
        // 再次提问时把控件预置为之前的回答，并提供「与之前相同，不修改」。
        if (kind === 'return-confirm') {
          planState.addressPrompt = 'return';
          planState.addressChoice = planState.returnAddress
            ? { type: 'same', address: { ...planState.returnAddress }, addToFrequent: false }
            : null;
        } else {
          planState.addressPrompt = 'depart';
          planState.addressChoice = planState.departAddress
            ? { type: 'frequent', address: { ...planState.departAddress }, addToFrequent: false }
            : null;
        }
        renderNewJourney();
        return;
      }
      if (kind === 'return-confirm') {
        // 不改返回地址：保留原返回地址，进入日期/时间。
        planState.addressStage = 'done';
        planState.busy = false;
        storeDraft();
        startTimeFlow();
        return;
      }
      planState.busy = false;
      storeDraft();
      renderNewJourney();
      return;
    }

    const same = choice.type === 'same';
    // 「与之前相同，不修改」：保留该题之前的回答，不改动
    const address = same
      ? (kind === 'return' ? planState.returnAddress : planState.departAddress)
      : choice.address;
    if (kind === 'depart') planState.departAddress = address || null;
    else planState.returnAddress = address || null;

    if (address && !same) {
      await recordPlanOrigin(address, choice.type === 'new' && choice.addToFrequent);
      if (session !== state.session || turn !== planState.turn) return;
    }

    const name = address ? originLabel(address) : t('plan.addrOptSkip');
    const detail = addressDetailLabel(address);
    const nameForAi = detail ? `${name}（${detail}）` : name;
    const text = kind === 'depart'
      ? t('plan.addrMsgDepart', { name: nameForAi })
      : t('plan.addrMsgReturn', { name: nameForAi });
    const displayContent = kind === 'depart'
      ? t('plan.addrMsgDepart', { name })
      : t('plan.addrMsgReturn', { name });
    planState.addressChoice = null;
    planState.addressPrompt = null;
    planState.addressStage = kind === 'depart' ? 'await-return' : 'done';
    planState.messages.push({ role: 'user', content: text, displayContent, displayDetail: detail, addressReply: true });
    if (kind === 'return') {
      // 出发/返回地点确认后，仿照其方式分开四次询问日期时间。
      planState.busy = false;
      storeDraft();
      startTimeFlow();
      return;
    }
    if (kind === 'depart') {
      // 修改出发地址后：先用控件问「是否要改返回地址」，确认要改再展开地址选择。
      planState.busy = false;
      planState.addressPrompt = 'return-confirm';
      planState.addressChoice = null;
      planState.messages.push({ role: 'assistant', content: t('plan.askReturnModify') });
      storeDraft();
      renderNewJourney();
      return;
    }
    planState.busy = true;
    storeDraft();
    renderNewJourney();
    runChatTurn();
  }

  // ---- date/time prompts: departure date / departure time / return date / return time ----------
  // 仿照出发地 / 返回地：用专用控件替代聊天框，分开四次询问；日期暂不确定时跳过对应的时间区间。

  const TIME_ASK_KEYS = {
    'depart-date': 'plan.askDepartDate',
    'depart-time': 'plan.askDepartTime',
    'return-date': 'plan.askReturnDate',
    'return-time': 'plan.askReturnTime',
  };
  const TIME_MSG_KEYS = {
    'depart-date': 'plan.timeMsgDepartDate',
    'depart-time': 'plan.timeMsgDepartTime',
    'return-date': 'plan.timeMsgReturnDate',
    'return-time': 'plan.timeMsgReturnTime',
  };

  function timeAskKey(kind) { return TIME_ASK_KEYS[kind] || 'plan.askDepartDate'; }
  function timeMsgKey(kind) { return TIME_MSG_KEYS[kind] || 'plan.timeMsgDepartDate'; }

  /** Start the four-question time flow once departure/return addresses are settled. */
  function startTimeFlow() {
    if (planState.timeStage !== 'idle') return;
    planState.timeStage = 'await-depart-date';
    askTime('depart-date');
  }

  /** Show one time question with its dedicated panel, replacing the chat input. */
  function askTime(kind) {
    planState.timePrompt = kind;
    planState.timeStage = `await-${kind}`;
    planState.timeChoice = {}; // 不强制 mode，timeChoiceMarkup 用之前回答预置
    planState.messages.push({ role: 'assistant', content: t(timeAskKey(kind)) });
    storeDraft();
    renderNewJourney();
  }

  function pushTimeUserMessage(text, displayContent) {
    const message = { role: 'user', content: text, timeReply: true };
    if (displayContent && displayContent !== text) message.displayContent = displayContent;
    planState.messages.push(message);
  }

  /** Finish the four questions and let the plan extractor see the collected dates. */
  function finishTimeFlow() {
    planState.timePrompt = null;
    planState.timeStage = 'done';
    planState.timeChoice = null;
    planState.busy = true;
    storeDraft();
    renderNewJourney();
    runChatTurn();
  }

  function timeChoiceState(kind) {
    const stored = kind === 'depart-date' ? planState.departDateRange
      : kind === 'depart-time' ? planState.departTimeRange
      : kind === 'return-date' ? planState.returnDateRange
      : planState.returnTimeRange;
    const choice = planState.timeChoice || {};
    const mode = choice.mode || (stored?.uncertain ? 'uncertain' : stored?.allDay ? 'all-day' : 'range');
    return { stored, choice, mode };
  }

  function timeChoiceMarkup(kind) {
    const isDate = kind.endsWith('-date');
    const { stored, choice, mode } = timeChoiceState(kind);
    const dateRange = kind === 'depart-time' ? planState.departDateRange : planState.returnDateRange;
    const firstDay = dateRange && !dateRange.uncertain ? (dateRange.start || '') : '';
    const lastDay = dateRange && !dateRange.uncertain ? (dateRange.end || dateRange.start || '') : '';
    // 日期区间提示按出发 / 返回分开，明确是「可以最早 / 晚哪天」，避免与具体那天混淆。
    const rangeHint = isDate
      ? t(kind === 'depart-date' ? 'plan.timeDateHintDepart' : 'plan.timeDateHintReturn')
      : '';
    // 「最早 / 最晚」对应的那一天，写进选时间前面的提示里。
    const firstDayLabel = firstDay ? fmtDay(firstDay) : '';
    const lastDayLabel = lastDay ? fmtDay(lastDay) : '';

    const optionRow = (key, label, active) => `
      <div class="chat-addr-option${active ? ' active' : ''}" role="button" tabindex="0" data-action="plan-time-mode" data-option="${key}">
        <span class="chat-addr-radio" aria-hidden="true"></span>
        <span class="chat-addr-label">${esc(label)}</span>
      </div>`;

    let fields;
    if (isDate) {
      const startRaw = choice.startDate ?? (stored && !stored.uncertain ? (stored.start || '') : '');
      const endRaw = choice.endDate ?? (stored && !stored.uncertain ? (stored.end || stored.start || '') : '');
      const startVal = esc(startRaw);
      const endVal = esc(endRaw);
      fields = `
        <div class="chat-time-fields"${mode === 'uncertain' ? ' hidden' : ''}>
          <label class="chat-time-label">${esc(t('plan.timeStartDate'))}
            <input type="date" class="chat-time-input" data-time-field="start-date" value="${startVal}" />
          </label>
          <label class="chat-time-label">${esc(t('plan.timeEndDate'))}
            <input type="date" class="chat-time-input" data-time-field="end-date" value="${endVal}" />
          </label>
        </div>`;
    } else {
      const startRaw = choice.startTime ?? (stored && !stored.uncertain && !stored.allDay ? (stored.start || '') : '');
      const endRaw = choice.endTime ?? (stored && !stored.uncertain && !stored.allDay ? (stored.end || '') : '');
      const startVal = esc(startRaw);
      const endVal = esc(endRaw);
      fields = `
        <div class="chat-time-fields"${mode === 'range' ? '' : ' hidden'}>
          <label class="chat-time-label">${esc(t('plan.timeStartTime', { firstDay: firstDayLabel }))}
            <input type="time" class="chat-time-input" data-time-field="start-time" value="${startVal}" />
          </label>
          <label class="chat-time-label">${esc(t('plan.timeEndTime', { lastDay: lastDayLabel }))}
            <input type="time" class="chat-time-input" data-time-field="end-time" value="${endVal}" />
          </label>
        </div>`;
    }

    let rows;
    if (isDate) {
      // 「最早出发 / 最晚出发」日期输入放在「指定日期」大框里边。
      const rangeRow = `
        <div class="chat-addr-option chat-time-range-option${mode === 'range' ? ' active' : ''}" role="button" tabindex="0" data-action="plan-time-mode" data-option="range">
          <span class="chat-addr-radio" aria-hidden="true"></span>
          <span class="chat-addr-label">${esc(t('plan.timeOptRangeDate'))}</span>
          ${fields}
        </div>`;
      rows = rangeRow + optionRow('uncertain', t('plan.timeOptUncertain'), mode === 'uncertain');
    } else {
      // 「最早 / 最晚」时间输入放在「指定时间」大框里边；「全天」选项在框里提示。
      const rangeRow = `
        <div class="chat-addr-option chat-time-range-option${mode === 'range' ? ' active' : ''}" role="button" tabindex="0" data-action="plan-time-mode" data-option="range">
          <span class="chat-addr-radio" aria-hidden="true"></span>
          <span class="chat-addr-label">${esc(t('plan.timeOptRangeTime'))}</span>
          ${fields}
        </div>`;
      const allDayRow = `
        <div class="chat-addr-option${mode === 'all-day' ? ' active' : ''}" role="button" tabindex="0" data-action="plan-time-mode" data-option="all-day">
          <span class="chat-addr-radio" aria-hidden="true"></span>
          <span class="chat-addr-label">${esc(t('plan.timeOptAllDay'))}</span>
          <span class="chat-time-sub-hint">${esc(t('plan.timeAllDayHint'))}</span>
        </div>`;
      rows = rangeRow + allDayRow + optionRow('uncertain', t('plan.timeOptUncertain'), mode === 'uncertain');
    }

    return `<div class="chat-address-options chat-time-options" data-time-kind="${kind}">
      ${isDate ? `<p class="chat-time-hint">${esc(rangeHint)}</p>` : ''}
      <div class="chat-addr-list">${rows}</div>
      <button type="button" class="btn primary chat-addr-submit" data-action="plan-time-submit">${esc(t('plan.addrSubmit'))}</button>
    </div>`;
  }

  /** Keep typed field values across re-renders when the user toggles options. */
  function syncTimeChoiceFromDom() {
    const panel = document.querySelector('.chat-time-options');
    if (!panel) return;
    const read = (name) => String(panel.querySelector(`[data-time-field="${name}"]`)?.value || '').trim();
    const kind = panel.dataset.timeKind || '';
    const tc = planState.timeChoice || { mode: 'range' };
    if (kind.endsWith('-date')) {
      tc.startDate = read('start-date');
      tc.endDate = read('end-date');
    } else {
      tc.startTime = read('start-time');
      tc.endTime = read('end-time');
    }
    planState.timeChoice = tc;
  }

  /** Validate one time-range panel submission. */
  function readTimeChoice(kind, val) {
    const isDate = kind.endsWith('-date');
    const { mode } = timeChoiceState(kind);
    if (mode === 'uncertain') return { uncertain: true };
    if (!isDate && mode === 'all-day') return { allDay: true };
    if (isDate) {
      const start = val('start-date');
      const end = val('end-date') || start;
      if (!start) return null;
      if (end < start) return { error: t('plan.errOrder') };
      return { start, end };
    }
    const start = val('start-time');
    const end = val('end-time');
    if (!start || !end) return null;
    // Single-day ranges need an ordered time span; multi-day ranges only need
    // a start time on the first day and an end time on the last day.
    const dateRange = kind === 'depart-time' ? planState.departDateRange : planState.returnDateRange;
    const firstDay = dateRange?.start || '';
    const lastDay = dateRange?.end || firstDay;
    if (firstDay && lastDay === firstDay && end < start) return { error: t('plan.errOrder') };
    return { start, end };
  }

  function submitPlanTimeChoice() {
    const kind = planState.timePrompt;
    if (!kind || planState.busy) return;
    const panel = document.querySelector('.chat-time-options');
    const val = (name) => String(panel?.querySelector(`[data-time-field="${name}"]`)?.value || '').trim();
    const result = readTimeChoice(kind, val);
    if (!result) {
      toast(t(kind.endsWith('-date') ? 'plan.errDateRequired' : 'plan.errTimeRequired'), 'error');
      return;
    }
    if (result.error) {
      toast(result.error, 'error');
      return;
    }

    const uncertain = Boolean(result.uncertain);
    const join = t('plan.timeJoin');
    let rangeText;
    let displayRange;
    let stored;
    if (uncertain) {
      rangeText = t('plan.timeOptUncertain');
      displayRange = rangeText;
      stored = { uncertain: true };
    } else if (result.allDay) {
      rangeText = t('plan.timeOptAllDay');
      displayRange = rangeText;
      stored = { allDay: true };
    } else if (kind.endsWith('-date')) {
      rangeText = result.start === result.end ? result.start : `${result.start} ${join} ${result.end}`;
      const dStart = fmtDay(result.start);
      const dEnd = fmtDay(result.end);
      displayRange = result.start === result.end ? dStart : `${dStart} ${join} ${dEnd}`;
      stored = { start: result.start, end: result.end };
    } else {
      const dateRange = kind === 'depart-time' ? planState.departDateRange : planState.returnDateRange;
      const firstDay = dateRange?.start || '';
      const lastDay = dateRange?.end || firstDay;
      const startDt = `${firstDay} ${result.start}`.trim();
      const endDt = `${lastDay} ${result.end}`.trim();
      rangeText = `${startDt} ${join} ${endDt}`;
      const tStart = fmtDateTimeSetting(firstDay, result.start);
      const tEnd = fmtDateTimeSetting(lastDay, result.end);
      displayRange = `${tStart} ${join} ${tEnd}`;
      stored = { start: result.start, end: result.end };
    }

    // 结构化保存 + 以自然语言写入对话，交给行程提取使用；气泡展示遵循用户的日期/时间格式设置。
    if (kind === 'depart-date') planState.departDateRange = stored;
    else if (kind === 'depart-time') planState.departTimeRange = stored;
    else if (kind === 'return-date') planState.returnDateRange = stored;
    else planState.returnTimeRange = stored;
    pushTimeUserMessage(
      t(timeMsgKey(kind), { range: rangeText }),
      t(timeMsgKey(kind), { range: displayRange }),
    );

    planState.timeChoice = null;
    planState.timePrompt = null;

    if (kind === 'depart-date') {
      if (uncertain) {
        // 出发日期暂不确定：不再询问出发时间区间。
        planState.departTimeRange = null;
        askTime('return-date');
      } else {
        askTime('depart-time');
      }
      return;
    }
    if (kind === 'depart-time') {
      askTime('return-date');
      return;
    }
    if (kind === 'return-date') {
      if (uncertain) {
        // 返回日期暂不确定：不再询问返回时间区间。
        planState.returnTimeRange = null;
        finishTimeFlow();
      } else {
        askTime('return-time');
      }
      return;
    }
    // kind === 'return-time'
    finishTimeFlow();
  }

  // The overlay reads a snapshot of committed drafts for the current account.
  // Device-wide legacy drafts have no reliable owner. Leave them untouched.
  let accountDrafts = [];
  function loadDrafts() {
    return state.user ? accountDrafts : [];
  }

  async function writeDraft(id, draft) {
    if (!state.user) return false;
    const session = state.session;
    try {
      const saved = await updateDraft(id, draft);
      if (session !== state.session) return false;
      accountDrafts = saved;
      if (draftOverlayOpen) refreshDraftList();
      return true;
    } catch {
      if (session === state.session) toast(t('plan.draftSaveFailed'), 'error');
      return false;
    }
  }

  function draftTitle(draft) {
    const named = String(draft?.displayTitle || draft?.title || '').trim();
    if (named) return named;
    const time = draft.departTime ? fmtDate(draft.departTime) : t('draft.untimed');
    const destination = draft.destination || t('draft.undestined');
    const created = draft.createdAt ? fmtDate(draft.createdAt) : '';
    return t('draft.title', { time, destination, created });
  }

  /** Cache the solidified input and the extracted table on this device. */
  function storeDraft() {
    const items = Array.isArray(planState.items) ? planState.items : [];
    const depart = items
      .map((item) => item?.departTime)
      .filter(Boolean)
      .sort()[0] || '';
    const destination = items.find((item) => item?.destination)?.destination || '';
    if (!planState.draftId) {
      planState.draftId = `d${Date.now()}${Math.floor(Math.random() * 1000)}`;
      planState.draftCreatedAt = new Date().toISOString();
    }
    const draft = {
      id: planState.draftId,
      text: planState.text,
      messages: planState.messages
        .filter((message) => !message.error)
        .map((message) => ({
          role: message.role,
          content: message.content,
          displayContent: message.displayContent || '',
          displayDetail: message.displayDetail || '',
          addressReply: Boolean(message.addressReply),
          timeReply: Boolean(message.timeReply),
        })),
      items,
      departTime: depart,
      destination,
      createdAt: planState.draftCreatedAt || new Date().toISOString(),
      suggestion: planState.suggestion,
      title: planState.title,
      displayTitle: planTitle(),
      backgroundIndex: planState.backgroundIndex,
      departAddress: planState.departAddress,
      returnAddress: planState.returnAddress,
      addressStage: planState.addressStage,
      timeStage: planState.timeStage,
      timePrompt: planState.timePrompt,
      departDateRange: planState.departDateRange,
      departTimeRange: planState.departTimeRange,
      returnDateRange: planState.returnDateRange,
      returnTimeRange: planState.returnTimeRange,
    };
    return writeDraft(draft.id, draft);
  }

  async function removeDraft(id) {
    if (!id) return true;
    // Invalidate the turn before starting the delete transaction. A reply
    // arriving while it commits must not queue a new autosave afterwards.
    if (id === planState.draftId) {
      planState.turn += 1;
      planState.busy = false;
    }
    const removed = await writeDraft(id, null);
    if (removed && planStateSnapshot?.draftId === id) {
      planStateSnapshot = null;
      planAddressRequest = null;
    }
    return removed;
  }

  /** 草稿按创建时间排序，最新的紧挨着加号、依次向上排列。 */
  function sortedDrafts() {
    return loadDrafts()
      .slice()
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }

  /** 选项面板替代输入框时，消息区底部要留出面板高度。 */
  function syncAddressPanelHeight() {
    const page = document.querySelector('.plan-chat-page.has-address-options');
    const panel = page?.querySelector('.chat-address-options');
    if (!page || !panel) return;
    page.style.setProperty('--addr-panel-height', `${Math.ceil(panel.getBoundingClientRect().height)}px`);
  }

  function renderNewJourney() {
    const plan = planState;
    plan.splitView = plan.splitPreferred && window.innerWidth >= 700;
    // 重新渲染会换掉滚动容器，旧容器上的延时回写不能再改当前标签。
    clearTimeout(planScrollSettleTimer);
    if (!plan.suggestion) {
      const picked = pickPlanSuggestion();
      plan.suggestion = picked.text;
      plan.backgroundIndex = picked.index;
    } else if (plan.backgroundIndex < 0) {
      // 旧草稿没存背景序号，按当时的提示语找回对应那张。
      plan.backgroundIndex = planPlaceholders().indexOf(plan.suggestion);
    }
    // 还没开口时展示可发送的示例；聊起来之后改成引导用户继续回复。
    const placeholder = esc(plan.messages.length ? t('plan.replyHint') : plan.suggestion);
    const background = planBackgroundUrl(plan.backgroundIndex);

    const chatMarkup = () => {
      const parts = [];
      if (!plan.messages.length && !plan.busy) {
        parts.push(`
          <div class="chat-empty">
            <img class="chat-logo" src="logo.png" alt="" />
            <h2>${t('plan.chatHello')}</h2>
            <p>${t('plan.chatHelloSub')}</p>
          </div>`);
      }
      plan.messages.forEach((message, index) => {
        const isUser = message.role === 'user';
        const bubble = message.displayDetail
          ? `${esc(message.displayContent || message.content)}<span class="chat-addr-note">${esc(message.displayDetail)}</span>`
          : esc(message.displayContent || message.content);
        parts.push(`
          <div class="chat-msg ${isUser ? 'is-user' : 'is-assistant'}${message.error ? ' is-error' : ''}">
            <div class="chat-bubble">${bubble}${
              message.error
                ? `<button class="chat-retry link" type="button" data-action="plan-chat-retry">${t('common.retry')}</button>`
                : ''
            }</div>
          </div>`);
      });
      if (plan.busy) {
        parts.push(`
          <div class="chat-msg is-assistant is-typing" aria-label="${t('plan.thinking')}">
            <div class="chat-bubble"><span class="chat-dots"><i></i><i></i><i></i></span></div>
          </div>`);
      }
      return parts.join('');
    };


    /** Summary table + destination tables; first table is titled “摘要”. */
    function buildTripSummary(plan) {
      const destinations = (plan.items || [])
        .map((item) => String(item?.destination ?? '').trim())
        .filter(Boolean);
      // 目的地：所有目的地都写在同一行。
      const destText = destinations.length ? esc(destinations.join(t('plan.listJoin'))) : '';

      const summarySection = (kind, address, dateRange, timeRange, itemStart, itemEnd) => {
        const isDepart = kind === 'depart';
        const label = isDepart ? t('plan.fieldDeparture') : t('plan.fieldReturnTrip');
        const info = summaryTimeInfo(dateRange, timeRange, itemStart, itemEnd, kind);
        let timeRows;
        if (info.kind === 'range') {
          // 去掉无意义的「时间区间 / 时间区间」格；「最早」「最晚」放在下边的行，节约宽度。
          timeRows = `<tr><th class="plan-subordinate">${esc(t('plan.from'))}</th><td>${esc(info.from)}</td></tr>
            <tr><th class="plan-subordinate">${esc(t('plan.to'))}</th><td>${esc(info.to)}</td></tr>`;
        } else if (info.kind === 'single') {
          timeRows = `<tr><th class="plan-subordinate">${esc(t('plan.timeSingle'))}</th><td>${esc(info.value)}</td></tr>`;
        } else {
          timeRows = '';
        }
        const addressText = address ? originLabel(address) : '';
        const addressRow = addressText
          ? `<tr><th class="plan-subordinate">${esc(t('plan.fieldAddress'))}</th><td>${esc(addressText)}</td></tr>`
          : '';
        // 出发 / 返回在用户回答之前没有任何信息，不显示表头。
        if (!timeRows && !addressRow) return '';
        // 「出发」/「返回」不再和「最早」「最晚」并列在一行；「最早」「最晚」放在下边。
        return `<tr><th colspan="2" class="plan-section-header">${esc(label)}</th></tr>${timeRows}${addressRow}`;
      };

      const items = plan.items || [];
      const firstDepart = items.map((i) => i?.departTime).filter(Boolean).sort()[0] || '';
      const returns = items.map((i) => i?.returnTime).filter(Boolean).sort();
      const lastReturn = returns[returns.length - 1] || '';

      const departure = summarySection('depart', plan.departAddress, plan.departDateRange, plan.departTimeRange, firstDepart, '');
      const ret = summarySection('return', plan.returnAddress, plan.returnDateRange, plan.returnTimeRange, '', lastReturn);

      const destRow = destText ? `<tr><th>${esc(t('plan.fieldDestination'))}</th><td>${destText}</td></tr>` : '';
      if (!destRow && !plan.departAddress && !plan.returnAddress && !firstDepart && !lastReturn
        && !plan.departDateRange && !plan.returnDateRange && !plan.departTimeRange && !plan.returnTimeRange) {
        return '';
      }
      // 只保留「摘要」这一个圆角矩形框；「摘要」标题写在框外边。
      return `<div class="plan-summary-group">
        <h3 class="plan-summary-title">${esc(t('plan.summary'))}</h3>
        <div class="plan-item plan-summary">
          <table class="plan-vertical-table"><tbody>${destRow}${departure}${ret}</tbody></table>
        </div>
      </div>`;
    }

    function summaryTimeInfo(dateRange, timeRange, itemStart, itemEnd, kind) {
      if (dateRange?.uncertain || timeRange?.uncertain || timeRange?.allDay) {
        return { kind: 'single', value: selectedTimeText(plan, kind) };
      }
      const locale = I18N[getLocale()].dateLocale;
      const prefs = getRegionPrefs();
      const fmtSingle = (day, time) => {
        const raw = `${day || ''}${time ? `T${time}` : ''}`.trim();
        const dt = raw ? new Date(raw) : null;
        const d = dt && !Number.isNaN(dt.getTime()) ? dt : null;
        if (d) return formatRegionDate(d, { locale, dateFormat: prefs.dateFormat });
        if (day) return fmtDay(day);
        return raw;
      };
      const fmtRangePoint = (day, time) => fmtDateTimeSetting(day, time);

      const dr = dateRange && !dateRange.uncertain ? dateRange : null;
      const tr = timeRange && !timeRange.uncertain ? timeRange : null;

      if (dr || tr) {
        const firstDay = dr?.start || (itemStart ? String(itemStart).slice(0, 10) : '');
        const lastDay = dr?.end || dr?.start || (itemEnd ? String(itemEnd).slice(0, 10) : firstDay);
        const startTime = tr?.allDay ? '00:00' : (tr?.start || (itemStart ? String(itemStart).slice(11, 16) : '00:00'));
        const endTime = tr?.allDay ? '23:59' : (tr?.end || (itemEnd ? String(itemEnd).slice(11, 16) : '23:59'));
        const from = fmtRangePoint(firstDay, startTime);
        const to = fmtRangePoint(lastDay, endTime);
        // 出发日期区间只有一天且是全天：不显示「最早」「最晚」，只给出那一天。
        if (kind === 'depart' && firstDay && lastDay === firstDay && (!tr || tr.allDay)) {
          return { kind: 'single', value: fmtSingle(firstDay, '') };
        }
        if (from && to) return { kind: 'range', from, to };
        if (firstDay && lastDay === firstDay && !tr) {
          return { kind: 'single', value: fmtSingle(firstDay, startTime !== '00:00' ? startTime : '') };
        }
      }

      // 已提取的单个时间
      const single = itemStart || itemEnd;
      if (single) {
        const raw = String(single);
        const dt = new Date(raw);
        if (!Number.isNaN(dt.getTime())) return { kind: 'single', value: formatRegionDate(dt, { locale, dateFormat: prefs.dateFormat }) };
        return { kind: 'single', value: fmtDay(raw.slice(0, 10)) };
      }
      return { kind: 'none' };
    }

    const tripMarkup = () => {
      const summaryMarkup = buildTripSummary(plan);
      // 只保留「摘要」这一个圆角矩形框，不再额外渲染每个目的地的第二张表。
      const hasAnything = Boolean(summaryMarkup);
      const details = hasAnything
        ? `<div class="plan-item-list">${summaryMarkup}</div>`
        : `<p class="plan-empty">${t('plan.planEmpty')}</p>`;
      const title = esc(planTitle());
      const titleMarkup = plan.editingTitle
        ? `<form class="plan-title-form" id="plan-title-form">
            <input id="plan-title-input" maxlength="40" value="${title}" placeholder="${esc(t('plan.titlePlaceholder'))}" aria-label="${esc(t('plan.editTitle'))}" />
            <button class="btn primary" type="submit">${t('plan.saveTitle')}</button>
          </form>`
        : `<button type="button" class="plan-title-edit" data-action="plan-edit-title" aria-label="${esc(t('plan.editTitle'))}">
            <span>${title}</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L18 10l-4-4L4 16v4zm12-14 2-2a2 2 0 0 1 3 3l-2 2-3-3z" /></svg>
          </button>`;

      return `
        <section class="card panel">
          <h2 class="panel-title">${titleMarkup}</h2>
          <p class="panel-sub">${t('plan.sub')}</p>
          ${details}
        </section>`;
    };

    // 重新渲染会重建滚动容器：先记下表格 / 分页的滚动位置，渲染后恢复，避免点击控件把表格带回顶端。
    const prevTripScroll = document.querySelector('.plan-trip-scroll')?.scrollTop || 0;
    const prevPagesLeft = document.getElementById('plan-pages')?.scrollLeft || 0;
    app.innerHTML = `
      <div class="screen plan-screen${background ? ' has-bg' : ''}${plan.splitView ? ' is-split' : ''}"${background ? ` style="--plan-bg: url('${background}')"` : ''}>
        <div class="plan-toolbar">
          <button class="plan-split-btn" type="button" data-action="plan-toggle-split" aria-label="Split view" title="Split view">${plan.splitView ? '⧉' : '⛶'}</button>
          <div class="plan-switch" id="plan-switch" data-active="${plan.tab}" role="tablist" aria-label="${t('plan.tabChat')} / ${t('plan.tabTrip')}">
            <span class="plan-switch-thumb" aria-hidden="true"></span>
            <button type="button" role="tab" class="${plan.tab === 'chat' ? 'active' : ''}" aria-selected="${plan.tab === 'chat'}" data-action="plan-tab" data-plan-tab="chat">${t('plan.tabChat')}</button>
            <button type="button" role="tab" class="${plan.tab === 'trip' ? 'active' : ''}" aria-selected="${plan.tab === 'trip'}" data-action="plan-tab" data-plan-tab="trip">${t('plan.tabTrip')}</button>
          </div>
        </div>
        <div class="plan-pages" id="plan-pages">
          <section class="plan-page plan-chat-page${(plan.addressPrompt || plan.timePrompt) && !plan.busy ? ' has-address-options' : ''}" role="tabpanel" aria-label="${t('plan.tabChat')}">
            <div class="chat-messages plan-edge-fade" id="chat-messages"><div class="chat-messages-inner">${chatMarkup()}</div></div>
            ${
              plan.timePrompt && !plan.busy
                ? timeChoiceMarkup(plan.timePrompt)
                : plan.addressPrompt && !plan.busy
                ? addressChoiceMarkup(plan.addressPrompt)
                : `<form class="chat-composer" id="chat-form">
                    <textarea id="chat-input" rows="1" maxlength="500" placeholder="${placeholder}" aria-label="${t('plan.send')}" ${plan.busy ? 'disabled' : ''}></textarea>
                    <button class="chat-send" type="submit" aria-label="${t('plan.send')}" ${plan.busy ? 'disabled' : ''}>
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
                    </button>
                  </form>`
            }
          </section>
          <section class="plan-page plan-trip-page" role="tabpanel" aria-label="${t('plan.tabTrip')}">
            <div class="plan-trip-scroll plan-edge-fade">
              ${tripMarkup()}
              <div class="plan-actions">
                <button class="btn primary block" type="button" data-action="plan-save">${t('plan.save')}</button>
                <div class="row plan-actions-sub">
                  <button class="btn ghost" type="button" data-action="plan-save-draft">${t('plan.saveDraft')}</button>
                  <button class="btn danger" type="button" data-action="plan-delete-draft">${t('plan.deleteDraft')}</button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>`;

    syncAddressPanelHeight();

    // 恢复聊天 / 表格滚动（分页左右位置在 paintPlanTab 里恢复）；两部分互不影响。
    requestAnimationFrame(() => {
      const trip = document.querySelector('.plan-trip-scroll');
      if (trip) trip.scrollTop = prevTripScroll;
      const pagesEl = document.getElementById('plan-pages');
      if (pagesEl) pagesEl.scrollLeft = prevPagesLeft;
    });

    const chatForm = document.getElementById('chat-form');
    const chatInput = document.getElementById('chat-input');
    chatForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      sendChatMessage();
    });
    chatInput?.addEventListener('input', () => {
      chatInput.style.height = 'auto';
      chatInput.style.height = `${Math.min(chatInput.scrollHeight, 120)}px`;
    });
    chatInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendChatMessage();
      }
    });

    const titleForm = document.getElementById('plan-title-form');
    const titleInput = document.getElementById('plan-title-input');
    titleForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      planState.title = String(titleInput?.value ?? '').trim();
      planState.editingTitle = false;
      storeDraft();
      renderNewJourney();
    });
    titleInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        planState.editingTitle = false;
        renderNewJourney();
      }
    });

    const pages = document.getElementById('plan-pages');
    if (pages) {
      pages.addEventListener('scroll', () => {
        // 滑块位置实时跟随页面横向滚动进度，不等滚动结束再跳。
        const progress = pages.clientWidth
          ? Math.min(1, Math.max(0, pages.scrollLeft / pages.clientWidth))
          : 0;
        paintPlanThumb(progress);
        clearTimeout(planScrollSettleTimer);
        planScrollSettleTimer = setTimeout(() => {
          const next = progress >= 0.5 ? 'trip' : 'chat';
          if (planState.tab !== next) {
            planState.tab = next;
            if (next === 'chat') scrollChatToBottom();
          }
        }, 80);
      }, { passive: true });
    }
    paintPlanTab(plan.tab, false);
    renderNavBar();
  }

  /** Paint the capsule position from a live 0..1 page-scroll progress. */
  function paintPlanThumb(progress) {
    const switcher = document.getElementById('plan-switch');
    if (!switcher) return;
    const thumb = switcher.querySelector('.plan-switch-thumb');
    if (thumb) thumb.style.transform = `translateX(${progress * 100}%)`;
    const active = progress >= 0.5 ? 'trip' : 'chat';
    switcher.dataset.active = active;
    switcher.querySelectorAll('[data-plan-tab]').forEach((button) => {
      const isActive = button.dataset.planTab === active;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-selected', String(isActive));
    });
  }

  /** Keep the top slider and the horizontally swiped pages in sync. */
  function paintPlanTab(tab, scroll = true) {
    planState.tab = tab;
    const target = tab === 'trip' ? 1 : 0;
    const pages = document.getElementById('plan-pages');
    if (scroll && pages && pages.scrollLeft !== target * pages.clientWidth) {
      // The scroll listener drives the thumb throughout the slide.
      pages.scrollTo({ left: target * pages.clientWidth, behavior: 'smooth' });
    } else {
      // 重新渲染后即时回到当前子页面，避免页面和胶囊各说各话。
      if (pages) pages.scrollLeft = target * pages.clientWidth;
      paintPlanThumb(target);
    }
    if (tab === 'chat') scrollChatToBottom();
  }

  function scrollChatToBottom() {
    const box = document.getElementById('chat-messages');
    if (!box) return;
    requestAnimationFrame(() => {
      box.scrollTop = box.scrollHeight;
    });
  }

  function detectAddressChangeIntent(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    const hasChange = /修改|更改|换|改成|改一下|重新选|重选|不对|错了|change|update|edit|modify|switch|wrong|different|ändern|wechseln|aktualisieren|falsch/.test(lower);
    if (!hasChange) return null;
    const hasDepart = /出发|起点|departure|depart|from|abreise|start/.test(lower);
    const hasReturn = /返回|回程|返程|return|back|rückkehr|rueckkehr/.test(lower);
    // 「返回时间」是改返回时间（日期+时间控件），不要和「返回地址」混为一谈。
    const hasReturnTime = /返回时间|返回时刻|回程时间|返程时间|rückkehrzeit|rückkehr\s*zeit|return\s*time/.test(lower);
    const hasReturnAddress = /返回地址|返回地点|回程地点|返程地点|rückkehradresse|rückkehrort|return\s*(address|location)/.test(lower);
    const hasDepartTime = /出发时间|出发时刻|abreisezeit|abreise\s*zeit|departure\s*time/.test(lower);
    if (hasDepartTime && !hasReturn) return 'depart-time';
    if (hasReturnTime && !hasDepart) return 'return-time';
    // 返回地址修改仍走地址流程
    if (hasReturnAddress && !hasDepart && !hasReturnTime) return 'return';
    if (hasDepart && !hasReturn) return 'depart';
    if (hasReturn && !hasDepart) return 'return';
    if (hasDepart && hasReturn) return planState.addressPrompt || 'depart';
    return null;
  }

  // 明确拒绝规划的关键词（zh / en / de）。先检查否定，避免把「不需要帮我规划旅程」当成要规划。
  const NO_PLAN_RE = /(不需要|不用|不想|不想要|不要|不必|无需|无须|不打算|不安排|不帮|不帮我|不帮忙|不规划|先不|暂不|暂时不|别)\s*.{0,8}\s*(规划|帮.{0,3}规划|安排|计划|行程|plan|planning|planen)|(规划|安排|计划).{0,4}(不用|不需要|不想|不要|先不)|不规划|不安排|暂时不用.{0,8}先看看|暂时不用|not now.{0,12}just looking|jetzt nicht.{0,12}schaue.{0,8}mal|no\s+(need|thanks|planning)|no\s+need.{0,20}plan|don'?t\s+.{0,20}(plan|planning)|do\s+not\s+.{0,20}(plan|planning)|no\s+planning|not\s+planning|just\s+(looking|browsing)|nicht.{0,10}planen|nichts\s+planen|kein.{0,10}(planen|planung)|keine\s+planung|nur\s+(schauen|anschauen|mal\s+schauen)/i;

  /** 用户是否明确表示不需要帮忙规划旅程（此时不应询问出发地/返回地等规划信息）。 */
  function declinesPlanning(text) {
    return NO_PLAN_RE.test(String(text ?? ''));
  }

  /** 用户是否明确要求/同意规划旅程；明确拒绝的说法优先判定为不需要。 */
  function wantsPlanning(text) {
    const s = String(text ?? '');
    if (!s.trim()) return false;
    if (declinesPlanning(s)) return false;
    return /规划|帮我安排|安排.{0,4}行程|安排旅程|\bplan\b|planning|planen|planung|reise\s+planen/i.test(s);
  }

  function sendChatMessage() {
    if (planState.busy || planState.addressPrompt || planState.timePrompt) return;
    const input = document.getElementById('chat-input');
    // 一开始的灰色示例可以直接点发送；聊起来后的「回复小熊猫」只是输入提示。
    const typed = String(input?.value ?? '').trim();
    const text = typed || (planState.messages.length ? '' : String(planState.suggestion ?? '').trim());
    if (!text) {
      input?.focus();
      return;
    }
    planState.turn += 1;
    // 首条消息由 AI 先做目的地简介并询问是否规划；用户确认后再进入地址流程。
    planState.messages.push({ role: 'user', content: text });
    planState.text = text;

    // 用户明确表示不需要帮忙规划（如「不需要帮我规划旅程」）：不再进入出发地/返回地等地址流程，
    // 也不再重复询问是否规划；目的地介绍仍然保留。用户之后明确要求规划时再放行。
    const noPlan = declinesPlanning(text);
    if (noPlan) {
      planState.addressStage = 'plan-declined';
      planState.addressChoice = null;
    }

    const addressIntent = noPlan ? null : detectAddressChangeIntent(text);
    // 改出发时间 / 改返回时间：直接调起对应的日期+时间专用控件，而不是出发地/返回地址面板。
    if (addressIntent === 'return-time' || addressIntent === 'depart-time') {
      if (input) { input.value = ''; input.style.height = 'auto'; }
      planState.busy = false;
      storeDraft();
      askTime(addressIntent === 'return-time' ? 'return-time' : 'depart-time');
      scrollChatToBottom();
      return;
    }
    if (addressIntent) {
      const current = addressIntent === 'depart' ? planState.departAddress : planState.returnAddress;
      planState.addressPrompt = addressIntent;
      planState.addressStage = addressIntent === 'depart' ? 'await-depart' : 'await-return';
      planState.addressChoice = current ? { type: 'frequent', address: { ...current }, addToFrequent: false } : null;
      planState.busy = false;
      if (input) {
        input.value = '';
        input.style.height = 'auto';
      }
      storeDraft();
      renderNewJourney();
      scrollChatToBottom();
      return;
    }

    planState.busy = true;
    if (input) {
      input.value = '';
      input.style.height = 'auto';
    }
    storeDraft();
    renderNewJourney();
    runChatTurn();
  }

  function retryChatTurn() {
    if (planState.busy) return;
    planState.turn += 1;
    const last = planState.messages[planState.messages.length - 1];
    if (last?.error) planState.messages.pop();
    planState.busy = true;
    renderNewJourney();
    runChatTurn();
  }

  /** Chat always answers in the user's configured language unless they ask otherwise. */
  function planChatSystem() {
    const locale = getLocale();
    const dict = I18N[locale] || I18N.zh;
    const lang = dict.langName || locale;
    const instruction = t('plan.chatLangInstruction', { lang, locale });
    return `${t('plan.chatSystem')} ${instruction}`;
  }

  async function runChatTurn() {
    const turn = planState.turn;
    const session = state.session;
    // AI needs the server; check first so the bubbles do not spin for 90s.
    if (!(await ensureServer())) {
      finishChatTurn({ error: t('offline.error') }, turn);
      return;
    }

    if (session !== state.session || turn !== planState.turn) return;
    const history = planState.messages
      .filter((message) => !message.error && (message.role === 'user' || message.role === 'assistant'))
      .slice(-20)
      .map((message) => ({ role: message.role, content: message.content }));
    // The plan extractor only needs the traveller's own words, not the guide's replies
    // or our generated address replies (their coordinates look like dates to the model).
    const planPrompt = planState.messages
      .filter((message) => message.role === 'user' && !message.addressReply && !message.displayDetail)
      .map((message) => message.content)
      .join('\n')
      .slice(-500);

    const [chatResult, planResult] = await Promise.allSettled([
      api('/api/ai/chat', {
        method: 'POST',
        body: { system: planChatSystem(), messages: history, locale: getLocale() },
        timeout: 90000,
      }),
      api('/api/ai/journey-plan', {
        method: 'POST',
        body: { prompt: planPrompt, locale: getLocale() },
        timeout: 90000,
      }),
    ]);

    if (session !== state.session || turn !== planState.turn) return;
    const changes = {};
    if (chatResult.status === 'fulfilled') {
      const reply = String(chatResult.value?.content ?? '').trim();
      if (reply) changes.reply = reply;
      else changes.error = t('plan.chatNoReply');
    } else {
      changes.error = chatResult.reason?.message || t('offline.error');
    }
    if (planResult.status === 'fulfilled' && Array.isArray(planResult.value?.items)) {
      changes.items = sanitizePlanItems(planResult.value.items, planPrompt);
    }
    finishChatTurn(changes, turn);
  }

  function finishChatTurn({ reply = '', error = '', items = null } = {}, turn) {
    // 用户已经离开或重新发送过，旧回复就不要再写回当前计划。
    if (turn !== planState.turn) return;
    let nextPrompt = null;
    if (reply) {
      const parsed = extractAddressMarker(reply);
      reply = parsed.content;
      nextPrompt = parsed.prompt;
      // 用户已明确拒绝规划时，不再重复弹出规划确认或进入地址流程；但用户后来明确要求规划则放行。
      if (planState.addressStage === 'plan-declined' && (nextPrompt === 'plan' || nextPrompt === 'depart' || nextPrompt === 'return')) {
        const lastUser = [...planState.messages].reverse().find((m) => m.role === 'user' && !m.addressReply)?.content || '';
        // 用户明确拒绝规划的说法不算要求规划，避免「不需要帮我规划旅程」被误判为要规划。
        const wantsPlan = wantsPlanning(lastUser);
        if (!wantsPlan) nextPrompt = null;
        else planState.addressStage = 'idle';
      }
      if (nextPrompt === 'plan' && planState.addressStage !== 'idle') nextPrompt = null;
      // 模型没按约定写标记时，仍按对话阶段兜底展示选项。
      if (!nextPrompt && !error) {
        if (planState.addressStage === 'await-depart') nextPrompt = 'depart';
        else if (planState.addressStage === 'await-return') nextPrompt = 'return';
      }
    }
    planState.addressPrompt = reply && !error ? nextPrompt : null;
    planState.addressChoice = null;
    if (reply || error) {
      planState.messages.push({ role: 'assistant', content: reply || error, error: Boolean(error) });
    }
    if (items) planState.items = items;
    planState.busy = false;
    storeDraft();
    if (currentRouteName === 'new') renderNewJourney();
  }

  /** Persist the current chat and plan back to its draft without leaving the page. */
  async function savePlanAsDraft() {
    if (!planState.messages.length && !planState.items.length) {
      toast(t('plan.noContent'), 'error');
      return;
    }
    const current = currentPage();
    if (await storeDraft() && current()) toast(t('plan.draftSavedToast'));
  }

  /** Save the extracted plan as a real journey in this device's IndexedDB. */
  async function savePlanAsJourney() {
    const session = state.session;
    const current = currentPage();
    const draftId = planState.draftId;
    const turn = planState.turn;
    const title = planState.title;
    const items = Array.isArray(planState.items) ? planState.items : [];
    const name = planTitle().trim().slice(0, 80);
    if (!name) {
      toast(t('new.errName'), 'error');
      return;
    }
    const plan = {
      items,
      departAddress: planState.departAddress,
      returnAddress: planState.returnAddress,
      departDateRange: planState.departDateRange,
      departTimeRange: planState.departTimeRange,
      returnDateRange: planState.returnDateRange,
      returnTimeRange: planState.returnTimeRange,
    };
    const description = items
      .map((item, index) => [
        item?.destination,
        (index === 0 && selectedTimeText(plan, 'depart')) || item?.departTime,
        (index === items.length - 1 && selectedTimeText(plan, 'return')) || item?.returnTime,
      ].filter(Boolean).join(' · '))
      .filter(Boolean)
      .join('；');
    const button = document.querySelector('[data-action="plan-save"]');
    // AI can replace the save button while the original write is pending.
    if (savingPlan || button?.disabled) return;
    savingPlan = plan;
    setBusy(button, true, t('busy.sending'));
    try {
      const { journey } = await api('/api/journeys', {
        method: 'POST',
        body: {
          name,
          description: description || planState.text,
          plan,
        },
      });
      if (session !== state.session) return;
      if (draftId === planState.draftId && (turn !== planState.turn || title !== planState.title)) {
        // Keep newer edits in the draft, independently of the saved snapshot.
        setBusy(button, false);
        return;
      }
      const removed = await removeDraft(draftId);
      if (!current() || draftId !== planState.draftId) return;
      if (removed) toast(t('plan.savedToast'));
      navigate(`#/journey/${journey.id}`);
    } catch (error) {
      if (!current()) return;
      toast(error instanceof ApiError ? error.message : t('api.localWriteFailed'), 'error');
      setBusy(button, false);
    } finally {
      if (savingPlan === plan) savingPlan = null;
    }
  }

  async function runAI(name, textarea, button, errorId) {
    if (!String(name).trim()) {
      showError(errorId, t('new.errName'));
      return;
    }
    hideError(errorId);
    const current = currentPage();
    button.disabled = true;
    const idle = button.textContent;
    button.textContent = t('ai.busy');
    try {
      if (!(await ensureServer()) || !current() || !button.isConnected) return;
      const data = await api('/api/ai/journey-description', {
        method: 'POST',
        body: { name: String(name).trim(), locale: getLocale() },
        timeout: 90000,
      });
      if (!current() || !button.isConnected) return;
      textarea.value = data.description;
      toast(data.mock ? t('ai.mock') : t('ai.done'));
    } catch (error) {
      if (current() && button.isConnected) showError(errorId, error.message);
    } finally {
      button.disabled = false;
      button.textContent = idle;
    }
  }

  let navCompact = false;
  let navScrollRaf = 0;
  let navScrollY = 0;
  let navIgnoreScrollUntil = 0;
  let navResizeRaf = 0;
  let navResizeTimer = null;
  const navScrollBoundSources = new WeakSet();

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
    if (['database', 'settings', 'new'].includes(route.name)) {
      // 让旧的收缩过渡回调失效，避免重建导航后把新指示器的位置打乱。
      navHost._compactToken = null;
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
          button.classList.toggle('is-active', name === currentRouteName);
          const label = button.querySelector('.nav-label');
          if (label && labelKeys[name]) label.textContent = t(labelKeys[name]);
        }
      } else {
        navHost._compactToken = null;
        navHost.innerHTML = navBar();
        bar = navHost.querySelector('.nav-bar');
      }
    } else {
      navHost._compactToken = null;
      navHost.innerHTML = '';
    }
    navHost.classList.toggle('is-compact', show && navCompact);
    if (show) {
      // 同步「草稿 / ＋」标签状态；已有按钮与 SVG 不重建。
      paintCreateLabel();
      positionNavIndicator(true, previousRect, previousVisible);
      pulseActiveNavIcon();
    } else {
      navIndicatorVisible = false;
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
    const screen = activeScreen();
    if (screen) navScrollY = screen.scrollTop || 0;

    if (indicator && targetRect && fromRect) {
      setNavIndicatorRect(indicator, fromRect, false);
      void indicator.offsetWidth;
      setNavIndicatorRect(indicator, targetRect, true);
      navIndicatorRect = targetRect;
      navIndicatorVisible = true;
    } else {
      repositionNavIndicator(false);
    }

    // 用令牌避免过期回调在页面切换/重建导航后误伤新的指示器动画。
    const token = Symbol('nav-compact');
    navHost._compactToken = token;
    const finish = () => {
      if (!navHost || navHost._compactToken !== token) return;
      if (navHost.hidden || navHost.classList.contains('is-compact') !== compact) return;
      updateNavHeight();
      repositionNavIndicator(false);
      positionDraftLayer();
      const s = activeScreen();
      if (s) navScrollY = s.scrollTop || 0;
    };
    // 过渡结束后再校准一次位置与高度即可。
    if (bar) {
      const onEnd = (event) => {
        if (event.target !== bar) return;
        if (!['width', 'max-width', 'padding-left', 'padding-right'].includes(event.propertyName)) return;
        bar.removeEventListener('transitionend', onEnd);
        finish();
      };
      bar.addEventListener('transitionend', onEnd);
    }
    setTimeout(finish, 340);
  }

  function bindNavScrollBehavior() {
    const screen = activeScreen();
    if (!screen) return;
    // Trip page scrolls inside the current trip panel, not the outer screen.
    const tripSide = screen.querySelector('#trip-side-current');
    const scrollSource = tripSide || screen;
    navScrollY = scrollSource.scrollTop || 0;
    if (navScrollBoundSources.has(scrollSource)) return;
    navScrollBoundSources.add(scrollSource);
    scrollSource.addEventListener('scroll', () => {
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
    }, { passive: true });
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
    const canSlide = Boolean(animate && fromVisible && fromRect);
    if (canSlide) {
      // 先回到上一个按钮的位置（不过渡），下一帧再滑到新按钮。
      setNavIndicatorRect(indicator, fromRect, false);
      void indicator.offsetWidth;
      window.requestAnimationFrame(() => {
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
    const active = currentRouteName;
    const isActive = (name) => (active === name ? ' is-active' : '');
    const createInner = draftLabelActive
      ? t('draft.title')
      : '<img class="nav-create-icon" src="./logo.png" alt="" draggable="false">';
    const createClass = draftLabelActive ? ' is-draft' : '';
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

  async function loadJourneyById(id) {
    if (id == null || id === '') return pickTrip(state.journeys.filter((j) => !j.deleted_at)).journey;
    try {
      const { journey } = await api(`/api/journeys/${id}`);
      return journey || null;
    } catch {
      return null;
    }
  }

  async function renderBorderCheck(id) {
    const current = currentPage();
    const journey = await loadJourneyById(id);
    if (!current()) return;
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('trip.borderCheckTitle'), back: true })}
        <main class="page simple-page">
          <p class="page-sub">${esc(t('trip.borderCheckSub'))}</p>
          ${journey ? `
          <section class="simple-card">
            <div class="simple-kv">
              <div class="simple-kv-row"><span>${esc(t('trip.borderCheckName'))}</span><b>${esc(journey.name || '')}</b></div>
              <div class="simple-kv-row"><span>${esc(t('trip.borderCheckDestination'))}</span><b>${esc(journeyDestinations(journey) || '—')}</b></div>
              <div class="simple-kv-row"><span>${esc(t('trip.borderCheckDates'))}</span><b>${esc(fmtDate(journeyRange(journey).depart))} – ${esc(journeyRange(journey).ret ? fmtDate(journeyRange(journey).ret) : '—')}</b></div>
            </div>
          </section>
          <section class="simple-card">
            <h2>${esc(t('trip.borderCheckDocs'))}</h2>
            <p>${esc(t('trip.borderCheckDocsHint'))}</p>
          </section>
          ` : `
          <section class="simple-card">
            <p>${esc(t('trip.borderCheckNoTrip'))}</p>
          </section>`}
        </main>
      </div>`;
  }

  async function renderTripLuggage(id) {
    const current = currentPage();
    const journey = await loadJourneyById(id);
    if (!current()) return;
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('trip.luggageTitle'), back: true })}
        <main class="page simple-page">
          <section class="simple-card">
            <h2>${esc(journey?.name || t('trip.luggageTitle'))}</h2>
            <p>${esc(t('trip.luggageSub'))}</p>
          </section>
          ${journey ? `<section class="simple-card"><div class="simple-kv">
            <div class="simple-kv-row"><span>${esc(t('trip.borderCheckDestination'))}</span><b>${esc(journeyDestinations(journey) || '—')}</b></div>
            <div class="simple-kv-row"><span>${esc(t('trip.borderCheckDates'))}</span><b>${esc(fmtDate(journeyRange(journey).depart))} – ${esc(journeyRange(journey).ret ? fmtDate(journeyRange(journey).ret) : '—')}</b></div>
          </div></section>` : ''}
        </main>
      </div>`;
  }

  async function renderTripShare(id) {
    const current = currentPage();
    const journey = await loadJourneyById(id);
    if (!current()) return;
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('trip.shareTitle'), back: true })}
        <main class="page simple-page">
          <section class="simple-card">
            <h2>${esc(journey?.name || t('trip.shareTitle'))}</h2>
            <p>${esc(t('trip.shareSub'))}</p>
          </section>
          ${journey ? `<section class="simple-card"><div class="simple-kv">
            <div class="simple-kv-row"><span>${esc(t('trip.borderCheckDestination'))}</span><b>${esc(journeyDestinations(journey) || '—')}</b></div>
            <div class="simple-kv-row"><span>${esc(t('trip.borderCheckDates'))}</span><b>${esc(fmtDate(journeyRange(journey).depart))} – ${esc(journeyRange(journey).ret ? fmtDate(journeyRange(journey).ret) : '—')}</b></div>
          </div></section>` : ''}
        </main>
      </div>`;
  }

  async function renderTripNotes(id) {
    const current = currentPage();
    const journey = await loadJourneyById(id);
    if (!current()) return;
    // Older versions also kept an unowned, device-wide copy. The description
    // in this account's journey is the authoritative copy.
    const saved = journey?.description || '';
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('trip.notesTitle'), back: true })}
        <main class="page simple-page">
          <p class="page-sub">${esc(journey?.name || t('trip.notesSub'))}</p>
          <section class="simple-card">
            <textarea class="notes-textarea" id="trip-notes-text" placeholder="${esc(t('trip.notesPlaceholder'))}">${esc(saved)}</textarea>
            <div style="margin-top:12px;display:flex;justify-content:flex-end;">
              <button class="btn primary" type="button" id="trip-notes-save"${journey ? '' : ' disabled'}>${esc(t('trip.saveNotes'))}</button>
            </div>
          </section>
        </main>
      </div>`;
    document.getElementById('trip-notes-save')?.addEventListener('click', async () => {
      if (!journey || !current()) return;
      const val = document.getElementById('trip-notes-text')?.value || '';
      try {
        await api(`/api/journeys/${journey.id}`, { method: 'PUT', body: { description: val } });
        if (!current()) return;
        journey.description = val;
        toast(t('trip.notesSaved'));
      } catch (error) {
        if (current()) toast(error.message, 'error');
      }
    });
  }

  async function renderRecycleBin() {
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('trip.recycleBin'), back: true })}
        <main class="page">
          <h1 class="page-title">${esc(t('trip.recycleBin'))}</h1>
          <div class="journey-list" id="recycle-list">
            <div class="skeleton-card"></div>
          </div>
        </main>
        <div id="delete-confirm" class="inline-confirm-host" hidden></div>
      </div>`;
    renderInlineConfirm();
    try {
      const { journeys } = await api('/api/journeys?deletedOnly=1');
      if (!current()) return;
      state.recycleJourneys = journeys;
      const list = document.getElementById('recycle-list');
      if (!list) return;
      if (!journeys.length) {
        list.innerHTML = `
          <div class="empty">
            <span class="empty-mark">♻</span>
            <p>${esc(t('trip.recycleEmpty'))}</p>
            <p class="muted">${esc(t('trip.recycleEmptySub'))}</p>
          </div>`;
        return;
      }
      list.innerHTML = journeys.map((j) => `
        <div class="journey-card" style="cursor:default;">
          <span class="journey-top">
            <span class="journey-name">${esc(j.name)}</span>
            <span class="journey-date">${esc(fmtDay(j.deleted_at || j.updated_at))}</span>
          </span>
          <span class="journey-excerpt">${esc(journeyDestinations(j) || t('journeys.noDesc'))}</span>
          <div style="display:flex;gap:10px;margin-top:12px;">
            <button class="btn ghost" type="button" data-action="recycle-restore" data-journey-id="${esc(j.id)}">${esc(t('trip.restore'))}</button>
            <button class="btn danger" type="button" data-action="recycle-delete-forever" data-journey-id="${esc(j.id)}">${esc(t('trip.deleteForever'))}</button>
          </div>
        </div>`).join('');
    } catch (error) {
      if (!current()) return;
      const list = document.getElementById('recycle-list');
      if (list) list.innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
    }
  }

  function renderJourneys() {
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('journeys.title'), back: true })}
        <main class="page has-nav">
          <h1 class="page-title">${t('journeys.title')}</h1>
          <p class="page-sub" id="journey-summary">${t('journeys.loading')}</p>

          <button class="btn primary block" data-action="new">＋ ${t('home.createTitle')}</button>

          <div class="journey-list" id="journey-list">
            <div class="skeleton-card"></div>
            <div class="skeleton-card"></div>
          </div>
        </main>
      </div>`;

    api('/api/journeys')
      .then(({ journeys }) => {
        if (!current()) return;
        state.journeys = journeys;
        const list = document.getElementById('journey-list');
        const summary = document.getElementById('journey-summary');
        if (!list) return;
        if (summary) summary.textContent = t('journeys.count', { n: journeys.length });
        if (journeys.length === 0) {
          list.innerHTML = `
            <div class="empty">
              <span class="empty-mark">${t('journeys.emptyMark')}</span>
              <p>${t('journeys.emptyTitle')}</p>
              <p class="muted">${t('journeys.emptySub')}</p>
            </div>`;
          return;
        }
        list.innerHTML = journeys.map(journeyCard).join('');
        list.querySelectorAll('[data-journey-id]').forEach((card) => {
          card.addEventListener('click', () => navigate(`#/journey/${card.dataset.journeyId}`));
        });
      })
      .catch((error) => {
        if (!current()) return;
        const list = document.getElementById('journey-list');
        const summary = document.getElementById('journey-summary');
        if (summary) summary.textContent = t('journeys.loadFailed');
        if (list) {
          list.innerHTML = `
            <div class="empty">
              <p>${esc(error.message)}</p>
              <button class="btn ghost" data-action="retry-journeys">${t('common.retry')}</button>
            </div>`;
        }
      });
  }

  function journeyCard(journey) {
    const plan = journey.plan?.items?.length ? journey.plan : null;
    const excerpt = journey.description ? esc(journey.description).replace(/\s+/g, ' ') : t('journeys.noDesc');
    const destinations = plan
      ? plan.items.map((item) => item.destination).join(' · ')
      : '';
    const when = selectedTimeText(journey.plan, 'depart')
      || (journey.depart_time ? fmtDate(journey.depart_time) : fmtDay(journey.updated_at));
    return `
      <button class="journey-card" data-journey-id="${esc(journey.id)}">
        <span class="journey-top">
          <span class="journey-name">${esc(journey.name)}</span>
          <span class="journey-date">${esc(when)}</span>
        </span>
        ${
          destinations
            ? `<span class="journey-plan">${esc(destinations)}</span>`
            : ''
        }
        <span class="journey-excerpt">${excerpt}</span>
      </button>`;
  }

  // ---- 回忆 -----------------------------------------------------------------

  /** 回忆列表里的一段行程：名字、时间、已经攒下的回忆。 */
  function memoryJourneyCard(journey, count, thumbs) {
    const { depart, ret } = journeyRange(journey);
    const when = depart ? fmtDay(depart) : fmtDay(journey.updated_at);
    const range = ret ? `${fmtDay(depart)} – ${fmtDay(ret)}` : when;
    const preview = thumbs.length
      ? `<span class="memory-thumbs">${thumbs
          .map(
            (media) =>
              `<img src="${esc(mediaUrl(media))}" alt="" loading="lazy" />`,
          )
          .join('')}</span>`
      : '';
    return `
      <button class="memory-card" data-memory-journey="${esc(journey.id)}">
        <span class="memory-card-top">
          <span class="memory-card-name">${esc(journey.name)}</span>
          <span class="memory-card-date">${esc(range)}</span>
        </span>
        ${preview}
        <span class="memory-card-count">${
          count ? t('memories.count', { n: count }) : t('memories.noCount')
        }</span>
      </button>`;
  }

  function mediaUrl(media) {
    if (!media?.url) return '';
    return media.url;
  }

  /** 回忆页：挑一段走过的行程，给它添上照片、视频和文字。 */
  function renderMemories() {
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        <main class="page has-nav">
          <h1 class="page-title">${t('memories.title')}</h1>
          <p class="page-sub">${t('memories.sub')}</p>
          <div class="memory-list" id="memory-list">
            <div class="skeleton-card"></div>
            <div class="skeleton-card"></div>
          </div>
        </main>
      </div>`;

    localRepository.memoryOverview()
      .then(({ journeys, counts, thumbsByJourney }) => {
        if (!current()) return;
        state.journeys = journeys;
        const list = document.getElementById('memory-list');
        if (!list) return;
        if (!journeys.length) {
          list.innerHTML = `
            <div class="empty">
              <span class="empty-mark">${t('memories.emptyMark')}</span>
              <p>${t('memories.noJourney')}</p>
              <p class="muted">${t('memories.emptySub')}</p>
            </div>`;
          return;
        }
        // 已经走过的行程排在前面，还在路上的行程放在后面。
        const now = Date.now();
        const sorted = journeys.slice().sort((a, b) => {
          const end = (journey) => {
            const { ret } = journeyRange(journey);
            const time = ret ? Date.parse(ret) : NaN;
            return Number.isFinite(time) ? time : now;
          };
          return end(a) - end(b);
        });
        list.innerHTML = sorted
          .map((journey) =>
            memoryJourneyCard(
              journey,
              counts?.[journey.id] ?? 0,
              thumbsByJourney.get(String(journey.id)) ?? [],
            ),
          )
          .join('');
        list.querySelectorAll('[data-memory-journey]').forEach((card) => {
          card.addEventListener('click', () => navigate(`#/memories/${card.dataset.memoryJourney}`));
        });
      })
      .catch((error) => {
        if (!current()) return;
        const list = document.getElementById('memory-list');
        if (list) {
          list.innerHTML = `
            <div class="empty">
              <p>${esc(error.message)}</p>
              <button class="btn ghost" data-action="retry-memories">${t('common.retry')}</button>
            </div>`;
        }
      });
  }

  /** 一条回忆：文字 + 照片 / 视频。 */
  function memoryItemMarkup(memory) {
    const photos = (memory.media || []).filter((media) => media.kind === 'image');
    const videos = (memory.media || []).filter((media) => media.kind === 'video');
    return `
      <article class="memory-item">
        ${memory.note ? `<p class="memory-note">${esc(memory.note)}</p>` : ''}
        ${
          photos.length
            ? `<div class="memory-grid">${photos
                .map(
                  (media) =>
                    `<img src="${esc(mediaUrl(media))}" alt="" loading="lazy" />`,
                )
                .join('')}</div>`
            : ''
        }
        ${
          videos.length
            ? `<div class="memory-videos">${videos
                .map(
                  (media) =>
                    `<video src="${esc(mediaUrl(media))}" controls preload="metadata" playsinline></video>`,
                )
                .join('')}</div>`
            : ''
        }
        <div class="memory-item-foot">
          <span class="memory-time">${esc(fmtDate(memory.createdAt))}</span>
          <button class="link subtle" data-action="memory-delete" data-memory-id="${esc(memory.id)}">
            ${t('detail.delete')}
          </button>
        </div>
      </article>`;
  }

  /** 某段行程的回忆详情：写回忆、放照片、生成旅行回忆。 */
  function renderMemoryDetail(id) {
    state.memoryJourneyId = id;
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('memories.title'), back: true })}
        <main class="page has-nav" id="memory-detail">
          <div class="skeleton-block"></div>
        </main>
        <div id="delete-confirm" class="inline-confirm-host" hidden></div>
      </div>`;
    renderInlineConfirm();

    const page = document.getElementById('memory-detail');
    return localRepository.readMemories(id)
      .then(({ journey, memories }) => {
        if (!current() || !page.isConnected) return;
        // Keep the actual key type for writes, even if the route used text.
        state.memoryJourneyId = journey.id;
        page.innerHTML = `
          <p class="eyebrow">${esc(journeyRange(journey).depart ? fmtDay(journeyRange(journey).depart) : '')}</p>
          <h1 class="page-title">${esc(journey.name)}</h1>
          ${
            journeyDestinations(journey)
              ? `<p class="page-sub">${esc(journeyDestinations(journey))}</p>`
              : ''
          }

          <section class="card panel" id="memory-composer">
            <h2 class="panel-title">${t('memories.addTitle')}</h2>
            <textarea id="memory-note" class="memory-input" rows="3"
              placeholder="${esc(t('memories.notePlaceholder'))}"></textarea>
            <div class="memory-actions">
              <label class="btn ghost" for="memory-files">${t('memories.pick')}</label>
              <input type="file" id="memory-files" accept="image/*,video/*" multiple hidden />
              <button class="btn primary" type="button" data-action="memory-save">${t('memories.save')}</button>
            </div>
            <label class="memory-compress-toggle">
              <input type="checkbox" id="memory-compress" checked />
              <span>${t('memories.compressPhotos')}</span>
            </label>
            <p class="memory-files" id="memory-files-list"></p>
          </section>

          <div class="memory-actions-row">
            <button class="btn ghost block" type="button" data-action="memory-recap">${t('memories.generate')}</button>
          </div>

          <section class="memory-recap" id="memory-recap" hidden>
            <div class="card panel">
              <h2 class="panel-title">${t('memories.recapTitle')}</h2>
              <p class="memory-recap-text" id="memory-recap-text"></p>
              <button class="btn ghost block" type="button" disabled>${t('memories.share')} · ${t('memories.shareSoon')}</button>
            </div>
          </section>

          <div class="memory-items" id="memory-items">
            ${
              memories.length
                ? memories.map(memoryItemMarkup).join('')
                : `<div class="empty">
                    <span class="empty-mark">${t('memories.emptyMark')}</span>
                    <p>${t('memories.emptyTitle')}</p>
                    <p class="muted">${t('memories.emptySub')}</p>
                  </div>`
            }
          </div>`;

        const fileInput = document.getElementById('memory-files');
        const fileList = document.getElementById('memory-files-list');
        fileInput?.addEventListener('change', () => {
          const files = [...(fileInput.files || [])];
          if (!fileList) return;
          fileList.textContent = files.length
            ? files.map((file) => file.name).join('、')
            : '';
        });
      })
      .catch((error) => {
        if (current() && page.isConnected) {
          page.innerHTML = `
            <div class="empty">
              <p>${esc(error.message)}</p>
              <button class="btn ghost" data-action="retry-memories">${t('common.retry')}</button>
            </div>`;
        }
      });
  }

  // Keep retry state on the current composer only. A retry appends failed
  // files to the existing memory and never writes its note a second time.
  const memoryRetries = new WeakMap();

  // A fresh file picker returns new File objects. Compare bytes only for
  // matching names and sizes on retry, without buffering a whole video.
  async function sameMemoryFile(a, b) {
    if (a === b) return true;
    if (a.name !== b.name || a.size !== b.size || a.type !== b.type) return false;
    const chunk = 1024 * 1024;
    for (let offset = 0; offset < a.size; offset += chunk) {
      const [left, right] = await Promise.all([a, b].map(file => file.slice(offset, offset + chunk).arrayBuffer()));
      const bytes = new Uint8Array(left);
      const other = new Uint8Array(right);
      for (let i = 0; i < bytes.length; i++) if (bytes[i] !== other[i]) return false;
    }
    return true;
  }

  async function saveMemory() {
    const journeyId = state.memoryJourneyId;
    const noteInput = document.getElementById('memory-note');
    const fileInput = document.getElementById('memory-files');
    const button = document.querySelector('[data-action="memory-save"]');
    if (journeyId == null || !button || button.disabled || !fileInput) return;
    const current = currentPage();
    const note = noteInput.value.trim();
    const retry = memoryRetries.get(fileInput);
    const saved = retry?.saved || [];
    const previousFiles = saved.slice();
    const files = [...fileInput.files];
    const compress = document.getElementById('memory-compress')?.checked;
    if (!note && !files.length) {
      toast(t('memories.needContent'), 'error');
      return;
    }

    setBusy(button, true, t('busy.saving'));
    let memoryId = retry?.id;
    let savedNote = retry?.note ?? '';
    let failed = 0;
    const pending = [];
    async function flushMedia() {
      if (!pending.length || !current() || !button.isConnected) return;
      const batch = pending.splice(0);
      try {
        await localRepository.appendMedia(memoryId, batch.map(item => item.blob), journeyId);
        saved.push(...batch.map(item => item.file));
      } catch (error) {
        // A failed transaction appended nothing. Fall back to individual
        // writes so one bad file or a full disk doesn't lose the entire batch.
        if (batch.length === 1 || error instanceof ApiError) {
          failed += batch.length;
          return;
        }
        for (const { file, blob } of batch) {
          if (!current() || !button.isConnected) return;
          try {
            await localRepository.appendMedia(memoryId, [blob], journeyId);
            saved.push(file);
          } catch {
            failed++;
          }
        }
      }
    }
    try {
      if (note && memoryId == null) {
        const { memory } = await api('/api/memories', { method: 'POST', expectedJourneyId: journeyId, body: { journeyId, note } });
        memoryId = memory.id;
        savedNote = note;
      }
      for (const file of files) {
        try {
          let index = previousFiles.indexOf(file);
          for (let i = 0; index < 0 && i < previousFiles.length; i++) {
            if (await sameMemoryFile(previousFiles[i], file)) index = i;
          }
          if (!current() || !button.isConnected) return;
          if (index >= 0) {
            previousFiles.splice(index, 1);
            continue;
          }
          const blob = compress && window.RedPandaMedia?.compressImageBlob
            ? (await window.RedPandaMedia.compressImageBlob(file)).blob : file;
          if (!current() || !button.isConnected) return;
          if (!(blob instanceof Blob) || !blob.size) throw new Error(t('api.memoryEmpty'));
          if (memoryId == null) {
            // Persist a media-only memory and its first attachment atomically.
            const { memory } = await api('/api/memories', { method: 'POST', expectedJourneyId: journeyId, body: { journeyId, blob } });
            memoryId = memory.id;
            saved.push(file);
          } else {
            pending.push({ file, blob });
            // Bound the number of compressed blobs retained before each commit.
            if (pending.length === 10) await flushMedia();
          }
        } catch {
          if (!current() || !button.isConnected) return;
          failed++;
        }
      }
      await flushMedia();
      if (!current() || !button.isConnected) return;
      if (memoryId != null && note !== savedNote && (note || saved.length)) {
        // Preserve attachment progress even if updating an edited note fails.
        memoryRetries.set(fileInput, { id: memoryId, note: savedNote, saved });
        await api(`/api/memories/${memoryId}`, { method: 'PUT', expectedJourneyId: journeyId, body: { note } });
        if (!current() || !button.isConnected) return;
        savedNote = note;
      }
      if (failed) {
        memoryRetries.set(fileInput, { id: memoryId, note: savedNote, saved });
        toast(t('memories.uploadFailed'), 'error');
        return;
      }
      toast(t('memories.savedToast'));
      await renderMemoryDetail(journeyId);
    } catch (error) {
      if (current()) toast(error instanceof ApiError ? error.message : t('api.localWriteFailed'), 'error');
    } finally {
      setBusy(button, false);
    }
  }

  /** 让 AI 把这段行程的回忆写成一段话。 */
  async function generateRecap() {
    const journeyId = state.memoryJourneyId;
    const current = currentPage();
    const button = document.querySelector('[data-action="memory-recap"]');
    if (journeyId == null || !button || button.disabled) return;
    setBusy(button, true, t('memories.generating'));
    try {
      const { journey, memories } = await localRepository.readMemories(journeyId, { includeUrls: false });
      const media = memories.flatMap((item) => item.media || []);
      if (!current() || !(await ensureServer()) || !current() || !button.isConnected) return;
      const data = await api('/api/ai/memory-recap', {
        method: 'POST',
        body: {
          journeyId: journey.id,
          locale: getLocale(),
          context: {
            journeyName: journey.name,
            destination: journeyDestinations(journey),
            departTime: journeyRange(journey).depart,
            returnTime: journeyRange(journey).ret,
            photos: media.filter(x => x.kind === 'image').length,
            videos: media.filter(x => x.kind === 'video').length,
            notes: memories.map(x => x.note).filter(Boolean),
          },
        },
        timeout: 90000,
      });
      if (!current() || !button.isConnected) return;
      const section = document.getElementById('memory-recap');
      const text = document.getElementById('memory-recap-text');
      if (text) text.textContent = data.recap || '';
      if (section) section.hidden = false;
    } catch (error) {
      if (current() && button.isConnected) toast(error.message, 'error');
    } finally {
      setBusy(button, false);
    }
  }

  function deleteMemory(id) {
    const current = currentPage();
    const journeyId = state.memoryJourneyId;
    showInlineConfirm(() => t('memories.deleteConfirm'), async () => {
      try {
        await api(`/api/memories/${id}`, { method: 'DELETE', expectedJourneyId: journeyId });
        if (!current()) return;
        toast(t('memories.deletedToast'));
        renderMemoryDetail(state.memoryJourneyId);
      } catch (error) {
        if (current()) toast(error.message, 'error');
      }
    });
  }

  // Ignore work that finishes after navigation, re-render or account switch.
  function currentPage() {
    const session = state.session;
    const hash = location.hash;
    const revision = pageRevision;
    return () => session === state.session && hash === location.hash && revision === pageRevision;
  }

  function renderJourneyDetail(id, { edit = false } = {}) {
    state.currentJourneyId = id;
    state.currentJourney = null;
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('detail.topbar'), back: true })}
        <main class="page">
          <div class="skeleton-block"></div>
        </main>
      </div>`;

    const current = currentPage();
    const screen = app.firstElementChild;
    return api(`/api/journeys/${id}`)
      .then(({ journey }) => {
        if (!current() || !screen.isConnected || state.currentJourneyId !== id) return;
        state.currentJourney = journey;
        if (edit) renderJourneyEdit(journey);
        else renderJourneyView(journey);
      })
      .catch((error) => {
        if (!current() || !screen.isConnected || state.currentJourneyId !== id) return;
        app.innerHTML = `
          <div class="screen">
            ${topbar({ title: t('detail.topbar'), back: true })}
            <main class="page">
              <div class="empty">
                <p>${esc(error.message)}</p>
                <button class="btn ghost" data-action="retry-detail">${t('common.retry')}</button>
              </div>
            </main>
          </div>`;
      });
  }

  function renderJourneyView(journey) {
    const depart = selectedTimeText(journey.plan, 'depart');
    const ret = selectedTimeText(journey.plan, 'return');
    const hasPlan = Boolean(journey.plan && (journey.plan.items?.length || journey.plan.departAddress || journey.plan.returnAddress || depart || ret));
    const plan = hasPlan ? journey.plan : null;
    const rows = plan?.items?.length ? plan.items : depart || ret ? [{ destination: '' }] : [];
    app.innerHTML = `
      <div class="screen">
        ${topbar({
          title: t('detail.topbar'),
          back: true,
          right: `<button class="icon-btn" data-action="edit" aria-label="${t('detail.editAria')}">✎</button>`,
        })}
        <main class="page has-nav detail">
          <p class="eyebrow">${esc(fmtDay(journey.updated_at))}</p>
          <h1 class="detail-title">${esc(journey.name)}</h1>
          ${
            plan
              ? `
          <table class="plan-table">
            <thead>
              <tr>
                <th>${t('plan.fieldDestination')}</th>
                <th>${t('plan.fieldDepart')}</th>
                <th>${t('plan.fieldReturn')}</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (item, index) => `
                <tr>
                  <td>${esc(item.destination)}</td>
                  <td>${esc((index === 0 && depart) || fmtDate(item.departTime))}</td>
                  <td>${esc((index === rows.length - 1 && ret) || fmtDate(item.returnTime))}</td>
                </tr>`,
                )
                .join('')}
              ${[
                [t('plan.fieldDepartAddress'), plan.departAddress],
                [t('plan.fieldReturnAddress'), plan.returnAddress],
              ]
                .filter(([, address]) => address)
                .map(([label, address]) => `<tr><td colspan="3"><strong>${label}：</strong>${esc(originLabel(address))}</td></tr>`)
                .join('')}
            </tbody>
          </table>`
              : ''
          }
          <div class="detail-body">
            ${
              journey.description
                ? esc(journey.description).replace(/\n/g, '<br />')
                : `<p class="muted">${t('detail.noDesc')}</p>`
            }
          </div>
          <div class="detail-actions">
            <button class="btn ghost" data-action="edit">${t('detail.edit')}</button>
            <button class="btn danger" data-action="delete">${t('detail.delete')}</button>
          </div>
        </main>
        <div id="delete-confirm" class="inline-confirm-host" hidden></div>
      </div>`;
    renderInlineConfirm();
  }

  function renderJourneyEdit(journey) {
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('edit.title'), back: true })}
        <main class="page">
          <h1 class="page-title">${t('edit.title')}</h1>
          <p class="page-sub">${t('edit.sub')}</p>

          <form id="edit-form" class="form" novalidate>
            <label class="field">
              <span>${t('field.name')}</span>
              <input id="edit-name" maxlength="80" value="${esc(journey.name)}" required />
            </label>
            <label class="field">
              <span>${t('field.desc')}</span>
              <textarea id="edit-desc" maxlength="5000" rows="7">${esc(journey.description)}</textarea>
            </label>

            <div class="ai-row">
              <button type="button" class="btn ghost" id="edit-ai">${t('ai.rewrite')}</button>
              <span class="ai-hint">${t('ai.rewriteHint')}</span>
            </div>

            <p class="form-error" id="edit-error" hidden></p>
            <div class="row">
              <button class="btn ghost" type="button" data-action="cancel-edit">${t('edit.cancel')}</button>
              <button class="btn primary" type="submit">${t('edit.save')}</button>
            </div>
          </form>
        </main>
      </div>`;

    const form = document.getElementById('edit-form');
    const nameInput = document.getElementById('edit-name');
    const descInput = document.getElementById('edit-desc');
    const aiButton = document.getElementById('edit-ai');

    aiButton.addEventListener('click', () => {
      runAI(nameInput.value, descInput, aiButton, 'edit-error');
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      hideError('edit-error');
      const name = nameInput.value.trim();
      if (!name) return showError('edit-error', t('edit.errName'));

      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, t('busy.saving'));
      try {
        const { journey: updated } = await api(`/api/journeys/${journey.id}`, {
          method: 'PUT',
          body: { name, description: descInput.value.trim() },
        });
        if (!current() || !form.isConnected) return;
        state.currentJourney = updated;
        toast(t('journey.savedToast'));
        renderJourneyView(updated);
      } catch (error) {
        if (!current() || !form.isConnected) return;
        showError('edit-error', error.message);
        setBusy(button, false);
      }
    });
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
    const places = (state.journeys || []).filter((journey) => journey.destination || journey.name);
    const displayName = state.user?.displayName || state.user?.email?.split('@')[0] || t('nav.me');
    const quickIcon = (name) => {
      if (name === 'origin') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.2-5.2-6.2-10.1A6.2 6.2 0 0 1 12 4.7a6.2 6.2 0 0 1 6.2 6.2C18.2 15.8 12 21 12 21Z"/><circle cx="12" cy="10.8" r="2.5"/></svg>';
      if (name === 'documents') return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.8h7l4.2 4.2v12.2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.8a1 1 0 0 1 1-1Z"/><path d="M14 3.8v4.2h4.2"/><path d="M9 13h6M9 16.5h6"/></svg>';
      if (name === 'language') return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5a14 14 0 0 1 0 17M12 3.5a14 14 0 0 0 0 17"/></svg>';
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="4.7" cy="9.9" rx="1.9" ry="2.3" transform="rotate(-28 4.7 9.9)"/><ellipse cx="9.2" cy="5.9" rx="1.9" ry="2.4" transform="rotate(-12 9.2 5.9)"/><ellipse cx="14.8" cy="5.9" rx="1.9" ry="2.4" transform="rotate(12 14.8 5.9)"/><ellipse cx="19.3" cy="9.9" rx="1.9" ry="2.3" transform="rotate(28 19.3 9.9)"/><path d="M12 12c-3.1 0-5.2 2.3-5.2 4.8 0 1.8 1.3 3 3 3 1.1 0 1.6-.7 2.2-.7s1.1.7 2.2.7c1.7 0 3-1.2 3-3 0-2.5-2.1-4.8-5.2-4.8Z"/></svg>';
    };
    app.innerHTML = `<div class="screen me-screen"><header class="me-head"><button type="button" class="me-name-edit" id="me-name-edit">${esc(displayName)}</button></header><main class="page me-page"><div class="me-quick-actions" aria-label="${esc(t('settings.title'))}"><button class="me-quick-action" data-action="settings-section" data-section="origin"><span class="me-quick-icon">${quickIcon('origin')}</span><span class="me-quick-label">${esc(t('settings.originTitle'))}</span></button><button class="me-quick-action" data-action="settings-section" data-section="documents"><span class="me-quick-icon">${quickIcon('documents')}</span><span class="me-quick-label">${esc(t('settings.documentsTitle'))}</span></button><button class="me-quick-action" data-action="settings-section" data-section="language"><span class="me-quick-icon">${quickIcon('language')}</span><span class="me-quick-label">${esc(t('settings.languageTitle'))}</span></button><button class="me-quick-action" data-action="settings"><span class="me-quick-icon">${quickIcon('settings')}</span><span class="me-quick-label">${esc(t('settings.title'))}</span></button></div><button class="footprint-card" data-action="journeys"><div class="footprint-copy"><strong>${t('me.footprints')}</strong><span id="footprint-count">${places.length} ${t('me.destinations', { n: places.length })}</span></div><div class="footprint-map" id="footprint-map" aria-label="${t('me.worldFootprints')}">${footprintHexMap(places)}</div><p>${t('me.footprintsSub')}</p></button></main></div>`;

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
          const result = await api('/api/me/profile', { method: 'PUT', body: { displayName: nextName } });
          if (session !== state.session) return;
          state.user = { ...state.user, displayName: result.displayName };
          cacheUser(state.user);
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

    api('/api/journeys').then(({ journeys }) => {
      if (session !== state.session) return;
      state.journeys = journeys;
      if (parseRoute().name !== 'me') return;
      const count = document.getElementById('footprint-count');
      const map = document.getElementById('footprint-map');
      const placesNow = (journeys || []).filter((journey) => journey.destination || journey.name);
      if (count) count.textContent = `${placesNow.length} ${t('me.destinations', { n: placesNow.length })}`;
      if (map) map.innerHTML = footprintHexMap(placesNow);
    }).catch(() => {});
  }

  // Reconnecting can render the account page, which also requests a refresh.
  // Keep the same request through hydration and rendering, scoped to its login.
  let accountRefresh = null;
  async function refreshAccountSettings({ notify = false, renderPage = false } = {}) {
    if (!state.token || !state.server) throw new Error(t('api.noServer'));
    if (accountRefresh?.session === state.session) {
      if (notify) accountRefresh.notify = true;
      if (renderPage) accountRefresh.renderPage = true;
      return accountRefresh.promise;
    }
    const refresh = { session: state.session, notify, renderPage };
    accountRefresh = refresh;
    try {
      refresh.promise = loadAccountSettings(refresh);
      return await refresh.promise;
    } finally {
      if (accountRefresh === refresh) accountRefresh = null;
    }
  }

  async function loadAccountSettings(refresh) {
    const { user: serverUser } = await api('/api/me', { timeout: refresh.renderPage ? 8000 : 30000 });
    checkSession(refresh.session);
    const previous = state.user || {};
    // hydrateAccount switches owners before its first database read. Join
    // foreground refreshes for that owner while the read is still pending.
    const profile = hydrateAccount(serverUser);
    const switched = refresh.session !== state.session;
    refresh.session = state.session;
    const user = await profile;
    checkSession(refresh.session);
    const changed = switched || ['email', 'pendingEmail', 'pendingEmailExpiresAt', 'pendingResetExpiresAt', 'displayName'].some((key) => (previous[key] || null) !== (user[key] || null));
    state.user = user;
    cacheUser(user);
    const route = parseRoute();
    const picker = route.name === 'settings' && route.section === 'origin' && document.getElementById('origin-picker');
    const selecting = picker && !picker.hidden && picker._session === state.session;
    if (switched || (refresh.renderPage && !selecting)) render();
    else if (changed && route.name === 'settings' && route.section === 'account-security') renderSettings({ refreshProfile: false });
    if (refresh.notify) toast(changed ? t('account.updated') : t('account.upToDate'));
    return changed;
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
      try { await refreshAccountSettings({ notify: true }); }
      catch (error) { if (session === state.session && status.isConnected) toast(error.message, 'error'); }
      if (status.isConnected) { status.textContent = t('account.refreshed'); setTimeout(() => { if (status.isConnected) status.hidden = true; }, 900); }
    };
    page.addEventListener('touchend', finish, { passive: true });
    page.addEventListener('touchcancel', finish, { passive: true });
  }

  let docCountryDismissBound = false;

  function closeDocCountryPicker(root, focusTrigger = false) {
    if (!root) return;
    root.classList.remove('is-open');
    root.querySelector('[data-doc-country-panel]')?.setAttribute('hidden', '');
    root.querySelector('[data-doc-country-trigger]')?.setAttribute('aria-expanded', 'false');
    if (focusTrigger) root.querySelector('[data-doc-country-trigger]')?.focus({ preventScroll: true });
  }

  function closeOpenDocCountryPickers() {
    document.querySelectorAll('.doc-country.is-open').forEach((root) => closeDocCountryPicker(root));
  }

  function renderSettings({ publicView = false, refreshProfile = true } = {}) {
    const session = state.session;
    const route = parseRoute();
    const section = route.section || '';
    if (section === 'data') { navigate('#/database'); return; }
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

  // ---- documents & visas: client-only manual input (no server storage) ----
  const DOCUMENT_TYPES = ['passport', 'hkMacau', 'taiwan'];
  const VISA_TYPES = ['schengen'];
  const ALL_DOC_TYPES = [...DOCUMENT_TYPES, ...VISA_TYPES];
  const DOC_FIELDS = {
    passport: ['fullName', 'number', 'nationality', 'issuingCountry', 'dateOfBirth', 'issueDate', 'expiryDate'],
    hkMacau: ['fullName', 'number', 'issuingAuthority', 'expiryDate'],
    taiwan: ['fullName', 'number', 'issuingAuthority', 'expiryDate'],
    schengen: ['fullName', 'number', 'type', 'issuingCountry', 'issueDate', 'expiryDate', 'validFrom', 'validTo', 'durationOfStay', 'entries', 'purpose'],
  };
  const DATE_FIELDS = new Set(['dateOfBirth', 'issueDate', 'expiryDate', 'validFrom', 'validTo']);
  const COUNTRY_FIELDS = new Set(['nationality', 'issuingCountry']);
  const EXPIRY_FIELDS = {
    passport: ['expiryDate'],
    hkMacau: ['expiryDate'],
    taiwan: ['expiryDate'],
    schengen: ['expiryDate', 'validTo'],
  };

  function categoryForType(type) {
    return VISA_TYPES.includes(type) ? 'visa' : 'document';
  }

  function emptyDocuments() {
    return { version: 2, items: [] };
  }

  function newDocumentId() {
    return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeDocItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = ALL_DOC_TYPES.includes(raw.type) ? raw.type : '';
    if (!type) return null;
    const fields = raw.fields && typeof raw.fields === 'object' ? raw.fields : raw;
    const record = {};
    for (const field of DOC_FIELDS[type] || []) {
      const value = fields[field] == null ? '' : String(fields[field]).slice(0, 200);
      record[field] = COUNTRY_FIELDS.has(field) ? (countryCode(value) || value) : value;
    }
    return {
      id: String(raw.id || newDocumentId()),
      category: categoryForType(type),
      type,
      fields: record,
    };
  }

  function normalizeDocuments(value) {
    if (!value || typeof value !== 'object') return emptyDocuments();
    if (Array.isArray(value.items)) {
      return {
        version: 2,
        items: value.items.map(normalizeDocItem).filter(Boolean),
      };
    }
    // Migrate the first release shape: one object per type.
    const items = [];
    for (const type of ALL_DOC_TYPES) {
      const legacy = value[type];
      if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) continue;
      if (!Object.values(legacy).some((field) => String(field ?? '').trim())) continue;
      items.push(normalizeDocItem({ id: `legacy-${type}`, type, fields: legacy }));
    }
    return { version: 2, items: items.filter(Boolean) };
  }

  let documentsState = emptyDocuments();
  let documentsLoaded = false;

  async function loadDocuments() {
    try {
      const result = await api('/api/me/documents');
      documentsState = normalizeDocuments(result?.documents);
    } catch {
      documentsState = emptyDocuments();
    }
    if (session !== state.session) return;
    documentsLoaded = true;
    renderDocumentsRoute();
  }

  function dateFormatExample() {
    const prefs = getRegionPrefs();
    if (prefs.dateFormat === 'ymd') return 'YYYY/MM/DD';
    if (prefs.dateFormat === 'dmy') return 'DD/MM/YYYY';
    if (prefs.dateFormat === 'mdy') return 'MM/DD/YYYY';
    return fmtDay('2026-12-02');
  }

  function isoFromParts(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return '';
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function parseDocDateInput(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      return isoFromParts(text.slice(0, 4), text.slice(5, 7), text.slice(8, 10));
    }
    const format = getRegionPrefs().dateFormat;
    const numeric = text.replace(/[年月]/g, '/').replace(/日/g, '').replace(/[.-]/g, '/');
    const parts = numeric.split('/').map((part) => part.trim()).filter(Boolean);
    if (parts.length === 3) {
      if (/^\d{4}$/.test(parts[0])) return isoFromParts(parts[0], parts[1], parts[2]);
      if (format === 'dmy') return isoFromParts(parts[2], parts[1], parts[0]);
      if (format === 'mdy') return isoFromParts(parts[2], parts[0], parts[1]);
    }
    const monthNames = {
      january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
      may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
      september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
      januar: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7,
      august: 8, september: 9, oktober: 10, november: 11, dezember: 12,
    };
    const words = text.toLowerCase().match(/[a-zäöüß]+/g) || [];
    const monthName = words.find((word) => monthNames[word]);
    if (monthName) {
      const numbers = (text.match(/\d+/g) || []).map(Number);
      const year = numbers.find((n) => n >= 1000);
      const day = numbers.find((n) => n >= 1 && n <= 31);
      if (year && day) return isoFromParts(year, monthNames[monthName], day);
    }
    const fallback = new Date(text);
    if (!Number.isNaN(fallback.getTime())) {
      return isoFromParts(fallback.getFullYear(), fallback.getMonth() + 1, fallback.getDate());
    }
    return '';
  }

  function countryOptionsMarkup(selected, query = '') {
    const locale = getLocale();
    const options = query
      ? searchCountryOptions(locale, query)
      : listCountryOptions(locale);
    if (!options.length) {
      return `<p class="doc-country-empty">${esc(t('docs.countryNoResults'))}</p>`;
    }
    return options.map(({ code, name }) => {
      const isSelected = code === selected;
      return `<button type="button" class="doc-country-option${isSelected ? ' is-selected' : ''}" role="option" aria-selected="${isSelected}" data-doc-country-code="${code}">
        <span>${esc(name)}</span>
        ${isSelected ? '<span class="doc-country-check" aria-hidden="true">✓</span>' : ''}
      </button>`;
    }).join('');
  }

  function docCountryFieldHtml(field, value) {
    const selected = countryCode(value) || '';
    const shown = selected ? countryDisplayName(selected, getLocale()) : String(value || '');
    return `<div class="field doc-field doc-country" data-doc-country="${field}">
      <span>${esc(t(`docs.field.${field}`))}</span>
      <input type="hidden" name="${field}" value="${esc(selected || value || '')}" />
      <button type="button" class="doc-country-trigger" data-doc-country-trigger aria-haspopup="listbox" aria-expanded="false">
        <span class="doc-country-value${shown ? '' : ' is-placeholder'}" data-doc-country-value>${esc(shown || t('docs.countrySelect'))}</span>
        <span class="doc-country-chevron" aria-hidden="true">⌄</span>
      </button>
      <div class="doc-country-panel" data-doc-country-panel hidden>
        <div class="doc-country-search">
          <input type="search" data-doc-country-search autocomplete="off" placeholder="${esc(t('docs.countrySearchPlaceholder'))}" aria-label="${esc(t('docs.countrySearchPlaceholder'))}" />
        </div>
        <div class="doc-country-options" data-doc-country-options role="listbox" aria-label="${esc(t(`docs.field.${field}`))}"></div>
      </div>
      <small class="doc-field-error" data-doc-error="${field}" hidden></small>
    </div>`;
  }

  function docDateFieldHtml(field, value) {
    const iso = parseDocDateInput(value) || '';
    const shown = iso ? fmtDay(iso) : '';
    return `<label class="field doc-field doc-date-control">
      <span>${esc(t(`docs.field.${field}`))}</span>
      <span class="doc-date-display${shown ? '' : ' is-placeholder'}" data-doc-date-display>${esc(shown || t('docs.chooseDate'))}</span>
      <input name="${field}" type="date" class="doc-date-native" value="${esc(iso)}" autocomplete="off" aria-label="${esc(t(`docs.field.${field}`))}" />
      <small class="doc-field-error" data-doc-error="${field}" hidden></small>
    </label>`;
  }

  function docFieldHtml(field, value) {
    if (COUNTRY_FIELDS.has(field)) return docCountryFieldHtml(field, value);
    if (DATE_FIELDS.has(field)) return docDateFieldHtml(field, value);
    return `<label class="field doc-field">
      <span>${esc(t(`docs.field.${field}`))}</span>
      <input name="${field}" type="text" maxlength="200" value="${esc(value ?? '')}" />
      <small class="doc-field-error" data-doc-error="${field}" hidden></small>
    </label>`;
  }

  function docFormHtml(type, data = {}, item = null) {
    const fields = DOC_FIELDS[type] || [];
    return `<form class="form doc-form" data-doc-type="${type}" data-doc-mode="${item ? 'edit' : 'new'}" data-doc-id="${esc(item?.id || '')}" novalidate>
      ${fields.map((field) => docFieldHtml(field, data[field])).join('')}
      <button class="btn primary block" type="submit">${esc(t('docs.save'))}</button>
      ${item ? `<button class="btn danger block" type="button" data-doc-action="delete" data-doc-id="${esc(item.id)}">${esc(t('docs.delete'))}</button>` : ''}
    </form>`;
  }

  function docItemTitle(item) {
    const fields = item.fields || {};
    return String(fields.fullName || '').trim() || String(fields.number || '').trim() || t(`docs.type.${item.type}`);
  }

  function docItemMeta(item) {
    const fields = item.fields || {};
    const bits = [t(`docs.type.${item.type}`)];
    if (fields.fullName && fields.number) bits.push(fields.number);
    return bits.join(' · ');
  }

  function docExpiryDates(item) {
    const fields = item.fields || {};
    return (EXPIRY_FIELDS[item.type] || [])
      .map((field) => String(fields[field] || '').trim())
      .filter(Boolean)
      .sort();
  }

  function docExpired(item) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return docExpiryDates(item).some((iso) => {
      const date = parseDayLocal(iso);
      return !Number.isNaN(date.getTime()) && date < today;
    });
  }

  function docListItem(item) {
    const expiry = docExpiryDates(item)[0] || '';
    const expired = docExpired(item);
    const expiryHtml = expiry
      ? `<small class="doc-list-expiry${expired ? ' is-expired' : ''}">${esc(expired ? t('docs.expiredHint', { date: fmtDay(expiry) }) : t('docs.expiryOn', { date: fmtDay(expiry) }))}</small>`
      : '';
    return `<button type="button" class="doc-list-item" data-doc-action="open" data-doc-id="${esc(item.id)}">
      <span class="doc-list-main">
        <span class="doc-list-name">${esc(docItemTitle(item))}</span>
        <span class="doc-list-meta">${esc(docItemMeta(item))}</span>
        ${expiryHtml}
      </span>
      <span class="doc-list-chevron" aria-hidden="true">›</span>
    </button>`;
  }

  function docGroupMarkup(category, title, items) {
    const addLabel = category === 'visa' ? t('docs.addVisa') : t('docs.addDocument');
    const emptyLabel = category === 'visa' ? t('docs.noVisas') : t('docs.noDocuments');
    return `<section class="doc-group">
      <div class="doc-group-head">
        <h1 class="doc-group-title">${esc(title)}</h1>
        <button class="btn ghost doc-add-btn" type="button" data-doc-action="add" data-doc-category="${category}">＋ ${esc(addLabel)}</button>
      </div>
      ${items.length
        ? `<div class="doc-list">${items.map(docListItem).join('')}</div>`
        : `<p class="doc-empty">${esc(emptyLabel)}</p>`}
    </section>`;
  }

  function documentsMarkup() {
    const items = documentsState.items || [];
    return `<section class="card panel doc-page" id="documents-panel">
      ${docGroupMarkup('document', t('docs.documentsTitle'), items.filter((item) => item.category === 'document'))}
      ${docGroupMarkup('visa', t('docs.visasTitle'), items.filter((item) => item.category === 'visa'))}
    </section>`;
  }

  function documentsChooserMarkup(category) {
    const isVisa = category === 'visa';
    const types = isVisa ? VISA_TYPES : DOCUMENT_TYPES;
    return `<section class="card panel doc-page" id="documents-panel">
      <h1 class="doc-detail-title">${esc(isVisa ? t('docs.chooseVisaType') : t('docs.chooseDocumentType'))}</h1>
      <div class="doc-type-list">
        ${types.map((type) => `<button class="doc-type-option" type="button" data-doc-action="new" data-doc-type="${type}"><span>${esc(t(`docs.type.${type}`))}</span><b aria-hidden="true">›</b></button>`).join('')}
      </div>
    </section>`;
  }

  function documentsDetailMarkup(mode, type, id) {
    if (!ALL_DOC_TYPES.includes(type)) {
      return `<section class="card panel doc-page" id="documents-panel">
        <p class="doc-empty">${esc(t('docs.notFound'))}</p>
      </section>`;
    }
    const item = mode === 'edit' ? (documentsState.items || []).find((entry) => entry.id === id) : null;
    if (mode === 'edit' && !item) {
      return documentsLoaded
        ? `<section class="card panel doc-page" id="documents-panel">
            <p class="doc-empty">${esc(t('docs.notFound'))}</p>
          </section>`
        : `<section class="card panel doc-page" id="documents-panel"><p class="doc-empty">${esc(t('docs.loading'))}</p></section>`;
    }
    return `<section class="card panel doc-page" id="documents-panel">
      <h1 class="doc-detail-title">${esc(t(mode === 'edit' ? 'docs.editTitle' : 'docs.addTitle', { type: t(`docs.type.${type}`) }))}</h1>
      ${docFormHtml(type, item?.fields || {}, item)}
    </section>`;
  }

  function renderDocumentsRoute() {
    const host = document.getElementById('documents-panel');
    if (!host) return;
    const detail = parseRoute().detail || [];
    const [sub, arg] = detail;
    let markup;
    const loading = `<section class="card panel doc-page" id="documents-panel"><p class="doc-empty">${esc(t('docs.loading'))}</p></section>`;
    if (sub === 'choose') markup = documentsChooserMarkup(arg);
    else if (sub === 'new') markup = documentsLoaded ? documentsDetailMarkup('new', arg, '') : loading;
    else if (sub === 'edit') {
      if (!documentsLoaded) markup = loading;
      else {
        const item = (documentsState.items || []).find((entry) => entry.id === arg);
        markup = documentsDetailMarkup('edit', item?.type || '', arg);
      }
    } else markup = documentsMarkup();
    const tmp = document.createElement('div');
    tmp.innerHTML = markup;
    const page = tmp.firstElementChild;
    if (!page.querySelector('#delete-confirm')) {
      const confirmHost = document.createElement('div');
      confirmHost.id = 'delete-confirm';
      confirmHost.className = 'inline-confirm-host';
      confirmHost.hidden = true;
      page.append(confirmHost);
    }
    host.replaceWith(page);
    bindDocumentsUI();
  }

  function clearDocFieldError(form, field) {
    const input = form.elements[field];
    const error = form.querySelector(`[data-doc-error="${field}"]`);
    if (input) input.classList.remove('is-invalid');
    if (error) { error.textContent = ''; error.hidden = true; }
  }

  function showDocFieldError(form, field, message) {
    const input = form.elements[field];
    const error = form.querySelector(`[data-doc-error="${field}"]`);
    if (input) input.classList.add('is-invalid');
    if (error) { error.textContent = message; error.hidden = false; }
    input?.focus();
  }

  function updateDocDateDisplay(input) {
    const display = input.closest('.doc-date-control')?.querySelector('[data-doc-date-display]');
    if (!display) return;
    const hasValue = Boolean(input.value);
    display.textContent = hasValue ? fmtDay(input.value) : t('docs.chooseDate');
    display.classList.toggle('is-placeholder', !hasValue);
  }

  function bindDocCountryPicker(root) {
    const form = root.closest('.doc-form');
    if (!form) return;
    const trigger = root.querySelector('[data-doc-country-trigger]');
    const panel = root.querySelector('[data-doc-country-panel]');
    const search = root.querySelector('[data-doc-country-search]');
    const options = root.querySelector('[data-doc-country-options]');
    const hidden = root.querySelector('input[type="hidden"]');
    const value = root.querySelector('[data-doc-country-value]');
    if (!trigger || !panel || !search || !options || !hidden || !value) return;

    const renderOptions = () => {
      options.innerHTML = countryOptionsMarkup(hidden.value, search.value);
    };

    trigger.addEventListener('click', () => {
      if (!panel.hidden) {
        closeDocCountryPicker(root);
        return;
      }
      closeOpenDocCountryPickers();
      root.classList.add('is-open');
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      search.value = '';
      renderOptions();
      requestAnimationFrame(() => {
        search.focus({ preventScroll: true });
        panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    });

    search.addEventListener('input', renderOptions);
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDocCountryPicker(root, true);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        options.querySelector('[data-doc-country-code]')?.click();
      }
    });

    options.addEventListener('click', (event) => {
      const option = event.target.closest('[data-doc-country-code]');
      if (!option) return;
      hidden.value = option.dataset.docCountryCode;
      value.textContent = countryDisplayName(hidden.value, getLocale());
      value.classList.remove('is-placeholder');
      clearDocFieldError(form, hidden.name);
      closeDocCountryPicker(root, true);
    });
  }

  function bindDocumentsUI() {
    document.querySelectorAll('.doc-form').forEach((form) => {
      form.querySelectorAll('input').forEach((input) => {
        input.addEventListener('input', () => {
          clearDocFieldError(form, input.name);
          if (input.classList.contains('doc-date-native')) updateDocDateDisplay(input);
        });
      });
      form.addEventListener('submit', (event) => { event.preventDefault(); submitDocument(form); });
    });
    document.querySelectorAll('[data-doc-country]').forEach(bindDocCountryPicker);
    if (!docCountryDismissBound) {
      document.addEventListener('pointerdown', (event) => {
        if (!event.target.closest('[data-doc-country]')) closeOpenDocCountryPickers();
      });
      docCountryDismissBound = true;
    }
    document.querySelectorAll('[data-doc-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.docAction;
        if (action === 'add') {
          navigate(`#/settings/documents/choose/${button.dataset.docCategory}`);
        } else if (action === 'new') {
          navigate(`#/settings/documents/new/${button.dataset.docType}`);
        } else if (action === 'open') {
          navigate(`#/settings/documents/edit/${button.dataset.docId}`);
        } else if (action === 'back') {
          closeInlineConfirm();
          replaceHash('#/settings/documents');
          render();
        } else if (action === 'delete') {
          deleteDocument(button.dataset.docId);
        }
      });
    });
  }

  async function submitDocument(form) {
    const type = form.dataset.docType;
    const mode = form.dataset.docMode;
    const id = form.dataset.docId;
    const fields = DOC_FIELDS[type] || [];
    const record = {};
    for (const field of fields) {
      const raw = String(form.elements[field]?.value ?? '').trim();
      if (DATE_FIELDS.has(field)) {
        const iso = raw ? parseDocDateInput(raw) : '';
        if (raw && !iso) {
          showDocFieldError(form, field, t('docs.errDate', { format: dateFormatExample() }));
          return;
        }
        record[field] = iso;
      } else if (COUNTRY_FIELDS.has(field)) {
        record[field] = countryCode(raw) || raw;
      } else {
        record[field] = raw;
      }
    }
    const existing = mode === 'edit' ? (documentsState.items || []).find((item) => item.id === id) : null;
    const item = {
      id: existing?.id || id || newDocumentId(),
      category: categoryForType(type),
      type,
      fields: record,
    };
    const items = existing
      ? documentsState.items.map((entry) => (entry.id === item.id ? item : entry))
      : [...(documentsState.items || []), item];
    documentsState = { version: 2, items };
    try {
      await api('/api/me/documents', { method: 'PUT', body: { documents: documentsState } });
      if (!settingsActive()) return;
      toast(t('docs.savedToast'));
      replaceHash('#/settings/documents');
      render();
    } catch (error) {
      if (settingsActive()) toast(error.message, 'error');
    }
  }

  async function deleteDocument(id) {
    const item = (documentsState.items || []).find((entry) => entry.id === id);
    if (!item) return;
    showInlineConfirm(
      () => t('docs.deleteConfirm', { name: docItemTitle(item) }),
      async () => {
        const previous = documentsState;
        documentsState = { version: 2, items: previous.items.filter((entry) => entry.id !== id) };
        try {
          await api('/api/me/documents', { method: 'PUT', body: { documents: documentsState } });
          if (!settingsActive()) return;
          toast(t('docs.deletedToast'));
          replaceHash('#/settings/documents');
          render();
        } catch (error) {
          if (!settingsActive()) return;
          documentsState = previous;
          toast(error.message, 'error');
        }
      },
    );
    requestAnimationFrame(() => {
      document.getElementById('delete-confirm')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function documentsPanel() {
    return '<section id="documents-panel"></section>';
  }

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
          ${panel('documents', documentsPanel())}
          ${panel('data', `<section class="card panel"><p class="panel-sub">${t('settings.dataSub')}</p><button class="btn ghost block" data-action="database-open">${t('settings.openDatabase')}</button></section>`)}
          ${panel('about', `<section class="card panel about-panel"><img class="about-icon" src="logo.png" alt="${esc(t('settings.aboutTitle'))}" /><h2 class="about-name">${esc(t('settings.aboutName'))}</h2><p class="about-tagline">${esc(t('auth.tagline'))}</p><p class="about-meta">${esc(t('settings.versionLabel'))}<br>${esc(window.REDPANDA_CONFIG?.version || '1.0.0')}</p><div class="about-links"><span class="about-link-label">${esc(t('settings.projectHome'))}</span><a class="about-link-value about-link-open" href="https://github.com/jhello/red-panda" target="_blank" rel="noopener noreferrer">https://github.com/jhello/red-panda</a><span class="about-link-label">${esc(t('settings.contactAuthor'))}</span><button class="about-link-value about-link-copy" type="button" data-action="copy-text" data-value="jianghang2020@gmail.com">jianghang2020@gmail.com</button></div></section>`)}
        </main>
      </div>`;

    const settingsScreen = app.firstElementChild;
    const settingsActive = () => session === state.session && settingsScreen.isConnected;
    if (!publicView && section === 'documents') { renderDocumentsRoute(); loadDocuments(); }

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
        const result = await api('/api/me/email', { method: 'PUT', body: { email, locale: getLocale() } });
        if (session !== state.session) return;
        state.user = { ...state.user, pendingEmail: result.pendingEmail || null, pendingEmailExpiresAt: result.pendingEmailExpiresAt || null };
        cacheUser(state.user);
        if (!settingsActive()) return;
        emailForm.reset();
        if (result.pendingEmail) { toast(t('settings.emailSentToast')); renderSettings(); }
        else { toast(t('settings.emailCancelledToast')); renderSettings(); }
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
        const result = await api('/api/me/email', { method: 'PUT', body: { email, locale: getLocale() } });
        if (session !== state.session) return;
        state.user = { ...state.user, pendingEmail: result.pendingEmail || null, pendingEmailExpiresAt: result.pendingEmailExpiresAt || null };
        cacheUser(state.user);
        if (!settingsActive()) return;
        toast(t('settings.emailResentToast'));
        renderSettings();
        restoreScrollPosition(scroll);
      } catch (error) {
        if (settingsActive()) toast(error.message, 'error');
      } finally {
        if (resendEmailButton.isConnected) setBusy(resendEmailButton, false);
      }
    });

    if (pendingEmailActive) {
      const pendingEmail = state.user.pendingEmail;
      const pendingExpiresAt = Date.parse(state.user.pendingEmailExpiresAt);
      setTimeout(() => {
        if (session !== state.session || state.user?.pendingEmail !== pendingEmail ||
            Date.parse(state.user.pendingEmailExpiresAt) !== pendingExpiresAt || Date.now() < pendingExpiresAt) return;
        state.user = { ...state.user, pendingEmail: null, pendingEmailExpiresAt: null };
        cacheUser(state.user);
        if (parseRoute().name === 'settings' && parseRoute().section === 'account-security') renderSettings();
      }, Math.max(1, pendingExpiresAt - Date.now() + 50));
    }

    if (pendingResetActive) {
      const resetExpiry = state.user.pendingResetExpiresAt;
      const resetExpiresAt = Date.parse(resetExpiry);
      setTimeout(() => {
        if (session !== state.session || state.user?.pendingResetExpiresAt !== resetExpiry || Date.now() < resetExpiresAt) return;
        state.user = { ...state.user, pendingResetExpiresAt: null };
        cacheUser(state.user);
        if (parseRoute().name === 'settings' && parseRoute().section === 'account-security') renderSettings();
      }, Math.max(1, resetExpiresAt - Date.now() + 50));
    }

    const passwordForm = document.getElementById('password-form');
    // 常用地址：列表 + 地图选点（仿微信发送位置）
    const currentOrigins = () => Array.isArray(state.user.usualOrigin) ? [...state.user.usualOrigin] : [];
    const saveOrigins = async (origins) => {
      if (!settingsActive()) return;
      const result = await api('/api/me/usual-origin', { method: 'PUT', body: { origins } });
      if (session !== state.session) return;
      state.user.usualOrigin = result.usualOrigin || origins;
      cacheUser(state.user);
      if (settingsActive()) renderOrigins();
    };

    let openOriginSwipeEl = null;
    let originSwipeTracking = null;
    let suppressOriginSwipeClick = false;

    const originSwipeRow = (el) => el?.querySelector?.('.origin-swipe-row') || null;
    const originSwipeDelete = (el) => el?.querySelector?.('.origin-swipe-delete') || null;

    function closeOriginSwipe(el = openOriginSwipeEl, animate = true) {
      if (!el) return;
      const row = originSwipeRow(el);
      const del = originSwipeDelete(el);
      if (row) {
        if (!animate) row.style.transition = 'none';
        row.style.transform = '';
        if (!animate) { void row.offsetWidth; row.style.transition = ''; }
      }
      if (del) { del.style.opacity = ''; del.style.pointerEvents = ''; }
      el.classList.remove('is-open');
      if (openOriginSwipeEl === el) openOriginSwipeEl = null;
    }

    function openOriginSwipe(el) {
      if (!el) return;
      if (openOriginSwipeEl && openOriginSwipeEl !== el) closeOriginSwipe(openOriginSwipeEl);
      const row = originSwipeRow(el);
      const del = originSwipeDelete(el);
      if (row) row.style.transform = 'translateX(-72px)';
      if (del) { del.style.opacity = '1'; del.style.pointerEvents = 'auto'; }
      el.classList.add('is-open');
      openOriginSwipeEl = el;
    }

    function resetOriginSwipe() {
      if (openOriginSwipeEl) {
        const row = originSwipeRow(openOriginSwipeEl);
        const del = originSwipeDelete(openOriginSwipeEl);
        if (row) row.style.transform = '';
        if (del) { del.style.opacity = ''; del.style.pointerEvents = ''; }
        openOriginSwipeEl.classList.remove('is-open');
        openOriginSwipeEl = null;
      }
      originSwipeTracking = null;
    }

    const renderOrigins = () => {
      resetOriginSwipe();
      const list = document.getElementById('origin-list');
      if (!list) return;
      const origins = currentOrigins();
      const selecting = planAddressRequest?.source === 'frequent';
      const rows = selecting
        ? origins.map((o, i) => `<button type="button" class="origin-select-row" data-origin-select="${i}">
            <span class="origin-item-main"><strong>${esc(o.name || o.address || '—')}</strong><small>${esc(o.address || [o.district,o.city,o.province].filter(Boolean).join('') || '')}</small></span>
            <span class="origin-select-arrow" aria-hidden="true">›</span>
          </button>`).join('')
        : origins.map((o, i) => `<div class="origin-swipe" data-origin-index="${i}">
        <button type="button" class="origin-swipe-delete" data-origin-delete="${i}" aria-label="${esc(t('draft.delete'))}">
          <svg class="origin-swipe-delete-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M7 6l1 14h8l1-14"/><path d="M10 10v6"/><path d="M14 10v6"/>
          </svg>
          <span class="origin-swipe-delete-text">${esc(t('draft.delete'))}</span>
        </button>
        <div class="origin-swipe-row">
          <div class="origin-item-main"><strong>${esc(o.name || o.address || '—')}</strong><small>${esc(o.address || [o.district,o.city,o.province].filter(Boolean).join('') || '')}</small></div>
        </div>
      </div>`).join('');
      list.innerHTML = rows || `<p class="origin-empty">${esc(t('settings.originEmpty'))}</p>`;
      const cancel = document.getElementById('origin-select-cancel');
      if (cancel) cancel.hidden = !selecting;
    };
    renderOrigins();

    const originList = document.getElementById('origin-list');
    originList?.addEventListener('click', async (e) => {
      if (planAddressRequest?.source === 'frequent') {
        const select = e.target.closest('[data-origin-select]');
        if (select) {
          const address = currentOrigins()[Number(select.dataset.originSelect)];
          if (address) applyPlanAddressPick(planAddressRequest.kind, 'frequent', address);
        }
        return;
      }
      if (suppressOriginSwipeClick) {
        if (e.target.closest('.origin-swipe')) {
          e.preventDefault();
          e.stopPropagation();
        }
        suppressOriginSwipeClick = false;
        return;
      }
      if (openOriginSwipeEl && !e.target.closest('.origin-swipe-delete')) {
        if (!e.target.closest('.origin-swipe') || e.target.closest('.origin-swipe') !== openOriginSwipeEl) {
          closeOriginSwipe(openOriginSwipeEl);
        } else {
          closeOriginSwipe(openOriginSwipeEl);
        }
        return;
      }
      const btn = e.target.closest('[data-origin-delete]');
      if (!btn) return;
      const idx = Number(btn.dataset.originDelete);
      const origins = currentOrigins();
      origins.splice(idx, 1);
      try { await saveOrigins(origins); } catch (err) { if (settingsActive()) showError('origin-error', err.message); }
    });

    const originSwipePoint = (event) => {
      if (event.touches && event.touches[0]) return event.touches[0];
      if (event.changedTouches && event.changedTouches[0]) return event.changedTouches[0];
      return event;
    };

    const onOriginSwipeStart = (event) => {
      const swipe = event.target.closest('.origin-swipe');
      if (!swipe) {
        if (openOriginSwipeEl) closeOriginSwipe(openOriginSwipeEl);
        return;
      }
      if (event.target.closest('.origin-swipe-delete')) return;
      if (openOriginSwipeEl && openOriginSwipeEl !== swipe) closeOriginSwipe(openOriginSwipeEl);
      const pt = originSwipePoint(event);
      originSwipeTracking = {
        el: swipe,
        startX: pt.clientX,
        startY: pt.clientY,
        dx: 0,
        dy: 0,
        moved: false,
        locked: '',
        startedOpen: swipe.classList.contains('is-open'),
      };
    };

    const onOriginSwipeMove = (event) => {
      if (!originSwipeTracking) return;
      const pt = originSwipePoint(event);
      const dx = pt.clientX - originSwipeTracking.startX;
      const dy = pt.clientY - originSwipeTracking.startY;
      originSwipeTracking.dx = dx;
      originSwipeTracking.dy = dy;
      if (!originSwipeTracking.locked) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        originSwipeTracking.locked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      }
      if (originSwipeTracking.locked !== 'x') return;
      originSwipeTracking.moved = true;
      if (event.cancelable) event.preventDefault();
      const row = originSwipeRow(originSwipeTracking.el);
      if (!row) return;
      originSwipeTracking.el.classList.add('is-swiping');
      const base = originSwipeTracking.startedOpen ? -72 : 0;
      let offset = base + dx;
      if (offset > 0) offset = 0;
      if (offset < -80) offset = -80;
      row.style.transform = `translateX(${offset}px)`;
      const del = originSwipeDelete(originSwipeTracking.el);
      if (del) {
        const p = Math.max(0, Math.min(1, -offset / 72));
        del.style.opacity = String(p);
      }
    };

    const onOriginSwipeEnd = () => {
      if (!originSwipeTracking) return;
      const { el, dx, moved, locked, startedOpen } = originSwipeTracking;
      const row = originSwipeRow(el);
      const del = originSwipeDelete(el);
      el.classList.remove('is-swiping');
      if (row) row.style.transform = '';
      if (del) del.style.opacity = '';
      if (locked === 'x' && moved) {
        const base = startedOpen ? -72 : 0;
        const final = base + dx;
        if (final < -36) openOriginSwipe(el);
        else closeOriginSwipe(el);
        suppressOriginSwipeClick = true;
        setTimeout(() => { suppressOriginSwipeClick = false; }, 350);
      } else if (!moved && startedOpen) {
        closeOriginSwipe(el);
        suppressOriginSwipeClick = true;
        setTimeout(() => { suppressOriginSwipeClick = false; }, 350);
      }
      originSwipeTracking = null;
    };

    originList?.addEventListener('touchstart', onOriginSwipeStart, { passive: true });
    originList?.addEventListener('touchmove', onOriginSwipeMove, { passive: false });
    originList?.addEventListener('touchend', onOriginSwipeEnd);
    originList?.addEventListener('touchcancel', onOriginSwipeEnd);
    originList?.addEventListener('mousedown', onOriginSwipeStart);
    originList?.addEventListener(
      'click',
      (e) => {
        if (!suppressOriginSwipeClick) return;
        if (e.target.closest('.origin-swipe')) {
          e.preventDefault();
          e.stopPropagation();
          suppressOriginSwipeClick = false;
        }
      },
      true,
    );

    let tmap = null, mapAdapter = null, pickerMapRatio = 0.55, myLocationMarker = null, currentPos = null;
    let mapConfigPromise = null;
    const mapReady = {};
    const MAP_RATIO_MIN = 0.3; // 列表最多 70%
    const MAP_RATIO_MAX = 0.6; // 列表最少 40%
    const MAP_LOAD_TIMEOUT = 15000;
    let mapScriptSeq = 0;
    const mapConfig = () => {
      // 不要把请求失败伪装成“未配置 Key”：服务器离线或未登录时，地图页应
      // 显示真实的连接/认证错误；同时清掉缓存，恢复后还能重试。
      if (!mapConfigPromise) {
        mapConfigPromise = api('/api/map/config').catch((err) => {
          mapConfigPromise = null;
          throw err;
        });
      }
      return mapConfigPromise;
    };
    function loadMapScript(src, label) {
      return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        let done = false;
        const finish = (err) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          s.onload = null;
          s.onerror = null;
          err ? reject(err) : resolve();
        };
        const timer = setTimeout(() => {
          s.remove();
          const error = new Error(t('settings.mapScriptTimeout', { name: label }));
          error.retryHint = true;
          finish(error);
        }, MAP_LOAD_TIMEOUT);
        s.src = src;
        s.onload = () => finish();
        s.onerror = () => finish(new Error(t('settings.mapScriptFailed', { name: label })));
        document.head.appendChild(s);
      });
    }
    function loadGoogleMaps(key) {
      return new Promise((resolve, reject) => {
        const cb = `__redpandaGoogleMapsReady_${++mapScriptSeq}`;
        const s = document.createElement('script');
        let done = false;
        let timer = null;
        const finish = (err) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          s.onload = null;
          s.onerror = null;
          s.remove();
          if (err) window[cb] = () => {}; // 迟到的回调不再影响后续加载
          else { try { delete window[cb]; } catch {} }
          err ? reject(err) : resolve(window.google.maps);
        };
        window[cb] = () => finish();
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=${cb}`;
        s.onerror = () => finish(new Error(t('settings.mapScriptFailed', { name: 'Google Maps' })));
        timer = setTimeout(() => {
          const error = new Error(t('settings.mapScriptTimeout', { name: 'Google Maps' }));
          error.retryHint = true;
          finish(error);
        }, MAP_LOAD_TIMEOUT);
        document.head.appendChild(s);
      });
    }
    const myLocationIcon = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><circle cx="9" cy="9" r="7" fill="#2f7cff" stroke="white" stroke-width="3"/></svg>');
    const adapters = {
      amap: {
        async load() {
          if (window.AMap) return window.AMap;
          if (!mapReady.amap) {
            mapReady.amap = (async () => {
              const cfg = await mapConfig();
              if (!cfg.amapKey) throw new Error(t('settings.mapKeyMissing', { name: t('settings.mapAmapFullName') }));
              await loadMapScript(`https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(cfg.amapKey)}`, t('settings.mapAmapFullName'));
              return window.AMap;
            })().catch((err) => { mapReady.amap = null; throw err; });
          }
          return mapReady.amap;
        },
        latLng: (lat, lng) => [lng, lat],
        create(el, center, zoom, onMove) {
          const map = new window.AMap.Map(el, {
            center, zoom, viewMode: '2D', pitch: 0, rotation: 0,
            resizeEnable: true, showLabel: false,
          });
          map.on('moveend', onMove);
          map.on('zoomend', onMove);
          return map;
        },
        setSatellite(map, enabled) {
          const TileLayer = window.AMap?.TileLayer;
          if (!TileLayer) return;
          let layers = map.__redPandaLayers;
          if (!layers) {
            layers = {
              enabled: false,
              satellite: typeof TileLayer.Satellite === 'function' ? new TileLayer.Satellite() : null,
              roadNet: typeof TileLayer.RoadNet === 'function' ? new TileLayer.RoadNet() : null,
            };
            map.__redPandaLayers = layers;
          }
          if (layers.enabled === enabled) return;
          layers.enabled = enabled;
          [layers.satellite, layers.roadNet].forEach((layer) => {
            if (!layer) return;
            try {
              if (enabled) map.add(layer);
              else map.remove(layer);
            } catch {}
          });
        },
        center(map) {
          const c = map.getCenter();
          return { lat: c.getLat(), lng: c.getLng() };
        },
        setCenter(map, lat, lng, zoom) {
          map.setCenter([lng, lat]);
          if (zoom) map.setZoom(zoom);
        },
        resize(map) { if (map && typeof map.resize === 'function') map.resize(); },
        marker(map, lat, lng) {
          return new window.AMap.Marker({
            map,
            position: [lng, lat],
            icon: new window.AMap.Icon({
              image: myLocationIcon,
              size: new window.AMap.Size(18, 18),
              imageSize: new window.AMap.Size(18, 18),
            }),
          });
        },
        updateMarker(marker, lat, lng) { marker.setPosition([lng, lat]); },
      },
      google: {
        async load() {
          if (window.google?.maps) return window.google.maps;
          if (!mapReady.google) {
            mapReady.google = (async () => {
              const cfg = await mapConfig();
              if (!cfg.googleKey) throw new Error(t('settings.mapKeyMissing', { name: 'Google Maps' }));
              return loadGoogleMaps(cfg.googleKey);
            })().catch((err) => { mapReady.google = null; throw err; });
          }
          return mapReady.google;
        },
        latLng: (lat, lng) => ({ lat, lng }),
        create(el, center, zoom, onMove) {
          const map = new window.google.maps.Map(el, {
            center, zoom, disableDefaultUI: true, clickableIcons: false, gestureHandling: 'greedy',
          });
          map.addListener('idle', onMove);
          return map;
        },
        setSatellite(map, enabled) {
          const maps = window.google?.maps;
          if (!maps?.MapTypeId) return;
          map.setMapTypeId(enabled ? maps.MapTypeId.HYBRID : maps.MapTypeId.ROADMAP);
        },
        center(map) {
          const c = map.getCenter();
          return { lat: c.lat(), lng: c.lng() };
        },
        setCenter(map, lat, lng, zoom) {
          map.setCenter({ lat, lng });
          if (zoom) map.setZoom(zoom);
        },
        resize(map) { if (window.google?.maps?.event) window.google.maps.event.trigger(map, 'resize'); },
        marker(map, lat, lng) {
          return new window.google.maps.Marker({
            map,
            position: { lat, lng },
            icon: {
              url: myLocationIcon,
              scaledSize: new window.google.maps.Size(18, 18),
              anchor: new window.google.maps.Point(9, 9),
            },
          });
        },
        updateMarker(marker, lat, lng) { marker.setPosition({ lat, lng }); },
      },
    };

    const picker = document.getElementById('origin-picker');
    if (picker) picker._session = session;
    const pickerBody = document.getElementById('origin-picker-body');
    const poisEl = document.getElementById('origin-picker-pois');
    const mapEl = document.getElementById('origin-picker-map');
    const mapWrap = mapEl?.parentElement;
    const listPanel = document.querySelector('.origin-picker-list-panel');
    const dragEl = document.getElementById('origin-picker-drag');
    const confirmBtn = document.getElementById('origin-picker-confirm');
    const searchInput = document.getElementById('origin-picker-query');
    const searchResults = document.getElementById('origin-picker-search-results');
    const locateBtn = document.getElementById('origin-picker-locate');
    const layerBtn = document.getElementById('origin-picker-layer');
    let selectedPoi = null, nearbyPois = [], suppressMove = false, moveTimer = null, searchSeq = 0, nearbySeq = 0;

    let switchingProvider = null;
    let mapSwitchSeq = 0;
    function clearMap() {
      tmap = null;
      mapAdapter = null;
      myLocationMarker = null;
      currentPos = null;
      nearbySeq += 1;
      searchSeq += 1;
      clearTimeout(moveTimer);
      if (mapEl) mapEl.innerHTML = '';
    }
    function setMapStatus(message) {
      if (!mapWrap) return;
      if (message) {
        mapWrap.dataset.mapStatus = message;
        mapWrap.classList.add('has-status');
      } else {
        delete mapWrap.dataset.mapStatus;
        mapWrap.classList.remove('has-status');
      }
    }
    function providerLabel(provider) {
      return provider === 'google' ? 'Google Maps' : t('settings.mapAmapFullName');
    }
    function syncMapProviderButtons() {
      document.querySelectorAll('[data-map-provider]').forEach((btn) => {
        const switching = btn.dataset.mapProvider === switchingProvider;
        btn.classList.toggle('active', btn.dataset.mapProvider === currentMapProvider());
        btn.classList.toggle('switching', switching);
        btn.setAttribute('aria-busy', switching ? 'true' : 'false');
      });
    }
    function syncMapLayerButton() {
      if (!layerBtn) return;
      const satellite = currentMapLayer() === 'satellite';
      const text = layerBtn.querySelector('.origin-picker-layer-text');
      layerBtn.classList.toggle('is-satellite', satellite);
      layerBtn.setAttribute('aria-label', t(satellite ? 'settings.mapLayerSwitchToStandard' : 'settings.mapLayerSwitchToSatellite'));
      if (text) text.textContent = satellite ? t('settings.mapLayerSatellite') : t('settings.mapLayerStandard');
    }
    function applyMapLayer() {
      if (!tmap || !mapAdapter || typeof mapAdapter.setSatellite !== 'function') return;
      try { mapAdapter.setSatellite(tmap, currentMapLayer() === 'satellite'); } catch {}
    }
    function toggleMapLayer() {
      const next = currentMapLayer() === 'satellite' ? 'standard' : 'satellite';
      saveMapLayer(next);
      syncMapLayerButton();
      if (tmap && mapAdapter && typeof mapAdapter.setSatellite === 'function') {
        try { mapAdapter.setSatellite(tmap, next === 'satellite'); }
        catch { toast(t('settings.mapLayerFailed'), 'error'); return; }
      }
      toast(t('settings.mapLayerSwitched', { name: t(next === 'satellite' ? 'settings.mapLayerSatellite' : 'settings.mapLayerStandard') }));
    }
    function onMapMove() {
      if (suppressMove || switchingProvider) return;
      clearTimeout(moveTimer);
      moveTimer = setTimeout(() => {
        const c = mapAdapter?.center(tmap);
        if (c) fetchNearby(c.lat, c.lng);
      }, 300);
    }
    function createPickerMap() {
      if (!mapEl || !mapAdapter || tmap) return;
      tmap = mapAdapter.create(mapEl, mapAdapter.latLng(39.908823, 116.397470), 16, onMapMove);
      applyMapLayer();
    }
    function showPickerStatus(message, isError = false) {
      if (!poisEl) return;
      poisEl.innerHTML = `<p class="${isError ? 'form-error' : 'origin-empty'}">${esc(message)}</p>`;
    }
    function pickerErrorMessage(err, fallbackKey) {
      if (err?.retryHint) return err.message;
      const msg = err?.message || t(fallbackKey);
      return `${msg}${t('settings.retrySuffix')}`;
    }
    function showPickerError(err, fallbackKey) {
      showPickerStatus(pickerErrorMessage(err, fallbackKey), true);
    }
    function refreshCurrentMap() {
      if (!picker || picker.hidden) return;
      hideError('origin-error');
      if (searchResults) searchResults.hidden = true;
      if (!mapAdapter || !tmap) { openPicker(); return; }
      setMapStatus('');
      showPickerStatus(t('settings.originNearbyLoading'));
      const c = mapAdapter.center(tmap);
      if (c) fetchNearby(c.lat, c.lng);
      else locateCurrent();
    }
    async function switchMapProvider(provider) {
      const next = String(provider || '').toLowerCase();
      if (!MAP_PROVIDERS.includes(next)) return;
      if (next === switchingProvider) return;
      if (next === currentMapProvider()) { refreshCurrentMap(); return; }
      const seq = ++mapSwitchSeq;
      switchingProvider = next;
      clearMap();
      localStorage.setItem(STORAGE.mapProvider, next);
      syncMapProviderButtons();
      hideError('origin-error');
      if (searchResults) searchResults.hidden = true;
      selectedPoi = null; nearbyPois = []; confirmBtn.disabled = true;
      if (searchInput) searchInput.value = '';
      setMapStatus(t('settings.mapLoading', { name: providerLabel(next) }));
      showPickerStatus(t('settings.originSwitching'));
      try {
        await adapters[next].load();
      } catch (err) {
        if (!settingsActive() || seq !== mapSwitchSeq) return;
        switchingProvider = null;
        syncMapProviderButtons();
        const msg = pickerErrorMessage(err, 'settings.originMapLoadFailed');
        setMapStatus(msg);
        showPickerStatus(msg, true);
        return;
      }
      if (!settingsActive() || seq !== mapSwitchSeq) return;
      switchingProvider = null;
      syncMapProviderButtons();
      if (picker.hidden) { setMapStatus(''); return; }
      mapAdapter = adapters[next];
      setMapStatus('');
      try {
        showPickerStatus(t('settings.originNearbyLoading'));
        createPickerMap();
        applyPickerRatio();
        setTimeout(() => applyPickerRatio(), 0);
        locateCurrent();
      } catch (err) {
        const msg = pickerErrorMessage(err, 'settings.originMapInitFailed');
        setMapStatus(msg);
        showPickerStatus(msg, true);
      }
    }
    document.querySelectorAll('[data-map-provider]').forEach((btn) => {
      btn.addEventListener('click', () => switchMapProvider(btn.dataset.mapProvider));
    });
    syncMapProviderButtons();
    syncMapLayerButton();

    function applyPickerRatio() {
      if (!pickerBody || !mapWrap || !listPanel) return;
      pickerMapRatio = Math.max(MAP_RATIO_MIN, Math.min(MAP_RATIO_MAX, pickerMapRatio));
      const h = pickerBody.clientHeight || 400;
      const dragH = dragEl ? dragEl.offsetHeight : 18;
      const mapH = Math.max(100, Math.min(h - 100 - dragH, Math.round((h - dragH) * pickerMapRatio)));
      mapWrap.style.height = mapH + 'px';
      listPanel.style.height = (h - mapH - dragH) + 'px';
      if (tmap && mapAdapter) setTimeout(() => { try { mapAdapter.resize(tmap); } catch {} }, 0);
    }
    dragEl?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const startY = e.clientY, startRatio = pickerMapRatio;
      const onMove = (ev) => {
        const h = pickerBody.clientHeight || 400;
        const dy = ev.clientY - startY;
        pickerMapRatio = Math.max(MAP_RATIO_MIN, Math.min(MAP_RATIO_MAX, startRatio + dy / h));
        applyPickerRatio();
      };
      const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // 列表上划：分界线上移，列表最多占 70%；列表下划且已到顶：分界线下移，列表最少占 40%
    let listGesture = null;
    const onListTouchStart = (e) => {
      if (!poisEl || e.touches.length !== 1) return;
      listGesture = { y: e.touches[0].clientY, startRatio: pickerMapRatio, mode: null, atTopOnStart: poisEl.scrollTop <= 0 };
    };
    const onListTouchMove = (e) => {
      if (!listGesture || e.touches.length !== 1) return;
      const y = e.touches[0].clientY;
      const dy = y - listGesture.y;
      const h = pickerBody?.clientHeight || 400;
      // 上划（dy < 0）=> 扩大列表（减小地图比例）
      if (dy < -6) {
        if (listGesture.mode === 'scrollDown') return;
        if (pickerMapRatio > MAP_RATIO_MIN || listGesture.mode === 'expand') {
          listGesture.mode = 'expand';
          pickerMapRatio = Math.max(MAP_RATIO_MIN, listGesture.startRatio + dy / h);
          applyPickerRatio();
          if (e.cancelable) e.preventDefault();
          return;
        }
      }
      // 下划（dy > 0）且列表在顶部 => 缩小列表（增大地图比例）
      if (dy > 6) {
        if (listGesture.mode === 'expand') {
          // 允许从展开手势回拉
          pickerMapRatio = Math.min(MAP_RATIO_MAX, listGesture.startRatio + dy / h);
          applyPickerRatio();
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (poisEl.scrollTop <= 0 && (pickerMapRatio < MAP_RATIO_MAX || listGesture.mode === 'shrink')) {
          listGesture.mode = 'shrink';
          pickerMapRatio = Math.min(MAP_RATIO_MAX, listGesture.startRatio + dy / h);
          applyPickerRatio();
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (listGesture.mode !== 'expand') listGesture.mode = 'scrollDown';
      }
    };
    const onListTouchEnd = () => { listGesture = null; };
    poisEl?.addEventListener('touchstart', onListTouchStart, { passive: true });
    poisEl?.addEventListener('touchmove', onListTouchMove, { passive: false });
    poisEl?.addEventListener('touchend', onListTouchEnd, { passive: true });
    poisEl?.addEventListener('touchcancel', onListTouchEnd, { passive: true });

    function setMyLocation(lat, lng) {
      if (!tmap || !mapAdapter || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      currentPos = { lat, lng };
      const pos = mapAdapter.latLng(lat, lng);
      if (!myLocationMarker) {
        myLocationMarker = mapAdapter.marker(tmap, lat, lng);
      } else {
        mapAdapter.updateMarker(myLocationMarker, lat, lng);
      }
    }

    function renderPois(pois, selectedId) {
      nearbyPois = pois || [];
      if (!poisEl) return;
      poisEl.innerHTML = nearbyPois.map((p, i) => {
        const active = (selectedId != null ? (p.id && p.id === selectedId) || (!p.id && selectedId === i) : i === 0) ? ' active' : '';
        const dist = p.distance != null ? `<span class="poi-dist">${p.distance < 1000 ? Math.round(p.distance) + 'm' : (p.distance/1000).toFixed(1)+'km'}</span>` : '';
        return `<button type="button" class="origin-poi${active}" data-poi-index="${i}"><div class="poi-main"><strong>${esc(p.name || t('settings.positionFallback'))}</strong><small>${esc(p.address || '')}</small></div>${dist}<span class="poi-check">✓</span></button>`;
      }).join('') || `<p class="origin-empty">${esc(t('settings.originNoNearby'))}</p>`;
      if (nearbyPois.length) {
        let idx = 0;
        if (selectedId != null) {
          idx = nearbyPois.findIndex((p, i) => (p.id && p.id === selectedId) || (!p.id && selectedId === i));
          if (idx < 0) idx = 0;
        }
        selectedPoi = nearbyPois[idx] || null;
        confirmBtn.disabled = !selectedPoi;
      } else { selectedPoi = null; confirmBtn.disabled = true; }
    }
    poisEl?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-poi-index]');
      if (!btn) return;
      const poi = nearbyPois[Number(btn.dataset.poiIndex)];
      if (!poi) return;
      selectedPoi = poi; confirmBtn.disabled = false;
      renderPois(nearbyPois, poi.id || Number(btn.dataset.poiIndex));
    });

    async function fetchNearby(lat, lng) {
      if (!settingsActive() || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const seq = ++nearbySeq;
      const point = { lat, lng, provider: currentMapProvider() };
      try {
        const [nearbyRes, reverseRes] = await Promise.allSettled([
          api('/api/me/usual-origin/nearby', { method: 'POST', body: point }),
          api('/api/me/usual-origin/reverse', { method: 'POST', body: { ...point, includePois: false } }),
        ]);
        if (!settingsActive() || seq !== nearbySeq) return;
        if (nearbyRes.status === 'rejected' && reverseRes.status === 'rejected') {
          throw nearbyRes.reason || reverseRes.reason;
        }
        const pois = nearbyRes.status === 'fulfilled' && Array.isArray(nearbyRes.value.pois) ? nearbyRes.value.pois : [];
        pois.sort((a,b) => (a.distance ?? 1e9) - (b.distance ?? 1e9));
        const rev = reverseRes.status === 'fulfilled' ? (reverseRes.value || {}) : {};
        const centerAddr = rev.address || [rev.component?.province, rev.component?.city, rev.component?.district, rev.component?.street, rev.component?.street_number].filter(Boolean).join('') || '';
        const centerPoi = {
          id: '__center__',
          name: '',
          address: centerAddr,
          lat,
          lng,
          distance: 0,
          province: rev.component?.province || '',
          city: rev.component?.city || '',
          district: rev.component?.district || '',
        };
        const list = [centerPoi, ...pois.filter(p => p && p.id !== '__center__')];
        renderPois(list, selectedPoi?.id || '__center__');
      } catch (err) {
        if (!settingsActive() || seq !== nearbySeq) return;
        selectedPoi = null;
        nearbyPois = [];
        confirmBtn.disabled = true;
        if (poisEl) poisEl.innerHTML = `<p class="form-error">${esc(err?.localized ? err.message : t('settings.originNearbyFailed'))}</p>`;
      }
    }

    function locateTo(lat, lng, zoom = 17) {
      if (!tmap || !mapAdapter) return;
      suppressMove = true;
      try {
        mapAdapter.setCenter(tmap, lat, lng, zoom);
      } catch {}
      setTimeout(() => { suppressMove = false; fetchNearby(lat, lng); }, 0);
    }
    let locating = false;
    function locateCurrent(moveToKnown = false) {
      if (!tmap) return;
      if (moveToKnown && currentPos) {
        locateTo(currentPos.lat, currentPos.lng, 17);
        toast(t('settings.originAtCurrent'));
        return;
      }
      if (!navigator.geolocation) { toast(t('settings.originLocationUnsupported'), 'error'); return; }
      if (locating) return;
      locating = true;
      toast(t('settings.originLocating'));
      navigator.geolocation.getCurrentPosition((pos) => {
        if (!settingsActive()) return;
        locating = false;
        setMyLocation(pos.coords.latitude, pos.coords.longitude);
        locateTo(pos.coords.latitude, pos.coords.longitude, 17);
      }, (err) => {
        if (!settingsActive()) return;
        locating = false;
        if (currentPos) {
          locateTo(currentPos.lat, currentPos.lng, 17);
          toast(t('settings.originAtCurrent'));
        } else {
          toast(t('settings.originLocationFailed'), 'error');
        }
      }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 });
    }

    async function openPicker() {
      if (!picker || !mapEl) return;
      if (switchingProvider) {
        picker.hidden = false;
        applyPickerRatio();
        showPickerStatus(t('settings.originSwitching'));
        return;
      }
      hideError('origin-error');
      picker.hidden = false;
      applyPickerRatio();
      selectedPoi = null; nearbyPois = []; confirmBtn.disabled = true;
      if (searchInput) searchInput.value = '';
      if (searchResults) searchResults.hidden = true;
      setMapStatus(t('settings.originMapLoading'));
      showPickerStatus(t('settings.originMapLoading'));
      const provider = currentMapProvider();
      try {
        await adapters[provider].load();
        mapAdapter = adapters[provider];
      } catch (err) {
        if (switchingProvider || currentMapProvider() !== provider) return;
        const msg = pickerErrorMessage(err, 'settings.originMapLoadFailed');
        setMapStatus(msg);
        showPickerStatus(msg, true);
        return;
      }
      if (!settingsActive() || picker.hidden || switchingProvider || currentMapProvider() !== provider) return;
      try {
        setMapStatus('');
        showPickerStatus(t('settings.originNearbyLoading'));
        createPickerMap();
        applyPickerRatio();
        setTimeout(() => applyPickerRatio(), 0);
        locateCurrent();
      } catch (err) {
        const msg = pickerErrorMessage(err, 'settings.originMapInitFailed');
        setMapStatus(msg);
        showPickerStatus(msg, true);
      }
    }

    function closePicker() { if (picker) picker.hidden = true; if (searchResults) searchResults.hidden = true; }
    document.getElementById('origin-add')?.addEventListener('click', openPicker);
    async function confirmPick() {
      if (!selectedPoi) { toast(t('settings.originNeedSelect')); return; }
      const origin = { name: selectedPoi.name || '', address: selectedPoi.address || '', lat: selectedPoi.lat, lng: selectedPoi.lng, province: selectedPoi.province || '', city: selectedPoi.city || '', district: selectedPoi.district || '' };
      // 聊天里选择「新的位置」时，确认选点只回填选项，不直接写进常用地址。
      if (planAddressRequest?.source === 'new') {
        applyPlanAddressPick(planAddressRequest.kind, 'new', origin);
        return;
      }
      try {
        await saveOrigins([...currentOrigins(), origin]);
        if (!settingsActive()) return;
        toast(t('settings.originSaved'));
        closePicker();
      } catch (err) { if (settingsActive()) toast(err.message, 'error'); }
    }
    let lastPickerActionAt = 0;
    const handlePickerAction = (e) => {
      if (!settingsActive() || picker.hidden || !picker.contains(e.target)) return false;
      const actionBtn = e.target.closest('#origin-picker-back, #origin-picker-locate, #origin-picker-layer, #origin-picker-confirm');
      if (!actionBtn) return false;
      e.preventDefault(); e.stopPropagation();
      const now = Date.now();
      if (now - lastPickerActionAt < 450) return true;
      lastPickerActionAt = now;
      if (actionBtn.closest('#origin-picker-back')) {
        if (planAddressRequest?.source === 'new') {
          planAddressRequest = null;
          goBack();
        } else closePicker();
        return true;
      }
      if (actionBtn.closest('#origin-picker-locate')) { locateCurrent(true); return true; }
      if (actionBtn.closest('#origin-picker-layer')) { toggleMapLayer(); return true; }
      if (actionBtn.closest('#origin-picker-confirm')) { confirmPick(); return true; }
    };
    picker?.addEventListener('click', handlePickerAction);
    picker?.addEventListener('pointerup', handlePickerAction);
    document.addEventListener('click', (e) => {
      if (picker && !picker.hidden && e.target.closest('#origin-picker-back, #origin-picker-locate, #origin-picker-layer, #origin-picker-confirm')) handlePickerAction(e);
    }, true);
    document.addEventListener('touchend', (e) => {
      if (picker && !picker.hidden && e.target.closest('#origin-picker-back, #origin-picker-locate, #origin-picker-layer, #origin-picker-confirm')) handlePickerAction(e);
    }, { capture: true, passive: false });

    searchInput?.addEventListener('input', () => {
      const q = (searchInput.value || '').trim();
      const seq = ++searchSeq;
      clearTimeout(searchInput._timer);
      if (!q) { if (searchResults) searchResults.hidden = true; return; }
      searchInput._timer = setTimeout(async () => {
        if (!settingsActive() || seq !== searchSeq) return;
        try {
          const c = tmap && mapAdapter ? mapAdapter.center(tmap) : null;
          const body = { keyword: q, provider: currentMapProvider() };
          if (c) { body.lat = c.lat; body.lng = c.lng; }
          const data = await api('/api/me/usual-origin/search', { method: 'POST', body });
          if (!settingsActive() || seq !== searchSeq) return;
          const pois = Array.isArray(data.pois) ? data.pois : [];
          if (!searchResults) return;
          searchResults.innerHTML = pois.map((p, i) => `<button type="button" class="origin-poi" data-search-index="${i}"><div class="poi-main"><strong>${esc(p.name||'')}</strong><small>${esc(p.address||'')}</small></div></button>`).join('') || `<p class="origin-empty">${esc(t('settings.originNoSearchResults'))}</p>`;
          searchResults._pois = pois;
          searchResults.hidden = false;
        } catch {}
      }, 350);
    });
    searchResults?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-search-index]');
      if (!btn) return;
      const poi = (searchResults._pois || [])[Number(btn.dataset.searchIndex)];
      if (!poi || !tmap) return;
      if (searchResults) searchResults.hidden = true;
      if (searchInput) searchInput.value = poi.name || '';
      if (Number.isFinite(poi.lat) && Number.isFinite(poi.lng)) {
        locateTo(poi.lat, poi.lng, 17);
        selectedPoi = poi;
      }
    });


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
          await api('/api/me/password', {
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
          const result = await api('/api/me/password-reset', {
            method: 'POST',
            body: { locale: getLocale() },
          });
          if (session !== state.session) return;
          state.user = { ...state.user, pendingResetExpiresAt: result.pendingResetExpiresAt };
          cacheUser(state.user);
          if (!settingsActive()) return;
          toast(t('forgot.sent'));
          renderSettings();
          restoreScrollPosition(scroll);
        } catch (error) {
          if (settingsActive()) toast(error.message, 'error');
        } finally {
          if (resetPasswordButton.isConnected) setBusy(resetPasswordButton, false);
        }
      });
    });

    // 从聊天选项跳过来时，地图选点页直接打开，确认后回到聊天选项列表。
    if (planAddressRequest?.source === 'new' && section === 'origin' && picker) {
      openPicker();
    }
  }

  async function doLogout() {
    const token = state.token;
    const server = state.server;
    clearToken();
    state.authTab = 'login';
    historyDepth = 0;
    history.replaceState(null, '', '#/login');
    render();
    toast(t('logout.toast'));
    if (token && server) {
      try {
        await fetch(`${server}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Local logout still succeeds when offline.
      }
    }
  }

  function deleteCurrentJourney() {
    const journey = state.currentJourney;
    if (!journey) return;
    const current = currentPage();
    showInlineConfirm(
      () => t('journey.deleteConfirm', { name: journey.name }),
      async () => {
        try {
          await api(`/api/journeys/${journey.id}`, { method: 'DELETE' });
          if (!current() || state.currentJourney !== journey) return;
          state.journeys = state.journeys.filter((j) => j.id !== journey.id);
          toast(t('journey.deletedToast'));
          state.currentJourney = null;
          navigate('#/journeys');
        } catch (error) {
          if (current()) toast(error.message, 'error');
        }
      },
    );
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
    if (target.closest('.nav-bar') && navCompact) {
      // 收缩状态下先展开导航条：按钮背景与胶囊同步滑到被点按的按钮，展开后再执行动作。
      const btn = target.closest('[data-action]');
      const navBtn = target.closest('.nav-btn[data-nav-name]');
      const bar = navHost?.querySelector('.nav-bar');
      let done = false;
      const run = () => {
        if (done) return;
        done = true;
        if (bar) bar.removeEventListener('transitionend', onEnd);
        // 延一帧，确保展开后的布局已稳定，再触发按钮动作。
        requestAnimationFrame(() => {
          if (btn && btn.isConnected) btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        });
      };
      const onEnd = (e) => {
        if (e.target !== bar) return;
        if (!['width', 'max-width', 'padding-left', 'padding-right', 'gap'].includes(e.propertyName)) return;
        run();
      };
      if (bar) bar.addEventListener('transitionend', onEnd);
      setTimeout(run, 340);
      setNavCompact(false, navBtn || null);
      if (bar && navBtn) {
        for (const item of bar.querySelectorAll('.nav-btn[data-nav-name]')) {
          item.classList.toggle('is-active', item === navBtn);
        }
      }
      return;
    }
    switch (target.dataset.action) {
      case 'backup-export': {
        if (backupExportInProgress) break;
        const session = state.session;
        backupExportInProgress = true;
        exportBackup()
          .catch((error) => {
            if (session !== state.session) return;
            if (isBackupCancelled(error)) {
              backupStatus(statusText('backup.exportCancelled'), null, 'pending');
              return;
            }
            const message = () => t('backup.exportFailedDetail', { message: backupErrorText(error, 'backup.saveFailed') });
            backupStatus(message, null, 'error');
            toast(message(), 'error');
          })
          .finally(() => { backupExportInProgress = false; });
        break;
      }
      case 'import-review-confirm': {
        if (!pendingImport) break;
        const plan = pendingImport;
        renderImportReview(null);
        commitImport(plan)
          .then(() => { if (plan.session === state.session) toast(t('backup.imported')); })
          .catch((error) => {
            if (plan.session !== state.session) return;
            const message = () => t('backup.importFailedDetail', { message: backupErrorText(error, 'backup.importFailed') });
            backupStatus(message, null, 'error');
            toast(message(), 'error');
          });
        break;
      }
      case 'import-review-cancel':
        renderImportReview(null);
        backupStatus(statusText('backup.importCancelled'));
        break;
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
      case 'database-sort-count':
        databaseSort='count'; drawDatabaseTypes(); break;
      case 'database-sort-size':
        databaseSort='size'; drawDatabaseTypes(); break;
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
        if (draftOverlayOpen) leaveOverlayTo('#/me');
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
      case 'journeys':
        if (draftOverlayOpen) leaveOverlayTo('#/journeys');
        else navigate('#/journeys');
        break;
      case 'memories':
        if (draftOverlayOpen) leaveOverlayTo('#/memories');
        else navigateTab('#/memories');
        break;
      case 'discover':
        if (draftOverlayOpen) leaveOverlayTo('#/discover');
        else navigateTab('#/discover');
        break;
      case 'current-journey':
        // 行程页就是默认页面，和加号浮出草稿时的背景是同一页。
        if (draftOverlayOpen) leaveOverlayTo('#/');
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
        if (draftOverlayOpen) leaveOverlayTo('#/recycle-bin');
        else navigate('#/recycle-bin');
        break;
      case 'recycle-restore': {
        const id = target.dataset.journeyId;
        if (!id) break;
        closeInlineConfirm();
        const current = currentPage();
        (async () => {
          try {
            await api(`/api/journeys/${id}`, { method: 'PUT', body: { __restore: true } });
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
            await api(`/api/journeys/${id}?force=1`, { method: 'DELETE' });
            if (!current()) return;
            state.recycleJourneys = (state.recycleJourneys || []).filter(x=>String(x.id)!==String(id));
            state.journeys = (state.journeys || []).filter(x=>String(x.id)!==String(id));
            toast(t('trip.deletedForeverToast'));
            renderRecycleBin();
          } catch (error) { if (current()) toast(error.message, 'error'); }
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
      case 'plan-tab':
        paintPlanTab(target.dataset.planTab === 'trip' ? 'trip' : 'chat');
        break;
      case 'plan-toggle-split':
        planState.splitPreferred = !planState.splitPreferred;
        planState.splitView = planState.splitPreferred && window.innerWidth >= 700;
        renderNewJourney();
        break;
      case 'plan-edit-title':
        planState.editingTitle = true;
        renderNewJourney();
        document.getElementById('plan-title-input')?.focus();
        break;
      case 'plan-chat-retry':
        retryChatTurn();
        break;
      case 'plan-addr-option': {
        if (planState.busy || !planState.addressPrompt) break;
        const key = target.dataset.option;
        if (key === 'other') {
          requestPlanAddress(planState.addressPrompt, 'frequent', 'other');
          break;
        }
        if (key === 'new') {
          requestPlanAddress(planState.addressPrompt, 'new');
          break;
        }
        const choice = { type: key, address: null, addToFrequent: false };
        if (key === 'frequent') {
          const recent = latestPlanOrigin(planOrigins());
          choice.address = recent ? { ...recent } : null;
        }
        planState.addressChoice = choice;
        renderNewJourney();
        break;
      }
      case 'plan-addr-check': {
        if (!planState.addressChoice) break;
        const input = target.querySelector('input[type="checkbox"]');
        planState.addressChoice.addToFrequent = Boolean(input?.checked);
        break;
      }
      case 'plan-addr-submit':
        submitPlanAddressChoice();
        break;
      case 'plan-time-mode': {
        if (planState.busy || !planState.timePrompt) break;
        // 点击「最早出发 / 最晚出发」输入框时只编辑日期，不切换选项、不重渲染。
        if (event.target.closest('.chat-time-fields') || event.target.tagName === 'INPUT') break;
        syncTimeChoiceFromDom();
        if (!planState.timeChoice) planState.timeChoice = { mode: 'range' };
        planState.timeChoice.mode = target.dataset.option || 'range';
        renderNewJourney();
        break;
      }
      case 'plan-time-submit':
        submitPlanTimeChoice();
        break;
      case 'plan-addr-cancel':
        planAddressRequest = null;
        goBack();
        break;
      case 'plan-save':
        savePlanAsJourney();
        break;
      case 'plan-save-draft':
        savePlanAsDraft();
        break;
      case 'plan-delete-draft':
        if (!planState.draftId) {
          toast(t('plan.noDraft'));
          break;
        }
        {
          const id = planState.draftId;
          const session = state.session;
          removeDraft(id).then((removed) => {
            if (session !== state.session || id !== planState.draftId) return;
            if (!removed) {
              if (currentRouteName === 'new') renderNewJourney();
              return;
            }
            resetPlanState();
            toast(t('plan.draftDeletedToast'));
            if (currentRouteName === 'new') renderNewJourney();
          });
        }
        break;
      case 'plan-draft': {
        const draft = loadDrafts().find((entry) => entry.id === target.dataset.draftId);
        if (!draft) break;
        pendingDraft = draft;
        leaveOverlayTo('#/new');
        break;
      }
      case 'plan-draft-expand': {
        const id = target.dataset.draftId;
        // 再点同一条就收起，点别的就换预览；都只是浮层 UI 状态，不碰浏览器历史。
        expandedDraftId = expandedDraftId === id ? null : id;
        refreshDraftList();
        break;
      }
      case 'plan-draft-delete': {
        expandedDraftId = null;
        removeDraft(target.dataset.draftId);
        break;
      }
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
  app.addEventListener('change', async event => {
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
    if (event.target.id !== 'backup-file' || !event.target.files?.[0]) return;
    const file = event.target.files[0];
    event.target.value = '';
    if (!/\.(rpd|json)$/i.test(file.name)) {
      renderImportReview(null);
      backupStatus(invalidExtensionMessage, null, 'error');
      toast(invalidExtensionMessage(), 'error');
      return;
    }
    if (importPreparing) return;
    const session = state.session;
    importPreparing = true;
    try {
      renderImportReview(null);
      backupStatus(statusText('backup.selectedFileDetail', { file: file.name }));
      const plan = await prepareImport(file);
      if (session !== state.session) return;
      renderImportReview(plan);
      backupStatus(statusText('backup.reviewReady'), 100, 'pending');
    } catch (error) {
      if (session !== state.session) return;
      const message = () => t('backup.importFailedDetail', { message: backupErrorText(error, 'backup.invalidFile') });
      backupStatus(message, null, 'error');
      toast(message(), 'error');
    } finally {
      if (session === state.session) importPreparing = false;
    }
  });

  // Android calls this when the system picker returns a file with a wrong suffix.
  window.__redPandaInvalidImportFile = () => {
    renderImportReview(null);
    backupStatus(invalidExtensionMessage, null, 'error');
    toast(invalidExtensionMessage(), 'error');
  };
  navHost?.addEventListener('click', handleAction);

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

  // 草稿浮层在 #app 之外，列表里的打开 / 展开 / 删除都要能触发动作。
  overlayHost?.addEventListener('click', handleAction);

  function swipePoint(event) {
    if (event.touches && event.touches[0]) return event.touches[0];
    if (event.changedTouches && event.changedTouches[0]) return event.changedTouches[0];
    return event;
  }

  function onSwipeStart(event) {
    if (!draftOverlayOpen) return;
    const swipe = event.target.closest('.draft-swipe');
    if (!swipe) {
      if (openSwipeEl) closeDraftSwipe(openSwipeEl);
      return;
    }
    // 点在已展开的删除按钮上，交给点击处理。
    if (event.target.closest('.draft-swipe-delete')) return;
    if (openSwipeEl && openSwipeEl !== swipe) closeDraftSwipe(openSwipeEl);
    const pt = swipePoint(event);
    swipeTracking = {
      el: swipe,
      startX: pt.clientX,
      startY: pt.clientY,
      dx: 0,
      dy: 0,
      moved: false,
      locked: '', // 'x' | 'y'
      startedOpen: swipe.classList.contains('is-open'),
      reveal: draftSwipeReveal(swipe),
    };
  }

  function onSwipeMove(event) {
    if (!swipeTracking) return;
    const pt = swipePoint(event);
    const dx = pt.clientX - swipeTracking.startX;
    const dy = pt.clientY - swipeTracking.startY;
    swipeTracking.dx = dx;
    swipeTracking.dy = dy;
    if (!swipeTracking.locked) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      swipeTracking.locked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (swipeTracking.locked !== 'x') return;
    swipeTracking.moved = true;
    if (event.cancelable) event.preventDefault();
    const row = draftSwipeRow(swipeTracking.el);
    if (!row) return;
    swipeTracking.el.classList.add('is-swiping');
    const reveal = swipeTracking.reveal ?? draftSwipeReveal(swipeTracking.el);
    const base = swipeTracking.startedOpen ? -reveal : 0;
    let offset = base + dx;
    if (offset > 0) offset = 0;
    if (offset < -reveal) offset = -reveal;
    row.style.transform = `translateX(${offset}px)`;
    const del = draftSwipeDelete(swipeTracking.el);
    if (del) {
      const p = Math.max(0, Math.min(1, -offset / reveal));
      del.style.opacity = String(p);
    }
  }

  function onSwipeEnd() {
    if (!swipeTracking) return;
    const { el, dx, moved, locked, startedOpen, reveal } = swipeTracking;
    const row = draftSwipeRow(el);
    const del = draftSwipeDelete(el);
    el.classList.remove('is-swiping');
    if (row) row.style.transform = '';
    if (del) del.style.opacity = '';
    if (locked === 'x' && moved) {
      const base = startedOpen ? -(reveal ?? DRAFT_SWIPE_MIN_REVEAL) : 0;
      const final = base + dx;
      if (final < -32) openDraftSwipe(el);
      else closeDraftSwipe(el);
      // 吞掉紧随其后的 click，避免把滑动当成展开。
      suppressSwipeClick = true;
      setTimeout(() => {
        suppressSwipeClick = false;
      }, 350);
    } else if (!moved && startedOpen) {
      // 已展开时轻点标题区域：收起滑动，不展开预览。
      closeDraftSwipe(el);
      suppressSwipeClick = true;
      setTimeout(() => {
        suppressSwipeClick = false;
      }, 350);
    }
    swipeTracking = null;
  }

  overlayHost?.addEventListener('touchstart', onSwipeStart, { passive: true });
  overlayHost?.addEventListener('touchmove', onSwipeMove, { passive: false });
  overlayHost?.addEventListener('touchend', onSwipeEnd);
  overlayHost?.addEventListener('touchcancel', onSwipeEnd);
  overlayHost?.addEventListener('mousedown', onSwipeStart);
  document.addEventListener('mousemove', onSwipeMove);
  document.addEventListener('mouseup', onSwipeEnd);

  overlayHost?.addEventListener(
    'click',
    (event) => {
      if (!suppressSwipeClick) return;
      if (event.target.closest('.draft-swipe')) {
        event.preventDefault();
        event.stopPropagation();
        suppressSwipeClick = false;
      }
    },
    true,
  );

  /**
   * 点空白处收起草稿浮层：展开的草稿先收回列表，否则收起整个浮层。
   * 浮层浮在任意页面之上，所以这里监听整个文档。
   */
  document.addEventListener('click', (event) => {
    if (!draftOverlayOpen) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const insideList = path.some((node) => {
      if (!node || node.nodeType !== 1) return false;
      return node.id === 'draft-list' || (typeof node.classList?.contains === 'function' && node.classList.contains('draft-list'));
    }) || Boolean(event.target.closest('.draft-list'));
    const insideLayer = path.some((node) => {
      if (!node || node.nodeType !== 1) return false;
      return node.id === 'draft-layer';
    }) || Boolean(event.target.closest('#draft-layer'));
    if (insideList) {
      if (openSwipeEl && !event.target.closest('.draft-swipe-delete') && !event.target.closest('.draft-swipe.is-open .draft-swipe-delete')) {
        // 点列表内其他地方时收起已展开的滑动删除。
        if (!event.target.closest('.draft-swipe') || event.target.closest('.draft-swipe') !== openSwipeEl) {
          closeDraftSwipe(openSwipeEl);
        }
      }
      return;
    }
    if (event.target.closest('.nav-bar') || event.target.closest('.nav-create')) return;
    if (insideLayer) {
      if (expandedDraftId) {
        collapseExpanded();
        return;
      }
      closeDraftOverlay();
      return;
    }
    if (openSwipeEl) closeDraftSwipe(openSwipeEl);
    if (expandedDraftId) {
      collapseExpanded();
      return;
    }
    closeDraftOverlay();
  });

  // 软键盘或横竖屏改变可用高度时，保持横向分页位置与顶部滑块一致。
  window.addEventListener('resize', () => {
    if (currentRouteName !== 'new') return;
    const pages = document.getElementById('plan-pages');
    if (!pages) return;
    pages.scrollLeft = (planState.tab === 'trip' ? 1 : 0) * pages.clientWidth;
    syncAddressPanelHeight();
  });

  window.__redPandaSystemBack = () => {
    const picker = document.getElementById('origin-picker');
    if (picker && !picker.hidden) {
      if (planAddressRequest) {
        planAddressRequest = null;
        goBack();
      } else {
        picker.hidden = true;
        const results = document.getElementById('origin-picker-search-results');
        if (results) results.hidden = true;
      }
      return true;
    }
    const route = parseRoute();
    if (planAddressRequest && route.name === 'settings') {
      planAddressRequest = null;
      goBack();
      return true;
    }
    // Documents & visas have no in-page back button. Android uses the system
    // back callback; iOS uses its edge-swipe history. On the add/edit sub-pages
    // step back in history, with a hash fallback for directly opened links.
    if (route.name === 'settings' && route.section === 'documents' && (route.detail || []).length) {
      closeOpenDocCountryPickers();
      if (pendingInlineConfirm) { closeInlineConfirm(); return true; }
      if (historyDepth > 0) {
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
      navigateTab(lastTabHash);
      return true;
    }
    if (expandedDraftId) {
      expandedDraftId = null;
      refreshDraftList();
      return true;
    }
    if (draftOverlayOpen) {
      draftOverlayOpen = false;
      expandedDraftId = null;
      resetDraftLabel();
      const veil = document.getElementById('draft-layer');
      if (veil) veil.hidden = true;
      return true;
    }
    if (historyDepth > 0) {
      try { history.back(); } catch {}
      return true;
    }
    return false;
  };

  document.addEventListener('visibilitychange', () => {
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

  window.addEventListener('hashchange', () => {
    closeInlineConfirm();
    render();
  });
  window.addEventListener('resize', () => {
    positionDraftLayer();
    updateNavHeight();
    repositionNavIndicator(false);
    syncScreenFade();
    scheduleNavIndicatorReposition();
    if (currentRouteName === 'new') {
      // 宽屏时按用户偏好显示分屏，窄屏时不分屏；软键盘只改变高度，不能重建页面。
      const nextSplit = planState.splitPreferred && window.innerWidth >= 700;
      if (planState.splitView !== nextSplit) {
        planState.splitView = nextSplit;
        render();
      }
    }
  });

  // 字体加载完成后重新对齐背景框。
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => repositionNavIndicator(false)).catch(() => {});
  }

  /** 浏览器历史回退：只维护子页面深度，浮层状态由 __redPandaSystemBack 处理。 */
  window.addEventListener('popstate', () => {
    closeInlineConfirm();
    if (suppressPopCount > 0) {
      suppressPopCount -= 1;
      if (pendingTabHash) {
        const hash = pendingTabHash;
        pendingTabHash = '';
        historyDepth = 0;
        replaceHash(hash);
        render();
        runPendingTabAfter();
      }
      return;
    }
    // 用户自己按了返回：历史浅了一层。浮层状态由 __redPandaSystemBack 处理。
    if (historyDepth > 0) historyDepth -= 1;
  });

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
      await connection.retry();
    }
  }

  applyTheme();
  applyDocumentLocale();
  init();
})();
