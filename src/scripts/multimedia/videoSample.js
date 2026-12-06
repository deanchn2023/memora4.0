/**
 * 步骤 3：小样确认
 *
 * 编辑脚本小样字段；15 秒进度条仅做方向预览（纯 UI），确认后进入分镜。
 */
(function () {
  'use strict';

  const PREVIEW_SECONDS = 15;
  const TICK_MS = 100;

  let mainEl = null;
  let project = null;
  let ctx = null;
  let busy = false;
  let saveTimer = null;
  let previewTimer = null;
  let previewElapsed = 0;

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hasText(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function api() {
    return window.VideoApi || null;
  }

  function errorText(res, fallbackKey) {
    const msg = res && res.error && res.error.message;
    if (msg) return String(msg);
    const code = res && res.error && res.error.code;
    if (code) {
      const key = 'video.err.' + code;
      const text = t(key);
      if (text !== key) return text;
    }
    return t(fallbackKey || 'video.err.FAILED');
  }

  function sample() {
    return (project && project.sample) || null;
  }

  function scene() {
    const s = sample();
    if (!s) return {};
    if (!s.scene || typeof s.scene !== 'object') s.scene = {};
    return s.scene;
  }

  function previewTime(seconds) {
    const sec = Math.max(0, Math.min(PREVIEW_SECONDS, Math.round(seconds)));
    return '00:' + String(sec).padStart(2, '0');
  }

  function setBusyButton(btn, text) {
    if (!btn) return function () {};
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = text;
    return function () {
      btn.disabled = false;
      btn.textContent = label;
    };
  }

  function fieldHtml(labelKey, control) {
    return '<label class="vs-field"><span class="vs-field-label">' + esc(t(labelKey)) + '</span>' + control + '</label>';
  }

  function editorHtml() {
    const s = sample();
    const sc = scene();
    const title = '<input class="vs-input" type="text" data-vsp-field="title" value="' + esc(s.title || '') +
      '" placeholder="' + esc(t('video.sample.titlePlaceholder')) + '" autocomplete="off" spellcheck="false">';
    const hook = '<textarea class="vs-textarea" rows="2" data-vsp-field="hook" spellcheck="false" placeholder="' +
      esc(t('video.sample.hookPlaceholder')) + '">' + esc(s.hook || '') + '</textarea>';
    const sceneTitle = '<input class="vs-input" type="text" data-vsp-scene="title" value="' + esc(sc.title || '') +
      '" placeholder="' + esc(t('video.sample.sceneTitlePlaceholder')) + '" autocomplete="off" spellcheck="false">';
    const duration = '<input class="vs-input" type="number" min="1" step="1" data-vsp-scene="durationSec" value="' +
      esc(Number(sc.durationSec) || 15) + '">';
    const narration = '<textarea class="vs-textarea" rows="3" data-vsp-scene="narration" spellcheck="false" placeholder="' +
      esc(t('video.sample.narrationPlaceholder')) + '">' + esc(sc.narration || '') + '</textarea>';
    const visual = '<textarea class="vs-textarea" rows="2" data-vsp-scene="visual" spellcheck="false" placeholder="' +
      esc(t('video.sample.visualPlaceholder')) + '">' + esc(sc.visual || '') + '</textarea>';
    const notes = '<textarea class="vs-textarea" rows="2" data-vsp-field="notes" spellcheck="false" placeholder="' +
      esc(t('video.sample.notesPlaceholder')) + '">' + esc(s.notes || '') + '</textarea>';
    return (
      '<div class="vsp-editor">' +
        fieldHtml('video.sample.field.title', title) +
        fieldHtml('video.sample.field.hook', hook) +
        '<div class="vsp-row">' +
          '<label class="vs-field vs-field-grow"><span class="vs-field-label">' +
            esc(t('video.sample.field.sceneTitle')) + '</span>' + sceneTitle + '</label>' +
          '<label class="vs-field vs-field-duration"><span class="vs-field-label">' +
            esc(t('video.sample.field.duration')) + '</span>' + duration + '</label>' +
        '</div>' +
        fieldHtml('video.sample.field.narration', narration) +
        fieldHtml('video.sample.field.visual', visual) +
        fieldHtml('video.sample.field.notes', notes) +
      '</div>'
    );
  }

  function previewHtml() {
    const s = sample();
    const sc = scene();
    return (
      '<div class="vsp-preview"><div class="vsp-screen">' +
        '<span class="vsp-screen-badge">' + esc(t('video.sample.badge')) + '</span>' +
        '<div class="vsp-screen-body">' +
          '<div class="vsp-screen-title">' + esc(s.title || t('video.untitled')) + '</div>' +
          '<p class="vsp-screen-hook">' + esc(s.hook || '') + '</p>' +
          (hasText(sc.title) ? '<p class="vsp-screen-scene">' + esc(sc.title) + '</p>' : '') +
        '</div>' +
        '<button type="button" class="vsp-play" data-vsp-play>' + esc(t('video.sample.preview')) + '</button>' +
      '</div>' +
      '<div class="vsp-bar"><div class="vsp-track"><span data-vsp-fill style="width:0%"></span></div>' +
        '<div class="vsp-time"><span>' + esc(t('video.sample.previewHint')) + '</span>' +
        '<span data-vsp-time>' + previewTime(0) + ' / ' + previewTime(PREVIEW_SECONDS) + '</span></div>' +
      '</div></div>'
    );
  }

  function pageHtml() {
    const s = sample();
    const body = s
      ? '<div class="vsp-grid">' + previewHtml() + editorHtml() + '</div>'
      : '<div class="vs-empty"><h3>' + esc(t('video.sample.empty')) + '</h3><p>' +
        esc(t('video.sample.emptyHint')) + '</p></div>';
    return (
      '<div class="vsp-page vs-step-inner">' +
        '<header class="vs-step-head">' +
          '<span class="vs-eyebrow">' + esc(t('video.step.3')) + '</span>' +
          '<h2 class="vs-step-title">' + esc(t('video.sample.title')) + '</h2>' +
          '<p class="vs-step-desc">' + esc(t('video.sample.desc')) + '</p></header>' +
        '<p class="vs-note vs-note-warn">' + esc(t('video.sample.warning')) + '</p>' +
        '<div class="vs-alert vs-alert-error" data-vsp-error hidden></div>' +
        body +
        '<footer class="vs-step-foot">' +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vsp-regen' +
            (busy ? ' disabled' : '') + '>' + esc(t('video.sample.regenerate')) + '</button>' +
          '<button type="button" class="vs-btn vs-btn-primary" data-vsp-confirm' +
            (s && !busy ? '' : ' disabled') + '>' + esc(t('video.sample.confirm')) + '</button>' +
        '</footer>' +
      '</div>'
    );
  }

  function showError(message) {
    const box = mainEl && mainEl.querySelector('[data-vsp-error]');
    if (!box) return;
    box.textContent = message || '';
    box.hidden = !message;
  }

  function paintPreview() {
    if (!mainEl) return;
    const fill = mainEl.querySelector('[data-vsp-fill]');
    const time = mainEl.querySelector('[data-vsp-time]');
    const btn = mainEl.querySelector('[data-vsp-play]');
    const pct = Math.min(100, Math.round((previewElapsed / PREVIEW_SECONDS) * 100));
    if (fill) fill.style.width = pct + '%';
    if (time) {
      time.textContent = previewTime(previewElapsed) + ' / ' + previewTime(PREVIEW_SECONDS);
    }
    if (btn) {
      btn.textContent = previewTimer
        ? t('video.sample.stop')
        : t('video.sample.preview');
    }
  }

  function stopPreview(reset) {
    if (previewTimer) { clearInterval(previewTimer); previewTimer = null; }
    if (reset) previewElapsed = 0;
    paintPreview();
  }

  function startPreview() {
    if (previewTimer) { stopPreview(false); return; }
    previewElapsed = 0;
    paintPreview();
    previewTimer = setInterval(() => {
      previewElapsed += TICK_MS / 1000;
      if (previewElapsed >= PREVIEW_SECONDS) {
        previewElapsed = PREVIEW_SECONDS;
        stopPreview(false);
        return;
      }
      paintPreview();
    }, TICK_MS);
  }

  function scheduleSave(delay) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (ctx && project && project.sample) ctx.save({ sample: project.sample });
    }, delay || 600);
  }

  function onField(e) {
    const input = e.target;
    if (!input || !input.hasAttribute) return;
    const s = sample();
    if (!s) return;
    const field = input.getAttribute('data-vsp-field');
    const sceneField = input.getAttribute('data-vsp-scene');
    if (field === 'title' || field === 'hook' || field === 'notes') {
      s[field] = String(input.value || '');
    } else if (sceneField === 'title' || sceneField === 'narration' || sceneField === 'visual') {
      scene()[sceneField] = String(input.value || '');
    } else if (sceneField === 'durationSec') {
      scene().durationSec = Math.max(1, Math.round(Number(input.value) || 1));
    } else {
      return;
    }
    scheduleSave(600);
  }

  async function onFieldBlur(e) {
    const input = e.target;
    if (!input || !input.hasAttribute) return;
    if (!input.hasAttribute('data-vsp-field') && !input.hasAttribute('data-vsp-scene')) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (ctx && project && project.sample) await ctx.save({ sample: project.sample }, { immediate: true });
  }

  async function regenerate(btn) {
    if (busy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.generateSample !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    const conceptId = project.selectedConceptId || (sample() && sample().conceptId) || '';
    if (!conceptId) {
      ctx.toast(t('video.concepts.none'), 'error');
      return;
    }
    busy = true;
    showError('');
    const restore = setBusyButton(btn, t('video.sample.regenerating'));
    ctx.setBusy(true);
    try {
      await ctx.save({ sample: project.sample }, { immediate: true });
      const res = await apiRef.generateSample(project.id, conceptId);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.sample.error'));
        return;
      }
      if (window.VideoStudio && typeof window.VideoStudio.applyProject === 'function') {
        window.VideoStudio.applyProject(res);
      }
    } finally {
      busy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  async function confirm(btn) {
    if (busy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.confirmSample !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    if (!sample()) {
      ctx.toast(t('video.sample.empty'), 'error');
      return;
    }
    busy = true;
    showError('');
    const restore = setBusyButton(btn, t('video.sample.confirming'));
    ctx.setBusy(true);
    try {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await ctx.save({ sample: project.sample }, { immediate: true });
      const res = await apiRef.confirmSample(project.id);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.sample.error'));
        return;
      }
      if (window.VideoStudio && typeof window.VideoStudio.applyProject === 'function') {
        window.VideoStudio.applyProject(res);
      }
      await ctx.goStep(4);
    } finally {
      busy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  function bind() {
    if (!mainEl || mainEl.dataset.vspBound === '1') return;
    mainEl.dataset.vspBound = '1';
    mainEl.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      const play = target.closest('[data-vsp-play]');
      if (play) {
        startPreview();
        return;
      }
      const regen = target.closest('[data-vsp-regen]');
      if (regen) {
        regenerate(regen);
        return;
      }
      const ok = target.closest('[data-vsp-confirm]');
      if (ok && !ok.disabled) confirm(ok);
    });
    mainEl.addEventListener('input', onField);
    mainEl.addEventListener('focusout', onFieldBlur);
  }

  function render(main, currentProject, context) {
    mainEl = main;
    project = currentProject;
    ctx = context;
    if (!mainEl || !project || !ctx) return;
    if (previewTimer) stopPreview(true);
    mainEl.innerHTML = pageHtml();
    bind();
  }

  window.VideoSample = { render };
})();
