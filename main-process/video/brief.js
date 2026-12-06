'use strict';

/**
 * 知识视频制作说明（brief）拼装
 *
 * 输出恰好为 { title, contentBlocks, warnings }：
 * - 第 1 块是制作要求与逐镜脚本；
 * - 其余每个材料一块，格式「文件：<name>\n<text>」；
 * - 单块 ≤32000 Unicode 字符，总块数 ≤20（材料最多 19 个），标题 ≤255 UTF-8 字节。
 * 本模块纯函数，不读文件、不依赖 electron。
 */

const { optionsOf, seedanceSpec } = require('./options');

const MAX_TEXT_CHARS = 32000;
const MAX_BLOCKS = 20;
const MAX_TITLE_BYTES = 255;
const MAX_MATERIAL_NAME = 160;

function charLength(text) {
  return Array.from(String(text == null ? '' : text)).length;
}

function sliceChars(text, max) {
  const chars = Array.from(String(text == null ? '' : text));
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('');
}

function truncateUtf8(text, maxBytes) {
  const value = String(text == null ? '' : text);
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const ch of value) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

function answer(project, key) {
  const answers = project && project.intake && project.intake.answers;
  const value = answers && answers[key];
  return typeof value === 'string' ? value.trim() : '';
}

function scenesOf(project) {
  const storyboard = project && project.storyboard;
  return storyboard && Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
}

function targetSeconds(project) {
  const brief = project && project.brief && typeof project.brief === 'object' ? project.brief : {};
  const direct = Number(project && project.targetDuration) || Number(brief.targetDuration) || 0;
  if (direct > 0) return Math.round(direct);
  const platform = answer(project, 'platform');
  const minutes = /(\d+(?:\.\d+)?)\s*分钟/.exec(platform);
  if (minutes) return Math.round(Number(minutes[1]) * 60);
  const seconds = /(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i.exec(platform);
  if (seconds) return Math.round(Number(seconds[1]));
  const storyboard = project && project.storyboard;
  const total = Number(storyboard && storyboard.totalDurationSec) || 0;
  return total > 0 ? Math.round(total) : 60;
}

function stringList(value, maxItems, maxChars) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim().slice(0, maxChars))
    .slice(0, maxItems);
}

function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function mountsText(mounts) {
  const list = (Array.isArray(mounts) ? mounts : []).filter((item) => item && item.mountPath);
  if (!list.length) {
    return '素材文件：本次未挂载本地参考文件，仅使用文字需求、素材摘要与分镜脚本制作。';
  }
  return [
    '素材文件（已挂载到云端沙箱，只读；必须直接使用，不得声称无法访问）：',
    ...list.map((item, index) => `${index + 1}. ${String(item.name || '素材').slice(0, 160)}｜` +
      `${item.kind || '素材'}｜${sizeText(item.bytes)}｜${item.mountPath}`),
    '使用规则：',
    '- 视频素材必须按分镜选用并直接剪辑进成片；图片作为对应画面；音频可作为旁白或背景音乐。',
    '- Office 文档内嵌媒体已提取为独立文件（名称中含“/”层级），与原始素材同等可用。',
    '- 文档素材（PDF/Word/PPT/Excel/Markdown/TXT 等）必须读取真实内容后再用于脚本与画面，不得忽略已挂载文档。',
    '- 分镜画面涉及素材内容时，必须优先使用已挂载文件，不得用生成画面替代真实素材。',
    '- 素材与旁白冲突时保留素材真实内容并调整画面，禁止编造素材中不存在的信息。'
  ].join('\n');
}

function sceneLines(scenes) {
  if (!scenes.length) return '（未提供分镜脚本）';
  return scenes.map((scene, index) => {
    const item = scene && typeof scene === 'object' ? scene : {};
    const title = String(item.title || `第 ${index + 1} 镜`).trim();
    const duration = Math.max(1, Math.round(Number(item.durationSec) || 0));
    const narration = String(item.narration || '').trim() || '（旁白为空）';
    const visual = String(item.visual || '').trim() || '（未填写画面描述）';
    const type = String(item.type || '').trim() || '（未指定类型）';
    return [
      `${index + 1}. 标题：${title}｜时长：${duration} 秒｜类型：${type}`,
      `   旁白：${narration}`,
      `   画面：${visual}`
    ].join('\n');
  }).join('\n');
}

