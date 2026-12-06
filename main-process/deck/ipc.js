'use strict';

/**
 * DeckCraft IPC（deck:*）
 *
 * 只做参数校验与通道接线；存储、队列、CLI 执行分别在 store.js / jobs.js。
 */

const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell } = require('electron');
const locate = require('../doubao-cli/locate');
const { createDeckStore } = require('./store');
const { createDeckJobs } = require('./jobs');
const { resolvePython, resolveSkillDir } = require('./prompts');
const advisor = require('./advisor');
const skills = require('./skills');
const { jobDefs } = require('./ipcJobs');
const { libraryDefs } = require('./ipcLibrary');
const { normalizeLearnTargets } = require('./learnTargets');
const { learnDefs } = require('./ipcLearn');

const MAX_PPTX_BYTES = 120 * 1024 * 1024;
const MAX_MATERIAL_BYTES = 50 * 1024 * 1024;
const MAX_QUERY = 4000;
const MATERIAL_ROLES = new Set(['auto', 'ppt', 'reference', 'logo', 'image', 'data']);
const NARRATIVES = new Set(['scqa', 'pyramid', 'total', 'golden', 'psb', 'consult', 'timeline', 'bab', 'star']);
const HEX_RE = /^#[0-9a-f]{6}$/i;
const { resolvePageCount, normalizeQueryPageLine } = require('./pageCount');

function mimeOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'application/octet-stream';
}

/** 按文件类型/文件名推断素材用途，用户可在界面中修改 */
function guessRole(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  const base = path.basename(String(file || '')).toLowerCase();
  if (/(logo|标志|徽标|brandmark)/.test(base) && ['.png', '.jpg', '.jpeg', '.webp', '.svg'].includes(ext)) return 'logo';
  if (ext === '.pptx' || ext === '.ppt') return 'ppt';
  if (['.png', '.jpg', '.jpeg', '.webp', '.svg'].includes(ext)) return 'image';
  if (['.xlsx', '.xls', '.csv'].includes(ext)) return 'data';
  if (['.pdf', '.docx', '.doc', '.txt', '.md'].includes(ext)) return 'reference';
  return 'auto';
}

function cleanRole(role, file) {
  return MATERIAL_ROLES.has(role) ? role : guessRole(file);
}

/** 主题色：至少 2 个、最多 6 个合法 hex；非法返回 null（跟随模板） */
function normalizeTheme(theme) {
  if (!Array.isArray(theme)) return null;
  const colors = theme
    .map((c) => String(c || '').trim().toUpperCase())
    .filter((c) => HEX_RE.test(c))
    .slice(0, 6);
  return colors.length >= 2 ? colors : null;
}

/** 品牌包快照：只接受合法字段，Logo 路径失效则丢弃 */
function normalizeBrand(brand) {
  if (!brand || typeof brand !== 'object') return null;
  const out = {
    logoPath: String(brand.logoPath || '').trim().slice(0, 1000),
    font: String(brand.font || '').trim().slice(0, 80),
    footer: String(brand.footer || '').trim().slice(0, 120),
    colors: normalizeTheme(brand.colors) || []
  };
  if (out.logoPath) {
    try { if (!fs.statSync(out.logoPath).isFile()) out.logoPath = ''; } catch (_) { out.logoPath = ''; }
  }
  if (!out.logoPath && !out.font && !out.footer && !out.colors.length) return null;
  return out;
}

/** 校验并规范化大纲（来自 CLI 或用户编辑） */
function normalizeOutline(raw, fallback) {
  const src = raw && Array.isArray(raw.pages) && raw.pages.length ? raw : fallback;
  if (!src || !Array.isArray(src.pages)) return null;
  const pages = src.pages.slice(0, 30).map((p, i) => ({
    title: String((p && p.title) || '').trim().slice(0, 80) || `第 ${i + 1} 页`,
    archetype: String((p && p.archetype) || '').trim().slice(0, 40),
    bullets: (Array.isArray(p && p.bullets) ? p.bullets : [])
      .map((b) => String(b || '').trim().slice(0, 200)).filter(Boolean).slice(0, 8)
  }));
  if (pages.length < 3) return null;
  return { title: String(src.title || '').trim().slice(0, 120) || pages[0].title, pages };
}

