'use strict';

/**
 * Deck 任务展示层数据整形（从 jobs.js 抽离，控制单文件体积）
 */

const path = require('path');

function normalizePages(pages) {
  if (!Array.isArray(pages)) return [];
  return pages
    .filter((p) => p && Number.isFinite(Number(p.index)))
    .map((p) => ({
      index: Number(p.index),
      title: String(p.title || ''),
      archetype: String(p.archetype || ''),
      renderMode: String(p.renderMode || p.render_mode || ''),
      status: ['pending', 'running', 'done', 'failed'].includes(p.status) ? p.status : 'pending'
    }))
    .sort((a, b) => a.index - b.index);
}

/** 进度文件只写部分页面时，按 index 合并到已有页面列表，不丢失其他页 */
function mergePages(existing, incoming) {
  const map = new Map((Array.isArray(existing) ? existing : []).map((p) => [p.index, p]));
  for (const p of incoming) map.set(p.index, p);
  return [...map.values()].sort((a, b) => a.index - b.index);
}

function publicJob(job) {
  if (!job) return null;
  const { workDir, materialPaths, sourcePath, baseOutput, ...rest } = job;
  // 旧任务只存了路径：回填成可再次使用的素材（含文件名/大小/用途）
  if (Array.isArray(materialPaths) && materialPaths.length) {
    const list = Array.isArray(rest.materials) ? rest.materials : [];
    rest.materials = materialPaths.map((p, i) => {
      const meta = list[i] || {};
      return {
        name: meta.name || path.basename(p),
        size: Number(meta.size) || 0,
        role: meta.role || 'auto',
        path: meta.path || p
      };
    });
  }
  return rest;
}

module.exports = { normalizePages, mergePages, publicJob };
