/**
 * 步骤 5：制作计划数据与文案模型（纯函数，无 DOM）
 */
(function () {
  'use strict';

  const TONES = {
    draft: 'muted', creating: 'blue', create_unknown: 'amber', running: 'blue',
    idle: 'muted', completed: 'green', failed: 'red', timeout: 'amber', needs_attention: 'amber'
  };
  const SESSION_ALIASES = {
    initializing: 'preparing', rescheduling: 'preparing', upgrading: 'preparing',
    running: 'running', idle: 'idle', failed: 'failed', terminated: 'terminated'
  };
  const CODE_ALIASES = {
    '401': 'AUTH', '403': 'AUTH', '404': 'NOT_FOUND', '429': 'RATE_LIMIT',
    UNAUTHORIZED: 'AUTH', FORBIDDEN: 'AUTH', ETIMEDOUT: 'TIMEOUT',
    ECONNRESET: 'NETWORK', ENOTFOUND: 'NETWORK', EAI_AGAIN: 'NETWORK'
  };
  const PRODUCTION_CODES = [
    'NO_KEY', 'AUTH', 'NOT_FOUND', 'RATE_LIMIT', 'TIMEOUT', 'NETWORK',
    'SESSION_FAILED', 'CREATE_UNKNOWN', 'INVALID_REQUEST', 'CONFIRM_REQUIRED',
    'MATERIAL_UPLOAD_FAILED'
  ];
  // 16:9 置顶并作为默认：电脑/网页全屏播放不会出现左右窄条
  const RATIO_PRESETS = [
    {
      ratio: '16:9', width: 1920, height: 1080, recommended: true,
      resolutions: [
        { width: 1280, height: 720, tag: '720p' },
        { width: 1920, height: 1080, tag: '1080p', recommended: true },
        { width: 2560, height: 1440, tag: '2K' },
        { width: 3840, height: 2160, tag: '4K' }
      ]
    },
    {
      ratio: '16:10', width: 1920, height: 1200,
      resolutions: [
        { width: 1280, height: 800, tag: 'WXGA' },
        { width: 1920, height: 1200, tag: 'WUXGA', recommended: true },
        { width: 2560, height: 1600, tag: 'WQXGA' }
      ]
    },
    {
      ratio: '9:16', width: 1080, height: 1920,
      resolutions: [
        { width: 720, height: 1280, tag: '720p' },
        { width: 1080, height: 1920, tag: '1080p', recommended: true }
      ]
    },
    {
      ratio: '1:1', width: 1080, height: 1080,
      resolutions: [
        { width: 1080, height: 1080, tag: '1080p', recommended: true }
      ]
    },
    {
      ratio: '4:3', width: 1440, height: 1080,
      resolutions: [
        { width: 1024, height: 768, tag: 'XGA' },
        { width: 1440, height: 1080, tag: '1080p', recommended: true }
      ]
    },
    {
      ratio: '3:4', width: 1080, height: 1440,
      resolutions: [
        { width: 1080, height: 1440, tag: '1080p', recommended: true }
      ]
    }
  ];
  // 最简比与常用叫法的映射，1920×1200 的最简比是 8:5
  const RATIO_ALIASES = { '8:5': '16:10' };

  // 生成引擎：默认 Code2Video（代码渲染），可选 Seedance 视频生成
  const ENGINES = ['code2video', 'seedance'];
  // Seedance 模型能力：1.0 系列最高 1080p，2.0/2.5 支持 4K
  const SEEDANCE_MODELS = [
    { value: 'seedance-2-5', labelKey: 'video.production.options.model.2_5', maxResolution: '4k' },
    { value: 'seedance-2-0', labelKey: 'video.production.options.model.2_0', maxResolution: '4k' },
    { value: 'seedance-1-0-pro', labelKey: 'video.production.options.model.1_0', maxResolution: '1080p' }
  ];
  const SEEDANCE_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
  const DEFAULT_ENGINE = 'code2video';
  const DEFAULT_SEEDANCE_MODEL = 'seedance-2-5';

  function seedanceModelOf(value) {
    return SEEDANCE_MODELS.find((item) => item.value === value) || SEEDANCE_MODELS[0];
  }

  /** Seedance 参数映射与兼容性：官方只接受 ratio + resolution 枚举 */
  function seedanceSpec(options) {
    const src = options || {};
    const model = seedanceModelOf(src.seedanceModel);
    const ratio = String(src.ratio || '16:9').trim() || '16:9';
    const ratioSupported = SEEDANCE_RATIOS.indexOf(ratio) >= 0;
    const width = Math.max(1, Math.round(Number(src.width) || 1920));
    const height = Math.max(1, Math.round(Number(src.height) || 1080));
    const shortSide = Math.min(width, height);
    let resolution = shortSide <= 480 ? '480p' : (shortSide <= 720 ? '720p' : (shortSide <= 1080 ? '1080p' : '4k'));
    const capped = model.maxResolution === '1080p' && resolution === '4k';
    if (capped) resolution = '1080p';
    const needsScale = capped || (resolution === '4k' && shortSide < 2160);
    return {
      model: model.value,
      modelLabel: t(model.labelKey),
      maxResolution: model.maxResolution,
      ratio: ratioSupported ? ratio : '16:9',
      ratioSupported,
      resolution,
      capped,
      needsScale,
      width,
      height
    };
  }

  /** 生成方式提示：告诉用户当前参数能落到哪个模型/档位 */
  function engineHint(options) {
    const src = options || {};
    if (src.engine !== 'seedance') return t('video.production.options.engine.codeHint');
    const spec = seedanceSpec(src);
    const resolutionText = spec.resolution === '4k' ? '4K' : spec.resolution;
    const parts = [t('video.production.options.engine.seedanceHint', {
      model: spec.modelLabel,
      max: spec.maxResolution === '4k' ? '4K' : '1080p',
      ratio: spec.ratio,
      resolution: resolutionText
    })];
    if (!spec.ratioSupported) {
      parts.push(t('video.production.options.engine.ratioUnsupported', {
        ratio: String(src.ratio || ''), w: spec.width, h: spec.height
      }));
    }
    if (spec.capped) {
      parts.push(t('video.production.options.engine.capped', {
        model: spec.modelLabel, w: spec.width, h: spec.height
      }));
    } else if (spec.needsScale) {
      parts.push(t('video.production.options.engine.scale', {
        resolution: resolutionText, w: spec.width, h: spec.height
      }));
    }
    return parts.join(' ');
  }

  function gcd(a, b) {
    let x = Math.abs(a);
    let y = Math.abs(b);
    while (y) {
      const t = x % y;
      x = y;
      y = t;
    }
    return x || 1;
  }

  /** 由宽高推导画幅，例如 1280×720 → 16:9 */
  /** 生成方式展示名，用于参数摘要 */
  function engineLabel(options) {
    const src = options || {};
    if (src.engine !== 'seedance') return t('video.production.options.engine.code2video');
    return t('video.production.options.engine.seedanceLabel', {
      model: t(seedanceModelOf(src.seedanceModel).labelKey)
    });
  }

  function ratioOfSize(width, height) {
    const w = Math.max(1, Math.round(Number(width) || 0));
    const h = Math.max(1, Math.round(Number(height) || 0));
    const d = gcd(w, h);
    const key = (w / d) + ':' + (h / d);
    return RATIO_ALIASES[key] || key;
  }

  function ratioPresetOf(width, height) {
    const ratio = ratioOfSize(width, height);
    return RATIO_PRESETS.find((item) => item.ratio === ratio) || null;
  }

  function resolutionsOf(ratio) {
    const preset = RATIO_PRESETS.find((item) => item.ratio === ratio);
    return preset ? preset.resolutions : [];
  }

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function hasText(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function statusOf(project) {
    return String((project && project.status) || 'draft');
  }

  function sessionOf(project) {
    return (project && project.session && typeof project.session === 'object') ? project.session : null;
  }

  function outputsOf(project) {
    return project && Array.isArray(project.outputs) ? project.outputs : [];
  }

  function scenesOf(project) {
    const sb = project && project.storyboard;
    return sb && Array.isArray(sb.scenes) ? sb.scenes : [];
  }

  function scenesTotal(project) {
    const sum = scenesOf(project).reduce((n, s) => n + Math.max(0, Number(s && s.durationSec) || 0), 0);
    if (sum) return sum;
    const sb = project && project.storyboard;
    return Math.max(0, Number(sb && sb.totalDurationSec) || 0);
  }

  function targetDuration(project) {
    const p = project || {};
    const brief = p.brief || {};
    const direct = Number(p.targetDuration || brief.targetDuration) || 0;
    if (direct) return direct;
    const platform = String(((p.intake || {}).answers || {}).platform || '');
    const minutes = platform.match(/(\d+)\s*分钟/);
    if (minutes) return Number(minutes[1]) * 60;
    const seconds = platform.match(/(\d+)\s*秒/);
    return seconds ? Number(seconds[1]) : 0;
  }

  function optionsOf(project) {
    const p = project || {};
    const raw = (p.options && typeof p.options === 'object') ? p.options : {};
    const preset = RATIO_PRESETS.find((item) => item.ratio === raw.ratio);
    const width = Math.max(360, Math.round(Number(raw.width) || (preset && preset.width) || 1920));
    const height = Math.max(360, Math.round(Number(raw.height) || (preset && preset.height) || 1080));
    const ratio = String(raw.ratio || '').trim() || ratioOfSize(width, height);
    return {
      ratio,
      width,
      height,
      engine: ENGINES.indexOf(String(raw.engine || '')) >= 0 ? String(raw.engine) : DEFAULT_ENGINE,
      seedanceModel: SEEDANCE_MODELS.some((item) => item.value === raw.seedanceModel)
        ? raw.seedanceModel : DEFAULT_SEEDANCE_MODEL,
      voiceover: raw.voiceover !== false,
      subtitles: raw.subtitles !== false,
      music: raw.music === true,
      confirmedAt: String(raw.confirmedAt || '').trim()
    };
  }

  function optionsConfirmed(project) {
    return !!optionsOf(project).confirmedAt;
  }

  function resolutionText(project) {
    const o = optionsOf(project);
    return o.width + ' × ' + o.height;
  }

  function onOff(value) {
    return value ? t('video.production.options.on') : t('video.production.options.off');
  }

  function ratioText(project) {
    return optionsOf(project).ratio;
  }

  /** 已上传并挂载到制作会话的参考文件 */
  function mountsOf(project) {
    const list = project && project.brief && Array.isArray(project.brief.mounts) ? project.brief.mounts : [];
    return list.filter((item) => item && item.mountPath);
  }

  function materialList(project) {
    const src = (project && project.source) || {};
    const files = Array.isArray(src.files) ? src.files : [];
    const list = files.map((f) => String((f && (f.rel || f.name || f.path)) || '')).filter(Boolean);
    if (hasText(src.pastedText)) list.push(t('video.production.plan.pasted'));
    return list;
  }

  function keyConfigured() {
    const s = window.VideoStore;
    return !(s && s.status && s.status.keyConfigured === false);
  }

  function hasSession(project) {
    const s = sessionOf(project);
    return !!(s && (s.id || s.attemptId || s.clientJobId));
  }

  function requestIdOf(project) {
    const p = project || {};
    const r = p.receipt || {};
    const err = projectError(project) || {};
    return String(err.requestId || err.request_id || r.requestId || r.xRequestId || r['x-request-id'] || '').trim();
  }

  function projectError(project) {
    const p = project || {};
    const s = p.session || {};
    const list = [p.error, s.error, p.receipt && p.receipt.error];
    return list.find((item) => item && typeof item === 'object' && (item.code || item.message)) || null;
  }

  function normalizeCode(code) {
    const upper = String(code || '').trim().toUpperCase();
    return CODE_ALIASES[upper] || upper;
  }

  function errorTextOf(code, err) {
    const key = 'video.production.error.' + code;
    const text = t(key);
    if (text !== key) return text;
    return String((err && err.message) || '').trim() || t('video.production.error.generic');
  }

  function responseErrorText(res, failKey) {
    const code = normalizeCode(res && res.error && res.error.code);
    if (code) {
      if (PRODUCTION_CODES.indexOf(code) >= 0) return t('video.production.error.' + code);
      const genericKey = 'video.err.' + code;
      const generic = t(genericKey);
      if (generic !== genericKey) return generic;
    }
    const msg = res && res.error && res.error.message;
    return String(msg || '').trim() || t(failKey || 'video.production.error.generic');
  }

  function sessionLabel(status) {
    const raw = String(status || '').toLowerCase();
    if (!raw) return t('video.production.session.none');
    const key = SESSION_ALIASES[raw];
    const text = key ? t('video.production.session.' + key) : '';
    return text || raw;
  }

  function statusDesc(status) {
    const key = 'video.production.state.' + status + '.desc';
    const text = t(key);
    return text === key ? t('video.production.state.draft.desc') : text;
  }

  function isTracking(session) {
    if (!session) return false;
    if (typeof session.tracking === 'boolean') return session.tracking;
    if (session.tracking && typeof session.tracking === 'object') return session.tracking.active !== false;
    return true;
  }

  function fmtTime(value) {
    const d = new Date(String(value || ''));
    if (Number.isNaN(d.getTime())) return '';
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0')).join(':');
  }

  function elapsedText(project) {
    const session = sessionOf(project);
    const start = session && session.createdAt ? new Date(session.createdAt).getTime() : 0;
    if (!start || !Number.isFinite(start)) return '--:--';
    const total = Math.max(0, Math.floor((Date.now() - start) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function sortedMessages(project) {
    const list = project && Array.isArray(project.messages) ? project.messages.slice() : [];
    list.sort((a, b) => String((a && a.processedAt) || '').localeCompare(String((b && b.processedAt) || '')));
    return list.filter((m) => m && typeof m === 'object').slice(-20);
  }

  /** 最近工具动态（按开始时间倒序，最多 8 条） */
  function activitiesOf(project) {
    const list = project && Array.isArray(project.activities) ? project.activities.filter(Boolean).slice() : [];
    list.sort((a, b) => String((b && b.startedAt) || '').localeCompare(String((a && a.startedAt) || '')));
    return list.slice(0, 8);
  }

  function activityLabel(name) {
    const raw = String(name || '').trim();
    if (!raw) return t('video.production.activity.tool');
    const key = 'video.production.activity.' + raw;
    const text = t(key);
    return text === key ? raw : text;
  }

  /** 中间产物：按创建时间倒序 */
  function artifactsOf(project) {
    const list = project && Array.isArray(project.artifacts) ? project.artifacts.filter(Boolean).slice() : [];
    list.sort((a, b) => String((b && b.createdAt) || '').localeCompare(String((a && a.createdAt) || '')));
    return list;
  }

  function fileUrl(file) {
    const value = String(file || '').replace(/\\/g, '/');
    if (!value) return '';
    const prefix = /^[a-zA-Z]:\//.test(value) ? 'file:///' : 'file://';
    try { return prefix + encodeURI(value); } catch (_) { return ''; }
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    if (n > 0) return n + ' B';
    return '';
  }

  function needsReply(project) {
    if (statusOf(project) === 'needs_attention') return true;
    const list = sortedMessages(project);
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i];
      if (String(m.type || '') && String(m.type) !== 'agent.message') continue;
      return /确认|补充|材料|confirm|supplement|material/i.test(String(m.text || ''));
    }
    return false;
  }

  function canStartHere(project, newVersion) {
    const status = statusOf(project);
    if (status === 'draft') return true;
    if (status === 'failed') return !!newVersion || !hasSession(project);
    return false;
  }

  function stateSignature(project) {
    const p = project || {};
    const s = p.session || {};
    return [
      p.id, p.status, p.step, p.updatedAt, s.id, s.status, s.tracking, s.lastCheckedAt,
      Array.isArray(p.messages) ? p.messages.length : 0,
      Array.isArray(p.activities) ? p.activities.length : 0,
      Array.isArray(p.artifacts) ? p.artifacts.length : 0,
      Array.isArray(p.outputs) ? p.outputs.length : 0,
      mountsOf(p).length,
      String((p.result && p.result.url) || '')
    ].join('|');
  }

  window.VideoProductionModel = {
    TONES, RATIO_PRESETS, ratioOfSize, ratioPresetOf, resolutionsOf,
    ENGINES, SEEDANCE_MODELS, SEEDANCE_RATIOS, seedanceSpec, engineHint, engineLabel, seedanceModelOf,
    t, esc, hasText, statusOf, sessionOf, outputsOf, scenesOf, scenesTotal,
    targetDuration, ratioText, optionsOf, optionsConfirmed, resolutionText, onOff,
    materialList, mountsOf, keyConfigured, hasSession, requestIdOf,
    projectError, normalizeCode, errorTextOf, responseErrorText, sessionLabel, statusDesc,
    isTracking, fmtTime, elapsedText, sortedMessages, activitiesOf, activityLabel,
    artifactsOf, fileUrl, formatBytes, needsReply, canStartHere, stateSignature
  };
})();
