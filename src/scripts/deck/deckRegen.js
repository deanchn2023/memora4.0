/**
 * DeckCraft 结果页：页面多选 + 定向重生成
 *
 * 交互：点击选中/取消，Shift 连选；选中后底部浮出操作条，支持全选 / 反选。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;

  function t(key, params) {
    return window.DeckI18n.t(key, params);
  }

  function selected(state) {
    const list = Array.isArray(state.selectedPages) ? state.selectedPages : [];
    return [...new Set(list.map((n) => Math.round(Number(n))).filter((n) => n >= 1 && n <= 30))];
  }

  function accentOf(state) {
    const palette = state && state.template && Array.isArray(state.template.palette) ? state.template.palette : [];
    return palette[0] || 'var(--accent)';
  }

  function thumb(page, selectedFlag, accent) {
    const picked = selectedFlag ? ' is-selected' : '';
    return (
      '<button type="button" class="deck-result-thumb deck-result-pick' + picked + '"' +
        ' data-deck-page-pick="' + page.index + '" aria-pressed="' + (selectedFlag ? 'true' : 'false') + '"' +
        ' style="--thumb-accent:' + esc(accent) + '">' +
        '<span>' + esc(String(page.index).padStart(2, '0')) + '</span>' +
        '<em>' + esc(page.title || page.archetype || '') + '</em>' +
        '<i class="deck-pick-check">' + (selectedFlag ? '✓' : '') + '</i>' +
      '</button>'
    );
  }

  function pageIndexes(job) {
    return (Array.isArray(job && job.pages) ? job.pages : [])
      .map((p) => Number(p.index))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 30);
  }

  function render(job, state) {
    const pages = Array.isArray(job && job.pages) ? job.pages.slice() : [];
    const picks = selected(state);
    const accent = accentOf(state);
    const items = pages.length
      ? pages.map((p) => thumb(p, picks.includes(Number(p.index)), accent)).join('')
      : '<div class="deck-result-thumb"><span>PPTX</span><em>' +
        esc(job && job.output && job.output.name ? job.output.name : '') + '</em></div>';
    const active = !!job && job.status === 'done' && pages.length > 0;
    if (!active) return '<div class="deck-result-grid">' + items + '</div>';

    return (
      '<div class="deck-result-toolbar">' +
        '<span class="deck-result-tip">' + esc(t('deck.regen.tip')) + '</span>' +
        '<div class="deck-result-tools">' +
          '<button type="button" class="deck-btn ghost deck-regen-btn" data-deck-select-all="1">' +
            esc(t('deck.regen.selectAll')) + '</button>' +
          '<button type="button" class="deck-btn ghost deck-regen-btn" data-deck-select-invert="1">' +
            esc(t('deck.regen.invert')) + '</button>' +
          '<button type="button" class="deck-btn ghost deck-regen-btn" data-deck-regen-all="1">' +
            esc(t('deck.regen.regenerateAll')) + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="deck-result-grid">' + items + '</div>' +
      (picks.length
        ? '<div class="deck-regen-bar is-active" role="toolbar">' +
            '<span class="deck-regen-count">' + esc(t('deck.regen.count', { n: picks.length })) + '</span>' +
            '<input type="text" class="deck-input deck-regen-note" data-deck-field="regenNote" value="' +
              esc(state.regenNote || '') + '" placeholder="' + esc(t('deck.regen.notePh')) + '">' +
            '<button type="button" class="deck-btn primary deck-regen-btn" data-deck-regen-selected="1">' +
              esc(t('deck.regen.selected')) + '</button>' +
            (picks.length === 1
              ? '<button type="button" class="deck-btn ghost deck-regen-btn" data-deck-regen-one="1">' +
                esc(t('deck.regen.one')) + '</button>'
              : '') +
            '<button type="button" class="deck-btn ghost deck-regen-btn" data-deck-regen-clear="1">' +
              esc(t('deck.regen.clear')) + '</button>' +
          '</div>'
        : '')
    );
  }

  let lastPicked = 0;

  function applyPicks(state, picks, ctx) {
    state.selectedPages = [...new Set(picks)].sort((a, b) => a - b);
    if (ctx && ctx.rerenderResult) ctx.rerenderResult();
  }

  function bind(container, getState, ctx) {
    container.addEventListener('click', (e) => {
      const retry = e.target.closest('[data-deck-retry-page]');
      if (retry) {
        const n = Math.round(Number(retry.getAttribute('data-deck-retry-page')));
        if (Number.isFinite(n) && ctx && ctx.regenerate) ctx.regenerate([n], '');
        return;
      }
      const pick = e.target.closest('[data-deck-page-pick]');
      if (pick) {
        const state = getState();
        if (!state) return;
        const n = Math.round(Number(pick.getAttribute('data-deck-page-pick')));
        if (!Number.isFinite(n)) return;
        let picks = selected(state);
        if (e.shiftKey && lastPicked && lastPicked !== n) {
          const from = Math.min(lastPicked, n);
          const to = Math.max(lastPicked, n);
          for (let i = from; i <= to; i += 1) picks.push(i);
          picks = [...new Set(picks)];
        } else {
          const idx = picks.indexOf(n);
          if (idx >= 0) picks.splice(idx, 1);
          else picks.push(n);
        }
        lastPicked = n;
        applyPicks(state, picks, ctx);
        return;
      }
      if (e.target.closest('[data-deck-select-all]')) {
        const state = getState();
        const job = state && state.currentJob;
        if (!state || !job) return;
        applyPicks(state, pageIndexes(job), ctx);
        return;
      }
      if (e.target.closest('[data-deck-select-invert]')) {
        const state = getState();
        const job = state && state.currentJob;
        if (!state || !job) return;
        const picks = selected(state);
        applyPicks(state, pageIndexes(job).filter((n) => !picks.includes(n)), ctx);
        return;
      }
      if (e.target.closest('[data-deck-regen-clear]')) {
        getState().selectedPages = [];
        if (ctx && ctx.rerenderResult) ctx.rerenderResult();
        return;
      }
      if (e.target.closest('[data-deck-regen-all]')) {
        if (ctx && ctx.regenerate) ctx.regenerate(null, getState().regenNote || '');
        return;
      }
      if (e.target.closest('[data-deck-regen-selected]')) {
        const picks = selected(getState());
        if (!picks.length || !ctx || !ctx.regenerate) return;
        ctx.regenerate(picks, getState().regenNote || '');
        return;
      }
      if (e.target.closest('[data-deck-regen-one]')) {
        const picks = selected(getState());
        if (picks.length !== 1 || !ctx || !ctx.regenerate) return;
        ctx.regenerate(picks, '');
      }
    });
  }

  window.DeckRegen = { render, bind, selected };
})();
