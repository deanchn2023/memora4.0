/**
 * 步骤 7：成片交付数据与文案模型（纯函数，无 DOM）
 */
(function () {
  'use strict';

  const ACTION_KEYS = {
    qa: 'video.delivery.decision.qa',
    '生成方案提案': 'video.delivery.decision.concepts',
    '生成小样': 'video.delivery.decision.sample',
    '确认小样': 'video.delivery.decision.sample',
    '生成分镜脚本': 'video.delivery.decision.storyboard',
    '确认分镜脚本': 'video.delivery.decision.storyboard',
    '创建制作任务': 'video.delivery.decision.produce',
    '提交制作任务': 'video.delivery.decision.produce',
    '重试创建会话': 'video.delivery.decision.produce',
    'new-version': 'video.delivery.btn.newVersion'
  };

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

  function baseName(file) {
    const value = String(file || '').replace(/\\/g, '/');
    const parts = value.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function fileUrl(file) {
    const value = String(file || '').replace(/\\/g, '/');
    if (!value) return '';
    const prefix = /^[a-zA-Z]:\//.test(value) ? 'file:///' : 'file://';
    try {
      return prefix + encodeURI(value);
    } catch (_) {
      return '';
    }
  }

  function formatMB(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return t('video.delivery.meta.none');
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function fmtDateTime(value) {
    const d = new Date(String(value || ''));
    if (Number.isNaN(d.getTime())) return t('video.delivery.meta.none');
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function hhmm(value) {
    const d = new Date(String(value || ''));
    if (Number.isNaN(d.getTime())) return '--:--';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function answers(project) {
    return (project && project.intake && project.intake.answers) || {};
  }

  function durationOf(project) {
    const p = project || {};
    const brief = p.brief || {};
    const direct = Number(brief.targetSeconds || p.targetDuration || brief.targetDuration) || 0;
    if (direct > 0) return direct;
    const total = Number(p.storyboard && p.storyboard.totalDurationSec) || 0;
    if (total > 0) return total;
    const platform = String(answers(p).platform || '');
    const minutes = platform.match(/(\d+(?:\.\d+)?)\s*分钟/);
    if (minutes) return Math.round(Number(minutes[1]) * 60);
    const seconds = platform.match(/(\d+(?:\.\d+)?)\s*秒/);
    return seconds ? Math.round(Number(seconds[1])) : 0;
  }

  function durationText(project) {
    const n = durationOf(project);
    return n > 0 ? t('video.production.value.target', { n }) : '';
  }

  function ratioOf(project) {
    const p = project || {};
    const options = p.options && typeof p.options === 'object' ? p.options : {};
    return String(options.ratio || p.ratio || (p.brief && p.brief.ratio) || '').trim();
  }

  function resolutionOf(project) {
    const options = (project && project.options) || {};
    const width = Math.round(Number(options.width) || 0);
    const height = Math.round(Number(options.height) || 0);
    return width > 0 && height > 0 ? width + '×' + height : '';
  }

  function platformOf(project) {
    return String(answers(project).platform || '').trim();
  }

  function takeawayOf(project) {
    const p = project || {};
    return String(answers(p).takeaway || (p.brief && p.brief.takeaway) || '').trim();
  }

  function sourceLabel(project) {
    const src = (project && project.source) || {};
    if (String(src.type || 'manual') === 'manual') return t('video.source.manual');
    const roots = Array.isArray(src.roots) ? src.roots : [];
    const first = roots[0];
    const name = typeof first === 'string'
      ? first
      : String((first && (first.name || first.path)) || src.name || '').trim();
    if (!name) return t('video.source.code');
    return baseName(name) || t('video.source.code');
  }

  function currentVersion(project) {
    const nums = outputsOf(project).map((item) => Number(item && item.version) || 0);
    const max = nums.length ? Math.max.apply(null, nums) : 0;
    if (max) return max;
    const version = Number(project && project.version);
    return Number.isFinite(version) && version > 0 ? version : 0;
  }

  function versionLabel(version) {
    return 'v' + (Number(version) > 0 ? Number(version) : '—');
  }

  function captionText(project) {
    const lines = [];
    const title = String((project && project.title) || '').trim();
    if (title) lines.push(title);
    const takeaway = takeawayOf(project);
    if (takeaway) lines.push(t('video.delivery.caption.takeaway', { text: takeaway }));
    const duration = durationText(project);
    if (duration) lines.push(t('video.delivery.caption.duration', { text: duration }));
    return lines.join('\n');
  }

  function actionLabel(action) {
    const raw = String(action || '').trim();
    if (!raw) return '';
    const rewrite = raw.match(/^重写第\s*(\d+)\s*镜$/);
    if (rewrite) return t('video.delivery.decision.rewrite', { n: rewrite[1] });
    const key = ACTION_KEYS[raw];
    return key ? t(key) : raw;
  }

  /** 当前版本 + 历史版本，按版本号倒序；当前版本始终单独一行 */
  function versionRows(project) {
    const rows = [];
    const current = currentVersion(project);
    const archived = Array.isArray(project && project.versions) ? project.versions : [];
    archived.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const version = Number(entry.version) || 0;
      if (version && version === current) return;
      rows.push({
        version,
        createdAt: String(entry.createdAt || ''),
        outputs: Array.isArray(entry.outputs) ? entry.outputs : [],
        current: false
      });
    });
    const latest = latestOutput(project);
    rows.push({
      version: current,
      createdAt: String((latest && latest.downloadedAt) || ''),
      outputs: outputsOf(project),
      current: true
    });
    rows.sort((a, b) => (b.version - a.version) ||
      String(b.createdAt).localeCompare(String(a.createdAt)));
    return rows;
  }

  window.VideoDeliveryModel = {
    t, esc, outputsOf, latestOutput, baseName, fileUrl, formatMB, fmtDateTime, hhmm,
    durationOf, durationText, ratioOf, resolutionOf, platformOf, takeawayOf, sourceLabel,
    currentVersion, versionLabel, captionText, actionLabel, versionRows
  };
})();
