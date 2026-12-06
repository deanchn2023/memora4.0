/**
 * DeckCraft 主题色选择
 *
 * 默认跟随模板；可调用豆包基于模板色/需求/Logo 生成 3–5 组备选，
 * 下拉列表逐组展示色卡，选中后随任务提交并写入 tokens。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function activeOf(state) {
    return !!(window.DeckWorkbench && window.DeckWorkbench.isActive(state.currentJob));
  }

  function dot(color) {
    return '<i class="deck-theme-dot" style="background:' + esc(color) + '"></i>';
  }

  function swatches(colors) {
    const list = Array.isArray(colors) ? colors.slice(0, 5) : [];
    if (!list.length) return '<span class="deck-theme-dots">' + dot('#D3D4DA') + '</span>';
    return '<span class="deck-theme-dots">' + list.map(dot).join('') + '</span>';
  }

  function nameOf(opt) {
    if (opt && opt.key) {
      const key = 'deck.theme.name.' + opt.key;
      const text = t(key);
      if (text !== key) return text;
    }
    return (opt && opt.name) || '';
  }

  function tagOf(opt) {
    if (opt && opt.source === 'ai') return '<span class="deck-theme-tag ai">' + esc(t('deck.theme.aiTag')) + '</span>';
    if (opt && opt.source === 'heuristic') return '<span class="deck-theme-tag rec">' + esc(t('deck.theme.recTag')) + '</span>';
    return '';
  }

  function menuHtml(state) {
    const options = Array.isArray(state.themeOptions) ? state.themeOptions : [];
    const items = [
      '<button type="button" class="deck-theme-option' + (state.theme ? '' : ' is-active') +
        '" data-deck-theme-pick="-1">' + swatches((state.template && state.template.palette) || []) +
        '<span class="deck-theme-option-name">' + esc(t('deck.theme.template')) + '</span></button>'
    ];
    for (let i = 0; i < options.length; i += 1) {
      const opt = options[i];
      const selected = Array.isArray(state.theme) && Array.isArray(opt.colors) &&
        state.theme.join(',') === opt.colors.join(',');
      items.push(
        '<button type="button" class="deck-theme-option' + (selected ? ' is-active' : '') +
          '" data-deck-theme-pick="' + i + '">' + swatches(opt.colors) +
          '<span class="deck-theme-option-name">' + esc(nameOf(opt)) + tagOf(opt) + '</span></button>'
      );
    }
    return items.join('');
  }

  function render(state) {
    const locked = activeOf(state);
    const selected = Array.isArray(state.theme) && state.theme.length ? state.theme : null;
    const current = selected || ((state.template && state.template.palette) || []);
    return (
      '<div class="deck-theme" data-deck-theme>' +
        '<div class="deck-theme-head">' +
          '<span class="deck-theme-label">' + esc(t('deck.theme.label')) + '</span>' +
          '<button type="button" class="deck-theme-toggle" data-deck-theme-toggle="1"' + (locked ? ' disabled' : '') + '>' +
            swatches(current) +
            '<span class="deck-theme-current">' + esc(selected ? t('deck.theme.current') : t('deck.theme.template')) + '</span>' +
            '<span class="deck-theme-caret">▾</span>' +
          '</button>' +
        '</div>' +
        '<div class="deck-theme-menu' + (state.themeMenuOpen ? '' : ' hidden') + '" data-deck-theme-menu>' +
          menuHtml(state) + '</div>' +
        '<div class="deck-theme-actions">' +
          '<button type="button" class="deck-btn ghost deck-theme-suggest" data-deck-theme-suggest="1"' +
            (locked || state.themeLoading ? ' disabled' : '') + '>' +
            esc(state.themeLoading ? t('deck.theme.suggesting') : t('deck.theme.suggest')) + '</button>' +
          '<span class="deck-theme-hint">' + esc(t('deck.theme.hint')) + '</span>' +
        '</div>' +
      '</div>'
    );
  }

  function logoOf(state) {
    const list = Array.isArray(state.materials) ? state.materials : [];
    const hit = list.find((m) => m && m.role === 'logo' && m.path);
    return hit ? hit.path : '';
  }

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function errText(code) {
    if (!code) return t('deck.err.THEME_FAILED');
    const key = 'deck.err.' + code;
    const text = t(key);
    return text === key ? t('deck.err.THEME_FAILED') : text;
  }

  let bound = false;
  let getStateRef = null;
  let ctxRef = null;

  async function suggest() {
    const state = getStateRef ? getStateRef() : null;
    if (!state || state.themeLoading || activeOf(state)) return;
    state.themeLoading = true;
    if (ctxRef && ctxRef.rerender) ctxRef.rerender();
    const r = await window.DeckApi.suggestThemes({
      templateId: state.template && state.template.id,
      query: state.query || '',
      logoPath: logoOf(state)
    });
    state.themeLoading = false;
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      if (ctxRef && ctxRef.rerender) ctxRef.rerender();
      return;
    }
    const themes = Array.isArray(r.themes) ? r.themes : [];
    state.themeOptions = themes;
    state.themeMenuOpen = false;
    if (themes.length) {
      state.theme = themes[0].colors.slice();
      toast(t('deck.msg.themesReady', { n: themes.length }), 'success');
      if (r.source !== 'ai') toast(t('deck.msg.themesFallback'), 'info');
    } else {
      toast(t('deck.err.THEME_FAILED'), 'error');
    }
    if (ctxRef && ctxRef.rerender) ctxRef.rerender();
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;

    container.addEventListener('click', (e) => {
      const state = getStateRef ? getStateRef() : null;
      if (!state) return;
      if (e.target.closest('[data-deck-theme-suggest]')) {
        suggest();
        return;
      }
      if (e.target.closest('[data-deck-theme-toggle]')) {
        if (activeOf(state)) return;
        state.themeMenuOpen = !state.themeMenuOpen;
        if (ctxRef.rerender) ctxRef.rerender();
        return;
      }
      const pick = e.target.closest('[data-deck-theme-pick]');
      if (pick) {
        const index = Number(pick.getAttribute('data-deck-theme-pick'));
        if (index === -1) state.theme = null;
        else {
          const opt = (state.themeOptions || [])[index];
          if (!opt || !Array.isArray(opt.colors)) return;
          state.theme = opt.colors.slice();
        }
        state.themeMenuOpen = false;
        if (ctxRef.rerender) ctxRef.rerender();
        return;
      }
      if (state.themeMenuOpen && !e.target.closest('[data-deck-theme]')) {
        state.themeMenuOpen = false;
        if (ctxRef.rerender) ctxRef.rerender();
      }
    });

    container.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const state = getStateRef ? getStateRef() : null;
      if (!state || !state.themeMenuOpen) return;
      state.themeMenuOpen = false;
      if (ctxRef.rerender) ctxRef.rerender();
    });
  }

  window.DeckTheme = { render, bind };
})();
