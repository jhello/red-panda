'use strict';

(window.RedPanda = window.RedPanda || {}).createAuth = function createAuth({
  STORAGE, app, toastEl, state, getLocale, t, authLanguageSwitcher, esc, fmtDate, normalizeServer,
  defaultServer, toast, showError, hideError, setBusy, router, parseRoute, navigate, replaceHash,
  remoteApi, pingServer, ensureServer, signIn, cancelLogin, clearToken, render, init, currentPage,
}) {
  function activeForm(form) {
    const current = currentPage();
    return () => form.isConnected && current();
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
      const active = activeForm(form);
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
        if (!active()) return;
        localStorage.setItem(STORAGE.server, server);
        state.server = server;
        toast(t('setup.connectedToast', { name: health.name || t('brand.name'), version: health.version || '' }));
        state.authTab = 'login';
        location.hash = '#/login';
        await init();
      } catch (error) {
        if (!active()) return;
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
      cancelLogin();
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
      const active = activeForm(form);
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
        if (!(await ensureServer()) || !active()) {
          setBusy(button, false);
          return;
        }
        if (current === 'register') {
          const data = await remoteApi('/api/auth/register', {
            method: 'POST',
            auth: false,
            body: { email, password, locale: getLocale() },
          });
          if (!active()) return;
          toast(data.message || t('auth.mailSentToast'));
          navigate(`#/pending?email=${encodeURIComponent(data.email || email)}`);
          return;
        }
        const data = await remoteApi('/api/auth/login', {
          method: 'POST',
          auth: false,
          body: { email, password, locale: getLocale() },
        });
        if (!active() || !(await signIn(data, form))) return;
        if (!toastEl?.classList.contains('show')) toast(t('auth.welcome'));
        // 登录后回到默认的行程页，并且不留下多余的历史记录。
        router.reset();
        history.replaceState(null, '', '#/');
        render();
      } catch (error) {
        if (error.code === 'session_changed' || !active()) return;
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
      const active = activeForm(form);
      hideError('pending-error');
      const ok = document.getElementById('pending-ok');
      ok.hidden = true;
      const target = form.email.value.trim();
      if (!target) return showError('pending-error', t('auth.errEmail'));
      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, t('pending.sending'));
      try {
        if (!(await ensureServer()) || !active()) { setBusy(button, false); return; }
        const data = await remoteApi('/api/auth/resend-verification', {
          method: 'POST',
          auth: false,
          body: { email: target, locale: getLocale() },
        });
        if (!active()) return;
        ok.textContent = data.message || t('auth.mailSentToast');
        ok.hidden = false;
      } catch (error) {
        if (!active()) return;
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
      const active = activeForm(form);
      const email = form.email.value.trim();
      if (!email) return showError('forgot-error', t('auth.errEmail'));
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showError('forgot-error', t('auth.errEmailInvalid'));
      setBusy(submitButton, true, t('forgot.sending'));
      errorBox.hidden = true;
      try {
        if (!(await ensureServer()) || !active()) return;
        const data = await remoteApi('/api/auth/forgot-password', {
          method: 'POST',
          auth: false,
          body: { email, locale: getLocale() },
        });
        if (!active()) return;
        if (data.status === 'not_registered') {
          clearFeedback();
          registerRow.hidden = false;
          showError('forgot-error', t('forgot.notRegistered'));
          return;
        }
        showResult(data);
      } catch (error) {
        if (!active()) return;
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
      const active = activeForm(form);
      hideError('reset-error');
      const password = form.password.value;
      if (password.length < 8) return showError('reset-error', t('auth.errPasswordLength'));
      if (password !== form.confirm.value) return showError('reset-error', t('auth.errConfirm'));
      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, t('busy.saving'));
      try {
        await remoteApi('/api/auth/reset-password', {
          method: 'POST',
          auth: false,
          body: { token, password },
        });
        if (!active()) return;
        clearToken();
        toast(t('reset.savedToast'));
        navigate('#/login?reset=1');
      } catch (error) {
        if (!active()) return;
        showError('reset-error', error.message);
        setBusy(button, false);
      }
    });
  }

  return {
    renderSetup, renderAuth, renderPending, renderForgot, renderResetPassword,
  };
};
