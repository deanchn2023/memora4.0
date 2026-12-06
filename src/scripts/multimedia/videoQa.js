/**
 * 步骤 6：合成质检
 *
 * 8 道质量门按「自动检查 / 人工确认」分组展示；
 * 人工项固定显示「待人工确认」，绝不会被渲染成通过。
 */
(function () {
  'use strict';

  const STATUSES = ['pass', 'warn', 'manual', 'fail'];
  const ICONS = { pass: '✓', warn: '!', manual: '?', fail: '✕' };
  const MANUAL_IDS = { G6: true };
  const JUMP_STEPS = { G1: 1, G2: 2, G3: 4, G4: 4, G5: 4 };

  let mainEl = null;
  let project = null;
  let ctx = null;
  let busy = false;
  let errorMsg = '';
  let lastSig = '';
  let boundWindow = false;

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

  function statusOf() {
    return String((project && project.status) || 'draft');
  }

  function outputsOf() {
    return project && Array.isArray(project.outputs) ? project.outputs : [];
  }

  function qaOf() {
    const qa = project && project.qa;
    return qa && typeof qa === 'object' && !Array.isArray(qa) ? qa : null;
  }

  /** 统一状态：未知状态按 manual 处理；G6/G7 的人工项不得显示为通过 */
  function normalizeGates(qa) {
    const list = qa && Array.isArray(qa.gates) ? qa.gates : [];
    return list.map((item, index) => {
      const id = String((item && item.id) || ('G' + (index + 1))).toUpperCase();
      const raw = String((item && item.status) || '').toLowerCase();
      let status = STATUSES.indexOf(raw) >= 0 ? raw : 'manual';
      if (MANUAL_IDS[id] && status !== 'fail') status = 'manual';
      return {
        id,
        labelKey: String((item && item.labelKey) || ''),
        status,
        detailKey: String((item && item.detailKey) || ''),
        detailParams: item && item.detailParams && typeof item.detailParams === 'object'
          ? item.detailParams
          : null
      };
    });
  }

  function gatesOf() {
    return normalizeGates(qaOf());
  }

  function summaryOf(gates) {
    const summary = { pass: 0, warn: 0, manual: 0, fail: 0 };
    gates.forEach((gate) => { summary[gate.status] += 1; });
    return summary;
  }

  function gateLabel(gate) {
    const key = String(gate.labelKey || '').trim();
    if (key) {
      const text = t(key);
      if (text !== key) return text;
    }
    const fallbackKey = 'video.qa.' + gate.id.toLowerCase();
    const text = t(fallbackKey);
    return text === fallbackKey ? gate.id : text;
  }

  function gateDetail(gate) {
    if (gate.detailKey && window.VideoQaDetailI18n) {
      const text = window.VideoQaDetailI18n.t(gate.detailKey, gate.detailParams);
      if (text) return text;
    }
    return t(gate.status === 'manual' ? 'video.qa.detail.manual' : 'video.qa.detail.auto');
  }

  function fmtDateTime(value) {
    const d = new Date(String(value || ''));
    if (Number.isNaN(d.getTime())) return '--';
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function errorText(res, fallbackKey) {
    const code = res && res.error && res.error.code;
    if (code) {
      const key = 'video.err.' + (code === 'QA_UNAVAILABLE' ? 'UNAVAILABLE' : code);
      const text = t(key);
      if (text !== key) return text;
    }
    const msg = res && res.error && res.error.message;
    return String(msg || '').trim() || t(fallbackKey || 'video.err.FAILED');
  }

  function signature() {
    const qa = qaOf();
    const gates = qa && Array.isArray(qa.gates) ? qa.gates : [];
    return [
      project && project.id,
      project && project.status,
      project && project.step,
      outputsOf().length,
      Array.isArray(project && project.versions) ? project.versions.length : 0,
      (qa && qa.runAt) || '',
      gates.map((g) => String((g && g.id) || '') + ':' + String((g && g.status) || '')).join(',')
    ].join('|');
  }

  function headHtml() {
    return (
      '<header class="vs-step-head">' +
        '<span class="vs-eyebrow">' + esc(t('video.step.6')) + '</span>' +
        '<h2 class="vs-step-title">' + esc(t('video.qa.title')) + '</h2>' +
        '<p class="vs-step-desc">' + esc(t('video.qa.desc')) + '</p>' +
      '</header>'
    );
  }

  function errorHtml() {
    return '<div class="vs-alert vs-alert-error vq-error" data-vq-error' +
      (errorMsg ? '' : ' hidden') + '>' + esc(errorMsg) + '</div>';
  }

  function emptyHtml() {
    return (
      '<div class="vs-empty vq-empty">' +
        '<h3>' + esc(t('video.qa.needOutput')) + '</h3>' +
        '<p>' + esc(t('video.qa.needCompleted')) + '</p>' +
        '<button type="button" class="vs-btn vs-btn-primary" data-vq-back>' +
          esc(t('video.backToPlan')) + '</button>' +
      '</div>'
    );
  }

  function introHtml() {
    const ready = statusOf() === 'completed';
    return (
      '<section class="vs-panel vq-intro">' +
        '<div class="vq-intro-head">' +
          '<h3>' + esc(t('video.qa.empty')) + '</h3>' +
          '<span class="vs-tag">' + esc(t('video.qa.group.auto')) + ' + ' +
            esc(t('video.qa.group.manual')) + '</span>' +
        '</div>' +
        '<p class="vq-intro-text">' + esc(t('video.qa.emptyHint')) + '</p>' +
        (ready ? '' : '<div class="vs-alert vs-alert-warn">' +
          esc(t('video.qa.needCompleted')) + '</div>') +
        '<div class="vq-intro-actions">' +
          '<button type="button" class="vs-btn vs-btn-primary' + (busy ? ' is-loading' : '') +
            '" data-vq-run' + (ready && !busy ? '' : ' disabled') + '>' +
            esc(t(busy ? 'video.qa.btn.running' : 'video.qa.btn.run')) + '</button>' +
          (ready
            ? '<button type="button" class="vs-btn vs-btn-ghost" data-vq-skip>' +
              esc(t('video.qa.btn.skip')) + '</button>'
            : '') +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vq-back>' +
            esc(t('video.backToPlan')) + '</button>' +
        '</div>' +
        '<p class="vs-footnote">' + esc(t('video.qa.group.manualHint')) + '</p>' +
      '</section>'
    );
  }

  function summaryHtml(gates, qa) {
    const s = summaryOf(gates);
    const chips = ['pass', 'warn', 'manual', 'fail'].map((status) => (
      '<span class="vq-chip vq-chip-' + status + '">' +
        '<span class="vq-chip-dot" aria-hidden="true"></span>' +
        esc(t('video.qa.status.' + status)) +
        ' <strong>' + Number(s[status] || 0) + '</strong>' +
      '</span>'
    )).join('');
    const runAt = qa && qa.runAt
      ? '<span class="vs-counter">' + esc(t('video.qa.runAt', { time: fmtDateTime(qa.runAt) })) + '</span>'
      : '';
    return (
      '<section class="vq-summary">' +
        '<div class="vq-summary-head">' +
          '<h3>' + esc(t('video.qa.summary.title')) + '</h3>' + runAt +
        '</div>' +
        '<div class="vq-summary-chips">' + chips + '</div>' +
        '<p class="vq-summary-note">' + esc(t('video.qa.group.manualHint')) + '</p>' +
      '</section>'
    );
  }

  function gateHtml(gate) {
    let action = '';
    if (gate.status === 'manual') {
      action = '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vq-review="' +
        esc(gate.id) + '">' + esc(t('video.qa.btn.review')) + '</button>';
    } else if (gate.status === 'warn' || gate.status === 'fail') {
      action = '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vq-fix="' +
        esc(gate.id) + '">' + esc(t('video.qa.btn.fix')) + '</button>';
    }
    const manualFlag = gate.status === 'manual'
      ? '<span class="vq-manual-flag">' + esc(t('video.qa.status.manual')) + '</span>'
      : '';
    return (
      '<li class="vq-gate vq-gate-' + gate.status + '">' +
        '<span class="vq-gate-icon" aria-hidden="true">' + ICONS[gate.status] + '</span>' +
        '<div class="vq-gate-main">' +
          '<div class="vq-gate-head">' +
            '<span class="vq-gate-id">' + esc(gate.id) + '</span>' +
            '<span class="vq-gate-label">' + esc(gateLabel(gate)) + '</span>' +
            '<span class="vq-gate-status vq-status-' + gate.status + '">' +
              esc(t('video.qa.status.' + gate.status)) + '</span>' +
          '</div>' +
          '<p class="vq-gate-detail">' + manualFlag + esc(gateDetail(gate)) + '</p>' +
        '</div>' +
        action +
      '</li>'
    );
  }

  function groupHtml(titleKey, gates, hint) {
    if (!gates.length) return '';
    return (
      '<section class="vq-group">' +
        '<div class="vq-group-head">' +
          '<h3>' + esc(t(titleKey)) + '</h3>' +
          '<span class="vs-counter">' + gates.length + '</span>' +
        '</div>' +
        (hint ? '<p class="vq-group-hint">' + esc(hint) + '</p>' : '') +
        '<ul class="vq-gates">' + gates.map(gateHtml).join('') + '</ul>' +
      '</section>'
    );
  }

  function footHtml() {
    return (
      '<footer class="vs-step-foot vq-foot">' +
        '<button type="button" class="vs-btn vs-btn-ghost' + (busy ? ' is-loading' : '') +
          '" data-vq-run' + (busy ? ' disabled' : '') + '>' +
          esc(t(busy ? 'video.qa.btn.running' : 'video.qa.btn.rerun')) + '</button>' +
        '<span class="vq-foot-spacer"></span>' +
        '<button type="button" class="vs-btn vs-btn-ghost" data-vq-skip>' +
          esc(t('video.qa.btn.skip')) + '</button>' +
        '<button type="button" class="vs-btn vs-btn-ghost" data-vq-back>' +
          esc(t('video.backToPlan')) + '</button>' +
        '<button type="button" class="vs-btn vs-btn-primary" data-vq-deliver>' +
          esc(t('video.qa.btn.deliver')) + '</button>' +
      '</footer>'
    );
  }

  function pageHtml() {
    const qa = qaOf();
    const gates = normalizeGates(qa);
    let body;
    if (!outputsOf().length) {
      body = emptyHtml();
    } else if (!gates.length) {
      body = introHtml();
    } else {
      const auto = gates.filter((gate) => gate.status !== 'manual');
      const manual = gates.filter((gate) => gate.status === 'manual');
      body = summaryHtml(gates, qa) +
        groupHtml('video.qa.group.auto', auto, '') +
        groupHtml('video.qa.group.manual', manual, t('video.qa.group.manualHint')) +
        footHtml();
    }
    return '<div class="vq-page vs-step-inner">' + headHtml() + body + errorHtml() + '</div>';
  }

  function paint() {
    if (!mainEl || !project || !ctx) return;
    const main = mainEl.closest ? mainEl.closest('.vs-main') : null;
    const scrollTop = main ? main.scrollTop : 0;
    mainEl.innerHTML = pageHtml();
    if (main) main.scrollTop = scrollTop;
    lastSig = signature();
    bind();
  }

  function setError(message) {
    errorMsg = String(message || '');
    const box = mainEl && mainEl.querySelector('[data-vq-error]');
    if (!box) return;
    box.textContent = errorMsg;
    box.hidden = !errorMsg;
  }

  function setButtonLoading(btn, key) {
    if (!btn || !btn.isConnected) return function () {};
    const label = btn.textContent;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.textContent = t(key);
    return function () {
      if (!btn.isConnected) return;
      btn.disabled = false;
      btn.classList.remove('is-loading');
      btn.textContent = label;
    };
  }

  function applyResult(res) {
    const next = res && res.project;
    if (next) {
      const studio = window.VideoStudio;
      if (studio && typeof studio.applyProject === 'function') {
        studio.applyProject(res);
        return true;
      }
      project = next;
      if (window.VideoStore) window.VideoStore.current = next;
      paint();
      return true;
    }
    if (res && res.qa && typeof res.qa === 'object') {
      project.qa = res.qa;
      paint();
      return true;
    }
    return false;
  }

  async function runQa(btn) {
    if (busy) return;
    const a = api();
    if (!a || typeof a.runQa !== 'function') {
      setError(t('video.err.NO_API'));
      return;
    }
    if (!outputsOf().length) {
      if (ctx) ctx.toast(t('video.qa.needOutput'), 'error');
      return;
    }
    if (statusOf() !== 'completed') {
      setError(t('video.qa.needCompleted'));
      if (ctx) ctx.toast(t('video.qa.needCompleted'), 'error');
      return;
    }
    busy = true;
    setError('');
    const restore = setButtonLoading(btn, 'video.qa.btn.running');
    if (ctx && ctx.setBusy) ctx.setBusy(true);
    try {
      const res = await a.runQa(project.id);
      if (!res || res.ok === false) {
        setError(errorText(res, 'video.qa.error.generic'));
        return;
      }
      const qa = (res && res.qa) || qaOf();
      const s = summaryOf(normalizeGates(qa));
      busy = false;
      if (!applyResult(res)) {
        setError(t('video.qa.error.generic'));
        return;
      }
      if (ctx) {
        ctx.toast(t('video.qa.toast.done', {
          pass: s.pass, warn: s.warn, manual: s.manual, fail: s.fail
        }), s.fail ? 'error' : 'success');
      }
    } catch (_) {
      setError(t('video.qa.error.generic'));
    } finally {
      busy = false;
      restore();
      if (ctx && ctx.setBusy) ctx.setBusy(false);
    }
  }

  function enterDelivery() {
    if (!outputsOf().length) {
      if (ctx) ctx.toast(t('video.qa.needOutput'), 'error');
      return;
    }
    const fails = gatesOf().filter((gate) => gate.status === 'fail').length;
    if (fails && !window.confirm(t('video.qa.failConfirm', { n: fails }))) return;
    if (ctx) ctx.goStep(7);
  }

  function focusTitle() {
    const main = mainEl && mainEl.closest ? mainEl.closest('.vs-main') : null;
    const field = main ? main.querySelector('[data-vs-title]') : null;
    if (field && typeof field.focus === 'function') {
      field.focus();
      if (typeof field.select === 'function') field.select();
    }
    if (ctx) ctx.toast(t('video.qa.titleHint'), 'info');
  }

  function fixGate(id) {
    const step = JUMP_STEPS[id];
    if (step) {
      if (ctx) ctx.goStep(step);
      return;
    }
    if (id === 'G8') {
      focusTitle();
      return;
    }
    if (ctx) ctx.toast(t('video.qa.manualHint'), 'info');
  }

  function onClick(e) {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    const run = target.closest('[data-vq-run]');
    if (run && !run.disabled) { runQa(run); return; }
    const deliver = target.closest('[data-vq-deliver]');
    if (deliver) { enterDelivery(); return; }
    const skip = target.closest('[data-vq-skip]');
    if (skip) { if (ctx) ctx.goStep(7); return; }
    const back = target.closest('[data-vq-back]');
    if (back) { if (ctx) ctx.goStep(5); return; }
    const fix = target.closest('[data-vq-fix]');
    if (fix) { fixGate(fix.getAttribute('data-vq-fix')); return; }
    const review = target.closest('[data-vq-review]');
    if (review && ctx) ctx.toast(t('video.qa.manualHint'), 'info');
  }

  function bind() {
    if (!mainEl || mainEl.dataset.vqBound === '1') return;
    mainEl.dataset.vqBound = '1';
    mainEl.addEventListener('click', onClick);
  }

  function onProjectUpdated(e) {
    if (!mainEl || !mainEl.isConnected) return;
    const store = window.VideoStore;
    const next = (store && store.current) || (e && e.detail && e.detail.project);
    if (!next) return;
    project = next;
    if (signature() === lastSig) return;
    paint();
  }

  function bindWindow() {
    if (boundWindow) return;
    boundWindow = true;
    window.addEventListener('video:project-updated', onProjectUpdated);
  }

  function render(main, currentProject, context) {
    mainEl = main;
    project = currentProject;
    ctx = context;
    if (!mainEl || !project || !ctx) return;
    errorMsg = '';
    bindWindow();
    paint();
  }

  window.VideoQa = { render };
})();
