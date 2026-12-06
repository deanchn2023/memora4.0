'use strict';

/**
 * DeckCraft AI 辅助：需求优化与主题色建议
 *
 * 通过豆包 CLI 执行一次性隐藏任务，不进入 Deck 任务队列；
 * CLI 忙或不可用时对配色给基于模板的兜底方案，需求优化直接返回错误。
 */

const fs = require('fs');
const path = require('path');
const runner = require('../doubao-cli/runner');
const workspace = require('../doubao-cli/workspace');
const { profileText } = require('./templateProfile');

const MAX_QUERY = 4000;
const THEME_TIMEOUT = 150 * 1000;
const OPTIMIZE_TIMEOUT = 120 * 1000;
const ADAPT_TIMEOUT = 120 * 1000;
const HEX_RE = /^#[0-9a-f]{6}$/i;

function assistDir() {
  const dir = path.join(workspace.ensureRoot(), 'deck', 'assist');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function runHidden(prompt, title, timeoutMs) {
  let r;
  try {
    r = await runner.run({
      prompt,
      title,
      cwd: assistDir(),
      source: 'deck',
      hidden: true,
      permissionMode: 'always_allow',
      effort: 'low',
      timeoutMs
    });
  } catch (e) {
    return { ok: false, error: 'SPAWN_FAILED', message: e.message };
  }
  if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'FAILED' };
  let w;
  try {
    w = await runner.wait(r.task.id, timeoutMs);
  } catch (e) {
    return { ok: false, error: 'WAIT_FAILED', message: e.message };
  }
  const text = String((w && w.task && w.task.outputExcerpt) || '');
  if (!w || !w.ok) return { ok: false, error: (w && w.error) || 'FAILED' };
  if (w.task && w.task.status && w.task.status !== 'done') return { ok: false, error: 'EXEC_FAILED' };
  return { ok: true, text };
}

