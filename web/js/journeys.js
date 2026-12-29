'use strict';

(window.RedPanda = window.RedPanda || {}).createJourneys = function createJourneys({
  app, state, localRepository, getLocale, t, esc, fmtDate, fmtDay, parseDayLocal, fmtDateTimeSetting,
  toast, showError, hideError, setBusy, parseRoute, navigate, remoteApi, ensureServer, renderInlineConfirm,
  showInlineConfirm, topbar, syncScreenFade, originLabel, bindNavScrollBehavior, currentPage,
}) {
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
    if (journey.plan?.returnDateRange?.uncertain) return null;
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
    // An older open-ended trip must not hide a trip scheduled for today.
    let open = null;
    for (const journey of list) {
      if (!isJourneyOngoing(journey, now)) continue;
      if (!journey.plan?.returnDateRange?.uncertain) return { journey, status: 'ongoing' };
      if (!open || journeyStartMs(journey) > journeyStartMs(open)) open = journey;
    }
    return { journey: open, status: open ? 'ongoing' : '' };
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

  let stageCleanup = null;
  function disposeTripStage() {
    stageCleanup?.();
    stageCleanup = null;
    document.body.classList.remove('trip-menu-open');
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
    if (stageCleanup && existing && existing.dataset.sig === sig && existing.dataset.dragging !== '1') {
      return; // no visual change
    }
    disposeTripStage();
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
    const cancelHold = bindTripDeleteHold(displayAnchor);
    const cancelGesture = bindTripStageGesture({ anchor: displayAnchor, past, future, mode, isCurrent });
    const release = () => {
      cancelHold?.();
      cancelGesture?.();
    };
    stageCleanup = release;
    if (preserveScroll) {
      const side = document.getElementById('trip-side-current');
      if (side) side.scrollTop = prevScroll;
    }

    // refresh from storage (only once per render)
    const current = currentPage();
    localRepository.listJourneys()
      .then(({ journeys: fresh }) => {
        if (!current() || stageCleanup !== release) return;
        const route = parseRoute();
        if (route.name !== 'home' && route.name !== 'trip') return;
        if (route.name === 'trip' && String(route.id ?? '') !== String(displayAnchor?.id ?? '')) return;
        if (route.name === 'home' && mode !== 'current') return;
        const stage = document.getElementById('trip-stage');
        if (!stage || stage.dataset.dragging === '1' || stage.classList.contains('menu-mode')) return;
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
      .catch(() => { /* Keep the last available journey while local storage is unavailable. */ });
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
        await localRepository.deleteJourney(journey.id);
        if (!btn.isConnected || session !== state.session) return;
        state.journeys = (state.journeys || []).map((j) => String(j.id) === String(journey.id) ? { ...j, deleted_at: new Date().toISOString() } : j);
        if (String(state.tripAnchorId) === String(journey.id)) state.tripAnchorId = null;
        toast(t('trip.deletedToast'));
        renderTripStage({ anchorId: null, mode: 'current' });
        bindNavScrollBehavior();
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
    return cleanup;
  }

  function bindTripStageGesture({ anchor, past, future, mode, isCurrent }) {
    const stage = document.getElementById('trip-stage');
    const viewport = document.getElementById('trip-viewport');
    const track = document.getElementById('trip-track');
    if (!stage || !viewport || !track) return;

    let switchTimer = null;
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
        // Adjacent cards on the home tab must also allow a swipe back.
        // The menu and delete gesture remain exclusive to the current card.
        const canStartPull = (isCurrent || parseRoute().name === 'home') &&
          (gest.startedAtTop || atTopNow) && dy > 6 && ady >= adx;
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
            clearTimeout(switchTimer);
            switchTimer = setTimeout(() => {
              if (!current() || !stage.isConnected) return;
              state.tripAnchorId = String(next.id);
              const nextMode = isJourneyOngoing(next) ? 'current' : isJourneyFuture(next) ? 'future' : 'past';
              renderTripStage({ anchorId: next.id, mode: nextMode });
              bindNavScrollBehavior();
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
    return () => {
      clearTimeout(switchTimer);
      cancelMomentumScroll();
    };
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
      const data = await remoteApi('/api/ai/journey-description', {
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

  async function loadJourneyById(id) {
    if (id == null || id === '') return pickTrip(state.journeys.filter((j) => !j.deleted_at)).journey;
    try {
      const { journey } = await localRepository.getJourney(id);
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
        await localRepository.updateJourney(journey.id, { description: val });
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
    const list = document.getElementById('recycle-list');
    try {
      const { journeys } = await localRepository.listJourneys({ onlyDeleted: true });
      if (!current() || !list?.isConnected) return;
      state.recycleJourneys = journeys;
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
      if (!current() || !list?.isConnected) return;
      list.innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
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

    const list = document.getElementById('journey-list');
    const summary = document.getElementById('journey-summary');
    localRepository.listJourneys()
      .then(({ journeys }) => {
        if (!current() || !list?.isConnected) return;
        state.journeys = journeys;
        if (summary) summary.textContent = t(journeys.length === 1 ? 'journeys.countOne' : 'journeys.count', { n: journeys.length });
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
        if (!current() || !list?.isConnected) return;
        if (summary) summary.textContent = t('journeys.loadFailed');
        list.innerHTML = `
            <div class="empty">
              <p>${esc(error.message)}</p>
              <button class="btn ghost" data-action="retry-journeys">${t('common.retry')}</button>
            </div>`;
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
    return localRepository.getJourney(id)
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
              <button class="btn ghost" type="button" data-action="cancel-edit">${t('common.cancel')}</button>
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
        const { journey: updated } = await localRepository.updateJourney(journey.id, {
          name, description: descInput.value.trim(),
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

  function deleteCurrentJourney() {
    const journey = state.currentJourney;
    if (!journey) return;
    const current = currentPage();
    showInlineConfirm(
      () => t('journey.deleteConfirm', { name: journey.name }),
      async () => {
        try {
          await localRepository.deleteJourney(journey.id);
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

  return {
    journeyRange, selectedTimeText, journeyDestinations, isJourneyOngoing, isJourneyFuture,
    renderTrip, disposeTripStage, renderTripStage, renderBorderCheck, renderTripLuggage,
    renderTripShare, renderTripNotes, renderRecycleBin, renderJourneys, renderJourneyDetail,
    renderJourneyView, renderJourneyEdit, deleteCurrentJourney,
    isJourneyPast, sortJourneysByStart,
  };
};
