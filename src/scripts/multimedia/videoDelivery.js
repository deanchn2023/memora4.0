/**
 * 步骤 7：成片交付
 *
 * 负责播放器回退、下载/打开/复制、版本归档与新一版；
 * 数据映射在 videoDeliveryModel.js，HTML 在 videoDeliveryHtml.js。
 */
(function () {
  'use strict';

  const M = window.VideoDeliveryModel;
  const H = window.VideoDeliveryHtml;

  let mainEl = null;
  let project = null;
  let ctx = null;
  let busy = false;
  let errorMsg = '';

  function t(key, params) {
    return M.t(key, params);
  }

  function api() {
    return window.VideoApi || null;
  }

  function setError(message) {
    errorMsg = String(message || '');
    const box = mainEl && mainEl.querySelector('[data-vd-error]');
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

  function errorText(res, fallbackKey) {
    const code = res && res.error && res.error.code;
    if (code) {
      const key = 'video.err.' + code;
      const text = t(key);
      if (text !== key) return text;
    }
    const msg = res && res.error && res.error.message;
    return String(msg || '').trim() || t(fallbackKey || 'video.err.FAILED');
  }

  function paint() {
    if (!mainEl || !project || !ctx) return;
    const main = mainEl.closest ? mainEl.closest('.vs-main') : null;
    const scrollTop = main ? main.scrollTop : 0;
    mainEl.innerHTML = H.pageHtml(project, { busy, errorMsg });
    if (main) main.scrollTop = scrollTop;
    bind();
  }

  function applyResult(res) {
    const next = res && res.project;
    if (!next) return false;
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
    const text = String(value || '');
    if (!text) {
      if (ctx) ctx.toast(t('video.delivery.toast.noLink'), 'error');
      return;
    }
    const ok = () => { if (ctx) ctx.toast(t('video.production.toast.copied'), 'success'); };
    const fail = () => { if (ctx) ctx.toast(t('video.production.toast.copyFailed'), 'error'); };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(ok).catch(() => {
        fallbackCopy(text) ? ok() : fail();
      });
      return;
    }
    fallbackCopy(text) ? ok() : fail();
  }

  function linkOf(output) {
    if (!output) return '';
    return String(output.url || '').trim() ||
      M.fileUrl(output.file) || String(output.file || '').trim();
  }

  async function download(btn) {
    if (busy) return;
    const a = api();
    if (!a || typeof a.downloadOutput !== 'function') {
      setError(t('video.err.NO_API'));
      return;
    }
    const output = M.latestOutput(project);
    if (!output) {
      setError(t('video.delivery.empty.desc'));
      return;
    }
    busy = true;
    setError('');
    const restore = setButtonLoading(btn, 'video.delivery.btn.downloading');
    if (ctx && ctx.setBusy) ctx.setBusy(true);
    try {
      if (String(output.file || '').trim() && typeof a.exportOutput === 'function') {
        const saved = await a.exportOutput(project.id, output.version);
        if (saved && saved.canceled) {
          busy = false;
          return;
        }
        if (!saved || saved.ok === false) {
          setError(errorText(saved, 'video.delivery.toast.downloadFailed'));
          return;
        }
        busy = false;
        if (ctx) ctx.toast(t('video.delivery.toast.saved'), 'success');
        return;
      }
      const res = await a.downloadOutput(project.id, String(output.url || ''));
      if (!res || res.ok === false) {
        setError(errorText(res, 'video.delivery.toast.downloadFailed'));
        return;
      }
      busy = false;
      if (ctx) ctx.toast(t('video.delivery.toast.downloaded'), 'success');
      if (!applyResult(res) && ctx && typeof ctx.reload === 'function') await ctx.reload();
    } catch (_) {
      setError(t('video.delivery.toast.downloadFailed'));
    } finally {
      busy = false;
      restore();
      if (ctx && ctx.setBusy) ctx.setBusy(false);
    }
  }

  async function openFolder(btn) {
    if (busy) return;
    const a = api();
    if (!a || typeof a.openOutput !== 'function') {
      setError(t('video.err.NO_API'));
      return;
    }
    if (btn) btn.disabled = true;
    setError('');
    try {
      const res = await a.openOutput(project.id, true);
      if (!res || res.ok === false) {
        setError(errorText(res, 'video.err.FAILED'));
        return;
      }
      if (ctx) ctx.toast(t('video.delivery.toast.opened'), 'success');
    } catch (_) {
      setError(t('video.err.FAILED'));
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  async function newVersion(btn) {
    if (busy) return;
    if (String((project && project.status) || '') !== 'completed') {
      setError(t('video.qa.needCompleted'));
      return;
    }
    const note = await window.VideoRevisionDialog.open({
      hint: t('video.revision.deliveryHint'),
      defaultValue: (project.brief && project.brief.revisionNote) || '',
      projectId: project.id
    });
    if (!note) return;
    const a = api();
    if (!a || typeof a.newVersion !== 'function') {
      setError(t('video.err.NO_API'));
      return;
    }
    busy = true;
    setError('');
    const restore = setButtonLoading(btn, 'video.delivery.btn.newVersionLoading');
    if (ctx && ctx.setBusy) ctx.setBusy(true);
    try {
      const res = await a.newVersion(project.id, note);
      if (!res || res.ok === false) {
        setError(errorText(res, 'video.delivery.newVersionFailed'));
        return;
      }
      if (res.project && window.VideoStore) window.VideoStore.current = res.project;
      busy = false;
      if (ctx) ctx.toast(t('video.delivery.newVersionDone'), 'success');
      if (ctx && typeof ctx.reload === 'function') await ctx.reload();
      if (ctx) await ctx.goStep(5);
    } catch (_) {
      setError(t('video.delivery.newVersionFailed'));
    } finally {
      busy = false;
      restore();
      if (ctx && ctx.setBusy) ctx.setBusy(false);
    }
  }

  function onClick(e) {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    const downloadBtn = target.closest('[data-vd-download]');
    if (downloadBtn && !downloadBtn.disabled) { download(downloadBtn); return; }
    const openBtn = target.closest('[data-vd-open],[data-vd-open-version]');
    if (openBtn && !openBtn.disabled) { openFolder(openBtn); return; }
    const copyLink = target.closest('[data-vd-copy-link]');
    if (copyLink && !copyLink.disabled) { copyText(linkOf(M.latestOutput(project))); return; }
    const copyCaption = target.closest('[data-vd-copy-caption]');
    if (copyCaption) { copyText(M.captionText(project)); return; }
    const fresh = target.closest('[data-vd-new-version]');
    if (fresh && !fresh.disabled) { newVersion(fresh); return; }
    const back = target.closest('[data-vd-back]');
    if (back && ctx) ctx.goStep(5);
  }

  /** 本地成片优先；本地 file:// 失败时回退到云端签名链接 */
  function bindPlayer() {
    const video = mainEl && mainEl.querySelector('[data-vd-video]');
    if (!video || video.dataset.vdBound === '1') return;
    video.dataset.vdBound = '1';
    video.addEventListener('error', () => {
      const output = M.latestOutput(project);
      const local = M.fileUrl(output && output.file);
      const remote = String((output && output.url) || '').trim();
      const current = video.getAttribute('src') || '';
      const fallback = current === local ? remote : local;
      if (!fallback || video.dataset.vdFallback === '1' || fallback === current) return;
      video.dataset.vdFallback = '1';
      video.src = fallback;
      const note = mainEl && mainEl.querySelector('[data-vd-player-note]');
      if (note) {
        note.textContent = t('video.delivery.player.fallback');
        note.hidden = false;
      }
    });
  }

  function bind() {
    if (!mainEl) return;
    bindPlayer();
    if (mainEl.dataset.vdBound === '1') return;
    mainEl.dataset.vdBound = '1';
    mainEl.addEventListener('click', onClick);
  }

  function render(main, currentProject, context) {
    mainEl = main;
    project = currentProject;
    ctx = context;
    if (!mainEl || !project || !ctx) return;
    errorMsg = '';
    paint();
  }

  window.VideoDelivery = { render };
})();
