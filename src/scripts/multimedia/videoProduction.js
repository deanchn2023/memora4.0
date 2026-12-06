/**
 * 步骤 5：制作计划 / 实时进度
 *
 * 负责生命周期、动作调用、进度事件合并、ticker 与滚动恢复；
 * 数据映射在 videoProductionModel.js，HTML 在 videoProductionHtml.js。
 */
(function () {
  'use strict';

  const M = window.VideoProductionModel;
  const H = window.VideoProductionHtml;
  const P = window.VideoProductionProgress;
  const VPM = window.VideoProductionMedia;
  const O = window.VideoProductionOptions;

  let mainEl = null;
  let project = null;
  let ctx = null;
  let ticker = null;
  let boundWindow = false;
  let actionBusy = '';
  let actionError = '';
  let replyDraft = '';
  let newVersion = false;
  let timelineStick = true;
  let lastSig = '';
  let lastSeenStatus = '';
  let statusRequested = false;

  function t(key, params) {
    return M.t(key, params);
  }

  function store() {
    return window.VideoStore || null;
  }

  function api() {
    return window.VideoApi || null;
  }

  function captureFocus() {
    const el = document.activeElement;
    if (!el || !mainEl || !mainEl.contains(el) || !el.hasAttribute || !el.hasAttribute('data-vp-reply')) return null;
    return { start: el.selectionStart || 0, end: el.selectionEnd || 0 };
  }

  function restoreFocus(focus) {
    if (!focus) return;
    const el = mainEl && mainEl.querySelector('[data-vp-reply]');
    if (!el) return;
    el.focus();
    try { el.setSelectionRange(focus.start, focus.end); } catch (_) { /* ignore */ }
  }

  function isAtBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }

  function scrollTimeline(force) {
    const el = mainEl && mainEl.querySelector('[data-vp-timeline]');
    if (!el) return;
    if (force) timelineStick = true;
    if (timelineStick) el.scrollTop = el.scrollHeight;
  }

  function noteStatus(next) {
    const prev = lastSeenStatus;
    lastSeenStatus = next;
    if (next === 'completed' && prev && prev !== 'completed' && ctx) {
      ctx.toast(t('video.production.toast.completed'), 'success');
    }
  }

  function paint() {
    if (!mainEl || !project || !ctx) return;
    const main = mainEl.closest ? mainEl.closest('.vs-main') : null;
    const scrollTop = main ? main.scrollTop : 0;
    const focus = captureFocus();
    const timeline = mainEl.querySelector('[data-vp-timeline]');
    if (timeline) timelineStick = isAtBottom(timeline);
    const draftEl = mainEl.querySelector('[data-vp-reply]');
    if (draftEl) replyDraft = draftEl.value;
    const media = VPM ? VPM.capture(mainEl) : null;
    mainEl.innerHTML = H.pageHtml(project, { actionError, newVersion, replyDraft });
    if (VPM) VPM.restore(mainEl, media);
    if (window.VideoProductionResult) window.VideoProductionResult.bind(mainEl);
    restoreFocus(focus);
    if (main) main.scrollTop = scrollTop;
    lastSig = M.stateSignature(project);
    noteStatus(M.statusOf(project));
    if (mainEl.dataset.vpBound !== '1') bindStage();
    startTicker();
    scrollTimeline(false);
  }

  function setActionError(message) {
    actionError = String(message || '');
    const box = mainEl && mainEl.querySelector('[data-vp-action-error]');
    if (!box) return;
    box.textContent = actionError;
    box.hidden = !actionError;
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

  function applyProjectResult(res) {
    const next = res && res.project;
    if (!next) return false;
    const studio = window.VideoStudio;
    if (studio && typeof studio.applyProject === 'function') {
      studio.applyProject(res);
      return true;
    }
    project = next;
    if (store()) store().current = next;
    paint();
    return true;
  }

  async function runAction(kind, btn, loadingKey, work, failKey) {
    if (actionBusy) return;
    actionBusy = kind;
    setActionError('');
    const restore = setButtonLoading(btn, loadingKey);
    try {
      const res = await work();
      if (!res || res.ok === false) {
        setActionError(M.responseErrorText(res, failKey));
        return;
      }
      if (kind === 'reply') replyDraft = '';
      if (!applyProjectResult(res)) {
        setActionError(t(failKey || 'video.production.error.generic'));
        paint();
      }
    } catch (_) {
      setActionError(t(failKey || 'video.production.error.generic'));
    } finally {
      actionBusy = '';
      restore();
    }
  }

  async function startWork(id) {
    const res = await api().startProduction(id);
    // 页面状态可能滞后：成片其实已生成时，拉取最新项目并切到可交付状态
    if (res && res.ok === false && res.error && res.error.code === 'ALREADY_COMPLETED') {
      const latest = await api().getProject(id);
      if (latest && latest.ok !== false && latest.project) {
        if (ctx) ctx.toast(t('video.production.toast.alreadyCompleted'), 'success');
        return { ok: true, project: latest.project };
      }
    }
    return res;
  }

  function startProduction(btn) {
    if (!api()) { setActionError(t('video.err.NO_API')); return; }
    if (!M.optionsConfirmed(project)) {
      setActionError(t('video.production.options.needConfirm'));
      return;
    }
    runAction('start', btn, 'video.production.btn.starting',
      () => startWork(project.id), 'video.production.action.startFailed');
  }

  async function saveOptions(btn, useDefault) {
    if (!ctx || !O) return;
    const options = useDefault ? O.defaultOptions() : O.read(mainEl);
    if (!options) return;
    if (!useDefault && !O.valid(options)) {
      setActionError(t('video.production.options.invalid'));
      return;
    }
    setActionError('');
    const restore = setButtonLoading(btn, 'video.production.options.saving');
    try {
      const res = await ctx.save({ options }, { immediate: true });
      if (!res || res.ok === false) {
        setActionError(t('video.production.options.saveFailed'));
        return;
      }
      if (res.project) applyProjectResult(res);
      if (ctx) ctx.toast(t('video.production.options.saved'), 'success');
    } catch (_) {
      setActionError(t('video.production.options.saveFailed'));
    } finally {
      restore();
    }
  }

  function stopTracking(btn) {
    runAction('stop', btn, 'video.production.btn.stopping',
      () => api().stopTracking(project.id), 'video.production.action.stopFailed');
  }

  function resumeTracking(btn) {
    runAction('resume', btn, 'video.production.btn.resuming',
      () => api().resumeTracking(project.id), 'video.production.action.resumeFailed');
  }

  function retryCreate(btn) {
    if (!window.confirm(t('video.production.retryConfirm'))) return;
    runAction('retry', btn, 'video.production.btn.retrying',
      () => api().retryCreate(project.id, true), 'video.production.action.retryFailed');
  }

  function sendReply(btn) {
    const text = String(replyDraft || '').trim();
    if (!text) { ctx.toast(t('video.production.reply.empty'), 'error'); return; }
    runAction('reply', btn, 'video.production.btn.replying',
      () => api().replyRemote(project.id, text), 'video.production.action.replyFailed');
  }

  async function newAttempt() {
    const note = await window.VideoRevisionDialog.open({
      hint: t('video.revision.retryHint'),
      defaultValue: (project.brief && project.brief.revisionNote) || '',
      projectId: project.id
    });
    if (!note) return;
    const res = await api().updateProject(project.id, { brief: Object.assign({}, project.brief || {}, { revisionNote: note }) });
    if (!res || res.ok === false) { ctx.toast(errorText(res, 'video.revision.saveFailed'), 'error'); return; }
    project = res.project || project; newVersion = true; paint();
  }

  function fallbackCopy(value) {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  function copyText(value) {
    if (!value) return;
    const ok = () => { if (ctx) ctx.toast(t('video.production.toast.copied'), 'success'); };
    const fail = () => { if (ctx) ctx.toast(t('video.production.toast.copyFailed'), 'error'); };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(value).then(ok).catch(() => {
        fallbackCopy(value) ? ok() : fail();
      });
      return;
    }
    fallbackCopy(value) ? ok() : fail();
  }

  function onClick(e) {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    const hit = (selector) => target.closest(selector);
    const start = hit('[data-vp-start]');
    if (start) { startProduction(start); return; }
    const stop = hit('[data-vp-stop]');
    if (stop) { stopTracking(stop); return; }
    const resume = hit('[data-vp-resume]');
    if (resume) { resumeTracking(resume); return; }
    const retry = hit('[data-vp-retry]');
    if (retry) { retryCreate(retry); return; }
    const reply = hit('[data-vp-reply-send]');
    if (reply) { sendReply(reply); return; }
    const fresh = hit('[data-vp-new-version]');
    if (fresh) { newAttempt(); return; }
    const saveOpt = hit('[data-vpo-save]');
    if (saveOpt) { saveOptions(saveOpt, false); return; }
    const defaultOpt = hit('[data-vpo-default]');
    if (defaultOpt) { saveOptions(defaultOpt, true); return; }
    const preview = hit('[data-vp-enter-delivery]');
    if (preview) { if (ctx) ctx.goStep(7); return; }
    const qa = hit('[data-vp-enter-qa]');
    if (qa) { if (ctx) ctx.goStep(6); return; }
    const refresh = hit('[data-vp-refresh]');
    if (refresh) { if (ctx && typeof ctx.reload === 'function') ctx.reload(); return; }
    const copy = hit('[data-vp-copy]');
    if (copy) { copyText(copy.getAttribute('data-vp-copy') || ''); return; }
    const reveal = hit('[data-vp-reveal]');
    if (reveal) {
      const file = reveal.getAttribute('data-vp-reveal') || '';
      if (file && window.electronAPI && typeof window.electronAPI.openInFinder === 'function') {
        window.electronAPI.openInFinder(file);
      }
      return;
    }
    const settings = hit('[data-vp-settings]');
    if (settings) {
      try { window.dispatchEvent(new CustomEvent('video:open-settings')); } catch (_) { /* ignore */ }
    }
  }

  function onInput(e) {
    const ta = e.target && e.target.closest ? e.target.closest('[data-vp-reply]') : null;
    if (!ta || !mainEl) return;
    replyDraft = ta.value;
    const counter = mainEl.querySelector('[data-vp-reply-count]');
    if (counter) counter.textContent = t('video.production.reply.counter', { n: ta.value.length });
    const send = mainEl.querySelector('[data-vp-reply-send]');
    if (send) send.disabled = !M.hasText(ta.value);
  }

  function onChange(e) {
    if (O) O.onChange(e, mainEl);
  }

  function onScroll(e) {
    const el = e.target;
    if (!el || !el.hasAttribute || !el.hasAttribute('data-vp-timeline')) return;
    timelineStick = isAtBottom(el);
  }

  function bindStage() {
    if (!mainEl) return;
    mainEl.dataset.vpBound = '1';
    mainEl.addEventListener('click', onClick);
    mainEl.addEventListener('input', onInput);
    mainEl.addEventListener('change', onChange);
    mainEl.addEventListener('scroll', onScroll, true);
  }

  function mergeJob(job) {
    if (P) P.merge(project, job);
  }

  function stopTicker() {
    if (ticker) { clearInterval(ticker); ticker = null; }
  }

  function startTicker() {
    stopTicker();
    if (!project || !M.sessionOf(project)) return;
    ticker = setInterval(() => {
      if (!mainEl || !mainEl.isConnected) { unmount(); return; }
      const el = mainEl.querySelector('[data-vp-elapsed]');
      if (el) el.textContent = t('video.production.progress.elapsed', { time: M.elapsedText(project) });
    }, 1000);
  }

  function bindWindow() {
    if (boundWindow) return;
    boundWindow = true;
    window.addEventListener('video:progress', onProgress);
    window.addEventListener('video:project-updated', onProjectUpdated);
  }

  function unbindWindow() {
    if (!boundWindow) return;
    boundWindow = false;
    window.removeEventListener('video:progress', onProgress);
    window.removeEventListener('video:project-updated', onProjectUpdated);
  }

  function ensureMounted() {
    if (mainEl && mainEl.isConnected) return true;
    unmount();
    return false;
  }

  function onProgress(e) {
    if (!ensureMounted() || !project || !e || !e.detail) return;
    const job = e.detail;
    const jobId = job.projectId || job.id;
    if (jobId && String(jobId) !== String(project.id)) return;
    mergeJob(job);
    paint();
  }

  function onProjectUpdated(e) {
    if (!ensureMounted()) return;
    const next = (store() && store().current) || (e && e.detail && e.detail.project);
    if (!next) return;
    project = next;
    if (M.stateSignature(project) === lastSig) return;
    paint();
  }

  function maybeLoadStatus() {
    const s = store();
    if (!s || s.status || statusRequested) return;
    statusRequested = true;
    Promise.resolve(s.loadStatus()).then(() => {
      if (mainEl && mainEl.isConnected && ctx) paint();
    }).catch(() => { /* ignore */ });
  }

  function unmount() {
    stopTicker();
    unbindWindow();
    mainEl = null;
    project = null;
    ctx = null;
    actionBusy = '';
  }

  function render(main, currentProject, context) {
    stopTicker();
    mainEl = main;
    project = currentProject;
    ctx = context;
    if (!mainEl || !project || !ctx) return;
    actionError = '';
    newVersion = false;
    timelineStick = true;
    bindWindow();
    maybeLoadStatus();
    paint();
  }

  window.VideoProduction = { render };
})();
