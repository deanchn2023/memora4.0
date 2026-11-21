'use strict';

/**
 * 本地文件检索
 *
 * 主引擎：macOS Spotlight（mdfind），毫秒级、不遍历；
 * 兜底：受限文件系统遍历（预算 2.5s / 6000 目录 / 深度 8），只匹配文件名，
 * 不读取正文、不生成索引、不写盘。
 */

const fs = require('fs');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const BUDGET_MS = 2500;
const MAX_DIRS = 6000;
const MAX_DEPTH = 8;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', 'Library', 'Applications', 'System',
  'private', '__pycache__', '.cache', 'dist', 'build', 'target', '.Trash',
]);

// 旧机/无 Spotlight 时的优先兜底目录（日常文件主要集中在这里）
const PRIORITY_DIRS = ['Desktop', 'Documents', 'Downloads'];

function safeStat(p) {
  try {
    const st = fs.statSync(p);
    return { size: st.size, mtime: st.mtimeMs, isDir: st.isDirectory() };
  } catch (_) {
    return { size: 0, mtime: 0, isDir: false };
  }
}

function toItem(fullPath, source, matched) {
  const st = safeStat(fullPath);
  return {
    name: path.basename(fullPath),
    path: fullPath,
    dir: path.dirname(fullPath),
    ext: path.extname(fullPath).replace(/^\./, '').toLowerCase(),
    size: st.size,
    mtime: st.mtime,
    isDir: st.isDir,
    source,
    matched,
  };
}

