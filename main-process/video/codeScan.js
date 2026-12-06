'use strict';

/**
 * 代码材料扫描（video:*）
 *
 * 职责：
 *   1. 弹出目录/文件选择框（dialog 由调用方注入）；
 *   2. 扫描路径，只返回文本文件元数据（不返回内容）；
 *   3. 按需读取材料内容，供 LLM 或后续提交使用。
 *
 * 所有路径在读取前都用 fs.realpath 归一化；不信任渲染层拼接的路径。
 */

const fs = require('fs');
const path = require('path');

const TEXT_EXTENSIONS = [
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.go', '.java', '.rs', '.rb', '.php',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.kt', '.swift', '.sh', '.bash', '.zsh', '.sql',
  '.json', '.yaml', '.yml', '.toml', '.ini', '.md', '.txt', '.html', '.css', '.scss',
  '.vue', '.svelte'
];

const EXT_SET = new Set(TEXT_EXTENSIONS);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.cache']);
const MAX_DEPTH = 3;
const MAX_IGNORED = 200;
const MAX_ROOTS = 20;
const MAX_READ_FILES = 100;
const MAX_READ_BYTES = 2 * 1024 * 1024;

function extOf(file) {
  return path.extname(file).toLowerCase();
}

/**
 * 打开选择框。
 * @param {{ dialog: object, mode?: 'dir'|'files' }} options
 * @returns {Promise<{canceled:true}|{canceled:false, paths:string[]}>}
 */
async function pickPaths({ dialog, mode = 'dir' } = {}) {
  if (!dialog || typeof dialog.showOpenDialog !== 'function') {
    const err = new Error('文件选择器不可用');
    err.code = 'DIALOG_UNAVAILABLE';
    throw err;
  }
  const isFiles = mode === 'files';
  const options = isFiles
    ? {
        title: '选择代码文件',
        buttonLabel: '导入',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '代码与文本文件', extensions: TEXT_EXTENSIONS.map((e) => e.slice(1)) }]
      }
    : {
        title: '选择代码目录',
        buttonLabel: '扫描',
        properties: ['openDirectory', 'multiSelections']
      };
  const result = await dialog.showOpenDialog(options);
  const paths = result && !result.canceled && Array.isArray(result.filePaths)
    ? result.filePaths.filter((p) => typeof p === 'string' && p.trim())
    : [];
  if (!paths.length) return { canceled: true };
  return { canceled: false, paths };
}

/**
 * 扫描路径，只返回元数据。
 * @param {string[]|string} paths
 * @param {{ maxFiles?: number, maxFileBytes?: number, maxTotalChars?: number }} options
 */
