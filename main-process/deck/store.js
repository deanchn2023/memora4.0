'use strict';

/**
 * DeckCraft（Deck）持久化
 *
 * 目录：
 *   userData/deck/
 *     templates.json            ← 上传模板索引
 *     templates/<id>/           ← entry.json / base.pptx / tokens.json / components/
 *     jobs.json                 ← 任务索引（最近 100 条）
 *     jobs/<jobId>/             ← job.json / output.pptx / materials/
 *
 * 本模块不依赖 electron，userData 由调用方经 getter 注入。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const projects = require('./projects');
const { composeDescription } = require('./templateProfile');

const MAX_JOBS = 100;
const BUILTIN_ASSET_VERSION = 1;

/** 标准页面原型与默认生成轨道 */
const STANDARD_ARCHETYPES = [
  { key: 'cover', label: '封面', track: 'direct_clone', whenToUse: '开场标题页' },
  { key: 'toc', label: '目录', track: 'slot_fill', whenToUse: '内容导航' },
  { key: 'divider', label: '章节页', track: 'direct_clone', whenToUse: '章节过渡' },
  { key: 'company_intro', label: '公司介绍', track: 'slot_fill', whenToUse: '背景与能力' },
  { key: 'architecture', label: '架构图', track: 'dynamic', whenToUse: '系统/流程/关系图' },
  { key: 'comparison_table', label: '对比表', track: 'slot_fill', whenToUse: '方案对比、优劣分析' },
  { key: 'project_plan', label: '项目计划', track: 'slot_fill', whenToUse: '排期、里程碑、风险' },
  { key: 'ending', label: '结尾', track: 'direct_clone', whenToUse: '致谢与联系方式' }
];

const BUILTIN_TEMPLATES = [
  {
    id: 'builtin-volc-light',
    assets: 'volc-light',
    name: '火山引擎 · 浅色',
    styleTags: ['火山引擎', '浅色', '商务'],
    scenarios: ['客户方案', '产品介绍', '案例集'],
    dark: false
  },
  {
    id: 'builtin-volc-dark',
    assets: 'volc-dark',
    name: '火山引擎 · 深色',
    styleTags: ['火山引擎', '深色', '科技'],
    scenarios: ['技术分享', '产品发布', '客户方案'],
    dark: true
  }
].map((t) => ({
  ...t,
  source: 'builtin',
  status: 'ready',
  slideCount: 0,
  aspect: '16:9',
  palette: [],
  fonts: {},
  capacity: {},
  basePptx: null,
  previews: [],
  archetypes: STANDARD_ARCHETYPES.map((a) => ({ ...a, sourceSlide: null })),
  updatedAt: 0
}));

