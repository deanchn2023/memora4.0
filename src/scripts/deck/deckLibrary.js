/**
 * DeckCraft 模板库
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;

  const THUMB_CLASSES = ['deck-thumb-a', 'deck-thumb-b', 'deck-thumb-c', 'deck-thumb-d', 'deck-thumb-e', 'deck-thumb-f'];

  function t(key, params) {
    return window.DeckI18n.t(key, params);
  }

  function thumb(tpl, index, small) {
    const palette = Array.isArray(tpl.palette) && tpl.palette.length ? tpl.palette : ['#0A84FF', '#1D1D1F', '#F5F5F7'];
    const cls = THUMB_CLASSES[index % THUMB_CLASSES.length];
    const accent = palette[0];
    const bg = tpl.dark ? '#1C1C1E' : (palette[2] || '#F5F5F7');
    const hasPreview = Array.isArray(tpl.previews) && tpl.previews.length > 0;
    return (
      '<div class="deck-thumb ' + cls + (small ? ' deck-thumb-sm' : '') + (tpl.dark ? ' deck-thumb-dark' : '') + '"' +
      ' style="--deck-accent:' + esc(accent) + ';--deck-thumb-bg:' + esc(bg) + '">' +
        '<div class="deck-thumb-inner">' +
          '<span class="deck-line deck-line-lg"></span>' +
          '<span class="deck-line deck-line-md"></span>' +
          '<span class="deck-line deck-line-sm"></span>' +
          '<div class="deck-blocks"><i class="accent"></i><i></i><i></i></div>' +
        '</div>' +
        (hasPreview ? '<img class="deck-thumb-img" data-deck-cover-id="' + esc(tpl.id) + '" alt="">' : '') +
      '</div>'
    );
  }

  function tags(tpl) {
    const list = [];
    (tpl.styleTags || []).slice(0, 2).forEach((tag) => list.push('<span class="deck-tag">' + esc(tag) + '</span>'));
    return '<div class="deck-tags">' + list.join('') + '</div>';
  }

  function card(tpl, index) {
    const slides = tpl.slideCount ? `${tpl.slideCount} ${t('deck.pagesUnit')}` : t('deck.pageUnknown');
    return (
      '<button type="button" class="deck-card" data-deck-open="' + esc(tpl.id) + '">' +
        thumb(tpl, index) +
        '<div class="deck-card-meta">' +
          '<div class="deck-card-name">' + esc(tpl.name) + '</div>' +
          '<div class="deck-card-sub">' + esc(slides + ' · ' + (tpl.styleTags || []).join(' / ')) + '</div>' +
          tags(tpl) +
        '</div>' +
      '</button>'
    );
  }

  function uploadCard() {
    return (
      '<button type="button" class="deck-upload-card" data-deck-upload="1">' +
        '<span class="deck-upload-plus">+</span>' +
        '<span class="deck-upload-title">' + esc(t('deck.uploadTitle')) + '</span>' +
        '<span class="deck-upload-hint">' + esc(t('deck.uploadHint')) + '</span>' +
        '<span class="deck-upload-hint">' + esc(t('deck.uploadPasteHint')) + '</span>' +
      '</button>'
    );
  }

  function jobPercent(job) {
    const total = Number(job.total) || Number(job.pageCount) || 0;
    const done = Number(job.done) || 0;
    if (!total) return 0;
    return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
  }

  function activeJobBanner(job) {
    if (!job) return '';
    const running = job.status === 'running';
    const pct = running ? jobPercent(job) : 0;
    const text = job.type === 'analyze'
      ? t('deck.work.analyzing')
      : (job.message || t('deck.work.running'));
    const sub = job.templateName || job.sourceName || '';
    const name = window.DeckJobs ? window.DeckJobs.jobName(job) : (job.title || '');
    return (
      '<button type="button" class="deck-job-banner" data-deck-job="' + esc(job.id) + '">' +
        '<span class="deck-job-spinner' + (running ? '' : ' is-paused') + '"></span>' +
        '<span class="deck-job-info">' +
          '<span class="deck-job-title">' + esc(name + (sub ? ' · ' + sub : '')) + '</span>' +
          '<span class="deck-job-msg">' + esc(text) + '</span>' +
          '<span class="deck-job-mini-track"><i style="width:' + pct + '%"></i></span>' +
        '</span>' +
        '<span class="deck-job-count">' + esc((job.done || 0) + ' / ' + (job.total || 0)) + '</span>' +
        '<span class="deck-job-go">' + esc(t('deck.jobView')) + '</span>' +
      '</button>'
    );
  }

  function filterTemplates(templates, search) {
    const q = String(search || '').trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((tpl) => {
      const hay = [tpl.name, ...(tpl.styleTags || []), ...(tpl.scenarios || [])].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  function render(state) {
    const all = state.templates || [];
    const builtin = filterTemplates(all.filter((x) => x.source === 'builtin'), state.search);
    const mine = filterTemplates(all.filter((x) => x.source === 'uploaded'), state.search);
    const jobs = state.jobs || [];
    const active = jobs.find((j) => j.status === 'running' || j.status === 'queued');
    const activeHtml = active ? activeJobBanner(active) : '';

    const builtinGrid = builtin.length
      ? builtin.map((tpl, i) => card(tpl, i)).join('')
      : '<div class="deck-empty">' + esc(t('deck.emptySearch')) + '</div>';
    const mineGrid = mine.length
      ? mine.map((tpl, i) => card(tpl, i + 3)).join('') + uploadCard()
      : uploadCard() + '<div class="deck-empty deck-empty-inline">' + esc(t('deck.emptyMine')) + '</div>';

    return (
      '<div class="deck-scroll" id="deckLibraryScroll">' +
        '<div id="deckActiveJob">' + activeHtml + '</div>' +

        '<section class="deck-section">' +
          '<div class="deck-section-head">' +
            '<div><h3>' + esc(t('deck.builtin')) + '</h3>' +
            '<span class="deck-section-hint">' + esc(t('deck.builtinHint')) + '</span></div>' +
          '</div>' +
          '<div class="deck-grid" id="deckBuiltinGrid">' + builtinGrid + '</div>' +
        '</section>' +

        '<section class="deck-section">' +
          '<div class="deck-section-head">' +
            '<div><h3>' + esc(t('deck.mine')) + '</h3>' +
            '<span class="deck-section-hint">' + esc(t('deck.mineHint')) + '</span></div>' +
            '<div class="deck-section-action"><button type="button" class="deck-btn ghost" data-deck-upload="1">' +
              esc(t('deck.upload')) + '</button></div>' +
          '</div>' +
          '<div class="deck-grid" id="deckMineGrid">' + mineGrid + '</div>' +
        '</section>' +

        '<div id="deckRecentJobs">' + (window.DeckJobs ? window.DeckJobs.render(state) : '') + '</div>' +
      '</div>'
    );
  }

  function renderActiveJob(jobs) {
    const active = (jobs || []).find((j) => j.status === 'running' || j.status === 'queued');
    return active ? activeJobBanner(active) : '';
  }

  window.DeckLibrary = { render, renderActiveJob, filterTemplates, thumb };
})();
