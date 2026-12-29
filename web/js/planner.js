'use strict';

(window.RedPanda = window.RedPanda || {}).createPlanner = function createPlanner({
  app, state, ApiError, I18N, formatRegionDate, localRepository, getLocale, t, getRegionPrefs,
  esc, fmtDay, fmtDateTimeSetting, toast, setBusy, router, navigate, goBack, remoteApi, ensureServer,
  cacheUser, selectedTimeText, drafts, originLabel, renderNavBar, currentPage,
}) {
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
    revision: 0,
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
  let restorePlanFrame = null;
  let chatScrollFrame = null;
  function disposePlanView() {
    clearTimeout(planScrollSettleTimer);
    cancelAnimationFrame(restorePlanFrame);
    cancelAnimationFrame(chatScrollFrame);
    planScrollSettleTimer = restorePlanFrame = chatScrollFrame = null;
  }

  // The user message is already saved. A refresh of the same route keeps the
  // pending turn, but leaving the planner ends it even if both requests return.
  function leave() {
    if (!planState.busy) return;
    planState.turn += 1;
    planState.busy = false;
  }
  let savingPlan = null;

  /** Full-screen painting behind the plan page, in the same order as the suggestions. */
  const PLAN_BACKGROUNDS = ['paintings/athens.jpg', 'paintings/louvre.jpg', 'paintings/neuschwanstein.jpg'];
  const PLAN_BACKGROUNDS_WIDE = ['paintings/athens-wide.png', 'paintings/louvre-wide.png', 'paintings/neuschwanstein-wide.png'];

  function resetPlanState() {
    savingPlan = null;
    planStateSnapshot = null;
    planAddressRequest = null;
    planState.turn += 1;
    planState.revision += 1;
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

  let pendingDraft = null;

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

  const { originAddress } = window.RedPandaStorage;

  function planOrigins() {
    return Array.isArray(state.user?.usualOrigin) ? state.user.usualOrigin : [];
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
    return originAddress(list[list.length - 1]) || null;
  }

  async function savePlanOrigins(origins, expectedOrigins) {
    const session = state.session;
    const result = await localRepository.saveOrigins(origins, expectedOrigins);
    if (session !== state.session) return;
    state.user.usualOrigin = result.usualOrigin || origins;
    cacheUser(state.user);
  }

  async function recordPlanOrigin(address, addToFrequent) {
    const previous = planOrigins();
    const origins = [...previous];
    const stamp = new Date().toISOString();
    const idx = origins.findIndex((item) => samePlanAddress(originAddress(item), address));
    if (idx >= 0) {
      // Picking a legacy string should not rewrite its backup representation.
      if (typeof origins[idx] === 'string') return;
      origins[idx] = { ...origins[idx], lastUsedAt: stamp };
    } else if (addToFrequent) {
      origins.push({ ...address, lastUsedAt: stamp });
    } else {
      return;
    }
    const current = currentPage();
    try { await savePlanOrigins(origins, previous); } catch (err) {
      // Preserve the user's plan choice even when the saved list changed.
      if (current() && err.code === 'record_changed') toast(err.message, 'error');
    }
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
    planState.revision += 1;

    if (address && !same) {
      await recordPlanOrigin(address, choice.type === 'new' && choice.addToFrequent);
      if (session !== state.session || turn !== planState.turn || choice !== planState.addressChoice ||
          router.parseRoute().name !== 'new') return;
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
    planState.revision += 1;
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

  function storeDraft() {
    return drafts.storeDraft(planState, planTitle());
  }

  async function removeDraft(id) {
    if (!id) return true;
    // Invalidate the turn before starting the delete transaction. A reply
    // arriving while it commits must not queue a new autosave afterwards.
    if (id === planState.draftId) {
      planState.turn += 1;
      planState.busy = false;
    }
    const removed = await drafts.remove(id);
    if (removed && planStateSnapshot?.draftId === id) {
      planStateSnapshot = null;
      planAddressRequest = null;
    }
    return removed;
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
    disposePlanView();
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
        if (!time && /^\d{4}-\d{2}-\d{2}$/.test(day || '')) return fmtDay(day);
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
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { kind: 'single', value: fmtDay(raw) };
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

    // 重新渲染会重建滚动容器：先记下表格的滚动位置，渲染后恢复，避免点击控件把表格带回顶端。
    const prevTripScroll = document.querySelector('.plan-trip-scroll')?.scrollTop || 0;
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

    // 恢复表格滚动（分页左右位置在 paintPlanTab 里恢复）；两部分互不影响。
    restorePlanFrame = requestAnimationFrame(() => {
      const trip = document.querySelector('.plan-trip-scroll');
      if (trip) trip.scrollTop = prevTripScroll;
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
      planState.revision += 1;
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
    cancelAnimationFrame(chatScrollFrame);
    chatScrollFrame = requestAnimationFrame(() => {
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
    const current = () => session === state.session && turn === planState.turn && router.parseRoute().name === 'new';
    // AI needs the server; check first so the bubbles do not spin for 90s.
    if (!(await ensureServer())) {
      if (current()) finishChatTurn({ error: t('offline.error') }, turn);
      return;
    }

    if (!current()) return;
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
      remoteApi('/api/ai/chat', {
        method: 'POST',
        body: { system: planChatSystem(), messages: history, locale: getLocale() },
        timeout: 90000,
      }),
      remoteApi('/api/ai/journey-plan', {
        method: 'POST',
        body: { prompt: planPrompt, locale: getLocale() },
        timeout: 90000,
      }),
    ]);

    if (!current()) return;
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
    if (router.currentName === 'new') renderNewJourney();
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
    const revision = planState.revision;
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
      const { journey } = await localRepository.createJourney({
        name,
        description: description || planState.text,
        plan,
      });
      if (session !== state.session) return;
      if (draftId === planState.draftId && (turn !== planState.turn || title !== planState.title || revision !== planState.revision)) {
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


  function reset() {
    resetPlanState();
    planStateSnapshot = null;
    planAddressRequest = null;
    pendingDraft = null;
  }

  function cancelPlanAddressPick() {
    if (!planAddressRequest) return false;
    planAddressRequest = null;
    goBack();
    return true;
  }

  function leaveOriginRoute(route) {
    if (!planAddressRequest) return;
    if (route.name === 'settings' && route.section === 'origin') return;
    planAddressRequest = null;
    if (route.name !== 'new') planStateSnapshot = null;
  }

  function enter() {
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
    } else if (router.currentName !== 'new') {
      resetPlanState();
    }
  }

  function resize() {
    const pages = document.getElementById('plan-pages');
    if (pages) pages.scrollLeft = (planState.tab === 'trip' ? 1 : 0) * pages.clientWidth;
    syncAddressPanelHeight();
    // 宽屏时按用户偏好显示分屏，软键盘只改变高度时不重建页面。
    const nextSplit = planState.splitPreferred && window.innerWidth >= 700;
    if (planState.splitView === nextSplit) return false;
    planState.splitView = nextSplit;
    return true;
  }

  function handleAction(target, event) {
    switch (target.dataset.action) {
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
        cancelPlanAddressPick();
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
              if (router.currentName === 'new') renderNewJourney();
              return;
            }
            resetPlanState();
            toast(t('plan.draftDeletedToast'));
            if (router.currentName === 'new') renderNewJourney();
          });
        }
        break;
      case 'plan-draft': {
        const draft = drafts.loadDrafts().find((entry) => entry.id === target.dataset.draftId);
        if (!draft) break;
        planStateSnapshot = null;
        planAddressRequest = null;
        pendingDraft = draft;
        drafts.leaveOverlayTo('#/new');
        break;
      }
      case 'plan-draft-expand': {
        const id = target.dataset.draftId;
        // 再点同一条就收起，点别的就换预览；都只是浮层 UI 状态，不碰浏览器历史。
        drafts.toggleDraft(id);
        break;
      }
      case 'plan-draft-delete': {
        drafts.collapseExpanded();
        removeDraft(target.dataset.draftId);
        break;
      }
    }
  }

  return {
    enter, leave, leaveOriginRoute, reset, resize, handleAction, disposePlanView, renderNewJourney, paintPlanTab,
    planState, resetPlanState, requestPlanAddress, cancelPlanAddressPick, applyPlanAddressPick,
    get addressRequest() { return planAddressRequest; },
    get snapshot() { return planStateSnapshot; },
    storeDraft, finishChatTurn, submitPlanAddressChoice, savePlanAsJourney, savePlanAsDraft,
    startTimeFlow, submitPlanTimeChoice, askTime,
  };
};