function registerDeck({ getMainWindow, getWindows, getUserData, getNotebook }) {
  const store = createDeckStore({ getUserData, getAssetsRoot: () => resolveSkillDir() });
  store.ensure();
  const jobs = createDeckJobs({ store, getWindows, getUserData, getNotebook });

  try {
    if (jobs.recover()) console.log('[Deck] recovered interrupted jobs');
  } catch (e) {
    console.error('[Deck] recover error:', e.message);
  }

  function publicTemplate(t) {
    if (!t) return null;
    const { tokens, components, ...rest } = t;
    return {
      ...rest,
      tokens: tokens || null,
      components: Array.isArray(components) ? components.slice(0, 20) : []
    };
  }

  /** 技能列表 + 使用频次；defaultSkill 取使用次数最多的技能 */
  function skillsPayload(refresh) {
    const counts = new Map();
    for (const job of store.listJobs(100)) {
      if (!job || job.type !== 'generate' || !job.skill) continue;
      counts.set(job.skill, (counts.get(job.skill) || 0) + 1);
    }
    let defaultSkill = '';
    let best = 0;
    for (const [name, count] of counts) {
      if (count > best) {
        best = count;
        defaultSkill = name;
      }
    }
    const list = skills.list({ refresh }).map((s) => ({ ...s, usage: counts.get(s.name) || 0 }));
    return { skills: list, defaultSkill };
  }

  /** 校验生成/大纲任务的公共入参 */
  function cleanJobPayload(p) {
    const templateId = String((p && p.templateId) || '');
    const query = String((p && p.query) || '').trim().slice(0, MAX_QUERY);
    const skill = skills.normalizeSkill(p && p.skill);
    if (!templateId) return { ok: false, error: 'NO_TEMPLATE' };
    if (!query) return { ok: false, error: 'NO_QUERY' };
    if (skill === null) return { ok: false, error: 'INVALID_SKILL' };
    const materials = (Array.isArray(p && p.materials) ? p.materials : [])
      .filter((m) => m && typeof m.path === 'string' && m.path)
      .slice(0, 20)
      .map((m) => ({
        path: path.resolve(m.path),
        name: String(m.name || path.basename(m.path)),
        size: Number(m.size) || 0,
        role: cleanRole(m.role, m.path)
      }));
    const links = [];
    for (const raw of (Array.isArray(p && p.links) ? p.links : []).slice(0, 20)) {
      const url = String((raw && raw.url) || '').trim();
      if (!url || url.length > 2000) continue;
      try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
        links.push({ url, name: String((raw && raw.name) || '').trim().slice(0, 120) || u.hostname });
      } catch (_) { /* 非法链接跳过 */ }
    }
    const template = templateId ? store.getTemplate(templateId) : null;
    const resolved = resolvePageCount({ query, pageCount: p && p.pageCount, materials, template });
    return {
      ok: true,
      templateId,
      query: normalizeQueryPageLine(query, resolved),
      pageCount: resolved.count,
      pageCountSource: resolved.source,
      materials,
      links,
      skill,
      theme: normalizeTheme(p && p.theme),
      narrative: NARRATIVES.has(String((p && p.narrative) || '')) ? String(p.narrative) : '',
      illustration: !!(p && p.illustration),
      brand: normalizeBrand(p && p.brand)
    };
  }

  const defs = [
    ...learnDefs({
      store,
      jobs,
      getMainWindow,
      defaultSkillOf: () => skillsPayload(false).defaultSkill || ''
    }),
    {
      channel: 'deck:status',
      fn: async () => {
        let cli = { installed: false, loggedIn: false, version: '' };
        try {
          const st = await locate.getStatusAsync({ force: false });
          cli = {
            installed: !!st.installed,
            loggedIn: !!st.loggedIn,
            version: st.version || '',
            bin: st.bin || ''
          };
        } catch (_) { /* CLI 探测失败不阻断模块 */ }
        return {
          ok: true,
          cli,
          python: resolvePython(),
          skillDir: resolveSkillDir(),
          workRoot: require('../doubao-cli/workspace').getRoot()
        };
      }
    },
    {
      channel: 'deck:list-skills',
      fn: (_e, p) => ({ ok: true, ...skillsPayload(!!(p && p.refresh)) })
    },
    {
      channel: 'deck:save-feedback',
      fn: (_e, p) => {
        const jobId = String((p && p.jobId) || '');
        if (!jobId) return { ok: false, error: 'NO_JOB' };
        const text = String((p && p.text) || '').trim().slice(0, 2000);
        const rating = Math.min(5, Math.max(0, Math.round(Number(p && p.rating) || 0)));
        if (!text && !rating) return { ok: false, error: 'EMPTY_FEEDBACK' };
        const r = store.saveFeedback({ jobId, text, rating, includeDeck: !!(p && p.includeDeck) });
        if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'SAVE_FAILED' };
        return { ok: true, feedback: r.feedback, job: jobs.get(jobId) };
      }
    },
    {
      channel: 'deck:set-final-version',
      fn: (_e, p) => {
        const r = store.markFinal(String((p && p.id) || ''));
        if (!r || !r.ok) return r || { ok: false, error: 'FAILED' };
        return { ok: true, job: jobs.get(r.job.id) };
      }
    },
    {
      channel: 'deck:list-templates',
      fn: () => ({ ok: true, templates: store.listTemplates().map(publicTemplate) })
    },
    {
      channel: 'deck:get-template',
      fn: (_e, p) => {
        const t = store.getTemplate(String((p && p.id) || ''));
        if (!t) return { ok: false, error: 'NOT_FOUND' };
        return { ok: true, template: publicTemplate(t) };
      }
    },
    {
      channel: 'deck:import-template',
      fn: async (_e, p) => {
        const win = getMainWindow && getMainWindow();
        const r = await dialog.showOpenDialog(win || undefined, {
          title: '选择要拆解的 PPTX 模板',
          buttonLabel: '开始拆解',
          properties: ['openFile'],
          filters: [{ name: 'PowerPoint', extensions: ['pptx'] }]
        });
        if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: true, canceled: true };
        const file = r.filePaths[0];
        try {
          const st = fs.statSync(file);
          if (!st.isFile()) return { ok: false, error: 'NOT_FILE' };
          if (st.size > MAX_PPTX_BYTES) return { ok: false, error: 'FILE_TOO_LARGE', message: '模板不能超过 120MB' };
        } catch (e) {
          return { ok: false, error: 'STAT_FAILED', message: e.message };
        }
        const job = jobs.enqueueAnalyze({
          sourcePath: file,
          sourceName: path.basename(file, path.extname(file)),
          learnTargets: normalizeLearnTargets(p && p.learnTargets)
        });
        return { ok: true, job };
      }
    },
    {
      channel: 'deck:delete-template',
      fn: (_e, p) => store.deleteTemplate(String((p && p.id) || ''))
    },
    {
      channel: 'deck:reanalyze-template',
      fn: (_e, p) => {
        const id = String((p && p.id) || '');
        const t = store.getTemplate(id);
        if (!t || t.source !== 'uploaded') return { ok: false, error: 'NOT_UPLOADED' };
        const base = t.basePptx ? path.join(store.templateDir(id), t.basePptx) : '';
        if (!base || !fs.existsSync(base)) return { ok: false, error: 'NO_BASE_PPTX' };
        const job = jobs.enqueueAnalyze({
          sourcePath: base,
          sourceName: t.name || id,
          templateId: id,
          learnTargets: normalizeLearnTargets(p && p.learnTargets)
        });
        return { ok: true, job };
      }
    },
    {
      channel: 'deck:pick-materials',
      fn: async () => {
        const win = getMainWindow && getMainWindow();
        const r = await dialog.showOpenDialog(win || undefined, {
          title: '选择生成 PPT 的素材',
          buttonLabel: '添加素材',
          properties: ['openFile', 'multiSelections'],
          filters: [
            { name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'docx', 'doc', 'xlsx', 'xls', 'csv', 'pptx', 'txt', 'md'] },
            { name: '全部文件', extensions: ['*'] }
          ]
        });
        if (r.canceled || !r.filePaths) return { ok: true, canceled: true, files: [] };
        const files = r.filePaths.slice(0, 20).map((file) => {
          let size = 0;
          try { size = fs.statSync(file).size; } catch (_) { /* ignore */ }
          return { path: file, name: path.basename(file), size, role: guessRole(file) };
        }).filter((f) => f.size <= MAX_MATERIAL_BYTES);
        return { ok: true, canceled: false, files };
      }
    },
    {
      channel: 'deck:add-materials',
      fn: (_e, p) => {
        const files = [];
        const seen = new Set();
        for (const raw of (Array.isArray(p && p.paths) ? p.paths : []).slice(0, 40)) {
          if (typeof raw !== 'string' || !raw) continue;
          const file = path.resolve(raw);
          if (seen.has(file)) continue;
          seen.add(file);
          try {
            const st = fs.statSync(file);
            if (!st.isFile() || st.size > MAX_MATERIAL_BYTES) continue;
            files.push({ path: file, name: path.basename(file), size: st.size, role: guessRole(file) });
          } catch (_) { /* 不存在或无权限的文件跳过 */ }
        }
        return { ok: true, files: files.slice(0, 20) };
      }
    },
    {
      channel: 'deck:generate',
      fn: (_e, p) => {
        const c = cleanJobPayload(p);
        if (!c.ok) return c;
        const r = jobs.enqueueGenerate({
          templateId: c.templateId,
          query: c.query,
          pageCount: c.pageCount,
          pageCountSource: c.pageCountSource,
          materials: c.materials,
          links: c.links,
          skill: c.skill,
          theme: c.theme,
          narrative: c.narrative,
          illustration: c.illustration,
          brand: c.brand
        });
        return r && r.ok ? { ok: true, job: r.job } : { ok: false, error: (r && r.error) || 'ENQUEUE_FAILED' };
      }
    },
    {
      channel: 'deck:create-outline',
      fn: (_e, p) => {
        const c = cleanJobPayload(p);
        if (!c.ok) return c;
        const r = jobs.enqueueOutline({
          templateId: c.templateId,
          query: c.query,
          pageCount: c.pageCount,
          pageCountSource: c.pageCountSource,
          materials: c.materials,
          links: c.links,
          skill: c.skill,
          theme: c.theme,
          narrative: c.narrative,
          illustration: c.illustration,
          brand: c.brand
        });
        return r && r.ok ? { ok: true, job: r.job } : { ok: false, error: (r && r.error) || 'ENQUEUE_FAILED' };
      }
    },
    {
      channel: 'deck:adapt-query',
      fn: (_e, p) => {
        const query = String((p && p.query) || '').trim().slice(0, MAX_QUERY);
        if (!query) return { ok: false, error: 'NO_QUERY' };
        const tpl = (p && p.templateId) ? store.getTemplate(String(p.templateId)) : null;
        return advisor.adaptRequirement({ query, template: tpl });
      }
    },
    {
      channel: 'deck:optimize-query',
      fn: (_e, p) => {
        const query = String((p && p.query) || '').trim().slice(0, MAX_QUERY);
        if (!query) return { ok: false, error: 'NO_QUERY' };
        const tpl = (p && p.templateId) ? store.getTemplate(String(p.templateId)) : null;
        return advisor.optimizeQuery({ query, template: tpl, illustration: !!(p && p.illustration) });
      }
    },
    {
      channel: 'deck:suggest-themes',
      fn: (_e, p) => {
        const template = store.getTemplate(String((p && p.templateId) || ''));
        if (!template) return { ok: false, error: 'TEMPLATE_NOT_FOUND' };
        let logoPath = '';
        const raw = String((p && p.logoPath) || '').trim();
        if (raw) {
          try { if (fs.statSync(raw).isFile()) logoPath = raw; } catch (_) { /* 路径失效则忽略 */ }
        }
        return advisor.suggestThemes({
          template,
          query: String((p && p.query) || '').slice(0, MAX_QUERY),
          logoPath
        });
      }
    },
    {
      channel: 'deck:confirm-outline',
      fn: (_e, p) => {
        const outlineJob = store.getJob(String((p && p.id) || ''));
        if (!outlineJob) return { ok: false, error: 'NOT_FOUND' };
        if (outlineJob.type !== 'outline' || outlineJob.status !== 'done') {
          return { ok: false, error: 'NOT_DONE' };
        }
        const outline = normalizeOutline(p && p.outline, outlineJob.outline);
        if (!outline) return { ok: false, error: 'OUTLINE_INVALID' };
        const illustration = typeof (p && p.illustration) === 'boolean'
          ? !!p.illustration
          : !!outlineJob.illustration;
        return jobs.confirmOutline(outlineJob.id, outline, illustration);
      }
    },
    {
      channel: 'deck:template-preview',
      fn: (_e, p) => {
        const id = String((p && p.id) || '');
        const t = store.listTemplates().find((x) => x.id === id);
        if (!t || !Array.isArray(t.previews) || !t.previews.length) {
          return { ok: false, error: 'NO_PREVIEW' };
        }
        const index = Math.min(Math.max(Number(p && p.index) || 0, 0), t.previews.length - 1);
        const rel = t.previews[index];
        const file = path.isAbsolute(rel) ? rel : path.join(store.templateDir(t.id), rel);
        try {
          const st = fs.statSync(file);
          if (!st.isFile() || st.size > 8 * 1024 * 1024) return { ok: false, error: 'BAD_PREVIEW' };
          const data = fs.readFileSync(file);
          return {
            ok: true,
            index,
            total: t.previews.length,
            dataUrl: `data:${mimeOf(file)};base64,${data.toString('base64')}`
          };
        } catch (_) {
          return { ok: false, error: 'NO_PREVIEW' };
        }
      }
    },
    {
      channel: 'deck:open-template-dir',
      fn: async (_e, p) => {
        const t = store.getTemplate(String((p && p.id) || ''));
        if (!t || t.source !== 'uploaded') return { ok: false, error: 'NOT_UPLOADED' };
        const dir = store.templateDir(t.id);
        if (!fs.existsSync(dir)) return { ok: false, error: 'NOT_FOUND' };
        shell.showItemInFolder(dir);
        return { ok: true };
      }
    },
    ...jobDefs({ store, jobs }),
    ...libraryDefs({ store, jobs, getUserData, getAssetsRoot: () => resolveSkillDir() })
  ];

  for (const d of defs) ipcMain.handle(d.channel, d.fn);

  return function dispose() {
    for (const d of defs) {
      try { ipcMain.removeHandler(d.channel); } catch (_) { /* ignore */ }
    }
  };
}

module.exports = { registerDeck };
