'use strict';

(window.RedPanda = window.RedPanda || {}).createMemories = function createMemories({
  app, state, ApiError, localRepository, getLocale, t, esc, fmtDate, fmtDay, toast, setBusy,
  navigate, remoteApi, renderInlineConfirm, showInlineConfirm, ensureServer, topbar,
  journeyRange, journeyDestinations, currentPage,
}) {
  // ---- 回忆 -----------------------------------------------------------------

  /** 回忆列表里的一段行程：名字、时间、已经攒下的回忆。 */
  function memoryJourneyCard(journey, count, thumbs) {
    const { depart, ret } = journeyRange(journey);
    const countKey = count === 1 ? 'memories.countOne' : 'memories.count';
    const when = depart ? fmtDay(depart) : fmtDay(journey.updated_at);
    const range = ret ? `${fmtDay(depart)} – ${fmtDay(ret)}` : when;
    const preview = thumbs.length
      ? `<span class="memory-thumbs">${thumbs
          .map(
            (media) =>
              `<img src="${esc(mediaUrl(media))}" alt="" loading="lazy" />`,
          )
          .join('')}</span>`
      : '';
    return `
      <button class="memory-card" data-memory-journey="${esc(journey.id)}">
        <span class="memory-card-top">
          <span class="memory-card-name">${esc(journey.name)}</span>
          <span class="memory-card-date">${esc(range)}</span>
        </span>
        ${preview}
        <span class="memory-card-count">${
          count ? t(countKey, { n: count }) : t('memories.noCount')
        }</span>
      </button>`;
  }

  function mediaUrl(media) {
    if (!media?.url) return '';
    return media.url;
  }

  /** 回忆页：挑一段走过的行程，给它添上照片、视频和文字。 */
  function renderMemories() {
    state.memoryJourneyId = null;
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        <main class="page has-nav">
          <h1 class="page-title">${t('memories.title')}</h1>
          <p class="page-sub">${t('memories.sub')}</p>
          <div class="memory-list" id="memory-list">
            <div class="skeleton-card"></div>
            <div class="skeleton-card"></div>
          </div>
        </main>
      </div>`;

    const list = document.getElementById('memory-list');
    const active = () => current() && Boolean(list?.isConnected);
    localRepository.memoryOverview(active)
      .then(({ journeys, counts, thumbsByJourney }) => {
        if (!active()) return;
        state.journeys = journeys;
        if (!journeys.length) {
          list.innerHTML = `
            <div class="empty">
              <span class="empty-mark">${t('memories.emptyMark')}</span>
              <p>${t('memories.noJourney')}</p>
              <p class="muted">${t('memories.emptySub')}</p>
            </div>`;
          return;
        }
        // 已经走过的行程排在前面，还在路上的行程放在后面。
        const now = Date.now();
        const sorted = journeys.slice().sort((a, b) => {
          const end = (journey) => {
            const { ret } = journeyRange(journey);
            const time = ret ? Date.parse(ret) : NaN;
            return Number.isFinite(time) ? time : now;
          };
          return end(a) - end(b);
        });
        list.innerHTML = sorted
          .map((journey) =>
            memoryJourneyCard(
              journey,
              counts?.[journey.id] ?? 0,
              thumbsByJourney.get(String(journey.id)) ?? [],
            ),
          )
          .join('');
        list.querySelectorAll('[data-memory-journey]').forEach((card) => {
          card.addEventListener('click', () => navigate(`#/memories/${card.dataset.memoryJourney}`));
        });
      })
      .catch((error) => {
        if (!active()) return;
        list.innerHTML = `
            <div class="empty">
              <p>${esc(error.message)}</p>
              <button class="btn ghost" data-action="retry-memories">${t('common.retry')}</button>
            </div>`;
      });
  }

  /** 一条回忆：文字 + 照片 / 视频。 */
  function memoryItemMarkup(memory) {
    const photos = (memory.media || []).filter((media) => media.kind === 'image');
    const videos = (memory.media || []).filter((media) => media.kind === 'video');
    return `
      <article class="memory-item">
        ${memory.note ? `<p class="memory-note">${esc(memory.note)}</p>` : ''}
        ${
          photos.length
            ? `<div class="memory-grid">${photos
                .map(
                  (media) =>
                    `<img src="${esc(mediaUrl(media))}" alt="" loading="lazy" />`,
                )
                .join('')}</div>`
            : ''
        }
        ${
          videos.length
            ? `<div class="memory-videos">${videos
                .map(
                  (media) =>
                    `<video src="${esc(mediaUrl(media))}" controls preload="metadata" playsinline></video>`,
                )
                .join('')}</div>`
            : ''
        }
        <div class="memory-item-foot">
          <span class="memory-time">${esc(fmtDate(memory.createdAt))}</span>
          <button class="link subtle" data-action="memory-delete" data-memory-id="${esc(memory.id)}">
            ${t('detail.delete')}
          </button>
        </div>
      </article>`;
  }

  /** 某段行程的回忆详情：写回忆、放照片、生成旅行回忆。 */
  function renderMemoryDetail(id) {
    state.memoryJourneyId = id;
    const current = currentPage();
    app.innerHTML = `
      <div class="screen">
        ${topbar({ title: t('memories.title'), back: true })}
        <main class="page has-nav" id="memory-detail">
          <div class="skeleton-block"></div>
        </main>
        <div id="delete-confirm" class="inline-confirm-host" hidden></div>
      </div>`;
    renderInlineConfirm();

    const page = document.getElementById('memory-detail');
    return localRepository.readMemories(id, { isCurrent: () => current() && page.isConnected })
      .then(({ journey, memories }) => {
        if (!current() || !page.isConnected) return;
        // Keep the actual key type for writes, even if the route used text.
        state.memoryJourneyId = journey.id;
        page.innerHTML = `
          <p class="eyebrow">${esc(journeyRange(journey).depart ? fmtDay(journeyRange(journey).depart) : '')}</p>
          <h1 class="page-title">${esc(journey.name)}</h1>
          ${
            journeyDestinations(journey)
              ? `<p class="page-sub">${esc(journeyDestinations(journey))}</p>`
              : ''
          }

          <section class="card panel" id="memory-composer">
            <h2 class="panel-title">${t('memories.addTitle')}</h2>
            <textarea id="memory-note" class="memory-input" rows="3"
              placeholder="${esc(t('memories.notePlaceholder'))}"></textarea>
            <div class="memory-actions">
              <label class="btn ghost" for="memory-files">${t('memories.pick')}</label>
              <input type="file" id="memory-files" accept="image/*,video/*" multiple hidden />
              <button class="btn primary" type="button" data-action="memory-save">${t('memories.save')}</button>
            </div>
            <label class="memory-compress-toggle">
              <input type="checkbox" id="memory-compress" checked />
              <span>${t('memories.compressPhotos')}</span>
            </label>
            <p class="memory-files" id="memory-files-list"></p>
          </section>

          <div class="memory-actions-row">
            <button class="btn ghost block" type="button" data-action="memory-recap">${t('memories.generate')}</button>
          </div>

          <section class="memory-recap" id="memory-recap" hidden>
            <div class="card panel">
              <h2 class="panel-title">${t('memories.recapTitle')}</h2>
              <p class="memory-recap-text" id="memory-recap-text"></p>
              <button class="btn ghost block" type="button" disabled>${t('memories.share')} · ${t('memories.shareSoon')}</button>
            </div>
          </section>

          <div class="memory-items" id="memory-items">
            ${
              memories.length
                ? memories.map(memoryItemMarkup).join('')
                : `<div class="empty">
                    <span class="empty-mark">${t('memories.emptyMark')}</span>
                    <p>${t('memories.emptyTitle')}</p>
                    <p class="muted">${t('memories.emptySub')}</p>
                  </div>`
            }
          </div>`;

        const fileInput = document.getElementById('memory-files');
        const fileList = document.getElementById('memory-files-list');
        fileInput?.addEventListener('change', () => {
          const files = [...(fileInput.files || [])];
          if (!fileList) return;
          fileList.textContent = files.length
            ? files.map((file) => file.name).join('、')
            : '';
        });
      })
      .catch((error) => {
        if (current() && page.isConnected) {
          page.innerHTML = `
            <div class="empty">
              <p>${esc(error.message)}</p>
              <button class="btn ghost" data-action="retry-memories">${t('common.retry')}</button>
            </div>`;
        }
      });
  }

  // Keep retry state on the current composer only. A retry appends failed
  // files to the existing memory and never writes its note a second time.
  const memoryRetries = new WeakMap();

  // A fresh file picker returns new File objects. Compare bytes only for
  // matching names and sizes on retry, without buffering a whole video.
  async function sameMemoryFile(a, b) {
    if (a === b) return true;
    if (a.name !== b.name || a.size !== b.size || a.type !== b.type) return false;
    const chunk = 1024 * 1024;
    for (let offset = 0; offset < a.size; offset += chunk) {
      const [left, right] = await Promise.all([a, b].map(file => file.slice(offset, offset + chunk).arrayBuffer()));
      const bytes = new Uint8Array(left);
      const other = new Uint8Array(right);
      for (let i = 0; i < bytes.length; i++) if (bytes[i] !== other[i]) return false;
    }
    return true;
  }

  async function saveMemory() {
    const journeyId = state.memoryJourneyId;
    const noteInput = document.getElementById('memory-note');
    const fileInput = document.getElementById('memory-files');
    const button = document.querySelector('[data-action="memory-save"]');
    if (journeyId == null || !button || button.disabled || !fileInput) return;
    const current = currentPage();
    const note = noteInput.value.trim();
    const retry = memoryRetries.get(fileInput);
    const saved = retry?.saved || [];
    const previousFiles = saved.slice();
    const files = [...fileInput.files];
    const compress = document.getElementById('memory-compress')?.checked;
    if (!note && !files.length) {
      toast(t('memories.needContent'), 'error');
      return;
    }

    setBusy(button, true, t('busy.saving'));
    let memoryId = retry?.id;
    let savedNote = retry?.note ?? '';
    let failed = 0;
    const pending = [];
    async function flushMedia() {
      if (!pending.length || !current() || !button.isConnected) return;
      const batch = pending.splice(0);
      try {
        await localRepository.appendMedia(memoryId, batch.map(item => item.blob), journeyId);
        saved.push(...batch.map(item => item.file));
      } catch (error) {
        // A failed transaction appended nothing. Fall back to individual
        // writes so one bad file or a full disk doesn't lose the entire batch.
        if (batch.length === 1 || error instanceof ApiError) {
          failed += batch.length;
          return;
        }
        for (const { file, blob } of batch) {
          if (!current() || !button.isConnected) return;
          try {
            await localRepository.appendMedia(memoryId, [blob], journeyId);
            saved.push(file);
          } catch {
            failed++;
          }
        }
      }
    }
    try {
      if (note && memoryId == null) {
        const { memory } = await localRepository.createMemory({ journeyId, note }, journeyId);
        memoryId = memory.id;
        savedNote = note;
      }
      for (const file of files) {
        try {
          let index = previousFiles.indexOf(file);
          for (let i = 0; index < 0 && i < previousFiles.length; i++) {
            if (await sameMemoryFile(previousFiles[i], file)) index = i;
          }
          if (!current() || !button.isConnected) return;
          if (index >= 0) {
            previousFiles.splice(index, 1);
            continue;
          }
          const blob = compress && window.RedPandaMedia?.compressImageBlob
            ? (await window.RedPandaMedia.compressImageBlob(file)).blob : file;
          if (!current() || !button.isConnected) return;
          if (!(blob instanceof Blob) || !blob.size) throw new Error(t('api.memoryEmpty'));
          if (memoryId == null) {
            // Persist a media-only memory and its first attachment atomically.
            const { memory } = await localRepository.createMemory({ journeyId, blob }, journeyId);
            memoryId = memory.id;
            saved.push(file);
          } else {
            pending.push({ file, blob });
            // Bound the number of compressed blobs retained before each commit.
            if (pending.length === 10) await flushMedia();
          }
        } catch {
          if (!current() || !button.isConnected) return;
          failed++;
        }
      }
      await flushMedia();
      if (!current() || !button.isConnected) return;
      if (memoryId != null && note !== savedNote && (note || saved.length)) {
        // Preserve attachment progress even if updating an edited note fails.
        memoryRetries.set(fileInput, { id: memoryId, note: savedNote, saved });
        await localRepository.updateMemory(memoryId, note, journeyId);
        if (!current() || !button.isConnected) return;
        savedNote = note;
      }
      if (failed) {
        memoryRetries.set(fileInput, { id: memoryId, note: savedNote, saved });
        toast(t('memories.uploadFailed'), 'error');
        return;
      }
      toast(t('memories.savedToast'));
      await renderMemoryDetail(journeyId);
    } catch (error) {
      if (current()) toast(error instanceof ApiError ? error.message : t('api.localWriteFailed'), 'error');
    } finally {
      setBusy(button, false);
    }
  }

  /** 让 AI 把这段行程的回忆写成一段话。 */
  async function generateRecap() {
    const journeyId = state.memoryJourneyId;
    const current = currentPage();
    const button = document.querySelector('[data-action="memory-recap"]');
    if (journeyId == null || !button || button.disabled) return;
    setBusy(button, true, t('memories.generating'));
    try {
      const { journey, memories } = await localRepository.readMemories(journeyId, { includeUrls: false });
      const media = memories.flatMap((item) => item.media || []);
      if (!current() || !(await ensureServer()) || !current() || !button.isConnected) return;
      const data = await remoteApi('/api/ai/memory-recap', {
        method: 'POST',
        body: {
          journeyId: journey.id,
          locale: getLocale(),
          context: {
            journeyName: journey.name,
            destination: journeyDestinations(journey),
            departTime: journeyRange(journey).depart,
            returnTime: journeyRange(journey).ret,
            photos: media.filter(x => x.kind === 'image').length,
            videos: media.filter(x => x.kind === 'video').length,
            notes: memories.map(x => x.note).filter(Boolean),
          },
        },
        timeout: 90000,
      });
      if (!current() || !button.isConnected) return;
      const section = document.getElementById('memory-recap');
      const text = document.getElementById('memory-recap-text');
      if (text) text.textContent = data.recap || '';
      if (section) section.hidden = false;
    } catch (error) {
      if (current() && button.isConnected) toast(error.message, 'error');
    } finally {
      setBusy(button, false);
    }
  }

  function deleteMemory(id) {
    const current = currentPage();
    const journeyId = state.memoryJourneyId;
    showInlineConfirm(() => t('memories.deleteConfirm'), async () => {
      try {
        await localRepository.deleteMemory(id, journeyId);
        if (!current()) return;
        toast(t('memories.deletedToast'));
        renderMemoryDetail(state.memoryJourneyId);
      } catch (error) {
        if (current()) toast(error.message, 'error');
      }
    });
  }

  return {
    renderMemories, renderMemoryDetail, saveMemory, generateRecap, deleteMemory,
  };
};
