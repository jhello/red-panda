(function (root) {
  'use strict';

  // Must be divisible by 3 so each chunk encodes cleanly to base64 without mid-stream padding.
  const DEFAULT_CHUNK_BYTES = 384 * 1024;
  const STORAGE_WARN_RATIO = 0.8;

  const BACKUP_IMPORTERS = {
    1: async (data) => ({
      journeys: data.journeys,
      memories: data.memories,
      settings: data.settings || [],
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
    if (typeof Buffer !== 'undefined' && typeof window === 'undefined') {
      const buf = Buffer.from(base64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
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
        const { blob, url: _url, data: _data, ...item } = media[j];
        yield (j ? ',' : '') + lastField(item, 'data') + '"';
        for (let off = 0; off < (blob?.size || 0); off += DEFAULT_CHUNK_BYTES) {
          const encoded = await blobToBase64(blob.slice(off, off + DEFAULT_CHUNK_BYTES));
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

  // Read only the magic bytes up front. Response.json consumes the stream
  // without retaining the source file and its decompressed buffer in JS.
  async function readBackupFile(file) {
    let header, stream;
    try {
      const source = typeof file.stream === 'function' ? file : new Blob([await file.arrayBuffer()]);
      header = new Uint8Array(await source.slice(0, 2).arrayBuffer());
      stream = source.stream();
    } catch {
      throw backupError('readFailed');
    }
    try {
      if (header[0] === 0x1f && header[1] === 0x8b) {
        stream = stream.pipeThrough(new DecompressionStream('gzip'));
      }
      return await new Response(stream).json();
    } catch {
      throw backupError('invalidFile');
    }
  }

  function decodeBackupMedia(item) {
    const { data, url: _url, ...metadata } = item || {};
    if (!data || typeof data !== 'string') throw backupError('invalidFile');
    const step = DEFAULT_CHUNK_BYTES / 3 * 4;
    const parts = [];
    try {
      for (let i = 0; i < data.length; i += step) {
        const chunk = data.slice(i, i + step);
        if (i + step < data.length && chunk.includes('=')) throw backupError('invalidFile');
        parts.push(new Blob([base64ToUint8Array(chunk)]));
      }
    } catch {
      throw backupError('invalidFile');
    }
    const blob = new Blob(parts, { type: metadata.mime || 'application/octet-stream' });
    if (!blob.size || (metadata.size != null && Number(metadata.size) !== blob.size)) {
      throw backupError('invalidFile');
    }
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

  async function blobFingerprint(blob) {
    if (!blob) return '';
    const bytes = await blob.arrayBuffer();
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('');
    }
    let hash = 2166136261;
    const view = new Uint8Array(bytes);
    for (const b of view) hash = Math.imul(hash ^ b, 16777619);
    return `${(hash >>> 0).toString(16)}:${blob.size}:${blob.type}`;
  }

  async function backupRecordSignature(record, includeMedia = false, fingerprints = new WeakMap()) {
    async function fingerprint(blob) {
      if (!blob) return '';
      if (!fingerprints.has(blob)) fingerprints.set(blob, await blobFingerprint(blob));
      return fingerprints.get(blob);
    }
    const base = { ...record };
    if (record.blob) {
      base.blobFingerprint = await fingerprint(record.blob);
      delete base.blob;
    }
    if (includeMedia) {
      base.media = [];
      for (const item of record.media || []) {
        base.media.push({ ...item, blobFingerprint: await fingerprint(item.blob) });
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

  // Attachments have no global primary key. A backup may legitimately reuse
  // the same ID in different memories, or more than once in a single memory.
  function mediaForComparison(memories) {
    return memories.flatMap(memory => {
      const occurrences = new Map();
      return (memory.media || []).map(item => {
        const n = occurrences.get(item.id) || 0;
        occurrences.set(item.id, n + 1);
        return { ...item, id: JSON.stringify([memory.id, item.id, n]) };
      });
    });
  }

  async function compareBackupRecords(incoming, existing, includeMedia = false, fingerprints = new WeakMap()) {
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
        backupRecordSignature(item, includeMedia, fingerprints),
        backupRecordSignature(old, includeMedia, fingerprints),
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
        const base64 = await blobToBase64(await new Response(stream).blob());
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
    readBackupFile,
    decodeBackupMedia,
    checkBackupKeys,
    mediaForComparison,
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
