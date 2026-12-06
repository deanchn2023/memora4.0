/**
 * 步骤 4：分镜脚本
 *
 * 分镜卡片编辑、增删/排序、单镜重写与全量重生成；确认后进入制作计划。
 */
(function () {
  'use strict';

  const SH = window.VideoScriptSceneHtml;

  let mainEl = null;
  let project = null;
  let ctx = null;
  let busy = false;
  let regenBusyId = '';
  let saveTimer = null;
  const autoTried = new Set();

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

  function storyboard() {
    return (project && project.storyboard) || null;
  }

  function scenes() {
    const sb = storyboard();
    return sb && Array.isArray(sb.scenes) ? sb.scenes : [];
  }

  /** 纯函数：总时长（供保存与冒烟测试复用） */
  function computeTotal(list) {
    return (Array.isArray(list) ? list : []).reduce(
      (sum, scene) => sum + Math.max(0, Number(scene && scene.durationSec) || 0),
      0
    );
  }

  /** 纯函数：是否缺少旁白（含空分镜） */
  function hasEmptyNarration(sb) {
    const list = sb && Array.isArray(sb.scenes) ? sb.scenes : [];
    if (!list.length) return true;
    return list.some((scene) => !String((scene && scene.narration) || '').trim());
  }

  function targetDuration() {
    const direct = Number(project.targetDuration || (project.brief && project.brief.targetDuration)) || 0;
    if (direct > 0) return direct;
    const answers = (project.intake && project.intake.answers) || {};
    const platform = String(answers.platform || '');
    const minutes = platform.match(/(\d+)\s*分钟/);
    if (minutes) return Number(minutes[1]) * 60;
    const seconds = platform.match(/(\d+)\s*秒/);
    if (seconds) return Number(seconds[1]);
    return 0;
  }

  function deviation(total) {
    const target = targetDuration();
    if (!target || !total) return 0;
    return Math.round((Math.abs(total - target) / target) * 100);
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

  function pageHtml() {
    const list = scenes();
    const total = computeTotal(list);
    const target = targetDuration();
    const pct = deviation(total);
    const warn = target > 0 && pct > 20;
    const emptyTitle = busy ? t('video.script.generatingFirst') : t('video.script.empty');
    const emptyHint = busy ? t('video.script.generatingHint') : t('video.script.emptyHint');
    const body = list.length
      ? '<div class="vsc-list">' + list.map((scene, index) => SH.sceneHtml(scene, index, list.length)).join('') + '</div>'
      : '<div class="vs-empty"><h3>' + esc(emptyTitle) + '</h3><p>' + esc(emptyHint) + '</p></div>';
    return (
      '<div class="vsc-page vs-step-inner">' +
        '<header class="vs-step-head">' +
          '<span class="vs-eyebrow">' + esc(t('video.step.4')) + '</span>' +
          '<h2 class="vs-step-title">' + esc(t('video.script.title')) + '</h2>' +
          '<p class="vs-step-desc">' + esc(t('video.script.desc')) + '</p></header>' +
        '<div class="vsc-summary"><strong class="vsc-total" data-vsc-total>' +
          esc(t('video.script.total', { total, n: list.length })) + '</strong>' +
          (target ? '<span class="vs-tag">' + esc(t('video.script.target', { n: target })) + '</span>' : '') +
        '</div>' +
        '<div class="vs-alert vs-alert-warn" data-vsc-warn' + (warn ? '' : ' hidden') + '>' +
          esc(t('video.script.deviation', { pct })) + '</div>' +
        body +
        '<div class="vs-alert vs-alert-error" data-vsc-error hidden></div>' +
        '<footer class="vs-step-foot vsc-foot">' +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vsc-add' +
            (busy ? ' disabled' : '') + '>＋ ' + esc(t('video.script.addScene')) + '</button>' +
          '<span class="vsc-foot-spacer"></span>' +
          '<button type="button" class="vs-btn ' + (list.length ? 'vs-btn-ghost' : 'vs-btn-primary') +
            '" data-vsc-regen-all' + (busy ? ' disabled' : '') + '>' +
            esc(t(list.length ? 'video.script.regenerateAll' : 'video.script.generate')) + '</button>' +
          '<button type="button" class="vs-btn vs-btn-primary" data-vsc-confirm' +
            (list.length && !busy ? '' : ' disabled') + '>' + esc(t('video.script.confirm')) + '</button>' +
        '</footer>' +
      '</div>'
    );
  }

  function paint() {
    if (!mainEl || !project || !ctx) return;
    mainEl.innerHTML = pageHtml();
    bind();
  }

  function showError(message) {
    const box = mainEl && mainEl.querySelector('[data-vsc-error]');
    if (box) { box.textContent = message || ''; box.hidden = !message; }
  }

  function paintSummary() {
    if (!mainEl) return;
    const total = computeTotal(scenes());
    const totalEl = mainEl.querySelector('[data-vsc-total]');
    if (totalEl) totalEl.textContent = t('video.script.total', { total, n: scenes().length });
    const warn = mainEl.querySelector('[data-vsc-warn]');
    if (!warn) return;
    const pct = deviation(total);
    const show = targetDuration() > 0 && pct > 20;
    warn.hidden = !show;
    if (show) warn.textContent = t('video.script.deviation', { pct });
  }

  function scheduleSave(delay) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; persist(false); }, delay || 500);
  }

  function persist(immediate) {
    const sb = storyboard();
    if (!sb || !ctx) return Promise.resolve();
    if (!Array.isArray(sb.scenes)) sb.scenes = [];
    sb.totalDurationSec = computeTotal(sb.scenes);
    return immediate ? ctx.save({ storyboard: sb }, { immediate: true }) : ctx.save({ storyboard: sb });
  }

  function applyResult(res) {
    const studio = window.VideoStudio;
    if (res && res.project && studio && typeof studio.applyProject === 'function') {
      studio.applyProject(res);
      return true;
    }
    if (res && res.storyboard) {
      project.storyboard = res.storyboard;
      paint();
      return true;
    }
    return false;
  }

  function onField(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vsc-field')) return;
    const index = Number(input.getAttribute('data-vsc-index'));
    const field = input.getAttribute('data-vsc-field');
    const scene = scenes()[index];
    if (!scene) return;
    if (field === 'durationSec') {
      scene.durationSec = Math.max(1, Math.round(Number(input.value) || 1));
    } else if (field === 'title' || field === 'narration' || field === 'visual' || field === 'type') {
      scene[field] = String(input.value || '');
    } else {
      return;
    }
    const sb = storyboard();
    if (sb) sb.totalDurationSec = computeTotal(sb.scenes);
    paintSummary();
    scheduleSave(500);
  }

  async function onFieldBlur(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vsc-field')) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    await persist(true);
  }

  function nextSceneId(list) {
    let max = 0;
    (Array.isArray(list) ? list : []).forEach((scene) => {
      const match = String((scene && scene.id) || '').match(/(\d+)$/);
      if (match) max = Math.max(max, Number(match[1]) || 0);
    });
    return 's' + (max + 1);
  }

  async function addScene() {
    if (busy) return;
    const sb = storyboard() || (project.storyboard = { scenes: [] });
    if (!Array.isArray(sb.scenes)) sb.scenes = [];
    ctx.setBusy(true);
    sb.scenes.push({
      id: nextSceneId(sb.scenes), title: t('video.script.defaultSceneTitle'),
      durationSec: 5, narration: '', visual: '', type: SH.TYPES[0].value
    });
    await persist(true);
    ctx.setBusy(false);
    paint();
  }

  async function deleteScene(index) {
    if (busy) return;
    const list = scenes();
    if (list.length <= 1) { ctx.toast(t('video.script.keepOne'), 'info'); return; }
    ctx.setBusy(true);
    list.splice(index, 1);
    await persist(true);
    ctx.setBusy(false);
    paint();
  }

  async function moveScene(index, delta) {
    if (busy) return;
    const list = scenes();
    const to = index + delta;
    if (to < 0 || to >= list.length) return;
    ctx.setBusy(true);
    const item = list[index];
    list[index] = list[to];
    list[to] = item;
    await persist(true);
    ctx.setBusy(false);
    paint();
  }

  function toggleRegen(index) {
    const panel = mainEl && mainEl.querySelector('[data-vsc-regen-panel="' + index + '"]');
    if (!panel) return;
    const open = panel.hidden;
    mainEl.querySelectorAll('[data-vsc-regen-panel]').forEach((el) => { el.hidden = true; });
    panel.hidden = !open;
    const input = open ? panel.querySelector('[data-vsc-note]') : null;
    if (input) input.focus();
  }

  async function regenerateScene(index, btn) {
    if (busy || regenBusyId) return;
    const apiRef = api();
    const scene = scenes()[index];
    if (!apiRef || typeof apiRef.regenerateScene !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    if (!scene) return;
    const panel = mainEl.querySelector('[data-vsc-regen-panel="' + index + '"]');
    const noteInput = panel && panel.querySelector('[data-vsc-note]');
    const note = noteInput ? String(noteInput.value || '').trim() : '';
    regenBusyId = String(scene.id || '');
    busy = true;
    showError('');
    const restore = setBusyButton(btn, t('video.script.regenerating'));
    ctx.setBusy(true);
    try {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const saveRes = await persist(true);
      if (saveRes && saveRes.ok === false) {
        showError(errorText(saveRes, 'video.common.saveFailed'));
        return;
      }
      const res = await apiRef.regenerateScene(project.id, scene.id, note);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.script.error'));
        return;
      }
      if (!applyResult(res)) showError(t('video.script.error'));
    } finally {
      regenBusyId = '';
      busy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  /** 生成/重生成整条分镜；auto=true 时由进入步骤自动触发，不弹确认 */
  async function generateStoryboard(btn, auto) {
    if (busy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.generateStoryboard !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    const empty = !scenes().length;
    if (!auto && !empty && !window.confirm(t('video.script.regenerateAllConfirm'))) return;
    busy = true;
    showError('');
    const restore = empty ? null : setBusyButton(btn, t('video.script.regenerating'));
    if (empty) paint();
    ctx.setBusy(true);
    let failure = '';
    try {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await persist(true);
      const res = await apiRef.generateStoryboard(project.id);
      if (!res || !res.ok) {
        failure = errorText(res, 'video.script.error');
        return;
      }
      if (!applyResult(res)) failure = t('video.script.error');
    } catch (_) {
      failure = t('video.script.error');
    } finally {
      busy = false;
      ctx.setBusy(false);
      if (restore) restore();
      if (empty) paint();
      if (failure) showError(failure);
    }
  }

  /** 进入分镜步骤时若还没有分镜，自动生成一次；失败后由底部按钮手动重试 */
  function maybeAutoGenerate() {
    if (!project || busy || scenes().length || autoTried.has(project.id)) return;
    autoTried.add(project.id);
    generateStoryboard(null, true);
  }

  async function confirmStoryboard(btn) {
    if (busy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.confirmStoryboard !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    const sb = storyboard();
    if (!sb || !scenes().length) {
      ctx.toast(t('video.script.needStoryboard'), 'error');
      return;
    }
    if (hasEmptyNarration(sb)) {
      ctx.toast(t('video.script.needNarration'), 'error');
      return;
    }
    busy = true;
    showError('');
    const restore = setBusyButton(btn, t('video.script.confirming'));
    ctx.setBusy(true);
    try {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const saveRes = await persist(true);
      if (saveRes && saveRes.ok === false) {
        showError(errorText(saveRes, 'video.common.saveFailed'));
        return;
      }
      const res = await apiRef.confirmStoryboard(project.id);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.script.error'));
        return;
      }
      applyResult(res);
      await ctx.goStep(5);
    } finally {
      busy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  function bind() {
    if (!mainEl || mainEl.dataset.vscBound === '1') return;
    mainEl.dataset.vscBound = '1';
    mainEl.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      const add = target.closest('[data-vsc-add]');
      if (add) { addScene(); return; }
      const del = target.closest('[data-vsc-del]');
      if (del && !del.disabled) { deleteScene(Number(del.getAttribute('data-vsc-del'))); return; }
      const up = target.closest('[data-vsc-up]');
      if (up && !up.disabled) { moveScene(Number(up.getAttribute('data-vsc-up')), -1); return; }
      const down = target.closest('[data-vsc-down]');
      if (down && !down.disabled) { moveScene(Number(down.getAttribute('data-vsc-down')), 1); return; }
      const toggle = target.closest('[data-vsc-regen-toggle]');
      if (toggle) { toggleRegen(Number(toggle.getAttribute('data-vsc-regen-toggle'))); return; }
      const cancel = target.closest('[data-vsc-regen-cancel]');
      if (cancel) { const panel = cancel.closest('[data-vsc-regen-panel]'); if (panel) panel.hidden = true; return; }
      const regen = target.closest('[data-vsc-regen-confirm]');
      if (regen && !regen.disabled) { regenerateScene(Number(regen.getAttribute('data-vsc-regen-confirm')), regen); return; }
      const all = target.closest('[data-vsc-regen-all]');
      if (all && !all.disabled) { generateStoryboard(all, false); return; }
      const ok = target.closest('[data-vsc-confirm]');
      if (ok && !ok.disabled) confirmStoryboard(ok);
    });
    mainEl.addEventListener('input', onField);
    mainEl.addEventListener('change', onField);
    mainEl.addEventListener('focusout', onFieldBlur);
  }

  function render(main, currentProject, context) {
    mainEl = main; project = currentProject; ctx = context;
    if (!mainEl || !project || !ctx) return;
    mainEl.innerHTML = pageHtml();
    bind();
    maybeAutoGenerate();
  }
  window.VideoScript = { render, computeTotal, hasEmptyNarration };
})();
