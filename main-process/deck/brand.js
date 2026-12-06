'use strict';

/**
 * 品牌包（userData/deck/brand.json）
 *
 * Logo + 字体 + 色板 + 页脚；生成时作为硬性品牌规范注入 prompt。
 * 首次初始化时从随包火山引擎模板的拆解结果（tokens.json）提取字体与品牌色。
 */

const fs = require('fs');
const path = require('path');

const HEX_RE = /^#[0-9a-f]{6}$/i;
const SEED_VERSION = 1;

function cleanColors(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((c) => String(c || '').trim().toUpperCase())
    .filter((c) => HEX_RE.test(c))
    .slice(0, 6);
}

function createBrand({ getUserData, getAssetsRoot }) {
  function root() {
    const base = getUserData && getUserData();
    if (!base) throw new Error('userData 不可用');
    return path.join(base, 'deck');
  }

  function file() {
    return path.join(root(), 'brand.json');
  }

  function marker() {
    return path.join(root(), 'brand.seeded.json');
  }

  function get() {
    try {
      const data = JSON.parse(fs.readFileSync(file(), 'utf8'));
      return {
        logoPath: String((data && data.logoPath) || ''),
        font: String((data && data.font) || '').slice(0, 80),
        footer: String((data && data.footer) || '').slice(0, 120),
        colors: cleanColors(data && data.colors),
        updatedAt: Number(data && data.updatedAt) || 0
      };
    } catch (_) {
      return { logoPath: '', font: '', footer: '', colors: [], updatedAt: 0 };
    }
  }

  function save(payload) {
    const data = {
      logoPath: String((payload && payload.logoPath) || '').trim().slice(0, 1000),
      font: String((payload && payload.font) || '').trim().slice(0, 80),
      footer: String((payload && payload.footer) || '').trim().slice(0, 120),
      colors: cleanColors(payload && payload.colors),
      updatedAt: Date.now()
    };
    const dir = path.dirname(file());
    if (data.logoPath) {
      try {
        if (!fs.statSync(data.logoPath).isFile()) data.logoPath = '';
        else {
          // 首页维护的品牌 Logo 复制到 userData/deck/brand/，避免源文件移动后失效
          const logoDir = path.join(dir, 'brand');
          fs.mkdirSync(logoDir, { recursive: true });
          const ext = path.extname(data.logoPath).toLowerCase() || '.png';
          const dest = path.join(logoDir, `logo${ext}`);
          if (path.resolve(dest) !== path.resolve(data.logoPath)) fs.copyFileSync(data.logoPath, dest);
          data.logoPath = dest;
        }
      } catch (_) {
        data.logoPath = '';
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file()}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file());
    return { ok: true, brand: data };
  }

  /** 从内置火山引擎模板 tokens.json 推导字体与品牌色 */
  function builtinSeed() {
    let tokens = null;
    try {
      const assets = typeof getAssetsRoot === 'function' ? getAssetsRoot() : '';
      for (const name of ['volc-light', 'volc-dark']) {
        const p = path.join(assets, 'builtin', name, 'tokens.json');
        if (fs.existsSync(p)) { tokens = JSON.parse(fs.readFileSync(p, 'utf8')); break; }
      }
    } catch (_) {
      tokens = null;
    }
    if (!tokens) return null;
    const palette = cleanColors(tokens.palette);
    const meta = tokens.colors || {};
    const blue = palette.find((c) => c === '#1664FF') || '';
    const colors = cleanColors([blue || meta.primary, meta.primary, meta.accent])
      .filter((c, i, arr) => arr.indexOf(c) === i)
      .slice(0, 3);
    const fonts = tokens.fonts || {};
    const font = [fonts.heading, fonts.body].filter(Boolean).join(' / ').slice(0, 80);
    if (!font && !colors.length) return null;
    return { logoPath: '', font, footer: '', colors };
  }

  /** 首次初始化：品牌为空时用火山模板拆解结果填充；已有品牌不覆盖 */
  function ensureSeeded() {
    try {
      const current = get();
      const hasData = !!(current.logoPath || current.font || current.footer || current.colors.length);
      // 品牌为空时始终补种（包括旧版本标记已写入但数据为空的情况）
      if (!hasData) {
        const seed = builtinSeed();
        if (seed) save(seed);
      }
      fs.mkdirSync(root(), { recursive: true });
      if (!fs.existsSync(marker())) {
        fs.writeFileSync(marker(), JSON.stringify({ version: SEED_VERSION, seededAt: Date.now() }, null, 2), 'utf8');
      }
    } catch (e) {
      console.warn('[Deck] 品牌包初始化失败:', e.message);
    }
    return get();
  }

  /** 品牌包快照（随任务保存，后续品牌包修改不影响历史任务） */
  function snapshot() {
    const b = get();
    if (!b.logoPath && !b.font && !b.footer && !b.colors.length) return null;
    return b;
  }

  return { get, save, snapshot, ensureSeeded };
}

module.exports = { createBrand, cleanColors };
