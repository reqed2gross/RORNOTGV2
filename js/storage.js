/**
 * RORNO Telegram — Local Persistence Layer
 * Uses localStorage (settings, history, favorites), IndexedDB (API cache),
 * and Telegram CloudStorage (optional cross-device sync for small payloads).
 */

import {
  cloudStorageGet,
  cloudStorageSet,
  getTelegramInfo,
} from './telegram.js';

const LS_PREFIX = 'rorno_tg_v1_';
const IDB_NAME = 'rorno_tg_cache';
const IDB_VERSION = 1;
const IDB_STORE = 'api_responses';
const CLOUD_SETTINGS_KEY = 'rorno_settings_v1';
const CLOUD_FAV_IDS_KEY = 'rorno_fav_meta_v1';
const CLOUD_CREDS_KEY = 'rorno_creds_v1';
const CLOUD_HISTORY_KEY = 'rorno_history_v1';
const CLOUD_MAX_BYTES = 4000;

/**
 * Single source of truth for URL validation across API, favorites, storage, and viewer.
 * Blocks dangerous schemes (javascript:, data:, blob:, vbscript:, file:, etc.)
 * and rejects http:// mixed content when running over HTTPS unless allowHttp is true.
 */
export function sanitizeUrl(rawUrl, { allowHttp = false } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) trimmed = `https:${trimmed}`;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }

  const proto = parsed.protocol.toLowerCase();
  if (proto === 'https:') return parsed.href;
  if (proto === 'http:') {
    const onHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
    if (onHttps && !allowHttp) return '';
    return parsed.href;
  }
  return '';
}

function utf8ByteLength(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(String(str)).length;
  }
  return unescape(encodeURIComponent(String(str))).length;
}

export const DEFAULT_SETTINGS = Object.freeze({
  source: 'wikimedia', // 'wikimedia' | 'danbooru' | 'dapi' | 'custom'
  customEndpoint: '',
  customApiType: 'dapi', // 'dapi' | 'danbooru' | 'generic'
  apiKey: '',
  userId: '',
  safeMode: 'safe', // 'safe' | 'all'
  mediaFilter: 'all', // 'all' | 'image' | 'video'
  sort: 'relevant', // 'newest' | 'relevant' | 'popular'
  columns: 'auto', // 'auto' | '2' | '3' | '4' | '5'
  fit: 'cover', // 'cover' | 'contain'
  paginationMode: 'infinite', // 'infinite' | 'pages'
  pageSize: 24,
  cacheTtlMinutes: 15,
  syncTelegramTheme: false,
  hapticsEnabled: true,
  cloudSyncEnabled: true,
  syncCredentialsInCloud: false,
  autoplayVideo: false,
  loopVideo: true,
  defaultQuery: 'architecture night',
});

const KEYS = {
  settings: `${LS_PREFIX}settings`,
  favorites: `${LS_PREFIX}favorites`,
  history: `${LS_PREFIX}history`,
};

