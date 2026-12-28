(function (root) {
  'use strict';

  const LOCAL_DB = 'red-panda-local-v1';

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

  /** Mirror the server's normalization so local journeys keep the same shape. */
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
    if (!items.length && !departAddress && !returnAddress) return null;
    const departs = items.map((item) => item.departTime).filter(Boolean).sort();
    const returns = items.map((item) => item.returnTime).filter(Boolean).sort();
    return {
      items,
      departTime: departs[0] ?? '',
      returnTime: returns.at(-1) ?? '',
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

  function buildLocalJourney(body, base = {}, options = {}) {
    const plan = body.plan === undefined ? (base.plan || null) : normalizeLocalPlan(body.plan);
    const now = options.now || new Date().toISOString();
    return {
      ...base,
      id: base.id ?? (options.id ?? makeId()),
      name: body.name ?? base.name ?? '',
      description: body.description ?? base.description ?? '',
      plan,
      depart_time: plan?.departTime || '',
      return_time: plan?.returnTime || '',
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

  function createLocalStorage({ getUser, getLocale, applySavedLocale, applySavedRegion, t, ApiError }) {
    const localDbCache = new Map();
    const mediaObjectUrls = new Map();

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

    function readDbStore(db, name) {
      return new Promise((resolve, reject) => {
        const request = db.transaction(name).objectStore(name).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }

    function writeDbStore(db, name, values) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(name, 'readwrite');
        for (const value of values) tx.objectStore(name).put(value);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }

    /**
     * The first version of client storage used one device-wide database. Claim it
     * for the current account once, so upgrading does not hide existing trips and
     * a second account cannot pick up the same data.
     */
    async function importLegacyLocalDb(targetDb) {
      if (!indexedDB.databases || localDbName() === LOCAL_DB) return;
      let names = [];
      try {
        names = (await indexedDB.databases()).map((item) => item.name);
      } catch {
        return;
      }
      if (!names.includes(LOCAL_DB)) return;
      let source;
      try {
        source = await openIndexedDb(LOCAL_DB);
      } catch {
        return;
      }
      try {
        const sourceSettings = await readDbStore(source, 'settings');
        if (sourceSettings.some((item) => item.id === 'legacy-claimed')) return;
        const [sourceJourneys, sourceMemories] = await Promise.all([
          readDbStore(source, 'journeys'),
          readDbStore(source, 'memories'),
        ]);
        const [targetJourneys, targetMemories, targetSettings] = await Promise.all([
          readDbStore(targetDb, 'journeys'),
          readDbStore(targetDb, 'memories'),
          readDbStore(targetDb, 'settings'),
        ]);
        const targetJourneyIds = new Set(targetJourneys.map((item) => String(item.id)));
        const targetMemoryIds = new Set(targetMemories.map((item) => String(item.id)));
        const settingsById = new Map(targetSettings.map((item) => [item.id, item]));
        for (const item of sourceSettings) {
          if (item.id === 'legacy-claimed') continue;
          const existing = settingsById.get(item.id);
          settingsById.set(item.id, existing ? { ...item, ...existing, id: item.id } : item);
        }
        await new Promise((resolve, reject) => {
          const tx = targetDb.transaction(['journeys', 'memories', 'settings'], 'readwrite');
          for (const item of sourceJourneys) if (!targetJourneyIds.has(String(item.id))) tx.objectStore('journeys').put(item);
          for (const item of sourceMemories) if (!targetMemoryIds.has(String(item.id))) tx.objectStore('memories').put(item);
          for (const item of settingsById.values()) tx.objectStore('settings').put(item);
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
        await writeDbStore(source, 'settings', [
          { id: 'legacy-claimed', by: localDbName(), at: new Date().toISOString() },
        ]);
      } catch {
        // Keep the old database untouched if any part of the copy fails.
      } finally {
        source.close();
      }
    }

    function localDb() {
      const name = localDbName();
      if (!localDbCache.has(name)) {
        localDbCache.set(
          name,
          (async () => {
            const db = await openIndexedDb(name);
            await importLegacyLocalDb(db);
            return db;
          })(),
        );
      }
      return localDbCache.get(name);
    }

    async function storeAll(name) {
      const db = await localDb();
      return readDbStore(db, name);
    }

    async function storePut(name, value) {
      const db = await localDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(name, 'readwrite');
        tx.objectStore(name).put(value);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }

    async function storeDelete(name, id) {
      const db = await localDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(name, 'readwrite');
        tx.objectStore(name).delete(id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }

    /** Keep one object URL per stored media item instead of leaking a new one per render. */
    function mediaObjectUrl(item) {
      if (!item?.blob) return item?.url || '';
      if (!mediaObjectUrls.has(item.id)) mediaObjectUrls.set(item.id, URL.createObjectURL(item.blob));
      return mediaObjectUrls.get(item.id);
    }

    function revokeMediaObjectUrl(id) {
      const url = mediaObjectUrls.get(id);
      if (!url) return;
      URL.revokeObjectURL(url);
      mediaObjectUrls.delete(id);
    }

    async function hydrateClientProfile(user) {
      if (!user) return user;
      const saved = (await storeAll('settings')).find((item) => item.id === 'profile') || { id: 'profile' };
      const name = resolveDisplayName(saved, user, t('nav.me'));
      const profile = {
        ...saved,
        id: 'profile',
        displayName: name.displayName,
        displayNameCustom: name.custom,
        locale: saved.locale || '',
        usualOrigin: saved.usualOrigin || [],
      };
      for (const field of REGION_FIELDS) profile[field] = saved[field] || '';
      await storePut('settings', profile);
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

    /**
     * Journeys, memories, profile and media are read/written locally. The
     * server only keeps account authentication.
     */
    async function localDataApi(apiPath, options = {}) {
      const method = options.method || 'GET';
      const url = new URL(apiPath, location.origin);
      const p = url.pathname;
      const body = options.body || {};

      async function seedJourneysIfEmpty() {
        const existing = await storeAll('journeys');
        if (existing.length > 0) return;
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
        for (const seed of seeds) {
          const journey = buildLocalJourney({
            name: seed.name,
            description: seed.description,
            plan: {
              items: [{ destination: seed.destination, departTime: day(seed.departOffset), returnTime: day(seed.returnOffset) }],
            },
          });
          await storePut('journeys', journey);
        }
      }

      if (p === '/api/journeys' && method === 'GET') {
        const includeDeleted = url.searchParams.get('deleted') === '1';
        const onlyDeleted = url.searchParams.get('deletedOnly') === '1';
        if (!includeDeleted && !onlyDeleted) await seedJourneysIfEmpty();
        let journeys = await storeAll('journeys');
        journeys = journeys.filter((j) => onlyDeleted ? Boolean(j.deleted_at) : (includeDeleted ? true : !j.deleted_at));
        journeys.sort((a, b) => String(a.depart_time || a.created_at || '').localeCompare(String(b.depart_time || b.created_at || '')));
        return { journeys };
      }
      if (p === '/api/journeys' && method === 'POST') {
        const journey = buildLocalJourney(body);
        await storePut('journeys', journey);
        return { journey };
      }

      let match = /^\/api\/journeys\/([^/]+)$/.exec(p);
      if (match) {
        const id = match[1];
        const journeys = await storeAll('journeys');
        const journey = journeys.find((item) => String(item.id) === id);
        if (method === 'GET') {
          if (!journey) throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
          return { journey };
        }
        if (method === 'PUT') {
          if (!journey) throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
          if (body && body.__restore && !body.name) {
            const restored = { ...journey };
            delete restored.deleted_at;
            restored.updated_at = new Date().toISOString();
            await storePut('journeys', restored);
            return { journey: restored };
          }
          const updated = buildLocalJourney(body, journey);
          if (body && body.__restore) delete updated.deleted_at;
          if (body && body.deleted_at === null) delete updated.deleted_at;
          await storePut('journeys', updated);
          return { journey: updated };
        }
        if (method === 'DELETE') {
          const force = url.searchParams.get('force') === '1';
          if (force || journey?.deleted_at) {
            for (const memory of await storeAll('memories')) {
              if (String(memory.journeyId) !== id) continue;
              for (const item of memory.media || []) revokeMediaObjectUrl(item.id);
              await storeDelete('memories', memory.id);
            }
            await storeDelete('journeys', journey?.id ?? id);
            return {};
          }
          if (!journey) throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
          const updated = { ...journey, deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
          await storePut('journeys', updated);
          return { journey: updated, deleted: true };
        }
      }

      if (p === '/api/memories' && method === 'GET') {
        const journeys = await storeAll('journeys');
        const deletedJourneyIds = new Set(journeys.filter((j) => j.deleted_at).map((j) => String(j.id)));
        const all = (await storeAll('memories')).map((memory) => ({
          ...memory,
          media: (memory.media || []).map((item) => ({ ...item, url: mediaObjectUrl(item) })),
        }));
        const journeyId = url.searchParams.get('journeyId');
        const memories = journeyId ? all.filter((item) => String(item.journeyId) === journeyId) : all.filter((item) => !deletedJourneyIds.has(String(item.journeyId)));
        const counts = {};
        for (const memory of all) {
          if (deletedJourneyIds.has(String(memory.journeyId))) continue;
          const key = String(memory.journeyId);
          counts[key] = (counts[key] || 0) + 1;
        }
        return { memories, counts };
      }
      if (p === '/api/memories' && method === 'POST') {
        const journeyId = body.journeyId ?? null;
        const note = String(body.note ?? '').trim();
        if (journeyId !== null) {
          const j = (await storeAll('journeys')).find((item) => String(item.id) === String(journeyId));
          if (!j || j.deleted_at) throw new ApiError(t('api.journeyNotFound'), 404, 'not_found');
        }
        if (!note && journeyId === null) {
          throw new ApiError(t('api.validationEmpty'), 400, 'validation_error');
        }
        const memory = { id: makeId(), journeyId, note, createdAt: new Date().toISOString(), media: [] };
        await storePut('memories', memory);
        return { memory };
      }

      match = /^\/api\/memories\/([^/]+)(\/media)?$/.exec(p);
      if (match) {
        const id = match[1];
        const all = await storeAll('memories');
        const memory = all.find((item) => String(item.id) === id);
        if (p.endsWith('/media') && method === 'POST') {
          if (!memory) throw new ApiError(t('api.memoryNotFound'), 404, 'not_found');
          const blob = options.body;
          if (!(blob instanceof Blob) || !blob.size) {
            throw new ApiError(t('api.memoryEmpty'), 400, 'validation_error');
          }
          const media = {
            id: makeId(),
            kind: blob.type.startsWith('video/') ? 'video' : 'image',
            mime: blob.type,
            size: blob.size,
            createdAt: new Date().toISOString(),
            blob,
          };
          memory.media.push(media);
          await storePut('memories', memory);
          return { media: { ...media, url: mediaObjectUrl(media) } };
        }
        if (method === 'DELETE') {
          if (!memory) throw new ApiError(t('api.memoryNotFound'), 404, 'not_found');
          for (const item of memory.media || []) revokeMediaObjectUrl(item.id);
          await storeDelete('memories', memory.id);
          return {};
        }
      }

      if (p === '/api/me/profile' && method === 'PUT') {
        const existing = (await storeAll('settings')).find((item) => item.id === 'profile') || { id: 'profile' };
        const displayName = String(body.displayName || '').trim();
        if (!displayName || displayName.length > 40) {
          throw new ApiError(t('api.nicknameLength'), 400, 'validation_error');
        }
        existing.displayName = displayName;
        existing.displayNameCustom = true;
        await storePut('settings', existing);
        return { displayName };
      }
      if (p === '/api/me/locale' && method === 'PUT') {
        const existing = (await storeAll('settings')).find((item) => item.id === 'profile') || { id: 'profile' };
        existing.locale = body.locale;
        await storePut('settings', existing);
        return {};
      }
      if (p === '/api/me/documents' && method === 'GET') {
        const saved = (await storeAll('settings')).find((item) => item.id === 'documents');
        return { documents: saved?.documents || null };
      }
      if (p === '/api/me/documents' && method === 'PUT') {
        const existing = (await storeAll('settings')).find((item) => item.id === 'documents') || { id: 'documents' };
        existing.documents = body.documents ?? null;
        await storePut('settings', existing);
        return { documents: existing.documents };
      }
      if (p === '/api/me/usual-origin' && method === 'PUT') {
        const existing = (await storeAll('settings')).find((item) => item.id === 'profile') || { id: 'profile' };
        existing.usualOrigin = body.origins;
        await storePut('settings', existing);
        return { usualOrigin: body.origins };
      }
      if (p === '/api/me/region' && method === 'PUT') {
        const existing = (await storeAll('settings')).find((item) => item.id === 'profile') || { id: 'profile' };
        for (const field of REGION_FIELDS) {
          if (body[field] !== undefined) existing[field] = body[field];
        }
        await storePut('settings', existing);
        return {};
      }
      return null;
    }

    return {
      localDbName,
      localDb,
      storeAll,
      storePut,
      storeDelete,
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
    buildLocalJourney,
    createLocalStorage,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.RedPandaStorage = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
