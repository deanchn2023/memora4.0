'use strict';

/**
 * DeckCraft Prompt 组装
 *
 * 约定：模块只做变量替换；拆解、大纲、组装、自检由豆包 CLI 执行。
 * 进度通过工作目录下的 deck-progress.json 回传（CLI 每步覆盖写入）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PY_CANDIDATES = [
  process.env.MEMORA_PYTHON,
  path.join(os.homedir(), 'miniconda3', 'bin', 'python3'),
  path.join(os.homedir(), 'miniforge3', 'bin', 'python3'),
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
  '/usr/bin/python3',
  'python3'
].filter(Boolean);

let _pythonCache;
let _pythonCheckedAt = 0;

/** 找一个能 import pptx 的 python3；找不到时退回 python3 由 CLI 自行处理 */
function resolvePython() {
  const now = Date.now();
  if (_pythonCache !== undefined && now - _pythonCheckedAt < 60000) return _pythonCache;
  let found = '';
  for (const cmd of PY_CANDIDATES) {
    try {
      const out = execFileSync(cmd, ['-c', 'import pptx,sys;print(sys.executable)'], {
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'ignore']
      }).toString().trim();
      if (out) { found = out; break; }
    } catch (_) { /* 试下一个 */ }
  }
  _pythonCache = found || 'python3';
  _pythonCheckedAt = now;
  return _pythonCache;
}

/** 随包 skill 目录（开发态与 asar 解包态） */
function resolveSkillDir() {
  const candidates = [
    process.resourcesPath
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'deckcraft')
      : null,
    path.join(__dirname, '..', '..', 'resources', 'deckcraft')
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'scripts', 'build_deck.py'))) return dir;
    } catch (_) { /* 继续 */ }
  }
  return candidates[candidates.length - 1];
}

function q(value) {
  return `"${String(value == null ? '' : value).replace(/"/g, '\\"')}"`;
}

const PROGRESS_CONTRACT = `进度回传（硬性要求）：
- 每完成一个阶段或一页，必须覆盖写入 {{WORK_DIR}}/deck-progress.json（UTF-8，严格 JSON，不要代码围栏）：
  {"phase":"analyze|outline|assemble|selfcheck","message":"一句话状态","total":12,"done":3,"output":"{{OUTPUT_PPTX}}","pages":[{"index":1,"title":"封面","archetype":"cover","renderMode":"direct_clone","status":"done"}]}
- pages 数组按页给出 status：pending | running | done | failed。
- 所有阶段结束时把 phase 改成 done，done 等于 total。`;

function commonRules({ workDir, outputPptx }) {
  return `通用硬约束：
1. 只允许读写 ${workDir} 内的文件，禁止改动输入原件。
2. 坐标、尺寸、字号必须来自真实文件或 tokens，禁止编造。
3. 除明确要求写文件外，stdout 只输出严格 JSON，不要 Markdown 代码围栏。
4. 不确定项写入 warnings，不要静默猜测。
5. 单步失败最多重试 1 次；仍失败则输出 {"status":"failed","reason":"..."}。
6. 最终产物必须是 ${outputPptx}。`;
}

function progressContract(workDir, outputPptx) {
  return PROGRESS_CONTRACT
    .replace(/\{\{WORK_DIR\}\}/g, workDir)
    .replace(/\{\{OUTPUT_PPTX\}\}/g, outputPptx);
}

