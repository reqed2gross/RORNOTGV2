/**
 * RORNO Telegram — Settings & Diagnostics View
 */

import {
  SOURCE_PRESETS,
  getSourcePreset,
  normalizeRule34Endpoint,
  testSourceConnection,
} from './api.js';
import {
  clearApiCache,
  clearHistory,
  getCacheStats,
  resetSettings,
  restoreFromCloudStorage,
  syncToCloudStorage,
} from './storage.js';
import { confirmAction, getTelegramInfo, haptic } from './telegram.js';

export function createSettingsController({
  getSettings,
  updateSettings,
  getFavorites,
  onRestoreFavorites,
  onRestoreHistory,
  onHistoryChanged,
  onSourceChanged,
  onToast,
}) {
  const container = document.getElementById('settings-container');
  let diagMessage = null;
  let draftApi = null;

  function makeToggle({ id, title, subtitle, checked, onChange }) {
    const row = document.createElement('div');
    row.className = 'toggle-row';

    const copy = document.createElement('div');
    copy.className = 'toggle-copy';
    const t = document.createElement('span');
    t.className = 'toggle-title';
    t.textContent = title;
    const s = document.createElement('span');
    s.className = 'toggle-subtitle';
    s.textContent = subtitle;
    copy.append(t, s);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = id;
    btn.className = 'switch';
    btn.setAttribute('role', 'switch');
    btn.setAttribute('aria-checked', String(Boolean(checked)));
    btn.setAttribute('aria-label', title);

    btn.addEventListener('click', () => {
      const next = btn.getAttribute('aria-checked') !== 'true';
      btn.setAttribute('aria-checked', String(next));
      haptic('selection');
      onChange(next);
    });

    row.append(copy, btn);
    return row;
  }

  async function render() {
    const settings = getSettings();
    const preset = getSourcePreset(settings.source);
    const tgInfo = getTelegramInfo();
    const cacheStats = await getCacheStats();

    container.innerHTML = '';

    /* ---- Group 1: API Source ---- */
    const apiGroup = document.createElement('section');
    apiGroup.className = 'settings-group settings-group-wide';
    apiGroup.innerHTML = `
      <div class="settings-group-header">
        <h2 class="settings-group-title">Источник данных (API)</h2>
        <p class="settings-group-desc">Запросы выполняются напрямую из браузера к выбранному HTTPS API без собственного сервера.</p>
      </div>
    `;

    const sourceRow = document.createElement('div');
    sourceRow.className = 'field-row';
    const sourceLabel = document.createElement('label');
    sourceLabel.className = 'field-label';
    sourceLabel.htmlFor = 'set-source';
    sourceLabel.textContent = 'Провайдер источника';

    const sourceSelect = document.createElement('select');
    sourceSelect.id = 'set-source';
    sourceSelect.className = 'field-select';
    for (const p of SOURCE_PRESETS) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      opt.selected = p.id === settings.source;
      sourceSelect.appendChild(opt);
    }

    const sourceNote = document.createElement('p');
    sourceNote.className = 'field-hint';
    sourceNote.textContent = preset.note;
    sourceRow.append(sourceLabel, sourceSelect, sourceNote);
    apiGroup.appendChild(sourceRow);

    const currentSource = draftApi?.source ?? settings.source;
    const activePreset = getSourcePreset(currentSource);
    sourceSelect.value = currentSource;
    sourceNote.textContent = activePreset.note;

    const endpointInput = document.createElement('input');
    endpointInput.id = 'set-endpoint';
    endpointInput.type = 'url';
    endpointInput.className = 'field-input';
    endpointInput.placeholder = activePreset.endpoint || 'https://example.com/api/posts';
    endpointInput.value = draftApi?.customEndpoint ?? settings.customEndpoint ?? '';

    const customTypeSelect = document.createElement('select');
    customTypeSelect.id = 'set-custom-type';
    customTypeSelect.className = 'field-select';
    const currentCustomType = draftApi?.customApiType ?? settings.customApiType;
    [
      { value: 'dapi', label: 'DAPI (Gelbooru / Safebooru / Rule34)' },
      { value: 'danbooru', label: 'Danbooru JSON' },
      { value: 'generic', label: 'Универсальный JSON (items/posts/data)' },
    ].forEach((o) => {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      opt.selected = o.value === currentCustomType;
      customTypeSelect.appendChild(opt);
    });

    const userIdInput = document.createElement('input');
    userIdInput.id = 'set-user-id';
    userIdInput.type = 'text';
    userIdInput.autocomplete = 'off';
    userIdInput.inputMode = 'text';
    userIdInput.className = 'field-input';
    userIdInput.placeholder =
      currentSource === 'rule34'
        ? 'Обязательно для Rule34 (например, 1234567)'
        : 'User ID / login (если требует источник)';
    userIdInput.value = draftApi?.userId ?? settings.userId ?? '';

    const apiKeyWrap = document.createElement('div');
    apiKeyWrap.className = 'input-with-action';
    const apiKeyInput = document.createElement('input');
    apiKeyInput.id = 'set-api-key';
    apiKeyInput.type = 'password';
    apiKeyInput.autocomplete = 'off';
    apiKeyInput.className = 'field-input';
    apiKeyInput.placeholder =
      currentSource === 'rule34'
        ? 'Обязательный API-ключ Rule34'
        : 'Необязательно (хранится локально)';
    apiKeyInput.value = draftApi?.apiKey ?? settings.apiKey ?? '';

    const toggleKeyBtn = document.createElement('button');
    toggleKeyBtn.type = 'button';
    toggleKeyBtn.className = 'input-action-btn';
    toggleKeyBtn.textContent = 'Показать';
    toggleKeyBtn.setAttribute('aria-label', 'Показать или скрыть API-ключ');
    toggleKeyBtn.addEventListener('click', () => {
      const reveal = apiKeyInput.type === 'password';
      apiKeyInput.type = reveal ? 'text' : 'password';
      toggleKeyBtn.textContent = reveal ? 'Скрыть' : 'Показать';
    });
    apiKeyWrap.append(apiKeyInput, toggleKeyBtn);

    const epRow = document.createElement('div');
    epRow.className = 'field-row';
    const epLbl = document.createElement('label');
    epLbl.className = 'field-label';
    epLbl.htmlFor = 'set-endpoint';
    epLbl.textContent =
      currentSource === 'custom'
        ? 'HTTPS URL вашего API'
        : 'Адрес API (оставьте пустым для адреса по умолчанию)';
    epRow.append(epLbl, endpointInput);
    apiGroup.appendChild(epRow);

    if (currentSource === 'custom') {
      const typeRow = document.createElement('div');
      typeRow.className = 'field-row';
      const typeLbl = document.createElement('label');
      typeLbl.className = 'field-label';
      typeLbl.htmlFor = 'set-custom-type';
      typeLbl.textContent = 'Формат ответа API';
      typeRow.append(typeLbl, customTypeSelect);
      apiGroup.appendChild(typeRow);
    }

    const authGrid = document.createElement('div');
    authGrid.className = 'field-grid';

    const uidRow = document.createElement('div');
    uidRow.className = 'field-row';
    const uidLbl = document.createElement('label');
    uidLbl.className = 'field-label';
    uidLbl.htmlFor = 'set-user-id';
    uidLbl.textContent = 'User ID';
    uidRow.append(uidLbl, userIdInput);

    const keyRow = document.createElement('div');
    keyRow.className = 'field-row';
    const keyLbl = document.createElement('label');
    keyLbl.className = 'field-label';
    keyLbl.htmlFor = 'set-api-key';
    keyLbl.textContent = 'API-ключ';
    keyRow.append(keyLbl, apiKeyWrap);

    authGrid.append(uidRow, keyRow);
    apiGroup.appendChild(authGrid);

    const authHint = document.createElement('p');
    authHint.className = 'field-hint';
    authHint.textContent =
      currentSource === 'rule34'
        ? 'Для Rule34 введите личные User ID и API-ключ и нажмите «Сохранить источник». По умолчанию ключи хранятся только локально (облако TG включается ниже).'
        : 'Поля User ID и API-ключ доступны для любых источников (Rule34, Danbooru, свой API). Для Wikimedia Commons можно оставить их пустыми.';
    apiGroup.appendChild(authHint);

    const diagBox = document.createElement('div');
    diagBox.className = 'diag-result';
    if (diagMessage) {
      diagBox.classList.add(diagMessage.ok ? 'is-ok' : 'is-err');
      diagBox.textContent = diagMessage.text;
    } else {
      diagBox.hidden = true;
    }

    const apiActions = document.createElement('div');
    apiActions.className = 'settings-actions-row';

    const saveApiBtn = document.createElement('button');
    saveApiBtn.type = 'button';
    saveApiBtn.className = 'btn-accent';
    saveApiBtn.textContent = 'Сохранить источник';
    saveApiBtn.addEventListener('click', () => {
      const normalizedEp = normalizeRule34Endpoint(endpointInput.value);
      const next = updateSettings({
        source: sourceSelect.value,
        customEndpoint: normalizedEp,
        customApiType: customTypeSelect.value,
        apiKey: apiKeyInput.value.trim(),
        userId: userIdInput.value.trim(),
      });
      draftApi = null;
      diagMessage = null;
      haptic('success');
      onToast?.(`Источник обновлён: ${getSourcePreset(next.source).name}`, 'accent');
      onSourceChanged?.();
      render();
    });

    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'btn-secondary';
    testBtn.textContent = 'Проверить подключение';
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      testBtn.textContent = 'Проверка...';
      diagBox.hidden = false;
      diagBox.className = 'diag-result';
      diagBox.textContent = 'Выполняется прямой HTTPS-запрос (CORS)...';

      const normalizedEp = normalizeRule34Endpoint(endpointInput.value);
      if (normalizedEp !== endpointInput.value.trim()) {
        endpointInput.value = normalizedEp;
      }
      const probeSettings = {
        ...getSettings(),
        source: sourceSelect.value,
        customEndpoint: normalizedEp,
        customApiType: customTypeSelect.value,
        apiKey: apiKeyInput.value.trim(),
        userId: userIdInput.value.trim(),
      };
      const result = await testSourceConnection(probeSettings);
      diagMessage = { ok: result.ok, text: result.message };
      diagBox.className = `diag-result ${result.ok ? 'is-ok' : 'is-err'}`;
      diagBox.textContent = result.message;
      testBtn.disabled = false;
      testBtn.textContent = 'Проверить подключение';
      haptic(result.ok ? 'success' : 'error');
    });

    sourceSelect.addEventListener('change', () => {
      const nextSource = sourceSelect.value;
      draftApi = {
        source: nextSource,
        customEndpoint: nextSource === 'custom' ? endpointInput.value : '',
        customApiType: customTypeSelect.value,
        apiKey: apiKeyInput.value,
        userId: userIdInput.value,
      };
      diagMessage = null;
      render();
    });

    apiActions.append(saveApiBtn, testBtn);
    apiGroup.append(apiActions, diagBox);

    /* ---- Group 2: Display & Media ---- */
    const displayGroup = document.createElement('section');
    displayGroup.className = 'settings-group';
    displayGroup.innerHTML = `
      <div class="settings-group-header">
        <h2 class="settings-group-title">Отображение и лента</h2>
        <p class="settings-group-desc">Параметры сетки, пагинации и видеоплеера.</p>
      </div>
    `;

    const displayGrid = document.createElement('div');
    displayGrid.className = 'field-grid';

    // Columns
    const colsRow = document.createElement('div');
    colsRow.className = 'field-row';
    colsRow.innerHTML = `<label class="field-label" for="set-cols">Колонки сетки</label>`;
    const colsSelect = document.createElement('select');
    colsSelect.id = 'set-cols';
    colsSelect.className = 'field-select';
    [
      { v: 'auto', l: 'Авто (адаптивно)' },
      { v: '2', l: '2 колонки' },
      { v: '3', l: '3 колонки' },
      { v: '4', l: '4 колонки' },
      { v: '5', l: '5 колонок' },
    ].forEach((o) => {
      const opt = document.createElement('option');
      opt.value = o.v;
      opt.textContent = o.l;
      opt.selected = String(settings.columns) === o.v;
      colsSelect.appendChild(opt);
    });
    colsSelect.addEventListener('change', () => {
      updateSettings({ columns: colsSelect.value });
      onToast?.('Сетка обновлена');
    });
    colsRow.appendChild(colsSelect);

    // Pagination mode
    const pagRow = document.createElement('div');
    pagRow.className = 'field-row';
    pagRow.innerHTML = `<label class="field-label" for="set-pagination">Режим ленты</label>`;
    const pagSelect = document.createElement('select');
    pagSelect.id = 'set-pagination';
    pagSelect.className = 'field-select';
    [
      { v: 'infinite', l: 'Бесконечная прокрутка' },
      { v: 'pages', l: 'Постранично' },
    ].forEach((o) => {
      const opt = document.createElement('option');
      opt.value = o.v;
      opt.textContent = o.l;
      opt.selected = settings.paginationMode === o.v;
      pagSelect.appendChild(opt);
    });
    pagSelect.addEventListener('change', () => {
      updateSettings({ paginationMode: pagSelect.value });
      onToast?.('Режим навигации обновлён');
    });
    pagRow.appendChild(pagSelect);

    // Page size
    const sizeRow = document.createElement('div');
    sizeRow.className = 'field-row';
    sizeRow.innerHTML = `<label class="field-label" for="set-page-size">Публикаций за запрос</label>`;
    const sizeSelect = document.createElement('select');
    sizeSelect.id = 'set-page-size';
    sizeSelect.className = 'field-select';
    [12, 24, 36, 48].forEach((n) => {
      const opt = document.createElement('option');
      opt.value = String(n);
      opt.textContent = `${n}`;
      opt.selected = Number(settings.pageSize) === n;
      sizeSelect.appendChild(opt);
    });
    sizeSelect.addEventListener('change', () => {
      updateSettings({ pageSize: Number(sizeSelect.value) });
      onToast?.('Размер страницы сохранён');
    });
    sizeRow.appendChild(sizeSelect);

    // Fit mode
    const fitRow = document.createElement('div');
    fitRow.className = 'field-row';
    fitRow.innerHTML = `<label class="field-label" for="set-fit">Масштаб превью</label>`;
    const fitSelect = document.createElement('select');
    fitSelect.id = 'set-fit';
    fitSelect.className = 'field-select';
    [
      { v: 'cover', l: 'Заполнить карточку' },
      { v: 'contain', l: 'Показывать целиком' },
    ].forEach((o) => {
      const opt = document.createElement('option');
      opt.value = o.v;
      opt.textContent = o.l;
      opt.selected = settings.fit === o.v;
      fitSelect.appendChild(opt);
    });
    fitSelect.addEventListener('change', () => {
      updateSettings({ fit: fitSelect.value });
      onToast?.('Масштаб превью обновлён');
    });
    fitRow.appendChild(fitSelect);

    displayGrid.append(colsRow, pagRow, sizeRow, fitRow);
    displayGroup.appendChild(displayGrid);

    displayGroup.appendChild(
      makeToggle({
        id: 'tog-loop-video',
        title: 'Повторять видео',
        subtitle: 'Зациклить воспроизведение в полноэкранном просмотре',
        checked: settings.loopVideo,
        onChange: (val) => updateSettings({ loopVideo: val }),
      })
    );

    displayGroup.appendChild(
      makeToggle({
        id: 'tog-autoplay-video',
        title: 'Автовоспроизведение видео',
        subtitle: 'Запускать ролик при открытии карточки',
        checked: settings.autoplayVideo,
        onChange: (val) => updateSettings({ autoplayVideo: val }),
      })
    );

    /* ---- Group 3: Telegram & Storage ---- */
    const storageGroup = document.createElement('section');
    storageGroup.className = 'settings-group';
    storageGroup.innerHTML = `
      <div class="settings-group-header">
        <h2 class="settings-group-title">Telegram и локальное хранение</h2>
        <p class="settings-group-desc">Настройки и история в localStorage, кэш API в IndexedDB, синхронизация через Telegram CloudStorage.</p>
      </div>
    `;

    storageGroup.appendChild(
      makeToggle({
        id: 'tog-tg-theme',
        title: 'Адаптация под тему Telegram',
        subtitle: 'Выключено — фирменная тёмная палитра RORNO (#0F0F11 / #FF7900)',
        checked: settings.syncTelegramTheme,
        onChange: (val) => updateSettings({ syncTelegramTheme: val }),
      })
    );

    storageGroup.appendChild(
      makeToggle({
        id: 'tog-haptics',
        title: 'Тактильный отклик (Haptics)',
        subtitle: 'Лёгкая вибрация на Android и iOS внутри Telegram',
        checked: settings.hapticsEnabled,
        onChange: (val) => updateSettings({ hapticsEnabled: val }),
      })
    );

    const cacheRow = document.createElement('div');
    cacheRow.className = 'field-row';
    cacheRow.innerHTML = `<label class="field-label" for="set-cache-ttl">Время кэширования API (IndexedDB)</label>`;
    const cacheSelect = document.createElement('select');
    cacheSelect.id = 'set-cache-ttl';
    cacheSelect.className = 'field-select';
    [
      { v: 0, l: 'Выключено' },
      { v: 5, l: '5 минут' },
      { v: 15, l: '15 минут' },
      { v: 60, l: '1 час' },
      { v: 360, l: '6 часов' },
    ].forEach((o) => {
      const opt = document.createElement('option');
      opt.value = String(o.v);
      opt.textContent = o.l;
      opt.selected = Number(settings.cacheTtlMinutes) === o.v;
      cacheSelect.appendChild(opt);
    });
    cacheSelect.addEventListener('change', () => {
      updateSettings({ cacheTtlMinutes: Number(cacheSelect.value) });
      onToast?.('Срок кэша обновлён');
    });
    const cacheInfo = document.createElement('p');
    cacheInfo.className = 'field-hint tabular';
    cacheInfo.textContent = cacheStats.supported
      ? `Сейчас в кэше: ${cacheStats.entries} зап. (~${cacheStats.approxKB} KB)`
      : 'IndexedDB недоступен в текущем браузере';
    cacheRow.append(cacheSelect, cacheInfo);
    storageGroup.appendChild(cacheRow);

    const storageActions = document.createElement('div');
    storageActions.className = 'settings-actions-row';

    if (tgInfo.cloudStorageSupported) {
      storageGroup.appendChild(
        makeToggle({
          id: 'tog-cloud-sync',
          title: 'Память Telegram (CloudStorage)',
          subtitle: 'Автосохранение настроек, истории поиска и избранного между устройствами (до 4096 Б UTF-8 на ключ)',
          checked: settings.cloudSyncEnabled !== false,
          onChange: (val) => updateSettings({ cloudSyncEnabled: val }),
        })
      );

      storageGroup.appendChild(
        makeToggle({
          id: 'tog-cloud-creds',
          title: 'Синхронизировать ID и API-ключ',
          subtitle: 'Сохранять User ID и API-ключ в вашем личном Telegram CloudStorage этого бота (при выключении удаляется из облака)',
          checked: Boolean(settings.syncCredentialsInCloud),
          onChange: (val) => updateSettings({ syncCredentialsInCloud: val }),
        })
      );

      const cloudSaveBtn = document.createElement('button');
      cloudSaveBtn.type = 'button';
      cloudSaveBtn.className = 'btn-secondary';
      cloudSaveBtn.textContent = 'Сохранить в облако TG';
      cloudSaveBtn.addEventListener('click', async () => {
        const res = await syncToCloudStorage(getSettings(), getFavorites(), { force: true });
        if (res.ok) {
          haptic('success');
          const partial =
            res.totalFavs > res.syncedFavs ? ` из ${res.totalFavs}` : '';
          const credsLabel = res.syncedCreds ? ', ID/API сохр.' : '';
          onToast?.(
            `CloudStorage: ${res.syncedFavs}${partial} избр., история ${res.syncedHistory}${credsLabel} (${res.bytesUsed?.favorites ?? 0}/4096 Б)`,
            'accent'
          );
        } else {
          onToast?.(res.reason || 'Ошибка синхронизации', 'error');
        }
      });

      const cloudLoadBtn = document.createElement('button');
      cloudLoadBtn.type = 'button';
      cloudLoadBtn.className = 'btn-secondary';
      cloudLoadBtn.textContent = 'Загрузить из облака TG';
      cloudLoadBtn.addEventListener('click', async () => {
        const res = await restoreFromCloudStorage();
        if (!res.ok) {
          onToast?.('В CloudStorage пока нет сохранённых данных');
          return;
        }
        const prev = getSettings();
        if (res.prefs) {
          const nextPrefs = { ...res.prefs };
          if (!nextPrefs.apiKey && prev.apiKey) delete nextPrefs.apiKey;
          if (!nextPrefs.userId && prev.userId) delete nextPrefs.userId;
          updateSettings(nextPrefs);
        }
        const merged = res.favs?.length ? onRestoreFavorites?.(res.favs) || 0 : 0;
        const histCount = res.history?.length || 0;
        if (histCount) onRestoreHistory?.(res.history);
        draftApi = null;
        haptic('success');
        onToast?.(
          `Загружено из облака TG (избр.: +${merged}, история: ${histCount})`,
          'accent'
        );
        if (
          res.prefs &&
          (res.prefs.source !== prev.source ||
            res.prefs.customEndpoint !== prev.customEndpoint ||
            res.prefs.apiKey !== prev.apiKey ||
            res.prefs.userId !== prev.userId)
        ) {
          onSourceChanged?.();
        }
        render();
      });

      storageActions.append(cloudSaveBtn, cloudLoadBtn);
    } else {
      const cloudHint = document.createElement('p');
      cloudHint.className = 'field-hint';
      cloudHint.textContent =
        'Сейчас используется localStorage браузера. Память Telegram CloudStorage включится автоматически при запуске внутри Telegram.';
      storageGroup.appendChild(cloudHint);
    }

    const clearCacheBtn = document.createElement('button');
    clearCacheBtn.type = 'button';
    clearCacheBtn.className = 'btn-secondary';
    clearCacheBtn.textContent = 'Очистить кэш';
    clearCacheBtn.addEventListener('click', async () => {
      await clearApiCache();
      haptic('success');
      onToast?.('Кэш API очищен', 'accent');
      render();
    });

    const clearHistBtn = document.createElement('button');
    clearHistBtn.type = 'button';
    clearHistBtn.className = 'btn-secondary';
    clearHistBtn.textContent = 'Очистить историю';
    clearHistBtn.addEventListener('click', () => {
      clearHistory();
      onHistoryChanged?.();
      haptic('selection');
      onToast?.('История поиска очищена');
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn-danger-outline';
    resetBtn.textContent = 'Сбросить настройки';
    resetBtn.addEventListener('click', async () => {
      const ok = await confirmAction('Вернуть все настройки приложения к значениям по умолчанию?', 'Сбросить');
      if (!ok) return;
      const defaults = resetSettings();
      updateSettings(defaults);
      draftApi = null;
      diagMessage = null;
      onSourceChanged?.();
      onToast?.('Настройки сброшены');
      render();
    });

    storageActions.append(clearCacheBtn, clearHistBtn, resetBtn);
    storageGroup.appendChild(storageActions);

    /* ---- Group 4: Environment Diagnostics ---- */
    const envGroup = document.createElement('section');
    envGroup.className = 'settings-group settings-group-wide';
    envGroup.innerHTML = `
      <div class="settings-group-header">
        <h2 class="settings-group-title">Среда запуска</h2>
        <p class="settings-group-desc">Информация об окружении Telegram Mini App и доступных клиентских API.</p>
      </div>
      <div class="info-list">
        <div class="info-item">
          <span class="info-key">Режим запуска</span>
          <span class="info-val">${tgInfo.inTelegram ? 'Внутри Telegram' : 'Браузер (автономно)'}</span>
        </div>
        <div class="info-item">
          <span class="info-key">Платформа</span>
          <span class="info-val">${tgInfo.platform}</span>
        </div>
        <div class="info-item">
          <span class="info-key">Версия Telegram WebApp SDK</span>
          <span class="info-val">${tgInfo.version}</span>
        </div>
        <div class="info-item">
          <span class="info-key">Цветовая схема Telegram</span>
          <span class="info-val">${tgInfo.colorScheme}</span>
        </div>
        <div class="info-item">
          <span class="info-key">Telegram CloudStorage</span>
          <span class="info-val">${tgInfo.cloudStorageSupported ? 'Поддерживается' : 'Недоступен (используется localStorage)'}</span>
        </div>
        <div class="info-item">
          <span class="info-key">Кэш IndexedDB</span>
          <span class="info-val">${cacheStats.supported ? 'Доступен' : 'Недоступен'}</span>
        </div>
      </div>
    `;

    container.append(apiGroup, displayGroup, storageGroup, envGroup);
  }

  return { render };
}
