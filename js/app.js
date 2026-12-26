/**
 * RORNO Telegram — Main Application Controller
 * Pure ES6+ orchestrator connecting Telegram WebApp SDK, client-side API,
 * search, gallery, fullscreen viewer, favorites, and settings.
 */

import { getSourcePreset, searchPosts } from './api.js';
import { createFavoritesController } from './favorites.js';
import {
  applyGridPreferences,
  hideSkeletons,
  renderGalleryItems,
  showSkeletons,
  updateFavoriteStatesInGrid,
} from './gallery.js';
import { createSearchController } from './search.js';
import { createSettingsController } from './settings.js';
import {
  loadSettings,
  mergeHistory,
  restoreFromCloudStorage,
  saveSettings,
  scheduleCloudSync,
} from './storage.js';
import {
  getTelegramInfo,
  haptic,
  initTelegram,
  pushBackHandler,
  removeBackHandler,
  setHapticsEnabled,
  setThemeSync,
} from './telegram.js';
import { createViewer } from './viewer.js';

function bootstrap() {
  let settings = loadSettings();

  initTelegram({
    syncTheme: settings.syncTelegramTheme,
    haptics: settings.hapticsEnabled,
  });

  // Core DOM refs
  const appShell = document.getElementById('app');
  const views = {
    feed: document.getElementById('view-feed'),
    favorites: document.getElementById('view-favorites'),
    settings: document.getElementById('view-settings'),
  };
  const navButtons = Array.from(document.querySelectorAll('[data-nav]'));
  const mediaFilterBtns = Array.from(document.querySelectorAll('[data-media-filter]'));
  const headerSearchFocusBtn = document.getElementById('btn-header-search-focus');
  const refreshBtn = document.getElementById('btn-refresh');
  const resultsSummary = document.getElementById('results-summary');
  const feedErrorEl = document.getElementById('feed-error');
  const galleryGrid = document.getElementById('gallery-grid');
  const gallerySkeleton = document.getElementById('gallery-skeleton');
  const galleryEmpty = document.getElementById('gallery-empty');
  const emptyResetBtn = document.getElementById('btn-empty-reset');

  const paginationBar = document.getElementById('pagination-bar');
  const pagePrevBtn = document.getElementById('btn-page-prev');
  const pageNextBtn = document.getElementById('btn-page-next');
  const pageIndicator = document.getElementById('page-indicator');
  const scrollSentinel = document.getElementById('scroll-sentinel');
  const loadMoreWrap = document.getElementById('load-more-wrap');
  const loadMoreBtn = document.getElementById('btn-load-more');

  // Filter Sheet refs
  const filterBtn = document.getElementById('btn-header-filter');
  const filterBackdrop = document.getElementById('filter-backdrop');
  const filterSheet = document.getElementById('filter-sheet');
  const filterCloseBtn = document.getElementById('btn-filter-close');
  const filterResetBtn = document.getElementById('btn-filter-reset');
  const filterApplyBtn = document.getElementById('btn-filter-apply');

  const toastRegion = document.getElementById('toast-region');

  // Feed state
  let currentView = 'feed';
  let feedItems = [];
  let currentPage = 1;
  let hasMore = false;
  let isLoading = false;
  let feedAbort = null;
  let filterSheetOpen = false;
  let draftFilter = {};

  function showToast(message, tone = 'default') {
    if (!toastRegion) return;
    const el = document.createElement('div');
    el.className = `toast${tone === 'accent' ? ' is-accent' : ''}${tone === 'error' ? ' is-error' : ''}`;
    el.textContent = message;
    toastRegion.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      el.style.transition = 'opacity 180ms ease, transform 180ms ease';
      setTimeout(() => el.remove(), 200);
    }, 2400);
  }

  // Forward declarations for cross-module wiring
  let viewer = null;
  let search = null;
  let settingsCtrl = null;

  const favorites = createFavoritesController({
    getSettings: () => settings,
    onOpenViewer: (list, idx) => viewer.open(list, idx),
    onToast: showToast,
    onChange: () => {
      updateFavoriteStatesInGrid(galleryGrid, favorites.isFavorite);
      viewer?.syncFavoriteButton();
      scheduleCloudSync(() => settings, favorites.getAll);
    },
  });

  viewer = createViewer({
    isFavorite: favorites.isFavorite,
    onToggleFavorite: (item) => favorites.toggle(item),
    onTagClick: (tag) => {
      switchView('feed');
      search.setQuery(tag, { trigger: true });
    },
    getSettings: () => settings,
    onToast: showToast,
  });

  function updateSettings(partial, { syncCloud = true } = {}) {
    const prev = settings;
    settings = saveSettings(partial);

    if (partial.syncTelegramTheme !== undefined) {
      setThemeSync(settings.syncTelegramTheme);
    }
    if (partial.hapticsEnabled !== undefined) {
      setHapticsEnabled(settings.hapticsEnabled);
    }

    applyGridPreferences(galleryGrid, settings);
    if (currentView === 'favorites') {
      favorites.render();
    }
    syncPaginationUI();

    const needsRefetch =
      (partial.pageSize !== undefined && partial.pageSize !== prev.pageSize) ||
      (partial.safeMode !== undefined && partial.safeMode !== prev.safeMode) ||
      (partial.sort !== undefined && partial.sort !== prev.sort);
    if (needsRefetch && currentView === 'feed') {
      loadFeed({ page: 1, append: false });
    }
    if (syncCloud) {
      scheduleCloudSync(() => settings, favorites.getAll);
    }
    return settings;
  }

  search = createSearchController({
    getSettings: () => settings,
    onSearch: (q) => {
      loadFeed({ page: 1, append: false, queryOverride: q });
      scheduleCloudSync(() => settings, favorites.getAll);
    },
  });

  settingsCtrl = createSettingsController({
    getSettings: () => settings,
    updateSettings,
    getFavorites: favorites.getAll,
    onRestoreFavorites: (cloudFavs) => favorites.mergeFromCloud(cloudFavs),
    onRestoreHistory: (cloudHistory) => {
      mergeHistory(cloudHistory);
      search.refreshTags();
    },
    onHistoryChanged: () => {
      search.refreshTags();
      scheduleCloudSync(() => settings, favorites.getAll);
    },
    onSourceChanged: () => {
      search.refreshTags();
      loadFeed({ page: 1, append: false, bypassCache: true });
    },
    onToast: showToast,
  });

  /* ---------- View Navigation ---------- */
  function switchView(nextView) {
    if (!views[nextView]) return;
    currentView = nextView;
    appShell.dataset.view = nextView;

    Object.entries(views).forEach(([key, section]) => {
      section.hidden = key !== nextView;
      section.classList.toggle('is-active', key === nextView);
    });

    navButtons.forEach((btn) => {
      if (btn.classList.contains('brand-mark')) return;
      btn.classList.toggle('is-active', btn.dataset.nav === nextView);
    });

    if (nextView === 'feed') {
      removeBackHandler('subview');
      applyGridPreferences(galleryGrid, settings);
    } else {
      pushBackHandler('subview', () => switchView('feed'));
      if (nextView === 'favorites') favorites.render();
      if (nextView === 'settings') settingsCtrl.render();
    }

    if (nextView !== 'feed' && viewer.isOpen()) {
      viewer.close();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  navButtons.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const target = btn.dataset.nav;
      if (!target) return;
      e.preventDefault();
      haptic('selection');
      switchView(target);
    });
  });

  headerSearchFocusBtn.addEventListener('click', () => {
    haptic('tap');
    if (currentView !== 'feed') switchView('feed');
    search.focus();
  });

  /* ---------- Media Filter Segmented Control ---------- */
  function syncMediaFilterButtons() {
    mediaFilterBtns.forEach((btn) => {
      const active = btn.dataset.mediaFilter === settings.mediaFilter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  mediaFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.mediaFilter || 'all';
      if (next === settings.mediaFilter) return;
      haptic('selection');
      settings = saveSettings({ mediaFilter: next });
      syncMediaFilterButtons();
      scheduleCloudSync(() => settings, favorites.getAll);
      loadFeed({ page: 1, append: false });
    });
  });

  /* ---------- Error Banner ---------- */
  function showFeedError(err) {
    feedErrorEl.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'state-banner-head';
    head.innerHTML = `
      <svg class="state-banner-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"></circle>
        <line x1="12" y1="8" x2="12" y2="12.5"></line>
        <circle cx="12" cy="16" r="0.6" fill="currentColor"></circle>
      </svg>
    `;

    const copy = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'state-banner-title';
    title.textContent = err?.title || 'Ошибка загрузки';
    const desc = document.createElement('p');
    desc.className = 'state-banner-text';
    desc.textContent = `${err?.message || 'Не удалось получить публикации.'}${err?.hint ? ` ${err.hint}` : ''}`;
    copy.append(title, desc);
    head.appendChild(copy);

    const actions = document.createElement('div');
    actions.className = 'state-banner-actions';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn-accent';
    retryBtn.textContent = 'Повторить';
    retryBtn.addEventListener('click', () => {
      loadFeed({ page: currentPage, append: false, bypassCache: true });
    });

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'btn-secondary';
    settingsBtn.textContent = 'Настроить источник';
    settingsBtn.addEventListener('click', () => switchView('settings'));

    actions.append(retryBtn, settingsBtn);
    feedErrorEl.append(head, actions);
    feedErrorEl.hidden = false;
  }

  function hideFeedError() {
    feedErrorEl.hidden = true;
    feedErrorEl.innerHTML = '';
  }

  /* ---------- Pagination UI ---------- */
  function syncPaginationUI() {
    const isPagesMode = settings.paginationMode === 'pages';
    const hasItems = feedItems.length > 0;

    if (!hasItems) {
      paginationBar.hidden = true;
      loadMoreWrap.hidden = true;
      return;
    }

    if (isPagesMode) {
      paginationBar.hidden = false;
      loadMoreWrap.hidden = true;
      pagePrevBtn.disabled = currentPage <= 1 || isLoading;
      pageNextBtn.disabled = !hasMore || isLoading;
      pageIndicator.textContent = `Страница ${currentPage}`;
    } else {
      paginationBar.hidden = true;
      loadMoreWrap.hidden = !hasMore;
      loadMoreBtn.disabled = isLoading;
      loadMoreBtn.textContent = isLoading ? 'Загрузка...' : 'Загрузить ещё';
    }
  }

  pagePrevBtn.addEventListener('click', () => {
    if (currentPage <= 1 || isLoading) return;
    haptic('selection');
    loadFeed({ page: currentPage - 1, append: false });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  pageNextBtn.addEventListener('click', () => {
    if (!hasMore || isLoading) return;
    haptic('selection');
    loadFeed({ page: currentPage + 1, append: false });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  loadMoreBtn.addEventListener('click', () => {
    if (!hasMore || isLoading) return;
    haptic('tap');
    loadFeed({ page: currentPage + 1, append: true });
  });

  refreshBtn.addEventListener('click', () => {
    haptic('tap');
    loadFeed({ page: 1, append: false, bypassCache: true });
  });

  emptyResetBtn.addEventListener('click', () => {
    haptic('selection');
    const preset = getSourcePreset(settings.source);
    settings = saveSettings({ mediaFilter: 'all' });
    syncMediaFilterButtons();
    scheduleCloudSync(() => settings, favorites.getAll);
    search.setQuery(preset.defaultTags[0] || '', { trigger: true });
  });

  /* ---------- Core Feed Fetch ---------- */
  async function loadFeed({ page = 1, append = false, bypassCache = false, queryOverride } = {}) {
    if (feedAbort) {
      feedAbort.abort();
    }
    const ctrl = new AbortController();
    feedAbort = ctrl;

    const query = queryOverride !== undefined ? queryOverride : search.getQuery();
    isLoading = true;
    hideFeedError();
    galleryEmpty.hidden = true;

    applyGridPreferences(galleryGrid, settings);

    if (!append) {
      galleryGrid.innerHTML = '';
      showSkeletons(gallerySkeleton, Math.min(Number(settings.pageSize) || 12, 12), settings.columns);
      resultsSummary.textContent = 'Загрузка...';
    } else {
      syncPaginationUI();
    }

    try {
      const res = await searchPosts({
        settings,
        query,
        mediaFilter: settings.mediaFilter,
        sort: settings.sort,
        safeMode: settings.safeMode,
        page,
        bypassCache,
        signal: ctrl.signal,
      });

      if (ctrl.signal.aborted) return;

      hideSkeletons(gallerySkeleton);
      currentPage = page;
      hasMore = Boolean(res.hasMore);

      if (append) {
        const existingIds = new Set(feedItems.map((x) => x.id));
        const fresh = res.items.filter((x) => !existingIds.has(x.id));
        const startIdx = feedItems.length;
        feedItems = [...feedItems, ...fresh];
        renderGalleryItems(galleryGrid, fresh, {
          append: true,
          startIndex: startIdx,
          isFavorite: favorites.isFavorite,
          onOpen: (idx) => viewer.open(feedItems, idx),
          onToggleFavorite: (item) => favorites.toggle(item),
        });
        viewer.updateItems(feedItems);
      } else {
        feedItems = res.items;
        renderGalleryItems(galleryGrid, feedItems, {
          append: false,
          startIndex: 0,
          isFavorite: favorites.isFavorite,
          onOpen: (idx) => viewer.open(feedItems, idx),
          onToggleFavorite: (item) => favorites.toggle(item),
        });
      }

      if (feedItems.length === 0) {
        galleryEmpty.hidden = false;
        resultsSummary.textContent = `${res.sourceName} · 0`;
      } else {
        const totalLabel = res.totalEstimate
          ? ` из ~${res.totalEstimate.toLocaleString('ru-RU')}`
          : '';
        const cacheLabel = res.fromCache ? ' · кэш' : '';
        resultsSummary.textContent = `${res.sourceName} · ${feedItems.length}${totalLabel}${cacheLabel}`;
      }
    } catch (err) {
      if (err?.code === 'ABORTED' || ctrl.signal.aborted) return;
      hideSkeletons(gallerySkeleton);
      if (!append) {
        feedItems = [];
      }
      showFeedError(err);
      resultsSummary.textContent = 'Ошибка источника';
      haptic('error');
    } finally {
      if (!ctrl.signal.aborted) {
        isLoading = false;
        syncPaginationUI();
      }
    }
  }

  /* ---------- Infinite Scroll Observer ---------- */
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(
      (entries) => {
        if (currentView !== 'feed') return;
        if (settings.paginationMode !== 'infinite') return;
        if (isLoading || !hasMore) return;
        if (entries.some((e) => e.isIntersecting)) {
          loadFeed({ page: currentPage + 1, append: true });
        }
      },
      { rootMargin: '420px 0px' }
    );
    observer.observe(scrollSentinel);
  }

  /* ---------- Filter Bottom Sheet ---------- */
  function syncDraftFilterUI() {
    filterSheet.querySelectorAll('[data-sort]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.sort === draftFilter.sort);
    });
    filterSheet.querySelectorAll('[data-rating]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.rating === draftFilter.safeMode);
    });
    filterSheet.querySelectorAll('[data-cols]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.cols === String(draftFilter.columns));
    });
    filterSheet.querySelectorAll('[data-fit]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.fit === draftFilter.fit);
    });
  }

  function openFilterSheet() {
    draftFilter = {
      sort: settings.sort,
      safeMode: settings.safeMode,
      columns: String(settings.columns),
      fit: settings.fit,
    };
    syncDraftFilterUI();
    filterSheetOpen = true;
    filterBackdrop.hidden = false;
    filterSheet.hidden = false;
    filterBtn.setAttribute('aria-expanded', 'true');
    filterBtn.classList.add('is-active');
    pushBackHandler('filters', closeFilterSheet);
  }

  function closeFilterSheet() {
    if (!filterSheetOpen) return;
    filterSheetOpen = false;
    filterBackdrop.hidden = true;
    filterSheet.hidden = true;
    filterBtn.setAttribute('aria-expanded', 'false');
    filterBtn.classList.remove('is-active');
    removeBackHandler('filters');
  }

  filterBtn.addEventListener('click', () => {
    haptic('tap');
    if (filterSheetOpen) closeFilterSheet();
    else openFilterSheet();
  });
  filterBackdrop.addEventListener('click', closeFilterSheet);
  filterCloseBtn.addEventListener('click', closeFilterSheet);

  filterSheet.addEventListener('click', (e) => {
    const btn = e.target.closest('.opt-btn');
    if (!btn) return;
    haptic('selection');
    if (btn.dataset.sort) draftFilter.sort = btn.dataset.sort;
    if (btn.dataset.rating) draftFilter.safeMode = btn.dataset.rating;
    if (btn.dataset.cols) draftFilter.columns = btn.dataset.cols;
    if (btn.dataset.fit) draftFilter.fit = btn.dataset.fit;
    syncDraftFilterUI();
  });

  filterResetBtn.addEventListener('click', () => {
    haptic('selection');
    draftFilter = { sort: 'relevant', safeMode: 'safe', columns: 'auto', fit: 'cover' };
    syncDraftFilterUI();
  });

  filterApplyBtn.addEventListener('click', () => {
    haptic('success');
    closeFilterSheet();
    updateSettings(draftFilter);
    showToast('Фильтры применены', 'accent');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && filterSheetOpen) {
      closeFilterSheet();
    }
  });

  /* ---------- Initial Boot ---------- */
  const defaultQueryForSource = (s) =>
    s.source === 'wikimedia' ? s.defaultQuery || 'architecture night' : '';

  syncMediaFilterButtons();
  applyGridPreferences(galleryGrid, settings);
  search.setQuery(defaultQueryForSource(settings), { trigger: true });

  // Auto-restore persistent memory from Telegram CloudStorage when running in Telegram
  if (getTelegramInfo().cloudStorageSupported) {
    restoreFromCloudStorage()
      .then((res) => {
        if (!res?.ok) return;

        if (res.history?.length) {
          mergeHistory(res.history);
          search.refreshTags();
        }
        if (res.favs?.length) {
          favorites.mergeFromCloud(res.favs);
        }

        if (res.prefs && res.prefs.cloudSyncEnabled !== false) {
          const prev = settings;
          const nextPrefs = { ...res.prefs };
          // Never wipe locally saved credentials with empty values from cloud
          if (!nextPrefs.apiKey && prev.apiKey) delete nextPrefs.apiKey;
          if (!nextPrefs.userId && prev.userId) delete nextPrefs.userId;

          const sourceChanged =
            (nextPrefs.source !== undefined && nextPrefs.source !== prev.source) ||
            (nextPrefs.customEndpoint !== undefined && nextPrefs.customEndpoint !== prev.customEndpoint) ||
            (nextPrefs.customApiType !== undefined && nextPrefs.customApiType !== prev.customApiType) ||
            (nextPrefs.apiKey !== undefined && nextPrefs.apiKey !== prev.apiKey) ||
            (nextPrefs.userId !== undefined && nextPrefs.userId !== prev.userId) ||
            (nextPrefs.mediaFilter !== undefined && nextPrefs.mediaFilter !== prev.mediaFilter);

          settings = saveSettings(nextPrefs);
          if (nextPrefs.syncTelegramTheme !== undefined) {
            setThemeSync(settings.syncTelegramTheme);
          }
          if (nextPrefs.hapticsEnabled !== undefined) {
            setHapticsEnabled(settings.hapticsEnabled);
          }
          syncMediaFilterButtons();
          applyGridPreferences(galleryGrid, settings);
          syncPaginationUI();

          if (currentView === 'favorites') {
            favorites.render();
          } else if (
            currentView === 'settings' &&
            !document.activeElement?.closest('#settings-container')
          ) {
            settingsCtrl.render();
          }

          if (sourceChanged) {
            search.refreshTags();
            search.setQuery(defaultQueryForSource(settings), { trigger: true });
          }
        }
      })
      .catch(() => {});
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
