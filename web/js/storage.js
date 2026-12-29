(function (root) {
  'use strict';

  const LOCAL_DB = 'red-panda-local-v1';
  const OVERVIEW_REVISION = 'red-panda.memory-revision';

  function localDbNameForUser(user) {
    const owner = user?.id
      ? `u${user.id}`
      : user?.email
        ? `e${String(user.email).toLowerCase()}`
        : 'guest';
    return `${LOCAL_DB}-${owner.replace(/[^a-z0-9._-]+/gi, '_')}`;
  }

  /** Keep only the address fields the plan UI actually uses. */
  function normalizePlanAddress(value) {
    if (!value || typeof value !== 'object') return null;
    const address = {
      name: String(value.name ?? '').trim().slice(0, 120),
      address: String(value.address ?? '').trim().slice(0, 300),
      lat: Number.isFinite(value.lat) ? value.lat : null,
      lng: Number.isFinite(value.lng) ? value.lng : null,
      province: String(value.province ?? '').slice(0, 80),
      city: String(value.city ?? '').slice(0, 80),
      district: String(value.district ?? '').slice(0, 80),
    };
    return address.name || address.address ? address : null;
  }

  function normalizeRange(range, time, dates) {
    if (!range || typeof range !== 'object') return null;
    if (range.uncertain === true) return { uncertain: true };
    if (time && range.allDay === true) return { allDay: true };
    const { start, end = start } = range;
    const valid = (v) => {
      if (typeof v !== 'string') return false;
      if (time) return /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v))
        && new Date(v).toISOString().slice(0, 10) === v;
    };
    if (!valid(start) || !valid(end)) return null;
    if (end < start && (!time || (dates?.start && dates.start === dates.end))) return null;
    return { start, end };
  }

  // A date range spans local calendar days. Keep "unknown" distinct from
  // an unanswered question, which may still have a legacy/AI value.
  function planBoundary(dates, times, fallback, edge) {
    if (!dates && !times) return fallback;
    if (dates?.uncertain) return '';
    const day = dates?.[edge] || fallback.slice(0, 10);
    if (!day) return '';
    if (times?.uncertain) return day;
    const time = times?.allDay ? (edge === 'start' ? '00:00' : '23:59')
      : times?.[edge] || fallback.slice(11, 16);
    return time ? `${day}T${time}` : day;
  }

  function normalizeLocalPlan(value) {
    if (!value || typeof value !== 'object') return null;
    const rawItems = Array.isArray(value.items) ? value.items : Array.isArray(value) ? value : [];
    const items = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const destination = String(raw.destination ?? '').trim();
      if (!destination) continue;
      items.push({
        destination: destination.slice(0, 80),
        departTime: String(raw.departTime ?? '').trim().slice(0, 16),
        returnTime: String(raw.returnTime ?? '').trim().slice(0, 16),
      });
    }
    const departAddress = normalizePlanAddress(value.departAddress);
    const returnAddress = normalizePlanAddress(value.returnAddress);
    const departDateRange = normalizeRange(value.departDateRange, false);
    const returnDateRange = normalizeRange(value.returnDateRange, false);
    const departTimeRange = normalizeRange(value.departTimeRange, true, departDateRange);
    const returnTimeRange = normalizeRange(value.returnTimeRange, true, returnDateRange);
    if (!items.length && !departAddress && !returnAddress
        && !departDateRange && !returnDateRange && !departTimeRange && !returnTimeRange) return null;
    const departs = items.map((item) => item.departTime).filter(Boolean).sort();
    const returns = items.map((item) => item.returnTime).filter(Boolean).sort();
    return {
      items,
      departTime: planBoundary(departDateRange, departTimeRange, departs[0] || '', 'start'),
      returnTime: planBoundary(returnDateRange, returnTimeRange, returns[returns.length - 1] || '', 'end'),
      departDateRange, departTimeRange, returnDateRange, returnTimeRange,
      departAddress,
      returnAddress,
    };
  }

  function makeId() {
    return Date.now() * 1000 + Math.floor(Math.random() * 1000);
  }

  /**
   * A nickname is only trusted when the user explicitly saved it. Old device-wide
   * profiles can contain a display name from a previous account; treating that as
   * authoritative would make the current account show somebody else's nickname.
   */
  function resolveDisplayName(saved, user, fallback = '') {
    const custom = saved?.displayNameCustom === true && String(saved.displayName || '').trim();
    if (custom) return { displayName: custom, custom: true };
    return {
      displayName: String(user?.email || '').split('@')[0] || fallback,
      custom: false,
    };
  }

  // Legacy backups can contain plain address strings. Convert each value
  // only for display or selection, leaving untouched list entries as stored.
  function originAddress(value) {
    return typeof value === 'string' ? { name: value } : value;
  }

  function buildLocalJourney(body, base = {}, options = {}) {
    const keepPlan = body.plan === undefined;
    const plan = keepPlan ? (base.plan || null) : normalizeLocalPlan(body.plan);
    const now = options.now || new Date().toISOString();
    return {
      ...base,
      id: base.id ?? (options.id ?? makeId()),
      name: body.name ?? base.name ?? '',
      description: body.description ?? base.description ?? '',
      plan,
      depart_time: (keepPlan ? base.depart_time : null) ?? plan?.departTime ?? '',
      return_time: (keepPlan ? base.return_time : null) ?? plan?.returnTime ?? '',
      created_at: base.created_at || now,
      updated_at: now,
    };
  }

  /**
   * All personal travel content lives in IndexedDB so Web, Android WebView and
   * future browser shells share one portable storage format. Each account gets
   * its own database so two people sharing a device never see each other's trips.
   */
  const REGION_FIELDS = ['dateFormat', 'timeFormat', 'currency', 'groupSeparator', 'decimalSeparator'];

  function createLocalStorage({ getUser, getSession, getLocale, applySavedLocale, applySavedRegion, t, ApiError }) {
    const localDbCache = new Map();
    const mediaObjectUrls = new Map();
    let overviewCache = null;
    let overviewChannel = null;

    function clearMemoryOverview() {
      overviewCache = null;
      overviewChannel?.close();
      overviewChannel = null;
    }

    function overviewUpdates() {
      if (!overviewChannel) {
        overviewChannel = new BroadcastChannel(OVERVIEW_REVISION);
        overviewChannel.onmessage = clearMemoryOverview;
      }
      return overviewChannel;
    }

    // Only an opaque, origin-wide nonce crosses tabs. Removing it needs no
    // free quota. A reader that can't renew it always uses the full scan.
    function invalidateOverview() {
      try {
        try { localStorage.removeItem(OVERVIEW_REVISION); }
        catch { localStorage.setItem(OVERVIEW_REVISION, ''); }
      } catch {
        // An individual writer can lose storage access. Wake the other
        // readers even if the old nonce is still visible to them.
        try { overviewUpdates().postMessage(null); } catch { /* No channel, no cache. */ }
      }
      clearMemoryOverview();
    }

    function overviewRevision() {
      try {
        if (document.hidden) return null;
        overviewUpdates();
        const revision = localStorage.getItem(OVERVIEW_REVISION);
        if (revision) return revision;
        const next = crypto.getRandomValues(new Uint32Array(4)).join('.');
        localStorage.setItem(OVERVIEW_REVISION, next);
        return next;
      } catch {
        clearMemoryOverview();
        return null;
      }
    }

    function localDbName() {
      return localDbNameForUser(getUser());
    }

    function openIndexedDb(name) {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const store of ['journeys', 'memories', 'settings']) {
            if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'id' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }

    // The original, device-wide database has no reliable owner. Leave it
    // untouched, even on the first login after upgrading a shared device.
    function localDb() {
      const name = localDbName();
      if (!localDbCache.has(name)) localDbCache.set(name, openIndexedDb(name));
      const pending = localDbCache.get(name);
      pending.catch(() => {
        if (localDbCache.get(name) === pending) localDbCache.delete(name);
      });
      return pending;
    }

    function requestResult(request) {
      return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }

    // The owner is captured before the first await. Only await IndexedDB
    // requests inside work. In particular, encode files before opening a tx.
    async function transaction(stores, mode, work, { writesMemories = true } = {}) {
      if (!getUser()) throw new ApiError(t('api.sessionExpired'), 401, 'unauthorized');
      const session = getSession?.();
      const db = await localDb();
      const checkOwner = () => {
        if (session !== getSession?.() || db.name !== localDbName()) {
          throw new ApiError(t('api.sessionExpired'), 0, 'session_changed');
        }
      };
      checkOwner();
      const tx = db.transaction(stores, mode);
      if (writesMemories && mode === 'readwrite' && tx.objectStoreNames.contains('memories')) {
        // A transaction can be queued behind another tab. Its first request
        // succeeds under the write lock, before a later reader can run.
        tx.addEventListener('success', invalidateOverview, { capture: true, once: true });
      }
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || new Error(t('api.localWriteFailed')));
      });
      let result;
      try {
        result = await work(tx);
        // Abort before commit if another tab or sign-out took over mid-transaction.
        checkOwner();
      } catch (error) {
        try { tx.abort(); } catch { /* The failed request already aborted it. */ }
        await done.catch(() => {});
        throw error;
      }
      await done;
      checkOwner();
      return result;
    }

    // Recheck import keys inside the commit transaction without loading blobs.
    function recordKeys(store) {
      return requestResult(store.getAllKeys());
    }

    // A Blob read alone doesn't keep IndexedDB active. Keep one key-only
    // request pending until the byte check finishes, so another tab cannot
    // replace a photo between checking it and committing the import.
    async function verifyAttachments(tx, verification) {
      const store = tx.objectStore('memories');
      let pending = true;
      const finished = () => { pending = false; };
      verification.then(finished, finished);
      while (pending) await requestResult(store.getKey(''));
      return verification;
    }

    function idConflict() {
      return new ApiError(t('api.idConflict'), 409, 'id_conflict');
    }

    // A path segment loses its key type. Preserve "007" and reject ambiguous
    // imports instead of choosing arbitrarily between the keys 7 and "7".
    async function findRecord(store, id) {
      const key = String(id);
      const number = Number(key);
      const queries = [requestResult(store.get(key))];
      if (Number.isSafeInteger(number) && number >= 0 && String(number) === key) {
        queries.push(requestResult(store.get(number)));
      }
      const [textRecord, numberRecord] = await Promise.all(queries);
      if (textRecord && numberRecord) throw idConflict();
      return textRecord || numberRecord;
    }

    // IndexedDB accepts both 7 and "7", but their route is identical.
    // Reserve a free numeric ID in the write transaction without reading blobs.
    async function addGeneratedRecord(store, record) {
      for (;;) {
        const keys = await Promise.all([record.id, String(record.id)].map(key => requestResult(store.getKey(key))));
        if (keys.every(key => key === undefined)) break;
        record.id++;
      }
      store.add(record);
    }

    async function activeJourney(tx, id) {
      const journey = await findRecord(tx.objectStore('journeys'), id);
      if (!journey || journey.deleted_at) throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
      return journey;
    }

    async function storeAll(name) {
      return transaction(name, 'readonly', (tx) => requestResult(tx.objectStore(name).getAll()));
    }

    async function storePut(name, value) {
      return transaction(name, 'readwrite', async (tx) => {
        const store = tx.objectStore(name);
        if (name === 'journeys' || name === 'memories') {
          const previous = await findRecord(store, value.id);
          if (previous && previous.id !== value.id) throw idConflict();
        }
        store.put(value);
      });
    }

    async function storeDelete(name, id) {
      return transaction(name, 'readwrite', async (tx) => {
        const store = tx.objectStore(name);
        const row = name === 'journeys' || name === 'memories' ? await findRecord(store, id) : null;
        store.delete(row?.id ?? id);
      });
    }

    // Imported attachments may share an ID, even within a single memory.
    // Their array positions are stable because attachments are append-only.
    function mediaSlot(memoryId, index) {
      return JSON.stringify([localDbName(), memoryId, index]);
    }

    function mediaObjectUrl(item, memoryId, index) {
      if (!item?.blob) return item?.url || '';
      if (!mediaObjectUrls.has(item.id)) mediaObjectUrls.set(item.id, new Map());
      const urls = mediaObjectUrls.get(item.id);
      const slot = mediaSlot(memoryId, index);
      if (!urls.has(slot)) urls.set(slot, URL.createObjectURL(item.blob));
      return urls.get(slot);
    }

    function revokeMediaObjectUrl(id, memoryId, index) {
      const urls = mediaObjectUrls.get(id);
      if (!urls) return;
      if (memoryId === undefined) {
        for (const url of urls.values()) URL.revokeObjectURL(url);
        mediaObjectUrls.delete(id);
        return;
      }
      const slot = mediaSlot(memoryId, index);
      if (urls.has(slot)) URL.revokeObjectURL(urls.get(slot));
      urls.delete(slot);
      if (!urls.size) mediaObjectUrls.delete(id);
    }

    function clearMediaObjectUrls() {
      for (const id of mediaObjectUrls.keys()) revokeMediaObjectUrl(id);
    }

    async function hydrateClientProfile(user) {
      if (!user) return user;
      const profile = await transaction('settings', 'readwrite', async (tx) => {
        const store = tx.objectStore('settings');
        const saved = await requestResult(store.get('profile')) || { id: 'profile' };
        const name = resolveDisplayName(saved, user, t('nav.me'));
        const record = {
          ...saved,
          id: 'profile',
          displayName: name.displayName,
          displayNameCustom: name.custom,
          locale: saved.locale || '',
          usualOrigin: saved.usualOrigin || [],
        };
        for (const field of REGION_FIELDS) record[field] = saved[field] || '';
        store.put(record);
        return record;
      });
      if (profile.locale && applySavedLocale) {
        applySavedLocale(profile.locale);
      }
      if (applySavedRegion) {
        applySavedRegion(profile);
      }
      return {
        ...user,
        displayName: profile.displayName,
        locale: profile.locale || getLocale(),
        usualOrigin: profile.usualOrigin,
      };
    }

    // Drafts belong to the account database. Update the list inside one
    // transaction so a slow autosave cannot undo a later edit or removal.
    function readDrafts() {
      return transaction('settings', 'readonly', async (tx) => {
        const record = await requestResult(tx.objectStore('settings').get('drafts'));
        return Array.isArray(record?.items) ? record.items : [];
      });
    }

    function updateDraft(id, draft) {
      return transaction('settings', 'readwrite', async (tx) => {
        const store = tx.objectStore('settings');
        const record = await requestResult(store.get('drafts'));
        const items = (record?.items || []).filter((entry) => entry.id !== id);
        if (draft) items.unshift(draft);
        const next = items.slice(0, 20);
        store.put({ id: 'drafts', items: next });
        return next;
      });
    }

    function seedJourneys(store) {
      const now = new Date();
      const day = (offset) => {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 9, 0, 0);
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      };
      const seeds = [
        { name: '北京秋日行', description: '故宫、胡同和烤鸭。', destination: '北京', departOffset: -88, returnOffset: -84 },
        { name: '上海周末', description: '外滩散步，看看展览。', destination: '上海', departOffset: -48, returnOffset: -43 },
        { name: '深圳两周旅居', description: '一边工作一边看海。', destination: '深圳', departOffset: -6, returnOffset: 8 },
        { name: '成都新年小旅行', description: '火锅、熊猫和慢生活。', destination: '成都', departOffset: 23, returnOffset: 28 },
        { name: '杭州春天', description: '西湖边走走。', destination: '杭州', departOffset: 67, returnOffset: 72 },
      ];
      const firstId = makeId();
      return seeds.map((seed, index) => {
        const journey = buildLocalJourney({
          name: seed.name,
          description: seed.description,
          plan: {
            items: [{ destination: seed.destination, departTime: day(seed.departOffset), returnTime: day(seed.returnOffset) }],
          },
        }, {}, { id: firstId + index });
        store.add(journey);
        return journey;
      });
    }

    async function journeyRows(store) {
      const rows = await requestResult(store.getAll());
      // Check before filtering. A trashed journey with the same textual ID
      // would otherwise contribute its photos to the surviving journey.
      if (new Set(rows.map(row => String(row.id))).size !== rows.length) throw idConflict();
      return rows;
    }

    async function readJourneys(tx, includeDeleted = false, onlyDeleted = false) {
      const store = tx.objectStore('journeys');
      const rows = await journeyRows(store);
      const journeys = !includeDeleted && !onlyDeleted && !rows.length ? seedJourneys(store)
        : rows.filter((j) => onlyDeleted ? Boolean(j.deleted_at) : (includeDeleted || !j.deleted_at));
      return journeys.sort((a, b) => String(a.depart_time || a.created_at || '').localeCompare(String(b.depart_time || b.created_at || '')));
    }

    async function deleteJourney(id, force, expectedDeletion) {
      const release = [];
      const result = await transaction(force ? ['journeys', 'memories'] : 'journeys', 'readwrite', async (tx) => {
        const store = tx.objectStore('journeys');
        const journey = await findRecord(store, id);
        // A second tab may have restored and trashed this same ID again.
        if (expectedDeletion !== undefined && (journey?.id !== id || journey?.deleted_at !== expectedDeletion)) {
          throw new ApiError(t('api.recordChanged'), 409, 'record_changed');
        }
        if (!journey || (force && !journey.deleted_at)) {
          throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
        }
        if (!force) {
          if (!journey.deleted_at) {
            journey.updated_at = journey.deleted_at = new Date().toISOString();
            store.put(journey);
          }
          return { journey, deleted: true };
        }

        const memories = tx.objectStore('memories');
        for (const memory of await requestResult(memories.getAll())) {
          if (memory.journeyId == null || String(memory.journeyId) !== String(id)) continue;
          (memory.media || []).forEach((item, index) => release.push([item.id, memory.id, index]));
          memories.delete(memory.id);
        }
        store.delete(journey.id);
        return {};
      });
      for (const slot of release) revokeMediaObjectUrl(...slot);
      return result;
    }

    function mediaRecord(blob) {
      if (!(blob instanceof Blob) || !blob.size) {
        throw new ApiError(t('api.memoryEmpty'), 400, 'validation_error');
      }
      return {
        id: makeId(),
        kind: blob.type.startsWith('video/') ? 'video' : 'image',
        mime: blob.type,
        size: blob.size,
        createdAt: new Date().toISOString(),
        blob,
      };
    }

    async function readOverview(tx) {
      // Check the revision after the first request, under the same lock as
      // the previews. Read live journeys even on a hit (trash and restore).
      const journeys = await readJourneys(tx);
      const keys = journeys.map(journey => String(journey.id));
      const store = tx.objectStore('memories');
      const revision = overviewRevision();
      const session = getSession?.();
      const cached = overviewCache;
      const records = new Map();
      if (revision && cached?.revision === revision && cached.owner === tx.db.name &&
          cached.session === session && keys.every(key => cached.groups.has(key))) {
        const ids = new Set(keys.flatMap(key => cached.groups.get(key).photos.map(photo => photo.id)));
        const [total, ...rows] = await Promise.all([
          requestResult(store.count()),
          ...Array.from(ids, id => requestResult(store.get(id))),
        ]);
        for (const row of rows) if (row) records.set(row.id, row);
        // An older tab may not know about the revision. Reject missing or
        // moved slots and changes to the total before creating any URLs.
        const valid = keys.every(key => cached.groups.get(key).photos.every(({ id, index }) => {
          const row = records.get(id);
          return row?.journeyId != null && String(row.journeyId) === key && row.media?.[index]?.kind === 'image';
        }));
        if (valid && total === cached.total && cached === overviewCache) return { journeys, summary: cached, records };
        records.clear();
      }
      const rows = await requestResult(store.getAll());
      const groups = new Map(keys.map(key => [key, { count: 0, photos: [] }]));
      for (const memory of rows) {
        if (memory.journeyId == null) continue;
        const group = groups.get(String(memory.journeyId));
        if (!group) continue;
        group.count++;
        const media = memory.media || [];
        for (let index = 0; index < media.length && group.photos.length < 3; index++) {
          if (media[index].kind === 'image') {
            group.photos.push({ id: memory.id, index });
            records.set(memory.id, memory);
          }
        }
      }
      const summary = { owner: tx.db.name, session, revision, total: rows.length, groups };
      return { journeys, summary, records };
    }

    // The transaction may seed journeys but never writes memories. Keep only
    // counts and typed primary keys / positions. Blobs and URLs are page-local.
    async function memoryOverview(isCurrent) {
      const { journeys, summary, records } = await transaction(['journeys', 'memories'], 'readwrite', readOverview, {
        writesMemories: false,
      });
      const counts = Object.create(null);
      const thumbsByJourney = new Map();
      if (isCurrent && !isCurrent()) return { journeys: [], counts, thumbsByJourney };
      overviewCache = overviewChannel && summary.revision ? summary : null;
      for (const journey of journeys) {
        const key = String(journey.id);
        const { count, photos } = summary.groups.get(key);
        if (count) counts[key] = count;
        thumbsByJourney.set(key, photos.map(({ id, index }) => ({
          url: mediaObjectUrl(records.get(id).media[index], id, index),
        })));
      }
      return { journeys, counts, thumbsByJourney };
    }

    // The legacy route also returns counts across all active journeys.
    // Detail and recap need only the selected journey, resolved by primary key.
    async function readMemories(journeyId, { includeCounts = false, includeUrls = true, isCurrent } = {}) {
      const { journey, journeys, rows } = await transaction(['journeys', 'memories'], 'readonly', async (tx) => {
        const journey = journeyId == null ? null : await activeJourney(tx, journeyId);
        const journeys = includeCounts || !journey ? await journeyRows(tx.objectStore('journeys')) : [];
        const rows = await requestResult(tx.objectStore('memories').getAll());
        return { journey, journeys, rows };
      });
      if (isCurrent && !isCurrent()) return { journey, memories: [], counts: {} };
      const deleted = new Set(journeys.filter((j) => j.deleted_at).map((j) => String(j.id)));
      const counts = Object.create(null);
      const selected = journey ? String(journey.id) : null;
      const memories = [];
      for (const memory of rows) {
        const key = memory.journeyId == null ? null : String(memory.journeyId);
        if (deleted.has(key)) continue;
        if (includeCounts && key !== null) counts[key] = (counts[key] || 0) + 1;
        if (selected !== null && key !== selected) continue;
        memories.push(includeUrls ? {
          ...memory,
          media: (memory.media || []).map((item, index) => ({ ...item, url: mediaObjectUrl(item, memory.id, index) })),
        } : memory);
      }
      return { journey, memories, counts };
    }

    // Another tab can import a replacement while a file is being compressed
    // or a confirmation is open. Resolve the live association in the write tx.
    async function memoryJourney(tx, journeyId, expectedJourneyId) {
      const journey = journeyId == null ? null : await activeJourney(tx, journeyId);
      if (expectedJourneyId !== undefined && (journey?.id ?? null) !== expectedJourneyId) {
        throw new ApiError(t('api.memoryNotFound'), 404, 'not_found');
      }
      return journey;
    }

    function changeMemory(id, { blobs, note, remove = false }, expectedJourneyId) {
      return transaction(['journeys', 'memories'], 'readwrite', async (tx) => {
        const store = tx.objectStore('memories');
        const record = await findRecord(store, id);
        if (!record) throw new ApiError(t('api.memoryNotFound'), 404, 'not_found');
        await memoryJourney(tx, record.journeyId, expectedJourneyId);
        if (remove) {
          store.delete(record.id);
          return record;
        }
        if (blobs !== undefined) {
          if (!Array.isArray(blobs) || !blobs.length) throw new ApiError(t('api.memoryEmpty'), 400, 'validation_error');
          const media = record.media || [];
          const ids = new Set(media.map(item => String(item.id)));
          for (const blob of blobs) {
            const item = mediaRecord(blob);
            // A batch can generate multiple IDs within the same millisecond.
            while (ids.has(String(item.id))) item.id++;
            ids.add(String(item.id));
            media.push(item);
          }
          record.media = media;
        } else {
          if (typeof note !== 'string' || (!note.trim() && !record.media?.length)) {
            throw new ApiError(t('api.validationEmpty'), 400, 'validation_error');
          }
          record.note = note.trim();
        }
        store.put(record);
        return record;
      });
    }

    async function listJourneys({ includeDeleted = false, onlyDeleted = false } = {}) {
      const mode = includeDeleted || onlyDeleted ? 'readonly' : 'readwrite';
      const journeys = await transaction('journeys', mode, (tx) => readJourneys(tx, includeDeleted, onlyDeleted));
      return { journeys };
    }

    async function getJourney(id) {
      const journey = await transaction('journeys', 'readonly', (tx) => activeJourney(tx, id));
      return { journey };
    }

    async function createJourney(data) {
      const journey = buildLocalJourney(data);
      await transaction('journeys', 'readwrite', (tx) => addGeneratedRecord(tx.objectStore('journeys'), journey));
      return { journey };
    }

    function updateJourney(id, changes, restore = false) {
      return transaction('journeys', 'readwrite', async (tx) => {
        const store = tx.objectStore('journeys');
        const journey = await findRecord(store, id);
        if (!journey || (journey.deleted_at && !restore)) {
          throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
        }
        const updated = buildLocalJourney(changes, journey);
        if (restore) delete updated.deleted_at;
        store.put(updated);
        return { journey: updated };
      });
    }

    async function createMemory({ journeyId, note = '', blob }, expectedJourneyId) {
      note = String(note ?? '').trim();
      const media = blob === undefined ? [] : [mediaRecord(blob)];
      if (!note && !media.length) throw new ApiError(t('api.validationEmpty'), 400, 'validation_error');
      return transaction(['journeys', 'memories'], 'readwrite', async (tx) => {
        const journey = await memoryJourney(tx, journeyId, expectedJourneyId);
        const memory = { id: makeId(), journeyId: journey?.id ?? null, note, createdAt: new Date().toISOString(), media };
        await addGeneratedRecord(tx.objectStore('memories'), memory);
        return { memory };
      });
    }

    async function deleteMemory(id, expectedJourneyId) {
      const memory = await changeMemory(id, { remove: true }, expectedJourneyId);
      (memory.media || []).forEach((item, index) => revokeMediaObjectUrl(item.id, memory.id, index));
      return {};
    }

    async function readDocuments() {
      const saved = await transaction('settings', 'readonly', (tx) => requestResult(tx.objectStore('settings').get('documents')));
      return { documents: saved?.documents || null };
    }

    async function saveDocuments(documents) {
      if (typeof documents === 'function') {
        return transaction('settings', 'readwrite', async (tx) => {
          const store = tx.objectStore('settings');
          const saved = await requestResult(store.get('documents'));
          const next = documents(saved?.documents || null);
          store.put({ id: 'documents', documents: next });
          return { documents: next };
        });
      }
      await storePut('settings', { id: 'documents', documents });
      return { documents };
    }

    function profileFields(saved) {
      const { displayName } = resolveDisplayName(saved, getUser(), t('nav.me'));
      const usualOrigin = Array.isArray(saved?.usualOrigin) ? saved.usualOrigin : [];
      return { displayName, usualOrigin };
    }

    async function readProfileFields() {
      const saved = await transaction('settings', 'readonly', tx => requestResult(tx.objectStore('settings').get('profile')));
      return profileFields(saved);
    }

    function updateProfile(changes, expectedOrigins) {
      const before = JSON.stringify(expectedOrigins);
      return transaction('settings', 'readwrite', async (tx) => {
        const store = tx.objectStore('settings');
        const existing = await requestResult(store.get('profile')) || { id: 'profile' };
        // UI edits replace a whole list. An import or another tab may have
        // changed it since the user saw it, even at the same array index.
        if (before !== undefined && before !== JSON.stringify(existing.usualOrigin || [])) {
          throw new ApiError(t('api.recordChanged'), 409, 'record_changed');
        }
        if (changes.displayName !== undefined) {
          const displayName = String(changes.displayName || '').trim();
          if (!displayName || displayName.length > 40) {
            throw new ApiError(t('api.nicknameLength'), 400, 'validation_error');
          }
          existing.displayName = displayName;
          existing.displayNameCustom = true;
        }
        for (const field of ['locale', 'usualOrigin', ...REGION_FIELDS]) {
          if (changes[field] !== undefined) existing[field] = changes[field];
        }
        store.put(existing);
        return existing;
      });
    }

    async function saveOrigins(origins, expectedOrigins) {
      const { usualOrigin } = await updateProfile({ usualOrigin: origins }, expectedOrigins);
      return { usualOrigin };
    }

    // A v90 entry cached during a partial upgrade still uses local paths.
    // Keep this adapter entirely inside the repository. No network fallback.
    async function localDataApi(apiPath, options = {}) {
      if (!getUser()) throw new ApiError(t('api.sessionExpired'), 401, 'unauthorized');
      const method = options.method || 'GET';
      const { expectedJourneyId } = options;
      const url = new URL(apiPath, 'http://local.invalid');
      const p = url.pathname;
      const body = options.body || {};
      if (p === '/api/journeys') {
        if (method === 'GET') return listJourneys({
          includeDeleted: url.searchParams.get('deleted') === '1',
          onlyDeleted: url.searchParams.get('deletedOnly') === '1',
        });
        if (method === 'POST') return createJourney(body);
      }
      const journey = /^\/api\/journeys\/([^/]+)$/.exec(p);
      if (journey) {
        if (method === 'GET') return getJourney(journey[1]);
        if (method === 'PUT') return updateJourney(journey[1], body, body.__restore);
        if (method === 'DELETE') return deleteJourney(journey[1], url.searchParams.get('force') === '1');
      }
      if (p === '/api/memories') {
        if (method === 'GET') {
          const { memories, counts } = await readMemories(url.searchParams.get('journeyId'), { includeCounts: true });
          return { memories, counts };
        }
        if (method === 'POST') return createMemory(body, expectedJourneyId);
      }
      const memory = /^\/api\/memories\/([^/]+)(\/media)?$/.exec(p);
      if (memory && memory[2] && method === 'POST') {
        const row = await changeMemory(memory[1], { blobs: [body] }, expectedJourneyId);
        const index = row.media.length - 1;
        const item = row.media[index];
        return { media: { ...item, url: mediaObjectUrl(item, row.id, index) } };
      }
      if (memory && !memory[2]) {
        if (method === 'PUT') return { memory: await changeMemory(memory[1], { note: body.note }, expectedJourneyId) };
        if (method === 'DELETE') return deleteMemory(memory[1], expectedJourneyId);
      }
      if (p === '/api/me/documents' && method === 'GET') return readDocuments();
      if (method === 'PUT') {
        if (p === '/api/me/documents') return saveDocuments(body.documents ?? null);
        if (p === '/api/me/usual-origin') return saveOrigins(body.origins);
        if (p === '/api/me/profile') {
          const { displayName } = await updateProfile({ displayName: body.displayName ?? '' });
          return { displayName };
        }
        if (p === '/api/me/locale' || p === '/api/me/region') {
          const keys = p === '/api/me/locale' ? ['locale'] : REGION_FIELDS;
          await updateProfile(Object.fromEntries(keys.map(key => [key, body[key]])));
          return {};
        }
      }
      throw new ApiError(t('api.not_found'), 405, 'method_not_allowed');
    }

    return {
      localDbName,
      localDb,
      findRecord,
      recordKeys,
      verifyAttachments,
      storeAll,
      storePut,
      storeDelete,
      transaction,
      listJourneys,
      getJourney,
      createJourney,
      updateJourney,
      restoreJourney: id => updateJourney(id, {}, true),
      deleteJourney: id => deleteJourney(id, false),
      purgeJourney: (id, deletedAt) => deleteJourney(id, true, deletedAt),
      createMemory,
      updateMemory: (id, note, journeyId) => changeMemory(id, { note }, journeyId),
      deleteMemory,
      readDocuments,
      saveDocuments,
      updateProfile,
      profileFields,
      readProfileFields,
      saveOrigins,
      memoryOverview,
      clearMemoryOverview,
      readMemories,
      appendMedia: (id, blobs, expectedJourneyId) => changeMemory(id, { blobs }, expectedJourneyId),
      readDrafts,
      updateDraft,
      clearMediaObjectUrls,
      mediaObjectUrl,
      revokeMediaObjectUrl,
      hydrateClientProfile,
      localDataApi,
    };
  }

  const api = {
    LOCAL_DB,
    localDbNameForUser,
    normalizeLocalPlan,
    resolveDisplayName,
    originAddress,
    buildLocalJourney,
    createLocalStorage,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.RedPandaStorage = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
