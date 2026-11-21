// ============================================================
// textExtract.js — 正文片段抽取与缓存（主进程）
//
// 范围：txt/md/csv/json/log/yml/xml 等纯文本（≤2MB），P0 不含 pdf/docx。
// 缓存：<doclib>/extract/<docId>.txt，单文件最多 8KB；预览默认 2000 字符。
// 隐私：敏感后缀（key/pem/env…）一律跳过；内容只存本地。
// 队列：后台串行（并发 2），失败标记 skip，不阻塞扫描/搜索。
// ============================================================

const fs = require('fs');
const path = require('path');

const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'log',
  'yml', 'yaml', 'xml', 'html', 'htm', 'ini', 'conf', 'sql', 'sh',
]);
const SKIP_EXTS = new Set(['key', 'pem', 'p12', 'pfx', 'env', 'crt', 'cer', 'der']);
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_BYTES = 8 * 1024;
const CONCURRENCY = 2;

function extOf(p) {
  return String(p || '').split('.').pop().toLowerCase();
}

function isProbablyBinary(buf) {
  const n = Math.min(buf.length, 2048);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function createTextExtractor({ getBaseDir, log = console.warn, previewChars = 2000 }) {
  const rootDir = () => path.join(getBaseDir(), 'extract');
  const memory = new Map();       // docId → text
  const status = new Map();       // docId → 'ok' | 'skip' | 'pending'
  const queue = [];
  const queued = new Set();
  let active = 0;
  let loaded = false;
  let onReady = null;

  function ensureDir() {
    try { fs.mkdirSync(rootDir(), { recursive: true }); } catch (e) { /* ignore */ }
  }

  function cachePath(docId) {
    return path.join(rootDir(), String(docId).replace(/[^\w-]/g, '_') + '.txt');
  }

  function loadAll() {
    if (loaded) return;
    loaded = true;
    ensureDir();
    let files = [];
    try { files = fs.readdirSync(rootDir()); } catch (e) { return; }
    for (const f of files) {
      if (!f.endsWith('.txt')) continue;
      const id = f.slice(0, -4);
      try {
        const text = fs.readFileSync(path.join(rootDir(), f), 'utf8');
        memory.set(id, text);
        status.set(id, 'ok');
      } catch (e) { /* skip broken cache */ }
    }
  }

  function get(docId) {
    loadAll();
    return memory.get(docId) || '';
  }

  function markSkipped(docId) {
    status.set(docId, 'skip');
    queued.add(docId);
  }

  /** 是否需要抽取（同步判断，不排队） */
  function candidate(doc) {
    const p = doc && doc.primaryPath;
    if (!p) return false;
    const ext = extOf(p);
    if (!TEXT_EXTS.has(ext) || SKIP_EXTS.has(ext)) return false;
    if (Number(doc.size) > MAX_SOURCE_BYTES) return false;
    return true;
  }

  function pump() {
    while (active < CONCURRENCY && queue.length) {
      const task = queue.shift();
      active++;
      runOne(task).finally(() => { active--; pump(); });
    }
  }

  async function runOne(task) {
    const { docId, filePath } = task;
    try {
      if (!fs.existsSync(filePath)) { markSkipped(docId); return; }
      const st = fs.statSync(filePath);
      if (!st.isFile() || st.size === 0 || st.size > MAX_SOURCE_BYTES) { markSkipped(docId); return; }
      const buf = fs.readFileSync(filePath);
      if (isProbablyBinary(buf)) { markSkipped(docId); return; }
      let text = buf.toString('utf8');
      // 去掉 NUL 与控制字符噪声，压缩连续空白
      text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
        .replace(/\r\n?/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
      text = text.slice(0, previewChars);
      if (!text) { markSkipped(docId); return; }
      ensureDir();
      try { fs.writeFileSync(cachePath(docId), text, 'utf8'); } catch (e) { /* cache 写失败仍可用内存 */ }
      memory.set(docId, text);
      status.set(docId, 'ok');
      if (typeof onReady === 'function') { try { onReady(docId); } catch (e) {} }
    } catch (e) {
      markSkipped(docId);
      try { log('[Doclib] text extract failed:', filePath, e.message); } catch (e2) {}
    }
  }

  /** 请求抽取（去重入队）；返回 'ok' | 'skip' | 'pending' */
  function ensure(doc) {
    loadAll();
    if (!doc || !doc.id) return 'skip';
    const id = doc.id;
    if (status.has(id)) return status.get(id);
    if (!candidate(doc)) { markSkipped(id); return 'skip'; }
    if (!queued.has(id)) {
      queued.add(id);
      status.set(id, 'pending');
      queue.push({ docId: id, filePath: doc.primaryPath });
      pump();
    }
    return status.get(id) || 'pending';
  }

  function setOnReady(fn) { onReady = fn; }

  function counters() {
    loadAll();
    let ok = 0, skip = 0, pending = 0;
    for (const v of status.values()) {
      if (v === 'ok') ok++;
      else if (v === 'pending') pending++;
      else skip++;
    }
    return { cached: ok, pending, skipped: skip, queue: queue.length };
  }

  function clear(docId) {
    memory.delete(docId);
    status.delete(docId);
    queued.delete(docId);
    try { fs.unlinkSync(cachePath(docId)); } catch (e) {}
  }

  return { ensure, get, status: counters, setOnReady, candidate, clear };
}

module.exports = { createTextExtractor, TEXT_EXTS, SKIP_EXTS };
