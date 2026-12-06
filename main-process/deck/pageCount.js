'use strict';

/**
 * 页数约束解析：数字页数 > 「与素材页数一致」>「与模板页数一致」> 默认参考值
 */

const AdmZip = require('adm-zip');

const DEFAULT_PAGES = 12;

function cleanCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(30, Math.max(3, Math.round(n)));
}

function pageLine(query) {
  const m = String(query || '').match(/^\s*页数\s*[:：]\s*([^\n]*)$/m);
  return m ? m[0] : '';
}

function parseNumeric(query) {
  const m = String(query || '').match(/(\d{1,2})\s*(?:页|张|pages?|slides?)/i);
  return m ? cleanCount(m[1]) : 0;
}

function wantsMaterial(line, query) {
  const text = line || query || '';
  return /(素材|原材料|源文件|原稿|内容与素材|PPT|演示文稿)/.test(text) &&
    /(一致|一样|相同|保持|沿用|不变|等同)/.test(text) &&
    /(页数|页码|页)/.test(text);
}

function wantsTemplate(line, query) {
  const text = line || query || '';
  return /模板/.test(text) &&
    /(页数|页码|页)/.test(text) &&
    /(一致|一样|相同|保持|沿用|不变|等同|按)/.test(text);
}

function countPptxSlides(file) {
  if (!file || !/\.pptx$/i.test(file)) return 0;
  try {
    const zip = new AdmZip(file);
    return zip.getEntries().filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.entryName)).length;
  } catch (_) {
    return 0;
  }
}

function resolvePageCount({ query, pageCount, materials, template }) {
  const explicit = cleanCount(pageCount);
  if (explicit) return { count: explicit, source: 'explicit' };
  const numeric = parseNumeric(query);
  if (numeric) return { count: numeric, source: 'explicit' };

  const line = pageLine(query);
  if (wantsMaterial(line, query)) {
    const ppt = (Array.isArray(materials) ? materials : [])
      .find((m) => m && m.path && /\.pptx$/i.test(m.path));
    const n = ppt ? cleanCount(countPptxSlides(ppt.path)) : 0;
    if (n) return { count: n, source: 'material', materialName: ppt.name || '' };
  }
  if (wantsTemplate(line, query)) {
    const n = cleanCount(template && template.slideCount);
    if (n) return { count: n, source: 'template' };
  }
  return { count: DEFAULT_PAGES, source: 'default' };
}

/** 把「页数：内容与素材保持一致」补成明确页数，并在页数硬约束下消除「自动拆页」冲突 */
function normalizeQueryPageLine(query, resolved) {
  if (!resolved || resolved.source === 'default') return query;
  let out = String(query || '');
  if (resolved.source === 'material' || resolved.source === 'template') {
    out = out.replace(/^(\s*页数\s*[:：]\s*)([^\n]*)$/m, (all, prefix, value) => {
      if (/\d/.test(value)) return all;
      const ref = resolved.source === 'material' ? '素材' : '模板';
      return `${prefix}${resolved.count} 页（与${ref}页数一致）`;
    });
  }
  out = out
    .replace(/超出自动拆页，不压缩字号/g, '超出容量时页内精简或分区，不新增页面')
    .replace(/单页超过容量阈值自动拆页/g, '单页超过容量阈值时页内精简或分区，不新增页面');
  return out;
}

module.exports = { resolvePageCount, normalizeQueryPageLine, countPptxSlides, parseNumeric };