function spotlight(root, query, content, limit, remainingMs) {
  const escaped = String(query).replace(/["\\]/g, '');
  const expr = content ? escaped : `kMDItemFSName == '*${escaped}*'c`;
  const args = [];
  if (root) args.push('-onlyin', root);
  args.push(expr);

  return new Promise((resolve) => {
    execFile('mdfind', args, { timeout: Math.max(300, Math.min(remainingMs, BUDGET_MS)) }, (err, stdout) => {
      if (err) { resolve({ ok: false, items: [] }); return; }
      const lines = String(stdout || '').split('\n').filter(Boolean);
      const items = [];
      for (const line of lines) {
        if (items.length >= limit) break;
        if (!fs.existsSync(line)) continue;
        items.push(toItem(line, 'spotlight', content ? 'content' : 'name'));
      }
      resolve({ ok: true, items });
    });
  });
}

async function walkFallback(roots, query, limit, showHidden, deadline) {
  const lower = query.toLowerCase();
  const items = [];
  const queue = roots.map((r) => ({ dir: r, depth: 0 }));
  let visited = 0;

  while (queue.length > 0 && visited < MAX_DIRS && Date.now() < deadline && items.length < limit) {
    const cur = queue.shift();
    // 每 32 个目录让出一次事件循环，避免主进程在兜底扫描时卡住
    if (visited % 32 === 0) await new Promise((r) => setImmediate(r));
    let ents;
    try {
      ents = await fsp.readdir(cur.dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    visited += 1;
    for (const ent of ents) {
      if (Date.now() >= deadline || items.length >= limit) break;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(cur.dir, ent.name);
      if (ent.isDirectory()) {
        if (cur.depth < MAX_DEPTH && !IGNORE_DIRS.has(ent.name) && !ent.name.startsWith('.')) {
          queue.push({ dir: full, depth: cur.depth + 1 });
        }
        continue;
      }
      if (!showHidden && ent.name.startsWith('.')) continue;
      if (!ent.name.toLowerCase().includes(lower)) continue;
      items.push(toItem(full, 'fs', 'name'));
    }
  }
  return items;
}

function createFileSearch(deps) {
  const { getSetting, getAuthorizedRoots, getIndexedDocs } = deps || {};

  /** 文档库已建索引的文档：内存匹配名称/路径，毫秒级、无需遍历磁盘 */
  function matchIndexedDocs(query, limit, showHidden) {
    let docs = [];
    try {
      docs = (typeof getIndexedDocs === 'function' && getIndexedDocs()) || [];
    } catch (_) { return []; }
    const lower = query.toLowerCase();
    const out = [];
    const seen = new Set();
    for (const d of docs) {
      const paths = Array.isArray(d.paths) ? d.paths : [];
      const hit = paths.find((p) => p && p.path && String(p.path).toLowerCase().includes(lower));
      const hitPath = hit?.path || (String(d.name || '').toLowerCase().includes(lower) ? d.primaryPath : null);
      if (!hitPath || seen.has(hitPath)) continue;
      if (!showHidden && path.basename(hitPath).startsWith('.')) continue;
      if (!fs.existsSync(hitPath)) continue; // 索引可能过期
      seen.add(hitPath);
      out.push(toItem(hitPath, 'index', 'name'));
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 桌面 / 文档 / 下载（存在才纳入） */
  function priorityRoots() {
    const home = os.homedir();
    return PRIORITY_DIRS
      .map((n) => path.join(home, n))
      .filter((p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } });
  }

  function getLimit(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_LIMIT;
    return Math.max(1, Math.min(MAX_LIMIT, Math.floor(n)));
  }

  function resolveRoots(scope, root) {
    if (scope === 'root' && root) return [path.resolve(String(root))];
    if (scope === 'home') return [os.homedir()];
    if (scope !== 'authorized') return ['']; // 默认整机检索
    let roots = [];
    try { roots = (typeof getAuthorizedRoots === 'function' && getAuthorizedRoots()) || []; } catch (_) {}
    return roots.length ? roots : [os.homedir()];
  }

  async function search(payload) {
    const started = Date.now();
    const query = String(payload?.query || '').trim();
    const scope = payload?.scope || (getSetting ? getSetting('pet.search.scope') : 'all') || 'all';
    const content = payload?.content !== undefined
      ? !!payload.content
      : !!(getSetting && getSetting('pet.search.content'));
    const showHidden = !!(getSetting && getSetting('pet.search.showHidden'));
    const limit = getLimit(payload?.limit !== undefined ? payload.limit : (getSetting ? getSetting('pet.search.limit') : DEFAULT_LIMIT));
    const requestId = payload?.requestId || null;
    const deadline = started + BUDGET_MS;

    if (!query) {
      return { items: [], truncated: false, source: 'none', elapsedMs: 0, requestId };
    }

    const roots = resolveRoots(scope, payload?.root);
    // 第一优先：Memora 文档库已建索引（内存匹配，毫秒级）
    let items = matchIndexedDocs(query, limit, showHidden);
    let source = items.length ? 'index' : 'none';
    let spotOk = false;
    const failedRoots = [];

    for (const root of roots) {
      if (items.length >= limit || Date.now() >= deadline) break;
      const remaining = deadline - Date.now();
      const res = await spotlight(root, query, content, limit, remaining);
      if (res.ok) {
        spotOk = true;
        if (res.items.length) {
          if (source === 'none') source = 'spotlight';
          else if (source === 'index') source = 'index+spotlight';
        }
        items = items.concat(res.items);
      } else {
        failedRoots.push(root);
      }
    }

    // Spotlight 不可用（或该根目录失败）时走受限遍历兜底；可用时不重复全盘扫描
    if (items.length < limit && Date.now() < deadline) {
      let fallbackRoots;
      if (spotOk) fallbackRoots = failedRoots.filter(Boolean);
      else fallbackRoots = scope === 'authorized' ? roots.filter(Boolean) : priorityRoots();
      if (!fallbackRoots.length) fallbackRoots = spotOk ? [] : [os.homedir()];
      if (fallbackRoots.length) {
        const extra = await walkFallback(fallbackRoots, query, limit - items.length, showHidden, deadline);
        if (extra.length) {
          if (source === 'none') source = 'fs';
          items = items.concat(extra);
        }
      }
    }

    // 去重（realpath 优先）
    const seen = new Set();
    const merged = [];
    for (const it of items) {
      let key = it.path;
      try { key = fs.realpathSync(it.path); } catch (_) {}
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(it);
      if (merged.length >= limit) break;
    }

    const truncated = merged.length >= limit;
    return {
      items: merged,
      truncated,
      source,
      elapsedMs: Date.now() - started,
      requestId,
    };
  }

  function rootsInfo() {
    let authorized = [];
    try { authorized = (typeof getAuthorizedRoots === 'function' && getAuthorizedRoots()) || []; } catch (_) {}
    return {
      authorized,
      home: os.homedir(),
      scope: (getSetting ? getSetting('pet.search.scope') : 'all') || 'all',
      platform: process.platform,
    };
  }

  return { search, rootsInfo };
}

module.exports = { createFileSearch };