/* ---------- Safe localStorage helpers ---------- */
function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/* ---------- Settings ---------- */
export function loadSettings() {
  const stored = readJSON(KEYS.settings, {});
  return {
    ...DEFAULT_SETTINGS,
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  writeJSON(KEYS.settings, next);
  return next;
}

export function resetSettings() {
  writeJSON(KEYS.settings, { ...DEFAULT_SETTINGS });
  return { ...DEFAULT_SETTINGS };
}

/* ---------- Favorites ---------- */
export function loadFavorites() {
  const list = readJSON(KEYS.favorites, []);
  return Array.isArray(list) ? list : [];
}

export function saveFavorites(items) {
  const safe = Array.isArray(items) ? items : [];
  return writeJSON(KEYS.favorites, safe);
}

/* ---------- Search History ---------- */
export function loadHistory() {
  const list = readJSON(KEYS.history, []);
  return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
}

export function addToHistory(query) {
  const clean = String(query || '').trim().replace(/\s+/g, ' ');
  if (!clean) return loadHistory();
  const next = [clean, ...loadHistory().filter((q) => q.toLowerCase() !== clean.toLowerCase())].slice(0, 14);
  writeJSON(KEYS.history, next);
  return next;
}

export function removeFromHistory(query) {
  const target = String(query || '').toLowerCase();
  const next = loadHistory().filter((q) => q.toLowerCase() !== target);
  writeJSON(KEYS.history, next);
  return next;
}

export function clearHistory() {
  writeJSON(KEYS.history, []);
  return [];
}

/* ---------- IndexedDB Cache ---------- */
let idbPromise = null;

function openCacheDB() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          store.createIndex('expiresAt', 'expiresAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return idbPromise;
}

export async function getCachedResponse(key) {
  const db = await openCacheDB();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result;
        if (!record) {
          resolve(null);
          return;
        }
        if (Date.now() > record.expiresAt) {
          store.delete(key);
          resolve(null);
          return;
        }
        resolve(record);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setCachedResponse(key, payload, ttlMinutes = 15) {
  if (ttlMinutes <= 0) return false;
  const db = await openCacheDB();
  if (!db) return false;

  const now = Date.now();
  const record = {
    key,
    payload,
    savedAt: now,
    expiresAt: now + ttlMinutes * 60 * 1000,
  };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function clearApiCache() {
  const db = await openCacheDB();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function getCacheStats() {
  const db = await openCacheDB();
  if (!db) return { supported: false, entries: 0, approxKB: 0 };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        const now = Date.now();
        const active = rows.filter((r) => r.expiresAt > now);
        let bytes = 0;
        for (const row of active) {
          try {
            bytes += JSON.stringify(row.payload).length;
          } catch {
            // Skip
          }
        }
        resolve({
          supported: true,
          entries: active.length,
          approxKB: Math.round(bytes / 1024),
        });
      };
      req.onerror = () => resolve({ supported: true, entries: 0, approxKB: 0 });
    } catch {
      resolve({ supported: false, entries: 0, approxKB: 0 });
    }
  });
}

