/**
 * DeckCraft 最近任务：搜索 + 分页 + 按项目（日期）分组
 */
(function () {
  'use strict';

  const { esc, timeAgo, statusLabel } = window.DeckUtil;

  function t(key, params) {
    return window.DeckI18n.t(key, params);
  }

  function jobName(job) {
    const raw = String(job.title || job.query || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    return (raw || job.templateName || job.sourceName || '—').slice(0, 60);
  }

  function typeLabel(job) {
    if (job.type === 'analyze') return t('deck.type.analyze');
    if (job.type === 'outline') return t('deck.type.outline');
    return t('deck.type.generate');
  }

  function projectKey(job) {
    if (job.projectKey) return job.projectKey;
    const d = new Date(job.createdAt || Date.now());
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  function projectName(job) {
    return job.projectName || t('deck.jobs.projectName', { date: projectKey(job) });
  }

  function row(job) {
    const sub = job.type === 'analyze' ? (job.sourceName || '') : (job.templateName || '');
    const name = jobName(job);
    const rev = Number(job.rev) || 0;
    return (
      '<button type="button" class="deck-job-row" data-deck-job="' + esc(job.id) + '">' +
        '<span class="deck-job-row-name">' + esc(name + (sub && sub !== name ? ' · ' + sub : '')) + '</span>' +
        (rev > 1 ? '<span class="deck-job-rev">v' + rev + '</span>' : '') +
        (job.isFinal ? '<span class="deck-job-final">' + esc(t('deck.version.final')) + '</span>' : '') +
        '<span class="deck-job-row-meta">' + esc(typeLabel(job) + ' · ' + timeAgo(job.createdAt)) + '</span>' +
        '<span class="deck-job-status deck-status-' + esc(job.status) + '">' + esc(statusLabel(job.status)) + '</span>' +
      '</button>'
    );
  }

  /** 按日期项目分组：每个日期是一个项目，任务嵌套在项目内 */
  function rows(jobs) {
    if (!jobs.length) return '<div class="deck-jobs-empty">' + esc(t('deck.jobsEmpty')) + '</div>';
    const groups = [];
    for (const job of jobs) {
      const key = projectKey(job);
      let group = groups[groups.length - 1];
      if (!group || group.key !== key) {
        group = { key, name: projectName(job), jobs: [] };
        groups.push(group);
      }
      group.jobs.push(job);
    }
    return groups.map((g) => (
      '<div class="deck-jobs-project" data-deck-project="' + esc(g.key) + '">' +
        '<div class="deck-jobs-group">' +
          '<span class="deck-jobs-group-dot"></span>' +
          '<span class="deck-jobs-group-name">' + esc(g.name) + '</span>' +
          '<span class="deck-jobs-group-count">' + esc(t('deck.jobs.projectCount', { n: g.jobs.length })) + '</span>' +
        '</div>' +
        '<div class="deck-jobs-project-items">' + g.jobs.map(row).join('') + '</div>' +
      '</div>'
    )).join('');
  }

  function pager(state) {
    const pages = Number(state.jobsPages) || 1;
    if (pages <= 1) return '';
    const page = Number(state.jobsPage) || 0;
    return (
      '<div class="deck-jobs-pager">' +
        '<button type="button" class="deck-btn ghost deck-pager-btn" data-deck-jobs-page="' + (page - 1) + '"' +
          (page <= 0 ? ' disabled' : '') + '>' + esc(t('deck.jobs.prev')) + '</button>' +
        '<span class="deck-jobs-page">' + esc(t('deck.jobs.page', { n: page + 1, total: pages })) + '</span>' +
        '<button type="button" class="deck-btn ghost deck-pager-btn" data-deck-jobs-page="' + (page + 1) + '"' +
          (page >= pages - 1 ? ' disabled' : '') + '>' + esc(t('deck.jobs.next')) + '</button>' +
      '</div>'
    );
  }

  function render(state) {
    const jobs = state.jobs || [];
    const total = Number(state.jobsTotal) || jobs.length;
    return (
      '<section class="deck-section">' +
        '<div class="deck-section-head deck-jobs-head">' +
          '<div><h3>' + esc(t('deck.jobs')) + '</h3>' +
          '<span class="deck-section-hint">' + esc(t('deck.jobsHint', { n: total })) + '</span></div>' +
          '<div class="deck-search deck-jobs-search">' +
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
            '<input type="text" id="deckJobSearch" placeholder="' + esc(t('deck.jobs.searchPh')) + '" value="' + esc(state.jobsKeyword || '') + '">' +
          '</div>' +
        '</div>' +
        '<div class="deck-job-list">' + rows(jobs) + '</div>' +
        pager(state) +
      '</section>'
    );
  }

  /** 翻页或筛选重渲染后保持滚动位置；有分页条时以它为锚点，避免视口跳动 */
  function keepScroll(container, run) {
    const scroll = container && container.querySelector('.deck-scroll');
    const pager = container && container.querySelector('.deck-jobs-pager');
    const anchor = pager && scroll
      ? pager.getBoundingClientRect().top - scroll.getBoundingClientRect().top
      : null;
    const top = scroll ? scroll.scrollTop : 0;
    run();
    const next = container && container.querySelector('.deck-scroll');
    if (!next) return;
    const nextPager = container.querySelector('.deck-jobs-pager');
    if (anchor !== null && nextPager) {
      const delta = (nextPager.getBoundingClientRect().top - next.getBoundingClientRect().top) - anchor;
      next.scrollTop += delta;
      return;
    }
    next.scrollTop = top;
  }

  window.DeckJobs = { render, jobName, typeLabel, projectName, projectKey, keepScroll };
})();
