'use strict';

(window.RedPanda = window.RedPanda || {}).createRouter = function createRouter({
  render, closeInlineConfirm,
}) {
  /**
   * 四个主页面（行程 / 回忆 / 发现 / 我）共用同一条历史记录，
   * 子页面（详情、编辑、回忆详情…）在这条记录之上叠一层。
   * 这样在主页面上按返回，系统会直接退出应用，而不是回到上一个标签页。
   */
  let historyDepth = 0;
  let pendingTabHash = '';
  let pendingTabAfter = null;
  let currentRouteName = '';
  // 记下最近的主页面，创建草稿页没有底部导航，返回键要能回到这里。
  let lastTabHash = '#/';
  let suppressPopCount = 0;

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

  window.addEventListener('hashchange', () => {
    closeInlineConfirm();
    render();
  });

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


  function enter(route) {
    currentRouteName = route.name;
    if (TAB_HASH_BY_NAME[route.name] && !route.id) lastTabHash = TAB_HASH_BY_NAME[route.name];
  }

  function reset({ keepHistory = false } = {}) {
    pendingTabHash = '';
    pendingTabAfter = null;
    if (keepHistory) return;
    historyDepth = 0;
    suppressPopCount = 0;
    lastTabHash = '#/';
    currentRouteName = '';
  }

  return {
    parseRoute, navigate, navigateTab, goBack, replaceHash, isTabHash, enter, reset,
    get depth() { return historyDepth; },
    get currentName() { return currentRouteName; },
    get lastTabHash() { return lastTabHash; },
  };
};
