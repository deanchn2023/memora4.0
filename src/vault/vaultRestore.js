/**
 * vaultRestore.js
 * 保险箱还原 / 整库导出（主进程）
 *
 *  - restoreTree: 解密全部条目，按 relPath/名称重建目录树到 outDir
 *      * zip-slip 防护（最终路径必须位于 outDir 内）
 *      * 同名冲突自动追加 -1/-2 序号
 *  - exportZip: 流式打包整库为单个 .zip（笔记→.md，文件→解密到临时区后入包）
 *
 * 所有明文仅短暂存在于隔离临时区或用户显式选择的导出目录。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { createZipWriter } = require('./zipWriter');
const { createTempSession } = require('./tempSession');

function safeName(name, fallback) {
  return String(name || fallback)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150) || fallback;
}

/** 计算 outDir 内安全且不冲突的目标路径 */
function uniqueInside(outDir, rel) {
  // 规范化、拒绝绝对与越界（zip-slip）
  const cleaned = rel.replace(/^[\\/]+/, '');
  let target = path.resolve(outDir, cleaned);
  const root = path.resolve(outDir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw Object.assign(new Error('UNSAFE_PATH'), { code: 'UNSAFE_PATH' });
  }
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let i = 1; i < 10000; i++) {
    const cand = path.join(dir, base + '-' + i + ext);
    if (!fs.existsSync(cand)) return cand;
  }
  throw Object.assign(new Error('TOO_MANY_CONFLICTS'), { code: 'TOO_MANY_CONFLICTS' });
}

/** 条目在导出结构中的相对路径 */
function entryRelPath(e) {
  const parts = [];
  if (e.relPath) parts.push(e.relPath);
  if (e.kind === 'note') {
    parts.push(safeName(e.title || e.id, e.id) + '.md');
  } else {
    parts.push(safeName(e.name || e.id, e.id));
  }
  return path.join(...parts).replace(/\\/g, '/');
}

async function restoreTree(store, outDir, { onProgress } = {}) {
  const entries = store.listEntries().filter(e => !e.locked);
  fs.mkdirSync(outDir, { recursive: true });
  const done = []; const skipped = [];
  let i = 0;
  for (const e of entries) {
    const rel = entryRelPath(e);
    try {
      const target = uniqueInside(outDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (e.kind === 'note') {
        fs.writeFileSync(target, e.content || '', { mode: 0o600 });
      } else {
        await store.exportFile(e.id, target);
      }
      done.push({ id: e.id, path: target });
    } catch (err) { skipped.push({ id: e.id, error: err.code || err.message }); }
    i++;
    if (onProgress) onProgress({ done: i, total: entries.length, current: rel });
  }
  return { total: entries.length, restored: done.length, files: done, skipped, outDir };
}

async function exportZip(store, zipPath, { onProgress, deflate = false } = {}) {
  const entries = store.listEntries().filter(e => !e.locked);
  const session = createTempSession();
  const writer = createZipWriter(zipPath);
  let i = 0;
  const report = [];
  try {
    for (const e of entries) {
      const rel = entryRelPath(e);
      if (e.kind === 'note') {
        await writer.addFile(rel, Buffer.from(e.content || '', 'utf8'), { store: !deflate });
      } else {
        const ext = path.extname(e.name || '');
        const tmp = session.tempFile(ext);
        session.register(tmp, e.id, 'export');
        await store.exportFile(e.id, tmp);
        await writer.addFile(rel, tmp, { store: !deflate });
        session.release(tmp);
      }
      i++;
      report.push(rel);
      if (onProgress) onProgress({ done: i, total: entries.length, current: rel });
    }
    const meta = await writer.finalize();
    return { zipPath, files: report, ...meta };
  } finally {
    session.cleanup();
  }
}

module.exports = { restoreTree, exportZip, entryRelPath, uniqueInside, safeName };
