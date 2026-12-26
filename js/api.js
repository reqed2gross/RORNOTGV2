/**
 * RORNO Telegram — Client-Side Fetch API Layer
 * Direct browser requests only (no backend, no hidden proxy, no mock data).
 * Supports Wikimedia Commons (CORS-enabled default), Danbooru JSON,
 * Gelbooru/Safebooru DAPI (JSON/XML), and Custom HTTPS JSON endpoints.
 */

import { getCachedResponse, sanitizeUrl, setCachedResponse } from './storage.js';

export { sanitizeUrl };

export const SOURCE_PRESETS = Object.freeze([
  {
    id: 'wikimedia',
    name: 'Wikimedia Commons',
    endpoint: 'https://commons.wikimedia.org/w/api.php',
    note: 'Открытый HTTPS API с поддержкой CORS (origin=*). Работает сразу без ключа, поддерживает фото и видео.',
    requiresKey: false,
    corsFriendly: true,
    defaultTags: ['architecture night', 'space nebula', 'tokyo street', 'ocean waves', 'mountain sunset', 'timelapse'],
  },
  {
    id: 'danbooru',
    name: 'Danbooru JSON API',
    endpoint: 'https://danbooru.donmai.us/posts.json',
    note: 'Возвращает Access-Control-Allow-Origin: *. Возможны ограничения частоты запросов или антибот-проверки на стороне сервера.',
    requiresKey: false,
    corsFriendly: true,
    defaultTags: ['scenery', 'night', 'cityscape', 'sky', 'clouds', 'water'],
  },
  {
    id: 'rule34',
    name: 'Rule34 API (нужны ID и API-ключ)',
    endpoint: 'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1',
    note: 'Поддерживает CORS (Access-Control-Allow-Origin: *). Требуются ваши личные User ID и API-ключ (укажите ниже).',
    requiresKey: true,
    corsFriendly: true,
    defaultTags: ['scenery', 'night', 'sunset', 'city', 'water', 'sky'],
  },
  {
    id: 'dapi',
    name: 'Safebooru / DAPI',
    endpoint: 'https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1',
    note: 'Совместим с DAPI (JSON/XML). Внимание: safebooru.org не отдаёт заголовок Access-Control-Allow-Origin, поэтому прямые запросы из браузера блокируются CORS — укажите CORS-совместимый адрес.',
    requiresKey: false,
    corsFriendly: false,
    defaultTags: ['scenery', 'night', 'sunset', 'city', 'forest', 'starry_sky'],
  },
  {
    id: 'custom',
    name: 'Свой HTTPS API (RORNO PC)',
    endpoint: '',
    note: 'Укажите точный HTTPS URL вашего источника данных. Сервер источника должен возвращать заголовок Access-Control-Allow-Origin.',
    requiresKey: false,
    corsFriendly: false,
    defaultTags: ['architecture', 'nature', 'night', 'portrait'],
  },
]);

export class ApiError extends Error {
  /**
   * @param {'CORS' | 'HTTPS_REQUIRED' | 'OFFLINE' | 'TIMEOUT' | 'AUTH' | 'RATE_LIMIT' | 'HTTP' | 'PARSE' | 'CONFIG' | 'ABORTED'} code
   * @param {string} title
   * @param {string} message
   * @param {string} [hint]
   */
  constructor(code, title, message, hint = '') {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.title = title;
    this.hint = hint;
  }
}

export function getSourcePreset(sourceId) {
  return SOURCE_PRESETS.find((p) => p.id === sourceId) || SOURCE_PRESETS[0];
}

function stripHtml(raw) {
  if (!raw) return '';
  const doc = new DOMParser().parseFromString(String(raw), 'text/html');
  return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
}

function normalizeUrl(url, options) {
  return sanitizeUrl(url, options);
}

function validateEndpointSecurity(endpoint) {
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new ApiError(
      'CONFIG',
      'Некорректный адрес API',
      `Не удалось разобрать URL: ${endpoint}`,
      'Проверьте формат адреса в разделе «Настройки» (должен начинаться с https://).'
    );
  }

  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    parsed.protocol === 'http:'
  ) {
    throw new ApiError(
      'HTTPS_REQUIRED',
      'Требуется HTTPS',
      'Telegram Mini App работает по защищённому протоколу HTTPS и блокирует HTTP-запросы (mixed content).',
      'Используйте HTTPS-версию адреса API источника.'
    );
  }

  return parsed;
}

