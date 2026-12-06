/**
 * DeckCraft 需求 AI 优化
 *
 * 点击后用豆包把需求改写为 SMART 结构；优化后可撤销或对比优化前文本。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function activeOf(state) {
    return !!(state.adapting || (window.DeckWorkbench && window.DeckWorkbench.isActive(state.currentJob)));
  }

  function render(state) {
    const locked = activeOf(state);
    return (
      '<label class="deck-check deck-illustration-check" title="' + esc(t('deck.work.illustrationTip')) + '">' +
        '<input type="checkbox" data-deck-field="illustration"' +
          (state.illustration ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
        '<span>' + esc(t('deck.work.illustration')) + '</span>' +
      '</label>' +
      '<button type="button" class="deck-btn ghost deck-ai-btn" data-deck-optimize="1"' +
        (locked || state.optimizeLoading ? ' disabled' : '') + '>' +
        esc(state.optimizeLoading ? t('deck.optimizing') : t('deck.optimize')) +
      '</button>'
    );
  }

  /** 优化完成后在需求框下方出现的撤销 / 对比 */
  function renderAfter(state) {
    if (!state.queryBeforeOptimize) return '';
    const open = !!state.diffOpen;
    return (
      '<div class="deck-optimize-after">' +
        '<div class="deck-optimize-actions">' +
          '<button type="button" class="deck-optimize-link" data-deck-optimize-undo="1">' +
            esc(t('deck.optimize.undo')) + '</button>' +
          '<button type="button" class="deck-optimize-link" data-deck-optimize-diff="1" aria-expanded="' +
            (open ? 'true' : 'false') + '">' +
            esc(open ? t('deck.optimize.diffClose') : t('deck.optimize.diff')) + '</button>' +
        '</div>' +
        (open
          ? '<div class="deck-optimize-diff">' +
              '<div class="deck-optimize-diff-block">' +
                '<span>' + esc(t('deck.optimize.diffTitle')) + '</span>' +
                '<div class="deck-optimize-diff-body">' + esc(state.queryBeforeOptimize) + '</div>' +
              '</div>' +
              '<div class="deck-optimize-diff-block">' +
                '<span>' + esc(t('deck.optimize.currentTitle')) + '</span>' +
                '<div class="deck-optimize-diff-body">' + esc(state.query || '') + '</div>' +
              '</div>' +
            '</div>'
          : '') +
      '</div>'
    );
  }

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function errText(code) {
    if (!code) return t('deck.err.OPTIMIZE_FAILED');
    const key = 'deck.err.' + code;
    const text = t(key);
    return text === key ? t('deck.err.OPTIMIZE_FAILED') : text;
  }

  let bound = false;
  let getStateRef = null;
  let ctxRef = null;

  function rerender() {
    if (ctxRef && ctxRef.rerender) ctxRef.rerender();
  }

  async function optimize() {
    const state = getStateRef ? getStateRef() : null;
    if (!state || state.optimizeLoading || activeOf(state)) return;
    const query = String(state.query || '').trim();
    if (!query) {
      toast(t('deck.msg.needQuery'), 'error');
      return;
    }
    state.optimizeLoading = true;
    rerender();
    const r = await window.DeckApi.optimizeQuery(query, state.template && state.template.id, !!state.illustration);
    state.optimizeLoading = false;
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      rerender();
      return;
    }
    state.queryBeforeOptimize = query;
    state.diffOpen = false;
    state.query = r.query;
    toast(t('deck.msg.queryOptimized'), 'success');
    rerender();
  }

  function undo() {
    const state = getStateRef ? getStateRef() : null;
    if (!state || !state.queryBeforeOptimize || activeOf(state)) return;
    state.query = state.queryBeforeOptimize;
    state.queryBeforeOptimize = '';
    state.diffOpen = false;
    toast(t('deck.msg.optimizeUndone'));
    rerender();
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;
    container.addEventListener('click', (e) => {
      if (e.target.closest('[data-deck-optimize]')) {
        optimize();
        return;
      }
      if (e.target.closest('[data-deck-optimize-undo]')) {
        undo();
        return;
      }
      if (e.target.closest('[data-deck-optimize-diff]')) {
        const state = getStateRef ? getStateRef() : null;
        if (!state || !state.queryBeforeOptimize) return;
        state.diffOpen = !state.diffOpen;
        rerender();
      }
    });
  }

  window.DeckOptimize = { render, renderAfter, bind };
})();