/** 模板拆解 prompt */
function buildAnalyzePrompt({ workDir, sourcePath, outDir, templateId, learnTargets }) {
  const python = resolvePython();
  const skillDir = resolveSkillDir();
  const analyzeScript = path.join(skillDir, 'scripts', 'analyze_pptx.py');
  const outputPptx = path.join(workDir, 'output.pptx');
  const targets = Array.isArray(learnTargets) && learnTargets.length ? learnTargets : ['layout'];
  const wantStory = targets.includes('storyline');
  const wantKnowledge = targets.includes('knowledge');
  const learnSection = `学习方向（版式始终执行）：
- 版式：必须完成上述 tokens / components / registry-entry 拆解。
- 故事线（${wantStory ? '需要' : '不需要'}）：${wantStory ? `额外写出 ${outDir}/storyline.json，字段：{"title","structure","sections":[{"name","purpose","keyMessage","pageRange"}],"rhythm","sampleOutline":["…"]}；从母版页序中提炼叙事结构与章节节奏，不要编造母版没有的内容。` : '不要生成 storyline.json。'}
- 知识（${wantKnowledge ? '需要' : '不需要'}）：${wantKnowledge ? `额外写出 ${outDir}/knowledge.json，字段：{"title","summary","keyPoints":["…"],"facts":[{"claim","evidence"}],"glossary":[{"term","meaning"}]}；只提取母版中真实出现的事实、数据与术语，evidence 标注来源页码。` : '不要生成 knowledge.json。'}`;
  return `你是 PPT 模板拆解器。把一份母版 PPT 拆成「模板资产包」，供后续按模板生成新 PPT。不要创作内容，只做结构化提取与归类。

输入：
- 母版文件：${sourcePath}
- 工作目录：${workDir}
- 输出目录：${outDir}
- 模板 id：${templateId}
- 学习方向：${targets.join('、')}
- Python：${python}
- 随包分析脚本：${analyzeScript}

步骤：
1. 先执行：
   ${q(python)} ${q(analyzeScript)} --input ${q(sourcePath)} --out ${q(outDir)} --id ${q(templateId)}
   若脚本不可用或失败，再自行用 python-pptx 读取 pptx，产出同样的文件。
2. 提取主题色、字体族与字号层级、页面安全边距、每一页的版式结构与占位符坐标。
3. 每页归类到标准原型之一：cover | toc | divider | company_intro | architecture | comparison_table | project_plan | ending | other。
4. 为每个原型决定轨道 render_mode：direct_clone（固定装饰页）/ slot_fill（原生文本框或表格）/ dynamic（节点数量随内容变化）。
5. 估算容量红线 capacity_limits：每行字数 × 行数；表格页给出最大列数 × 最大行数、单元格最大字数。
6. 写出：
   - ${outDir}/tokens.json
   - ${outDir}/components/<archetype>.json
   - ${outDir}/registry-entry.json（必须含 description 字段：用 100–200 字中文描述模板风格、适用场景、可用版式与容量红线）
   - 可选：${outDir}/previews/<index>.png
7. 用 1 页做试克隆验证；不改动母版。

${learnSection}

${progressContract(workDir, outputPptx)}

${commonRules({ workDir, outputPptx })}

最终 stdout 输出：
{
  "status": "ok",
  "templateId": "${templateId}",
  "slideCount": 0,
  "archetypes": ["cover", "toc"],
  "tokensPath": "${outDir}/tokens.json",
  "componentPaths": ["${outDir}/components/cover.json"],
  "learnTargets": ${JSON.stringify(targets)},
  "confidence": 0.0,
  "warnings": []
}`;
}

/** 素材用途文案：渲染层可编辑，最终在此转成豆包可执行的约束 */
const ROLE_TEXT = {
  auto: '自动判断用途',
  ppt: '可编辑 PPT（可复用其版式与内容，必须保持可编辑）',
  reference: '内容参考（必须先读取并提炼关键信息，不得遗漏）',
  logo: 'Logo（用于封面/页眉品牌标识，保持比例与清晰度）',
  image: '图片素材（按语义选用，禁止拉伸变形）',
  data: '数据表（引用其中真实数据，禁止改写数值）'
};

function materialsText(materials) {
  if (!materials || !materials.length) return '（无素材，按 query 生成）';
  return materials.map((m, i) => {
    const role = ROLE_TEXT[m.role] || ROLE_TEXT.auto;
    return `${i + 1}. ${m.name} → ${m.path}\n   用途：${role}`;
  }).join('\n');
}

function linksText(links) {
  if (!Array.isArray(links) || !links.length) return '';
  return '文档链接（必须先读取/理解，内容不得遗漏）：\n' +
    links.map((l, i) => `${i + 1}. ${l.name ? `${l.name} → ` : ''}${l.url}`).join('\n') + '\n';
}

const NARRATIVE_TEXT = {
  scqa: 'SCQA（情境 Situation → 冲突 Complication → 问题 Question → 答案 Answer）',
  pyramid: '金字塔（结论先行，以上统下，分组归类，逻辑递进）',
  total: '总-分-总（先总览，再分点展开，最后总结回收）',
  golden: '黄金圈（Why 为什么 → How 怎么做 → What 是什么）',
  psb: '问题-方案-收益（Problem 客户痛点 → Solution 方案设计 → Benefit 价值收益）',
  consult: '咨询式（现状 → 洞察 → 方案选项与取舍 → 实施路径 → 收益测算）',
  timeline: '时间线（过去 → 现在 → 未来，按演进阶段组织）',
  bab: '对比式（Before 现状痛点 → After 目标图景 → Bridge 实现路径）',
  star: 'STAR（情境 Situation → 任务 Task → 行动 Action → 结果 Result）'
};

