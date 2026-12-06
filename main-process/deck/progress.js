'use strict';

/**
 * Deck 任务进度读取（从 jobs.js 抽离，控制入口文件体积）
 * 进度来源：workDir/deck-progress.json 与 stdout 的 @@DECK@@ 标记。
 */

const path = require('path');
const { normalizePages, mergePages } = require('./jobsView');

function createProgressReader({ store }) {
  function readProgress(job) {
    const file = path.join(job.workDir || '', 'deck-progress.json');
    const p = store.readJson(file, null);
    if (!p || typeof p !== 'object') return;
    if (p.phase) job.phase = String(p.phase);
    if (p.message) job.message = String(p.message).slice(0, 240);
    if (Number.isFinite(Number(p.total)) && !(Array.isArray(job.regenPages) && job.regenPages.length)) job.total = Math.max(1, Number(p.total));
    if (Number.isFinite(Number(p.done))) job.done = Math.min(job.total, Math.max(0, Number(p.done)));
    if (Array.isArray(p.pages)) job.pages = mergePages(job.pages, normalizePages(p.pages));
    if (p.output) job.output = { name: path.basename(String(p.output)), size: 0 };
  }

  /** 兜底：从 stdout 中解析 @@DECK@@ 标记 */
  function readMarkers(job, found) {
    const text = String((found && found.stdout) || '');
    const lines = text.split(/\r?\n/).filter((l) => l.includes('@@DECK@@'));
    for (const line of lines.slice(-30)) {
      try {
        const raw = line.slice(line.indexOf('@@DECK@@') + 8).trim();
        const msg = JSON.parse(raw);
        if (msg.type === 'phase' && msg.phase) job.phase = String(msg.phase);
        if (msg.type === 'pages' && Array.isArray(msg.pages)) job.pages = normalizePages(msg.pages);
        if (msg.type === 'page' && Number.isFinite(Number(msg.index))) {
          const page = job.pages.find((p) => p.index === Number(msg.index));
          if (page) page.status = msg.status || 'done';
          else job.pages.push(normalizePages([msg])[0]);
          job.pages = normalizePages(job.pages);
          job.done = Math.min(job.total || job.pages.length, job.pages.filter((p) => p.status === 'done').length);
        }
      } catch (_) { /* 非 JSON 行忽略 */ }
    }
  }

  return { readProgress, readMarkers };
}

module.exports = { createProgressReader };