function scan(paths, options = {}) {
  const maxFiles = Math.max(1, Number(options.maxFiles) || 40);
  const maxFileBytes = Math.max(1024, Number(options.maxFileBytes) || 200 * 1024);
  const maxTotalChars = Math.max(1000, Number(options.maxTotalChars) || 400000);

  const files = [];
  const ignored = [];
  const roots = [];
  const seen = new Set();
  let totalChars = 0;
  let truncated = false;

  function pushIgnored(file, reason) {
    if (ignored.length >= MAX_IGNORED) return;
    ignored.push({ path: String(file), reason });
  }

  function addFile(file, rel) {
    let real;
    try {
      real = fs.realpathSync(file);
    } catch (_) {
      pushIgnored(file, 'not-found');
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    const ext = extOf(real);
    if (!EXT_SET.has(ext)) {
      pushIgnored(real, 'ext-unsupported');
      return;
    }
    let stat;
    try {
      stat = fs.statSync(real);
    } catch (_) {
      pushIgnored(real, 'not-found');
      return;
    }
    if (!stat.isFile()) {
      pushIgnored(real, 'not-file');
      return;
    }
    if (stat.size > maxFileBytes) {
      pushIgnored(real, 'too-large');
      return;
    }
    let buffer;
    try {
      buffer = fs.readFileSync(real);
    } catch (_) {
      pushIgnored(real, 'read-failed');
      return;
    }
    if (buffer.includes(0)) {
      pushIgnored(real, 'binary');
      return;
    }
    const chars = buffer.toString('utf8').length;
    if (files.length >= maxFiles) {
      truncated = true;
      pushIgnored(real, 'limit-files');
      return;
    }
    if (totalChars + chars > maxTotalChars) {
      truncated = true;
      pushIgnored(real, 'limit-chars');
      return;
    }
    files.push({
      path: real,
      name: path.basename(real),
      rel: String(rel || path.basename(real)).split(path.sep).join('/'),
      ext,
      size: stat.size,
      chars
    });
    totalChars += chars;
  }

  function walk(dir, root, depth) {
    if (files.length >= maxFiles) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      pushIgnored(dir, 'unreadable-dir');
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        pushIgnored(full, 'symlink');
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        if (depth < MAX_DEPTH) walk(full, root, depth + 1);
        continue;
      }
      if (entry.isFile()) addFile(full, path.relative(root, full));
    }
  }

  const list = Array.isArray(paths) ? paths : typeof paths === 'string' ? [paths] : [];
  for (const raw of list.slice(0, MAX_ROOTS)) {
    if (typeof raw !== 'string' || !raw.trim()) {
      pushIgnored(raw, 'invalid-path');
      continue;
    }
    let real;
    try {
      real = fs.realpathSync(raw);
    } catch (_) {
      pushIgnored(raw, 'not-found');
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(real);
    } catch (_) {
      pushIgnored(real, 'not-found');
      continue;
    }
    roots.push({ path: real, name: path.basename(real) });
    if (stat.isDirectory()) walk(real, real, 0);
    else addFile(real, path.basename(real));
  }

  return { files, ignored, roots, totalChars, truncated };
}

/**
 * 读取材料内容（供 LLM / 提交使用）。
 * 只允许读取 files 列表中出现的路径；失败或二进制文件跳过并记录。
 * @param {Array<{path:string,name?:string}>} files
 * @param {{ maxPerFile?: number, maxTotal?: number, log?: Function }} options
 * @returns {Array<{name:string,path:string,text:string,truncated:boolean}>}
 */
function readMaterials(files, options = {}) {
  const maxPerFile = Math.max(1, Number(options.maxPerFile) || 20000);
  const maxTotal = Math.max(1, Number(options.maxTotal) || 80000);
  const log = typeof options.log === 'function' ? options.log : null;

  const allowed = [];
  const seen = new Set();
  for (const item of Array.isArray(files) ? files.slice(0, MAX_READ_FILES) : []) {
    if (!item || typeof item.path !== 'string' || !item.path.trim()) continue;
    let real;
    try {
      real = fs.realpathSync(item.path);
    } catch (_) {
      if (log) log(`[codeScan] 跳过不存在的材料: ${item.path}`);
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    if (!EXT_SET.has(extOf(real))) {
      if (log) log(`[codeScan] 跳过非文本材料: ${real}`);
      continue;
    }
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : path.basename(real);
    allowed.push({ real, name });
  }

  const out = [];
  let total = 0;
  for (const item of allowed) {
    if (total >= maxTotal) break;
    let stat;
    try {
      stat = fs.statSync(item.real);
    } catch (_) {
      if (log) log(`[codeScan] 跳过无法访问的材料: ${item.real}`);
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_READ_BYTES) {
      if (log) log(`[codeScan] 跳过非文件或超大材料: ${item.real}`);
      continue;
    }
    let buffer;
    try {
      buffer = fs.readFileSync(item.real);
    } catch (_) {
      if (log) log(`[codeScan] 读取失败: ${item.real}`);
      continue;
    }
    if (buffer.includes(0)) {
      if (log) log(`[codeScan] 跳过二进制材料: ${item.real}`);
      continue;
    }
    const text = buffer.toString('utf8');
    const remain = maxTotal - total;
    const piece = text.slice(0, Math.min(maxPerFile, remain));
    const truncated = piece.length < text.length;
    out.push({ name: item.name, path: item.real, text: piece, truncated });
    total += piece.length;
    if (truncated && piece.length >= remain) break;
  }
  return out;
}

module.exports = {
  TEXT_EXTENSIONS,
  pickPaths,
  scan,
  readMaterials
};
