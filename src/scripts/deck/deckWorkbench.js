/**
 * DeckCraft 生成工作台
 *
 * v2 信息架构：模板 → 需求 → 素材 → 结果；视觉与技能收进需求尾部折叠区。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;

  function t(key, params) {
    return window.DeckI18n.t(key, params);
  }

  function trackLabel(mode) {
    if (mode === 'direct_clone') return t('deck.track.clone');
    if (mode === 'dynamic') return t('deck.track.dynamic');
    if (mode === 'slot_fill') return t('deck.track.slot');
    return '';
  }

  function isActive(job) {
    return !!job && (job.status === 'running' || job.status === 'queued' || job.status === 'canceling');
  }

  function percent(job) {
    const total = Number(job.total) || Number(job.pageCount) || 0;
    const done = Number(job.done) || 0;
    if (!total) return 0;
    return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
  }

  function elapsed(job) {
    if (!job || !job.startedAt) return '';
    const end = job.finishedAt || Date.now();
    const sec = Math.max(0, Math.round((end - job.startedAt) / 1000));
    if (sec < 60) return `${sec}s`;
    return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  }

  function phaseLabel(job) {
    if (!job) return t('deck.work.ready');
    if (job.status === 'canceled') return t('deck.work.phase.canceled');
    if (job.status === 'interrupted') return t('deck.work.phase.interrupted');
    if (job.status === 'queued') return t('deck.work.phase.queued');
    if (job.status === 'failed') return t('deck.work.phase.failed');
    if (job.status === 'done') return t('deck.work.phase.done');
    const key = 'deck.work.phase.' + (job.phase || 'running');
    const text = t(key);
    return text === key ? t('deck.work.phase.running') : text;
  }

  function currentPage(job) {
    const pages = Array.isArray(job && job.pages) ? job.pages : [];
    const running = pages.find((p) => p.status === 'running');
    const donePages = pages.filter((p) => p.status === 'done');
    const pick = running || donePages[donePages.length - 1];
    if (!pick) return '';
    const title = pick.title || pick.archetype || `#${pick.index}`;
    return `${String(pick.index).padStart(2, '0')} ${title}`;
  }

  function pageRows(job) {
    if (!job) return '';
    let pages = Array.isArray(job.pages) ? job.pages.slice() : [];
    const total = Number(job.total) || Number(job.pageCount) || 0;
    if (!pages.length && total) {
      pages = Array.from({ length: total }, (_, i) => ({
        index: i + 1, title: '', archetype: '', renderMode: '', status: job.status === 'running' && i === 0 ? 'running' : 'pending'
      }));
    }
    if (!pages.length) return '<div class="deck-empty">' + esc(t('deck.work.noOutput')) + '</div>';
    return '<div class="deck-page-list">' + pages.map((p) => {
      const status = p.status || 'pending';
      const mark = status === 'done' ? '✓' : status === 'running' ? '…' : status === 'failed' ? '!' : '·';
      const title = p.title || (p.archetype ? p.archetype : `#${p.index}`);
      const canRetry = status === 'failed' && job.status === 'done';
      return (
        '<div class="deck-page-row deck-page-' + esc(status) + '">' +
          '<span class="deck-page-dot">' + mark + '</span>' +
          '<span class="deck-page-index">' + String(p.index).padStart(2, '0') + '</span>' +
          '<span class="deck-page-title">' + esc(title) + '</span>' +
          (p.renderMode ? '<span class="deck-page-track">' + esc(trackLabel(p.renderMode)) + '</span>' : '') +
          (canRetry
            ? '<button type="button" class="deck-page-retry" data-deck-retry-page="' + p.index + '">' +
              esc(t('deck.work.pageRetry')) + '</button>'
            : '') +
        '</div>'
      );
    }).join('') + '</div>';
  }

  function errorText(job) {
    if (!job || !job.error) return '';
    const code = job.error.code || '';
    const key = 'deck.err.' + code;
    const translated = t(key);
    const msg = translated !== key ? translated : (job.error.message || t('deck.err.FAILED'));
    return esc(msg);
  }

  function runCard(job, state) {
    const failed = job && (job.status === 'failed' || job.status === 'interrupted');
    const pct = job ? percent(job) : 0;
    const pageNow = job ? currentPage(job) : '';
    const regenCount = job && Array.isArray(job.regenPages) ? job.regenPages.length : 0;

    const actions = [];
    if (failed) {
      actions.push('<button type="button" class="deck-btn primary" data-deck-generate="1">' +
        esc(t('deck.work.retry')) + '</button>');
    }
    if (job && job.id && job.type !== 'analyze') {
      actions.push('<button type="button" class="deck-btn ghost" data-deck-open-doubao="' + esc(job.id) + '">' +
        esc(t('deck.work.openDoubao')) + '</button>');
    }

    return (
      '<div class="deck-run-title">' + esc(t('deck.work.runTitle')) + '</div>' +
      '<div class="deck-run-sub">' + esc(t('deck.work.waiting')) + '</div>' +
      (job && job.skill
        ? '<div class="deck-run-skill">' + esc(t('deck.work.skillUsing', { name: '/' + job.skill })) + '</div>'
        : '') +
      (regenCount
        ? '<div class="deck-run-regen-tag">' + esc(t('deck.work.regenTag', { n: regenCount })) + '</div>'
        : '') +

      (job ? (
        '<div class="deck-progress-head">' +
          '<span class="deck-run-state">' + esc(phaseLabel(job)) + '</span>' +
          '<span class="deck-run-count">' + esc((job.done || 0) + ' / ' + (job.total || job.pageCount || 0)) + '</span>' +
        '</div>' +
        '<div class="deck-progress-track"><i style="width:' + pct + '%"></i></div>' +
        (pageNow ? '<div class="deck-run-current">' + esc(t('deck.work.currentPage', { title: pageNow })) + '</div>' : '') +
        (job.startedAt
          ? '<div class="deck-run-elapsed" data-deck-elapsed>' + esc(t('deck.work.elapsed', { t: elapsed(job) })) + '</div>'
          : '') +
        pageRows(job) +
        (failed && job.error ? '<div class="deck-error">' + errorText(job) + '</div>' : '')
      ) : (
        '<div class="deck-run-empty">' + esc(t('deck.work.runEmpty')) + '</div>'
      )) +

      (actions.length ? '<div class="deck-run-actions">' + actions.join('') + '</div>' : '') +
      '<div class="deck-run-note">' + esc(t('deck.work.leaveHint')) + '</div>'
    );
  }

  function resultStep(job, state) {
    if (job && job.type === 'outline') {
      if (job.status === 'done' && window.DeckOutline) return window.DeckOutline.render(job);
      return '<div class="deck-result-empty">' + esc(t('deck.outline.waiting')) + '</div>';
    }
    const learningBusy = !!(job && job.learning && ['running', 'waiting'].includes(job.learning.status));
    if (!job || (job.status !== 'done' && !learningBusy)) {
      return '<div class="deck-result-empty">' + esc(t('deck.work.resultEmpty')) + '</div>';
    }
    return (
      (job.status === 'done' && window.DeckRegen ? window.DeckRegen.render(job, state) : '') +
      '<div class="deck-result-actions">' +
        '<button type="button" class="deck-btn primary" data-deck-open-output="' + esc(job.id) + '">' +
          esc(t('deck.work.open')) + '</button>' +
        '<button type="button" class="deck-btn ghost" data-deck-reveal-output="' + esc(job.id) + '">' +
          esc(t('deck.work.reveal')) + '</button>' +
        '<button type="button" class="deck-btn ghost" data-deck-duplicate="' + esc(job.id) + '">' +
          esc(t('deck.work.duplicate')) + '</button>' +
        (window.DeckVersion ? window.DeckVersion.finalButton(job) : '') +
      '</div>' +
      (window.DeckFeedback ? window.DeckFeedback.render(job, state) : '')
    );
  }

  function materialBadge(state) {
    const files = Array.isArray(state.materials) ? state.materials.length : 0;
    const links = Array.isArray(state.links) ? state.links.length : 0;
    if (!files && !links) return t('deck.work.materialsEmpty');
    const parts = [];
    if (files) parts.push(t('deck.work.badgeFiles', { n: files }));
    if (links) parts.push(t('deck.work.badgeLinks', { n: links }));
    return parts.join(' · ');
  }

  function render(state) {
    const tpl = state.template;
    if (!tpl) return '<div class="deck-empty">' + esc(t('deck.err.TEMPLATE_NOT_FOUND')) + '</div>';
    const job = state.currentJob;
    const active = isActive(job);
    const slides = tpl.slideCount ? `${tpl.slideCount} ${t('deck.pagesUnit')}` : t('deck.pageUnknown');
    return (
      '<div class="deck-work">' +
        '<div class="deck-work-grid">' +
          '<div class="deck-work-main">' +

            (active
              ? '<div class="deck-lock-banner" role="status">' + esc(t('deck.work.locked')) + '</div>'
              : '') +
            '<div class="deck-form' + (active ? ' is-locked' : '') + '"' + (active ? ' aria-busy="true" inert' : '') + '>' +

              '<section class="deck-step">' +
                '<div class="deck-step-head"><span class="deck-step-num">1</span>' +
                  '<span class="deck-step-title">' + esc(t('deck.work.step1')) + '</span></div>' +
                '<div class="deck-chosen">' +
                  '<div class="deck-chosen-thumb">' + window.DeckLibrary.thumb(tpl, 1, true) + '</div>' +
                  '<div class="deck-chosen-info"><div class="deck-chosen-name">' + esc(tpl.name) + '</div>' +
                    '<div class="deck-chosen-sub">' + esc(slides + ' · ' + (tpl.styleTags || []).join(' / ')) + '</div></div>' +
                  '<button type="button" class="deck-btn ghost" data-deck-switch="1"' + (active || state.adapting ? ' disabled' : '') + '>' +
                    esc(t('deck.work.change')) + '</button>' +
                '</div>' +
              '</section>' +

              '<section class="deck-step">' +
                '<div class="deck-step-head"><span class="deck-step-num">2</span>' +
                  '<span class="deck-step-title">' + esc(t('deck.work.step2')) + '</span>' +
                  '<div class="deck-step-tools">' +
                    (window.DeckOptimize ? window.DeckOptimize.render(state) : '') +
                  '</div></div>' +
                (window.DeckSnippets ? window.DeckSnippets.renderPresets(state) : '') +
                '<div class="deck-query-wrap">' +
                  '<textarea class="deck-textarea" data-deck-field="query" rows="6" placeholder="' +
                    esc(t('deck.work.requirementPh')) + '"' + (active ? ' disabled' : (state.adapting ? ' readonly' : '')) + '>' + esc(state.query || '') + '</textarea>' +
                  (window.DeckVoice ? window.DeckVoice.button() : '') +
                '</div>' +
                '<div class="deck-step-note">' + esc(t('deck.work.materialsTip')) + '</div>' +
                (window.DeckOptimize ? window.DeckOptimize.renderAfter(state) : '') +
                (window.DeckSnippets ? window.DeckSnippets.render(state) : '') +
                (window.DeckAdvanced ? window.DeckAdvanced.render(state) : '') +
              '</section>' +

              '<section class="deck-step">' +
                '<div class="deck-step-head"><span class="deck-step-num">3</span>' +
                  '<span class="deck-step-title">' + esc(t('deck.work.step3')) + '</span>' +
                  '<span class="deck-step-badge">' + esc(materialBadge(state)) + '</span></div>' +
                '<button type="button" class="deck-add-compact" data-deck-add-material="1"' + (active ? ' disabled' : '') +
                  ' title="' + esc(t('deck.work.materialNote')) + '">' +
                  '<span class="deck-add-icon" aria-hidden="true">＋</span>' +
                  '<span class="deck-add-label">' + esc(t('deck.work.addMaterialShort')) + '</span>' +
                  '<em>' + esc(t('deck.work.pasteHint')) + '</em>' +
                '</button>' +
                (window.DeckMaterials ? window.DeckMaterials.render(state) : '') +
                (window.DeckLinks ? window.DeckLinks.render(state) : '') +
              '</section>' +

            '</div>' +

            '<section class="deck-step" id="deckResultStep">' +
              '<div class="deck-step-head"><span class="deck-step-num">4</span>' +
                '<span class="deck-step-title">' + esc(t('deck.work.step4')) + '</span></div>' +
              '<div id="deckResultBody">' +
                (window.DeckVersion ? window.DeckVersion.render(state) : '') +
                resultStep(job, state) +
              '</div>' +
            '</section>' +

          '</div>' +
          '<aside class="deck-run-card" id="deckRunCard">' + runCard(job, state) + '</aside>' +
        '</div>' +
        (window.DeckTemplateSwitch ? window.DeckTemplateSwitch.render(state) : '') +
      '</div>'
    );
  }

  window.DeckWorkbench = {
    render,
    runCard,
    resultStep,
    percent,
    elapsed,
    isActive
  };
})();
