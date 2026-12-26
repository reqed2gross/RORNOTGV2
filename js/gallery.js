/**
 * RORNO Telegram — Adaptive Media Gallery Renderer
 * Builds accessible media cards, loading skeletons, fallback frames,
 * and handles both infinite scroll and classic pagination.
 */

import { formatBytes, sanitizeUrl } from './api.js';
import { haptic } from './telegram.js';

export function formatDuration(seconds) {
  const s = Math.floor(Number(seconds) || 0);
  if (s <= 0) return '';
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function buildFallbackNode(item) {
  const wrap = document.createElement('div');
  wrap.className = 'media-fallback';
  wrap.innerHTML =
    item.type === 'video'
      ? `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="15" height="14" rx="2"></rect><polygon points="22 7 17 12 22 17 22 7"></polygon></svg>`
      : `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><path d="M21 15l-5-5L5 21"></path></svg>`;

  const title = document.createElement('span');
  title.className = 'media-fallback-title';
  title.textContent = item.title || 'Медиафайл';
  wrap.appendChild(title);
  return wrap;
}

function buildCardMetaText(item) {
  const parts = [];
  if (item.type === 'video') {
    const dur = formatDuration(item.duration);
    if (dur) parts.push(dur);
    else parts.push('Видео');
  }
  if (item.width > 0 && item.height > 0) {
    parts.push(`${item.width}×${item.height}`);
  }
  const size = formatBytes(item.sizeBytes);
  if (size) parts.push(size);
  if (item.score !== null && Number.isFinite(item.score)) {
    parts.push(`★ ${item.score}`);
  }
  if (parts.length === 0) {
    parts.push(item.type === 'video' ? 'Видео' : 'Изображение');
  }
  return parts.join(' · ');
}

export function createMediaCard(item, { index, isFavorite, onOpen, onToggleFavorite }) {
  const article = document.createElement('article');
  article.className = 'media-card';
  article.dataset.id = item.id;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'media-card-trigger';
  trigger.setAttribute('aria-label', `Открыть ${item.type === 'video' ? 'видео' : 'изображение'}: ${item.title}`);

  const safeThumb = sanitizeUrl(item.thumbUrl);
  const safeMedia = sanitizeUrl(item.mediaUrl);
  const thumbSrc = safeThumb || (item.type === 'image' ? safeMedia : '');
  if (thumbSrc) {
    const img = document.createElement('img');
    img.className = 'media-thumb';
    img.src = thumbSrc;
    img.alt = item.title || 'Публикация';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';

    img.addEventListener('load', () => {
      img.classList.add('is-loaded');
    });

    img.addEventListener('error', () => {
      // Retry full image URL once if thumbnail failed on image posts
      if (item.type === 'image' && safeMedia && img.src !== safeMedia && !img.dataset.retried) {
        img.dataset.retried = '1';
        img.src = safeMedia;
        return;
      }
      img.remove();
      trigger.appendChild(buildFallbackNode(item));
    });

    trigger.appendChild(img);
  } else {
    trigger.appendChild(buildFallbackNode(item));
  }

  if (item.type === 'video') {
    const scrim = document.createElement('div');
    scrim.className = 'media-scrim';
    trigger.appendChild(scrim);

    const indicator = document.createElement('span');
    indicator.className = 'media-video-indicator tabular';
    const dur = formatDuration(item.duration);
    indicator.innerHTML = `<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>`;
    const lbl = document.createElement('span');
    lbl.textContent = dur || 'VIDEO';
    indicator.appendChild(lbl);
    trigger.appendChild(indicator);
  }

  trigger.addEventListener('click', () => {
    haptic('tap');
    onOpen(index);
  });

  // Favorite toggle button
  const favBtn = document.createElement('button');
  favBtn.type = 'button';
  favBtn.className = `card-fav-btn${isFavorite ? ' is-active' : ''}`;
  favBtn.setAttribute('aria-label', isFavorite ? 'Убрать из избранного' : 'Добавить в избранное');
  favBtn.setAttribute('aria-pressed', String(Boolean(isFavorite)));
  favBtn.innerHTML = `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>`;

  favBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextState = onToggleFavorite(item);
    favBtn.classList.toggle('is-active', nextState);
    favBtn.setAttribute('aria-pressed', String(nextState));
    favBtn.setAttribute('aria-label', nextState ? 'Убрать из избранного' : 'Добавить в избранное');
  });

  // Clean unboxed footer metadata
  const body = document.createElement('div');
  body.className = 'media-card-body';

  const titleEl = document.createElement('p');
  titleEl.className = 'media-card-title';
  titleEl.textContent = item.title || 'Публикация';

  const metaEl = document.createElement('div');
  metaEl.className = 'media-card-meta tabular';
  metaEl.textContent = buildCardMetaText(item);

  body.append(titleEl, metaEl);
  article.append(trigger, favBtn, body);
  return article;
}

export function renderGalleryItems(container, items, options) {
  const { append = false, startIndex = 0, isFavorite, onOpen, onToggleFavorite } = options;
  if (!append) container.innerHTML = '';

  const frag = document.createDocumentFragment();
  items.forEach((item, idx) => {
    frag.appendChild(
      createMediaCard(item, {
        index: startIndex + idx,
        isFavorite: isFavorite(item.id),
        onOpen,
        onToggleFavorite,
      })
    );
  });
  container.appendChild(frag);
}

export function updateFavoriteStatesInGrid(container, isFavoriteFn) {
  container.querySelectorAll('.media-card').forEach((card) => {
    const id = card.dataset.id;
    const btn = card.querySelector('.card-fav-btn');
    if (!id || !btn) return;
    const active = isFavoriteFn(id);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.setAttribute('aria-label', active ? 'Убрать из избранного' : 'Добавить в избранное');
  });
}

export function showSkeletons(container, count = 10, columns = 'auto') {
  container.dataset.columns = columns;
  container.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const sk = document.createElement('div');
    sk.className = 'skeleton-card';
    frag.appendChild(sk);
  }
  container.appendChild(frag);
  container.hidden = false;
}

export function hideSkeletons(container) {
  container.hidden = true;
  container.innerHTML = '';
}

export function applyGridPreferences(container, { columns = 'auto', fit = 'cover' }) {
  if (!container) return;
  container.dataset.columns = String(columns || 'auto');
  container.dataset.fit = fit === 'contain' ? 'contain' : 'cover';
}
