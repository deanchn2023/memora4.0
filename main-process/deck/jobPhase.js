'use strict';

/**
 * DeckCraft 任务阶段流转
 *
 * 同一份 PPT 的「大纲 → 生成 → 精修」都在同一个 job 内完成：
 * - 保留 job.id / workDir / doubaoSessionId，上下文不脱节；
 * - 大纲确认后原地转为 generate 并入队，不新建顶层任务；
 * - 精修复用上一版产物，每次成功后把版本快照写入 jobs/<id>/versions/。
 */

const fs = require('fs');
const path = require('path');
const { publicJob } = require('./jobsView');

const MAX_VERSIONS = 20;

function outlinePages(outline) {
  return (Array.isArray(outline && outline.pages) ? outline.pages : [])
    .filter((p) => p && p.title)
    .slice(0, 30)
    .map((p, i) => ({
      index: i + 1,
      title: String(p.title || ''),
      archetype: String(p.archetype || ''),
      renderMode: '',
      status: 'pending'
    }));
}

/** 每次成功产出后快照版本，历史产物不与当前 output.pptx 互相覆盖 */
function recordVersion(store, job) {
  if (!job || !job.id) return;
  const latest = store.jobOutputPath(job);
  if (!latest) return;
  const rev = (Number(job.rev) || 0) + 1;
  const dir = path.join(store.jobDir(job.id), 'versions');
  fs.mkdirSync(dir, { recursive: true });
  const rel = `versions/v${rev}.pptx`;
  try {
    fs.copyFileSync(latest, path.join(store.jobDir(job.id), rel));
  } catch (e) {
    console.warn('[Deck] 版本快照失败:', e.message);
    return;
  }
  job.rev = rev;
  job.versions = (Array.isArray(job.versions) ? job.versions : [])
    .filter((v) => v && v.rev !== rev)
    .concat({ rev, file: rel, createdAt: Date.now(), note: String(job.regenNote || '').slice(0, 200) })
    .sort((a, b) => a.rev - b.rev)
    .slice(-MAX_VERSIONS);
}

function createJobPhase({ store, requeue }) {
  /** 大纲确认：同一任务原地进入生成阶段 */
  function confirmOutline(jobId, outline, illustration) {
    const job = store.getJob(jobId);
    if (!job) return { ok: false, error: 'NOT_FOUND' };
    if (job.type !== 'outline' || job.status !== 'done') return { ok: false, error: 'NOT_DONE' };
    const pages = outlinePages(outline);
    if (pages.length < 3) return { ok: false, error: 'OUTLINE_INVALID' };
    job.type = 'generate';
    job.outline = outline;
    job.title = String(outline.title || job.title || '');
    job.pageCount = pages.length;
    job.pageCountSource = 'outline';
    job.pages = pages;
    job.total = pages.length;
    job.regenPages = [];
    job.regenNote = '';
    job.baseJobId = null;
    job.baseOutput = '';
    job.output = null;
    if (!Array.isArray(job.versions)) job.versions = [];
    if (typeof illustration === 'boolean') job.illustration = illustration;
    requeue(job);
    return { ok: true, job: publicJob(job) };
  }

  /** 单页/多页精修：同一任务重跑，保留完整页面列表与历史版本 */
  function revise(jobId, pages, note) {
    const job = store.getJob(jobId);
    if (!job) return { ok: false, error: 'NOT_FOUND' };
    if (job.type !== 'generate' || job.status !== 'done') return { ok: false, error: 'NOT_DONE' };
    const latest = store.jobOutputPath(job);
    if (!latest) return { ok: false, error: 'NO_OUTPUT' };
    const targets = [...new Set(pages)]
      .map((n) => Math.round(Number(n)))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 30)
      .sort((a, b) => a - b);
    if (!targets.length) return { ok: false, error: 'NO_PAGES' };
    job.pages = (Array.isArray(job.pages) ? job.pages : []).map((p) => ({
      ...p,
      status: targets.includes(Number(p.index)) ? 'pending' : 'done'
    }));
    job.regenPages = targets;
    job.regenNote = String(note || '').slice(0, 500);
    job.baseJobId = job.id;
    job.baseOutput = latest;
    job.total = targets.length;
    requeue(job);
    return { ok: true, job: publicJob(job) };
  }

  return { confirmOutline, revise };
}

module.exports = { createJobPhase, recordVersion };
