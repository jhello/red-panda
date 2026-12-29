'use strict';

(window.RedPanda = window.RedPanda || {}).createDrafts = function createDrafts({
  overlayHost, navHost, state, updateDraft, t, esc, fmtDate, toast, navigate, navigateTab, isTabHash,
}) {
  let draftOverlayOpen = false;
  let expandedDraftId = null;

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
  function storeDraft(planState, displayTitle) {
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
      displayTitle,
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

  /** 草稿按创建时间排序，最新的紧挨着加号、依次向上排列。 */
  function sortedDrafts() {
    return loadDrafts()
      .slice()
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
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
        <button class="draft-swipe-delete" type="button" data-action="plan-draft-delete" data-draft-id="${esc(draft.id)}">
          ${t('draft.delete')}
        </button>
        <div class="draft-row">
          <button class="draft-open" type="button" data-action="plan-draft-expand" data-draft-id="${esc(draft.id)}">
            ${esc(draftTitle(draft))}
          </button>
        </div>
      </div>`;
  }

  let draftLabelTimer = null;
  let draftLabelActive = false;

  /** Restore create-button label after temporary draft label. */
  function paintCreateLabel() {
    const btn = navHost?.querySelector('.nav-create');
    if (!btn) return;
    if (draftLabelActive) {
      btn.classList.add('is-draft');
      btn.textContent = t('draft.label');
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

  // 草稿浮层只是 UI 状态，系统返回键由 window.__redPandaSystemBack 直接处理，
  // 不需要往浏览器历史里压条目。压条目会让 back()/pushState() 异步打架，
  // 把浮层下面的主页面历史记录弄乱（例如切换预览后主页面莫名跟着切换）。

  // ---- draft swipe-to-delete ---------------------------------------------
  let openSwipeEl = null;
  let swipeTracking = null;
  let suppressSwipeClick = false;
  let swipeTimer = null;
  function suppressNextClick() {
    clearTimeout(swipeTimer);
    suppressSwipeClick = true;
    swipeTimer = setTimeout(() => { suppressSwipeClick = false; }, 350);
  }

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
    document.addEventListener('click', onDocumentClick);
    renderDraftOverlay();
    draftLabelActive = true;
    paintCreateLabel();
  }

  function closeDraftOverlay() {
    clearTimeout(swipeTimer);
    suppressSwipeClick = false;
    draftOverlayOpen = false;
    expandedDraftId = null;
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('mousemove', onSwipeMove);
    document.removeEventListener('mouseup', onSwipeEnd);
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
    closeDraftOverlay();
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
    if (event.type === 'mousedown') {
      document.addEventListener('mousemove', onSwipeMove);
      document.addEventListener('mouseup', onSwipeEnd);
    }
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
      suppressNextClick();
    } else if (!moved && startedOpen) {
      // 已展开时轻点标题区域：收起滑动，不展开预览。
      closeDraftSwipe(el);
      suppressNextClick();
    }
    document.removeEventListener('mousemove', onSwipeMove);
    document.removeEventListener('mouseup', onSwipeEnd);
    swipeTracking = null;
  }

  overlayHost?.addEventListener('touchstart', onSwipeStart, { passive: true });
  overlayHost?.addEventListener('touchmove', onSwipeMove, { passive: false });
  overlayHost?.addEventListener('touchend', onSwipeEnd);
  overlayHost?.addEventListener('touchcancel', onSwipeEnd);
  overlayHost?.addEventListener('mousedown', onSwipeStart);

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
   * 浮层浮在任意页面之上，仅在浮层打开时监听文档点击。
   */
  function onDocumentClick(event) {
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
  }

  return {
    setDrafts(items) { accountDrafts = items; },
    loadDrafts, storeDraft,
    remove: id => writeDraft(id, null),
    paintCreateLabel, renderDraftOverlay, leaveOverlayTo, positionDraftLayer, closeDraftOverlay, collapseExpanded,
    get isOpen() { return draftOverlayOpen; },
    get labelActive() { return draftLabelActive; },
    toggleDraft(id) {
      expandedDraftId = expandedDraftId === id ? null : id;
      refreshDraftList();
    },
    handleBack() {
      if (expandedDraftId) collapseExpanded();
      else if (draftOverlayOpen) closeDraftOverlay();
      else return false;
      return true;
    },
  };
};
