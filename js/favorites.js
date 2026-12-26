/**
 * RORNO Telegram — Favorites Manager
 * Handles persistent favorites, search/type filtering, JSON export/import,
 * and optional Telegram CloudStorage synchronization.
 */

import { sanitizeUrl } from './api.js';
import { applyGridPreferences, renderGalleryItems } from './gallery.js';
import { loadFavorites, saveFavorites } from './storage.js';
import { confirmAction, haptic } from './telegram.js';

const MAX_FAVORITES = 500;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ITEMS = 500;
const MAX_TAGS = 28;

function sanitizeFavoriteRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id).trim().slice(0, 96) : '';
  if (!id) return null;

  const mediaUrl = sanitizeUrl(raw.mediaUrl || raw.thumbUrl);
  const thumbUrl = sanitizeUrl(raw.thumbUrl) || mediaUrl;
  const originalUrl = sanitizeUrl(raw.originalUrl, { allowHttp: true }) || mediaUrl;
  if (!mediaUrl && !thumbUrl) return null;

  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .filter((t) => typeof t === 'string' || typeof t === 'number')
        .map((t) => String(t).trim().slice(0, 48))
        .filter(Boolean)
        .slice(0, MAX_TAGS)
    : [];

  return {
    id,
    source: typeof raw.source === 'string' ? raw.source.slice(0, 24) : 'wikimedia',
    type: raw.type === 'video' ? 'video' : 'image',
    mime: typeof raw.mime === 'string' ? raw.mime.slice(0, 48) : '',
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 160) : 'Публикация',
    description: typeof raw.description === 'string' ? raw.description.slice(0, 1200) : '',
    author: typeof raw.author === 'string' ? raw.author.slice(0, 120) : '',
    license: typeof raw.license === 'string' ? raw.license.slice(0, 80) : '',
    thumbUrl: thumbUrl || mediaUrl,
    mediaUrl: mediaUrl || thumbUrl,
    originalUrl: originalUrl || mediaUrl || thumbUrl,
    width: Math.max(0, Math.min(Number(raw.width) || 0, 50000)),
    height: Math.max(0, Math.min(Number(raw.height) || 0, 50000)),
    sizeBytes: Math.max(0, Number(raw.sizeBytes) || 0),
    duration: Math.max(0, Number(raw.duration) || 0),
    rating: typeof raw.rating === 'string' ? raw.rating.slice(0, 16) : '',
    score: raw.score !== null && raw.score !== '' && Number.isFinite(Number(raw.score)) ? Number(raw.score) : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 48) : '',
    tags,
    savedAt: Number.isFinite(Number(raw.savedAt)) && Number(raw.savedAt) > 0 ? Number(raw.savedAt) : Date.now(),
  };
}