/**
 * Normalizes any rule34.xxx / www.rule34.xxx / bare api.rule34.xxx URL to the CORS-friendly DAPI endpoint.
 * Returns the original trimmed string for non-Rule34 URLs.
 */
export function normalizeRule34Endpoint(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let withProto = trimmed;
  if (/^(www\.|api\.)?rule34\.xxx(\/|$|\?)/i.test(withProto)) {
    withProto = `https://${withProto}`;
  }
  let parsed;
  try {
    parsed = new URL(withProto);
  } catch {
    return trimmed;
  }
  if (!/^(www\.|api\.)?rule34\.xxx$/i.test(parsed.hostname)) {
    return trimmed;
  }
  parsed.protocol = 'https:';
  parsed.hostname = 'api.rule34.xxx';
  if (!parsed.pathname || parsed.pathname === '/') {
    parsed.pathname = '/index.php';
  }
  const pageParam = parsed.searchParams.get('page');
  const sParam = parsed.searchParams.get('s');
  if (!pageParam || pageParam === 'post' || sParam === 'list') {
    parsed.searchParams.set('page', 'dapi');
    parsed.searchParams.set('s', 'post');
    parsed.searchParams.set('q', 'index');
  } else {
    if (!parsed.searchParams.has('s')) parsed.searchParams.set('s', 'post');
    if (!parsed.searchParams.has('q')) parsed.searchParams.set('q', 'index');
  }
  if (!parsed.searchParams.has('json')) {
    parsed.searchParams.set('json', '1');
  }
  return parsed.toString();
}

