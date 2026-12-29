(function (root) {
  'use strict';

  // Must be divisible by 3 so each chunk encodes cleanly to base64 without mid-stream padding.
  const DEFAULT_CHUNK_BYTES = 384 * 1024;
  const STORAGE_WARN_RATIO = 0.8;

  const BACKUP_IMPORTERS = {
    1: async (data) => ({
      journeys: data.journeys,
      memories: data.memories,
      settings: data.settings ?? [],
    }),
  };

  function formatBytes(value) {
    const num = Math.max(0, Number(value) || 0);
    if (num < 1024) return `${num} B`;
    if (num < 1048576) return `${(num / 1024).toFixed(1)} KB`;
    if (num < 1073741824) return `${(num / 1048576).toFixed(1)} MB`;
    return `${(num / 1073741824).toFixed(2)} GB`;
  }

  function byteSize(value) {
    return new TextEncoder().encode(
      JSON.stringify(value, (_key, item) => (typeof Blob !== 'undefined' && item instanceof Blob ? undefined : item))
        .replace(/,"(?:blob|url|data)":(?:null|"[^"]*")/g, ''),
    ).length;
  }

  function formatBackupFilename(clock = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp =
      `${clock.getFullYear()}${pad(clock.getMonth() + 1)}${pad(clock.getDate())}` +
      `${pad(clock.getHours())}${pad(clock.getMinutes())}${pad(clock.getSeconds())}`;
    return `red-panda-backup-${stamp}.rpd`;
  }

  function bytesToBase64(bytes) {
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    if (typeof Buffer !== 'undefined' && typeof window === 'undefined') {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + step, bytes.length)));
    }
    return btoa(binary);
  }

  function base64ToUint8Array(base64) {
    if (!base64) return new Uint8Array(0);
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function arrayBufferToBase64Chunks(buffer, chunkBytes = DEFAULT_CHUNK_BYTES) {
    const aligned = Math.max(3, Math.floor(chunkBytes / 3) * 3);
    const view = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const chunks = [];
    for (let offset = 0; offset < view.length; offset += aligned) {
      chunks.push(bytesToBase64(view.subarray(offset, Math.min(offset + aligned, view.length))));
    }
    return chunks;
  }

  function blobToBase64(blob) {
    if (typeof Uint8Array.prototype.toBase64 === 'function') {
      return blob.arrayBuffer().then((buffer) => bytesToBase64(new Uint8Array(buffer)));
    }
    return new Promise((resolve, reject) => {
      if (typeof FileReader !== 'undefined') {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
        return;
      }
      blob.arrayBuffer().then((buf) => resolve(bytesToBase64(new Uint8Array(buf)))).catch(reject);
    });
  }

  function checkMediaBlob(item) {
    const blob = item?.blob;
    if (!(blob instanceof Blob) || !blob.size || (item.size != null && Number(item.size) !== blob.size)) {
      throw backupError('mediaUnavailable');
    }
    return blob;
  }

  // Keep the version-1 JSON representation. Splitting media on multiples of
  // three bytes leaves padding only at the very end of a data string.
  async function* backupParts({ journeys, memories, settings }, check, progress) {
    const lastField = (object, field) => {
      const json = JSON.stringify(object);
      return json.slice(0, -1) + (json === '{}' ? '' : ',') + `"${field}":`;
    };
    yield '{"format":"red-panda-backup","schemaVersion":1,"version":1,"journeys":[';
    for (let i = 0; i < journeys.length; i++) {
      yield (i ? ',' : '') + JSON.stringify(journeys[i]);
    }
    yield '],"memories":[';
    let done = 0;
    for (let i = 0; i < memories.length; i++) {
      const { media = [], ...memory } = memories[i];
      yield (i ? ',' : '') + lastField(memory, 'media') + '[';
      for (let j = 0; j < media.length; j++) {
        checkMediaBlob(media[j]);
        const { blob, url: _url, data: _data, ...item } = media[j];
        yield (j ? ',' : '') + lastField(item, 'data') + '"';
        for (let off = 0; off < blob.size; off += DEFAULT_CHUNK_BYTES) {
          let encoded;
          try { encoded = await blobToBase64(blob.slice(off, off + DEFAULT_CHUNK_BYTES)); }
          catch { throw backupError('mediaUnavailable'); }
          check();
          yield encoded;
        }
        yield '"}';
        progress(i + 1, ++done);
      }
      if (!media.length) progress(i + 1, done);
      yield ']}';
    }
    yield '],"settings":[';
    for (let i = 0; i < settings.length; i++) {
      yield (i ? ',' : '') + JSON.stringify(settings[i]);
    }
    yield ']}';
  }

  function compressedBackup(snapshot, check = () => {}, progress = () => {}) {
    const parts = backupParts(snapshot, check, progress);
    const encoder = new TextEncoder();
    return new ReadableStream({
      async pull(controller) {
        check();
        const { done, value } = await parts.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      },
      cancel() { return parts.return(); },
    }).pipeThrough(new CompressionStream('gzip'));
  }

  // Decode complete Base64 quartets. Keep the last block until the closing
  // quote so that padding cannot hide trailing bytes in a later chunk.
  function mediaDecoder(scratch = {}) {
    const step = DEFAULT_CHUNK_BYTES / 3 * 4;
    const parts = [];
    let pending = '', invalid = false;
    function flush(last) {
      // An unknown backup version may encode its media differently. Defer
      // the error until the caller has checked the envelope and version.
      try {
        if (!pending || (!last && pending.includes('='))) throw backupError('invalidFile');
        // Blob snapshots only the written bytes. Reuse the buffer for later
        // attachments in this file, without allocating it for a lone small image.
        if ((!last || scratch.buffer) && Uint8Array.prototype.setFromBase64) {
          const buffer = scratch.buffer || (scratch.buffer = new Uint8Array(DEFAULT_CHUNK_BYTES));
          const { read, written } = buffer.setFromBase64(pending);
          if (read !== pending.length || (!last && written !== buffer.length)) throw backupError('invalidFile');
          parts.push(new Blob([buffer.subarray(0, written)]));
        } else {
          parts.push(new Blob([base64ToUint8Array(pending)]));
        }
      } catch {
        invalid = true;
        parts.length = 0;
      }
      pending = '';
    }
    return {
      append(text) {
        if (invalid) return;
        const clean = text.replace(/[ \t\n\r\f]/g, '');
        let offset = 0;
        while (!invalid && offset < clean.length) {
          if (pending.length === step) flush(false);
          const end = offset + step - pending.length;
          pending += clean.slice(offset, end);
          offset = end;
        }
      },
      finish() {
        if (!invalid) flush(true);
        return invalid ? null : new Blob(parts);
      },
    };
  }

  // Keep the JSON grammar and all non-media values with JSON.parse. Only
  // memories[].media[].data is streamed into Blobs. Empty string slots and
  // decoded values are paired in array order, independent of property order.
  async function readMediaStream(stream, check) {
    const reader = stream.getReader();
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    const outside = /[{}\[\],:"]/g;
    const inside = /["\\\x00-\x1f]/g;
    const mediaPath = ['{', 'memories[', '{', 'media[', '{'];
    const path = [];
    const blobs = [];
    const scratch = {};
    let json = '', carry = '', key = '', string = '', quoted = false, media;
    function consume(text) {
      let offset = 0;
      while (offset < text.length) {
        const tokens = quoted ? inside : outside;
        tokens.lastIndex = offset;
        const match = tokens.exec(text);
        const part = text.slice(offset, match ? match.index : text.length);
        if (!quoted) json += part;
        else if (media) media.append(part);
        else string += part;
        if (!match) break;
        const ch = match[0];
        offset = tokens.lastIndex;
        if (quoted) {
          if (ch === '\\') {
            const end = offset + (text[offset] === 'u' ? 5 : 1);
            if (end > text.length) {
              carry = text.slice(match.index);
              return;
            }
            const escape = text.slice(match.index, end);
            if (media) media.append(JSON.parse('"' + escape + '"'));
            else string += escape;
            offset = end;
          } else {
            if (ch !== '"') throw backupError('invalidFile');
            if (media) blobs.push(media.finish());
            json += '"' + string + '"';
            quoted = false;
            media = null;
          }
        } else if (ch === '"') {
          if (key === 'data' && path.length === mediaPath.length && mediaPath.every((part, i) => part === path[i])) {
            media = mediaDecoder(scratch);
          }
          quoted = true;
          string = '';
          key = '';
        } else {
          json += ch;
          if (ch === '{' || ch === '[') path.push(key + ch);
          if (ch === '}' || ch === ']') path.pop();
          key = ch === ':' ? JSON.parse('"' + string + '"') : '';
        }
      }
    }
    try {
      for (;;) {
        check();
        const { done, value } = await reader.read();
        check();
        const text = carry + utf8.decode(value, { stream: !done });
        carry = '';
        consume(text);
        if (done) break;
      }
      if (quoted) throw backupError('invalidFile');
      const data = JSON.parse(json);
      let index = 0;
      if (Array.isArray(data?.memories)) {
        for (const row of data.memories) {
          if (!Array.isArray(row?.media)) continue;
          for (const item of row.media) {
            if (item?.data === '') item.data = blobs[index++];
          }
        }
      }
      if (index !== blobs.length) throw backupError('invalidFile');
      return data;
    } catch (error) {
      await reader.cancel(error).catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  // Feed gzip in bounded slices. A File stream may otherwise enqueue large
  // chunks before the parser can consume them or the user cancels.
  function compressedInput(source, check) {
    let offset = 0;
    return new ReadableStream({
      async pull(controller) {
        check();
        const slice = source.slice(offset, offset + 96 * 1024);
        const bytes = new Uint8Array(await slice.arrayBuffer());
        if (!bytes.length) throw backupError('readFailed');
        controller.enqueue(bytes);
        offset += bytes.length;
        if (offset === source.size) controller.close();
      },
    });
  }

  async function readBackupFile(file, { decodeMedia = false, check = () => {} } = {}) {
    let compressed, stream;
    try {
      const source = typeof file.stream === 'function' ? file : new Blob([await file.arrayBuffer()]);
      const header = new Uint8Array(await source.slice(0, 2).arrayBuffer());
      compressed = header[0] === 0x1f && header[1] === 0x8b;
      // Repeated slices of a system picker file are slow on Android WebView.
      // Keep a single sequential source there, still decoding media in chunks.
      stream = compressed && decodeMedia && !root.AndroidBars ? compressedInput(source, check) : source.stream();
    } catch {
      throw backupError('readFailed');
    }
    try {
      if (compressed) stream = stream.pipeThrough(new DecompressionStream('gzip'));
      return decodeMedia ? await readMediaStream(stream, check) : await new Response(stream).json();
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed' || error?.code === 'readFailed') throw error;
      if (error?.name === 'NotReadableError' || error?.name === 'NotFoundError') throw backupError('readFailed');
      throw backupError('invalidFile');
    }
  }

  function decodeBackupMedia(item) {
    const { data, url: _url, ...metadata } = item || {};
    let source = data;
    if (typeof data === 'string') {
      const decoder = mediaDecoder();
      decoder.append(data);
      source = decoder.finish();
    }
    const { id, size, mime } = metadata;
    if ((id != null && typeof id !== 'string' && !Number.isSafeInteger(id)) ||
        !(source instanceof Blob) || !source.size || (mime != null && typeof mime !== 'string') ||
        (size != null && ((typeof size !== 'number' && typeof size !== 'string') || Number(size) !== source.size))) {
      throw backupError('invalidFile');
    }
    const blob = source.slice(0, source.size, metadata.mime || 'application/octet-stream');
    return { ...metadata, blob };
  }

  function stableValue(value) {
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      return { blobSize: value.size, blobType: value.type };
    }
    if (Array.isArray(value)) return value.map(stableValue);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .filter((k) => !['blob', 'data', 'url'].includes(k))
          .sort()
          .map((k) => [k, stableValue(value[k])]),
      );
    }
    return value;
  }

  // Reuse a bounded buffer when the stream supports BYOB. Older WebViews
  // only offer a default reader. Slicing there keeps identical block boundaries.
  async function* mediaBlocks(blob, check) {
    const step = 2 * 1024 * 1024;
    let reader;
    if (blob.size > step && blob.stream) {
      try { reader = blob.stream().getReader({ mode: 'byob' }); } catch { /* Use slices below. */ }
    }
    let buffer = reader && new ArrayBuffer(step);
    try {
      for (let offset = 0; offset < blob.size; offset += step) {
        check();
        const size = Math.min(step, blob.size - offset);
        if (!reader) {
          const piece = blob.size <= step ? blob : blob.slice(offset, offset + size);
          yield new Uint8Array(await piece.arrayBuffer());
          continue;
        }
        let filled = 0;
        while (filled < size) {
          const view = new Uint8Array(buffer, filled, size - filled);
          const { done, value } = await reader.read(view, { min: view.byteLength });
          if (done || !value.byteLength) throw backupError('readFailed');
          buffer = value.buffer;
          filled += value.byteLength;
        }
        yield new Uint8Array(buffer, 0, size);
      }
    } catch (error) {
      if (error?.name === 'AbortError' || error?.code === 'session_changed') throw error;
      throw backupError('mediaUnavailable');
    } finally {
      reader?.releaseLock();
    }
  }

  // These ordered block digests live only as long as the import preview.
  async function blobFingerprint(blob, check = () => {}) {
    if (!blob) return '';
    const hashes = [];
    const subtle = typeof crypto !== 'undefined' && crypto.subtle;
    let hash = 2166136261;
    for await (const block of mediaBlocks(blob, check)) {
      if (subtle) {
        const digest = await subtle.digest('SHA-256', block);
        hashes.push(bytesToBase64(new Uint8Array(digest)));
      } else {
        for (const b of block) hash = Math.imul(hash ^ b, 16777619);
      }
    }
    return subtle ? hashes.join('') : `${(hash >>> 0).toString(16)}:${blob.size}:${blob.type}`;
  }

  async function fingerprint(blob, fingerprints, check) {
    if (!blob) return '';
    if (fingerprints.has(blob)) return fingerprints.get(blob);
    // The retained attachment can be in both sides of the same comparison.
    // Share its in-flight read, then keep the value for the commit check.
    const pending = blobFingerprint(blob, check);
    fingerprints.set(blob, pending);
    const hash = await pending;
    fingerprints.set(blob, hash);
    return hash;
  }

  async function backupRecordSignature(record, includeMedia = false, fingerprints = new WeakMap(), check) {
    const base = { ...record };
    if (record.blob) {
      base.blobFingerprint = await fingerprint(record.blob, fingerprints, check);
      delete base.blob;
    }
    if (includeMedia) {
      base.media = [];
      for (const item of record.media || []) {
        base.media.push({ ...item, blobFingerprint: await fingerprint(checkMediaBlob(item), fingerprints, check) });
      }
    }
    return JSON.stringify(stableValue(base));
  }

  // IDB distinguishes 7 and "7", but a route can represent both as /7.
  // Reject collisions before preview and recheck against live keys on commit.
  function checkBackupKeys(incoming, existing = [], references = []) {
    const keys = new Map();
    for (const id of incoming) {
      const text = String(id);
      if (keys.has(text)) throw backupError('id_conflict');
      keys.set(text, id);
    }
    const linked = new Set(references.map(String));
    for (const id of existing) {
      const text = String(id);
      if (keys.has(text) && keys.get(text) !== id) throw backupError('id_conflict');
      if (linked.has(text)) keys.set(text, id);
    }
  }

  // A partial backup can contain the second of two files with the same ID.
  // Reserve byte-identical matches first so restoring [B] over [A, B] cannot
  // produce [B, B]. Pair any remaining replacements in their original order.
  async function matchPartialGroup(files, originals, fingerprints, check) {
    const buckets = new Map();
    const available = new Set(originals);
    const replacements = [];
    for (let i = originals.length - 1; i >= 0; i--) {
      const file = originals[i];
      const hash = await fingerprint(checkMediaBlob(file), fingerprints, check);
      if (!buckets.has(hash)) buckets.set(hash, []);
      buckets.get(hash).push(file);
    }
    for (const file of files) {
      const hash = await fingerprint(checkMediaBlob(file), fingerprints, check);
      const match = buckets.get(hash)?.pop();
      if (match) {
        file.id = match.id;
        available.delete(match);
      } else {
        replacements.push(file);
      }
    }
    const rest = available.values();
    for (const file of replacements) file.id = rest.next().value.id;
  }

  // These comparison IDs exist only in the preview. The originals, including
  // their typed IDs, are appended to the imported record without copying bytes.
  async function mergeBackupMedia(memories, existing, fingerprints, check) {
    function index(rows) {
      const groups = new Map();
      const files = [];
      for (const memory of rows) {
        for (const item of memory.media || []) {
          const key = JSON.stringify([memory.id, item?.id ?? null]);
          if (!groups.has(key)) groups.set(key, []);
          const group = groups.get(key);
          const file = { ...item, id: key + ':' + group.length };
          group.push(file);
          files.push(file);
        }
      }
      return { groups, files };
    }
    const incoming = index(memories);
    const local = index(existing);
    for (const [key, files] of incoming.groups) {
      const originals = local.groups.get(key);
      if (originals && files.length < originals.length) {
        await matchPartialGroup(files, originals, fingerprints, check);
      }
    }
    const targets = new Map(memories.map(memory => [memory.id, memory]));
    const covered = new Set(incoming.files.map(file => file.id));
    let retained = 0;
    let position = 0;
    for (const row of existing) {
      const target = targets.get(row.id);
      for (const item of row.media || []) {
        const file = local.files[position++];
        if (target && !covered.has(file.id)) {
          target.media.push(item);
          retained++;
        }
      }
    }
    return { incoming: incoming.files, local: local.files, retained };
  }

  async function compareBackupRecords(incoming, existing, includeMedia = false, fingerprints = new WeakMap(), check) {
    const oldById = new Map(existing.map((x) => [x.id, x]));
    const result = { old: existing.length, added: 0, identical: 0, updated: 0, records: [] };
    for (const item of incoming) {
      const old = oldById.get(item.id);
      if (!old) {
        result.added += 1;
        result.records.push(item);
        continue;
      }
      const [a, b] = await Promise.all([
        backupRecordSignature(item, includeMedia, fingerprints, check),
        backupRecordSignature(old, includeMedia, fingerprints, check),
      ]);
      if (a === b) result.identical += 1;
      else {
        result.updated += 1;
        result.records.push(item);
      }
    }
    return result;
  }

  const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

  function isSafeRecordId(value) {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0;
    if (typeof value !== 'string') return false;
    return SAFE_ID_RE.test(value);
  }

  function nextRecordId() {
    return Date.now() * 1000 + Math.floor(Math.random() * 1000);
  }

  /**
   * Imported IDs end up in HTML attributes and navigation hashes. Replace any
   * unsafe value with a freshly generated ID and remap memory references.
   */
  function sanitizeBackupData(data) {
    const remapped = new Map();
    const usedIds = new Set(
      [...(data.journeys || []), ...(data.memories || [])]
        .map((item) => String(item?.id))
        .filter(Boolean),
    );
    const freshId = () => {
      let id;
      do {
        id = nextRecordId();
      } while (usedIds.has(String(id)));
      usedIds.add(String(id));
      return id;
    };

    const journeys = (data.journeys || []).map((journey) => {
      const item = { ...journey };
      if (!isSafeRecordId(item.id)) {
        const next = freshId();
        remapped.set(String(item.id), next);
        item.id = next;
      }
      return item;
    });
    const memories = (data.memories || []).map((memory) => {
      const item = { ...memory };
      if (!isSafeRecordId(item.id)) item.id = freshId();
      if (item.journeyId !== null && item.journeyId !== undefined && remapped.has(String(item.journeyId))) {
        item.journeyId = remapped.get(String(item.journeyId));
      }
      return item;
    });
    return { ...data, journeys, memories };
  }

  async function parseBackupEnvelope(data) {
    if (!data || typeof data !== 'object' || data.format !== 'red-panda-backup') {
      return { ok: false, errorCode: 'notBackup' };
    }
    // schemaVersion is the current explicit format field; `version` remains
    // accepted for backups written by the first released format.
    const schemaVersion = Number(data.schemaVersion ?? data.version);
    const adapt = BACKUP_IMPORTERS[schemaVersion];
    if (!adapt) return { ok: false, errorCode: 'unsupportedVersion', version: schemaVersion };
    const normalized = await adapt(data);
    if (
      !Array.isArray(normalized.journeys) ||
      !Array.isArray(normalized.memories) ||
      !Array.isArray(normalized.settings)
    ) {
      return { ok: false, errorCode: 'incomplete' };
    }
    // Detect ambiguous legacy IDs before sanitization can redirect both
    // sets of associated memories to the same newly generated key.
    for (const rows of [normalized.journeys, normalized.memories]) {
      if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
        return { ok: false, errorCode: 'invalidFile' };
      }
      try {
        checkBackupKeys(rows.map(row => row.id).filter(id => id != null));
      } catch (error) {
        return { ok: false, errorCode: error.code || 'invalidFile' };
      }
    }
    if (normalized.settings.some(row =>
      !row || typeof row !== 'object' || Array.isArray(row) ||
      (typeof row.id !== 'string' && !Number.isSafeInteger(row.id))
    )) {
      return { ok: false, errorCode: 'invalidFile' };
    }
    try {
      checkBackupKeys(normalized.settings.map(row => row.id));
    } catch (error) {
      return { ok: false, errorCode: error.code || 'invalidFile' };
    }
    return { ok: true, schemaVersion, data: sanitizeBackupData(normalized) };
  }

  async function estimateDeviceStorage(nav = typeof navigator !== 'undefined' ? navigator : null) {
    if (!nav?.storage?.estimate) return null;
    try {
      const { usage = 0, quota = 0 } = await nav.storage.estimate();
      if (!Number.isFinite(quota) || quota <= 0) return null;
      const ratio = Math.min(1, Math.max(0, usage / quota));
      return {
        usage,
        quota,
        ratio,
        percent: Math.round(ratio * 100),
        high: ratio >= STORAGE_WARN_RATIO,
      };
    } catch {
      return null;
    }
  }

  /** Machine-readable backup failure codes; the UI localizes them with t(). */
  function backupError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  // CompressionStream yields arbitrary block sizes. Reuse one aligned buffer
  // and send it as soon as it fills, before reading the rest of the backup.
  async function sendBackupChunks(stream, append) {
    const reader = stream.getReader();
    const buffer = new Uint8Array(DEFAULT_CHUNK_BYTES);
    let filled = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        let offset = 0;
        while (offset < value.length) {
          const n = Math.min(buffer.length - filled, value.length - offset);
          buffer.set(value.subarray(offset, offset + n), filled);
          filled += n;
          offset += n;
          if (filled === buffer.length) {
            append(buffer);
            filled = 0;
          }
        }
      }
      if (filled) append(buffer.subarray(0, filled));
    } catch (error) {
      await reader.cancel(error).catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  // Response.blob() can replace an attachment read failure with a generic
  // TypeError. Keep the original error when the destination requires a Blob.
  async function collectBackup(stream) {
    const parts = [];
    await sendBackupChunks(stream, bytes => parts.push(new Blob([bytes])));
    return new Blob(parts);
  }

  async function saveBackupViaAndroid(androidBridge, filename, source, onProgress = null, check = () => {}) {
    const canChunk =
      typeof androidBridge?.beginBackup === 'function' &&
      typeof androidBridge?.appendBackupChunk === 'function' &&
      typeof androidBridge?.finishBackup === 'function';

    const stream = source instanceof Blob ? source.stream() : source;
    if (root.__backupSaveResult) {
      await stream.cancel().catch(() => {});
      throw backupError('busy');
    }
    return new Promise((resolve, reject) => {
      let started = false;
      const done = (ok, message) => {
        if (root.__backupSaveResult !== done) return;
        root.__backupSaveResult = null;
        if (ok) resolve(message);
        else reject(backupError(message || 'saveFailed'));
      };
      root.__backupSaveResult = done;

      (async () => {
        check();
        if (canChunk) {
          started = androidBridge.beginBackup(filename);
          if (!started) throw backupError('streamStartFailed');
          let sent = 0;
          await sendBackupChunks(stream, bytes => {
            check();
            if (!androidBridge.appendBackupChunk(bytesToBase64(bytes))) throw backupError('chunkWriteFailed');
            sent += bytes.length;
            if (source.size && onProgress) onProgress(Math.round(sent / source.size * 100));
          });
          check();
          if (!source.size && onProgress) onProgress(100);
          androidBridge.finishBackup();
          return;
        }
        // Old APKs have a single call accepting one Base64 string.
        const base64 = await blobToBase64(await collectBackup(stream));
        check();
        androidBridge.saveBackup(filename, base64);
      })().catch(async (error) => {
        if (!stream.locked) await stream.cancel().catch(() => {});
        if (started && typeof androidBridge?.cancelBackup === 'function') {
          try { androidBridge.cancelBackup(); } catch {}
        }
        done(false, error?.code || error?.message || 'saveFailed');
      });
    });
  }

  const api = {
    DEFAULT_CHUNK_BYTES,
    STORAGE_WARN_RATIO,
    BACKUP_IMPORTERS,
    formatBytes,
    byteSize,
    formatBackupFilename,
    bytesToBase64,
    base64ToUint8Array,
    arrayBufferToBase64Chunks,
    blobToBase64,
    compressedBackup,
    collectBackup,
    readBackupFile,
    decodeBackupMedia,
    checkBackupKeys,
    mergeBackupMedia,
    stableValue,
    blobFingerprint,
    backupRecordSignature,
    compareBackupRecords,
    parseBackupEnvelope,
    estimateDeviceStorage,
    backupError,
    saveBackupViaAndroid,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.RedPandaBackup = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
