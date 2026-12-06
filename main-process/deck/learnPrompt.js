'use strict';

/**
 * 持续学习提示词：目标样本评估 + 学习结论注入。
 * 只负责文本拼装，不碰文件系统。
 */

const { profileText } = require('./templateProfile');

function listText(value, max) {
  return (Array.isArray(value) ? value : [])
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .slice(0, max);
}

/** 历史学习结论：已学到 / 未学到 / 可执行规则 / 用户补充指导 */
function buildLearnNotes(learning) {
  const history = Array.isArray(learning && learning.history) ? learning.history : [];
  if (!history.length) return '';
  const learned = [];
  const notLearned = [];
  const rules = [];
  const guidance = [];
  for (const item of history) {
    listText(item.learned, 8).forEach((t) => learned.push(t));
    listText(item.notLearned, 8).forEach((t) => notLearned.push(t));
    listText(item.learnings, 8).forEach((t) => rules.push(t));
    if (item.guidance) guidance.push(String(item.guidance).slice(0, 500));
  }
  const pick = (arr) => [...new Set(arr)].slice(-12);
  const lines = [];
  if (pick(learned).length) lines.push(`已达成（保持）：\n${pick(learned).map((t) => `- ${t}`).join('\n')}`);
  if (pick(notLearned).length) lines.push(`尚未掌握（本轮优先补齐）：\n${pick(notLearned).map((t) => `- ${t}`).join('\n')}`);
  if (pick(rules).length) lines.push(`可执行规则：\n${pick(rules).map((t) => `- ${t}`).join('\n')}`);
  if (pick(guidance).length) lines.push(`用户补充学习要求（最高优先级）：\n${pick(guidance).map((t) => `- ${t}`).join('\n')}`);
  return lines.join('\n\n');
}

/** 第 N 轮评估 prompt */
function buildEvalPrompt({ evalDir, targetPath, studentPath, round, maxRounds, targetScore, template, learning }) {
  const notes = buildLearnNotes(learning);
  return `你是 PPT 学习评估器。对比「目标样本」与「学员样本」，判断学员是否达到目标水准，并沉淀可执行学习结论。不要修改任何输入文件。

文件：
- 目标样本（人工纠正版，只读）：${targetPath}
- 学员样本（当前生成版）：${studentPath}
- 工作目录：${evalDir}
- 轮次：第 ${round} / ${maxRounds} 轮
- 目标评分：${targetScore}（百分制）

模板画像：
${profileText(template)}

历史学习记录（可为空）：
${notes || '（首轮，无历史记录）'}

步骤：
1. 用 python-pptx 读取两份 PPTX：逐页提取版式类型、文字块数量与容量、字号层级、配色、表格/图表结构、故事线与章节节奏、信息密度、必备注脚。
2. 按维度打分（0–100）：
   - layout：版式选择与结构对齐
   - visual：配色、字号、间距、视觉一致性
   - storyline：叙事结构与章节节奏
   - knowledge：事实、数据、术语表达完整度
   - density：信息密度与容量控制
   - consistency：整体风格一致性
3. 判断 unified：学员是否已与目标达到统一水准（允许内容不同，但版式、结构、表达水准一致）。
4. 写出 ${evalDir}/learn-eval.json（UTF-8，严格 JSON，不要代码围栏）：
{
  "unified": false,
  "overall": 78,
  "dimensions": {"layout": 80, "visual": 76, "storyline": 74, "knowledge": 82, "density": 79, "consistency": 78},
  "learned": ["本轮已对齐的点"],
  "notLearned": ["仍未掌握、下一轮必须补齐的点"],
  "gaps": ["具体差距"],
  "learnings": ["可复用的可执行规则（供写入技能）"],
  "summary": "一句话总结"
}
5. learned / notLearned / gaps / learnings 必须具体、可执行，禁止空泛描述；notLearned 至少 1 条（若完全统一可写空数组）。
6. 只写 ${evalDir} 下的文件；stdout 输出同一 JSON。

最终 stdout 输出同一份 JSON，不要附加解释。`;
}

module.exports = { buildEvalPrompt, buildLearnNotes };