function narrativeText(narrative) {
  const text = NARRATIVE_TEXT[String(narrative || '')];
  return text ? `叙事结构：${text}。各章节与要点按该结构组织，封面/目录/结尾不计入结构约束。\n` : '';
}

function projectText(projectName) {
  return projectName ? `归档项目：${projectName}（本任务属于该项目，标题中保留该归属）。\n` : '';
}

function brandText(brand) {
  if (!brand) return '';
  const lines = [];
  if (brand.logoPath) lines.push(`- Logo：${brand.logoPath}（固定放在封面与页眉，保留安全区，禁止拉伸/改色）`);
  if (brand.font) lines.push(`- 字体：${brand.font}（标题与正文按此字体族，保持字号层级）`);
  if (brand.footer) lines.push(`- 页脚：${brand.footer}（每页固定位置，含页码）`);
  if (Array.isArray(brand.colors) && brand.colors.length >= 2) {
    lines.push(`- 品牌色：主色 ${brand.colors[0]}；辅色 ${brand.colors[1]}${brand.colors[2] ? `；强调色 ${brand.colors[2]}` : ''}`);
  }
  if (!lines.length) return '';
  return '品牌包（硬性规范，优先级高于模板默认值）：\n' + lines.join('\n') + '\n\n';
}

function regenText({ regenPages, previousPath, note }) {
  const pages = Array.isArray(regenPages) ? regenPages.filter((n) => Number.isFinite(Number(n))) : [];
  if (!pages.length) return '';
  const list = pages.map((n) => String(Number(n)).padStart(2, '0')).join('、');
  const base = previousPath
    ? `- 以 ${previousPath} 为底稿：复制后只替换目标页内容，其余页保持原样。`
    : '- 无上一版底稿时，按已确认大纲重新组装，但仍只改动目标页。';
  const requirement = String(note || '').trim();
  return `本次为定向重生成（只改指定页）：\n- 目标页：${list}\n${base}\n` +
    (requirement ? `- 用户本次修改要求：${requirement}\n` : '') +
    '- 未选中的页面不得改写、不得重排、不得改配色；输出仍写入最终产物路径。\n\n';
}

/** 配图要求：仅描述风格与使用边界，具体出图交给所选的豆包技能 */
function illustrationText(enabled) {
  if (!enabled) return '';
  return `配图要求（用户已勾选生成配图）：
- 使用当前技能能力为内容页生成配图/示意图，风格必须与模板主题色、字体气质一致；优先抽象图形、场景插画或高质量实拍，避免与文字争夺注意力。
- 每页最多 1 张主图，禁止拉伸变形，保持安全区；配图缺失时用几何图形或色块替代，不要留空白。
- 只生成服务于内容表达的配图，不添加与主题无关的装饰图；技能不支持出图时用图形占位并在 warnings 说明，不得伪造图片路径。

`;
}

/** 演讲者备注硬性要求：写入 pptx 的 notes，不占用页面正文 */
function speakerNotesRule(regenPages) {
  const scope = Array.isArray(regenPages) && regenPages.length ? '本次重做的每一页' : '每一页';
  return `${scope}都必须在演讲者备注（notes）中写入可直接照读的讲稿：口语化，60–120 字，与页面标题和要点一致；封面与结束页也要写，不得只写关键词。`;
}

/** 页数约束：显式数字/与素材或模板一致时升级为硬约束 */
function pageCountText(job, count, hasOutline) {
  if (hasOutline) return `页数：${count}（严格按已确认大纲）`;
  if (job.pageCountSource && job.pageCountSource !== 'default') {
    return `目标页数：${count} 页（硬约束：包含封面与结束页，必须恰好 ${count} 页，不得增删；信息过多时页内压缩或拆分要点，不新增页面）`;
  }
  return `参考页数：${count}（仅作参考，按内容调整）`;
}

function pageRuleText(job, count) {
  if (job.pageCountSource && job.pageCountSource !== 'default') {
    return `严格输出 ${count} 页：第 1 页为 cover，最后 1 页为 ending，章节页计入总页数；不得增删页，禁止通过新增页面承载内容。`;
  }
  return '页数 3–30 页；第 1 页为封面，最后 1 页为结束页，内容较多时插入章节页。';
}

