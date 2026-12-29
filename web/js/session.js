'use strict';

(window.RedPanda ||= {}).createSession = function createSession({
  state, STORAGE, ApiError, app, navHost, t, toast, router, render, renderSettings,
  remoteApi, logoutRemote, resetNetworkToast, localRepository, resetAccountViews, setDrafts,
}) {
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
  function resetAccountState({ keepHistory = false } = {}) {
    state.session += 1;
    state.journeys = [];
    state.currentJourney = null;
    state.currentJourneyId = null;
    state.memoryJourneyId = null;
    state.tripAnchorId = null;
    state.recycleJourneys = [];
    router.reset({ keepHistory });
    resetNetworkToast();
    localRepository.clearMediaObjectUrls();
    setDrafts([]);
    resetAccountViews();
  }

  function checkSession(session) {
    if (session !== state.session) throw new ApiError(t('api.sessionExpired'), 0, 'session_changed');
  }

  async function hydrateAccount(user) {
    const changed = window.RedPandaStorage.localDbNameForUser(user) !== localRepository.localDbName();
    if (changed) {
      // A background refresh changes the owner, but keeps the current URL
      // and browser history. Only explicit sign-out starts a fresh stack.
      resetAccountState({ keepHistory: Boolean(state.user) });
      cacheUser(null);
      // A background /me refresh can replace the account while a private
      // form is still on screen. Detach it before reading the new database.
      app.replaceChildren();
      navHost?.replaceChildren();
    }
    const session = state.session;
    if (changed || !state.user) state.user = user;
    // A full profile store must not hide readable drafts or prevent login.
    const [profile, drafts] = await Promise.allSettled([localRepository.hydrateClientProfile(user), localRepository.readDrafts()]);
    checkSession(session);
    if (drafts.status === 'fulfilled') setDrafts(drafts.value);
    if (drafts.status === 'rejected' || profile.status === 'rejected') toast(t('api.localLoadFailed'), 'error');
    return profile.status === 'fulfilled' ? profile.value : { ...state.user, ...user };
  }

  let pendingLogin = null;

  function clearToken() {
    pendingLogin = null;
    resetAccountState();
    state.token = '';
    state.user = null;
    localStorage.removeItem(STORAGE.token);
    localStorage.removeItem(STORAGE.user);
  }

  function cancelLogin() {
    if (pendingLogin === state.session) clearToken();
  }

  async function signIn({ user, token }, form) {
    // Bind IndexedDB to this owner, but don't publish the token until the
    // profile and drafts are ready and this login form still owns the page.
    clearToken();
    const session = state.session;
    pendingLogin = session;
    state.user = user;
    const hash = location.hash;
    const profile = await hydrateAccount(user);
    checkSession(session);
    if (!form.isConnected || hash !== location.hash) {
      cancelLogin();
      return false;
    }
    pendingLogin = null;
    state.user = profile;
    state.token = token;
    try {
      localStorage.setItem(STORAGE.token, token);
      cacheUser(profile);
    } catch {
      toast(t('api.localWriteFailed'), 'error');
    }
    return true;
  }

  /** Pull the account state from the server. Safe to call while offline. */
  async function syncSession() {
    if (!state.server || !state.token) return;
    try {
      await refreshAccountSettings({ renderPage: true });
    } catch {
      // remoteApi() handles connection failures and expiration. Keep local data
      // available when the server cannot refresh the account.
    }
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
    const { user: serverUser } = await remoteApi('/api/me', { timeout: refresh.renderPage ? 8000 : 30000 });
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
    const route = router.parseRoute();
    const picker = route.name === 'settings' && route.section === 'origin' && document.getElementById('origin-picker');
    const selecting = picker && !picker.hidden && picker._session === state.session;
    if (switched || (refresh.renderPage && !selecting)) render();
    else if (changed && route.name === 'settings' && route.section === 'account-security') renderSettings({ refreshProfile: false });
    if (refresh.notify) toast(changed ? t('account.updated') : t('account.upToDate'));
    return changed;
  }

  async function doLogout() {
    const token = state.token;
    const server = state.server;
    clearToken();
    state.authTab = 'login';
    history.replaceState(null, '', '#/login');
    render();
    toast(t('logout.toast'));
    if (token && server) await logoutRemote(server, token);
  }

  return {
    readCachedUser, cacheUser, checkSession, hydrateAccount, clearToken, signIn, cancelLogin,
    syncSession, refreshAccountSettings, doLogout,
  };
};
