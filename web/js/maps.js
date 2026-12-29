(() => {
  'use strict';

  // 每次加载都使用新名字，避免已离开页面的 SDK 回调命中新页面。
  let mapScriptSeq = 0;

  (window.RedPanda = window.RedPanda || {}).bindOriginPicker = function bindOriginPicker({
    state, session, settingsActive: pageActive, t, esc, STORAGE, MAP_PROVIDERS,
    currentMapProvider, currentMapLayer, saveMapLayer, cacheUser, showError, hideError, toast,
    applyPlanAddressPick, getPlanAddressRequest, cancelPlanAddressPick, localRepository, remoteApi,
  }) {
    let disposed = false;
    const settingsActive = () => !disposed && pageActive();
    const unbind = [];
    function listen(target, type, handler, options) {
      if (!target) return;
      target.addEventListener(type, handler, options);
      unbind.push(() => target.removeEventListener(type, handler, options));
    }

    // 常用地址：列表 + 地图选点（仿微信发送位置）
    const { originAddress } = window.RedPandaStorage;
    let displayedOrigins = [];
    const saveOrigins = async (origins) => {
      if (!settingsActive()) return;
      let result;
      try {
        result = await localRepository.saveOrigins(origins, displayedOrigins);
      } catch (err) {
        if (err.code === 'record_changed' && settingsActive()) {
          // Repaint from the committed profile so the user can retry offline.
          const current = await localRepository.readProfileFields();
          if (!settingsActive()) return;
          state.user = { ...state.user, ...current };
          cacheUser(state.user);
          renderOrigins();
        }
        throw err;
      }
      if (session !== state.session) return;
      state.user.usualOrigin = result.usualOrigin || origins;
      cacheUser(state.user);
      if (settingsActive()) {
        hideError('origin-error');
        renderOrigins();
      }
    };

    let openOriginSwipeEl = null;
    let originSwipeTracking = null;
    let suppressOriginSwipeClick = false;
    let swipeTimer;

    const originSwipeRow = (el) => el?.querySelector?.('.origin-swipe-row') || null;
    const originSwipeDelete = (el) => el?.querySelector?.('.origin-swipe-delete') || null;

    function closeOriginSwipe(el = openOriginSwipeEl, animate = true) {
      if (!el) return;
      const row = originSwipeRow(el);
      const del = originSwipeDelete(el);
      if (row) {
        if (!animate) row.style.transition = 'none';
        row.style.transform = '';
        if (!animate) { void row.offsetWidth; row.style.transition = ''; }
      }
      if (del) { del.style.opacity = ''; del.style.pointerEvents = ''; }
      el.classList.remove('is-open');
      if (openOriginSwipeEl === el) openOriginSwipeEl = null;
    }

    function openOriginSwipe(el) {
      if (!el) return;
      if (openOriginSwipeEl && openOriginSwipeEl !== el) closeOriginSwipe(openOriginSwipeEl);
      const row = originSwipeRow(el);
      const del = originSwipeDelete(el);
      if (row) row.style.transform = 'translateX(-72px)';
      if (del) { del.style.opacity = '1'; del.style.pointerEvents = 'auto'; }
      el.classList.add('is-open');
      openOriginSwipeEl = el;
    }

    function resetOriginSwipe() {
      if (openOriginSwipeEl) {
        const row = originSwipeRow(openOriginSwipeEl);
        const del = originSwipeDelete(openOriginSwipeEl);
        if (row) row.style.transform = '';
        if (del) { del.style.opacity = ''; del.style.pointerEvents = ''; }
        openOriginSwipeEl.classList.remove('is-open');
        openOriginSwipeEl = null;
      }
      originSwipeTracking = null;
    }

    const renderOrigins = () => {
      resetOriginSwipe();
      const list = document.getElementById('origin-list');
      if (!list) return;
      // A session refresh can replace state.user without redrawing these rows.
      displayedOrigins = Array.isArray(state.user.usualOrigin) ? [...state.user.usualOrigin] : [];
      const origins = displayedOrigins.map(originAddress);
      const selecting = getPlanAddressRequest()?.source === 'frequent';
      const rows = selecting
        ? origins.map((o, i) => `<button type="button" class="origin-select-row" data-origin-select="${i}">
            <span class="origin-item-main"><strong>${esc(o.name || o.address || '—')}</strong><small>${esc(o.address || [o.district,o.city,o.province].filter(Boolean).join('') || '')}</small></span>
            <span class="origin-select-arrow" aria-hidden="true">›</span>
          </button>`).join('')
        : origins.map((o, i) => `<div class="origin-swipe" data-origin-index="${i}">
        <button type="button" class="origin-swipe-delete" data-origin-delete="${i}" aria-label="${esc(t('draft.delete'))}">
          <svg class="origin-swipe-delete-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M7 6l1 14h8l1-14"/><path d="M10 10v6"/><path d="M14 10v6"/>
          </svg>
          <span class="origin-swipe-delete-text">${esc(t('draft.delete'))}</span>
        </button>
        <div class="origin-swipe-row">
          <div class="origin-item-main"><strong>${esc(o.name || o.address || '—')}</strong><small>${esc(o.address || [o.district,o.city,o.province].filter(Boolean).join('') || '')}</small></div>
        </div>
      </div>`).join('');
      list.innerHTML = rows || `<p class="origin-empty">${esc(t('settings.originEmpty'))}</p>`;
      const cancel = document.getElementById('origin-select-cancel');
      if (cancel) cancel.hidden = !selecting;
    };
    renderOrigins();

    const originList = document.getElementById('origin-list');
    listen(originList, 'click', async (e) => {
      if (!settingsActive()) return;
      if (getPlanAddressRequest()?.source === 'frequent') {
        const select = e.target.closest('[data-origin-select]');
        if (select) {
          const address = originAddress(displayedOrigins[Number(select.dataset.originSelect)]);
          if (address) applyPlanAddressPick(getPlanAddressRequest().kind, 'frequent', address);
        }
        return;
      }
      if (suppressOriginSwipeClick) {
        if (e.target.closest('.origin-swipe')) {
          e.preventDefault();
          e.stopPropagation();
        }
        suppressOriginSwipeClick = false;
        return;
      }
      if (openOriginSwipeEl && !e.target.closest('.origin-swipe-delete')) {
        closeOriginSwipe(openOriginSwipeEl);
        return;
      }
      const btn = e.target.closest('[data-origin-delete]');
      if (!btn) return;
      const idx = Number(btn.dataset.originDelete);
      const origins = [...displayedOrigins];
      origins.splice(idx, 1);
      try { await saveOrigins(origins); } catch (err) {
        if (!settingsActive()) return;
        showError('origin-error', err.message);
      }
    });

    const originSwipePoint = (event) => {
      if (event.touches && event.touches[0]) return event.touches[0];
      if (event.changedTouches && event.changedTouches[0]) return event.changedTouches[0];
      return event;
    };

    const onOriginSwipeStart = (event) => {
      const swipe = event.target.closest('.origin-swipe');
      if (!swipe) {
        if (openOriginSwipeEl) closeOriginSwipe(openOriginSwipeEl);
        return;
      }
      if (event.target.closest('.origin-swipe-delete')) return;
      if (openOriginSwipeEl && openOriginSwipeEl !== swipe) closeOriginSwipe(openOriginSwipeEl);
      const pt = originSwipePoint(event);
      originSwipeTracking = {
        el: swipe,
        startX: pt.clientX,
        startY: pt.clientY,
        dx: 0,
        dy: 0,
        moved: false,
        locked: '',
        startedOpen: swipe.classList.contains('is-open'),
      };
    };

    const onOriginSwipeMove = (event) => {
      if (!originSwipeTracking) return;
      const pt = originSwipePoint(event);
      const dx = pt.clientX - originSwipeTracking.startX;
      const dy = pt.clientY - originSwipeTracking.startY;
      originSwipeTracking.dx = dx;
      originSwipeTracking.dy = dy;
      if (!originSwipeTracking.locked) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        originSwipeTracking.locked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      }
      if (originSwipeTracking.locked !== 'x') return;
      originSwipeTracking.moved = true;
      if (event.cancelable) event.preventDefault();
      const row = originSwipeRow(originSwipeTracking.el);
      if (!row) return;
      originSwipeTracking.el.classList.add('is-swiping');
      const base = originSwipeTracking.startedOpen ? -72 : 0;
      let offset = base + dx;
      if (offset > 0) offset = 0;
      if (offset < -80) offset = -80;
      row.style.transform = `translateX(${offset}px)`;
      const del = originSwipeDelete(originSwipeTracking.el);
      if (del) {
        const p = Math.max(0, Math.min(1, -offset / 72));
        del.style.opacity = String(p);
      }
    };

    const onOriginSwipeEnd = () => {
      if (!originSwipeTracking) return;
      const { el, dx, moved, locked, startedOpen } = originSwipeTracking;
      const row = originSwipeRow(el);
      const del = originSwipeDelete(el);
      el.classList.remove('is-swiping');
      if (row) row.style.transform = '';
      if (del) del.style.opacity = '';
      if (locked === 'x' && moved) {
        const base = startedOpen ? -72 : 0;
        const final = base + dx;
        if (final < -36) openOriginSwipe(el);
        else closeOriginSwipe(el);
      } else if (!moved && startedOpen) {
        closeOriginSwipe(el);
      }
      if ((locked === 'x' && moved) || (!moved && startedOpen)) {
        suppressOriginSwipeClick = true;
        clearTimeout(swipeTimer);
        swipeTimer = setTimeout(() => { suppressOriginSwipeClick = false; }, 350);
      }
      originSwipeTracking = null;
    };

    listen(originList, 'touchstart', onOriginSwipeStart, { passive: true });
    listen(originList, 'touchmove', onOriginSwipeMove, { passive: false });
    listen(originList, 'touchend', onOriginSwipeEnd);
    listen(originList, 'touchcancel', onOriginSwipeEnd);
    listen(originList, 'mousedown', onOriginSwipeStart);
    listen(originList,
      'click',
      (e) => {
        if (!suppressOriginSwipeClick) return;
        if (e.target.closest('.origin-swipe')) {
          e.preventDefault();
          e.stopPropagation();
          suppressOriginSwipeClick = false;
        }
      },
      true,
    );

    let tmap = null, mapAdapter = null, pickerMapRatio = 0.55, myLocationMarker = null, currentPos = null;
    let mapConfigPromise = null, configReady = false;
    let cancelScript = null;
    const MAP_RATIO_MIN = 0.3; // 列表最多 70%
    const MAP_RATIO_MAX = 0.6; // 列表最少 40%
    const MAP_LOAD_TIMEOUT = 15000;
    const mapConfig = () => {
      // 不要把请求失败伪装成“未配置 Key”：服务器离线或未登录时，地图页应
      // 显示真实的连接/认证错误；同时清掉缓存，恢复后还能重试。
      if (!mapConfigPromise) {
        const version = mapVersion;
        mapConfigPromise = remoteApi('/api/map/config').then(config => {
          if (version === mapVersion) configReady = true;
          return config;
        }).catch((err) => {
          if (version === mapVersion) mapConfigPromise = null;
          throw err;
        });
      }
      return mapConfigPromise;
    };
    function loadMapScript(src, label, callback) {
      return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        let done = false;
        function finish(error) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          cancelScript = null;
          script.onload = script.onerror = null;
          script.remove();
          if (callback) delete window[callback];
          if (error) reject(error);
          else resolve();
        }
        const timer = setTimeout(() => {
          const error = new Error(t('settings.mapScriptTimeout', { name: label }));
          error.retryHint = true;
          finish(error);
        }, MAP_LOAD_TIMEOUT);
        cancelScript = () => finish(new DOMException('Picker closed', 'AbortError'));
        if (callback) window[callback] = () => finish();
        else script.onload = () => finish();
        script.src = src;
        script.onerror = () => finish(new Error(t('settings.mapScriptFailed', { name: label })));
        document.head.appendChild(script);
      });
    }
    const myLocationIcon = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><circle cx="9" cy="9" r="7" fill="#2f7cff" stroke="white" stroke-width="3"/></svg>');
    const adapters = {
      amap: {
        async load(version) {
          if (typeof window.AMap?.Map === 'function') return;
          const cfg = await mapConfig();
          if (!pickerActive(version)) return;
          if (!cfg.amapKey) throw new Error(t('settings.mapKeyMissing', { name: t('settings.mapAmapFullName') }));
          await loadMapScript(`https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(cfg.amapKey)}`, t('settings.mapAmapFullName'));
        },
        latLng: (lat, lng) => [lng, lat],
        create(el, center, zoom) {
          return new window.AMap.Map(el, {
            center, zoom, viewMode: '2D', pitch: 0, rotation: 0,
            resizeEnable: true, showLabel: false,
          });
        },
        bindMove(map, onMove) {
          unbindMap = () => {
            map.off?.('moveend', onMove);
            map.off?.('zoomend', onMove);
          };
          map.on('moveend', onMove);
          map.on('zoomend', onMove);
        },
        setSatellite(map, enabled) {
          const TileLayer = window.AMap?.TileLayer;
          if (!TileLayer) return;
          let layers = map.__redPandaLayers;
          if (!layers) {
            layers = {
              enabled: false,
              satellite: typeof TileLayer.Satellite === 'function' ? new TileLayer.Satellite() : null,
              roadNet: typeof TileLayer.RoadNet === 'function' ? new TileLayer.RoadNet() : null,
            };
            map.__redPandaLayers = layers;
          }
          if (layers.enabled === enabled) return;
          layers.enabled = enabled;
          [layers.satellite, layers.roadNet].forEach((layer) => {
            if (!layer) return;
            try {
              if (enabled) map.add(layer);
              else map.remove(layer);
            } catch {}
          });
        },
        center(map) {
          const c = map.getCenter();
          return { lat: c.getLat(), lng: c.getLng() };
        },
        setCenter(map, lat, lng, zoom) {
          map.setCenter([lng, lat]);
          if (zoom) map.setZoom(zoom);
        },
        resize(map) { if (map && typeof map.resize === 'function') map.resize(); },
        marker(map, lat, lng) {
          return new window.AMap.Marker({
            map,
            position: [lng, lat],
            icon: new window.AMap.Icon({
              image: myLocationIcon,
              size: new window.AMap.Size(18, 18),
              imageSize: new window.AMap.Size(18, 18),
            }),
          });
        },
        updateMarker(marker, lat, lng) { marker.setPosition([lng, lat]); },
      },
      google: {
        async load(version) {
          if (typeof window.google?.maps?.Map === 'function') return;
          if (typeof window.google?.maps?.importLibrary === 'function') {
            await window.google.maps.importLibrary('maps');
            if (typeof window.google?.maps?.Map === 'function') return;
          }
          const cfg = await mapConfig();
          if (!pickerActive(version)) return;
          if (!cfg.googleKey) throw new Error(t('settings.mapKeyMissing', { name: 'Google Maps' }));
          const callback = `__redpandaGoogleMapsReady_${++mapScriptSeq}`;
          await loadMapScript(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(cfg.googleKey)}&v=weekly&loading=async&callback=${callback}`, 'Google Maps', callback);
          if (typeof window.google?.maps?.Map !== 'function' && typeof window.google?.maps?.importLibrary === 'function') {
            await window.google.maps.importLibrary('maps');
          }
        },
        latLng: (lat, lng) => ({ lat, lng }),
        create(el, center, zoom) {
          return new window.google.maps.Map(el, {
            center, zoom, disableDefaultUI: true, clickableIcons: false, gestureHandling: 'greedy',
          });
        },
        bindMove(map, onMove) {
          const listener = map.addListener('idle', onMove);
          unbindMap = () => listener?.remove();
        },
        setSatellite(map, enabled) {
          const maps = window.google?.maps;
          if (!maps?.MapTypeId) return;
          map.setMapTypeId(enabled ? maps.MapTypeId.HYBRID : maps.MapTypeId.ROADMAP);
        },
        center(map) {
          const c = map.getCenter();
          return { lat: c.lat(), lng: c.lng() };
        },
        setCenter(map, lat, lng, zoom) {
          map.setCenter({ lat, lng });
          if (zoom) map.setZoom(zoom);
        },
        resize(map) { if (window.google?.maps?.event) window.google.maps.event.trigger(map, 'resize'); },
        marker(map, lat, lng) {
          return new window.google.maps.Marker({
            map,
            position: { lat, lng },
            icon: {
              url: myLocationIcon,
              scaledSize: new window.google.maps.Size(18, 18),
              anchor: new window.google.maps.Point(9, 9),
            },
          });
        },
        updateMarker(marker, lat, lng) { marker.setPosition({ lat, lng }); },
      },
    };

    const picker = document.getElementById('origin-picker');
    if (picker) picker._session = session;
    const pickerBody = document.getElementById('origin-picker-body');
    const poisEl = document.getElementById('origin-picker-pois');
    const mapEl = document.getElementById('origin-picker-map');
    const mapWrap = mapEl?.parentElement;
    const listPanel = document.querySelector('.origin-picker-list-panel');
    const dragEl = document.getElementById('origin-picker-drag');
    const confirmBtn = document.getElementById('origin-picker-confirm');
    const searchInput = document.getElementById('origin-picker-query');
    const searchResults = document.getElementById('origin-picker-search-results');
    const layerBtn = document.getElementById('origin-picker-layer');
    let selectedPoi = null, nearbyPois = [], suppressMove = false, moveTimer = null, searchSeq = 0, nearbySeq = 0;
    let confirming = false;

    let switchingProvider = null, loadingProvider = null;
    let unbindMap = null, finishDrag = null;
    let mapVersion = 0;
    const pickerActive = version => version === mapVersion && settingsActive() && !picker.hidden;
    const mapTimers = new Set();
    function deferMap(callback, delay = 0) {
      const version = mapVersion;
      const timer = setTimeout(() => {
        mapTimers.delete(timer);
        if (pickerActive(version)) return callback();
      }, delay);
      mapTimers.add(timer);
      return timer;
    }
    function cancelMapTimer(timer) {
      clearTimeout(timer);
      mapTimers.delete(timer);
    }
    function clearMap() {
      // 定位和已发出的网络请求可能迟到，必须先使旧回调失效。
      mapVersion++;
      if (!configReady) mapConfigPromise = null;
      nearbySeq++;
      searchSeq++;
      for (const timer of mapTimers) clearTimeout(timer);
      mapTimers.clear();
      cancelScript?.();
      finishDrag?.();
      listGesture = null;
      locating = suppressMove = confirming = false;
      loadingProvider = switchingProvider = null;
      try { unbindMap?.(); } catch {}
      try { myLocationMarker?.setMap?.(null); } catch {}
      try { tmap?.destroy?.(); } catch {}
      tmap = mapAdapter = unbindMap = myLocationMarker = currentPos = null;
      selectedPoi = null;
      nearbyPois = [];
      if (confirmBtn) confirmBtn.disabled = true;
      if (searchResults) {
        searchResults.hidden = true;
        searchResults._pois = [];
      }
      if (mapEl) mapEl.innerHTML = '';
    }
    function setMapStatus(message) {
      if (!mapWrap) return;
      if (message) {
        mapWrap.dataset.mapStatus = message;
        mapWrap.classList.add('has-status');
      } else {
        delete mapWrap.dataset.mapStatus;
        mapWrap.classList.remove('has-status');
      }
    }
    function providerLabel(provider) {
      return provider === 'google' ? 'Google Maps' : t('settings.mapAmapFullName');
    }
    function syncMapProviderButtons() {
      picker.querySelectorAll('[data-map-provider]').forEach((btn) => {
        const switching = btn.dataset.mapProvider === switchingProvider;
        btn.classList.toggle('active', btn.dataset.mapProvider === currentMapProvider());
        btn.classList.toggle('switching', switching);
        btn.setAttribute('aria-busy', switching ? 'true' : 'false');
      });
    }
    function syncMapLayerButton() {
      if (!layerBtn) return;
      const satellite = currentMapLayer() === 'satellite';
      const text = layerBtn.querySelector('.origin-picker-layer-text');
      layerBtn.classList.toggle('is-satellite', satellite);
      layerBtn.setAttribute('aria-label', t(satellite ? 'settings.mapLayerSwitchToStandard' : 'settings.mapLayerSwitchToSatellite'));
      if (text) text.textContent = satellite ? t('settings.mapLayerSatellite') : t('settings.mapLayerStandard');
    }
    function applyMapLayer() {
      if (!tmap || !mapAdapter || typeof mapAdapter.setSatellite !== 'function') return;
      try { mapAdapter.setSatellite(tmap, currentMapLayer() === 'satellite'); } catch {}
    }
    function toggleMapLayer() {
      const next = currentMapLayer() === 'satellite' ? 'standard' : 'satellite';
      saveMapLayer(next);
      syncMapLayerButton();
      if (tmap && mapAdapter && typeof mapAdapter.setSatellite === 'function') {
        try { mapAdapter.setSatellite(tmap, next === 'satellite'); }
        catch { toast(t('settings.mapLayerFailed'), 'error'); return; }
      }
      toast(t('settings.mapLayerSwitched', { name: t(next === 'satellite' ? 'settings.mapLayerSatellite' : 'settings.mapLayerStandard') }));
    }
    function onMapMove() {
      if (suppressMove || switchingProvider) return;
      cancelMapTimer(moveTimer);
      moveTimer = deferMap(() => {
        const c = mapAdapter?.center(tmap);
        if (c) fetchNearby(c.lat, c.lng);
      }, 300);
    }
    function createPickerMap() {
      if (!mapEl || !mapAdapter || tmap) return;
      const version = mapVersion;
      tmap = mapAdapter.create(mapEl, mapAdapter.latLng(39.908823, 116.397470), 16);
      mapAdapter.bindMove(tmap, () => {
        if (pickerActive(version)) onMapMove();
      });
      applyMapLayer();
    }
    function showPickerStatus(message, isError = false) {
      if (!poisEl) return;
      poisEl.innerHTML = `<p class="${isError ? 'form-error' : 'origin-empty'}">${esc(message)}</p>`;
    }
    function pickerErrorMessage(err, fallbackKey) {
      if (err?.retryHint) return err.message;
      const msg = err?.message || t(fallbackKey);
      return `${msg}${t('settings.retrySuffix')}`;
    }
    function refreshCurrentMap() {
      if (!picker || picker.hidden) return;
      hideError('origin-error');
      if (searchResults) searchResults.hidden = true;
      if (!mapAdapter || !tmap) { openPicker(); return; }
      setMapStatus('');
      showPickerStatus(t('settings.originNearbyLoading'));
      const c = mapAdapter.center(tmap);
      if (c) fetchNearby(c.lat, c.lng);
      else locateCurrent();
    }
    function switchMapProvider(provider) {
      const next = String(provider || '').toLowerCase();
      if (!settingsActive() || picker.hidden || !MAP_PROVIDERS.includes(next) || next === loadingProvider) return;
      if (next === currentMapProvider()) { refreshCurrentMap(); return; }
      localStorage.setItem(STORAGE.mapProvider, next);
      loadPickerMap(next, true);
    }
    picker.querySelectorAll('[data-map-provider]').forEach((btn) => {
      listen(btn, 'click', () => switchMapProvider(btn.dataset.mapProvider));
    });
    syncMapProviderButtons();
    syncMapLayerButton();

    function applyPickerRatio() {
      if (!pickerBody || !mapWrap || !listPanel) return;
      pickerMapRatio = Math.max(MAP_RATIO_MIN, Math.min(MAP_RATIO_MAX, pickerMapRatio));
      const h = pickerBody.clientHeight || 400;
      const dragH = dragEl ? dragEl.offsetHeight : 18;
      const mapH = Math.max(100, Math.min(h - 100 - dragH, Math.round((h - dragH) * pickerMapRatio)));
      mapWrap.style.height = mapH + 'px';
      listPanel.style.height = (h - mapH - dragH) + 'px';
      if (tmap && mapAdapter) deferMap(() => { try { mapAdapter.resize(tmap); } catch {} });
    }
    listen(dragEl, 'pointerdown', (e) => {
      if (picker.hidden || !settingsActive()) return;
      e.preventDefault();
      finishDrag?.();
      const startY = e.clientY, startRatio = pickerMapRatio;
      const onMove = (ev) => {
        const h = pickerBody.clientHeight || 400;
        const dy = ev.clientY - startY;
        pickerMapRatio = Math.max(MAP_RATIO_MIN, Math.min(MAP_RATIO_MAX, startRatio + dy / h));
        applyPickerRatio();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        finishDrag = null;
      };
      finishDrag = onUp;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    // 列表上划：分界线上移，列表最多占 70%；列表下划且已到顶：分界线下移，列表最少占 40%
    let listGesture = null;
    const onListTouchStart = (e) => {
      if (!poisEl || e.touches.length !== 1) return;
      listGesture = { y: e.touches[0].clientY, startRatio: pickerMapRatio, mode: null, atTopOnStart: poisEl.scrollTop <= 0 };
    };
    const onListTouchMove = (e) => {
      if (!listGesture || e.touches.length !== 1) return;
      const y = e.touches[0].clientY;
      const dy = y - listGesture.y;
      const h = pickerBody?.clientHeight || 400;
      // 上划（dy < 0）=> 扩大列表（减小地图比例）
      if (dy < -6) {
        if (listGesture.mode === 'scrollDown') return;
        if (pickerMapRatio > MAP_RATIO_MIN || listGesture.mode === 'expand') {
          listGesture.mode = 'expand';
          pickerMapRatio = Math.max(MAP_RATIO_MIN, listGesture.startRatio + dy / h);
          applyPickerRatio();
          if (e.cancelable) e.preventDefault();
          return;
        }
      }
      // 下划（dy > 0）且列表在顶部 => 缩小列表（增大地图比例）
      if (dy > 6) {
        if (listGesture.mode === 'expand') {
          // 允许从展开手势回拉
          pickerMapRatio = Math.min(MAP_RATIO_MAX, listGesture.startRatio + dy / h);
          applyPickerRatio();
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (poisEl.scrollTop <= 0 && (pickerMapRatio < MAP_RATIO_MAX || listGesture.mode === 'shrink')) {
          listGesture.mode = 'shrink';
          pickerMapRatio = Math.min(MAP_RATIO_MAX, listGesture.startRatio + dy / h);
          applyPickerRatio();
          if (e.cancelable) e.preventDefault();
          return;
        }
        if (listGesture.mode !== 'expand') listGesture.mode = 'scrollDown';
      }
    };
    const onListTouchEnd = () => { listGesture = null; };
    listen(poisEl, 'touchstart', onListTouchStart, { passive: true });
    listen(poisEl, 'touchmove', onListTouchMove, { passive: false });
    listen(poisEl, 'touchend', onListTouchEnd, { passive: true });
    listen(poisEl, 'touchcancel', onListTouchEnd, { passive: true });

    function setMyLocation(lat, lng) {
      if (!tmap || !mapAdapter || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      currentPos = { lat, lng };
      if (!myLocationMarker) {
        myLocationMarker = mapAdapter.marker(tmap, lat, lng);
      } else {
        mapAdapter.updateMarker(myLocationMarker, lat, lng);
      }
    }

    function renderPois(pois, selectedId) {
      nearbyPois = pois || [];
      if (!poisEl) return;
      poisEl.innerHTML = nearbyPois.map((p, i) => {
        const active = (selectedId != null ? (p.id && p.id === selectedId) || (!p.id && selectedId === i) : i === 0) ? ' active' : '';
        const dist = p.distance != null ? `<span class="poi-dist">${p.distance < 1000 ? Math.round(p.distance) + 'm' : (p.distance/1000).toFixed(1)+'km'}</span>` : '';
        return `<button type="button" class="origin-poi${active}" data-poi-index="${i}"><div class="poi-main"><strong>${esc(p.name || t('settings.positionFallback'))}</strong><small>${esc(p.address || '')}</small></div>${dist}<span class="poi-check">✓</span></button>`;
      }).join('') || `<p class="origin-empty">${esc(t('settings.originNoNearby'))}</p>`;
      if (nearbyPois.length) {
        let idx = 0;
        if (selectedId != null) {
          idx = nearbyPois.findIndex((p, i) => (p.id && p.id === selectedId) || (!p.id && selectedId === i));
          if (idx < 0) idx = 0;
        }
        selectedPoi = nearbyPois[idx] || null;
        confirmBtn.disabled = !selectedPoi;
      } else { selectedPoi = null; confirmBtn.disabled = true; }
    }
    listen(poisEl, 'click', (e) => {
      const btn = e.target.closest('[data-poi-index]');
      if (!btn) return;
      const poi = nearbyPois[Number(btn.dataset.poiIndex)];
      if (!poi) return;
      selectedPoi = poi; confirmBtn.disabled = false;
      renderPois(nearbyPois, poi.id || Number(btn.dataset.poiIndex));
    });

    async function fetchNearby(lat, lng) {
      if (!settingsActive() || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const seq = ++nearbySeq;
      const point = { lat, lng, provider: currentMapProvider() };
      try {
        const [nearbyRes, reverseRes] = await Promise.allSettled([
          remoteApi('/api/me/usual-origin/nearby', { method: 'POST', body: point }),
          remoteApi('/api/me/usual-origin/reverse', { method: 'POST', body: { ...point, includePois: false } }),
        ]);
        if (!settingsActive() || seq !== nearbySeq) return;
        if (nearbyRes.status === 'rejected' && reverseRes.status === 'rejected') {
          throw nearbyRes.reason || reverseRes.reason;
        }
        const pois = nearbyRes.status === 'fulfilled' && Array.isArray(nearbyRes.value.pois) ? nearbyRes.value.pois : [];
        pois.sort((a,b) => (a.distance ?? 1e9) - (b.distance ?? 1e9));
        const rev = reverseRes.status === 'fulfilled' ? (reverseRes.value || {}) : {};
        const centerAddr = rev.address || [rev.component?.province, rev.component?.city, rev.component?.district, rev.component?.street, rev.component?.street_number].filter(Boolean).join('') || `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
        const centerPoi = {
          id: '__center__',
          name: '',
          address: centerAddr,
          lat,
          lng,
          distance: 0,
          province: rev.component?.province || '',
          city: rev.component?.city || '',
          district: rev.component?.district || '',
        };
        const list = [centerPoi, ...pois.filter(p => p && p.id !== '__center__')];
        renderPois(list, selectedPoi?.id || '__center__');
      } catch (err) {
        if (!settingsActive() || seq !== nearbySeq) return;
        selectedPoi = null;
        nearbyPois = [];
        confirmBtn.disabled = true;
        if (poisEl) poisEl.innerHTML = `<p class="form-error">${esc(err?.localized ? err.message : t('settings.originNearbyFailed'))}</p>`;
      }
    }

    function locateTo(lat, lng, zoom = 17) {
      if (!tmap || !mapAdapter) return;
      suppressMove = true;
      try {
        mapAdapter.setCenter(tmap, lat, lng, zoom);
      } catch {}
      deferMap(() => { suppressMove = false; fetchNearby(lat, lng); });
    }
    let locating = false;
    function fallbackCenterNearby() {
      const c = tmap && mapAdapter ? mapAdapter.center(tmap) : null;
      if (c) fetchNearby(c.lat, c.lng);
    }
    function locateCurrent(moveToKnown = false) {
      if (!tmap) return;
      if (moveToKnown && currentPos) {
        locateTo(currentPos.lat, currentPos.lng, 17);
        toast(t('settings.originAtCurrent'));
        return;
      }
      if (!navigator.geolocation) {
        toast(t('settings.originLocationUnsupported'), 'error');
        fallbackCenterNearby();
        return;
      }
      if (locating) return;
      const version = mapVersion;
      locating = true;
      toast(t('settings.originLocating'));
      navigator.geolocation.getCurrentPosition((pos) => {
        if (!pickerActive(version)) return;
        locating = false;
        setMyLocation(pos.coords.latitude, pos.coords.longitude);
        locateTo(pos.coords.latitude, pos.coords.longitude, 17);
      }, (err) => {
        if (!pickerActive(version)) return;
        locating = false;
        if (currentPos) {
          locateTo(currentPos.lat, currentPos.lng, 17);
          toast(t('settings.originAtCurrent'));
        } else {
          toast(t('settings.originLocationFailed'), 'error');
          fallbackCenterNearby();
        }
      }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 });
    }

    function openPicker() {
      if (!settingsActive() || !picker || !mapEl || loadingProvider) return;
      picker.hidden = false;
      applyPickerRatio();
      loadPickerMap(currentMapProvider(), false);
    }

    async function loadPickerMap(provider, switching) {
      clearMap();
      const version = mapVersion;
      loadingProvider = provider;
      if (switching) switchingProvider = provider;
      syncMapProviderButtons();
      hideError('origin-error');
      if (searchInput) searchInput.value = '';
      setMapStatus(switching ? t('settings.mapLoading', { name: providerLabel(provider) }) : t('settings.originMapLoading'));
      showPickerStatus(t(switching ? 'settings.originSwitching' : 'settings.originMapLoading'));
      try {
        await adapters[provider].load(version);
      } catch (err) {
        if (!pickerActive(version)) return;
        const msg = pickerErrorMessage(err, 'settings.originMapLoadFailed');
        setMapStatus(msg);
        showPickerStatus(msg, true);
        return;
      } finally {
        if (pickerActive(version)) {
          loadingProvider = switchingProvider = null;
          syncMapProviderButtons();
        }
      }
      if (!pickerActive(version) || currentMapProvider() !== provider) return;
      mapAdapter = adapters[provider];
      try {
        setMapStatus('');
        showPickerStatus(t('settings.originNearbyLoading'));
        createPickerMap();
        applyPickerRatio();
        deferMap(applyPickerRatio);
        locateCurrent();
      } catch (err) {
        clearMap();
        const msg = pickerErrorMessage(err, 'settings.originMapInitFailed');
        setMapStatus(msg);
        showPickerStatus(msg, true);
      }
    }

    function closePicker() {
      picker.hidden = true;
      clearMap();
      lastPickerActionAt = 0;
      syncMapProviderButtons();
    }
    listen(document.getElementById('origin-add'), 'click', openPicker);
    async function confirmPick() {
      const version = mapVersion;
      if (confirming) return;
      if (!selectedPoi) { toast(t('settings.originNeedSelect')); return; }
      const origin = { name: selectedPoi.name || '', address: selectedPoi.address || '', lat: selectedPoi.lat, lng: selectedPoi.lng, province: selectedPoi.province || '', city: selectedPoi.city || '', district: selectedPoi.district || '' };
      // 聊天里选择「新的位置」时，确认选点只回填选项，不直接写进常用地址。
      if (getPlanAddressRequest()?.source === 'new') {
        closePicker();
        applyPlanAddressPick(getPlanAddressRequest().kind, 'new', origin);
        return;
      }
      confirming = true;
      if (confirmBtn) confirmBtn.disabled = true;
      try {
        await saveOrigins([...displayedOrigins, origin]);
        if (!pickerActive(version)) return;
        toast(t('settings.originSaved'));
        closePicker();
      } catch (err) {
        if (pickerActive(version)) toast(err.message, 'error');
      } finally {
        confirming = false;
        if (pickerActive(version) && confirmBtn) confirmBtn.disabled = !selectedPoi;
      }
    }
    let lastPickerActionAt = 0;
    const handlePickerAction = (e) => {
      if (!settingsActive() || picker.hidden || !picker.contains(e.target)) return false;
      const actionBtn = e.target.closest('#origin-picker-back, #origin-picker-locate, #origin-picker-layer, #origin-picker-confirm');
      if (!actionBtn) return false;
      e.preventDefault(); e.stopPropagation();
      const now = Date.now();
      if (now - lastPickerActionAt < 450) return true;
      lastPickerActionAt = now;
      if (actionBtn.closest('#origin-picker-back')) {
        closePicker();
        if (getPlanAddressRequest()?.source === 'new') cancelPlanAddressPick();
        return true;
      }
      if (actionBtn.closest('#origin-picker-locate')) { locateCurrent(true); return true; }
      if (actionBtn.closest('#origin-picker-layer')) { toggleMapLayer(); return true; }
      if (actionBtn.closest('#origin-picker-confirm')) { confirmPick(); return true; }
    };
    listen(picker, 'click', handlePickerAction, true);
    listen(picker, 'pointerup', handlePickerAction);
    listen(picker, 'touchend', handlePickerAction, { capture: true, passive: false });

    listen(searchInput, 'input', () => {
      const q = (searchInput.value || '').trim();
      const seq = ++searchSeq;
      cancelMapTimer(searchInput._timer);
      if (!q) { if (searchResults) searchResults.hidden = true; return; }
      searchInput._timer = deferMap(async () => {
        if (!settingsActive() || seq !== searchSeq) return;
        try {
          const c = tmap && mapAdapter ? mapAdapter.center(tmap) : null;
          const body = { keyword: q, provider: currentMapProvider() };
          if (c) { body.lat = c.lat; body.lng = c.lng; }
          const data = await remoteApi('/api/me/usual-origin/search', { method: 'POST', body });
          if (!settingsActive() || seq !== searchSeq) return;
          const pois = Array.isArray(data.pois) ? data.pois : [];
          if (!searchResults) return;
          searchResults.innerHTML = pois.map((p, i) => `<button type="button" class="origin-poi" data-search-index="${i}"><div class="poi-main"><strong>${esc(p.name||'')}</strong><small>${esc(p.address||'')}</small></div></button>`).join('') || `<p class="origin-empty">${esc(t('settings.originNoSearchResults'))}</p>`;
          searchResults._pois = pois;
          searchResults.hidden = false;
        } catch {}
      }, 350);
    });
    listen(searchResults, 'click', (e) => {
      const btn = e.target.closest('[data-search-index]');
      if (!btn) return;
      const poi = (searchResults._pois || [])[Number(btn.dataset.searchIndex)];
      if (!poi || !tmap) return;
      if (searchResults) searchResults.hidden = true;
      if (searchInput) searchInput.value = poi.name || '';
      if (Number.isFinite(poi.lat) && Number.isFinite(poi.lng)) {
        locateTo(poi.lat, poi.lng, 17);
        selectedPoi = poi;
      }
    });

    // 从聊天选项跳过来时，地图选点页直接打开，确认后回到聊天选项列表。
    if (getPlanAddressRequest()?.source === 'new' && picker) {
      openPicker();
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      closePicker();
      clearTimeout(swipeTimer);
      resetOriginSwipe();
      unbind.forEach(remove => remove());
    }
    return { dispose, closePicker };
  };
})();
