/**
 * DeckCraft 需求模板 / 常用片段：新建工作台只负责套用，维护在 DeckCraft 首页
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function presetsOf(state) {
    return (Array.isArray(state.snippets) ? state.snippets : [])
      .filter((s) => s && s.kind === 'preset')
      .sort((a, b) => (a.order === undefined ? 999 : Number(a.order)) - (b.order === undefined ? 999 : Number(b.order)));
  }

  function customsOf(state) {
    return (Array.isArray(state.snippets) ? state.snippets : []).filter((s) => s && s.kind !== 'preset');
  }

  function chip(item, className, state) {
    const disabled = state && state.adapting ? ' disabled' : '';
    return (
      '<button type="button" class="' + className + '" data-deck-snippet="' + esc(item.id) + '" title="' + esc(item.text) + '"' + disabled + '>' +
        esc(item.name) +
      '</button>'
    );
  }

  function renderPresets(state) {
    const list = presetsOf(state);
    if (!list.length) return '';
    return (
      '<div class="deck-presets">' +
        '<span class="deck-presets-label">' + esc(t('deck.preset.label')) + '</span>' +
        list.map((s) => chip(s, 'deck-preset-chip', state)).join('') +
        (state.adapting
          ? '<span class="deck-presets-loading">' + esc(t('deck.work.adapting')) + '</span>'
          : '') +
      '</div>'
    );
  }

  function render(state) {
    const list = customsOf(state);
    if (!list.length) return '';
    return (
      '<div class="deck-snippets">' +
        '<div class="deck-snippets-head">' +
          '<span class="deck-snippets-label">' + esc(t('deck.snippets.label')) + '</span>' +
        '</div>' +
        '<div class="deck-snippet-list">' +
          list.map((s) => chip(s, 'deck-snippet-apply', state)).join('') +
        '</div>' +
      '</div>'
    );
  }

  /** 首次把 11 个内置需求模板写入需求管理；已初始化则直接返回列表 */
  async function ensureSeeded(res) {
    const snippets = (res && res.snippets) || [];
    if (!res || res.seeded !== false || !window.DeckPresets || !window.DeckPresets.SCENARIOS.length ||
        !window.DeckApi || !window.DeckApi.seedSnippets) return snippets;
    const entries = window.DeckPresets.SCENARIOS.map((p, index) => ({
      presetKey: p.key,
      name: t(p.labelKey),
      text: window.DeckPresets.textOf(p.key),
      order: index
    }));
    const seeded = await window.DeckApi.seedSnippets(entries);
    return seeded && seeded.ok ? (seeded.snippets || snippets) : snippets;
  }

  async function applySnippet(state, item, ctx) {
    if (state.adapting) {
      toast(t('deck.msg.adaptBusy'), 'error');
      return;
    }
    if (String(state.query || '').trim() && !window.confirm(t('deck.snippets.confirmApply'))) return;
    const tpl = state.template;
    if (!tpl || !tpl.id || !window.DeckApi || !window.DeckApi.adaptQuery) {
      state.query = item.text;
      if (ctx && ctx.rerender) ctx.rerender();
      toast(t('deck.msg.snippetApplied'));
      return;
    }
    state.query = item.text;
    state.adapting = true;
    if (ctx && ctx.rerender) ctx.rerender();
    if (ctx && ctx.rerenderTopbar) ctx.rerenderTopbar();
    let r = null;
    try {
      r = await window.DeckApi.adaptQuery(item.text, tpl.id);
    } catch (_) {
      r = null;
    }
    state.adapting = false;
    if (r && r.ok && r.query) {
      state.query = r.query;
      toast(t('deck.msg.adaptDone'));
    } else {
      state.query = item.text;
      toast(t('deck.msg.adaptFallback'), 'error');
    }
    if (ctx && ctx.rerender) ctx.rerender();
    if (ctx && ctx.rerenderTopbar) ctx.rerenderTopbar();
  }

  function bind(container, getState, ctx) {
    container.addEventListener('click', (e) => {
      const apply = e.target.closest('[data-deck-snippet]');
      if (!apply) return;
      const state = getState();
      const item = (state.snippets || []).find((s) => s.id === apply.getAttribute('data-deck-snippet'));
      if (!item) return;
      applySnippet(state, item, ctx);
    });
  }

  window.DeckSnippets = { render, renderPresets, ensureSeeded, bind };
})();