/** 放在 prompt 最前，避免长需求中的「自动拆页」覆盖页数约束 */
function hardPageNote(job) {
  if (!job || !job.pageCountSource || job.pageCountSource === 'default') return '';
  return `【最高优先级·页数硬约束】最终必须恰好 ${job.pageCount || 12} 页（含封面与结束页），不得增删；用户需求中任何「自动拆页/拆页」表述与页数冲突时，一律以本条为准，改为页内精简或分区。\n\n`;
}

/** 大纲生成 prompt：只产出可编辑大纲，不生成 PPT */
function buildOutlinePrompt({ workDir, job, template, materials, links }) {
  const outputJson = path.join(workDir, 'outline.json');
  const archetypes = (template.archetypes || [])
    .map((a) => `${a.key}（${a.label || a.key}）`)
    .join('、') || 'cover、toc、divider、company_intro、architecture、comparison_table、project_plan、ending';
  return `${hardPageNote(job)}你是 PPT 大纲策划。根据用户需求、素材与文档链接规划演示文稿大纲；本阶段只输出大纲，不要生成 PPT。

${projectText(job.projectName)}模板：${template.name}
- 模板页数：${template.slideCount || 0} 页（仅作参考，不要求与模板页数一致）
- 可用页型：${archetypes}

用户需求：
${job.query || '生成一份结构完整的演示文稿'}
${narrativeText(job.narrative)}${pageCountText(job, job.pageCount || 12, false)}

素材（已复制到工作目录，可引用）：
${materialsText(materials)}
${linksText(links)}
${brandText(job.brand)}执行规则：
1. ${pageRuleText(job, job.pageCount || 12)}
2. 每页 title 不超过 20 字；bullets 2–5 条，每条不超过 40 字；archetype 只能从上方页型中选择。
3. 必须覆盖用户需求与文档链接中的关键信息，不得遗漏。
4. 只允许读写 ${workDir} 内的文件。
5. 最终把 JSON 写入 ${outputJson}，并在 stdout 输出同一 JSON（不要 Markdown 代码围栏）。

JSON 结构：
{
  "title": "演示文稿标题",
  "pages": [
    { "title": "封面标题", "bullets": ["副标题或要点"], "archetype": "cover" }
  ]
}

硬约束：最终 JSON 必须能被 JSON.parse 解析；不确定内容写入 bullets，不要编造外部数据。`;
}

/** 持续学习：目标样本与历史学习结论注入生成 prompt */
function learningText({ learnNotes, learningTargetPath }) {
  if (!learnNotes && !learningTargetPath) return '';
  const lines = ['持续学习要求：'];
  if (learningTargetPath) {
    lines.push(`- 目标样本（人工纠正版，只读）：${learningTargetPath}`);
    lines.push('  先分析该样本的版式、容量、故事线与信息密度，按同等水准生成；禁止照抄其内容，只学习结构与表达方式。');
  }
  if (learnNotes) lines.push(learnNotes);
  return lines.join('\n') + '\n\n';
}

