'use strict';

(window.RedPanda = window.RedPanda || {}).bindDocuments = function bindDocuments({
  settingsActive, localRepository, getLocale, t, getRegionPrefs, esc, fmtDay, parseDayLocal, toast,
  parseRoute, navigate, replaceHash, showInlineConfirm, closeInlineConfirm, render,
}) {
  const {
    listCountries: listCountryOptions,
    searchCountries: searchCountryOptions,
    displayName: countryDisplayName,
    toCode: countryCode,
  } = window.RedPandaCountries;

  function closeDocCountryPicker(root, focusTrigger = false) {
    if (!root) return;
    root.classList.remove('is-open');
    root.querySelector('[data-doc-country-panel]')?.setAttribute('hidden', '');
    root.querySelector('[data-doc-country-trigger]')?.setAttribute('aria-expanded', 'false');
    if (focusTrigger) root.querySelector('[data-doc-country-trigger]')?.focus({ preventScroll: true });
  }

  function closeOpenDocCountryPickers() {
    document.querySelectorAll('.doc-country.is-open').forEach((root) => closeDocCountryPicker(root));
  }

  // ---- documents & visas: client-only manual input (no server storage) ----
  const DOCUMENT_TYPES = ['passport', 'hkMacau', 'taiwan'];
  const VISA_TYPES = ['schengen'];
  const ALL_DOC_TYPES = [...DOCUMENT_TYPES, ...VISA_TYPES];
  const DOC_FIELDS = {
    passport: ['fullName', 'number', 'nationality', 'issuingCountry', 'dateOfBirth', 'issueDate', 'expiryDate'],
    hkMacau: ['fullName', 'number', 'issuingAuthority', 'expiryDate'],
    taiwan: ['fullName', 'number', 'issuingAuthority', 'expiryDate'],
    schengen: ['fullName', 'number', 'type', 'issuingCountry', 'issueDate', 'expiryDate', 'validFrom', 'validTo', 'durationOfStay', 'entries', 'purpose'],
  };
  const DATE_FIELDS = new Set(['dateOfBirth', 'issueDate', 'expiryDate', 'validFrom', 'validTo']);
  const COUNTRY_FIELDS = new Set(['nationality', 'issuingCountry']);
  const EXPIRY_FIELDS = {
    passport: ['expiryDate'],
    hkMacau: ['expiryDate'],
    taiwan: ['expiryDate'],
    schengen: ['expiryDate', 'validTo'],
  };

  function categoryForType(type) {
    return VISA_TYPES.includes(type) ? 'visa' : 'document';
  }

  function emptyDocuments() {
    return { version: 2, items: [] };
  }

  function newDocumentId() {
    return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeDocItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = ALL_DOC_TYPES.includes(raw.type) ? raw.type : '';
    if (!type) return null;
    const fields = raw.fields && typeof raw.fields === 'object' ? raw.fields : raw;
    const record = {};
    for (const field of DOC_FIELDS[type] || []) {
      const value = fields[field] == null ? '' : String(fields[field]).slice(0, 200);
      record[field] = COUNTRY_FIELDS.has(field) ? (countryCode(value) || value) : value;
    }
    return {
      id: String(raw.id || newDocumentId()),
      category: categoryForType(type),
      type,
      fields: record,
    };
  }

  function normalizeDocuments(value) {
    if (!value || typeof value !== 'object') return emptyDocuments();
    if (Array.isArray(value.items)) {
      return {
        version: 2,
        items: value.items.map(normalizeDocItem).filter(Boolean),
      };
    }
    // Migrate the first release shape: one object per type.
    const items = [];
    for (const type of ALL_DOC_TYPES) {
      const legacy = value[type];
      if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) continue;
      if (!Object.values(legacy).some((field) => String(field ?? '').trim())) continue;
      items.push(normalizeDocItem({ id: `legacy-${type}`, type, fields: legacy }));
    }
    return { version: 2, items: items.filter(Boolean) };
  }

  let documentsState = emptyDocuments();
  let documentsLoaded = false;
  let saving = false;

  async function loadDocuments() {
    try {
      const result = await localRepository.readDocuments();
      if (!settingsActive()) return;
      documentsState = normalizeDocuments(result?.documents);
    } catch {
      // A failed read is not an empty collection. Saving from it would replace
      // every document that was already stored on this device.
      if (!settingsActive()) return;
      const panel = document.getElementById('documents-panel');
      if (panel) panel.innerHTML = `<p class="doc-empty">${esc(t('journeys.loadFailed'))}</p>`;
      return;
    }
    documentsLoaded = true;
    renderDocumentsRoute();
  }

  function dateFormatExample() {
    const prefs = getRegionPrefs();
    if (prefs.dateFormat === 'ymd') return 'YYYY/MM/DD';
    if (prefs.dateFormat === 'dmy') return 'DD/MM/YYYY';
    if (prefs.dateFormat === 'mdy') return 'MM/DD/YYYY';
    return fmtDay('2026-12-02');
  }

  function isoFromParts(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return '';
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function parseDocDateInput(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      return isoFromParts(text.slice(0, 4), text.slice(5, 7), text.slice(8, 10));
    }
    const format = getRegionPrefs().dateFormat;
    const numeric = text.replace(/[年月]/g, '/').replace(/日/g, '').replace(/[.-]/g, '/');
    const parts = numeric.split('/').map((part) => part.trim()).filter(Boolean);
    if (parts.length === 3) {
      if (/^\d{4}$/.test(parts[0])) return isoFromParts(parts[0], parts[1], parts[2]);
      if (format === 'dmy') return isoFromParts(parts[2], parts[1], parts[0]);
      if (format === 'mdy') return isoFromParts(parts[2], parts[0], parts[1]);
    }
    const monthNames = {
      january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
      may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
      september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
      januar: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7,
      august: 8, september: 9, oktober: 10, november: 11, dezember: 12,
    };
    const words = text.toLowerCase().match(/[a-zäöüß]+/g) || [];
    const monthName = words.find((word) => monthNames[word]);
    if (monthName) {
      const numbers = (text.match(/\d+/g) || []).map(Number);
      const year = numbers.find((n) => n >= 1000);
      const day = numbers.find((n) => n >= 1 && n <= 31);
      if (year && day) return isoFromParts(year, monthNames[monthName], day);
    }
    const fallback = new Date(text);
    if (!Number.isNaN(fallback.getTime())) {
      return isoFromParts(fallback.getFullYear(), fallback.getMonth() + 1, fallback.getDate());
    }
    return '';
  }

  function countryOptionsMarkup(selected, query = '') {
    const locale = getLocale();
    const options = query
      ? searchCountryOptions(locale, query)
      : listCountryOptions(locale);
    if (!options.length) {
      return `<p class="doc-country-empty">${esc(t('docs.countryNoResults'))}</p>`;
    }
    return options.map(({ code, name }) => {
      const isSelected = code === selected;
      return `<button type="button" class="doc-country-option${isSelected ? ' is-selected' : ''}" role="option" aria-selected="${isSelected}" data-doc-country-code="${code}">
        <span>${esc(name)}</span>
        ${isSelected ? '<span class="doc-country-check" aria-hidden="true">✓</span>' : ''}
      </button>`;
    }).join('');
  }

  function docCountryFieldHtml(field, value) {
    const selected = countryCode(value) || '';
    const shown = selected ? countryDisplayName(selected, getLocale()) : String(value || '');
    return `<div class="field doc-field doc-country" data-doc-country="${field}">
      <span>${esc(t(`docs.field.${field}`))}</span>
      <input type="hidden" name="${field}" value="${esc(selected || value || '')}" />
      <button type="button" class="doc-country-trigger" data-doc-country-trigger aria-haspopup="listbox" aria-expanded="false">
        <span class="doc-country-value${shown ? '' : ' is-placeholder'}" data-doc-country-value>${esc(shown || t('docs.countrySelect'))}</span>
        <span class="doc-country-chevron" aria-hidden="true">⌄</span>
      </button>
      <div class="doc-country-panel" data-doc-country-panel hidden>
        <div class="doc-country-search">
          <input type="search" data-doc-country-search autocomplete="off" placeholder="${esc(t('docs.countrySearchPlaceholder'))}" aria-label="${esc(t('docs.countrySearchPlaceholder'))}" />
        </div>
        <div class="doc-country-options" data-doc-country-options role="listbox" aria-label="${esc(t(`docs.field.${field}`))}"></div>
      </div>
      <small class="doc-field-error" data-doc-error="${field}" hidden></small>
    </div>`;
  }

  function docDateFieldHtml(field, value) {
    const iso = parseDocDateInput(value) || '';
    const shown = iso ? fmtDay(iso) : '';
    return `<label class="field doc-field doc-date-control">
      <span>${esc(t(`docs.field.${field}`))}</span>
      <span class="doc-date-display${shown ? '' : ' is-placeholder'}" data-doc-date-display>${esc(shown || t('docs.chooseDate'))}</span>
      <input name="${field}" type="date" class="doc-date-native" value="${esc(iso)}" autocomplete="off" aria-label="${esc(t(`docs.field.${field}`))}" />
      <small class="doc-field-error" data-doc-error="${field}" hidden></small>
    </label>`;
  }

  function docFieldHtml(field, value) {
    if (COUNTRY_FIELDS.has(field)) return docCountryFieldHtml(field, value);
    if (DATE_FIELDS.has(field)) return docDateFieldHtml(field, value);
    return `<label class="field doc-field">
      <span>${esc(t(`docs.field.${field}`))}</span>
      <input name="${field}" type="text" maxlength="200" value="${esc(value ?? '')}" />
      <small class="doc-field-error" data-doc-error="${field}" hidden></small>
    </label>`;
  }

  function docFormHtml(type, data = {}, item = null) {
    const fields = DOC_FIELDS[type] || [];
    return `<form class="form doc-form" data-doc-type="${type}" data-doc-mode="${item ? 'edit' : 'new'}" data-doc-id="${esc(item?.id || '')}" novalidate>
      ${fields.map((field) => docFieldHtml(field, data[field])).join('')}
      <button class="btn primary block" type="submit">${esc(t('docs.save'))}</button>
      ${item ? `<button class="btn danger block" type="button" data-doc-action="delete" data-doc-id="${esc(item.id)}">${esc(t('docs.delete'))}</button>` : ''}
    </form>`;
  }

  function docItemTitle(item) {
    const fields = item.fields || {};
    return String(fields.fullName || '').trim() || String(fields.number || '').trim() || t(`docs.type.${item.type}`);
  }

  function docItemMeta(item) {
    const fields = item.fields || {};
    const bits = [t(`docs.type.${item.type}`)];
    if (fields.fullName && fields.number) bits.push(fields.number);
    return bits.join(' · ');
  }

  function docExpiryDates(item) {
    const fields = item.fields || {};
    return (EXPIRY_FIELDS[item.type] || [])
      .map((field) => String(fields[field] || '').trim())
      .filter(Boolean)
      .sort();
  }

  function docExpired(item) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return docExpiryDates(item).some((iso) => {
      const date = parseDayLocal(iso);
      return !Number.isNaN(date.getTime()) && date < today;
    });
  }

  function docListItem(item) {
    const expiry = docExpiryDates(item)[0] || '';
    const expired = docExpired(item);
    const expiryHtml = expiry
      ? `<small class="doc-list-expiry${expired ? ' is-expired' : ''}">${esc(expired ? t('docs.expiredHint', { date: fmtDay(expiry) }) : t('docs.expiryOn', { date: fmtDay(expiry) }))}</small>`
      : '';
    return `<button type="button" class="doc-list-item" data-doc-action="open" data-doc-id="${esc(item.id)}">
      <span class="doc-list-main">
        <span class="doc-list-name">${esc(docItemTitle(item))}</span>
        <span class="doc-list-meta">${esc(docItemMeta(item))}</span>
        ${expiryHtml}
      </span>
      <span class="doc-list-chevron" aria-hidden="true">›</span>
    </button>`;
  }

  function docGroupMarkup(category, title, items) {
    const addLabel = category === 'visa' ? t('docs.addVisa') : t('docs.addDocument');
    const emptyLabel = category === 'visa' ? t('docs.noVisas') : t('docs.noDocuments');
    return `<section class="doc-group">
      <div class="doc-group-head">
        <h1 class="doc-group-title">${esc(title)}</h1>
        <button class="btn ghost doc-add-btn" type="button" data-doc-action="add" data-doc-category="${category}">＋ ${esc(addLabel)}</button>
      </div>
      ${items.length
        ? `<div class="doc-list">${items.map(docListItem).join('')}</div>`
        : `<p class="doc-empty">${esc(emptyLabel)}</p>`}
    </section>`;
  }

  function documentsMarkup() {
    const items = documentsState.items || [];
    return `<section class="card panel doc-page" id="documents-panel">
      ${docGroupMarkup('document', t('docs.documentsTitle'), items.filter((item) => item.category === 'document'))}
      ${docGroupMarkup('visa', t('docs.visasTitle'), items.filter((item) => item.category === 'visa'))}
    </section>`;
  }

  function documentsChooserMarkup(category) {
    const isVisa = category === 'visa';
    const types = isVisa ? VISA_TYPES : DOCUMENT_TYPES;
    return `<section class="card panel doc-page" id="documents-panel">
      <h1 class="doc-detail-title">${esc(isVisa ? t('docs.chooseVisaType') : t('docs.chooseDocumentType'))}</h1>
      <div class="doc-type-list">
        ${types.map((type) => `<button class="doc-type-option" type="button" data-doc-action="new" data-doc-type="${type}"><span>${esc(t(`docs.type.${type}`))}</span><b aria-hidden="true">›</b></button>`).join('')}
      </div>
    </section>`;
  }

  function documentsDetailMarkup(mode, type, id) {
    if (!ALL_DOC_TYPES.includes(type)) {
      return `<section class="card panel doc-page" id="documents-panel">
        <p class="doc-empty">${esc(t('docs.notFound'))}</p>
      </section>`;
    }
    const item = mode === 'edit' ? (documentsState.items || []).find((entry) => entry.id === id) : null;
    if (mode === 'edit' && !item) {
      return documentsLoaded
        ? `<section class="card panel doc-page" id="documents-panel">
            <p class="doc-empty">${esc(t('docs.notFound'))}</p>
          </section>`
        : `<section class="card panel doc-page" id="documents-panel"><p class="doc-empty">${esc(t('docs.loading'))}</p></section>`;
    }
    return `<section class="card panel doc-page" id="documents-panel">
      <h1 class="doc-detail-title">${esc(t(mode === 'edit' ? 'docs.editTitle' : 'docs.addTitle', { type: t(`docs.type.${type}`) }))}</h1>
      ${docFormHtml(type, item?.fields || {}, item)}
    </section>`;
  }

  function renderDocumentsRoute() {
    const host = document.getElementById('documents-panel');
    if (!host) return;
    const detail = parseRoute().detail || [];
    const [sub, arg] = detail;
    let markup;
    const loading = `<section class="card panel doc-page" id="documents-panel"><p class="doc-empty">${esc(t('docs.loading'))}</p></section>`;
    if (sub === 'choose') markup = documentsChooserMarkup(arg);
    else if (sub === 'new') markup = documentsLoaded ? documentsDetailMarkup('new', arg, '') : loading;
    else if (sub === 'edit') {
      if (!documentsLoaded) markup = loading;
      else {
        const item = (documentsState.items || []).find((entry) => entry.id === arg);
        markup = documentsDetailMarkup('edit', item?.type || '', arg);
      }
    } else markup = documentsLoaded ? documentsMarkup() : loading;
    const tmp = document.createElement('div');
    tmp.innerHTML = markup;
    const page = tmp.firstElementChild;
    if (!page.querySelector('#delete-confirm')) {
      const confirmHost = document.createElement('div');
      confirmHost.id = 'delete-confirm';
      confirmHost.className = 'inline-confirm-host';
      confirmHost.hidden = true;
      page.append(confirmHost);
    }
    host.replaceWith(page);
    bindDocumentsUI();
  }

  function clearDocFieldError(form, field) {
    const input = form.elements[field];
    const error = form.querySelector(`[data-doc-error="${field}"]`);
    if (input) input.classList.remove('is-invalid');
    if (error) { error.textContent = ''; error.hidden = true; }
  }

  function showDocFieldError(form, field, message) {
    const input = form.elements[field];
    const error = form.querySelector(`[data-doc-error="${field}"]`);
    if (input) input.classList.add('is-invalid');
    if (error) { error.textContent = message; error.hidden = false; }
    input?.focus();
  }

  function updateDocDateDisplay(input) {
    const display = input.closest('.doc-date-control')?.querySelector('[data-doc-date-display]');
    if (!display) return;
    const hasValue = Boolean(input.value);
    display.textContent = hasValue ? fmtDay(input.value) : t('docs.chooseDate');
    display.classList.toggle('is-placeholder', !hasValue);
  }

  function bindDocCountryPicker(root) {
    const form = root.closest('.doc-form');
    if (!form) return;
    const trigger = root.querySelector('[data-doc-country-trigger]');
    const panel = root.querySelector('[data-doc-country-panel]');
    const search = root.querySelector('[data-doc-country-search]');
    const options = root.querySelector('[data-doc-country-options]');
    const hidden = root.querySelector('input[type="hidden"]');
    const value = root.querySelector('[data-doc-country-value]');
    if (!trigger || !panel || !search || !options || !hidden || !value) return;

    const renderOptions = () => {
      options.innerHTML = countryOptionsMarkup(hidden.value, search.value);
    };

    trigger.addEventListener('click', () => {
      if (!panel.hidden) {
        closeDocCountryPicker(root);
        return;
      }
      closeOpenDocCountryPickers();
      root.classList.add('is-open');
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      search.value = '';
      renderOptions();
      requestAnimationFrame(() => {
        if (!settingsActive() || !root.isConnected) return;
        search.focus({ preventScroll: true });
        panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    });

    search.addEventListener('input', renderOptions);
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDocCountryPicker(root, true);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        options.querySelector('[data-doc-country-code]')?.click();
      }
    });

    options.addEventListener('click', (event) => {
      const option = event.target.closest('[data-doc-country-code]');
      if (!option) return;
      hidden.value = option.dataset.docCountryCode;
      value.textContent = countryDisplayName(hidden.value, getLocale());
      value.classList.remove('is-placeholder');
      clearDocFieldError(form, hidden.name);
      closeDocCountryPicker(root, true);
    });
  }

  function bindDocumentsUI() {
    document.querySelectorAll('.doc-form').forEach((form) => {
      form.querySelectorAll('input').forEach((input) => {
        input.addEventListener('input', () => {
          clearDocFieldError(form, input.name);
          if (input.classList.contains('doc-date-native')) updateDocDateDisplay(input);
        });
      });
      form.addEventListener('submit', (event) => { event.preventDefault(); submitDocument(form); });
    });
    document.querySelectorAll('[data-doc-country]').forEach(bindDocCountryPicker);
    document.querySelectorAll('[data-doc-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.docAction;
        if (action === 'add') {
          navigate(`#/settings/documents/choose/${button.dataset.docCategory}`);
        } else if (action === 'new') {
          navigate(`#/settings/documents/new/${button.dataset.docType}`);
        } else if (action === 'open') {
          navigate(`#/settings/documents/edit/${button.dataset.docId}`);
        } else if (action === 'back') {
          closeInlineConfirm();
          replaceHash('#/settings/documents');
          render();
        } else if (action === 'delete') {
          deleteDocument(button.dataset.docId);
        }
      });
    });
  }

  async function submitDocument(form) {
    if (saving || !documentsLoaded || !settingsActive() || !form.isConnected) return;
    const type = form.dataset.docType;
    const mode = form.dataset.docMode;
    const id = form.dataset.docId;
    const fields = DOC_FIELDS[type] || [];
    const record = {};
    for (const field of fields) {
      const raw = String(form.elements[field]?.value ?? '').trim();
      if (DATE_FIELDS.has(field)) {
        const iso = raw ? parseDocDateInput(raw) : '';
        if (raw && !iso) {
          showDocFieldError(form, field, t('docs.errDate', { format: dateFormatExample() }));
          return;
        }
        record[field] = iso;
      } else if (COUNTRY_FIELDS.has(field)) {
        record[field] = countryCode(raw) || raw;
      } else {
        record[field] = raw;
      }
    }
    const existing = mode === 'edit' ? (documentsState.items || []).find((item) => item.id === id) : null;
    const item = {
      id: existing?.id || id || newDocumentId(),
      category: categoryForType(type),
      type,
      fields: record,
    };
    saving = true;
    try {
      const saved = await localRepository.saveDocuments((raw) => {
        const list = normalizeDocuments(raw).items || [];
        const exists = existing && list.some((entry) => entry.id === item.id);
        const items = exists
          ? list.map((entry) => (entry.id === item.id ? item : entry))
          : [...list, item];
        return { version: 2, items };
      });
      documentsState = normalizeDocuments(saved?.documents);
      if (!settingsActive()) return;
      toast(t('docs.savedToast'));
      replaceHash('#/settings/documents');
      render();
    } catch (error) {
      if (settingsActive()) toast(error.message, 'error');
    } finally {
      saving = false;
    }
  }

  async function deleteDocument(id) {
    const item = (documentsState.items || []).find((entry) => entry.id === id);
    if (!item) return;
    showInlineConfirm(
      () => t('docs.deleteConfirm', { name: docItemTitle(item) }),
      async () => {
        if (saving || !settingsActive()) return;
        saving = true;
        try {
          const saved = await localRepository.saveDocuments((raw) => ({
            version: 2,
            items: (normalizeDocuments(raw).items || []).filter((entry) => entry.id !== id),
          }));
          documentsState = normalizeDocuments(saved?.documents);
          if (!settingsActive()) return;
          toast(t('docs.deletedToast'));
          replaceHash('#/settings/documents');
          render();
        } catch (error) {
          if (settingsActive()) toast(error.message, 'error');
        } finally {
          saving = false;
        }
      },
    );
    requestAnimationFrame(() => {
      if (!settingsActive()) return;
      document.getElementById('delete-confirm')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  const dismiss = event => {
    if (!event.target.closest('[data-doc-country]')) closeOpenDocCountryPickers();
  };
  document.addEventListener('pointerdown', dismiss);
  renderDocumentsRoute();
  loadDocuments();

  return {
    closeOpenDocCountryPickers,
    dispose() { document.removeEventListener('pointerdown', dismiss); },
  };
};
