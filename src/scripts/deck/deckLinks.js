/**
 * DeckCraft 素材文档链接
 *
 * 链接作为素材随任务提交，prompt 中明确要求读取且内容不得遗漏。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);
  let bound = false;
  let containerRef = null;
  let getStateRef = null;
  let rerenderRef = null;

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function normalizeUrl(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u.toString();
    } catch (_) {
      return null;
    }
  }

  function hostOf(url) {
    try { return new URL(url).hostname; } catch (_) { return String(url || ''); }
  }

  function activeOf(state) {
    return !!(window.DeckWorkbench && window.DeckWorkbench.isActive(state.currentJob));
  }

  function chips(state) {
    const links = Array.isArray(state.links) ? state.links : [];
    if (!links.length) return '';
    const locked = activeOf(state);
    return '<div class="deck-chips deck-link-chips">' + links.map((link, i) => (
      '<span class="deck-chip deck-chip-link">' +
        '<span class="deck-link-badge">' + esc(t('deck.links.badge')) + '</span>' +
        esc(link.name || hostOf(link.url)) +
        (link.name ? ' <em>' + esc(hostOf(link.url)) + '</em>' : '') +
        (locked ? '' : '<button type="button" class="deck-chip-x" data-deck-remove-link="' + i + '">×</button>') +
      '</span>'
    )).join('') + '</div>';
  }

  function form(state) {
    if (!state.linkFormOpen || activeOf(state)) return '';
    return (
      '<div class="deck-link-form">' +
        '<label class="deck-field"><span>' + esc(t('deck.links.url')) + '</span>' +
          '<input type="text" data-deck-field="linkUrl" value="' + esc(state.linkUrl || '') +
            '" placeholder="https://example.com/doc" autocomplete="off"></label>' +
        '<label class="deck-field"><span>' + esc(t('deck.links.name')) + '</span>' +
          '<input type="text" data-deck-field="linkName" value="' + esc(state.linkName || '') +
            '" placeholder="' + esc(t('deck.links.namePh')) + '" autocomplete="off"></label>' +
        '<div class="deck-link-form-actions">' +
          '<button type="button" class="deck-btn ghost" data-deck-link-cancel="1">' + esc(t('deck.links.cancel')) + '</button>' +
          '<button type="button" class="deck-btn primary" data-deck-link-confirm="1">' + esc(t('deck.links.confirm')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function render(state) {
    const locked = activeOf(state);
    return (
      '<div class="deck-links">' +
        chips(state) +
        '<button type="button" class="deck-btn ghost deck-link-add" data-deck-add-link="1"' + (locked ? ' disabled' : '') + '>' +
          esc(t('deck.links.add')) + '</button>' +
        form(state) +
        '<div class="deck-link-hint">' + esc(t('deck.links.hint')) + '</div>' +
      '</div>'
    );
  }

  function closeForm(state) {
    state.linkFormOpen = false;
    state.linkUrl = '';
    state.linkName = '';
  }

  function add(state) {
    const url = normalizeUrl(state.linkUrl);
    if (!url) {
      toast(t('deck.links.invalid'), 'error');
      return;
    }
    const links = Array.isArray(state.links) ? state.links : [];
    if (links.some((l) => l.url === url)) {
      toast(t('deck.links.duplicate'), 'error');
      return;
    }
    const name = String(state.linkName || '').trim().slice(0, 120) || hostOf(url);
    links.push({ url, name });
    state.links = links;
    closeForm(state);
    if (rerenderRef) rerenderRef();
  }

  function bind(container, getState, ctx) {
    containerRef = container;
    getStateRef = getState;
    rerenderRef = (ctx && ctx.rerender) || null;
    if (bound) return;
    bound = true;

    container.addEventListener('input', (e) => {
      const field = e.target.closest('[data-deck-field="linkUrl"],[data-deck-field="linkName"]');
      if (!field || !getStateRef) return;
      const state = getStateRef();
      if (field.getAttribute('data-deck-field') === 'linkUrl') state.linkUrl = field.value;
      else state.linkName = field.value;
    });

    container.addEventListener('keydown', (e) => {
      if (!e.target.closest('[data-deck-field="linkUrl"],[data-deck-field="linkName"]')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        add(getStateRef());
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeForm(getStateRef());
        if (rerenderRef) rerenderRef();
      }
    });

    container.addEventListener('click', async (e) => {
      const state = getStateRef ? getStateRef() : null;
      if (!state) return;
      if (e.target.closest('[data-deck-add-link]')) {
        if (activeOf(state)) return;
        state.linkFormOpen = true;
        try {
          const text = await navigator.clipboard.readText();
          if (!state.linkUrl && normalizeUrl(text)) state.linkUrl = String(text).trim();
        } catch (_) { /* 剪贴板不可用时手填 */ }
        if (rerenderRef) rerenderRef();
        return;
      }
      if (e.target.closest('[data-deck-link-cancel]')) {
        closeForm(state);
        if (rerenderRef) rerenderRef();
        return;
      }
      if (e.target.closest('[data-deck-link-confirm]')) {
        add(state);
        return;
      }
      const remove = e.target.closest('[data-deck-remove-link]');
      if (remove) {
        const index = Number(remove.getAttribute('data-deck-remove-link'));
        if (!Number.isFinite(index)) return;
        state.links.splice(index, 1);
        if (rerenderRef) rerenderRef();
      }
    });
  }

  window.DeckLinks = { render, bind, normalizeUrl };
})();