/* ---------- Telegram CloudStorage Sync (small payloads <= 4KB UTF-8) ---------- */
export async function syncToCloudStorage(settings, favorites, { force = false, history } = {}) {
  const info = getTelegramInfo();
  if (!info.cloudStorageSupported) {
    return { ok: false, reason: 'Telegram CloudStorage недоступен в этом окружении.' };
  }
  if (!force && settings && settings.cloudSyncEnabled === false) {
    return { ok: false, reason: 'Синхронизация с CloudStorage отключена в настройках.' };
  }

  const safePrefs = {
    source: settings.source,
    customEndpoint: sanitizeUrl(settings.customEndpoint, { allowHttp: true }),
    customApiType: settings.customApiType,
    columns: settings.columns,
    fit: settings.fit,
    paginationMode: settings.paginationMode,
    pageSize: settings.pageSize,
    safeMode: settings.safeMode,
    sort: settings.sort,
    mediaFilter: settings.mediaFilter,
    cacheTtlMinutes: settings.cacheTtlMinutes,
    syncTelegramTheme: settings.syncTelegramTheme,
    hapticsEnabled: settings.hapticsEnabled,
    cloudSyncEnabled: settings.cloudSyncEnabled !== false,
    syncCredentialsInCloud: Boolean(settings.syncCredentialsInCloud),
    loopVideo: settings.loopVideo,
    autoplayVideo: settings.autoplayVideo,
    updatedAt: Date.now(),
  };

  const prefsJson = JSON.stringify(safePrefs);
  if (utf8ByteLength(prefsJson) > CLOUD_MAX_BYTES) {
    return { ok: false, reason: 'Размер настроек превышает лимит CloudStorage (4096 байт UTF-8).' };
  }

  // Optional user credentials sync (only when explicitly enabled by the user)
  let okCreds = true;
  if (settings.syncCredentialsInCloud) {
    const credsPayload = JSON.stringify({
      userId: String(settings.userId || '').slice(0, 128),
      apiKey: String(settings.apiKey || '').slice(0, 512),
      updatedAt: Date.now(),
    });
    if (utf8ByteLength(credsPayload) <= CLOUD_MAX_BYTES) {
      okCreds = await cloudStorageSet(CLOUD_CREDS_KEY, credsPayload);
    }
  } else {
    // Clear stored credentials in cloud if user disabled syncing them
    await cloudStorageSet(CLOUD_CREDS_KEY, '');
  }

  // Pack compact favorites with essential metadata, strictly capped by UTF-8 byte length.
  const compactFavs = [];
  for (const item of Array.isArray(favorites) ? favorites : []) {
    const mediaUrl = sanitizeUrl(item?.mediaUrl);
    const thumbUrl = sanitizeUrl(item?.thumbUrl) || mediaUrl;
    const originalUrl = sanitizeUrl(item?.originalUrl, { allowHttp: true }) || mediaUrl;
    if (!item?.id || !mediaUrl) continue;

    const entry = {
      id: String(item.id).slice(0, 96),
      t: String(item.title || '').slice(0, 48),
      u: mediaUrl,
      p: thumbUrl === mediaUrl ? '' : thumbUrl,
      o: originalUrl === mediaUrl ? '' : originalUrl,
      m: item.type === 'video' ? 'video' : 'image',
      s: String(item.source || 'wikimedia').slice(0, 20),
      w: Number(item.width) || 0,
      h: Number(item.height) || 0,
      d: Number(item.duration) || 0,
      sz: Number(item.sizeBytes) || 0,
      au: String(item.author || '').slice(0, 32),
      tg: Array.isArray(item.tags) ? item.tags.slice(0, 5).map((x) => String(x).slice(0, 24)) : [],
      sa: Number(item.savedAt) || Date.now(),
    };

    const nextJson = JSON.stringify([...compactFavs, entry]);
    if (utf8ByteLength(nextJson) > CLOUD_MAX_BYTES) break;
    compactFavs.push(entry);
  }

  // Sync recent search history
  const histSource = Array.isArray(history) ? history : loadHistory();
  const compactHist = [];
  for (const q of histSource.slice(0, 14)) {
    const clean = String(q || '').trim().slice(0, 80);
    if (!clean) continue;
    if (utf8ByteLength(JSON.stringify([...compactHist, clean])) > CLOUD_MAX_BYTES) break;
    compactHist.push(clean);
  }

  const favsJson = JSON.stringify(compactFavs);
  const okSettings = await cloudStorageSet(CLOUD_SETTINGS_KEY, prefsJson);
  const okFavs = await cloudStorageSet(CLOUD_FAV_IDS_KEY, favsJson);
  const okHistory = await cloudStorageSet(CLOUD_HISTORY_KEY, JSON.stringify(compactHist));

  return {
    ok: okSettings || okFavs || okHistory,
    syncedPrefs: okSettings,
    syncedCreds: Boolean(settings.syncCredentialsInCloud && okCreds),
    syncedFavs: compactFavs.length,
    totalFavs: Array.isArray(favorites) ? favorites.length : 0,
    syncedHistory: compactHist.length,
    bytesUsed: {
      prefs: utf8ByteLength(prefsJson),
      favorites: utf8ByteLength(favsJson),
    },
  };
}