function stripFence(text) {
  return String(text || '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim();
}

/** 取标记行之后的正文；无标记时返回全文 */
function afterMarker(text, marker) {
  const raw = stripFence(text);
  const idx = raw.indexOf(marker);
  return idx >= 0 ? raw.slice(idx + marker.length).trim() : raw;
}

/** 从任意输出中提取第一个合法 JSON 对象/数组 */
function extractJson(text) {
  const raw = stripFence(text);
  for (const pair of [['{', '}'], ['[', ']']]) {
    const start = raw.indexOf(pair[0]);
    const end = raw.lastIndexOf(pair[1]);
    if (start < 0 || end <= start) continue;
    try { return JSON.parse(raw.slice(start, end + 1)); } catch (_) { /* 继续尝试 */ }
  }
  return null;
}

/* ---------- 颜色工具（兜底配色，不依赖外部库） ---------- */

function hexToRgb(hex) {
  const m = HEX_RE.exec(String(hex || ''));
  if (!m) return null;
  const n = parseInt(m[0].slice(1), 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const one = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${one(r)}${one(g)}${one(b)}`.toUpperCase();
}

function rgbToHsl([r, g, b]) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb([h, s, l]) {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const hue = (p, q, t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
}

/** 色相旋转 + 饱和度/亮度微调，输出合法 hex */
function shift(hex, deg, satDelta = 0, lightDelta = 0) {
  const rgb = hexToRgb(hex);
  if (!rgb) return '#0A84FF';
  const [h, s, l] = rgbToHsl(rgb);
  const next = [(h + deg / 360 + 1) % 1, Math.max(0, Math.min(1, s + satDelta)), Math.max(0.06, Math.min(0.94, l + lightDelta))];
  return rgbToHex(...hslToRgb(next));
}

/** 从模板调色板中挑一个最适合做主色的种子色（饱和度优先，避开纯黑/纯白） */
function pickSeed(palette) {
  const list = (Array.isArray(palette) ? palette : []).filter((c) => HEX_RE.test(String(c || '')));
  let best = '';
  let bestScore = -1;
  for (const color of list) {
    const [h, s, l] = rgbToHsl(hexToRgb(color));
    const score = s * (1 - Math.abs(l - 0.5) * 0.8) + (h > 0.5 && h < 0.75 ? 0.05 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = color;
    }
  }
  return best || '#0A84FF';
}

function fallbackThemes(template) {
  const raw = Array.isArray(template && template.palette) ? template.palette : [];
  const base = raw.filter((c) => HEX_RE.test(String(c || '')));
  const seed = pickSeed(base);
  const neutral = template && template.dark ? '#1C1C1E' : '#F5F5F7';
  const groups = [
    { key: 'template', name: '模板原色', colors: (base.length ? base : [seed, neutral]).slice(0, 5) },
    { key: 'analogous', name: '邻近色', colors: [seed, shift(seed, 18), shift(seed, -18), shift(seed, 36), neutral] },
    { key: 'contrast', name: '高对比', colors: [seed, shift(seed, 180), shift(seed, 180, 0, 12), template && template.dark ? '#F5F5F7' : '#111111'] },
    { key: 'soft', name: '柔和', colors: [shift(seed, 0, -0.18, 0.1), shift(seed, 26, -0.12, 0.16), shift(seed, -26, -0.06, 0.06), neutral] }
  ];
  return groups.map((g) => ({ ...g, source: 'heuristic' }));
}

function normalizeThemes(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.themes) ? raw.themes : []);
  const out = [];
  for (const item of list.slice(0, 5)) {
    if (!item) continue;
    const name = String(item.name || '').trim().slice(0, 24);
    const colors = (Array.isArray(item.colors) ? item.colors : [])
      .map((c) => String(c || '').trim().toUpperCase())
      .filter((c) => HEX_RE.test(c))
      .slice(0, 6);
    if (colors.length < 2) continue;
    out.push({ key: '', name: name || `配色 ${out.length + 1}`, colors, source: 'ai' });
  }
  return out;
}

/* ---------- 对外能力 ---------- */

/** 需求优化：按 SMART 结构改写，保留事实，输出 @@QUERY@@ + 正文 */
async function optimizeQuery({ query, template, illustration }) {
  const text = String(query || '').trim().slice(0, MAX_QUERY);
  if (!text) return { ok: false, error: 'NO_QUERY' };
  const illustrationNote = illustration
    ? '\n5. 用户勾选了「生成配图」：在需求末尾追加一行「配图风格：…」，用 40–80 字描述与模板气质、主题色协调的配图风格（如扁平插画 / 实拍质感 / 3D 等）；只描述风格，不得编造具体图片、数据或版权信息。'
    : '';
  const prompt = `你是资深演示文稿策划。把用户需求改写为可直接指导 PPT 生成的 SMART 需求。只输出改写后的需求文本。

用户需求原文：
"""
${text}
"""

要求：
1. 保留原文全部事实、数字、专有名词，不得编造或删减关键约束。
2. 用短行覆盖：主题、页数、面向对象、使用场景、语气、是否使用内部知识库、必须包含、禁止出现。
3. 每行不超过 60 字，总长不超过 1200 字；未提供的信息可以给出合理默认值，但不要杜撰具体数据。
4. 第一行只输出 @@QUERY@@，从第二行开始输出正文，不要任何解释或代码围栏。${illustrationNote}
${template && template.name ? `\n背景：使用模板「${template.name}」。` : ''}`;

  const res = await runHidden(prompt, 'DeckCraft · 需求优化', OPTIMIZE_TIMEOUT);
  if (!res.ok) return res;
  const optimized = afterMarker(res.text, '@@QUERY@@')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim()
    .slice(0, MAX_QUERY);
  if (optimized.length < 10) return { ok: false, error: 'OPTIMIZE_EMPTY' };
  return { ok: true, query: optimized };
}

/** 需求模板按已拆解模板校正：模板描述优先，模板描述明显错误时保留需求原意 */
async function adaptRequirement({ query, template }) {
  const text = String(query || '').trim().slice(0, MAX_QUERY);
  if (!text) return { ok: false, error: 'NO_QUERY' };
  if (!template) return { ok: false, error: 'NO_TEMPLATE' };
  const prompt = `你是资深 PPT 策划与模板适配专家。下面给出一套已拆解模板的硬约束，以及用户点选的需求模板文本。请以模板约束为准校正需求，输出可直接用于该模板生成 PPT 的需求文本。

模板约束（优先级最高）：
"""
${profileText(template)}
"""

需求模板（软模板，优先级较低）：
"""
${text}
"""

校正规则：
1. 保留需求模板中的主题、事实、数字、受众与必须包含/禁止出现项，不得编造。
2. 页数：若需求模板明确给出页数（如 N 页、与素材/原稿页数一致），原样保留该页数要求，不要改成模板页数；只有需求模板未给出页数时，才按模板页数。
3. 页数以外，模板描述与需求模板冲突时以模板描述为准改写：信息密度匹配容量红线；只使用模板已有版式，不要要求模板不具备的页面类型、图表或复杂动画；配色与字体遵循模板主题色、字体。
4. 若模板描述与结构化字段（主题色/字体/容量/版式）明显矛盾，或描述本身存在明显错误，不要采用错误部分，保留需求原意，并以结构化字段为准。
5. 保留需求模板原有的「叙事结构：…」；若与模板版式能力冲突，可调整结构，但不要丢失核心逻辑。
6. 输出仍使用短行格式：主题、页数、面向对象、使用场景、语气、是否使用内部知识库、必须包含、禁止出现；总长不超过 1200 字。
7. 第一行只输出 @@QUERY@@，从第二行开始输出正文；不要解释、不要代码围栏。`;

  const res = await runHidden(prompt, 'DeckCraft · 需求模板校正', ADAPT_TIMEOUT);
  if (!res.ok) return res;
  const adapted = afterMarker(res.text, '@@QUERY@@')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim()
    .slice(0, MAX_QUERY);
  if (adapted.length < 10) return { ok: false, error: 'ADAPT_EMPTY' };
  return { ok: true, query: adapted };
}

/** 主题色建议：优先 AI，失败时回退到基于模板色的 4 组推荐 */
async function suggestThemes({ template, query, logoPath }) {
  const palette = (Array.isArray(template && template.palette) ? template.palette : []).filter((c) => HEX_RE.test(String(c || '')));
  const logo = String(logoPath || '').trim();
  const logoNote = logo
    ? `品牌 Logo：${logo}（先查看图片并提取主色，配色需与 Logo 协调）`
    : '品牌 Logo：（未提供）';
  const prompt = `你是品牌配色设计师。基于模板主题色与用户需求，给出 4 组可选的主题色方案。

模板：${(template && template.name) || '未知'}
模板主题色：${palette.length ? palette.join('、') : '（无，按品牌科技风发挥）'}
模板明暗：${template && template.dark ? '深色底' : '浅色底'}
${logoNote}
用户需求：
${String(query || '').trim().slice(0, 1200) || '（未填写，按模板气质给方案）'}

要求：
1. 每组 4–5 个颜色，必须是合法 #RRGGBB；第 1 个是主色，第 2 个是辅色/次主色，第 3 个是强调色，其余可为中性色或背景色。
2. 深色模板必须保证深底上文字与主色可读；浅色模板必须保证浅底可读，禁止出现白底白字或黑底黑字。
3. 组名 2–8 个字，能体现方案气质（如 科技蓝、沉稳绿、暖砂金）。
4. 只输出严格 JSON 数组，不要代码围栏与任何解释：
[{"name":"科技蓝","colors":["#0A84FF","#1D1D1F","#34C759","#F5F5F7"]}]`;

  const res = await runHidden(prompt, 'DeckCraft · 主题色建议', THEME_TIMEOUT);
  if (res.ok) {
    const themes = normalizeThemes(extractJson(res.text));
    if (themes.length >= 2) return { ok: true, themes, source: 'ai' };
  }
  return {
    ok: true,
    themes: fallbackThemes(template),
    source: 'heuristic',
    warning: res.ok ? 'PARSE_FAILED' : (res.error || 'AI_FAILED')
  };
}

module.exports = { optimizeQuery, adaptRequirement, suggestThemes, normalizeThemes, fallbackThemes };
