/**
 * RORNO Telegram — Fullscreen Media Viewer
 * Supports high-res images, HTML5 video, swipe prev/next navigation,
 * double-tap & pinch zoom, pan when zoomed, keyboard shortcuts,
 * clickable tags, favorite toggle, and Telegram BackButton binding.
 */

import { formatBytes, sanitizeUrl } from './api.js';
import { formatDuration } from './gallery.js';
import {
  haptic,
  openExternalLink,
  pushBackHandler,
  removeBackHandler,
} from './telegram.js';

export function createViewer({ isFavorite, onToggleFavorite, onTagClick, getSettings, onToast }) {
  const root = document.getElementById('media-viewer');
  const stage = document.getElementById('viewer-stage');
  const closeBtn = document.getElementById('viewer-close');
  const prevBtn = document.getElementById('viewer-prev');
  const nextBtn = document.getElementById('viewer-next');
  const counterEl = document.getElementById('viewer-counter');
  const zoomBtn = document.getElementById('viewer-zoom-toggle');
  const favBtn = document.getElementById('viewer-fav-btn');
  const infoToggleBtn = document.getElementById('viewer-info-toggle');
  const infoPanel = document.getElementById('viewer-info-panel');
  const infoCloseBtn = document.getElementById('viewer-info-close');

  const loaderEl = document.getElementById('viewer-loader');
  const imageEl = document.getElementById('viewer-image');
  const videoEl = document.getElementById('viewer-video');
  const fallbackEl = document.getElementById('viewer-fallback');
  const fallbackText = document.getElementById('viewer-fallback-text');
  const fallbackLink = document.getElementById('viewer-fallback-link');

  const titleEl = document.getElementById('viewer-title');
  const metaLineEl = document.getElementById('viewer-meta-line');
  const descEl = document.getElementById('viewer-description');
  const tagsEl = document.getElementById('viewer-tags');
  const copyLinkBtn = document.getElementById('viewer-copy-link');
  const openOrigBtn = document.getElementById('viewer-open-original');

  let items = [];
  let currentIndex = 0;
  let isOpen = false;
  let infoOpen = false;

  // Zoom / Pan state
  let scale = 1;
  let panX = 0;
  let panY = 0;
  let dragActive = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let originX = 0;
  let originY = 0;
  let lastTapAt = 0;

  // Swipe state
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeDeltaX = 0;

  function activeItem() {
    return items[currentIndex] || null;
  }

  function applyTransform(instant = false) {
    imageEl.classList.toggle('is-dragging', instant);
    imageEl.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${scale})`;
    zoomBtn.classList.toggle('is-active', scale > 1.05);
  }

  function resetZoom() {
    scale = 1;
    panX = 0;
    panY = 0;
    applyTransform(true);
  }

  function syncFavoriteButton() {
    const item = activeItem();
    const active = item ? isFavorite(item.id) : false;
    favBtn.classList.toggle('is-active', active);
    favBtn.setAttribute('aria-pressed', String(active));
    favBtn.setAttribute('aria-label', active ? 'Убрать из избранного' : 'Добавить в избранное');
  }

  function setInfoOpen(open) {
    infoOpen = Boolean(open);
    infoPanel.hidden = !infoOpen;
    infoToggleBtn.classList.toggle('is-active', infoOpen);
    infoToggleBtn.setAttribute('aria-expanded', String(infoOpen));
    root.classList.toggle('has-info-open', infoOpen);
  }

  function stopVideo() {
    try {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    } catch {
      // Ignore
    }
  }

  function renderInfo(item) {
    titleEl.textContent = item.title || 'Публикация';

    const metaParts = [];
    metaParts.push(item.type === 'video' ? 'Видео' : 'Изображение');
    if (item.width > 0 && item.height > 0) metaParts.push(`${item.width}×${item.height}`);
    const sz = formatBytes(item.sizeBytes);
    if (sz) metaParts.push(sz);
    const dur = formatDuration(item.duration);
    if (dur) metaParts.push(dur);
    if (item.author) metaParts.push(item.author);
    if (item.license) metaParts.push(item.license);
    if (item.score !== null && Number.isFinite(item.score)) metaParts.push(`★ ${item.score}`);

    metaLineEl.textContent = metaParts.join(' · ');

    if (item.description) {
      descEl.textContent = item.description;
      descEl.hidden = false;
    } else {
      descEl.hidden = true;
    }

    tagsEl.innerHTML = '';
    const tags = Array.isArray(item.tags) ? item.tags.slice(0, 24) : [];
    if (tags.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'field-hint';
      empty.textContent = 'Теги не указаны';
      tagsEl.appendChild(empty);
    } else {
      for (const tag of tags) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'viewer-tag-btn';
        btn.textContent = tag;
        btn.addEventListener('click', () => {
          haptic('selection');
          close();
          onTagClick(tag);
        });
        tagsEl.appendChild(btn);
      }
    }
  }

  function renderMedia() {
    const item = activeItem();
    if (!item) return;

    const settings = getSettings();
    resetZoom();
    stopVideo();

    counterEl.textContent = `${currentIndex + 1} / ${items.length}`;
    prevBtn.disabled = currentIndex <= 0;
    nextBtn.disabled = currentIndex >= items.length - 1;
    syncFavoriteButton();
    renderInfo(item);

    fallbackEl.hidden = true;
    imageEl.hidden = true;
    videoEl.hidden = true;
    loaderEl.hidden = false;

    const origUrl = sanitizeUrl(item.originalUrl || item.mediaUrl, { allowHttp: true });
    if (origUrl) {
      fallbackLink.href = origUrl;
      fallbackLink.hidden = false;
    } else {
      fallbackLink.removeAttribute('href');
      fallbackLink.hidden = true;
    }

    if (item.type === 'video') {
      zoomBtn.hidden = true;
      const videoSrc = sanitizeUrl(item.mediaUrl);
      if (!videoSrc) {
        loaderEl.hidden = true;
        fallbackText.textContent = 'Недопустимый или небезопасный адрес видеофайла.';
        fallbackEl.hidden = false;
        return;
      }
      videoEl.loop = Boolean(settings.loopVideo);
      videoEl.autoplay = Boolean(settings.autoplayVideo);
      videoEl.poster = sanitizeUrl(item.thumbUrl) || '';
      videoEl.hidden = false;
      videoEl.src = videoSrc;

      const onCanPlay = () => {
        loaderEl.hidden = true;
      };
      const onError = () => {
        loaderEl.hidden = true;
        videoEl.hidden = true;
        fallbackText.textContent =
          'Этот видеоформат не воспроизводится встроенным плеером устройства. Откройте оригинал.';
        fallbackEl.hidden = false;
      };

      videoEl.onloadeddata = onCanPlay;
      videoEl.oncanplay = onCanPlay;
      videoEl.onerror = onError;
      if (settings.autoplayVideo) {
        videoEl.play().catch(() => {});
      }
    } else {
      zoomBtn.hidden = false;
      const safeMedia = sanitizeUrl(item.mediaUrl);
      const safeThumb = sanitizeUrl(item.thumbUrl);
      const targetSrc = safeMedia || safeThumb;
      if (!targetSrc) {
        loaderEl.hidden = true;
        fallbackText.textContent = 'Недопустимый или небезопасный адрес изображения.';
        fallbackEl.hidden = false;
        return;
      }

      imageEl.alt = item.title || 'Изображение';
      imageEl.style.opacity = '0';
      imageEl.hidden = false;

      imageEl.onload = () => {
        loaderEl.hidden = true;
        imageEl.style.opacity = '1';
      };
      imageEl.onerror = () => {
        if (safeThumb && imageEl.src !== safeThumb && !imageEl.dataset.fallbackTried) {
          imageEl.dataset.fallbackTried = '1';
          imageEl.src = safeThumb;
          return;
        }
        loaderEl.hidden = true;
        imageEl.hidden = true;
        fallbackText.textContent = 'Не удалось загрузить изображение напрямую.';
        fallbackEl.hidden = false;
      };

      delete imageEl.dataset.fallbackTried;
      imageEl.src = targetSrc;
    }

    // Preload adjacent images for instant navigation
    preloadAdjacent(currentIndex - 1);
    preloadAdjacent(currentIndex + 1);
  }

  function preloadAdjacent(idx) {
    const neighbor = items[idx];
    if (!neighbor || neighbor.type !== 'image') return;
    const safeUrl = sanitizeUrl(neighbor.mediaUrl);
    if (!safeUrl) return;
    const pre = new Image();
    pre.referrerPolicy = 'no-referrer';
    pre.src = safeUrl;
  }

  function open(list, index = 0) {
    if (!Array.isArray(list) || list.length === 0) return;
    items = list;
    currentIndex = Math.min(Math.max(0, index), list.length - 1);
    isOpen = true;
    root.hidden = false;
    document.body.style.overflow = 'hidden';
    setInfoOpen(false);
    renderMedia();
    pushBackHandler('viewer', close);
    closeBtn.focus();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    root.hidden = true;
    document.body.style.overflow = '';
    stopVideo();
    imageEl.removeAttribute('src');
    resetZoom();
    setInfoOpen(false);
    removeBackHandler('viewer');
  }

  function navigate(delta) {
    const nextIdx = currentIndex + delta;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    haptic('selection');
    currentIndex = nextIdx;
    renderMedia();
  }

  function toggleZoom() {
    const item = activeItem();
    if (!item || item.type === 'video') return;
    haptic('tap');
    if (scale > 1.05) {
      resetZoom();
    } else {
      scale = 2.2;
      panX = 0;
      panY = 0;
      applyTransform(false);
    }
  }

  async function copyLink() {
    const item = activeItem();
    if (!item) return;
    const link = item.originalUrl || item.mediaUrl;
    if (!link) return;

    try {
      await navigator.clipboard.writeText(link);
      haptic('success');
      onToast?.('Ссылка скопирована', 'accent');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = link;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        onToast?.('Ссылка скопирована', 'accent');
      } catch {
        onToast?.('Не удалось скопировать ссылку', 'error');
      }
      ta.remove();
    }
  }

  /* ---------- Event Listeners ---------- */
  closeBtn.addEventListener('click', () => {
    haptic('tap');
    close();
  });

  prevBtn.addEventListener('click', () => navigate(-1));
  nextBtn.addEventListener('click', () => navigate(1));
  zoomBtn.addEventListener('click', toggleZoom);

  favBtn.addEventListener('click', () => {
    const item = activeItem();
    if (!item) return;
    onToggleFavorite(item);
    syncFavoriteButton();
  });

  infoToggleBtn.addEventListener('click', () => {
    haptic('selection');
    setInfoOpen(!infoOpen);
  });

  infoCloseBtn.addEventListener('click', () => setInfoOpen(false));
  copyLinkBtn.addEventListener('click', copyLink);

  openOrigBtn.addEventListener('click', () => {
    const item = activeItem();
    if (!item) return;
    openExternalLink(item.originalUrl || item.mediaUrl);
  });

  // Double-tap / double-click zoom on image
  imageEl.addEventListener('dblclick', (e) => {
    e.preventDefault();
    toggleZoom();
  });

  // Pointer pan when zoomed in
  imageEl.addEventListener('pointerdown', (e) => {
    if (scale <= 1.05) return;
    dragActive = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    originX = panX;
    originY = panY;
    imageEl.setPointerCapture?.(e.pointerId);
  });

  imageEl.addEventListener('pointermove', (e) => {
    if (!dragActive) return;
    panX = originX + (e.clientX - dragStartX);
    panY = originY + (e.clientY - dragStartY);
    applyTransform(true);
  });

  const endDrag = () => {
    dragActive = false;
  };
  imageEl.addEventListener('pointerup', endDrag);
  imageEl.addEventListener('pointercancel', endDrag);

  // Touch swipe for prev/next navigation (only when not zoomed)
  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || scale > 1.05) return;
      const now = Date.now();
      if (e.target === imageEl && now - lastTapAt < 280) {
        toggleZoom();
        lastTapAt = 0;
        return;
      }
      lastTapAt = now;
      swipeStartX = e.touches[0].clientX;
      swipeStartY = e.touches[0].clientY;
      swipeDeltaX = 0;
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length !== 1 || scale > 1.05) return;
      swipeDeltaX = e.touches[0].clientX - swipeStartX;
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchend',
    (e) => {
      if (scale > 1.05 || !e.changedTouches.length) return;
      const dy = Math.abs(e.changedTouches[0].clientY - swipeStartY);
      if (Math.abs(swipeDeltaX) > 60 && dy < 90) {
        if (swipeDeltaX < 0) navigate(1);
        else navigate(-1);
      }
      swipeDeltaX = 0;
    },
    { passive: true }
  );

  // Keyboard shortcuts (Telegram Desktop / Web)
  document.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    if (e.target?.matches('input, textarea, select')) return;

    if (e.key === 'Escape') {
      if (infoOpen) setInfoOpen(false);
      else close();
    } else if (e.key === 'ArrowLeft') {
      navigate(-1);
    } else if (e.key === 'ArrowRight') {
      navigate(1);
    } else if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') {
      const item = activeItem();
      if (item) {
        onToggleFavorite(item);
        syncFavoriteButton();
      }
    } else if (e.key === 'i' || e.key === 'I' || e.key === 'ш' || e.key === 'Ш') {
      setInfoOpen(!infoOpen);
    } else if (e.key === 'z' || e.key === 'Z' || e.key === 'я' || e.key === 'Я') {
      toggleZoom();
    }
  });

  return {
    open,
    close,
    isOpen: () => isOpen,
    syncFavoriteButton,
    updateItems(newList) {
      if (!isOpen) return;
      items = newList;
      if (currentIndex >= items.length) {
        currentIndex = Math.max(0, items.length - 1);
      }
      counterEl.textContent = `${currentIndex + 1} / ${items.length}`;
      prevBtn.disabled = currentIndex <= 0;
      nextBtn.disabled = currentIndex >= items.length - 1;
    },
  };
}
