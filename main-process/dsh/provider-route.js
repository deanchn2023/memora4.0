'use strict';

/**
 * DSH 自定义 provider 路由写入
 *
 * dsh 启动时只把 {dshHome}/settings.yaml 的 llm-pi-ai 配置"导入"一次，
 * 之后以 profiles/<profile>/cordis.patch.yml 为准；仅改 settings.yaml
 * 会出现「pi-ai provider "x" has no configured model "y"」。
 * 因此每次轮次开始前把同一份受管路由同时写进 settings.yaml 与 profile patch。
 *
 * 合并原则（重要）：只增不删。
 *  - 只改 Memora 自己的 route（displayName/baseURL/api/apiKeyEnv/窗口等）；
 *  - 已有的 model id 一律保留，只追加缺失的已知模型；
 *  - 用户在 dsh 模型设置页新增的 provider / model / 额外字段原样保留，
 *    避免每次开轮次把用户配置覆盖掉（旧实现整段重写会丢模型和 key 引用）。
 */

const fs = require('fs');
const path = require('path');

const ROUTE_BEGIN = '# >>> memora-dsh-route (managed-by-memora)';
const ROUTE_END = '# <<< memora-dsh-route';
const PATCH_ENTRY_ID = 'llm-pi-ai';
const PROFILES = ['sdk', 'web'];

