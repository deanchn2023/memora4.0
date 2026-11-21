'use strict';

/**
 * 豆包产物 / 归档文档检索（纯 Node）
 *
 * 产物：扫描任务目录的 artifacts.json，支持关键词、类型、归档状态与排序。
 * 归档文档：文档库内落在豆包工作区根内的文件 + 桌面端归档登记的原始输出（零拷贝）。
 */

const fs = require('fs');
const path = require('path');
const workspace = require('./workspace');
const tasks = require('./tasks');

const TYPE_BY_EXT = {
  document: ['pdf', 'doc', 'docx', 'txt', 'rtf', 'odt', 'pages', 'md'],
  spreadsheet: ['xls', 'xlsx', 'csv', 'numbers'],
  presentation: ['ppt', 'pptx', 'key'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'heic', 'bmp', 'tiff'],
  video: ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'],
  audio: ['mp3', 'wav', 'aac', 'flac', 'm4a', 'ogg'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'dmg'],
  code: ['js', 'ts', 'py', 'java', 'go', 'html', 'css', 'json', 'xml', 'yaml', 'yml', 'sh', 'rb', 'c', 'cpp', 'h', 'rs', 'swift', 'kt'],
};

// 内部档案不进入「归档文档」；摘要与输出正文是任务成果，需要可查可打开
const INTERNAL_FILES = new Set(['task.json', 'prompt.md', 'stderr.log', 'artifacts.json']);
const OUTPUT_FILES = { 'summary.md': '摘要', 'output.md': '输出' };

function classify(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  for (const [type, list] of Object.entries(TYPE_BY_EXT)) {
    if (list.includes(ext)) return type;
  }
  return 'other';
}

function sortRows(rows, sort) {
  const list = rows.slice();
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  switch (String(sort || '')) {
    case 'time-asc':
      list.sort((a, b) => String(a.mtime || '').localeCompare(String(b.mtime || '')) || byName(a, b));
      break;
    case 'name-asc':
      list.sort((a, b) => byName(a, b));
      break;
    case 'name-desc':
      list.sort((a, b) => byName(b, a));
      break;
    case 'size-desc':
      list.sort((a, b) => (b.size || 0) - (a.size || 0) || byName(a, b));
      break;
    default:
      list.sort((a, b) => String(b.mtime || '').localeCompare(String(a.mtime || '')) || byName(a, b));
  }
  return list;
}

/**
 * 产物检索：跨任务读取 artifacts.json。
 * @param {{query?: string, type?: string, archived?: string, sort?: string, limit?: number}} opts
 */
function searchArtifacts(opts = {}) {
  const q = String(opts.query || '').trim().toLowerCase();
  const type = String(opts.type || 'all');
  const archived = String(opts.archived || 'all'); // all | archived | active
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);

  const rows = [];
  for (const dir of workspace.listTaskDirs(500)) {
    const rec = tasks.readRecord(dir);
    if (!rec) continue;
    if (archived === 'archived' && !rec.archived) continue;
    if (archived === 'active' && rec.archived) continue;
    const items = tasks.readArtifacts(dir);
    for (const a of items) {
      const rel = String(a.rel || a.name || '');
      if (!rel) continue;
      const name = path.basename(rel.replace(/\\/g, '/'));
      const kind = classify(name);
      if (type !== 'all' && kind !== type) continue;
      if (q) {
        const hit = name.toLowerCase().includes(q)
          || rel.toLowerCase().includes(q)
          || String(rec.title || '').toLowerCase().includes(q);
        if (!hit) continue;
      }
      rows.push({
        rel,
        name,
        type: kind,
        size: a.size || 0,
        mtime: a.mtime || rec.finishedAt || rec.createdAt || '',
        external: !!a.external,
        url: a.url || null,
        origin: a.origin || null,
        taskId: rec.id,
        taskTitle: rec.title || rec.id,
        source: rec.source || 'cli',
        archived: !!rec.archived,
      });
    }
  }
  const sorted = sortRows(rows, opts.sort);
  return { ok: true, total: sorted.length, items: sorted.slice(0, limit) };
}