function requirementsText({ project, title, scenes, warnings, mounts }) {
  const purpose = answer(project, 'purpose') || '（未填写）';
  const audience = answer(project, 'audience') || '（未填写）';
  const platform = answer(project, 'platform') || '（未指定）';
  const style = answer(project, 'style') || '简洁、信息密度高的技术讲解';
  const takeaway = answer(project, 'takeaway') || '（未填写）';
  const seconds = targetSeconds(project);
  const options = optionsOf(project);
  const ratio = options.ratio;
  const engine = options.engine === 'seedance' ? seedanceSpec(options) : null;
  const engineText = engine
    ? `生成方式：Seedance 视频生成（${engine.modelLabel}，最高 ${engine.maxResolution === '4k' ? '4K' : '1080p'}）；` +
      `调用视频生成接口时使用 ratio=${engine.ratio}、resolution=${engine.resolution}` +
      (engine.ratioSupported ? '' : `（不支持 ${ratio}，按 ${engine.ratio} 生成后裁剪/补边到 ${options.width}×${options.height}）`) +
      (engine.needsScale ? `，生成后缩放到 ${options.width}×${options.height}` : '') +
      '；分镜逐段生成后拼接'
    : `生成方式：Code2Video 代码渲染（默认）；在沙箱内编写渲染工程，画布与导出分辨率固定为 ${options.width}×${options.height}（width=${options.width}、height=${options.height}）`;
  const voiceover = options.voiceover ? '生成' : '不生成（脚本旁白仅用于节奏与字幕）';
  const subtitles = options.subtitles ? '生成' : '不生成';
  const music = options.music ? '生成，音量低于旁白' : '不生成';
  const assumptions = stringList(project && project.assumptions, 10, 300);
  const storyboardWarnings = stringList(project && project.storyboard && project.storyboard.warnings, 5, 200);
  const limits = assumptions.concat(storyboardWarnings);
  const revision = String((project && project.brief && project.brief.revisionNote) || '').trim().slice(0, 2000);

  const sections = [
    '制作要求',
    `1. 主题：${title}（目的：${purpose}）`,
    `2. 受众：${audience}`,
    `3. 平台与目标时长：${platform}；目标时长约 ${seconds} 秒`,
    `4. 画幅与成片参数（硬约束）：${ratio}（${options.width}×${options.height} 像素）；${engineText}；禁止使用工具默认分辨率；旁白配音：${voiceover}；字幕：${subtitles}；背景音乐：${music}`,
    `5. 风格：${style}`,
    `6. 记忆点：${takeaway}`,
    '7. 假设与限制：',
    limits.length ? limits.map((item) => `   - ${item}`).join('\n') : '   - 无额外假设，按分镜脚本执行',
    '8. 逐镜脚本（必须按顺序逐镜制作，不得增删镜头）：',
    sceneLines(scenes)
  ];
  let sectionNo = 9;
  sections.push(`${sectionNo}. ${mountsText(mounts)}`);
  sectionNo += 1;
  if (revision) {
    sections.push(`${sectionNo}. 本版修改要求（必须优先满足，并保持与分镜一致）：\n${revision}`);
    sectionNo += 1;
  }
  sections.push(`${sectionNo}. 交付：生成可直接下载的成片视频；交付前必须用 ffprobe 校验实际宽高必须为 ${options.width}×${options.height}，不一致时必须重新渲染或缩放到该分辨率后再交付，并在回复中报告实际宽高；完成后在回复中给出 https 视频直链（.mp4，保留完整查询参数），不要只给 /mnt/ 内部路径或网盘页面链接。`);
  sectionNo += 1;
  if (warnings.length) sections.push(`${sectionNo}. 生成说明：${warnings.join('；')}`);
  return sections.join('\n');
}

function buildProductionBrief({ project, materials, mounts } = {}) {
  const source = project && typeof project === 'object' ? project : {};
  const brief = source.brief && typeof source.brief === 'object' ? source.brief : {};
  const warnings = [];

  let title = String(source.title || brief.title || '知识视频').trim() || '知识视频';
  const safeTitle = truncateUtf8(title, MAX_TITLE_BYTES).trim();
  if (safeTitle !== title) warnings.push('标题已按 255 字节上限截断');
  title = safeTitle || '知识视频';

  const scenes = scenesOf(source);
  let requirement = requirementsText({ project: source, title, scenes, warnings, mounts });
  if (charLength(requirement) > MAX_TEXT_CHARS) {
    requirement = sliceChars(requirement, MAX_TEXT_CHARS);
    warnings.push('制作要求超出单块上限，已截断');
  }

  const contentBlocks = [{ type: 'text', text: requirement }];
  const usable = (Array.isArray(materials) ? materials : [])
    .filter((item) => item && typeof item.text === 'string' && item.text.trim());
  const maxMaterials = MAX_BLOCKS - 1;
  if (usable.length > maxMaterials) {
    warnings.push(`材料过多，已省略 ${usable.length - maxMaterials} 个`);
  }

  for (const item of usable.slice(0, maxMaterials)) {
    const name = String(item.name || item.path || '未命名材料').trim().slice(0, MAX_MATERIAL_NAME) || '未命名材料';
    let text = `文件：${name}\n${item.text}`;
    if (charLength(text) > MAX_TEXT_CHARS) {
      text = sliceChars(text, MAX_TEXT_CHARS);
      warnings.push(`材料「${name}」超出单块上限，已截断`);
    }
    contentBlocks.push({ type: 'text', text });
  }

  return { title, contentBlocks, warnings };
}

module.exports = { buildProductionBrief };
