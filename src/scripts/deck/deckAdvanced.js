/**
 * DeckCraft 需求尾部「视觉与技能」折叠区
 *
 * 主题色 / 品牌包 / 技能默认收起，摘要行展示当前选择，避免挤占首屏需求框。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function summary(state) {
    const brand = state.brand || {};
    const hasBrand = !!(brand.logoPath || brand.font || brand.footer);
    const theme = Array.isArray(state.theme) && state.theme.length
      ? t('deck.work.advThemeCustom')
      : t('deck.theme.template');
    return t('deck.work.advancedSummary', {
      theme,
      brand: hasBrand ? t('deck.work.advBrandSet') : t('deck.work.advBrandNone'),
      skill: state.skill || t('deck.work.advSkillNone')
    });
  }

  function render(state) {
    const open = !!state.advancedOpen;
    return (
      '<div class="deck-advanced' + (open ? ' is-open' : '') + '">' +
        '<button type="button" class="deck-advanced-head" data-deck-advanced-toggle="1" aria-expanded="' + (open ? 'true' : 'false') + '">' +
          '<span class="deck-advanced-title">' + esc(t('deck.work.advanced')) + '</span>' +
          '<span class="deck-advanced-sum">' + esc(summary(state)) + '</span>' +
          '<span class="deck-advanced-caret" aria-hidden="true">▾</span>' +
        '</button>' +
        (open
          ? '<div class="deck-advanced-body">' +
              (window.DeckTheme ? window.DeckTheme.render(state) : '') +
              (window.DeckSkill ? window.DeckSkill.render(state, false) : '') +
              '<div class="deck-advanced-note">' + esc(t('deck.work.brandManaged')) + '</div>' +
            '</div>'
          : '') +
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
      const toggle = e.target.closest('[data-deck-advanced-toggle]');
      if (!toggle) return;
      const state = getStateRef ? getStateRef() : null;
      if (!state) return;
      state.advancedOpen = !state.advancedOpen;
      // 只替换折叠区自身并锁定滚动位置，避免整块重渲染导致页面跳动
      const scroller = container.querySelector('.deck-work');
      const scrollTop = scroller ? scroller.scrollTop : 0;
      const box = toggle.closest('.deck-advanced');
      if (box) {
        box.outerHTML = render(state);
        if (scroller) scroller.scrollTop = scrollTop;
      } else if (ctxRef.rerender) {
        ctxRef.rerender();
      }
    });
  }

  window.DeckAdvanced = { render, bind, summary };
})();
