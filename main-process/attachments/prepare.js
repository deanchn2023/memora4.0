'use strict';

/**
 * 附件准备（纯 Node）
 *
 * 对话 / 豆包任务共用：把文件或文件夹复制到工作区 attachments/，
 * 再把相对路径追加到提示词末尾，让执行侧按需读取。
 */

const fs = require('fs');
const path = require('path');

const MAX_FILES = 20;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

function safeName(name, fallback = 'file') {
  const base = path.basename(String(name || '').replace(/[\\/]+/g, '_'))
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  return (base || fallback).slice(0, 120);
}

function uniqueName(dir, name) {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = name;
  let i = 2;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${stem}-${i}${ext}`;
    i += 1;
  }
  return candidate;
}

function dirStats(dir) {
  let total = 0;
  let count = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (!ent.isFile()) continue;
      let st;
      try { st = fs.statSync(abs); } catch (_) { continue; }
      if (st.size > MAX_FILE_BYTES) {
        return { ok: false, error: 'ATTACHMENT_TOO_LARGE', hint: `单个附件不能超过 50MB：${ent.name}` };
      }
      total += st.size;
      count += 1;
      if (total > MAX_TOTAL_BYTES) {
        return { ok: false, error: 'ATTACHMENTS_TOO_LARGE', hint: '附件总大小不能超过 200MB' };
      }
    }
  }
  return { ok: true, total, count };
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDir(from, to);
    else if (ent.isFile()) fs.copyFileSync(from, to);
  }
}

/**
 * @param {string} cwd 工作目录（附件落在 <cwd>/attachments）
 * @param {Array<string|{path:string}>} files 绝对路径
 * @param {string} prompt 原始提示词
 * @returns {{ok:true,items:Array,prompt:string}|{ok:false,error:string,hint:string}}
 */
function prepare(cwd, files, prompt) {
  const list = (Array.isArray(files) ? files : [])
    .map((x) => (typeof x === 'string' ? x : x && x.path))
    .filter(Boolean);
  const text = String(prompt || '');
  if (!list.length) return { ok: true, items: [], prompt: text };
  if (list.length > MAX_FILES) {
    return { ok: false, error: 'TOO_MANY_ATTACHMENTS', hint: `最多一次添加 ${MAX_FILES} 个附件` };
  }

  const dest = path.join(cwd, 'attachments');
  fs.mkdirSync(dest, { recursive: true });
  const items = [];
  let total = 0;

  for (const raw of list) {
    const abs = path.resolve(String(raw));
    let st;
    try {
      st = fs.statSync(abs);
    } catch (_) {
      return { ok: false, error: 'ATTACHMENT_NOT_FOUND', hint: `附件不存在：${abs}` };
    }
    const isDir = st.isDirectory();
    if (!isDir && !st.isFile()) {
      return { ok: false, error: 'ATTACHMENT_NOT_FILE', hint: `不支持的附件类型：${abs}` };
    }

    let size = st.size;
    if (isDir) {
      const stats = dirStats(abs);
      if (!stats.ok) return stats;
      size = stats.total;
    } else if (size > MAX_FILE_BYTES) {
      return { ok: false, error: 'ATTACHMENT_TOO_LARGE', hint: `单个附件不能超过 50MB：${path.basename(abs)}` };
    }
    total += size;
    if (total > MAX_TOTAL_BYTES) {
      return { ok: false, error: 'ATTACHMENTS_TOO_LARGE', hint: '附件总大小不能超过 200MB' };
    }

    const name = uniqueName(dest, safeName(path.basename(abs)));
    const to = path.join(dest, name);
    try {
      if (isDir) copyDir(abs, to);
      else fs.copyFileSync(abs, to);
    } catch (e) {
      return { ok: false, error: 'ATTACHMENT_COPY_FAILED', hint: e.message };
    }
    items.push({ name, rel: `attachments/${name}${isDir ? '/' : ''}`, size, dir: isDir, origin: abs });
  }

  const lines = ['', '', '## 用户附件', '', '以下附件已放入当前工作区，请按需读取：', ''];
  for (const it of items) lines.push(`- ${it.name}${it.dir ? '/' : ''} → ${it.rel}`);
  return { ok: true, items, prompt: `${text}${lines.join('\n')}` };
}

module.exports = { prepare, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES };
