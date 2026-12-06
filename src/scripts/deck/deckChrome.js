/**
 * DeckCraft 顶栏渲染（从 deckView 抽离，控制单文件体积）
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function library(state) {
    return (
      '<div class="deck-heading">' +
        '<div class="deck-title">' + esc(t('deck.title')) + '<span class="deck-beta">' + esc(t('deck.beta')) + '</span></div>' +
        '<div class="deck-subtitle">' + esc(t('deck.subtitle')) + '</div>' +
      '</div>' +
      '<div class="deck-search">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
        '<input type="text" id="deckSearch" placeholder="' + esc(t('deck.search')) + '" value="' + esc(state.search) + '">' +
      '</div>' +
      '<div class="deck-actions">' +
        '<button type="button" class="deck-btn ghost" data-deck-home="brand">' + esc(t('deck.home.brand')) + '</button>' +
        '<button type="button" class="deck-btn ghost" data-deck-home="snippets">' + esc(t('deck.home.snippets')) + '</button>' +
        '<button type="button" class="deck-btn primary" data-deck-new="1">＋ ' + esc(t('deck.newDeck')) + '</button>' +
      '</div>'
    );
  }

  function workbench(state) {
    const name = (state.template && state.template.name) || '';
    const active = window.DeckWorkbench.isActive(state.currentJob);
    const adapting = !!state.adapting;
    const jobId = state.currentJob && state.currentJob.id;
    // P0-1：主按钮文案与「先生成大纲」保持一致；生成中/模板校正中切换为 loading
    const label = active
      ? t('deck.work.generating')
      : (adapting ? t('deck.work.adaptingShort') : (state.outlineFirst ? t('deck.work.generateOutline') : t('deck.work.generate')));
    return (
      '<button type="button" class="deck-back" data-deck-back="1">‹ ' + esc(t('deck.work.back')) + '</button>' +
      '<div class="deck-heading">' +
        '<div class="deck-title">' + esc(t('deck.work.title', { name })) + '</div>' +
        '<div class="deck-subtitle">' + esc(t('deck.work.waiting')) + '</div>' +
      '</div>' +
      '<div class="deck-actions">' +
        (active ? '<button type="button" class="deck-btn ghost" data-deck-new-task="1">' + esc(t('deck.work.newTask')) + '</button>' : '') +
        '<label class="deck-check deck-head-check" title="' + esc(t('deck.work.outlineFirst')) + '">' +
          '<input type="checkbox" data-deck-field="outlineFirst"' +
            (state.outlineFirst ? ' checked' : '') + (active || adapting ? ' disabled' : '') + '>' +
          '<span>' + esc(t('deck.work.outlineFirstShort')) + '</span>' +
        '</label>' +
        (active && jobId
          ? '<button type="button" class="deck-btn ghost danger" data-deck-cancel="' + esc(jobId) + '">' +
            esc(t('deck.work.cancelShort')) + '</button>'
          : '') +
        '<button type="button" class="deck-btn primary" data-deck-generate="1"' + (active || adapting ? ' disabled' : '') + '>' +
          esc(label) + '</button>' +
      '</div>'
    );
  }

  function detail() {
    return (
      '<button type="button" class="deck-back" data-deck-back="1">‹ ' + esc(t('deck.detail.back')) + '</button>' +
      '<div class="deck-heading">' +
        '<div class="deck-title">' + esc(t('deck.title')) + '</div>' +
      '</div>'
    );
  }

  function topbar(state, screen) {
    if (screen === 'library') return library(state);
    if (screen === 'workbench') return workbench(state);
    return detail();
  }

  window.DeckChrome = { topbar };
})();
