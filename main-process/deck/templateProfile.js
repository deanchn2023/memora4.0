'use strict';

/**
 * 模板解析画像：可编辑描述 + 供 LLM 使用的结构化模板约束
 */

const HEX_RE = /^#[0-9a-f]{6}$/i;

function cleanList(value, max, len) {
  return (Array.isArray(value) ? value : [])
    .map((v) => String(v || '').trim().slice(0, len))
    .filter(Boolean)
    .slice(0, max);
}

function paletteOf(t) {
  return cleanList(t && t.palette, 6, 9).filter((c) => HEX_RE.test(c)).map((c) => c.toUpperCase());
}

function fontOf(t) {
  const fonts = (t && t.fonts) || {};
  return {
    heading: String(fonts.heading || '').trim(),
    body: String(fonts.body || '').trim()
  };
}

function capacityText(t) {
  const cap = (t && t.capacity) || {};
  const parts = [];
  if (cap.maxColumns || cap.maxRows) parts.push(`${cap.maxColumns || '?'} 列 × ${cap.maxRows || '?'} 行`);
  if (cap.maxCharsPerCell) parts.push(`单元格 ≤ ${cap.maxCharsPerCell} 字`);
  if (cap.tightestCjkCharsPerLine) parts.push(`每行中文 ≤ ${cap.tightestCjkCharsPerLine} 字`);
  if (cap.smallestFontPt) parts.push(`最小字号 ${cap.smallestFontPt}pt`);
  if (cap.nativeTables) parts.push(`原生表格 ${cap.nativeTables} 个`);
  if (cap.note) parts.push(String(cap.note).slice(0, 120));
  return parts.join('；') || '未标注';
}

function archetypeList(t) {
  return (Array.isArray(t && t.archetypes) ? t.archetypes : [])
    .map((a) => ({
      key: String((a && a.key) || ''),
      label: String((a && a.label) || (a && a.key) || ''),
      track: String((a && a.track) || ''),
      whenToUse: String((a && a.whenToUse) || '')
    }))
    .filter((a) => a.key || a.label)
    .slice(0, 20);
}

function composeDescription(t) {
  const tags = cleanList(t && t.styleTags, 6, 20).filter((tag) => tag !== '上传');
  const scenarios = cleanList(t && t.scenarios, 6, 40);
  const palette = paletteOf(t);
  const fonts = fontOf(t);
  const archetypes = archetypeList(t);
  const pages = Number(t && t.slideCount) ? `${Number(t.slideCount)} 页` : '';
  const aspect = String((t && t.aspect) || '16:9');
  const background = t && t.dark ? '深色' : '浅色';
  const layout = archetypes.map((a) => a.label).join('、');
  return `这是一套${pages ? `${pages}、` : ''}${aspect} ${background}底的${tags.length ? tags.join('、') : '通用商务'}模板${scenarios.length ? `，适合${scenarios.join('、')}等场景` : ''}。主题色为 ${palette.join('、') || '未提取'}；标题字体 ${fonts.heading || '未提取'}，正文字体 ${fonts.body || '未提取'}。可用版式包括 ${layout || '通用版式'}。容量红线：${capacityText(t)}。`;
}

/** 供需求校正 LLM 使用的模板画像；描述优先，结构化字段补充硬约束 */
function profileText(t) {
  if (!t) return '（未提供模板）';
  const palette = paletteOf(t);
  const fonts = fontOf(t);
  const archetypes = archetypeList(t);
  const lines = [
    `模板名称：${String(t.name || '未命名')}`,
    `模板解析描述：${String(t.description || '').trim() || composeDescription(t)}`,
    `风格标签：${cleanList(t.styleTags, 6, 20).join('、') || '未标注'}`,
    `适用场景：${cleanList(t.scenarios, 6, 40).join('、') || '未标注'}`,
    `画幅与页数：${String(t.aspect || '16:9')} / ${Number(t.slideCount) || '未知'} 页 / ${t.dark ? '深色' : '浅色'}底`,
    `主题色：${palette.join('、') || '未提取'}`,
    `字体：标题 ${fonts.heading || '未提取'}；正文 ${fonts.body || '未提取'}`,
    `容量红线：${capacityText(t)}`
  ];
  if (archetypes.length) {
    lines.push('可用版式：');
    archetypes.forEach((a) => {
      lines.push(`- ${a.label || a.key}（${a.track || '未知轨道'}）${a.whenToUse ? `：${a.whenToUse}` : ''}`);
    });
  }
  return lines.join('\n');
}

module.exports = { composeDescription, profileText, capacityText, paletteOf, fontOf, archetypeList };