export async function restoreFromCloudStorage() {
  const info = getTelegramInfo();
  if (!info.cloudStorageSupported) {
    return { ok: false, reason: 'Telegram CloudStorage недоступен.' };
  }

  const [rawPrefs, rawCreds, rawFavs, rawHistory] = await Promise.all([
    cloudStorageGet(CLOUD_SETTINGS_KEY),
    cloudStorageGet(CLOUD_CREDS_KEY),
    cloudStorageGet(CLOUD_FAV_IDS_KEY),
    cloudStorageGet(CLOUD_HISTORY_KEY),
  ]);

  let prefs = null;
  let favs = [];
  let history = [];

  if (rawPrefs) {
    try {
      const parsed = JSON.parse(rawPrefs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        prefs = {
          ...(typeof parsed.source === 'string' ? { source: parsed.source } : {}),
          ...(typeof parsed.customEndpoint === 'string' ? { customEndpoint: sanitizeUrl(parsed.customEndpoint, { allowHttp: true }) } : {}),
          ...(typeof parsed.customApiType === 'string' ? { customApiType: parsed.customApiType } : {}),
          ...(typeof parsed.columns === 'string' ? { columns: parsed.columns } : {}),
          ...(typeof parsed.fit === 'string' ? { fit: parsed.fit } : {}),
          ...(typeof parsed.paginationMode === 'string' ? { paginationMode: parsed.paginationMode } : {}),
          ...(Number.isFinite(Number(parsed.pageSize)) ? { pageSize: Number(parsed.pageSize) } : {}),
          ...(parsed.safeMode === 'safe' || parsed.safeMode === 'all' ? { safeMode: parsed.safeMode } : {}),
          ...(typeof parsed.sort === 'string' ? { sort: parsed.sort } : {}),
          ...(typeof parsed.mediaFilter === 'string' ? { mediaFilter: parsed.mediaFilter } : {}),
          ...(Number.isFinite(Number(parsed.cacheTtlMinutes)) ? { cacheTtlMinutes: Number(parsed.cacheTtlMinutes) } : {}),
          ...(typeof parsed.syncTelegramTheme === 'boolean' ? { syncTelegramTheme: parsed.syncTelegramTheme } : {}),
          ...(typeof parsed.hapticsEnabled === 'boolean' ? { hapticsEnabled: parsed.hapticsEnabled } : {}),
          ...(typeof parsed.cloudSyncEnabled === 'boolean' ? { cloudSyncEnabled: parsed.cloudSyncEnabled } : {}),
          ...(typeof parsed.syncCredentialsInCloud === 'boolean' ? { syncCredentialsInCloud: parsed.syncCredentialsInCloud } : {}),
          ...(typeof parsed.loopVideo === 'boolean' ? { loopVideo: parsed.loopVideo } : {}),
          ...(typeof parsed.autoplayVideo === 'boolean' ? { autoplayVideo: parsed.autoplayVideo } : {}),
        };
      }
    } catch {
      prefs = null;
    }
  }

  if (rawCreds) {
    try {
      const parsed = JSON.parse(rawCreds);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        prefs = prefs || {};
        if (typeof parsed.userId === 'string') prefs.userId = parsed.userId.slice(0, 128);
        if (typeof parsed.apiKey === 'string') prefs.apiKey = parsed.apiKey.slice(0, 512);
      }
    } catch {
      // Ignore malformed credentials
    }
  }

  if (rawFavs) {
    try {
      const parsed = JSON.parse(rawFavs);
      if (Array.isArray(parsed)) {
        favs = parsed
          .map((e) => {
            if (!e || typeof e !== 'object' || !e.id) return null;
            const mediaUrl = sanitizeUrl(e.u);
            if (!mediaUrl) return null;
            const thumbUrl = sanitizeUrl(e.p) || mediaUrl;
            const originalUrl = sanitizeUrl(e.o, { allowHttp: true }) || mediaUrl;
            return {
              id: String(e.id).slice(0, 96),
              title: String(e.t || 'Публикация').slice(0, 160),
              description: '',
              author: String(e.au || '').slice(0, 80),
              license: '',
              mediaUrl,
              thumbUrl,
              originalUrl,
              type: e.m === 'video' ? 'video' : 'image',
              mime: e.m === 'video' ? 'video/mp4' : 'image/jpeg',
              source: String(e.s || 'wikimedia').slice(0, 24),
              tags: Array.isArray(e.tg) ? e.tg.slice(0, 28).map((x) => String(x).slice(0, 48)) : [],
              width: Number(e.w) || 0,
              height: Number(e.h) || 0,
              sizeBytes: Number(e.sz) || 0,
              duration: Number(e.d) || 0,
              rating: '',
              score: null,
              createdAt: '',
              savedAt: Number(e.sa) || Date.now(),
            };
          })
          .filter(Boolean);
      }
    } catch {
      favs = [];
    }
  }

  if (rawHistory) {
    try {
      const parsed = JSON.parse(rawHistory);
      if (Array.isArray(parsed)) {
        history = parsed.filter((s) => typeof s === 'string' && s.trim()).slice(0, 14);
      }
    } catch {
      history = [];
    }
  }

  return {
    ok: Boolean(prefs || favs.length || history.length),
    prefs,
    favs,
    history,
  };
}

export function mergeHistory(cloudHistory) {
  if (!Array.isArray(cloudHistory) || cloudHistory.length === 0) return loadHistory();
  const merged = [...new Set([...loadHistory(), ...cloudHistory])].slice(0, 14);
  writeJSON(KEYS.history, merged);
  return merged;
}

let cloudSyncTimer = null;
export function scheduleCloudSync(getSettings, getFavorites, delayMs = 600) {
  if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => {
    cloudSyncTimer = null;
    const s = getSettings();
    if (!s || s.cloudSyncEnabled === false) return;
    syncToCloudStorage(s, getFavorites(), { history: loadHistory() }).catch(() => {});
  }, delayMs);
}
