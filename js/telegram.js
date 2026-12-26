/**
 * RORNO Telegram — Official Telegram Web Apps SDK Integration
 * Works inside Telegram (Android, iOS, Desktop, Web) and gracefully
 * degrades in standalone browsers without throwing errors.
 */

const backHandlers = [];
let mainButtonHandler = null;
let hapticsEnabled = true;

/** @returns {any | null} */
function getWebApp() {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

/**
 * Checks whether the page is actually running inside a Telegram WebView.
 * Never trusts initDataUnsafe for authentication; used purely for UI adaptation.
 */
export function isInTelegram() {
  const tg = getWebApp();
  if (!tg) return false;
  if (typeof tg.initData === 'string' && tg.initData.length > 0) return true;
  return Boolean(tg.platform && tg.platform !== 'unknown');
}

function versionAtLeast(version) {
  const tg = getWebApp();
  if (!tg || typeof tg.isVersionAtLeast !== 'function') return false;
  try {
    return tg.isVersionAtLeast(version);
  } catch {
    return false;
  }
}

export function getTelegramInfo() {
  const tg = getWebApp();
  const active = isInTelegram();
  return {
    available: Boolean(tg),
    inTelegram: active,
    platform: tg?.platform || 'web-browser',
    version: tg?.version || '—',
    colorScheme: tg?.colorScheme || 'dark',
    viewportHeight: tg?.viewportStableHeight || tg?.viewportHeight || window.innerHeight,
    cloudStorageSupported: active && Boolean(tg?.CloudStorage) && versionAtLeast('6.9'),
    hapticsSupported: active && Boolean(tg?.HapticFeedback) && versionAtLeast('6.1'),
    backButtonSupported: active && Boolean(tg?.BackButton) && versionAtLeast('6.1'),
  };
}

function applySafeAreas() {
  const tg = getWebApp();
  const root = document.documentElement;
  if (!tg) return;

  const sys = tg.safeAreaInset || {};
  const content = tg.contentSafeAreaInset || {};

  const top = Math.max(Number(sys.top) || 0, Number(content.top) || 0);
  const bottom = Math.max(Number(sys.bottom) || 0, Number(content.bottom) || 0);
  const left = Math.max(Number(sys.left) || 0, Number(content.left) || 0);
  const right = Math.max(Number(sys.right) || 0, Number(content.right) || 0);

  if (top > 0) root.style.setProperty('--safe-top', `${top}px`);
  if (bottom > 0) root.style.setProperty('--safe-bottom', `${bottom}px`);
  if (left > 0) root.style.setProperty('--safe-left', `${left}px`);
  if (right > 0) root.style.setProperty('--safe-right', `${right}px`);
}

function applyTelegramColors(syncTheme) {
  const tg = getWebApp();
  const root = document.documentElement;
  const params = tg?.themeParams || {};

  root.classList.toggle('tg-theme-sync', Boolean(syncTheme && isInTelegram()));

  if (syncTheme && isInTelegram()) {
    const map = {
      bg_color: '--tg-theme-bg-color',
      secondary_bg_color: '--tg-theme-secondary-bg-color',
      text_color: '--tg-theme-text-color',
      hint_color: '--tg-theme-hint-color',
      button_color: '--tg-theme-button-color',
      button_text_color: '--tg-theme-button-text-color',
    };
    Object.entries(map).forEach(([key, cssVar]) => {
      if (typeof params[key] === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(params[key])) {
        root.style.setProperty(cssVar, params[key]);
      }
    });
  }

  if (tg && isInTelegram()) {
    const headerBg = syncTheme && params.bg_color ? params.bg_color : '#0F0F11';
    try {
      if (versionAtLeast('6.1') && typeof tg.setHeaderColor === 'function') {
        tg.setHeaderColor(headerBg);
      }
      if (versionAtLeast('6.1') && typeof tg.setBackgroundColor === 'function') {
        tg.setBackgroundColor(headerBg);
      }
      if (versionAtLeast('7.10') && typeof tg.setBottomBarColor === 'function') {
        tg.setBottomBarColor(headerBg);
      }
    } catch {
      // Ignore unsupported color calls in older Telegram clients
    }
  }
}

export function setThemeSync(enabled) {
  applyTelegramColors(Boolean(enabled));
}

export function setHapticsEnabled(enabled) {
  hapticsEnabled = Boolean(enabled);
}

/**
 * Initialize Telegram WebApp SDK once on startup.
 */
export function initTelegram({ syncTheme = false, haptics = true } = {}) {
  hapticsEnabled = Boolean(haptics);
  const tg = getWebApp();
  if (!tg) return getTelegramInfo();

  try {
    tg.ready?.();
    tg.expand?.();
  } catch {
    // Safe fallback
  }

  applyTelegramColors(syncTheme);
  applySafeAreas();

  const onViewportChange = () => applySafeAreas();
  const onThemeChange = () => {
    const syncActive = document.documentElement.classList.contains('tg-theme-sync');
    applyTelegramColors(syncActive);
  };

  try {
    tg.onEvent?.('viewportChanged', onViewportChange);
    tg.onEvent?.('safeAreaChanged', applySafeAreas);
    tg.onEvent?.('contentSafeAreaChanged', applySafeAreas);
    tg.onEvent?.('themeChanged', onThemeChange);
  } catch {
    // Older SDK versions may lack certain events
  }

  // Bind single BackButton listener that delegates to our handler stack
  try {
    if (tg.BackButton && versionAtLeast('6.1')) {
      tg.BackButton.onClick(() => {
        const handler = backHandlers[backHandlers.length - 1];
        if (typeof handler?.fn === 'function') {
          handler.fn();
        }
      });
    }
  } catch {
    // Ignore
  }

  syncBackButton();
  return getTelegramInfo();
}

function syncBackButton() {
  const tg = getWebApp();
  if (!tg?.BackButton || !isInTelegram() || !versionAtLeast('6.1')) return;
  try {
    if (backHandlers.length > 0) {
      tg.BackButton.show();
    } else {
      tg.BackButton.hide();
    }
  } catch {
    // Ignore
  }
}

export function pushBackHandler(id, fn) {
  removeBackHandler(id);
  backHandlers.push({ id, fn });
  syncBackButton();
}

export function removeBackHandler(id) {
  const idx = backHandlers.findIndex((item) => item.id === id);
  if (idx !== -1) {
    backHandlers.splice(idx, 1);
    syncBackButton();
  }
}

export function setClosingConfirmation(enabled) {
  const tg = getWebApp();
  if (!tg || !isInTelegram() || !versionAtLeast('6.2')) return;
  try {
    if (enabled) tg.enableClosingConfirmation?.();
    else tg.disableClosingConfirmation?.();
  } catch {
    // Ignore
  }
}

export function showMainButton(text, onClick) {
  const tg = getWebApp();
  if (!tg?.MainButton || !isInTelegram()) return;
  try {
    if (mainButtonHandler) {
      tg.MainButton.offClick(mainButtonHandler);
    }
    mainButtonHandler = onClick;
    tg.MainButton.setParams({
      text: String(text).slice(0, 64),
      color: '#FF7900',
      text_color: '#0F0F11',
      is_active: true,
      is_visible: true,
    });
    tg.MainButton.onClick(mainButtonHandler);
  } catch {
    // Ignore
  }
}

export function hideMainButton() {
  const tg = getWebApp();
  if (!tg?.MainButton || !isInTelegram()) return;
  try {
    if (mainButtonHandler) {
      tg.MainButton.offClick(mainButtonHandler);
      mainButtonHandler = null;
    }
    tg.MainButton.hide();
  } catch {
    // Ignore
  }
}

export function haptic(type = 'tap') {
  if (!hapticsEnabled) return;
  const tg = getWebApp();
  if (!tg?.HapticFeedback || !isInTelegram() || !versionAtLeast('6.1')) return;
  try {
    if (type === 'tap') tg.HapticFeedback.impactOccurred('light');
    else if (type === 'selection') tg.HapticFeedback.selectionChanged();
    else if (type === 'success') tg.HapticFeedback.notificationOccurred('success');
    else if (type === 'warning') tg.HapticFeedback.notificationOccurred('warning');
    else if (type === 'error') tg.HapticFeedback.notificationOccurred('error');
  } catch {
    // Ignore
  }
}

/**
 * Safely validates and opens an external HTTPS/HTTP link.
 * Avoids window.open inside sandboxed iframes and Telegram WebViews.
 */
export function openExternalLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  const tg = getWebApp();
  if (tg && isInTelegram() && typeof tg.openLink === 'function') {
    try {
      tg.openLink(parsed.href);
      return true;
    } catch {
      // Fallback below
    }
  }

  const a = document.createElement('a');
  a.href = parsed.href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

/**
 * Custom accessible confirmation dialog (uses Telegram showConfirm when available,
 * never calls window.confirm or window.alert).
 */
export function confirmAction(message, confirmLabel = 'Подтвердить') {
  const tg = getWebApp();
  if (tg && isInTelegram() && versionAtLeast('6.2') && typeof tg.showConfirm === 'function') {
    return new Promise((resolve) => {
      try {
        tg.showConfirm(message, (ok) => resolve(Boolean(ok)));
      } catch {
        resolve(showInlineConfirm(message, confirmLabel));
      }
    });
  }
  return showInlineConfirm(message, confirmLabel);
}

function showInlineConfirm(message, confirmLabel) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    backdrop.style.zIndex = '120';

    const dialog = document.createElement('div');
    dialog.className = 'bottom-sheet';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.style.zIndex = '125';

    const body = document.createElement('div');
    body.className = 'sheet-body';
    const text = document.createElement('p');
    text.style.margin = '0';
    text.style.color = 'var(--text-primary)';
    text.style.lineHeight = '1.5';
    text.textContent = message;
    body.appendChild(text);

    const footer = document.createElement('div');
    footer.className = 'sheet-footer';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-secondary';
    cancelBtn.textContent = 'Отмена';

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn-danger-outline';
    okBtn.textContent = confirmLabel;

    footer.append(cancelBtn, okBtn);
    dialog.append(body, footer);
    document.body.append(backdrop, dialog);

    const cleanup = (result) => {
      backdrop.remove();
      dialog.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') cleanup(false);
    };

    cancelBtn.addEventListener('click', () => cleanup(false));
    backdrop.addEventListener('click', () => cleanup(false));
    okBtn.addEventListener('click', () => cleanup(true));
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}

