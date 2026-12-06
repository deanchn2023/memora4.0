/**
 * 步骤 5：制作计划 HTML 模板（无状态，输入 project + 局部 UI 状态）
 */
(function () {
  'use strict';

  const M = window.VideoProductionModel;
  const t = M.t;
  const esc = M.esc;

  function metricHtml(labelKey, value) {
    return '<div class="vp-metric"><span class="vp-metric-label">' + esc(t(labelKey)) + '</span>' +
      '<strong class="vp-metric-value">' + esc(value) + '</strong></div>';
  }

  function copyRowHtml(label, value) {
    if (!M.hasText(value)) return '';
    return '<div class="vp-copy-row"><span class="vp-copy-label">' + esc(label) + '</span>' +
      '<code class="vp-copy-value">' + esc(value) + '</code>' +
      '<button type="button" class="vs-icon-btn vp-copy-btn" data-vp-copy="' + esc(value) + '">' +
        esc(t('video.production.btn.copy')) + '</button></div>';
  }

  function startBtnHtml(project, state) {
    const needConfirm = M.canStartHere(project, state.newVersion) && !M.optionsConfirmed(project);
    const blocked = needConfirm || !M.keyConfigured();
    return '<button type="button" class="vs-btn vs-btn-primary" data-vp-start' +
      (blocked ? ' disabled' : '') + '>' +
      esc(t(needConfirm ? 'video.production.btn.startBlocked' : 'video.production.btn.start')) + '</button>';
  }

  function actionsHtml(project, state) {
    const status = M.statusOf(project);
    const session = M.sessionOf(project);
    if (status === 'completed') {
      if (M.outputsOf(project).length) {
        return '<button type="button" class="vs-btn vs-btn-primary" data-vp-enter-delivery>' +
          esc(t('video.production.btn.previewDeliver')) + '</button>' +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vp-enter-qa>' +
          esc(t('video.production.btn.enterQa')) + '</button>';
      }
      // 成片已生成但本地结果尚未同步：提供刷新入口，避免误点“开始制作”
      return '<button type="button" class="vs-btn vs-btn-primary" data-vp-refresh>' +
        esc(t('video.production.btn.refreshResult')) + '</button>';
    }
    if (status === 'creating') {
      return '<button type="button" class="vs-btn vs-btn-primary" disabled>' +
        esc(t('video.production.btn.creating')) + '</button>';
    }
    if (status === 'create_unknown') {
      return '<button type="button" class="vs-btn vs-btn-primary" data-vp-retry>' +
        esc(t('video.production.btn.retry')) + '</button>';
    }
    if (status === 'running' || status === 'idle' || status === 'needs_attention') {
      return M.isTracking(session)
        ? '<button type="button" class="vs-btn vs-btn-ghost" data-vp-stop>' +
          esc(t('video.production.btn.stop')) + '</button>'
        : '<button type="button" class="vs-btn vs-btn-primary" data-vp-resume>' +
          esc(t('video.production.btn.resume')) + '</button>';
    }
    if (status === 'timeout') {
      return '<button type="button" class="vs-btn vs-btn-primary" data-vp-resume>' +
        esc(t('video.production.btn.resume')) + '</button>';
    }
    if (status === 'failed' && M.hasSession(project) && !state.newVersion) {
      return '<button type="button" class="vs-btn vs-btn-ghost" data-vp-new-version>' +
        esc(t('video.production.btn.newVersion')) + '</button>';
    }
    return startBtnHtml(project, state);
  }

  function ratioSelectHtml(options) {
    const known = M.RATIO_PRESETS.some((item) => item.ratio === options.ratio);
    const rows = M.RATIO_PRESETS.map((item) => {
      const key = 'video.production.options.preset.' + item.ratio.replace(':', 'x');
      return '<option value="' + esc(item.ratio) + '"' +
        (item.ratio === options.ratio ? ' selected' : '') + '>' +
        esc(t(key)) +
        (item.recommended ? ' · ' + esc(t('video.production.options.pcRecommended')) : '') +
        '</option>';
    }).join('');
    const custom = '<option value="custom"' + (known ? '' : ' selected') + '>' +
      esc(t('video.production.options.custom')) +
      (known ? '' : ' · ' + esc(options.ratio)) + '</option>';
    return '<select class="vs-select vpo-select" data-vpo-ratio>' + rows + custom + '</select>';
  }

  /** 当前画幅的常用分辨率选项；width/height 不匹配任何预设时选中“自定义尺寸” */
  function resolutionOptionsHtml(ratio, width, height) {
    const list = M.resolutionsOf(ratio);
    const known = list.some((item) => item.width === width && item.height === height);
    const rows = list.map((item) => (
      '<option value="' + item.width + 'x' + item.height + '"' +
      (item.width === width && item.height === height ? ' selected' : '') + '>' +
      item.width + '×' + item.height + ' · ' + esc(item.tag) +
      (item.recommended ? ' · ' + esc(t('video.production.options.recommended')) : '') +
      '</option>'
    )).join('');
    return rows + '<option value="custom"' + (known ? '' : ' selected') + '>' +
      esc(t('video.production.options.resolutionCustom')) +
      (known ? '' : ' · ' + width + '×' + height) + '</option>';
  }

  function engineSelectHtml(options) {
    const rows = M.ENGINES.map((value) => (
      '<option value="' + value + '"' + (options.engine === value ? ' selected' : '') + '>' +
      esc(t(value === 'seedance'
        ? 'video.production.options.engine.seedance'
        : 'video.production.options.engine.code2video')) +
      (value === 'code2video' ? ' · ' + esc(t('video.production.options.engine.default')) : '') +
      '</option>'
    )).join('');
    return '<select class="vs-select vpo-select" data-vpo-engine>' + rows + '</select>';
  }

  function modelSelectHtml(options) {
    const rows = M.SEEDANCE_MODELS.map((item) => (
      '<option value="' + item.value + '"' + (options.seedanceModel === item.value ? ' selected' : '') + '>' +
      esc(t(item.labelKey)) + ' · ' +
      esc(t(item.maxResolution === '4k'
        ? 'video.production.options.model.max4k'
        : 'video.production.options.model.max1080')) +
      '</option>'
    )).join('');
    return '<select class="vs-select vpo-select" data-vpo-model>' + rows + '</select>';
  }

  function optionsPanelHtml(project, state) {
    const options = M.optionsOf(project);
    const confirmed = M.optionsConfirmed(project);
    const editable = M.canStartHere(project, state.newVersion);
    const warning = editable && !confirmed
      ? '<div class="vs-alert vs-alert-warn vpo-warning">' +
        '<strong>' + esc(t('video.production.options.warningTitle')) + '</strong>' +
        '<p>' + esc(t('video.production.options.warning', {
          ratio: options.ratio, w: options.width, h: options.height
        })) + '</p></div>'
      : '';
    const form = editable
      ? '<div class="vpo-form">' +
          '<div class="vpo-grid vpo-grid-engine">' +
            '<label class="vs-field"><span class="vs-field-label">' +
              esc(t('video.production.options.engine')) + '</span>' +
              engineSelectHtml(options) + '</label>' +
            '<label class="vs-field vpo-model-field"' +
              (options.engine === 'seedance' ? '' : ' hidden') + '>' +
              '<span class="vs-field-label">' +
              esc(t('video.production.options.model')) + '</span>' +
              modelSelectHtml(options) + '</label>' +
          '</div>' +
          '<p class="vs-footnote vpo-engine-hint" data-vpo-engine-hint>' +
            esc(M.engineHint(options)) + '</p>' +
          '<div class="vpo-grid">' +
            '<label class="vs-field"><span class="vs-field-label">' +
              esc(t('video.production.options.ratio')) + '</span>' +
              ratioSelectHtml(options) + '</label>' +
            '<label class="vs-field"><span class="vs-field-label">' +
              esc(t('video.production.options.resolution')) + '</span>' +
              '<span class="vpo-res-stack">' +
                '<select class="vs-select vpo-select vpo-res-select" data-vpo-res>' +
                  resolutionOptionsHtml(options.ratio, options.width, options.height) +
                '</select>' +
                '<span class="vpo-size">' +
                  '<input class="vs-input vpo-num" type="number" min="360" max="3840" step="2" ' +
                    'data-vpo-width value="' + options.width + '" aria-label="width">' +
                  '<span class="vpo-times">×</span>' +
                  '<input class="vs-input vpo-num" type="number" min="360" max="3840" step="2" ' +
                    'data-vpo-height value="' + options.height + '" aria-label="height">' +
                  '<span class="vpo-unit">px</span>' +
                '</span>' +
              '</span></label>' +
          '</div>' +
          '<p class="vs-footnote vpo-res-hint">' +
            esc(t('video.production.options.resolutionHint')) + '</p>' +
          '<div class="vpo-toggles">' +
            '<label class="vpo-toggle"><input type="checkbox" data-vpo-voiceover' +
              (options.voiceover ? ' checked' : '') + '><span>' +
              esc(t('video.production.options.voiceover')) + '</span>' +
              '<small>' + esc(t('video.production.options.voiceoverHint')) + '</small></label>' +
            '<label class="vpo-toggle"><input type="checkbox" data-vpo-subtitles' +
              (options.subtitles ? ' checked' : '') + '><span>' +
              esc(t('video.production.options.subtitles')) + '</span></label>' +
            '<label class="vpo-toggle"><input type="checkbox" data-vpo-music' +
              (options.music ? ' checked' : '') + '><span>' +
              esc(t('video.production.options.music')) + '</span></label>' +
          '</div>' +
          '<div class="vpo-actions">' +
            '<button type="button" class="vs-btn vs-btn-primary vs-btn-sm" data-vpo-save>' +
              esc(t(confirmed ? 'video.production.options.save' : 'video.production.options.confirm')) +
            '</button>' +
            (confirmed ? '' :
              '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vpo-default>' +
              esc(t('video.production.options.useDefault')) + '</button>') +
          '</div>' +
        '</div>'
      : '<p class="vpo-locked">' + esc(t('video.production.options.locked')) + '</p>';
    const badgeKey = confirmed ? 'video.production.options.confirmed' : 'video.production.options.unconfirmed';
    return (
      '<section class="vs-panel vpo-panel' + (confirmed ? '' : ' is-unconfirmed') + '" data-vpo-panel>' +
        '<div class="vs-panel-head">' +
          '<h3>' + esc(t('video.production.options.title')) + '</h3>' +
          '<span class="vs-tag' + (confirmed ? ' vs-tag-ok' : ' vs-tag-warn') + '">' +
            esc(t(badgeKey)) + '</span>' +
        '</div>' +
        '<div class="vpo-highlight">' +
          '<div class="vpo-resolution">' +
            '<span class="vpo-resolution-label">' + esc(t('video.production.options.resolution')) + '</span>' +
            '<strong data-vpo-resolution>' + esc(M.resolutionText(project)) + '</strong>' +
            '<span class="vpo-ratio-label" data-vpo-ratio-label>' + esc(options.ratio) + '</span>' +
          '</div>' +
          '<div class="vpo-flags">' +
            '<span data-vpo-engine-label>' + esc(M.engineLabel(options)) + '</span>' +
            '<span>' + esc(t('video.production.options.voiceover')) + ' · ' +
              esc(M.onOff(options.voiceover)) + '</span>' +
            '<span>' + esc(t('video.production.options.subtitles')) + ' · ' +
              esc(M.onOff(options.subtitles)) + '</span>' +
            '<span>' + esc(t('video.production.options.music')) + ' · ' +
              esc(M.onOff(options.music)) + '</span>' +
          '</div>' +
        '</div>' +
        warning +
        form +
      '</section>'
    );
  }

  function statusCardHtml(project, state) {
    const status = M.statusOf(project);
    const active = status === 'running' || status === 'creating';
    const target = M.targetDuration(project);
    const materials = M.materialList(project);
    const guide = M.canStartHere(project, state.newVersion) && !M.keyConfigured()
      ? '<div class="vp-key-guide"><span>' + esc(t('video.production.keyGuide')) + '</span>' +
        '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vp-settings>' +
          esc(t('video.production.btn.settings')) + '</button></div>' +
        '<p class="vs-footnote">' + esc(t('video.production.keyGuideHint')) + '</p>'
      : '';
    return (
      '<section class="vp-status vp-tone-' + (M.TONES[status] || 'muted') + (active ? ' is-active' : '') + '">' +
        '<div class="vp-status-head">' +
          '<span class="vs-badge vs-badge-' + (M.TONES[status] || 'muted') + '">' +
            esc(window.VideoI18n ? window.VideoI18n.statusLabel(status) : status) + '</span>' +
          (active ? '<span class="vp-pulse" aria-hidden="true"></span>' : '') +
          '<p class="vp-status-desc">' + esc(M.statusDesc(status)) + '</p>' +
        '</div>' +
        '<div class="vp-metrics">' +
          metricHtml('video.production.metric.target',
            target ? t('video.production.value.target', { n: target }) : t('video.production.metric.none')) +
          metricHtml('video.production.metric.ratio', M.ratioText(project)) +
          metricHtml('video.production.metric.shots',
            t('video.production.value.shots', { n: M.scenesOf(project).length })) +
          metricHtml('video.production.metric.materials',
            t('video.production.value.materials', { n: materials.length })) +
        '</div>' +
        '<div class="vp-actions">' + actionsHtml(project, state) + '</div>' +
        (state.newVersion && status === 'failed'
          ? '<p class="vs-footnote">' + esc(t('video.production.newVersionHint')) + '</p>' : '') +
        guide +
        '<p class="vp-cost">' + esc(t('video.production.costNote')) + '</p>' +
        '<div class="vs-alert vs-alert-error" data-vp-action-error' +
          (state.actionError ? '' : ' hidden') + '>' + esc(state.actionError) + '</div>' +
      '</section>'
    );
  }

  function planHtml(project) {
    const scenes = M.scenesOf(project);
    const materials = M.materialList(project);
    const revision = String((project && project.brief && project.brief.revisionNote) || '').trim();
    const sceneRows = scenes.slice(0, 8).map((scene, index) => (
      '<li class="vp-plan-item">' +
        '<span class="vp-plan-index">' + String(index + 1).padStart(2, '0') + '</span>' +
        '<span class="vp-plan-name">' +
          esc(scene && scene.title ? scene.title : t('video.script.sceneNo', { n: index + 1 })) + '</span>' +
        '<span class="vp-plan-meta">' + esc(t('video.production.plan.sceneMeta', {
          s: Math.max(0, Number(scene && scene.durationSec) || 0)
        })) + '</span>' +
      '</li>'
    )).join('');
    const materialRows = materials.slice(0, 5).map((name) =>
      '<li class="vp-material">' + esc(name) + '</li>').join('');
    const more = materials.length > 5
      ? '<p class="vs-footnote">' + esc(t('video.production.plan.moreMaterials', { n: materials.length - 5 })) + '</p>'
      : '';
    return (
      '<section class="vs-panel vp-plan">' +
        '<div class="vs-panel-head"><h3>' + esc(t('video.production.plan.title')) + '</h3>' +
          '<span class="vs-counter">' + esc(t('video.production.plan.total', {
            total: M.scenesTotal(project), n: scenes.length
          })) + '</span></div>' +
        (revision
          ? '<div class="vp-revision"><div class="vs-field-label">' +
            esc(t('video.revision.noteTitle')) + '</div>' +
            '<p class="vp-revision-note">' + esc(revision) + '</p></div>'
          : '') +
        (scenes.length
          ? '<ul class="vp-plan-list">' + sceneRows + '</ul>'
          : '<p class="vs-card-empty">' + esc(t('video.production.plan.empty')) + '</p>') +
        '<div class="vs-field-label vp-materials-title">' +
          esc(t('video.production.plan.materials')) + '</div>' +
        (materials.length
          ? '<ul class="vp-materials">' + materialRows + '</ul>' + more
          : '<p class="vs-card-empty">' + esc(t('video.production.plan.noMaterials')) + '</p>') +
        (M.mountsOf(project).length
          ? '<p class="vs-footnote vp-mounts-note">' +
            esc(t('video.production.plan.mounts', { n: M.mountsOf(project).length })) + '</p>'
          : '') +
      '</section>'
    );
  }

  function msgHtml(message) {
    const time = M.fmtTime(message.processedAt);
    const type = String(message.type || '');
    return (
      '<div class="vp-msg">' +
        (time ? '<time class="vp-msg-time">' + esc(time) + '</time>' : '') +
        (type ? '<span class="vp-msg-type">' + esc(type) + '</span>' : '') +
        '<p class="vp-msg-text">' + esc(message.text || '') + '</p>' +
      '</div>'
    );
  }

  function activityStatusText(status) {
    const key = 'video.production.activity.status.' + status;
    const text = t(key);
    return text === key ? String(status || '') : text;
  }

  function activityHtml(item) {
    const status = String(item.status || 'running');
    const time = M.fmtTime(item.startedAt);
    return (
      '<div class="vp-activity is-' + esc(status) + '">' +
        (time ? '<time class="vp-activity-time">' + esc(time) + '</time>' : '') +
        '<span class="vp-activity-name">' + esc(M.activityLabel(item.name)) + '</span>' +
        '<span class="vp-activity-status">' + esc(activityStatusText(status)) + '</span>' +
      '</div>'
    );
  }

  function artifactHint(item) {
    if (item.file) return '';
    if (item.error) return t('video.production.artifacts.failed');
    if (item.skipped === 'too_large') return t('video.production.artifacts.tooLarge');
    if (item.skipped === 'no_url') return t('video.production.artifacts.noUrl');
    return t('video.production.artifacts.pending');
  }

  function artifactHtml(item) {
    const mime = String(item.mimeType || '');
    const src = M.fileUrl(item.file);
    const name = String(item.filename || '');
    const size = M.formatBytes(item.size || item.bytes);
    let body;
    if (src && /^image\//.test(mime)) {
      body = '<img class="vp-artifact-media" src="' + esc(src) + '" loading="lazy" alt="' + esc(name) + '">';
    } else if (src && /^video\//.test(mime)) {
      body = '<video class="vp-artifact-media is-video" controls preload="metadata" playsinline ' +
        'data-vp-artifact-video src="' + esc(src) + '"></video>';
    } else {
      const label = /pdf/.test(mime) ? 'PDF' : (/zip/.test(mime) ? 'ZIP' : 'FILE');
      body = '<div class="vp-artifact-file"><span class="vp-artifact-icon">' + esc(label) + '</span></div>';
    }
    const hint = artifactHint(item);
    return (
      '<figure class="vp-artifact">' +
        body +
        '<figcaption class="vp-artifact-caption">' +
          '<span class="vp-artifact-name" title="' + esc(name) + '">' + esc(name) + '</span>' +
          '<span class="vp-artifact-meta">' + esc(size) + (hint ? ' · ' + esc(hint) : '') + '</span>' +
        '</figcaption>' +
        (item.file
          ? '<button type="button" class="vs-icon-btn vp-artifact-reveal" data-vp-reveal="' +
            esc(item.file) + '">' + esc(t('video.production.artifacts.reveal')) + '</button>'
          : '') +
      '</figure>'
    );
  }

  function progressHtml(project) {
    const session = M.sessionOf(project);
    const rows = [
      copyRowHtml(t('video.production.progress.sessionId'), session && session.id),
      copyRowHtml(t('video.production.progress.clientJobId'), session && session.clientJobId),
      copyRowHtml(t('video.production.progress.requestId'), M.requestIdOf(project))
    ].join('');
    const messages = M.sortedMessages(project);
    const activities = M.activitiesOf(project);
    const artifacts = M.artifactsOf(project);
    return (
      '<section class="vs-panel vp-progress">' +
        '<div class="vs-panel-head">' +
          '<h3>' + esc(t('video.production.progress.title')) + '</h3>' +
          '<span class="vp-session-pill' + (M.isTracking(session) ? ' is-tracking' : '') + '">' +
            esc(M.sessionLabel(session && session.status)) + '</span>' +
          '<span class="vs-counter" data-vp-elapsed>' +
            esc(t('video.production.progress.elapsed', { time: M.elapsedText(project) })) + '</span>' +
        '</div>' +
        (rows ? '<div class="vp-copy-rows">' + rows + '</div>' : '') +
        (artifacts.length
          ? '<div class="vp-artifacts-block"><div class="vp-subhead">' +
            '<span>' + esc(t('video.production.artifacts.title')) + '</span>' +
            '<span class="vs-counter">' + esc(t('video.production.artifacts.count', { n: artifacts.length })) + '</span>' +
            '</div><div class="vp-artifacts">' + artifacts.map(artifactHtml).join('') + '</div></div>'
          : '') +
        (activities.length
          ? '<div class="vp-activities-block"><div class="vp-subhead">' +
            '<span>' + esc(t('video.production.activity.title')) + '</span>' +
            '<span class="vs-counter">' + esc(t('video.production.activity.count', { n: activities.length })) + '</span>' +
            '</div><div class="vp-activities">' + activities.map(activityHtml).join('') + '</div></div>'
          : '') +
        '<div class="vp-timeline" data-vp-timeline>' +
          (messages.length
            ? messages.map(msgHtml).join('')
            : '<div class="vp-empty">' + esc(t('video.production.progress.empty')) + '</div>') +
        '</div>' +
      '</section>'
    );
  }

  function replyHtml(state) {
    const draft = String(state.replyDraft || '');
    return (
      '<section class="vs-panel vp-reply">' +
        '<div class="vs-panel-head"><h3>' + esc(t('video.production.reply.title')) + '</h3>' +
          '<span class="vs-tag">' + esc(t('video.production.state.needs_attention.desc')) + '</span></div>' +
        '<p class="vs-footnote">' + esc(t('video.production.reply.hint')) + '</p>' +
        '<textarea class="vs-textarea vp-reply-input" rows="3" maxlength="4000" data-vp-reply ' +
          'placeholder="' + esc(t('video.production.reply.placeholder')) + '">' + esc(draft) + '</textarea>' +
        '<div class="vp-reply-actions">' +
          '<span class="vs-counter" data-vp-reply-count>' +
            esc(t('video.production.reply.counter', { n: draft.length })) + '</span>' +
          '<button type="button" class="vs-btn vs-btn-primary" data-vp-reply-send' +
            (M.hasText(draft) ? '' : ' disabled') + '>' + esc(t('video.production.btn.reply')) + '</button>' +
        '</div>' +
      '</section>'
    );
  }

  function errorCardHtml(project) {
    const status = M.statusOf(project);
    if (status !== 'failed' && status !== 'create_unknown') return '';
    const err = M.projectError(project) || {};
    const fallback = status === 'create_unknown' ? 'CREATE_UNKNOWN' : 'SESSION_FAILED';
    const code = M.normalizeCode(err.code) || fallback;
    const session = M.sessionOf(project) || {};
    const ids = [
      copyRowHtml(t('video.production.error.sessionId'), String(err.sessionId || session.id || '')),
      copyRowHtml(t('video.production.error.requestId'), M.requestIdOf(project))
    ].join('');
    return (
      '<section class="vp-error-card">' +
        '<h3 class="vp-error-title">' + esc(t('video.production.error.title')) + '</h3>' +
        '<p class="vp-error-text">' + esc(M.errorTextOf(code, err)) + '</p>' +
        (err.code ? '<p class="vp-error-code">' +
          esc(t('video.production.error.code', { code: err.code })) + '</p>' : '') +
        (ids ? '<div class="vp-copy-rows">' + ids + '</div>' : '') +
      '</section>'
    );
  }

  function resultHtml(project) {
    return window.VideoProductionResult ? window.VideoProductionResult.html(project) : '';
  }

  function pageHtml(project, state) {
    return (
      '<div class="vp-page vs-step-inner">' +
        '<header class="vs-step-head">' +
          '<span class="vs-eyebrow">' + esc(t('video.step.5')) + '</span>' +
          '<h2 class="vs-step-title">' + esc(t('video.production.title')) + '</h2>' +
          '<p class="vs-step-desc">' + esc(t('video.production.desc')) + '</p>' +
        '</header>' +
        optionsPanelHtml(project, state) +
        statusCardHtml(project, state) +
        resultHtml(project) +
        errorCardHtml(project) +
        planHtml(project) +
        progressHtml(project) +
        (M.needsReply(project) ? replyHtml(state) : '') +
      '</div>'
    );
  }

  window.VideoProductionHtml = { pageHtml, resolutionOptionsHtml };
})();