/** 生成 prompt */
function buildGeneratePrompt({
  workDir, job, template, templateAssets, tokensPath, materials, links, skill,
  feedback, outline, theme, narrative, illustration, brand, regenPages, regenNote, previousPath, projectName,
  learnNotes, learningTargetPath
}) {
  const python = resolvePython();
  const skillDir = resolveSkillDir();
  const buildScript = path.join(skillDir, 'scripts', 'build_deck.py');
  const outputPptx = path.join(workDir, 'output.pptx');
  const basePptx = templateAssets && templateAssets.basePptx ? templateAssets.basePptx : '';
  const componentsDir = templateAssets && templateAssets.componentsDir ? templateAssets.componentsDir : '';
  const hasBase = !!basePptx;
  const skillNote = skill
    ? `指定技能：本次任务必须优先使用 \`/${skill}\` 技能完成；若该技能不适用于当前模板，在 warnings 中说明后按下方规则继续。\n`
    : '';
  const outlinePages = outline && Array.isArray(outline.pages)
    ? outline.pages.filter((p) => p && p.title)
    : [];
  const pageCount = outlinePages.length || Number(job.pageCount) || 12;
  const outlineNote = outlinePages.length
    ? '已确认大纲（用户已确认，必须严格按页序与页数生成，不得增删页）：\n' +
      outlinePages.map((p, i) => {
        const bullets = Array.isArray(p.bullets) ? p.bullets.filter(Boolean) : [];
        return `${i + 1}. ${p.title}` + (bullets.length ? '\n   - ' + bullets.join('\n   - ') : '');
      }).join('\n') + '\n\n'
    : '';
  const themeColors = Array.isArray(theme)
    ? theme.filter((c) => /^#[0-9a-f]{6}$/i.test(String(c || ''))).slice(0, 6)
    : [];
  const themeNote = themeColors.length >= 2
    ? '主题色（用户已选定，覆盖模板默认主色/辅色/强调色，版式与明暗保持不变）：\n' +
      `- 主色 ${themeColors[0]}\n- 辅色 ${themeColors[1] || themeColors[0]}\n` +
      (themeColors[2] ? `- 强调色 ${themeColors[2]}\n` : '') +
      '生成时优先使用 tokens.json 中已写入的颜色，并检查文字与背景对比度。\n\n'
    : '';
  const feedbackNote = Array.isArray(feedback) && feedback.length
    ? '历史人工反馈（来自同一模板的过往生成，必须优先修正）：\n' +
      feedback.map((f, i) => {
        const text = String(f.text || '').replace(/\s+/g, ' ').slice(0, 300);
        const meta = [];
        if (f.skill) meta.push(`技能 /${f.skill}`);
        if (f.rating) meta.push(`评分 ${f.rating}/5`);
        const deck = f.deckPath ? `；用户要求参考上一版 PPTX：${f.deckPath}` : '';
        return `${i + 1}. ${text}${meta.length ? `（${meta.join('；')}）` : ''}${deck}`;
      }).join('\n') + '\n\n'
    : '';
  return `${hardPageNote(job)}你是 PPT 组装器。按页面计划把内容写入模板，生成最终 pptx。禁止重新设计版式。

${skillNote}${projectText(projectName)}模板：
- 名称：${template.name}
- 类型：${template.source === 'builtin' ? '系统内置模板' : '用户上传模板'}
- 母版：${hasBase ? basePptx : '（无母版，按 tokens 确定性生成）'}
- tokens：${tokensPath}
- 组件目录：${componentsDir || '（无）'}
- 页型：${(template.archetypes || []).map((a) => `${a.key}:${a.track}`).join(', ')}

用户需求：
${job.query || '生成一份结构完整的演示文稿'}
${outlinePages.length ? `页数：${pageCount}（严格按已确认大纲）` : pageCountText(job, pageCount, false)}

${outlineNote}${narrativeText(narrative)}${themeNote}${brandText(brand)}${illustrationText(illustration)}${regenText({ regenPages, previousPath, note: regenNote })}${feedbackNote}${learningText({ learnNotes, learningTargetPath })}素材（已复制到工作目录，可引用）：
${materialsText(materials)}
${linksText(links)}
执行规则：
1. ${Array.isArray(regenPages) && regenPages.length
    ? '只重做目标页，其余页保持与底稿一致；'
    : (outlinePages.length ? '严格按已确认大纲逐页组装，不得增删页；' : (job.pageCountSource && job.pageCountSource !== 'default'
      ? pageRuleText(job, pageCount)
      : '先生成受约束大纲：第 1 页 cover，最后 1 页 ending，每 3–4 页内容插入 divider；'))}只能使用模板已有 archetype；${outlinePages.length || (job.pageCountSource && job.pageCountSource !== 'default') ? '容量超限时在页内精简或分区，不新增页面。' : '超限直接拆页，不压缩字号。'}
2. 若母版与组件可用：优先 direct_clone / slot_fill；无法固定的图形才走 dynamic。
3. 若无母版或克隆失败：使用随包确定性生成器（推荐 P0 路径）：
   ${q(python)} ${q(buildScript)} --tokens ${q(tokensPath)} --out ${q(outputPptx)} --title ${q(job.templateName || template.name)} --pages ${pageCount} --query ${q(job.query || '')}
   生成器会按 tokens 产出 16:9 PPTX；如需更贴近母版，可在其输出上继续调整。
4. 组装后逐页检查文字溢出、元素越界、Logo 遮挡；最多修正 1 轮。
5. 每完成一页就更新进度文件。
6. ${speakerNotesRule(regenPages)}

${progressContract(workDir, outputPptx)}

${commonRules({ workDir, outputPptx })}

最终 stdout 输出：
{
  "status": "ok",
  "outputPath": "${outputPptx}",
  "pages": [{ "index": 1, "archetype": "cover", "renderMode": "direct_clone", "status": "done" }],
  "fixes": [],
  "warnings": []
}`;
}

module.exports = {
  resolvePython,
  resolveSkillDir,
  buildAnalyzePrompt,
  buildOutlinePrompt,
  buildGeneratePrompt
};
