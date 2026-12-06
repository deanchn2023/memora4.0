'use strict';

/**
 * DeckCraft 任务收尾：把 CLI 产物回收入库（拆解模板 / 生成 PPTX）。
 * 通过工厂注入 store 与 jobs 回调，避免子模块反向 require 装配文件。
 */

const fs = require('fs');
const path = require('path');
const runner = require('../doubao-cli/runner');
const tasks = require('../doubao-cli/tasks');
const { STANDARD_ARCHETYPES } = require('./store');
const { recordVersion } = require('./jobPhase');
const { composeDescription } = require('./templateProfile');

function createFinalizer({ store, fail, finish, readProgress, applyTemplateLearn }) {
  const finalizing = new Set();

  function tailFor(job) {
    try {
      const found = runner.getTask(job.agentTaskId);
      if (!found) return '';
      if (found.stdout) return String(found.stdout).slice(-1200);
      const dir = found.taskDir;
      if (dir) return String(tasks.readOutputs(dir, 4000).stderr || '').slice(-1200);
    } catch (_) { /* ignore */ }
    return '';
  }

  function parseOutlineJson(job, found) {
    const file = path.join(job.workDir, 'outline.json');
    let data = store.readJson(file, null);
    if (data) return data;
    const text = String((found && found.stdout) || '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(text.slice(start, end + 1)); } catch (_) { return null; }
  }

  function normalizeOutline(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.pages)) return null;
    const pages = raw.pages.slice(0, 30).map((p) => {
      if (!p) return null;
      const title = String(p.title || '').trim().slice(0, 80);
      if (!title) return null;
      const bullets = (Array.isArray(p.bullets) ? p.bullets : String(p.bullets || '').split('\n'))
        .map((b) => String(b || '').trim().slice(0, 200)).filter(Boolean).slice(0, 8);
      return { title, bullets, archetype: String(p.archetype || '').trim().slice(0, 40) };
    }).filter(Boolean);
    if (pages.length < 3) return null;
    return { title: String(raw.title || '').trim().slice(0, 120) || pages[0].title, pages };
  }

  function importOutline(job, found) {
    const outline = normalizeOutline(parseOutlineJson(job, found));
    if (!outline) {
      fail(job, 'OUTLINE_EMPTY', `未解析到有效大纲。${tailFor(job) || ''}`.trim());
      return;
    }
    job.outline = outline;
    job.title = outline.title;
    job.pages = outline.pages.map((p, i) => ({
      index: i + 1, title: p.title, archetype: p.archetype, renderMode: '', status: 'done'
    }));
    job.total = job.pages.length;
    job.done = job.pages.length;
    finish(job, 'done', { message: '大纲已生成' });
  }

  function importAnalyzedTemplate(job) {
    const outDir = path.join(job.workDir, 'template');
    const registry = store.readJson(path.join(outDir, 'registry-entry.json'), null);
    if (!registry) {
      fail(job, 'ANALYZE_NO_ENTRY', `拆解未产出 registry-entry.json。${tailFor(job) || ''}`.trim());
      return;
    }
    const dir = store.templateDir(job.templateId);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(outDir)) fs.cpSync(outDir, dir, { recursive: true });
      if (job.sourcePath && fs.existsSync(job.sourcePath)) {
        fs.copyFileSync(job.sourcePath, path.join(dir, 'base.pptx'));
      }
    } catch (e) {
      fail(job, 'ANALYZE_COPY_FAILED', e.message);
      return;
    }
    const archetypes = Array.isArray(registry.archetypes) && registry.archetypes.length
      ? registry.archetypes.map((a) => {
          const key = String(a.key || a.archetype || a);
          const std = STANDARD_ARCHETYPES.find((s) => s.key === key);
          return {
            key,
            label: a.label || (std && std.label) || key,
            track: a.track || a.renderMode || a.render_mode || (std && std.track) || 'slot_fill',
            whenToUse: a.whenToUse || (std && std.whenToUse) || '',
            sourceSlide: a.sourceSlide || a.source_slide_index || null
          };
        })
      : STANDARD_ARCHETYPES.map((a) => ({ ...a, sourceSlide: null }));
    const entry = {
      id: job.templateId,
      name: registry.name || job.sourceName || '我的模板',
      description: String(registry.description || '').trim() || composeDescription(registry),
      source: 'uploaded',
      status: 'ready',
      styleTags: Array.isArray(registry.styleTags) ? registry.styleTags.slice(0, 4) : ['上传'],
      scenarios: Array.isArray(registry.scenarios) ? registry.scenarios.slice(0, 4) : [],
      slideCount: Number(registry.slideCount) || 0,
      aspect: registry.aspect || '16:9',
      palette: Array.isArray(registry.palette) ? registry.palette.slice(0, 6) : [],
      fonts: registry.fonts || { heading: '', body: '' },
      capacity: registry.capacity || { maxColumns: 4, maxRows: 5, maxCharsPerCell: 20, note: '' },
      basePptx: fs.existsSync(path.join(dir, 'base.pptx')) ? 'base.pptx' : null,
      previews: Array.isArray(registry.previews) ? registry.previews : [],
      archetypes,
      updatedAt: Date.now()
    };
    store.saveTemplate(entry);
    let saved = entry;
    if (typeof applyTemplateLearn === 'function') {
      try {
        const r = applyTemplateLearn(job, entry);
        if (r && r.entry) saved = r.entry;
        job.learnTargetsResult = (r && r.results) || null;
      } catch (e) {
        job.learnTargetsResult = { error: e.message };
        console.warn('[Deck] 应用学习方向失败:', e.message);
      }
    }
    if (saved !== entry) store.saveTemplate(saved);
    finish(job, 'done', { resultTemplateId: entry.id, message: '模板已入库' });
  }

  function finalize(job, found) {
    if (!job || finalizing.has(job.id) || job.status === 'done' || job.status === 'failed') return;
    finalizing.add(job.id);
    try {
      if (job.status === 'canceled') {
        finish(job, 'canceled', { message: '已取消' });
        return;
      }
      readProgress(job);
      if (job.type === 'outline') {
        importOutline(job, found);
        return;
      }
      if (job.type === 'analyze') {
        importAnalyzedTemplate(job);
        return;
      }
      const candidates = [];
      if (job.output && job.output.name) candidates.push(path.join(job.workDir, job.output.name));
      candidates.push(path.join(job.workDir, 'output.pptx'));
      try {
        for (const f of fs.readdirSync(job.workDir)) {
          if (!f.toLowerCase().endsWith('.pptx')) continue;
          if (/^previous\.pptx$/i.test(f) || f.startsWith('~$')) continue;
          candidates.push(path.join(job.workDir, f));
        }
      } catch (_) { /* ignore */ }
      const src = candidates.find((p) => {
        try { return fs.statSync(p).isFile(); } catch (_) { return false; }
      });
      if (!src) {
        fail(job, 'NO_OUTPUT', `未找到生成的 PPTX。${tailFor(job) || ''}`.trim());
        return;
      }
      const dest = path.join(store.jobDir(job.id), 'output.pptx');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      const size = fs.statSync(dest).size;
      if (!job.pages.length) {
        job.pages = Array.from({ length: job.total || 0 }, (_, i) => ({
          index: i + 1, title: '', archetype: '', renderMode: '', status: 'done'
        }));
      } else {
        job.pages = job.pages.map((p) => ({ ...p, status: p.status === 'failed' ? 'failed' : 'done' }));
      }
      job.done = job.pages.length;
      job.total = job.pages.length || job.total;
      job.output = { name: 'output.pptx', size };
      recordVersion(store, job);
      finish(job, 'done', { message: '生成完成' });
    } finally {
      finalizing.delete(job.id);
    }
  }

  return { finalize };
}

module.exports = { createFinalizer };
