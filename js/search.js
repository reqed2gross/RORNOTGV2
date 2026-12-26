/**
 * RORNO Telegram — Search Input, Tag Bar & Autocomplete Controller
 */

import { fetchTagSuggestions, getSourcePreset } from './api.js';
import { addToHistory, loadHistory, removeFromHistory } from './storage.js';
import { haptic } from './telegram.js';

export function createSearchController({ onSearch, getSettings }) {
  const form = document.getElementById('search-form');
  const input = document.getElementById('search-input');
  const clearBtn = document.getElementById('search-clear');
  const dropdown = document.getElementById('search-suggestions');
  const tagsBar = document.getElementById('active-tags-bar');

  let currentQuery = '';
  let suggestionsAbort = null;
  let debounceTimer = null;
  let selectedIdx = -1;
  let suggestionItems = [];

  function syncClearVisibility() {
    clearBtn.hidden = input.value.length === 0;
  }

  function closeDropdown() {
    dropdown.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    selectedIdx = -1;
    suggestionItems = [];
  }

  function parseActiveTags(query) {
    return String(query || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  function renderTagsBar() {
    const settings = getSettings();
    const preset = getSourcePreset(settings.source);
    const active = parseActiveTags(currentQuery);

    tagsBar.innerHTML = '';

    // Show quick preset tags (highlighting active ones)
    const combined = [...new Set([...(active.length ? [currentQuery] : []), ...preset.defaultTags])];

    for (const label of combined.slice(0, 8)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive =
        currentQuery.trim().toLowerCase() === label.trim().toLowerCase();
      btn.className = `tag-btn${isActive ? ' is-active' : ''}`;
      btn.textContent = label;

      if (isActive && active.length > 0) {
        const x = document.createElement('span');
        x.className = 'tag-x';
        x.setAttribute('aria-hidden', 'true');
        x.textContent = '×';
        btn.appendChild(x);
        btn.setAttribute('aria-label', `Сбросить запрос ${label}`);
        btn.addEventListener('click', () => {
          haptic('selection');
          submit('');
        });
      } else {
        btn.addEventListener('click', () => {
          haptic('selection');
          submit(label);
        });
      }

      tagsBar.appendChild(btn);
    }
  }

  function renderDropdown(historyList, remoteList, queryText) {
    dropdown.innerHTML = '';
    suggestionItems = [];
    selectedIdx = -1;

    const filter = queryText.trim().toLowerCase();
    const matchedHistory = historyList
      .filter((h) => !filter || h.toLowerCase().includes(filter))
      .slice(0, 5);

    if (matchedHistory.length === 0 && remoteList.length === 0) {
      closeDropdown();
      return;
    }

    if (matchedHistory.length > 0) {
      const label = document.createElement('div');
      label.className = 'suggestion-section-label';
      label.textContent = 'Недавние запросы';
      dropdown.appendChild(label);

      for (const h of matchedHistory) {
        const row = document.createElement('div');
        row.className = 'suggestion-item';
        row.setAttribute('role', 'option');
        row.dataset.value = h;

        const main = document.createElement('button');
        main.type = 'button';
        main.className = 'suggestion-item-main';
        main.style.flex = '1';
        main.style.textAlign = 'left';
        main.style.minHeight = '40px';
        main.innerHTML = `
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color: var(--text-muted); flex-shrink: 0;">
            <circle cx="12" cy="12" r="9"></circle>
            <polyline points="12 7 12 12 15.5 14"></polyline>
          </svg>
        `;
        const text = document.createElement('span');
        text.className = 'suggestion-text';
        text.textContent = h;
        main.appendChild(text);

        main.addEventListener('click', () => {
          haptic('selection');
          submit(h);
        });

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'suggestion-remove';
        del.setAttribute('aria-label', `Удалить «${h}» из истории`);
        del.innerHTML = `
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18"></line>
            <line x1="18" y1="6" x2="6" y2="18"></line>
          </svg>
        `;
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          removeFromHistory(h);
          renderDropdown(loadHistory(), remoteList, input.value);
        });

        row.append(main, del);
        dropdown.appendChild(row);
        suggestionItems.push({ el: row, value: h });
      }
    }

    if (remoteList.length > 0) {
      const label = document.createElement('div');
      label.className = 'suggestion-section-label';
      label.textContent = 'Подсказки источника';
      dropdown.appendChild(label);

      for (const item of remoteList) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'suggestion-item';
        btn.setAttribute('role', 'option');
        btn.dataset.value = item.tag;

        const main = document.createElement('span');
        main.className = 'suggestion-item-main';
        const txt = document.createElement('span');
        txt.className = 'suggestion-text';
        txt.textContent = item.tag;
        main.appendChild(txt);

        const meta = document.createElement('span');
        meta.className = 'suggestion-meta tabular';
        meta.textContent = item.meta || '';

        btn.append(main, meta);
        btn.addEventListener('click', () => {
          haptic('selection');
          submit(item.tag);
        });

        dropdown.appendChild(btn);
        suggestionItems.push({ el: btn, value: item.tag });
      }
    }

    dropdown.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function updateHighlight() {
    suggestionItems.forEach((item, idx) => {
      item.el.classList.toggle('is-selected', idx === selectedIdx);
    });
  }

  function scheduleSuggestions() {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (suggestionsAbort) {
      suggestionsAbort.abort();
      suggestionsAbort = null;
    }

    const q = input.value;
    const history = loadHistory();

    if (q.trim().length < 2) {
      renderDropdown(history, [], q);
      return;
    }

    debounceTimer = setTimeout(async () => {
      const settings = getSettings();
      const ctrl = new AbortController();
      suggestionsAbort = ctrl;
      const remote = await fetchTagSuggestions(q, settings, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (document.activeElement === input) {
        renderDropdown(loadHistory(), remote, input.value);
      }
    }, 240);
  }

  function submit(value) {
    const clean = String(value ?? input.value).trim().replace(/\s+/g, ' ');
    currentQuery = clean;
    input.value = clean;
    syncClearVisibility();
    closeDropdown();
    if (clean) addToHistory(clean);
    renderTagsBar();
    input.blur();
    onSearch(clean);
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    haptic('tap');
    submit(input.value);
  });

  input.addEventListener('input', () => {
    syncClearVisibility();
    scheduleSuggestions();
  });

  input.addEventListener('focus', () => {
    renderDropdown(loadHistory(), [], input.value);
  });

  input.addEventListener('keydown', (e) => {
    if (dropdown.hidden || suggestionItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIdx = (selectedIdx + 1) % suggestionItems.length;
      updateHighlight();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIdx = (selectedIdx - 1 + suggestionItems.length) % suggestionItems.length;
      updateHighlight();
    } else if (e.key === 'Escape') {
      closeDropdown();
    } else if (e.key === 'Enter' && selectedIdx >= 0) {
      e.preventDefault();
      submit(suggestionItems[selectedIdx].value);
    }
  });

  clearBtn.addEventListener('click', () => {
    haptic('selection');
    input.value = '';
    syncClearVisibility();
    input.focus();
    renderDropdown(loadHistory(), [], '');
  });

  document.addEventListener('click', (e) => {
    if (!form.contains(e.target)) {
      closeDropdown();
    }
  });

  return {
    setQuery(q, { trigger = false } = {}) {
      currentQuery = String(q || '').trim();
      input.value = currentQuery;
      syncClearVisibility();
      renderTagsBar();
      if (trigger) onSearch(currentQuery);
    },
    getQuery() {
      return currentQuery;
    },
    focus() {
      input.focus();
      input.select();
    },
    refreshTags() {
      renderTagsBar();
    },
  };
}
