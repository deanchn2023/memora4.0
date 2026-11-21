'use strict';

/**
 * 任务产物快照（纯 Node）
 *
 * 不复制文件本体：只记录相对路径、大小、mtime 与 sha256。
 * 大文件不哈希（>10MB），避免拖慢任务收尾。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SKIP_NAMES = new Set(['.git', 'node_modules', '.DS_Store', '.cache', 'dist', 'build', '__pycache__']);
const MAX_FILES = 2000;
const MAX_DEPTH = 6;
const HASH_LIMIT = 10 * 1024 * 1024;

function walk(dir, base, out, depth) {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return out;
  }
  for (const ent of entries) {
    if (out.length >= MAX_FILES) break;
    if (SKIP_NAMES.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walk(full, base, out, depth + 1);
      continue;
    }
    if (!ent.isFile()) continue;
    try {
      const st = fs.statSync(full);
      out.push({
        path: full,
        rel: path.relative(base, full),
        size: st.size,
        mtime: st.mtime.toISOString(),
      });
    } catch (e) {
      /* 文件可能刚被删除 */
    }
  }
  return out;
}

function snapshot(dir) {
  const base = path.resolve(dir);
  if (!fs.existsSync(base)) return [];
  return walk(base, base, [], 0);
}

function hashFile(filePath) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch (e) {
    return null;
  }
}

/**
 * 对比前后快照，返回新增/修改的产物（含 hash）。
 * @param {Array} before
 * @param {Array} after
 */
function diff(before, after) {
  const known = new Map((before || []).map((f) => [f.rel, f]));
  const out = [];
  for (const f of after || []) {
    const prev = known.get(f.rel);
    if (prev && prev.size === f.size && prev.mtime === f.mtime) continue;
    out.push({
      rel: f.rel,
      path: f.path,
      size: f.size,
      mtime: f.mtime,
      hash: f.size <= HASH_LIMIT ? hashFile(f.path) : null,
      change: prev ? 'modified' : 'added',
    });
  }
  return out;
}

module.exports = { snapshot, diff, hashFile };
