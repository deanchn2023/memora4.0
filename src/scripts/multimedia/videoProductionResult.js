/**
 * 步骤 5：成片结果预览与下载
 *
 * 只负责已生成成片的 HTML、播放器回退与本地另存为；
 * 生产流程控制在 videoProduction.js。
 */
(function () {
  'use strict';

  const t = (key, params) => (window.VideoI18n ? window.VideoI18n.t(key, params) : key);
  const esc = (value) => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function outputsOf(project) {
    return project && Array.isArray(project.outputs) ? project.outputs : [];
  }

  function latestOutput(project) {
    const list = outputsOf(project);
    if (!list.length) return null;
    const scored = list.map((item, index) => ({
      item,
      index,
      version: Number(item && item.version) || 0,
      time: Date.parse(String((item && item.downloadedAt) || '')) || 0
    }));
    scored.sort((a, b) => (b.version - a.version) || (b.time - a.time) || (b.index - a.index));
    return scored[0].item;
  }

  function remoteUrlOf(project) {
    const result = project && project.result;
    return result && typeof result.url === 'string' ? result.url.trim() : '';
  }

  function actualResolutionOf(output) {
    const width = Math.round(Number(output && output.width) || 0);
    const height = Math.round(Number(output && output.height) || 0);
    return width > 0 && height > 0 ? width + '×' + height : '';
  }

  function fileUrl(file) {
    const value = String(file || '').replace(/\\/g, '/');
    if (!value) return '';
    const prefix = /^[a-zA-Z]:\//.test(value) ? 'file:///' : 'file://';
    try { return prefix + encodeURI(value); } catch (_) { return ''; }
  }

  function formatMB(bytes) {
    const n = Number(bytes);
    return Number.isFinite(n) && n > 0 ? (n / (1024 * 1024)).toFixed(1) + ' MB' : '';
  }

  function durationOf(project) {
    const p = project || {};
    const total = Number(p.storyboard && p.storyboard.totalDurationSec) || 0;
    if (total > 0) return total;
    return Number(p.brief && p.brief.targetSeconds) || 0;
  }

  function optionsOf(project) {
    const o = (project && project.options) || {};
    const width = Math.round(Number(o.width) || 0);
    const height = Math.round(Number(o.height) || 0);
    return {
      ratio: String(o.ratio || '').trim(),
      resolution: width > 0 && height > 0 ? width + '×' + height : ''
    };
  }

  function metaRow(label, value) {
    if (!value) return '';
    return '<span class="vpr-meta-item"><span>' + esc(label) + '</span>' +
      '<strong>' + esc(value) + '</strong></span>';
  }

  function html(project) {
    const output = latestOutput(project);
    const remote = remoteUrlOf(project);
    if (!output && !remote) return '';
    const local = output ? fileUrl(output.file) : '';
    const source = local || String((output && output.url) || remote || '').trim();
    const media = source
      ? '<video class="vpr-video" controls preload="metadata" playsinline data-vpr-video src="' +
        esc(source) + '"></video>'
      : '<div class="vpr-missing">' + esc(t('video.production.result.missing')) + '</div>';
    const options = optionsOf(project);
    const duration = durationOf(project);
    const size = formatMB(output && output.size);
    const actual = actualResolutionOf(output);
    const resolution = actual || options.resolution;
    const browseUrl = String((output && output.url) || remote || '').trim();
    const specWarn = output && output.specWarning
      ? '<p class="vpr-spec-warn">' + esc(t('video.production.result.specWarn', {
        actual: actual || '—',
        expected: String(output.expectedWidth || options.width || '') + '×' +
          String(output.expectedHeight || options.height || '')
      })) + '</p>'
      : '';
    const note = !output && remote
      ? '<p class="vpr-note" data-vpr-note>' + esc(t('video.production.result.remoteHint')) + '</p>'
      : '<p class="vpr-note" data-vpr-note hidden></p>';
    return (
      '<section class="vs-panel vpr-panel" data-vpr>' +
        '<div class="vs-panel-head">' +
          '<h3>' + esc(t('video.production.result.title')) + '</h3>' +
          '<span class="vs-tag vs-tag-ok">' + esc(t('video.production.result.done')) + '</span>' +
        '</div>' +
        '<div class="vpr-player">' + media + '</div>' +
        specWarn +
        '<div class="vpr-meta">' +
          metaRow(t('video.delivery.meta.ratio'), options.ratio) +
          metaRow(t('video.delivery.meta.resolution'), resolution) +
          metaRow(t('video.delivery.meta.duration'), duration ? duration + 's' : '') +
          metaRow(t('video.delivery.meta.size'), size) +
        '</div>' +
        '<div class="vpr-actions">' +
          '<button type="button" class="vs-btn vs-btn-primary vs-btn-sm" data-vpr-download>' +
            esc(t(output && output.file
              ? 'video.production.result.download'
              : 'video.production.result.downloadRemote')) + '</button>' +
          (browseUrl
            ? '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vpr-browse>' +
              esc(t('video.production.result.browse')) + '</button>'
            : '') +
          '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vpr-open>' +
            esc(t('video.production.result.open')) + '</button>' +
        '</div>' +
        note +
      '</section>'
    );
  }

  function setBusy(btn, busy) {
    if (!btn || !btn.isConnected) return;
    if (busy) {
      btn.dataset.vprLabel = btn.textContent;
      btn.textContent = t('video.production.result.saving');
      btn.disabled = true;
    } else {
      btn.textContent = btn.dataset.vprLabel || t('video.production.result.download');
      btn.disabled = false;
    }
  }

  async function download(project, btn) {
    const api = window.VideoApi;
    const output = latestOutput(project);
    const remote = String((output && output.url) || remoteUrlOf(project) || '').trim();
    if (!api || (!output && !remote)) return;
    setBusy(btn, true);
    try {
      if (output && String(output.file || '').trim() && typeof api.exportOutput === 'function') {
        const saved = await api.exportOutput(project.id, output.version);
        if (saved && saved.canceled) return;
        if (!saved || saved.ok === false) {
          if (window.VideoStudio) window.VideoStudio.toast(t('video.production.result.failed'), 'error');
          return;
        }
        if (window.VideoStudio) window.VideoStudio.toast(t('video.production.result.saved'), 'success');
        return;
      }
      if (!remote) {
        if (window.VideoStudio) window.VideoStudio.toast(t('video.production.result.failed'), 'error');
        return;
      }
      const res = await api.downloadOutput(project.id, remote);
      if (!res || res.ok === false) {
        if (window.VideoStudio) window.VideoStudio.toast(t('video.production.result.failed'), 'error');
        return;
      }
      if (window.VideoStudio) window.VideoStudio.toast(t('video.production.result.saved'), 'success');
      if (window.VideoStudio && window.VideoStudio.render) window.VideoStudio.render();
    } finally {
      setBusy(btn, false);
    }
  }

  function browse(project) {
    const output = latestOutput(project);
    const url = String((output && output.url) || remoteUrlOf(project) || '').trim();
    if (url && window.electronAPI && typeof window.electronAPI.openExternal === 'function') {
      window.electronAPI.openExternal(url);
    }
  }

  async function openFolder(project) {
    const api = window.VideoApi;
    if (!api || typeof api.openOutput !== 'function') return;
    const res = await api.openOutput(project.id, true);
    if (res && res.ok === false && window.VideoStudio) {
      window.VideoStudio.toast(t('video.err.OPEN_FAILED'), 'error');
    }
  }

  function bindVideo(root, project) {
    const video = root.querySelector('[data-vpr-video]');
    if (!video || video.dataset.vprBound === '1') return;
    video.dataset.vprBound = '1';
    video.addEventListener('error', () => {
      const output = latestOutput(project);
      const local = fileUrl(output && output.file);
      const remote = String((output && output.url) || remoteUrlOf(project) || '').trim();
      const current = video.getAttribute('src') || '';
      const fallback = current === local ? remote : local;
      if (!fallback || fallback === current || video.dataset.vprFallback === '1') return;
      video.dataset.vprFallback = '1';
      video.src = fallback;
      const note = root.querySelector('[data-vpr-note]');
      if (note) {
        note.textContent = t('video.production.result.fallback');
        note.hidden = false;
      }
    });
  }

  function bind(root) {
    if (!root) return;
    const project = window.VideoStore && window.VideoStore.current;
    if (!project) return;
    bindVideo(root, project);
    if (root.dataset.vprBound === '1') return;
    root.dataset.vprBound = '1';
    root.addEventListener('click', (e) => {
      const target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      const current = window.VideoStore && window.VideoStore.current;
      if (!current) return;
      const dl = target.closest('[data-vpr-download]');
      if (dl && !dl.disabled) { download(current, dl); return; }
      const open = target.closest('[data-vpr-open]');
      if (open && !open.disabled) { openFolder(current); return; }
      const browseBtn = target.closest('[data-vpr-browse]');
      if (browseBtn && !browseBtn.disabled) browse(current);
    });
  }

  window.VideoProductionResult = { html, bind };
})();
