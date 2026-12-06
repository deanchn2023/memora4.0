/**
 * 步骤 7：成片交付 HTML 模板（无状态，输入 project + 局部 UI 状态）
 */
(function () {
  'use strict';

  const M = window.VideoDeliveryModel;
  const t = M.t;
  const esc = M.esc;

  function headHtml() {
    return (
      '<header class="vs-step-head">' +
        '<span class="vs-eyebrow">' + esc(t('video.step.7')) + '</span>' +
        '<h2 class="vs-step-title">' + esc(t('video.delivery.title')) + '</h2>' +
        '<p class="vs-step-desc">' + esc(t('video.delivery.desc')) + '</p>' +
      '</header>'
    );
  }

  function emptyHtml() {
    return (
      '<div class="vs-empty vd-empty">' +
        '<h3>' + esc(t('video.delivery.empty.title')) + '</h3>' +
        '<p>' + esc(t('video.delivery.empty.desc')) + '</p>' +
        '<button type="button" class="vs-btn vs-btn-primary" data-vd-back>' +
          esc(t('video.backToPlan')) + '</button>' +
      '</div>'
    );
  }

  function playerHtml(project, output) {
    const url = String((output && output.url) || '').trim();
    const file = String((output && output.file) || '').trim();
    const local = M.fileUrl(file);
    const src = local || url;
    const media = src
      ? '<video class="vd-video" controls preload="metadata" playsinline data-vd-video src="' +
        esc(src) + '"></video>'
      : '<div class="vd-player-empty">' + esc(t('video.delivery.player.missing')) + '</div>';
    const ratio = M.ratioOf(project);
    const resolution = M.resolutionOf(project);
    const duration = M.durationText(project);
    return (
      '<section class="vd-player-card">' +
        '<div class="vd-player">' + media + '</div>' +
        '<div class="vd-player-foot">' +
          '<span class="vd-player-title">' + esc(t('video.delivery.versions.current')) +
            ' ' + esc(M.versionLabel(M.currentVersion(project))) + '</span>' +
          (ratio ? '<span class="vd-player-meta">' + esc(t('video.delivery.meta.ratio')) +
            ' · ' + esc(ratio) + '</span>' : '') +
          (resolution ? '<span class="vd-player-meta">' + esc(t('video.delivery.meta.resolution')) +
            ' · ' + esc(resolution) + '</span>' : '') +
          (duration ? '<span class="vd-player-meta">' + esc(t('video.delivery.meta.duration')) +
            ' · ' + esc(duration) + '</span>' : '') +
          (url ? '<span class="vd-signed">' + esc(t('video.delivery.player.signed')) + '</span>' : '') +
        '</div>' +
        '<p class="vd-player-note" data-vd-player-note hidden></p>' +
      '</section>'
    );
  }

  function actionsHtml(output, state) {
    const hasFile = !!(output && String(output.file || '').trim());
    const hasLink = !!(output && (String(output.url || '').trim() || hasFile));
    return (
      '<section class="vs-panel vd-actions-panel">' +
        '<div class="vd-actions">' +
          '<button type="button" class="vs-btn vs-btn-primary' + (state.busy ? ' is-loading' : '') +
            '" data-vd-download' + (state.busy ? ' disabled' : '') + '>' +
            esc(t(state.busy ? 'video.delivery.btn.downloading' : 'video.delivery.btn.download')) +
            '</button>' +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vd-open' +
            (hasFile ? '' : ' disabled') + '>' + esc(t('video.delivery.btn.openFolder')) + '</button>' +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vd-copy-link' +
            (hasLink ? '' : ' disabled') + '>' + esc(t('video.delivery.btn.copyLink')) + '</button>' +
        '</div>' +
      '</section>'
    );
  }

  function metricHtml(labelKey, value) {
    return (
      '<div class="vd-metric">' +
        '<span class="vd-metric-label">' + esc(t(labelKey)) + '</span>' +
        '<strong class="vd-metric-value">' + esc(value) + '</strong>' +
      '</div>'
    );
  }

  function metaHtml(project, output) {
    const ratio = M.ratioOf(project);
    const resolution = M.resolutionOf(project);
    const duration = M.durationText(project);
    return (
      '<section class="vs-panel vd-meta">' +
        '<div class="vd-meta-grid">' +
          metricHtml('video.delivery.meta.file',
            M.baseName(output && output.file) || t('video.delivery.meta.none')) +
          metricHtml('video.delivery.meta.size', M.formatMB(output && output.size)) +
          metricHtml('video.delivery.meta.downloadedAt', M.fmtDateTime(output && output.downloadedAt)) +
          metricHtml('video.delivery.meta.source', M.sourceLabel(project)) +
          metricHtml('video.delivery.meta.ratio', ratio || t('video.delivery.meta.none')) +
          metricHtml('video.delivery.meta.resolution', resolution || t('video.delivery.meta.none')) +
          metricHtml('video.delivery.meta.duration', duration || t('video.delivery.meta.none')) +
        '</div>' +
      '</section>'
    );
  }

  function versionRowHtml(row) {
    const files = row.outputs.map((item) => M.baseName(item && item.file)).filter(Boolean);
    const size = row.outputs.reduce((sum, item) => sum + (Number(item && item.size) || 0), 0);
    const hasFile = row.outputs.some((item) => item && String(item.file || '').trim());
    const fileText = files.length
      ? files.slice(0, 2).join(' · ') + (files.length > 2 ? ' +' + (files.length - 2) : '')
      : t('video.delivery.meta.none');
    return (
      '<div class="vd-version' + (row.current ? ' is-current' : '') + '">' +
        '<div class="vd-version-main">' +
          '<div class="vd-version-top">' +
            '<span class="vd-version-no">' + esc(M.versionLabel(row.version)) + '</span>' +
            (row.current
              ? '<span class="vd-version-badge">' + esc(t('video.delivery.versions.current')) + '</span>'
              : '') +
            '<span class="vd-version-time">' + esc(M.fmtDateTime(row.createdAt)) + '</span>' +
          '</div>' +
          '<p class="vd-version-files">' + esc(fileText) + ' · ' + esc(M.formatMB(size)) + '</p>' +
        '</div>' +
        (hasFile
          ? '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vd-open-version="' +
            esc(String(row.version || '')) + '">' + esc(t('video.delivery.versions.open')) + '</button>'
          : '') +
      '</div>'
    );
  }

  function versionsHtml(project) {
    const rows = M.versionRows(project);
    const hasHistory = rows.length > 1;
    return (
      '<section class="vs-panel vd-versions">' +
        '<div class="vs-panel-head"><h3>' + esc(t('video.delivery.versions.title')) + '</h3>' +
          '<span class="vs-counter">' + rows.length + '</span></div>' +
        '<div class="vd-version-list">' + rows.map(versionRowHtml).join('') + '</div>' +
        (hasHistory
          ? ''
          : '<p class="vs-footnote">' + esc(t('video.delivery.versions.empty')) + '</p>') +
      '</section>'
    );
  }

  function decisionsHtml(project) {
    const list = Array.isArray(project && project.decisions) ? project.decisions.slice(-50) : [];
    const rows = list.map((item) => {
      const action = typeof item === 'string' ? item : String((item && item.action) || '');
      let detail = item && typeof item === 'object' ? item.detail : '';
      if (detail && typeof detail === 'object') detail = detail.title || detail.text || '';
      return (
        '<li class="vd-decision">' +
          '<time class="vd-decision-time">' + esc(M.hhmm(item && item.at)) + '</time>' +
          '<div class="vd-decision-body">' +
            '<span class="vd-decision-action">' + esc(M.actionLabel(action)) + '</span>' +
            (detail ? '<span class="vd-decision-detail">' + esc(detail) + '</span>' : '') +
          '</div>' +
        '</li>'
      );
    }).join('');
    return (
      '<section class="vs-panel vd-decisions">' +
        '<div class="vs-panel-head"><h3>' + esc(t('video.delivery.decisions.title')) + '</h3>' +
          '<span class="vs-counter">' + list.length + '</span></div>' +
        (rows
          ? '<ol class="vd-timeline">' + rows + '</ol>'
          : '<p class="vs-card-empty">' + esc(t('video.delivery.decisions.empty')) + '</p>') +
      '</section>'
    );
  }

  function shareHtml(project) {
    const ratio = M.ratioOf(project);
    const duration = M.durationText(project);
    return (
      '<section class="vs-panel vd-share">' +
        '<div class="vs-panel-head"><h3>' + esc(t('video.delivery.share.title')) + '</h3></div>' +
        '<div class="vd-share-grid">' +
          metricHtml('video.studio.titlePlaceholder',
            String((project && project.title) || '').trim() || t('video.delivery.share.unspecified')) +
          metricHtml('video.delivery.share.platform',
            M.platformOf(project) || t('video.delivery.share.unspecified')) +
          metricHtml('video.delivery.meta.duration',
            duration || t('video.delivery.share.unspecified')) +
          metricHtml('video.delivery.meta.ratio',
            ratio || t('video.delivery.share.unspecified')) +
        '</div>' +
        '<div class="vd-caption">' +
          '<span class="vd-caption-label">' + esc(t('video.delivery.share.captionTitle')) + '</span>' +
          '<p class="vd-caption-text">' + esc(M.captionText(project)) + '</p>' +
          '<div class="vd-caption-actions">' +
            '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vd-copy-caption>' +
              esc(t('video.delivery.btn.copyCaption')) + '</button>' +
          '</div>' +
        '</div>' +
        '<p class="vs-footnote">' + esc(t('video.delivery.share.copyHint')) + '</p>' +
      '</section>'
    );
  }

  function footHtml(state) {
    return (
      '<footer class="vs-step-foot vd-foot">' +
        '<button type="button" class="vs-btn vs-btn-ghost' + (state.busy ? ' is-loading' : '') +
          '" data-vd-new-version' + (state.busy ? ' disabled' : '') + '>' +
          esc(t(state.busy ? 'video.delivery.btn.newVersionLoading' : 'video.delivery.btn.newVersion')) +
          '</button>' +
        '<span class="vd-foot-spacer"></span>' +
        '<button type="button" class="vs-btn vs-btn-ghost" data-vd-back>' +
          esc(t('video.backToPlan')) + '</button>' +
      '</footer>'
    );
  }

  function pageHtml(project, state) {
    const output = M.latestOutput(project);
    let body;
    if (!M.outputsOf(project).length) {
      body = emptyHtml();
    } else {
      body = playerHtml(project, output) +
        actionsHtml(output, state) +
        metaHtml(project, output) +
        versionsHtml(project) +
        shareHtml(project) +
        decisionsHtml(project) +
        footHtml(state);
    }
    return (
      '<div class="vd-page vs-step-inner">' + headHtml() +
        (String((project && project.status) || '') === 'completed'
          ? ''
          : '<div class="vs-alert vs-alert-warn">' + esc(t('video.qa.needCompleted')) + '</div>') +
        body +
        '<div class="vs-alert vs-alert-error vd-error" data-vd-error' +
          (state.errorMsg ? '' : ' hidden') + '>' + esc(state.errorMsg) + '</div>' +
      '</div>'
    );
  }

  window.VideoDeliveryHtml = { pageHtml };
})();