function safeId(prefix, seed) {
  const s = String(seed || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 6);
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}${s ? `_${s}` : ''}`;
}

/** 任务展示名：优先显式标题，其次需求首行，最后模板名 */
function jobTitle(title, query, templateName) {
  const explicit = String(title || '').trim();
  if (explicit) return explicit.slice(0, 60);
  const first = String(query || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
  return (first || templateName || '未命名任务').slice(0, 60);
}

function createDeckStore({ getUserData, getAssetsRoot }) {
  function root() {
    const base = getUserData && getUserData();
    if (!base) throw new Error('userData 不可用');
    return path.join(base, 'deck');
  }

  function assetsRoot() {
    if (typeof getAssetsRoot === 'function') return getAssetsRoot();
    return path.join(__dirname, '..', '..', 'resources', 'deckcraft');
  }

  function ensure() {
    const dir = root();
    fs.mkdirSync(path.join(dir, 'templates'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'jobs'), { recursive: true });
    syncBuiltinAssets();
    return dir;
  }

  function templateDir(id) {
    return path.join(root(), 'templates', String(id || ''));
  }

  function jobDir(id) {
    return path.join(root(), 'jobs', String(id || ''));
  }

  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  /** 首次使用或版本升级时，把随包的内置模板资产（tokens/components/previews）同步到 userData */
  function syncBuiltinAssets() {
    for (const t of BUILTIN_TEMPLATES) {
      const dest = templateDir(t.id);
      const marker = path.join(dest, '.assets-version');
      let ver = 0;
      try { ver = Number(fs.readFileSync(marker, 'utf8')) || 0; } catch (_) { /* 首次 */ }
      if (ver >= BUILTIN_ASSET_VERSION) continue;
      const src = path.join(assetsRoot(), 'builtin', t.assets || t.id);
      if (!fs.existsSync(src)) continue;
      try {
        fs.mkdirSync(dest, { recursive: true });
        for (const name of ['tokens.json', 'registry-entry.json']) {
          const from = path.join(src, name);
          if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dest, name));
        }
        for (const sub of ['components', 'previews']) {
          const from = path.join(src, sub);
          if (!fs.existsSync(from)) continue;
          const to = path.join(dest, sub);
          fs.rmSync(to, { recursive: true, force: true });
          fs.cpSync(from, to, { recursive: true });
        }
        fs.writeFileSync(marker, String(BUILTIN_ASSET_VERSION));
      } catch (e) {
        console.warn('[Deck] 同步内置模板资产失败:', t.id, e.message);
      }
    }
  }

  function previewFiles(dir) {
    try {
      return fs.readdirSync(path.join(dir, 'previews'))
        .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
        .sort()
        .map((f) => `previews/${f}`);
    } catch (_) {
      return [];
    }
  }

  /** 内置模板元数据以随包 registry 为准，叠加用户目录中的资产 */
  function decorateBuiltin(t) {
    const dir = templateDir(t.id);
    const reg = readJson(path.join(dir, 'registry-entry.json'), null) || {};
    return {
      ...t,
      name: reg.name || t.name,
      slideCount: Number(reg.slideCount) || t.slideCount || 0,
      aspect: reg.aspect || t.aspect,
      palette: Array.isArray(reg.palette) && reg.palette.length ? reg.palette : t.palette,
      fonts: reg.fonts || t.fonts,
      capacity: reg.capacity || t.capacity,
      archetypes: Array.isArray(reg.archetypes) && reg.archetypes.length ? reg.archetypes : t.archetypes,
      dark: typeof reg.dark === 'boolean' ? reg.dark : t.dark,
      description: String(reg.description || '').trim() || composeDescription({ ...t, ...reg }),
      previews: previewFiles(dir)
    };
  }

  function readComponents(dir) {
    const out = [];
    try {
      const cdir = path.join(dir, 'components');
      for (const f of fs.readdirSync(cdir)) {
        if (!f.endsWith('.json')) continue;
        const item = readJson(path.join(cdir, f), null);
        if (item) out.push(item);
      }
    } catch (_) { /* 组件目录可选 */ }
    return out;
  }

  function loadTemplate(target) {
    const dir = templateDir(target.id);
    const entry = readJson(path.join(dir, 'entry.json'), null);
    const merged = { ...target, ...(entry || {}) };
    return {
      ...merged,
      description: String(merged.description || '').trim() || composeDescription(merged),
      tokens: readJson(path.join(dir, 'tokens.json'), null),
      components: readComponents(dir)
    };
  }

  function listTemplates() {
    ensure();
    const index = readJson(path.join(root(), 'templates.json'), []);
    const uploaded = Array.isArray(index) ? index.filter((t) => t && t.id && t.source === 'uploaded') : [];
    return [...BUILTIN_TEMPLATES.map(decorateBuiltin), ...uploaded];
  }

  function getTemplate(id) {
    const target = listTemplates().find((t) => t.id === id);
    if (!target) return null;
    return loadTemplate(target);
  }

  function saveTemplate(entry) {
    ensure();
    if (!entry || !entry.id) throw new Error('模板缺少 id');
    const dir = templateDir(entry.id);
    fs.mkdirSync(dir, { recursive: true });
    writeJson(path.join(dir, 'entry.json'), entry);
    const indexFile = path.join(root(), 'templates.json');
    const index = readJson(indexFile, []);
    const list = Array.isArray(index) ? index : [];
    const next = list.filter((t) => t && t.id !== entry.id);
    next.unshift(entry);
    writeJson(indexFile, next);
    return entry;
  }

  function deleteTemplate(id) {
    const target = listTemplates().find((t) => t.id === id);
    if (!target) return { ok: false, error: 'NOT_FOUND' };
    if (target.source === 'builtin') return { ok: false, error: 'BUILTIN' };
    const dir = templateDir(id);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      return { ok: false, error: 'DELETE_FAILED', message: e.message };
    }
    const indexFile = path.join(root(), 'templates.json');
    const index = readJson(indexFile, []);
    writeJson(indexFile, (Array.isArray(index) ? index : []).filter((t) => t && t.id !== id));
    return { ok: true };
  }

  function listJobs(limit = 20) {
    ensure();
    const list = readJson(path.join(root(), 'jobs.json'), []);
    const n = Math.min(Math.max(Number(limit) || 20, 1), MAX_JOBS);
    return (Array.isArray(list) ? list : []).slice(0, n);
  }

  /** 关键字 + 分页检索任务（标题/需求/模板/来源/项目） */
  function searchJobs({ keyword = '', page = 0, pageSize = 8 } = {}) {
    ensure();
    const list = readJson(path.join(root(), 'jobs.json'), []);
    const all = Array.isArray(list) ? list : [];
    const q = String(keyword || '').trim().toLowerCase();
    const filtered = q
      ? all.filter((j) => [j.title, j.query, j.templateName, j.sourceName, j.projectName, j.type]
        .join(' ').toLowerCase().includes(q))
      : all;
    const size = Math.min(Math.max(Number(pageSize) || 8, 1), 50);
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    const current = Math.min(Math.max(Number(page) || 0, 0), pages - 1);
    return {
      jobs: filtered.slice(current * size, current * size + size),
      total: filtered.length,
      page: current,
      pages,
      pageSize: size
    };
  }

  function getJob(id) {
    const job = listJobs(MAX_JOBS).find((j) => j.id === id);
    if (job) return job;
    const file = path.join(jobDir(id), 'job.json');
    return readJson(file, null);
  }

  function saveJob(job) {
    ensure();
    if (!job || !job.id) throw new Error('任务缺少 id');
    job.updatedAt = Date.now();
    writeJson(path.join(jobDir(job.id), 'job.json'), job);
    const indexFile = path.join(root(), 'jobs.json');
    const list = readJson(indexFile, []);
    const next = [job, ...(Array.isArray(list) ? list : []).filter((j) => j && j.id !== job.id)].slice(0, MAX_JOBS);
    writeJson(indexFile, next);
    return job;
  }

  function feedbackFile() {
    return path.join(root(), 'feedback.jsonl');
  }

  /** 任务产物路径：优先 userData 副本，缺失时从工作目录自愈回收入库 */
  function jobOutputPath(job) {
    if (!job || !job.id) return '';
    const dest = path.join(jobDir(job.id), 'output.pptx');
    try {
      if (fs.statSync(dest).isFile()) return dest;
    } catch (_) { /* 尚未入库 */ }
    const src = job.workDir ? path.join(job.workDir, 'output.pptx') : '';
    if (src) {
      try {
        if (fs.statSync(src).isFile()) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
          return dest;
        }
      } catch (_) { /* ignore */ }
    }
    return '';
  }

  /** 保存人工反馈：写入 job 并追加到 feedback.jsonl，供后续同模板生成参考 */
  function saveFeedback({ jobId, text, rating, includeDeck }) {
    ensure();
    const job = getJob(jobId);
    if (!job) return { ok: false, error: 'NOT_FOUND' };
    const wantedDeck = !!includeDeck;
    const deckFile = wantedDeck ? jobOutputPath(job) : '';
    if (wantedDeck && !deckFile) return { ok: false, error: 'NO_OUTPUT' };
    const feedback = {
      text: String(text || '').trim().slice(0, 2000),
      rating: Math.min(5, Math.max(0, Math.round(Number(rating) || 0))),
      includeDeck: wantedDeck,
      deckFile,
      createdAt: Date.now()
    };
    if (!feedback.text && !feedback.rating) return { ok: false, error: 'EMPTY_FEEDBACK' };
    job.feedback = feedback;
    saveJob(job);
    try {
      const line = JSON.stringify({
        jobId: job.id,
        templateId: job.templateId || '',
        templateName: job.templateName || '',
        skill: job.skill || '',
        ...feedback
      });
      fs.appendFileSync(feedbackFile(), `${line}\n`, 'utf8');
    } catch (e) {
      console.warn('[Deck] 写反馈失败:', e.message);
    }
    return { ok: true, feedback };
  }

  /** 读取最近反馈（默认按模板过滤），最多 20 条 */
  function recentFeedback({ templateId, limit = 5 } = {}) {
    let lines = [];
    try {
      lines = fs.readFileSync(feedbackFile(), 'utf8').split('\n').filter(Boolean);
    } catch (_) {
      return [];
    }
    const max = Math.min(Math.max(Number(limit) || 5, 1), 20);
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < max; i -= 1) {
      try {
        const item = JSON.parse(lines[i]);
        if (templateId && item.templateId !== templateId) continue;
        if (!item.text && !item.rating) continue;
        out.push(item);
      } catch (_) { /* 跳过坏行 */ }
    }
    return out.reverse();
  }

  /** 设置同一模板下的最终版本（其余版本取消标记） */
  function markFinal(jobId) {
    ensure();
    const indexFile = path.join(root(), 'jobs.json');
    const list = readJson(indexFile, []);
    if (!Array.isArray(list)) return { ok: false, error: 'NOT_FOUND' };
    const target = list.find((j) => j && j.id === jobId);
    if (!target) return { ok: false, error: 'NOT_FOUND' };
    if (target.status !== 'done') return { ok: false, error: 'NOT_DONE' };
    if (!jobOutputPath(target)) return { ok: false, error: 'NO_OUTPUT' };
    const changed = [];
    for (const j of list) {
      if (!j || j.templateId !== target.templateId) continue;
      const should = j.id === target.id;
      if (!!j.isFinal !== should) {
        j.isFinal = should;
        changed.push(j);
      }
    }
    writeJson(indexFile, list);
    for (const j of changed) writeJson(path.join(jobDir(j.id), 'job.json'), j);
    return { ok: true, job: target };
  }

  function createJobShell({ type, templateId, templateName, query, pageCount, pageCountSource, materials, links, sourceName, skill, outline, title, theme, narrative, illustration, brand, regenPages, baseJobId }) {
    const now = Date.now();
    const projectKey = projects.dateKey(now);
    return {
      id: safeId('job', templateId || type),
      type,
      status: 'queued',
      projectKey,
      projectName: projects.projectNameOf(projectKey),
      templateId: templateId || null,
      templateName: templateName || '',
      title: jobTitle(title, query, templateName),
      query: query || '',
      skill: skill || '',
      narrative: String(narrative || ''),
      illustration: !!illustration,
      brand: brand || null,
      regenPages: Array.isArray(regenPages) ? regenPages.slice(0, 30) : [],
      baseJobId: baseJobId || null,
      outline: outline || null,
      theme: Array.isArray(theme) && theme.length ? theme.slice(0, 6) : null,
      feedback: null,
      isFinal: false,
      pageCount: pageCount || 12,
      pageCountSource: pageCountSource || 'default',
      materials: (materials || []).map((m) => ({
        name: m.name,
        size: m.size || 0,
        path: m.path || '',
        role: m.role || 'auto'
      })),
      links: (links || []).map((l) => ({ name: l.name || '', url: l.url })),
      sourceName: sourceName || '',
      phase: 'queued',
      message: '',
      total: pageCount || 12,
      done: 0,
      pages: [],
      output: null,
      error: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      agentTaskId: null,
      doubaoSessionId: null
    };
  }

  return {
    root,
    ensure,
    templateDir,
    jobDir,
    listTemplates,
    getTemplate,
    saveTemplate,
    deleteTemplate,
    listJobs,
    searchJobs,
    getJob,
    saveJob,
    saveFeedback,
    recentFeedback,
    markFinal,
    jobOutputPath,
    createJobShell,
    newTemplateId: (name) => safeId('tpl', name),
    newJobId: (seed) => safeId('job', seed),
    writeJson,
    readJson
  };
}

module.exports = {
  createDeckStore,
  BUILTIN_TEMPLATES,
  STANDARD_ARCHETYPES
};