function buildRouteFields(preset, baseUrl) {
  return [
    `displayName: ${preset?.displayName || 'custom'}`,
    'api: openai-completions',
    `baseURL: ${baseUrl}`,
    'apiKeyEnv: MEMORA_DSH_ROUTE_KEY',
    'defaultContextWindow: 256000',
    'defaultMaxTokens: 16384',
  ];
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function isSkippable(line) {
  const t = String(line || '').trim();
  return !t || t.startsWith('#');
}

/** 收集 [from, to) 内缩进恰为 indent 的 `key:` 子块（含其更深层的所有行） */
function collectBlocks(lines, from, to, indent) {
  const blocks = [];
  let cur = null;
  for (let i = from; i < to; i += 1) {
    const line = lines[i];
    const ind = indentOf(line);
    if (isSkippable(line)) {
      if (cur && ind > indent) cur.end = i + 1;
      continue;
    }
    if (ind === indent && /^[^\s#-][^:]*:/.test(line.trim())) {
      cur = { key: line.trim().replace(/:\s*$/, ''), start: i, end: i + 1 };
      blocks.push(cur);
    } else if (cur && ind > indent) {
      cur.end = i + 1;
    } else if (ind <= indent) {
      cur = null;
    }
  }
  return blocks;
}

/** 从 settings / profile patch 中读取指定 provider 已声明的 model id */
function readModelsFromText(text, routeName) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === `${routeName}:`);
  if (start < 0) return [];
  const p = indentOf(lines[start]);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (isSkippable(lines[i])) continue;
    if (indentOf(lines[i]) <= p) { end = i; break; }
  }
  const ids = [];
  for (let i = start + 1; i < end; i += 1) {
    const m = /^-\s*id:\s*([^\s#]+)/.exec(lines[i].trim());
    if (m) ids.push(m[1].replace(/^["']|["']$/g, '').trim());
  }
  return ids;
}

/**
 * 汇总 route 已存在的 model：settings.yaml + 两个 profile patch。
 * 必须并入 settings.yaml，否则 dsh 启动时用它 sparse-merge 导入 profile patch，
 * 数组语义是整体替换，会把用户在 UI 里给该 provider 新增的 model 冲掉。
 */
function readRouteModels(dshHome, routeName) {
  const files = [
    path.join(dshHome, 'settings.yaml'),
    ...PROFILES.map((p) => path.join(dshHome, 'profiles', p, 'cordis.patch.yml')),
  ];
  const out = [];
  for (const file of files) {
    try { out.push(...readModelsFromText(fs.readFileSync(file, 'utf8'), routeName)); } catch (_) {}
  }
  return out;
}

/** 合并单个 provider 块：覆盖受管字段 + 追加缺失 model，其余原样保留 */
function mergeProviderBlock(blockLines, preset, baseUrl, requiredModels) {
  const p = indentOf(blockLines[0]);
  const child = p + 2;
  const out = blockLines.slice();

  const fields = buildRouteFields(preset, baseUrl);
  const missingFields = [];
  for (const field of fields) {
    const key = field.slice(0, field.indexOf(':'));
    const idx = out.findIndex((l, i) => i > 0 && indentOf(l) === child && l.trim().startsWith(`${key}:`));
    if (idx >= 0) out[idx] = `${' '.repeat(child)}${field}`;
    else missingFields.push(`${' '.repeat(child)}${field}`);
  }
  if (missingFields.length) out.splice(1, 0, ...missingFields);

  const modelsIdx = out.findIndex((l) => indentOf(l) === child && l.trim() === 'models:');
  const itemIndent = child + 2;
  const existing = new Set(
    out.filter((l) => indentOf(l) === itemIndent && /^-\s*id:/.test(l.trim()))
      .map((l) => l.trim().replace(/^-\s*id:\s*/, '').replace(/^["']|["']$/g, '').trim())
  );
  const toAdd = requiredModels.filter((m) => m && !existing.has(m));

  if (modelsIdx < 0) {
    out.push(`${' '.repeat(child)}models:`);
    for (const m of toAdd) out.push(`${' '.repeat(itemIndent)}- id: ${m}`);
    return out;
  }

  // models 子块结束位置（下一个缩进 <= child 的行之前）
  let end = modelsIdx + 1;
  for (let i = modelsIdx + 1; i < out.length; i += 1) {
    if (isSkippable(out[i])) { end = i + 1; continue; }
    if (indentOf(out[i]) <= child) break;
    end = i + 1;
  }
  for (const m of toAdd) {
    out.splice(end, 0, `${' '.repeat(itemIndent)}- id: ${m}`);
    end += 1;
  }
  return out;
}

/** 在 provider 列表中 upsert 受管 route；其他 provider 原样保留 */
function upsertProvider(blocks, routeName, preset, baseUrl, requiredModels, indent) {
  const idx = blocks.findIndex((b) => b.key === routeName);
  if (idx >= 0) {
    blocks[idx].lines = mergeProviderBlock(blocks[idx].lines, preset, baseUrl, requiredModels);
  } else {
    const pad = ' '.repeat(indent);
    const block = [
      `${pad}${routeName}:`,
      ...buildRouteFields(preset, baseUrl).map((l) => `${pad}  ${l}`),
      `${pad}  models:`,
      ...requiredModels.map((m) => `${pad}    - id: ${m}`),
    ];
    blocks.push({ key: routeName, lines: block });
  }
  return blocks;
}

/** 同步 settings.yaml（顶层 llm-pi-ai 段；只增不删） */
function syncSettings(dshHome, routeName, preset, baseUrl, models) {
  const settingsPath = path.join(dshHome, 'settings.yaml');
  let existing = '';
  try { existing = fs.readFileSync(settingsPath, 'utf8'); } catch (_) {}

  // 先摘掉旧的受管标记注释，避免重写后残留/重复
  const clean = existing.split('\n').filter((l) => l !== ROUTE_BEGIN && l !== ROUTE_END);
  const lines = clean;
  const secStart = lines.findIndex((l) => /^llm-pi-ai:\s*$/.test(l));

  let next;
  if (secStart < 0) {
    const padNew = existing && !existing.endsWith('\n') ? '\n' : '';
    next = `${existing}${padNew}${ROUTE_BEGIN}\nllm-pi-ai:\n  providers:\n${upsertProvider([], routeName, preset, baseUrl, models, 4)
      .flatMap((b) => b.lines).join('\n')}\n${ROUTE_END}\n`;
  } else {
    let secEnd = lines.length;
    for (let i = secStart + 1; i < lines.length; i += 1) {
      if (isSkippable(lines[i])) continue;
      if (indentOf(lines[i]) === 0) { secEnd = i; break; }
    }
    const provIdx = lines.findIndex((l, i) => i > secStart && i < secEnd && indentOf(l) === 2 && l.trim() === 'providers:');
    const providers = provIdx >= 0
      ? collectBlocks(lines, provIdx + 1, secEnd, 4).map((b) => ({ key: b.key, lines: lines.slice(b.start, b.end) }))
      : [];
    const merged = upsertProvider(providers, routeName, preset, baseUrl, models, 4);
    // llm-pi-ai 段内除 providers 外的其他键（用户可能自行添加）原样保留
    const extraKeys = lines
      .slice(secStart + 1, secEnd)
      .filter((l) => !isSkippable(l) && indentOf(l) === 2 && l.trim() !== 'providers:');

    const section = [
      ROUTE_BEGIN,
      'llm-pi-ai:',
      ...extraKeys,
      '  providers:',
      ...merged.flatMap((b) => b.lines),
      ROUTE_END,
    ];
    next = [...lines.slice(0, secStart), ...section, ...lines.slice(secEnd)].join('\n');
  }
  if (existing.endsWith('\n') && !next.endsWith('\n')) next += '\n';
  writeIfChanged(settingsPath, next, 'settings.yaml');
}

/** 同步各 profile 的 cordis.patch.yml（dsh 实际生效的一层；只增不删） */
function syncProfilePatches(dshHome, routeName, preset, baseUrl, models) {
  for (const profile of PROFILES) {
    const patchPath = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml');
    if (!fs.existsSync(patchPath)) continue;
    let text = '';
    try { text = fs.readFileSync(patchPath, 'utf8'); } catch (_) { continue; }
    const next = upsertPatchEntry(text, routeName, preset, baseUrl, models);
    if (next !== text) fs.writeFileSync(patchPath, next);
  }
}

/** 替换 patch 中 llm-pi-ai 条目（保留其中其他 provider；不存在则追加） */
function upsertPatchEntry(text, routeName, preset, baseUrl, models) {
  // dsh 新建 profile 时 patch 模板是顶层空数组 `[]`；追加块序列前必须移除，
  // 否则 `[]` 与 `- id:` 混用会让整份 YAML 解析失败（dsh web 直接 code=1 退出）。
  const lines = text.split('\n').filter((l) => l.trim() !== '[]');
  const start = lines.findIndex((l) => l.trim() === `- id: ${PATCH_ENTRY_ID}`);
  if (start < 0) {
    const trimmed = text.replace(/\s*$/, '');
    return `${trimmed ? `${trimmed}\n` : ''}${buildPatchEntry(routeName, preset, baseUrl, models)}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^-\s/.test(lines[i]) || lines[i] === '-') { end = i; break; }
  }

  const provIdx = lines.findIndex((l, i) => i > start && i < end && indentOf(l) === 4 && l.trim() === 'providers:');
  const providers = provIdx >= 0
    ? collectBlocks(lines, provIdx + 1, end, 6).map((b) => ({ key: b.key, lines: lines.slice(b.start, b.end) }))
    : [];
  const merged = upsertProvider(providers, routeName, preset, baseUrl, models, 6);
  // 条目内 config 下除 providers 外的其他键原样保留
  const extraKeys = lines
    .slice(start, end)
    .filter((l) => !isSkippable(l) && indentOf(l) === 4 && l.trim() !== 'providers:');

  const entry = [
    `- id: ${PATCH_ENTRY_ID}`,
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    ...extraKeys,
    '    providers:',
    ...merged.flatMap((b) => b.lines),
  ];
  const rebuilt = [...lines.slice(0, start), ...entry, ...lines.slice(end)].join('\n');
  return text.endsWith('\n') && !rebuilt.endsWith('\n') ? `${rebuilt}\n` : rebuilt;
}

/** 新建条目（settings 缺段时使用） */
function buildPatchEntry(routeName, preset, baseUrl, models) {
  return [
    `- id: ${PATCH_ENTRY_ID}`,
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    `${' '.repeat(6)}${routeName}:`,
    ...buildRouteFields(preset, baseUrl).map((l) => `${' '.repeat(8)}${l}`),
    `${' '.repeat(8)}models:`,
    ...models.map((m) => `${' '.repeat(10)}- id: ${m}`),
  ].join('\n');
}

function writeIfChanged(filePath, next, label) {
  let existing = null;
  try { existing = fs.readFileSync(filePath, 'utf8'); } catch (_) {}
  if (existing === next) return false;
  fs.writeFileSync(filePath, next);
  return true;
}

function createProviderRoute(deps) {
  const { presets = {}, knownModels = [], log = console } = deps || {};

  /**
   * 确保 dsh 当前 provider 路由可用（幂等、只增不删）。
   * @param {string} dshHome
   * @param {{provider:string, model:string, baseUrl?:string}} config
   */
  function ensureProviderRoute(dshHome, config) {
    // 官方 provider 走 dsh 内置路由，不写自定义 provider
    if (!config || config.provider === 'deepseek-official') return;
    const preset = presets[config.provider];
    const baseUrl = config.baseUrl || preset?.baseUrl || 'https://api.deepseek.com';
    const routeName = config.provider || 'volcano-ark';

    fs.mkdirSync(dshHome, { recursive: true });
    // 该 provider 的已知模型（预设自带 models 时优先，避免把其他 provider 的模型写进本路由）
    // + 当前选中模型 + 用户在 dsh UI 里给该 route 新增的模型（只增不删）
    const providerModels = Array.isArray(preset?.models) ? preset.models : knownModels;
    const models = [...new Set([
      ...providerModels,
      config.model,
      ...readRouteModels(dshHome, routeName),
    ].filter(Boolean))];
    const settingsChanged = syncSettings(dshHome, routeName, preset, baseUrl, models);
    if (settingsChanged && log && log.log) log.log('[DSH] settings.yaml 已同步 pi-ai 路由');
    syncProfilePatches(dshHome, routeName, preset, baseUrl, models);
  }

  return { ensureProviderRoute };
}

module.exports = { createProviderRoute };