async function fetchWithTimeout(url, { timeoutMs = 15000, signal, headers = {} } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ApiError(
      'OFFLINE',
      'Нет подключения к сети',
      'Устройство сейчас офлайн. Проверьте интернет-соединение и повторите попытку.',
      'Ранее просмотренные страницы могут быть доступны из кэша.'
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort('timeout'), timeoutMs);

  const onExternalAbort = () => controller.abort('external');
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new ApiError('ABORTED', 'Запрос отменён', 'Запрос был отменён.');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let targetHost = '';
  try {
    targetHost = new URL(url).hostname;
  } catch {
    targetHost = 'источник';
  }

  try {
    const response = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers,
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new ApiError(
          'AUTH',
          `Доступ запрещён (HTTP ${response.status})`,
          'Источник отклонил запрос. Возможно, требуется API-ключ, User ID или сервер ограничивает запросы из браузера.',
          'Проверьте параметры авторизации в «Настройках».'
        );
      }
      if (response.status === 429) {
        throw new ApiError(
          'RATE_LIMIT',
          'Превышен лимит запросов (HTTP 429)',
          'API временно ограничил частоту обращений.',
          'Подождите несколько секунд и нажмите «Обновить».'
        );
      }
      throw new ApiError(
        'HTTP',
        `Ошибка источника (HTTP ${response.status})`,
        `Сервер вернул статус ${response.status} ${response.statusText || ''}`.trim(),
        'Попробуйте изменить запрос или проверить адрес API в «Настройках».'
      );
    }

    return response;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (controller.signal.aborted) {
      if (controller.signal.reason === 'external') {
        throw new ApiError('ABORTED', 'Запрос отменён', 'Запрос был заменён новым.');
      }
      throw new ApiError(
        'TIMEOUT',
        'Тайм-аут запроса',
        `Источник ${targetHost} не ответил вовремя (превышено 15 сек).`,
        'Повторите запрос или уменьшите количество публикаций на страницу.'
      );
    }
    const rawDetail = String(err?.message || '').replace(/https?:\/\/\S+/gi, '').trim();
    const detailSuffix = rawDetail ? ` (${rawDetail})` : '';
    let hint =
      'Без собственного backend работают только HTTPS API с заголовком Access-Control-Allow-Origin.';
    if (/^(www\.)?rule34\.xxx$/i.test(targetHost)) {
      hint =
        'Для Rule34 используйте поддомен https://api.rule34.xxx (оставьте поле «Адрес API» пустым).';
    } else if (/^api\.rule34\.xxx$/i.test(targetHost)) {
      hint =
        'api.rule34.xxx обычно отдаёт CORS (*), значит запрос заблокирован сетью/провайдером или Cloudflare на этом устройстве (проверьте VPN/другую сеть или выберите Wikimedia Commons).';
    } else if (/safebooru\.org|gelbooru\.com/i.test(targetHost)) {
      hint = `${targetHost} не отдаёт заголовок Access-Control-Allow-Origin, поэтому браузер блокирует прямой запрос. Выберите Rule34 API или Wikimedia Commons.`;
    }
    throw new ApiError(
      'CORS',
      `Запрос к ${targetHost} заблокирован (CORS / сеть)`,
      `Браузер или WebView Telegram не смог получить ответ от ${targetHost}${detailSuffix}.`,
      hint
    );
  } finally {
    clearTimeout(timeoutId);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

function makeCacheKey(params) {
  return JSON.stringify({
    s: params.source,
    e:
      params.source === 'custom' ||
      params.source === 'dapi' ||
      params.source === 'rule34' ||
      params.source === 'danbooru'
        ? params.customEndpoint
        : '',
    a: params.source === 'custom' ? params.customApiType : '',
    au: params.apiKey && params.userId ? 1 : 0,
    q: params.query.trim().toLowerCase(),
    m: params.mediaFilter,
    o: params.sort,
    r: params.safeMode,
    p: params.page,
    l: params.pageSize,
  });
}

function detectMediaType(mime = '', url = '') {
  const m = String(mime).toLowerCase();
  const u = String(url).toLowerCase();
  if (m.startsWith('video/') || /\.(mp4|webm|ogv|mov|m4v)(\?|$)/i.test(u)) return 'video';
  return 'image';
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export { formatBytes };

/* ---------- Adapter 1: Wikimedia Commons (CORS-ready default) ---------- */
async function fetchWikimedia({ query, mediaFilter, sort, page, pageSize, signal }) {
  const cleanQuery = query.trim() || 'architecture night';
  let typeClause = 'filetype:bitmap|video';
  if (mediaFilter === 'image') typeClause = 'filetype:bitmap';
  else if (mediaFilter === 'video') typeClause = 'filetype:video';

  const gsrsearch = `${cleanQuery} ${typeClause}`;
  const gsroffset = Math.max(0, (page - 1) * pageSize);

  const gsrSortMap = {
    newest: 'create_timestamp_desc',
    popular: 'relevance',
    relevant: 'relevance',
  };

  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');
  url.searchParams.set('origin', '*');
  url.searchParams.set('generator', 'search');
  url.searchParams.set('gsrnamespace', '6'); // File: namespace
  url.searchParams.set('gsrsearch', gsrsearch);
  url.searchParams.set('gsrlimit', String(pageSize));
  url.searchParams.set('gsroffset', String(gsroffset));
  if (gsrSortMap[sort]) {
    url.searchParams.set('gsrsort', gsrSortMap[sort]);
  }
  url.searchParams.set('prop', 'imageinfo');
  url.searchParams.set('iiprop', 'url|size|mime|extmetadata|timestamp');
  url.searchParams.set('iiurlwidth', '1280');

  const res = await fetchWithTimeout(url.toString(), { signal });
  let data;
  try {
    data = await res.json();
  } catch {
    throw new ApiError('PARSE', 'Ошибка ответа', 'Wikimedia вернула некорректный JSON.');
  }

  if (data?.error) {
    const errCode = String(data.error.code || '').toLowerCase();
    const errInfo = String(data.error.info || 'Источник вернул ошибку при обработке запроса.');
    const isBusy =
      errCode.includes('too-busy') ||
      errCode.includes('ratelimited') ||
      errCode.includes('maxlag') ||
      errCode.includes('timeout');
    throw new ApiError(
      isBusy ? 'RATE_LIMIT' : 'HTTP',
      isBusy ? 'Поиск Wikimedia временно перегружен' : `Ошибка Wikimedia API (${errCode || 'api'})`,
      errInfo,
      isBusy
        ? 'Подождите несколько секунд и нажмите «Повторить» или выберите другой источник.'
        : 'Попробуйте изменить поисковый запрос.'
    );
  }

  const pages = Array.isArray(data?.query?.pages) ? data.query.pages : [];
  pages.sort((a, b) => (a.index || 0) - (b.index || 0));

  const items = [];
  for (const p of pages) {
    const info = p.imageinfo?.[0];
    if (!info || !info.url) continue;

    const mime = info.mime || '';
    const fullUrl = normalizeUrl(info.url);
    if (!fullUrl) continue;
    const type = detectMediaType(mime, fullUrl);

    // Filter out non-visual docs (PDF, DjVu, audio)
    if (!mime.startsWith('image/') && !mime.startsWith('video/')) continue;
    if (mime === 'image/tiff' || mime === 'image/vnd.djvu') continue;
    if (mediaFilter === 'video' && type !== 'video') continue;
    if (mediaFilter === 'image' && type !== 'image') continue;

    const rawTitle = String(p.title || '').replace(/^File:/i, '').replace(/\.[^.]+$/, '');
    const ext = info.extmetadata || {};
    const desc = stripHtml(ext.ImageDescription?.value || '');
    const artist = stripHtml(ext.Artist?.value || '');
    const license = stripHtml(ext.LicenseShortName?.value || '');
    const rawCats = String(ext.Categories?.value || '')
      .split('|')
      .map((c) => c.trim())
      .filter((c) => c && !/^(CC-|GFDL|Self-published|Media |Files |Pages |Wikipedia|Articles)/i.test(c))
      .slice(0, 14);

    const safeThumb = normalizeUrl(info.thumburl);
    const width = Number(info.width) || 0;
    const sizeBytes = Number(info.size) || 0;
    const thumbUrl = safeThumb || (type === 'image' ? fullUrl : '');
    const useOptimizedPreview =
      type === 'image' && Boolean(safeThumb) && (width > 1800 || sizeBytes > 3_500_000);
    const mediaUrl = useOptimizedPreview ? safeThumb : fullUrl;
    const originalUrl = normalizeUrl(info.descriptionurl || info.url, { allowHttp: true }) || fullUrl;

    items.push({
      id: `wm_${p.pageid}`,
      source: 'wikimedia',
      type,
      mime,
      title: rawTitle || `Файл #${p.pageid}`,
      description: desc,
      author: artist,
      license,
      thumbUrl,
      mediaUrl,
      originalUrl,
      width,
      height: Number(info.height) || 0,
      sizeBytes,
      duration: Number(info.duration) || 0,
      rating: 'safe',
      score: null,
      createdAt: info.timestamp || '',
      tags: rawCats.length ? rawCats : cleanQuery.split(/\s+/).filter(Boolean),
    });
  }

  const hasMore = Boolean(data?.continue?.gsroffset != null);
  const totalEstimate = Number(data?.query?.searchinfo?.totalhits) || null;

  return {
    items,
    hasMore,
    totalEstimate,
    sourceName: 'Wikimedia Commons',
  };
}

/* ---------- Adapter 2: Danbooru JSON API ---------- */
async function fetchDanbooru({ query, mediaFilter, sort, safeMode, page, pageSize, apiKey, userId, customEndpoint, signal }) {
  const endpointBase = customEndpoint?.trim() || 'https://danbooru.donmai.us/posts.json';
  const url = validateEndpointSecurity(endpointBase);

  const tags = query.trim().split(/\s+/).filter(Boolean);
  if (safeMode === 'safe' && !tags.some((t) => t.startsWith('rating:'))) {
    tags.push('rating:g');
  }
  if (mediaFilter === 'video' && !tags.some((t) => t.startsWith('filetype:'))) {
    tags.push('filetype:mp4');
  } else if (mediaFilter === 'image' && !tags.some((t) => t.startsWith('filetype:'))) {
    tags.push('-filetype:mp4', '-filetype:webm');
  }
  if (sort === 'popular' && !tags.some((t) => t.startsWith('order:'))) {
    tags.push('order:score');
  }

  url.searchParams.set('tags', tags.join(' '));
  url.searchParams.set('page', String(page));
  url.searchParams.set('limit', String(Math.min(pageSize, 100)));

  if (apiKey && userId) {
    url.searchParams.set('login', userId);
    url.searchParams.set('api_key', apiKey);
  }

  const res = await fetchWithTimeout(url.toString(), { signal });
  let data;
  try {
    data = await res.json();
  } catch {
    throw new ApiError('PARSE', 'Ошибка ответа', 'Сервер Danbooru вернул некорректный JSON.');
  }

  if (!Array.isArray(data)) {
    throw new ApiError(
      'HTTP',
      'Неожиданный ответ источника',
      data?.message || 'Ожидался массив публикаций.',
      'Проверьте теги или права доступа (например, ограничение числа тегов).'
    );
  }

  const items = [];
  for (const post of data) {
    const fileUrl = normalizeUrl(post.file_url || post.large_file_url || post.preview_file_url);
    if (!fileUrl) continue;

    const ext = String(post.file_ext || '').toLowerCase();
    const isVideo = ext === 'mp4' || ext === 'webm' || detectMediaType('', fileUrl) === 'video';
    if (mediaFilter === 'video' && !isVideo) continue;
    if (mediaFilter === 'image' && isVideo) continue;

    const allTags = String(post.tag_string || '').split(/\s+/).filter(Boolean).slice(0, 28);
    const originHost = url.origin;

    items.push({
      id: `db_${post.id}`,
      source: 'danbooru',
      type: isVideo ? 'video' : 'image',
      mime: isVideo ? `video/${ext || 'mp4'}` : `image/${ext || 'jpeg'}`,
      title: `#${post.id}${post.tag_string_artist ? ` — ${post.tag_string_artist}` : ''}`,
      description: '',
      author: post.tag_string_artist || '',
      license: '',
      thumbUrl: normalizeUrl(post.preview_file_url || post.large_file_url || fileUrl),
      mediaUrl: normalizeUrl(post.large_file_url || fileUrl),
      originalUrl: normalizeUrl(`${originHost}/posts/${post.id}`, { allowHttp: true }),
      width: Number(post.image_width) || 0,
      height: Number(post.image_height) || 0,
      sizeBytes: Number(post.file_size) || 0,
      duration: Number(post.media_asset?.duration) || 0,
      rating: post.rating || '',
      score: Number.isFinite(post.score) ? post.score : null,
      createdAt: post.created_at || '',
      tags: allTags,
    });
  }

  return {
    items,
    hasMore: data.length >= pageSize,
    totalEstimate: null,
    sourceName: 'Danbooru API',
  };
}

/* ---------- Adapter 3: DAPI (Gelbooru / Safebooru / Rule34 compatible, JSON + XML) ---------- */
async function fetchDapi({ source, query, mediaFilter, sort, safeMode, page, pageSize, apiKey, userId, customEndpoint, signal }) {
  const defaultEp =
    source === 'rule34'
      ? 'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1'
      : 'https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1';
  const rawEndpoint = customEndpoint?.trim() || defaultEp;
  const endpointBase = normalizeRule34Endpoint(rawEndpoint) || defaultEp;
  const url = validateEndpointSecurity(endpointBase);

  const isRule34Api = /^api\.rule34\.xxx$/i.test(url.hostname);
  const effApiKey = apiKey?.trim() || url.searchParams.get('api_key')?.trim() || '';
  const effUserId = userId?.trim() || url.searchParams.get('user_id')?.trim() || '';
  if (isRule34Api && (!effApiKey || !effUserId)) {
    throw new ApiError(
      'AUTH',
      'Не указаны User ID или API-ключ',
      'Для api.rule34.xxx требуются личные User ID и API-ключ.',
      'Заполните поля «User ID» и «API-ключ» в разделе «Настройки» и нажмите «Сохранить источник».'
    );
  }

  const tags = query.trim().split(/\s+/).filter(Boolean);
  if (safeMode === 'safe' && !tags.some((t) => t.startsWith('rating:'))) {
    if (/gelbooru|rule34/i.test(url.hostname)) {
      tags.push('rating:general');
    }
  }
  if (mediaFilter === 'video' && !tags.some((t) => t.includes('video'))) {
    tags.push('video');
  }
  if (sort === 'popular' && !tags.some((t) => t.startsWith('sort:'))) {
    tags.push('sort:score:desc');
  }

  url.searchParams.set('tags', tags.join(' '));
  url.searchParams.set('pid', String(Math.max(0, page - 1)));
  url.searchParams.set('limit', String(Math.min(pageSize, 100)));
  if (apiKey) url.searchParams.set('api_key', apiKey);
  if (userId) url.searchParams.set('user_id', userId);

  const res = await fetchWithTimeout(url.toString(), { signal });
  const text = await res.text();
  if (!text.trim()) {
    return { items: [], hasMore: false, totalEstimate: 0, sourceName: url.hostname };
  }

  let rawPosts = [];
  let totalEstimate = null;

  if (text.trim().startsWith('<')) {
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const errNode = xml.querySelector('error, parsererror');
    if (errNode) {
      throw new ApiError(
        'HTTP',
        'Ошибка ответа DAPI',
        errNode.textContent?.trim() || 'Сервер вернул XML-ошибку.'
      );
    }
    const postsNode = xml.querySelector('posts');
    const countAttr = postsNode?.getAttribute('count');
    if (countAttr) totalEstimate = Number(countAttr) || null;
    rawPosts = Array.from(xml.querySelectorAll('post')).map((el) => ({
      id: el.getAttribute('id'),
      file_url: el.getAttribute('file_url'),
      sample_url: el.getAttribute('sample_url'),
      preview_url: el.getAttribute('preview_url'),
      tags: el.getAttribute('tags') || '',
      width: Number(el.getAttribute('width')) || 0,
      height: Number(el.getAttribute('height')) || 0,
      score: Number(el.getAttribute('score')),
      rating: el.getAttribute('rating') || '',
      created_at: el.getAttribute('created_at') || '',
      owner: el.getAttribute('owner') || '',
    }));
  } else {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ApiError('PARSE', 'Ошибка разбора ответа', 'Ответ API не похож ни на JSON, ни на XML.');
    }
    if (typeof parsed === 'string') {
      const msg = parsed.trim();
      const isAuth = /missing auth|unauthorized|invalid api|access denied|authentication/i.test(msg);
      throw new ApiError(
        isAuth ? 'AUTH' : 'HTTP',
        isAuth ? 'Требуется авторизация (User ID / API-ключ)' : 'Ответ источника',
        msg || 'Источник вернул текстовое сообщение вместо списка публикаций.',
        isAuth ? 'Проверьте поля «User ID» и «API-ключ» в разделе «Настройки».' : ''
      );
    }
    if (parsed && !Array.isArray(parsed) && (parsed.success === false || parsed.error)) {
      throw new ApiError(
        'HTTP',
        'Ошибка ответа DAPI',
        String(parsed.message || parsed.error || 'Источник отклонил запрос.')
      );
    }
    if (Array.isArray(parsed)) {
      rawPosts = parsed;
    } else if (Array.isArray(parsed?.post)) {
      rawPosts = parsed.post;
      totalEstimate = Number(parsed?.['@attributes']?.count) || null;
    } else if (Array.isArray(parsed?.posts)) {
      rawPosts = parsed.posts;
    }
  }

  const items = [];
  for (const post of rawPosts) {
    const fileUrl = normalizeUrl(post.file_url || post.sample_url || post.preview_url);
    if (!fileUrl) continue;

    const isVideo = detectMediaType('', fileUrl) === 'video';
    if (mediaFilter === 'video' && !isVideo) continue;
    if (mediaFilter === 'image' && isVideo) continue;

    const tagsArr = String(post.tags || '').trim().split(/\s+/).filter(Boolean).slice(0, 28);
    items.push({
      id: `dapi_${url.hostname}_${post.id}`,
      source: 'dapi',
      type: isVideo ? 'video' : 'image',
      mime: isVideo ? 'video/mp4' : 'image/jpeg',
      title: `#${post.id}`,
      description: '',
      author: post.owner || '',
      license: '',
      thumbUrl: normalizeUrl(post.preview_url || post.sample_url || fileUrl),
      mediaUrl: normalizeUrl(post.sample_url || fileUrl),
      originalUrl: fileUrl,
      width: Number(post.width) || 0,
      height: Number(post.height) || 0,
      sizeBytes: 0,
      duration: 0,
      rating: post.rating || '',
      score: Number.isFinite(post.score) ? post.score : null,
      createdAt: post.created_at || '',
      tags: tagsArr,
    });
  }

  return {
    items,
    hasMore: rawPosts.length >= pageSize,
    totalEstimate,
    sourceName: url.hostname,
  };
}

/* ---------- Adapter 4: Generic Custom JSON ---------- */
async function fetchGenericCustom({ query, mediaFilter, page, pageSize, apiKey, customEndpoint, signal }) {
  if (!customEndpoint?.trim()) {
    throw new ApiError(
      'CONFIG',
      'Не указан адрес API',
      'Для режима «Свой HTTPS API» нужно указать URL источника в «Настройках».',
      'Введите HTTPS-адрес вашего API и нажмите «Сохранить».'
    );
  }

  const url = validateEndpointSecurity(customEndpoint.trim());
  url.searchParams.set('tags', query.trim());
  url.searchParams.set('page', String(page));
  url.searchParams.set('limit', String(pageSize));
  if (apiKey) url.searchParams.set('api_key', apiKey);

  const res = await fetchWithTimeout(url.toString(), { signal });
  let parsed;
  try {
    parsed = await res.json();
  } catch {
    throw new ApiError('PARSE', 'Ошибка JSON', 'Пользовательский источник вернул невалидный JSON.');
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : Array.isArray(parsed?.posts)
        ? parsed.posts
        : Array.isArray(parsed?.data)
          ? parsed.data
          : Array.isArray(parsed?.results)
            ? parsed.results
            : [];

  const items = [];
  for (let i = 0; i < list.length; i += 1) {
    const row = list[i];
    if (!row || typeof row !== 'object') continue;
    const mediaUrl = normalizeUrl(
      row.file_url || row.media_url || row.url || row.image || row.src || ''
    );
    if (!mediaUrl) continue;

    const thumbUrl = normalizeUrl(
      row.preview_url || row.preview_file_url || row.thumb || row.thumbnail || mediaUrl
    );
    const isVideo =
      row.type === 'video' || detectMediaType(row.mime || '', mediaUrl) === 'video';
    if (mediaFilter === 'video' && !isVideo) continue;
    if (mediaFilter === 'image' && isVideo) continue;

    const rawTags = Array.isArray(row.tags)
      ? row.tags
      : String(row.tags || row.tag_string || '').split(/\s+/).filter(Boolean);

    items.push({
      id: `custom_${row.id ?? i}`,
      source: 'custom',
      type: isVideo ? 'video' : 'image',
      mime: row.mime || (isVideo ? 'video/mp4' : 'image/jpeg'),
      title: String(row.title || `#${row.id ?? i + 1}`),
      description: stripHtml(row.description || ''),
      author: String(row.author || row.owner || ''),
      license: String(row.license || ''),
      thumbUrl,
      mediaUrl,
      originalUrl: normalizeUrl(row.original_url || row.page_url || mediaUrl, { allowHttp: true }) || mediaUrl,
      width: Number(row.width || row.image_width) || 0,
      height: Number(row.height || row.image_height) || 0,
      sizeBytes: Number(row.file_size || row.size) || 0,
      duration: Number(row.duration) || 0,
      rating: String(row.rating || ''),
      score: Number.isFinite(Number(row.score)) ? Number(row.score) : null,
      createdAt: String(row.created_at || ''),
      tags: rawTags.map(String).slice(0, 28),
    });
  }

  return {
    items,
    hasMore: list.length >= pageSize,
    totalEstimate: Number(parsed?.total) || null,
    sourceName: url.hostname,
  };
}

/* ---------- Unified Public Search API ---------- */
export async function searchPosts(options) {
  const {
    settings,
    query = '',
    mediaFilter = settings.mediaFilter || 'all',
    sort = settings.sort || 'relevant',
    safeMode = settings.safeMode || 'safe',
    page = 1,
    bypassCache = false,
    signal,
  } = options;

  const params = {
    source: settings.source || 'wikimedia',
    customEndpoint: settings.customEndpoint || '',
    customApiType: settings.customApiType || 'dapi',
    apiKey: settings.apiKey || '',
    userId: settings.userId || '',
    query: String(query || '').trim(),
    mediaFilter,
    sort,
    safeMode,
    page: Math.max(1, Number(page) || 1),
    pageSize: Math.min(Math.max(Number(settings.pageSize) || 24, 6), 60),
    signal,
  };

  const cacheKey = makeCacheKey(params);
  if (!bypassCache && Number(settings.cacheTtlMinutes) > 0) {
    const cached = await getCachedResponse(cacheKey);
    if (cached?.payload) {
      return {
        ...cached.payload,
        fromCache: true,
        cachedAt: cached.savedAt,
      };
    }
  }

  const normalizedEp = normalizeRule34Endpoint(params.customEndpoint);
  const isRule34CustomUrl = /^(https?:\/\/)?(www\.|api\.)?rule34\.xxx(\/|$|\?)/i.test(
    params.customEndpoint.trim()
  );

  let result;
  if (isRule34CustomUrl && params.source !== 'wikimedia') {
    result = await fetchDapi({ ...params, customEndpoint: normalizedEp });
  } else if (params.source === 'wikimedia') {
    result = await fetchWikimedia(params);
  } else if (params.source === 'danbooru') {
    result = await fetchDanbooru(params);
  } else if (params.source === 'rule34' || params.source === 'dapi') {
    result = await fetchDapi({ ...params, customEndpoint: normalizedEp });
  } else if (params.source === 'custom') {
    if (params.customApiType === 'danbooru') {
      result = await fetchDanbooru(params);
    } else if (params.customApiType === 'dapi') {
      result = await fetchDapi({ ...params, customEndpoint: normalizedEp });
    } else {
      result = await fetchGenericCustom(params);
    }
  } else {
    result = await fetchWikimedia(params);
  }

  if (Number(settings.cacheTtlMinutes) > 0 && result.items.length > 0) {
    setCachedResponse(cacheKey, result, Number(settings.cacheTtlMinutes));
  }

  return {
    ...result,
    fromCache: false,
    cachedAt: Date.now(),
  };
}

/* ---------- Live Tag Autocomplete ---------- */
export async function fetchTagSuggestions(term, settings, signal) {
  const clean = String(term || '').trim();
  if (clean.length < 2) return [];

  try {
    if (settings.source === 'wikimedia') {
      const url = new URL('https://commons.wikimedia.org/w/api.php');
      url.searchParams.set('action', 'opensearch');
      url.searchParams.set('format', 'json');
      url.searchParams.set('origin', '*');
      url.searchParams.set('search', clean);
      url.searchParams.set('namespace', '14'); // Categories
      url.searchParams.set('limit', '6');

      const res = await fetchWithTimeout(url.toString(), { timeoutMs: 5000, signal });
      const data = await res.json();
      const titles = Array.isArray(data?.[1]) ? data[1] : [];
      return titles.map((t) => ({
        tag: String(t).replace(/^Category:/i, ''),
        meta: 'Категория',
      }));
    }

    if (settings.source === 'danbooru') {
      const url = new URL('https://danbooru.donmai.us/tags.json');
      url.searchParams.set('search[name_matches]', `${clean}*`);
      url.searchParams.set('search[order]', 'count');
      url.searchParams.set('limit', '6');

      const res = await fetchWithTimeout(url.toString(), { timeoutMs: 5000, signal });
      const data = await res.json();
      if (!Array.isArray(data)) return [];
      return data.map((t) => ({
        tag: String(t.name),
        meta: t.post_count ? String(t.post_count) : '',
      }));
    }
  } catch {
    return [];
  }

  return [];
}

/* ---------- CORS / Endpoint Diagnostic Probe ---------- */
export async function testSourceConnection(settings) {
  const started = performance.now();
  const preset = getSourcePreset(settings.source);
  const probeQuery =
    settings.source === 'wikimedia'
      ? settings.defaultQuery || 'architecture'
      : preset.defaultTags?.[0] || 'scenery';
  try {
    const res = await searchPosts({
      settings: { ...settings, pageSize: 6 },
      query: probeQuery,
      page: 1,
      bypassCache: true,
    });
    const elapsed = Math.round(performance.now() - started);
    return {
      ok: true,
      elapsedMs: elapsed,
      count: res.items.length,
      sourceName: res.sourceName,
      message: `Подключение успешно: получено ${res.items.length} публ. за ${elapsed} мс (CORS поддерживается).`,
    };
  } catch (err) {
    const elapsed = Math.round(performance.now() - started);
    return {
      ok: false,
      elapsedMs: elapsed,
      code: err?.code || 'ERROR',
      message: `${err?.title || 'Ошибка'}: ${err?.message || 'Неизвестный сбой'} ${err?.hint || ''}`.trim(),
    };
  }
}