/** 桌面端零拷贝归档：直接从 artifacts.json 取原始输出（origin 路径 / 外链） */
function archivedArtifactRows(archivedDirs, ql, type) {
  const rows = [];
  for (const owner of archivedDirs) {
    for (const a of tasks.readArtifacts(owner.dir)) {
      const rel = String(a.rel || a.name || '').trim();
      if (!rel) continue;
      const url = a.external && a.url ? String(a.url) : '';
      const origin = a.origin ? path.resolve(a.origin) : '';
      if (!url && !origin) continue;
      const name = path.basename(rel.replace(/\\/g, '/'));
      const kind = url ? 'other' : classify(name);
      if (type !== 'all' && kind !== type) continue;
      if (ql) {
        const text = `${name.toLowerCase()} ${rel.toLowerCase()} ${String(owner.title || '').toLowerCase()} ${String(origin || url).toLowerCase()}`;
        if (!text.includes(ql)) continue;
      }
      const present = url ? true : fs.existsSync(origin);
      rows.push({
        id: `${owner.id}:${rel}`,
        name,
        type: kind,
        size: a.size || 0,
        mtime: a.mtime || '',
        path: origin,
        rel,
        url: url || null,
        external: !!url,
        origin: !!origin,
        present,
        missing: !present,
        taskId: owner.id,
        taskTitle: owner.title,
      });
    }
  }
  return rows;
}

/** 归档文档：豆包工作区根内的文件 + 桌面端归档登记的原始输出 */
function searchDocs(store, opts = {}) {
  if (!store || typeof store.listDocs !== 'function') {
    return { ok: false, error: 'NO_STORE', total: 0, items: [] };
  }
  const q = String(opts.query || '').trim();
  const ql = q.toLowerCase();
  const type = String(opts.type || 'all');
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
  const root = path.resolve(workspace.getRoot());

  const rows = [];
  let docs = [];
  try {
    // 取全量后本地按任务标题过滤：store 只按文件名/路径匹配，漏掉标题命中
    docs = store.listDocs('') || [];
  } catch (e) {
    return { ok: false, error: 'LIST_FAILED', total: 0, items: [] };
  }

  // 只展示已归档任务目录下的文件，避免把未归档任务的工作区文件混进来
  const archivedDirs = [];
  for (const dir of workspace.listTaskDirs(1000)) {
    const rec = tasks.readRecord(dir);
    if (rec && rec.archived) {
      archivedDirs.push({
        dir: path.resolve(dir),
        id: rec.id,
        title: rec.title || rec.id,
        source: rec.source || 'cli',
      });
    }
  }

  const seen = new Set();
  for (const d of docs) {
    const paths = Array.isArray(d.paths) ? d.paths : [];
    const hit = paths.find((p) => p.present && workspace.isInside(root, p.path))
      || paths.find((p) => workspace.isInside(root, p.path));
    if (!hit) continue;
    const abs = path.resolve(hit.path);
    const owner = archivedDirs.find((a) => abs === a.dir || abs.startsWith(a.dir + path.sep));
    if (!owner) continue;
    const rel = path.relative(root, hit.path);
    if (!rel || rel.split(path.sep).includes('attachments')) continue;
    const base = path.basename(hit.path);
    if (INTERNAL_FILES.has(base) || base.startsWith('.')) continue;
    // 桌面端归档是零拷贝：旧版生成的 summary.md 不是原始输出，不再展示
    if (owner.source === 'desktop' && OUTPUT_FILES[base]) continue;
    // 多个任务的 summary.md/output.md 同名，用任务标题区分，避免列表里分不清
    const outputKind = OUTPUT_FILES[base];
    const name = outputKind ? `${owner.title} · ${outputKind}.md` : d.name;
    if (ql) {
      const hitText = `${String(d.name || '').toLowerCase()} ${String(name).toLowerCase()} ${rel.toLowerCase()} ${String(owner.title || '').toLowerCase()}`;
      if (!hitText.includes(ql)) continue;
    }
    const kind = d.type || classify(hit.path);
    if (type !== 'all' && kind !== type) continue;
    const dedupeKey = `${owner.id}|${rel}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    rows.push({
      id: d.id,
      name,
      type: kind,
      size: d.size || 0,
      mtime: d.mtime || '',
      path: hit.path,
      rel,
      present: hit.present !== false,
      missing: !!d.missing,
      taskId: owner.id,
      taskTitle: owner.title,
    });
  }

  // 桌面端零拷贝归档：原始输出直接登记在 artifacts.json，不经过文档库索引
  for (const row of archivedArtifactRows(archivedDirs, ql, type)) {
    const key = `${row.taskId}|${row.rel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }

  const sorted = sortRows(rows, opts.sort);
  return { ok: true, total: sorted.length, items: sorted.slice(0, limit) };
}

module.exports = { searchArtifacts, searchDocs, classify };