export function createFavoritesController({ getSettings, onOpenViewer, onToast, onChange }) {
  const grid = document.getElementById('favorites-grid');
  const emptyEl = document.getElementById('favorites-empty');
  const summaryEl = document.getElementById('favorites-summary');
  const searchInput = document.getElementById('fav-search-input');
  const clearBtn = document.getElementById('btn-fav-clear');
  const exportBtn = document.getElementById('btn-fav-export');
  const importBtn = document.getElementById('btn-fav-import');
  const importInput = document.getElementById('fav-import-input');
  const desktopCountEl = document.getElementById('desktop-fav-count');
  const mobileCountEl = document.getElementById('mobile-fav-count');
  const filterBtns = Array.from(document.querySelectorAll('[data-fav-filter]'));

  let items = loadFavorites();
  let filterType = 'all';
  let filterQuery = '';
  let filteredSnapshot = [];

  function syncBadges() {
    const count = items.length;
    const label = count > 99 ? '99+' : String(count);

    desktopCountEl.textContent = label;
    desktopCountEl.hidden = count === 0;

    mobileCountEl.textContent = label;
    mobileCountEl.hidden = count === 0;

    clearBtn.hidden = count === 0;
  }

  function isFavorite(id) {
    return items.some((x) => x.id === id);
  }

  function toggle(item) {
    if (!item || !item.id) return false;
    const prev = items.slice();
    const existingIdx = items.findIndex((x) => x.id === item.id);
    let added = false;

    if (existingIdx !== -1) {
      items.splice(existingIdx, 1);
      added = false;
    } else {
      if (items.length >= MAX_FAVORITES) {
        haptic('warning');
        onToast?.(`Достигнут лимит избранного (${MAX_FAVORITES})`, 'error');
        return false;
      }
      const clean = sanitizeFavoriteRecord({ ...item, savedAt: Date.now() });
      if (!clean) {
        haptic('error');
        onToast?.('Недопустимая ссылка публикации', 'error');
        return false;
      }
      items.unshift(clean);
      added = true;
    }

    if (!saveFavorites(items)) {
      items = prev;
      haptic('error');
      onToast?.('Не удалось сохранить: недостаточно памяти (localStorage)', 'error');
      return !added;
    }

    haptic(added ? 'success' : 'selection');
    onToast?.(added ? 'Добавлено в избранное' : 'Удалено из избранного', added ? 'accent' : 'default');
    syncBadges();
    render();
    onChange?.(items);
    return added;
  }

  function computeFiltered() {
    const q = filterQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filterType !== 'all' && item.type !== filterType) return false;
      if (!q) return true;
      const inTitle = String(item.title || '').toLowerCase().includes(q);
      const inAuthor = String(item.author || '').toLowerCase().includes(q);
      const inTags = Array.isArray(item.tags)
        ? item.tags.some((t) => String(t).toLowerCase().includes(q))
        : false;
      return inTitle || inAuthor || inTags;
    });
  }

  function formatRuCount(n) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return `${n} публикация`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return `${n} публикации`;
    return `${n} публикаций`;
  }

  function render() {
    const settings = getSettings();
    applyGridPreferences(grid, settings);
    filteredSnapshot = computeFiltered();

    summaryEl.textContent =
      filteredSnapshot.length === items.length
        ? `${formatRuCount(items.length)} сохранено`
        : `Показано ${filteredSnapshot.length} из ${items.length}`;

    if (filteredSnapshot.length === 0) {
      grid.innerHTML = '';
      grid.hidden = true;
      emptyEl.hidden = false;
      const titleEl = emptyEl.querySelector('.empty-title');
      const descEl = emptyEl.querySelector('.empty-description');
      if (items.length > 0) {
        titleEl.textContent = 'Ничего не подходит под фильтр';
        descEl.textContent = 'Очистите строку фильтра или переключите тип медиа.';
      } else {
        titleEl.textContent = 'В избранном пусто';
        descEl.textContent =
          'Отмечайте понравившиеся изображения и видео в ленте или при полноэкранном просмотре.';
      }
      return;
    }

    emptyEl.hidden = true;
    grid.hidden = false;
    renderGalleryItems(grid, filteredSnapshot, {
      append: false,
      startIndex: 0,
      isFavorite,
      onOpen: (idx) => onOpenViewer(filteredSnapshot, idx),
      onToggleFavorite: toggle,
    });
  }

  function exportJson() {
    if (items.length === 0) {
      onToast?.('Нет записей для экспорта');
      return;
    }
    const payload = {
      app: 'RORNO Telegram',
      exportedAt: new Date().toISOString(),
      count: items.length,
      items,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rorno-favorites-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    haptic('success');
    onToast?.('Файл избранного сохранён', 'accent');
  }

  async function importJsonFile(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      haptic('error');
      onToast?.('Файл слишком большой (макс. 5 МБ)', 'error');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
      if (!list) throw new Error('Invalid format');

      const prev = items.slice();
      const existingIds = new Set(items.map((x) => x.id));
      let addedCount = 0;
      let skippedCount = 0;

      for (const row of list.slice(0, MAX_IMPORT_ITEMS)) {
        if (items.length >= MAX_FAVORITES) {
          skippedCount += 1;
          break;
        }
        const clean = sanitizeFavoriteRecord(row);
        if (!clean || existingIds.has(clean.id)) {
          skippedCount += 1;
          continue;
        }
        existingIds.add(clean.id);
        items.push(clean);
        addedCount += 1;
      }

      if (!saveFavorites(items)) {
        items = prev;
        haptic('error');
        onToast?.('Ошибка сохранения: переполнено localStorage', 'error');
        return;
      }

      syncBadges();
      render();
      onChange?.(items);
      haptic('success');
      const note = skippedCount > 0 ? ` (пропущено: ${skippedCount})` : '';
      onToast?.(`Импортировано: ${addedCount}${note}`, 'accent');
    } catch {
      haptic('error');
      onToast?.('Не удалось прочитать JSON-файл избранного', 'error');
    }
  }

  function mergeFromCloud(cloudFavs) {
    if (!Array.isArray(cloudFavs) || cloudFavs.length === 0) return 0;
    const prev = items.slice();
    const byId = new Map(items.map((x, idx) => [x.id, idx]));
    let added = 0;
    let updated = 0;

    for (const raw of cloudFavs) {
      const clean = sanitizeFavoriteRecord(raw);
      if (!clean) continue;

      if (byId.has(clean.id)) {
        // Preserve richer local metadata when merging from compact CloudStorage records
        const idx = byId.get(clean.id);
        const existing = items[idx];
        const merged = {
          ...existing,
          tags: existing.tags?.length ? existing.tags : clean.tags,
          width: existing.width || clean.width,
          height: existing.height || clean.height,
          duration: existing.duration || clean.duration,
          sizeBytes: existing.sizeBytes || clean.sizeBytes,
          author: existing.author || clean.author,
        };
        if (JSON.stringify(merged) !== JSON.stringify(existing)) {
          items[idx] = merged;
          updated += 1;
        }
        continue;
      }

      if (items.length >= MAX_FAVORITES) break;
      byId.set(clean.id, items.length);
      items.push(clean);
      added += 1;
    }

    if (added > 0 || updated > 0) {
      if (!saveFavorites(items)) {
        items = prev;
        onToast?.('Не удалось сохранить данные из CloudStorage (localStorage полон)', 'error');
        return 0;
      }
      syncBadges();
      render();
      onChange?.(items);
    }
    return added;
  }

  /* ---------- Listeners ---------- */
  searchInput.addEventListener('input', () => {
    filterQuery = searchInput.value;
    render();
  });

  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      haptic('selection');
      filterType = btn.dataset.favFilter || 'all';
      filterBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      render();
    });
  });

  exportBtn.addEventListener('click', exportJson);
  importBtn.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    importJsonFile(file);
  });

  clearBtn.addEventListener('click', async () => {
    const ok = await confirmAction(
      `Удалить все публикации из избранного (${items.length})? Это действие нельзя отменить.`,
      'Очистить'
    );
    if (!ok) return;
    const prev = items.slice();
    items = [];
    if (!saveFavorites(items)) {
      items = prev;
      haptic('error');
      onToast?.('Не удалось очистить хранилище', 'error');
      return;
    }
    syncBadges();
    render();
    onChange?.(items);
    haptic('warning');
    onToast?.('Избранное очищено');
  });

  syncBadges();

  return {
    getAll: () => items,
    isFavorite,
    toggle,
    render,
    mergeFromCloud,
  };
}
