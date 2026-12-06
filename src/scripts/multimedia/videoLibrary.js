/**
 * 视频项目列表
 *
 * 只渲染 #vvBody 内容；进入工作台、新建、删除后刷新均交给 VideoView / VideoStore。
 */
(function () {
  'use strict';

  const SEARCH_ICON =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/>' +
    '<line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
  const FILM_ICON =
    '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="3" y="5" width="18" height="14" rx="3"/>' +
    '<path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>';

  const STATUS_CLASS = {
    draft: 'muted',
    creating: 'blue',
    create_unknown: 'amber',
    running: 'blue',
    idle: 'muted',
    completed: 'green',
    failed: 'red',
    timeout: 'amber',
    needs_attention: 'amber'
  };

  let searchTimer = null;

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function errorText(res) {
    const code = res && res.error && res.error.code;
    if (code) {
      const key = 'video.err.' + code;
      const text = t(key);
      if (text !== key) return text;
    }
    return t('video.err.FAILED');
  }

  function timeAgo(value) {
    const ts = Date.parse(String(value || ''));
    if (!Number.isFinite(ts)) return '—';
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60000);
    if (min < 1) return t('video.time.justNow');
    if (min < 60) return t('video.time.minutes', { n: min });
    const hours = Math.floor(min / 60);
    if (hours < 24) return t('video.time.hours', { n: hours });
    return t('video.time.days', { n: Math.floor(hours / 24) });
  }

  function sourceLabel(item) {
    const type = String(item.sourceType || 'manual');
    if (type === 'manual') return t('video.source.manual');
    const name = String(item.sourceName || item.sourceRoot || '').trim();
    if (!name) return t('video.source.code');
    const parts = name.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : t('video.source.code');
  }

  function durationLabel(item) {
    const answers = (item.intake && item.intake.answers) || {};
    if (answers.platform) return String(answers.platform);
    const n = Number(item.targetDuration) || 0;
    if (!n) return '—';
    if (n < 60) return n + 's';
    const m = Math.floor(n / 60);
    const s = n % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function ratioLabel(item) {
    const answers = (item.intake && item.intake.answers) || {};
    return String(item.ratio || answers.ratio || '9:16');
  }

  function metaItem(label, value) {
    return (
      '<div class="vl-meta-item">' +
        '<span class="vl-meta-label">' + esc(label) + '</span>' +
        '<span class="vl-meta-value" title="' + esc(value) + '">' + esc(value) + '</span>' +
      '</div>'
    );
  }

  function card(item) {
    const status = String(item.status || 'draft');
    const badge = STATUS_CLASS[status] || 'muted';
    const step = window.VideoI18n ? window.VideoI18n.stepLabel(item.step) : String(item.step || 1);
    const statusText = window.VideoI18n ? window.VideoI18n.statusLabel(status) : status;
    return (
      '<div class="vl-card" role="button" tabindex="0" data-vl-open="' + esc(item.id) + '">' +
        '<div class="vl-card-top">' +
          '<div class="vl-card-title">' + esc(item.title || t('video.untitled')) + '</div>' +
          '<span class="vl-badge ' + badge + '">' + esc(statusText) + '</span>' +
        '</div>' +
        '<div class="vl-meta">' +
          metaItem(t('video.field.source'), sourceLabel(item)) +
          metaItem(t('video.field.duration'), durationLabel(item)) +
          metaItem(t('video.field.ratio'), ratioLabel(item)) +
          metaItem(t('video.field.step'), step) +
        '</div>' +
        '<div class="vl-foot">' +
          '<span class="vl-time">' + esc(timeAgo(item.updatedAt)) + '</span>' +
          (item.hasOutput ? '<span class="vl-chip">' + esc(t('video.output.badge')) + '</span>' : '') +
          '<button type="button" class="vl-del" data-vl-delete="' + esc(item.id) + '">' +
            esc(t('video.btn.delete')) +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function emptyHtml(keyword) {
    const searching = !!String(keyword || '').trim();
    return (
      '<div class="vl-empty">' +
        '<div class="vl-empty-icon">' + (searching ? SEARCH_ICON : FILM_ICON) + '</div>' +
        '<h3>' + esc(t(searching ? 'video.emptySearch' : 'video.emptyTitle')) + '</h3>' +
        '<p>' + esc(t(searching ? 'video.emptySearchHint' : 'video.emptyHint')) + '</p>' +
        (searching
          ? '<button type="button" class="vv-btn ghost" data-vl-clear="1">' + esc(t('video.clearSearch')) + '</button>'
          : '<button type="button" class="vv-btn primary" data-vv-new="1">＋ ' + esc(t('video.newProject')) + '</button>') +
      '</div>'
    );
  }

  function pagerHtml(list) {
    const pages = Math.max(1, Number(list.pages) || 1);
    if (pages <= 1) return '';
    const page = Math.min(Math.max(0, Number(list.page) || 0), pages - 1);
    return (
      '<div class="vl-pager">' +
        '<button type="button" class="vl-page-btn" data-vl-page="' + (page - 1) + '"' +
          (page <= 0 ? ' disabled' : '') + '>' + esc(t('video.page.prev')) + '</button>' +
        '<span class="vl-page-info">' + esc(t('video.page.info', { n: page + 1, total: pages })) + '</span>' +
        '<button type="button" class="vl-page-btn" data-vl-page="' + (page + 1) + '"' +
          (page >= pages - 1 ? ' disabled' : '') + '>' + esc(t('video.page.next')) + '</button>' +
      '</div>'
    );
  }

  function pageHtml(list) {
    const items = Array.isArray(list.items) ? list.items : [];
    const keyword = String(list.keyword || '');
    const running = items.filter((x) => x.status === 'running' || x.status === 'creating').length;
    const head =
      '<header class="vl-head">' +
        '<label class="vl-search">' + SEARCH_ICON +
          '<input id="vlSearch" type="text" autocomplete="off" spellcheck="false" ' +
            'placeholder="' + esc(t('video.search')) + '" value="' + esc(keyword) + '">' +
        '</label>' +
        '<div class="vl-stats">' +
          '<div class="vl-stat"><strong>' + esc(Number(list.total) || 0) + '</strong>' +
            '<span>' + esc(t('video.available')) + '</span></div>' +
          '<div class="vl-stat"><strong>' + esc(running) + '</strong>' +
            '<span>' + esc(t('video.generating')) + '</span></div>' +
        '</div>' +
      '</header>';
    const grid = items.length
      ? '<div class="vl-grid">' + items.map(card).join('') + '</div>'
      : emptyHtml(keyword);
    return '<div class="vl-page">' + head + grid + pagerHtml(list) + '</div>';
  }

  function render(container) {
    if (!container) return;
    const top = container.scrollTop;
    const active = document.activeElement;
    const keepFocus = !!(active && active.id === 'vlSearch' && container.contains(active));
    const caret = keepFocus && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    const store = window.VideoStore;
    const list = (store && store.list) || { keyword: '', page: 0, pages: 1, total: 0, items: [] };
    container.innerHTML = pageHtml(list);
    bindOnce(container);
    container.scrollTop = top;
    if (keepFocus) {
      const input = container.querySelector('#vlSearch');
      if (input) {
        input.focus();
        if (caret != null) {
          try { input.setSelectionRange(caret, caret); } catch (_) { /* ignore */ }
        }
      }
    }
  }

  function bindOnce(container) {
    if (container.dataset.vlBound === '1') return;
    container.dataset.vlBound = '1';
    container.addEventListener('click', onClick);
    container.addEventListener('input', onInput);
    container.addEventListener('keydown', onKeydown);
  }

  function onClick(e) {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    const del = target.closest('[data-vl-delete]');
    if (del) {
      e.preventDefault();
      e.stopPropagation();
      removeProject(del.getAttribute('data-vl-delete'));
      return;
    }
    const clear = target.closest('[data-vl-clear]');
    if (clear) {
      clearSearch();
      return;
    }
    const pager = target.closest('[data-vl-page]');
    if (pager) {
      goPage(Number(pager.getAttribute('data-vl-page')));
      return;
    }
    const open = target.closest('[data-vl-open]');
    if (open && window.VideoView) window.VideoView.openProject(open.getAttribute('data-vl-open'));
  }

  function onKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const cardEl = e.target && e.target.closest ? e.target.closest('[data-vl-open]') : null;
    if (!cardEl) return;
    e.preventDefault();
    if (window.VideoView) window.VideoView.openProject(cardEl.getAttribute('data-vl-open'));
  }

  function onInput(e) {
    const input = e.target;
    if (!input || input.id !== 'vlSearch') return;
    const value = input.value;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      const store = window.VideoStore;
      if (!store) return;
      store.list.keyword = value;
      store.list.page = 0;
      reload();
    }, 300);
  }

  async function reload() {
    const store = window.VideoStore;
    if (!store) return;
    const res = await store.loadList();
    if (res && res.ok === false) {
      if (window.VideoView) window.VideoView.toast(errorText(res), 'error');
      return;
    }
    render(document.getElementById('vvBody'));
  }

  async function goPage(page) {
    const store = window.VideoStore;
    if (!store) return;
    store.list.page = Math.max(0, Number(page) || 0);
    await reload();
  }

  async function clearSearch() {
    const store = window.VideoStore;
    if (!store) return;
    store.list.keyword = '';
    store.list.page = 0;
    await reload();
    const input = document.getElementById('vlSearch');
    if (input) input.focus();
  }

  async function removeProject(id) {
    const store = window.VideoStore;
    if (!store || !id) return;
    const item = store.list.items.find((x) => x.id === id) || {};
    const title = item.title || t('video.untitled');
    if (!window.confirm(t('video.deleteConfirm', { title }))) return;
    const res = await store.deleteProject(id);
    if (res && res.ok === false) {
      if (window.VideoView) window.VideoView.toast(errorText(res), 'error');
      return;
    }
    if (store.list.page > 0 && store.list.items.length === 0) store.list.page -= 1;
    if (window.VideoView) window.VideoView.toast(t('video.toast.deleted'), 'success');
    // 直接重载列表，避免 VideoView.refresh 的并发保护吞掉删除后的刷新
    await reload();
  }

  window.VideoLibrary = { render };
})();
