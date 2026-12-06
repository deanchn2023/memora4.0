'use strict';

/**
 * 成片参数（分辨率、画幅、旁白、字幕、配乐）
 *
 * 纯函数、不依赖 electron；渲染层与主进程共用同一套默认值。
 * 宽高是主数据，画幅比例由宽高推导，避免出现 9:16 却输出 1920×1080 的矛盾。
 */

const PRESETS = {
  '16:9': { width: 1920, height: 1080 },
  '16:10': { width: 1920, height: 1200 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
  '3:4': { width: 1080, height: 1440 }
};

// 最简比与常用叫法的映射：1920×1200 的最简比是 8:5，统一显示为 16:10
const RATIO_ALIASES = { '8:5': '16:10' };

// 生成引擎：默认 Code2Video（代码渲染），可选 Seedance 视频生成
const ENGINES = {
  code2video: { label: 'Code2Video' },
  seedance: { label: 'Seedance' }
};

// Seedance 模型能力（依据方舟视频生成 API：1.0 系列最高 1080p，2.0/2.5 支持 4K）
const SEEDANCE_MODELS = {
  'seedance-2-5': { label: 'Seedance 2.5', maxResolution: '4k' },
  'seedance-2-0': { label: 'Seedance 2.0', maxResolution: '4k' },
  'seedance-1-0-pro': { label: 'Seedance 1.0 pro', maxResolution: '1080p' }
};
// 官方 ratio 枚举；16:10 不在其中，需要生成后裁剪/补边
const SEEDANCE_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];
const DEFAULT_ENGINE = 'code2video';
const DEFAULT_SEEDANCE_MODEL = 'seedance-2-5';

const DEFAULT_OPTIONS = {
  ratio: '16:9',
  width: 1920,
  height: 1080,
  engine: DEFAULT_ENGINE,
  seedanceModel: DEFAULT_SEEDANCE_MODEL,
  voiceover: true,
  subtitles: true,
  music: false,
  confirmedAt: ''
};

const MIN_SIDE = 360;
const MAX_SIDE = 3840;

function intOf(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? n : 0;
}

function clampSide(value) {
  const n = Math.min(MAX_SIDE, Math.max(MIN_SIDE, intOf(value)));
  return n % 2 === 0 ? n : n - 1;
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

/** 由宽高推导最简画幅，例如 1080×1920 → 9:16 */
function ratioOfSize(width, height) {
  const w = intOf(width);
  const h = intOf(height);
  if (!(w > 0) || !(h > 0)) return DEFAULT_OPTIONS.ratio;
  const d = gcd(w, h);
  const key = `${w / d}:${h / d}`;
  return RATIO_ALIASES[key] || key;
}

function validDate(value) {
  const text = String(value || '').trim().slice(0, 40);
  if (!text) return '';
  return Number.isNaN(Date.parse(text)) ? '' : text;
}

function cleanEngine(value) {
  const key = String(value || '').trim();
  return ENGINES[key] ? key : DEFAULT_ENGINE;
}

function cleanSeedanceModel(value) {
  const key = String(value || '').trim();
  return SEEDANCE_MODELS[key] ? key : DEFAULT_SEEDANCE_MODEL;
}

/**
 * Seedance 生成参数映射：
 * - ratio 不在官方枚举时按 16:9 生成，再裁剪/补边到目标画幅；
 * - resolution 按短边映射到 480p/720p/1080p/4k，模型上限不足时降档；
 * - 2K、16:10 等非官方档位生成后需要缩放到目标宽高。
 */
function seedanceSpec(options) {
  const src = (options && typeof options === 'object') ? options : {};
  const model = cleanSeedanceModel(src.seedanceModel);
  const maxResolution = SEEDANCE_MODELS[model].maxResolution;
  const ratio = String(src.ratio || DEFAULT_OPTIONS.ratio).trim() || DEFAULT_OPTIONS.ratio;
  const ratioSupported = SEEDANCE_RATIOS.indexOf(ratio) >= 0;
  const width = intOf(src.width) || DEFAULT_OPTIONS.width;
  const height = intOf(src.height) || DEFAULT_OPTIONS.height;
  const shortSide = Math.min(width, height);
  let resolution = shortSide <= 480 ? '480p' : (shortSide <= 720 ? '720p' : (shortSide <= 1080 ? '1080p' : '4k'));
  const capped = maxResolution === '1080p' && resolution === '4k';
  if (capped) resolution = '1080p';
  const needsScale = capped || (resolution === '4k' && shortSide < 2160);
  return {
    model,
    modelLabel: SEEDANCE_MODELS[model].label,
    maxResolution,
    ratio: ratioSupported ? ratio : '16:9',
    ratioSupported,
    resolution,
    capped,
    needsScale,
    width,
    height
  };
}

/**
 * 归一化参数：宽高优先；只给画幅时套用预设；都缺省时用 16:9。
 * confirmedAt 有值表示用户已显式确认，不再算“系统默认”。
 */
function normalizeOptions(input) {
  const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const ratioKey = String(src.ratio || '').trim();
  let width = intOf(src.width);
  let height = intOf(src.height);
  if ((!width || !height) && PRESETS[ratioKey]) {
    width = PRESETS[ratioKey].width;
    height = PRESETS[ratioKey].height;
  }
  if (!width || !height) {
    const fallback = PRESETS[ratioKey] || PRESETS[DEFAULT_OPTIONS.ratio];
    width = fallback.width;
    height = fallback.height;
  }
  width = clampSide(width);
  height = clampSide(height);
  return {
    ratio: ratioOfSize(width, height),
    width,
    height,
    engine: cleanEngine(src.engine),
    seedanceModel: cleanSeedanceModel(src.seedanceModel),
    voiceover: src.voiceover !== false,
    subtitles: src.subtitles !== false,
    music: src.music === true,
    confirmedAt: validDate(src.confirmedAt)
  };
}

function optionsOf(project) {
  return normalizeOptions(project && project.options);
}

function ratioOf(project) {
  return optionsOf(project).ratio;
}

function resolutionText(project) {
  const options = optionsOf(project);
  return `${options.width}×${options.height}`;
}

function isConfirmed(project) {
  return !!optionsOf(project).confirmedAt;
}

module.exports = {
  PRESETS,
  ENGINES,
  SEEDANCE_MODELS,
  SEEDANCE_RATIOS,
  DEFAULT_OPTIONS,
  MIN_SIDE,
  MAX_SIDE,
  normalizeOptions,
  optionsOf,
  ratioOf,
  resolutionText,
  seedanceSpec,
  isConfirmed
};
