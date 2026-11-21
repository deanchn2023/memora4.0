// ============================================================
// pinyin.js — 中文文件名拼音支持（主进程，纯本地、离线）
//
// 数据：data/pinyin-map.json（{ 音节: "该音节汉字" }），由 pinyin-data
// （github.com/mozillazg/pinyin-data，Unicode 基本汉字区）生成；多音字取首读音。
// 只用于本地检索，不联网、不上传。
// ============================================================

let charMap = null;
const cache = new Map();

function load() {
  if (charMap) return charMap;
  charMap = new Map();
  try {
    // eslint-disable-next-line global-require
    const data = require('./data/pinyin-map.json');
    for (const [syllable, chars] of Object.entries(data)) {
      for (const ch of chars) charMap.set(ch, syllable);
    }
  } catch (e) {
    // 字典缺失时降级为「不做拼音匹配」，不影响名称/路径检索
    console.warn('[Doclib] pinyin map missing:', e.message);
  }
  return charMap;
}

function isCjk(ch) {
  const c = ch.codePointAt(0);
  return c >= 0x4e00 && c <= 0x9fff;
}

function syllableOf(ch) {
  if (cache.has(ch)) return cache.get(ch);
  const v = load().get(ch) || '';
  cache.set(ch, v);
  return v;
}

/**
 * 文本 → { full, initials }
 * 英文/数字原样保留（小写），标点与空白丢弃，汉字转拼音。
 * 例：「周会纪要.pdf」→ { full: 'zhouhuijiyaopdf', initials: 'zhjypdf' }
 */
function pinyinOf(text) {
  let full = '';
  let initials = '';
  for (const ch of String(text || '').toLowerCase()) {
    if (/[a-z0-9]/.test(ch)) { full += ch; initials += ch; continue; }
    if (!isCjk(ch)) continue;
    const s = syllableOf(ch);
    if (!s) continue;
    full += s;
    initials += s[0];
  }
  return { full, initials };
}

module.exports = { pinyinOf, syllableOf, isCjk };
