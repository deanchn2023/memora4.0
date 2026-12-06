'use strict';

/**
 * DeckCraft 任务工作目录准备：必须在豆包工作区内，素材/模板词法文件复制到此。
 */

const fs = require('fs');
const path = require('path');
const workspace = require('../doubao-cli/workspace');
const projects = require('./projects');

const MAX_MATERIALS = 20;
const MAX_MATERIAL_BYTES = 50 * 1024 * 1024;

function safeName(name, fallback = '材料') {
  return String(name || fallback).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || fallback;
}

/** 生成任务工作目录：按天归档到 deck/projects/<YYYY-MM-DD>/<jobId> */
function prepareWorkDir(job) {
  const root = workspace.ensureRoot();
  const key = job.projectKey || projects.dateKey(job.createdAt);
  const base = projects.ensureProject(root, key);
  const dir = path.join(base, job.id);
  fs.mkdirSync(path.join(dir, 'materials'), { recursive: true });
  job.projectKey = key;
  job.projectName = projects.projectNameOf(key);
  job.workDir = dir;
  return dir;
}

/** 品牌包：把 Logo 实体复制到工作目录，返回可见路径 */
function prepareBrand(job, brand) {
  if (!brand) return null;
  const out = {
    font: String(brand.font || ''),
    footer: String(brand.footer || ''),
    colors: Array.isArray(brand.colors) ? brand.colors.slice(0, 6) : [],
    logoPath: ''
  };
  if (brand.logoPath) {
    try {
      if (fs.statSync(brand.logoPath).isFile()) {
        const dir = path.join(job.workDir, 'brand');
        fs.mkdirSync(dir, { recursive: true });
        const ext = path.extname(brand.logoPath).toLowerCase() || '.png';
        const dest = path.join(dir, `logo${ext}`);
        fs.copyFileSync(brand.logoPath, dest);
        out.logoPath = dest;
      }
    } catch (e) {
      console.warn('[Deck] 复制品牌 Logo 失败:', e.message);
    }
  }
  return out;
}

/** 选区重生成：把上一版 PPTX 复制为本次底稿 */
function prepareRegenBase(job) {
  if (!job || !job.baseJobId || !job.baseOutput) return '';
  try {
    if (!fs.statSync(job.baseOutput).isFile()) return '';
    const dest = path.join(job.workDir, 'previous.pptx');
    fs.copyFileSync(job.baseOutput, dest);
    return dest;
  } catch (e) {
    console.warn('[Deck] 复制重生成底稿失败:', e.message);
    return '';
  }
}

function copyMaterials(job) {
  const destDir = path.join(job.workDir, 'materials');
  const metas = Array.isArray(job.materials) ? job.materials : [];
  const out = [];
  const used = new Set();
  const paths = job.materialPaths || [];
  for (let i = 0; i < paths.length; i += 1) {
    const src = paths[i];
    try {
      const st = fs.statSync(src);
      if (!st.isFile()) continue;
      if (st.size > MAX_MATERIAL_BYTES) continue;
      let name = safeName(path.basename(src));
      let n = 1;
      while (used.has(name)) {
        const ext = path.extname(name);
        name = `${path.basename(name, ext)}-${n++}${ext}`;
      }
      used.add(name);
      const dest = path.join(destDir, name);
      fs.copyFileSync(src, dest);
      const meta = metas[i] || {};
      out.push({ name, path: dest, size: st.size, role: meta.role || 'auto' });
    } catch (e) {
      console.warn('[Deck] skip material:', src, e.message);
    }
  }
  return out.slice(0, MAX_MATERIALS);
}

/** 把用户要求学习的上一版 PPTX 复制到本次工作目录，路径挂在反馈条目上 */
function prepareFeedbackDecks(job, feedback) {
  if (!Array.isArray(feedback) || !feedback.length) return [];
  const dir = path.join(job.workDir, 'feedback');
  let count = 0;
  return feedback.map((item) => {
    if (!item || !item.includeDeck || !item.deckFile) return item;
    if (count >= 3) return item;
    try {
      if (!fs.statSync(item.deckFile).isFile()) return item;
      fs.mkdirSync(dir, { recursive: true });
      count += 1;
      const dest = path.join(dir, `feedback-${count}.pptx`);
      fs.copyFileSync(item.deckFile, dest);
      return { ...item, deckPath: dest };
    } catch (e) {
      console.warn('[Deck] 复制反馈 PPTX 失败:', e.message);
      return item;
    }
  });
}

function writeTokens(job, template, store) {
  const target = path.join(job.workDir, 'tokens.json');
  const candidate = path.join(store.templateDir(template.id), 'tokens.json');
  let tokens = null;
  try {
    if (fs.existsSync(candidate)) tokens = JSON.parse(fs.readFileSync(candidate, 'utf8'));
  } catch (_) { /* 损坏则重建 */ }
  if (!tokens) {
    const palette = template.palette || ['#0A84FF', '#1D1D1F', '#F5F5F7', '#FF9F0A', '#34C759'];
    tokens = {
      colors: {
        primary: palette[0],
        secondary: palette[1],
        accent: palette[2] || palette[0],
        bg: template.dark ? '#1C1C1E' : '#FFFFFF',
        text: template.dark ? '#F5F5F7' : '#1D1D1F',
        muted: template.dark ? '#A1A1AA' : '#6E6E73'
      },
      fonts: template.fonts || { heading: 'PingFang SC', body: 'PingFang SC' },
      typeScale: { title: 40, section: 28, body: 18, small: 14 },
      safeMargin: { top: 48, right: 48, bottom: 48, left: 48 },
      radius: 12,
      dark: !!template.dark
    };
  }
  // 用户选定主题色：覆盖主色/辅色/强调色，保留模板版式与明暗
  const theme = Array.isArray(job.theme)
    ? job.theme.filter((c) => /^#[0-9a-f]{6}$/i.test(String(c || ''))).slice(0, 6)
    : [];
  if (theme.length >= 2) {
    tokens.colors = tokens.colors || {};
    tokens.colors.primary = theme[0];
    tokens.colors.secondary = theme[1] || theme[0];
    tokens.colors.accent = theme[2] || theme[0];
    tokens.palette = theme;
  }
  store.writeJson(target, tokens);
  return target;
}

module.exports = {
  MAX_MATERIALS,
  MAX_MATERIAL_BYTES,
  safeName,
  prepareWorkDir,
  prepareBrand,
  prepareRegenBase,
  copyMaterials,
  prepareFeedbackDecks,
  writeTokens
};