/* ---------- Telegram CloudStorage wrappers ---------- */
export function cloudStorageGet(key) {
  return new Promise((resolve) => {
    const tg = getWebApp();
    if (!tg?.CloudStorage || !isInTelegram() || !versionAtLeast('6.9')) {
      resolve(null);
      return;
    }
    try {
      tg.CloudStorage.getItem(key, (err, value) => {
        if (err || !value) resolve(null);
        else resolve(value);
      });
    } catch {
      resolve(null);
    }
  });
}

export function cloudStorageSet(key, value) {
  return new Promise((resolve) => {
    const tg = getWebApp();
    if (!tg?.CloudStorage || !isInTelegram() || !versionAtLeast('6.9')) {
      resolve(false);
      return;
    }
    try {
      tg.CloudStorage.setItem(key, String(value), (err, stored) => {
        resolve(!err && Boolean(stored));
      });
    } catch {
      resolve(false);
    }
  });
}

export function cloudStorageRemove(key) {
  return new Promise((resolve) => {
    const tg = getWebApp();
    if (!tg?.CloudStorage || !isInTelegram() || !versionAtLeast('6.9')) {
      resolve(false);
      return;
    }
    try {
      tg.CloudStorage.removeItem(key, (err, removed) => {
        resolve(!err && Boolean(removed));
      });
    } catch {
      resolve(false);
    }
  });
}
