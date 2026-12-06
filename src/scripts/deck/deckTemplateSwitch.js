/**
 * DeckCraft 工作台内更换模板
 *
 * 点击「更换」直接弹出模板列表，选择后原地切换，不跳出工作台。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function item(tpl, current) {
    const slides = tpl.slideCount ? `${tpl.slideCount} ${t('deck.pagesUnit')}` : t('deck.pageUnknown');
    const sub = [slides, (tpl.styleTags || []).slice(0, 2).join(' / ')].filter(Boolean).join(' · ');
    return (
      '<button type="button" class="deck-switch-item' + (current ? ' is-active' : '') +
        '" data-deck-switch-pick="' + esc(tpl.id) + '">' +
        '<span class="deck-switch-thumb">' + window.DeckLibrary.thumb(tpl, 1, true) + '</span>' +
        '<span class="deck-switch-info">' +
          '<span class="deck-switch-name">' + esc(tpl.name) + '</span>' +
          '<span class="deck-switch-sub">' + esc(sub) + '</span>' +
        '</span>' +
        (current ? '<span class="deck-switch-badge">' + esc(t('deck.switch.current')) + '</span>' : '') +
      '</button>'
    );
  }

  function render(state) {
    if (!state.switchOpen) return '';
    const list = Array.isArray(state.templates) ? state.templates : [];
    const currentId = state.template && state.template.id;
    return (
      '<div class="deck-switch-mask" data-deck-switch-close="1">' +
        '<div class="deck-switch-panel" role="dialog" aria-label="' + esc(t('deck.switch.title')) + '">' +
          '<div class="deck-switch-head">' +
            '<div>' +
              '<div class="deck-switch-title">' + esc(t('deck.switch.title')) + '</div>' +
              '<div class="deck-switch-hint">' + esc(t('deck.switch.hint')) + '</div>' +
            '</div>' +
            '<button type="button" class="deck-btn ghost" data-deck-switch-close="1">' +
              esc(t('deck.switch.cancel')) + '</button>' +
          '</div>' +
          '<div class="deck-switch-list">' +
            list.map((tpl) => item(tpl, tpl.id === currentId)).join('') +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  let bound = false;
  let getStateRef = null;
  let ctxRef = null;

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;

    container.addEventListener('click', (e) => {
      const state = getStateRef ? getStateRef() : null;
      if (!state) return;
      if (e.target.closest('[data-deck-switch]')) {
        if (window.DeckWorkbench && window.DeckWorkbench.isActive(state.currentJob)) return;
        state.switchOpen = true;
        if (ctxRef.rerender) ctxRef.rerender();
        return;
      }
      if (!state.switchOpen) return;
      const pick = e.target.closest('[data-deck-switch-pick]');
      if (pick) {
        const id = pick.getAttribute('data-deck-switch-pick') || '';
        if (id === (state.template && state.template.id)) {
          state.switchOpen = false;
          if (ctxRef.rerender) ctxRef.rerender();
          return;
        }
        // P1-4：更换模板会重置主题色，先明确提示
        if (Array.isArray(state.theme) && state.theme.length && !window.confirm(t('deck.switch.themeReset'))) return;
        if (ctxRef.switchTemplate) ctxRef.switchTemplate(id);
        return;
      }
      if (e.target.closest('[data-deck-switch-close]')) {
        state.switchOpen = false;
        if (ctxRef.rerender) ctxRef.rerender();
      }
    });

    container.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const state = getStateRef ? getStateRef() : null;
      if (!state || !state.switchOpen) return;
      state.switchOpen = false;
      if (ctxRef.rerender) ctxRef.rerender();
    });
  }

  window.DeckTemplateSwitch = { render, bind };
})();
