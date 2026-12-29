'use strict';

(window.RedPanda = window.RedPanda || {}).createRemoteApi = function createRemoteApi({
  state, ApiError, getLocale, t, toast, render, checkSession, clearToken, syncSession,
}) {
  const { I18N, resolveKey } = window.RedPandaI18n;
  const remotePaths = new Set([
    '/api/me', '/api/me/email', '/api/me/password', '/api/me/password-reset',
    '/api/auth/register', '/api/auth/login', '/api/auth/resend-verification',
    '/api/auth/forgot-password', '/api/auth/reset-password',
    '/api/ai/chat', '/api/ai/journey-plan', '/api/ai/journey-description', '/api/ai/memory-recap',
    '/api/map/config', '/api/me/usual-origin/nearby', '/api/me/usual-origin/reverse',
    '/api/me/usual-origin/search',
  ]);

  let lastNetworkToast = 0;

  function localizedApiError(data, status) {
    const code = data?.code;
    if (code) {
      const translated = resolveKey(I18N[getLocale()] || I18N.zh, `api.${code}`);
      if (translated !== undefined) return translated;
    }
    return data?.error || t('api.requestFailed', { status });
  }

  async function remoteApi(path, options = {}) {
    const session = state.session;
    const { method = 'GET', body, auth = true, timeout = 30000, raw = false, contentType = '' } = options;
    const pathname = path.split('?')[0];
    // Reject local or unknown paths before touching the network, even when
    // the caller passes a method that the local repository does not support.
    if (!remotePaths.has(pathname)) throw new ApiError(t('api.not_found'), 405, 'method_not_allowed');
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
        const signedOut = state.session;
        state.authTab = 'login';
        if (state.ready) toast(t('api.sessionExpired'), 'error');
        setTimeout(() => {
          if (state.ready && !state.token && signedOut === state.session) render();
        }, 0);
      }
      throw new ApiError(localizedApiError(data, response.status), response.status, data?.code);
    }
    return data ?? {};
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
    if (state.online === true && connection.online === null) return true;
    if (state.online === false) { toast(t('offline.error'), 'error'); scheduleReconnect(); return false; }
    const session = state.session;
    const alive = await connection.ensure(timeout);
    if (session !== state.session) return false;
    state.online = connection.online;
    if (!alive) { toast(t('offline.error'), 'error'); scheduleReconnect(); return false; }
    return true;
  }


  // The session has already ended locally. A late server response must not
  // update the next account's connection state or invalidate its token.
  async function logoutRemote(server, token) {
    try {
      await RedPandaConnection.fetchWithTimeout(fetch, `${server}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }, 8000);
    } catch {
      // Local logout still succeeds when offline.
    }
  }

  return {
    remoteApi, pingServer, ensureServer, connection, setOnline, logoutRemote,
    resetNetworkToast() { lastNetworkToast = 0; },
  };
};
