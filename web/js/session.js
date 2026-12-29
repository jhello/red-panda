'use strict';

(window.RedPanda = window.RedPanda || {}).createSession = function createSession({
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
    try {
      // A different tab can replace the login before its storage event
      // reaches this page. Never pair that login with our cached profile.
      if (!state.token || localStorage.getItem(STORAGE.token) !== state.token) return;
      if (user) localStorage.setItem(STORAGE.user, JSON.stringify(user));
      else localStorage.removeItem(STORAGE.user);
    } catch {
      // Private mode or a full quota should not break login.
    }
  }

  let importedProfileRevision = 0;

  // The import already committed. Apply only local fields, without another
  // profile write or a change to the active account or device preferences.
  function applyImportedProfile(profile) {
    if (!state.user || profile?.id !== 'profile') return;
    importedProfileRevision++;
    state.user = { ...state.user, ...localRepository.profileFields(profile) };
    cacheUser(state.user);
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
    localRepository.clearMemoryOverview?.();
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
    const revision = importedProfileRevision;
    if (changed || !state.user) state.user = user;
    // A full profile store must not hide readable drafts or prevent login.
    const [profile, drafts] = await Promise.allSettled([localRepository.hydrateClientProfile(user), localRepository.readDrafts()]);
    checkSession(session);
    if (drafts.status === 'fulfilled') setDrafts(drafts.value);
    if (drafts.status === 'rejected' || profile.status === 'rejected') toast(t('api.localLoadFailed'), 'error');
    const hydrated = profile.status === 'fulfilled' ? profile.value : { ...state.user, ...user };
    // The profile read may have finished before an import while drafts
    // were still loading. Keep any newer edits along with the imported fields.
    if (revision !== importedProfileRevision) {
      return { ...hydrated, displayName: state.user.displayName, usualOrigin: state.user.usualOrigin };
    }
    return hydrated;
  }

  let pendingLogin = null;

  function clearToken() {
    const token = state.token;
    pendingLogin = null;
    resetAccountState();
    state.token = '';
    state.user = null;
    if (token && localStorage.getItem(STORAGE.token) === token) {
      localStorage.removeItem(STORAGE.token);
      localStorage.removeItem(STORAGE.user);
    }
  }

  window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage || (event.key !== STORAGE.token && event.key !== null)) return;
    if (!state.token || localStorage.getItem(STORAGE.token) === state.token) return;
    // Discard the old view and pending work. Only an explicit login or
    // reload should open the other account's private data in this tab.
    clearToken();
    state.authTab = 'login';
    history.replaceState(null, '', '#/login');
    render();
  });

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
      // If the profile write runs out of space, leave no previous owner.
      localStorage.removeItem(STORAGE.user);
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
  let syncedSession = -1;
  function hasSyncedSession(session = state.session) {
    return syncedSession === session;
  }

  function hasActiveEdit(route) {
    const picker = route.name === 'settings' && route.section === 'origin' && document.getElementById('origin-picker');
    if (picker && !picker.hidden && picker._session === state.session) return true;
    if (route.name === 'new' || route.name === 'notes') return true;
    if (route.name === 'journey' && route.query.edit === '1') return true;
    if (route.name === 'memories' && route.id) return true;
    if (route.name === 'settings' && route.section === 'documents' && ['new', 'edit'].includes(route.detail?.[0])) return true;
    const forms = app.querySelectorAll('#email-form, #password-form, #me-name-form');
    for (const form of forms) {
      for (const field of form.querySelectorAll('input, textarea')) {
        if (field.type === 'file' ? field.files?.length : String(field.value || '').trim()) return true;
      }
    }
    return false;
  }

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
    syncedSession = refresh.session;
    const changed = switched || ['email', 'pendingEmail', 'pendingEmailExpiresAt', 'pendingResetExpiresAt', 'displayName'].some((key) => (previous[key] || null) !== (user[key] || null));
    state.user = user;
    cacheUser(user);
    const route = router.parseRoute();
    const editing = hasActiveEdit(route);
    if (switched || (refresh.renderPage && !editing)) render();
    else if (changed && route.name === 'settings' && route.section === 'account-security' && !editing) renderSettings({ refreshProfile: false });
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
    readCachedUser, cacheUser, applyImportedProfile, checkSession, hydrateAccount, clearToken, signIn, cancelLogin,
    syncSession, refreshAccountSettings, hasSyncedSession, doLogout,
  };
};
