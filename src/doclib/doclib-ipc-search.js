// ============================================================
// doclib-ipc-search.js — 统一检索 IPC（主进程域文件）
//
// 搜索顺序：① 文档库索引（米级）→ ② 结果不足时合并 Find Files 本地索引
// （读取 userData/local-file-index.json，不新增全盘扫描逻辑）。
// 通道：doclib:search / doclib:search-status
// ============================================================

const fs = require('fs');

const TYPE_ALIASES = {
  document: 'document', spreadsheet: 'spreadsheet', presentation: 'presentation',
  image: 'image', video: 'video', code: 'code', archive: 'archive',
  audio: 'audio', other: 'other',
};

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

function lower(s) { return String(s || '').toLowerCase(); }

function timeFilterOk(file, filters) {
  const t = new Date(file.modifiedAt || file.mtime || 0).getTime();
  if (filters.since) {
    const c = new Date(filters.since).getTime();
    if (Number.isFinite(c) && t < c) return false;
  }
  if (filters.before) {
    const c = new Date(filters.before).getTime();
    if (Number.isFinite(c) && t >= c) return false;
  }
  return true;
}

function registerSearch(ctx) {
  const { handle, getSearchIndex, getLocalIndexPath, log = console.warn } = ctx;

  function localCandidates(params) {
    if (params.filters && params.filters.source === 'managed') return { items: [], total: 0 };
    const index = readJsonSafe(getLocalIndexPath());
    if (!index || !Array.isArray(index.files)) return { items: [], total: 0 };

    const query = String(params.query || '').replace(/\b(type|dir|before|after|source|status):\S+/gi, '').trim();
    const tokens = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
    const f = params.filters || {};
    const limit = Math.min(Math.max(parseInt(params.limit, 10) || 50, 1), 200);

    const out = [];
    for (const file of index.files) {
      if (!file || !file.path) continue;
      if (f.type && f.type !== 'all' && TYPE_ALIASES[file.type] !== f.type) continue;
      if (f.dir && !lower(file.path).includes(lower(f.dir))) continue;
      if (!timeFilterOk(file, f)) continue;
      const name = lower(file.name);
      const p = lower(file.path);
      let score = 0;
      let matched = true;
      for (const tk of tokens) {
        if (name === tk) score += 2000;
        else if (name.startsWith(tk)) score += 600;
        else if (name.includes(tk)) score += 420;
        else if (p.includes(tk)) score += 120;
        else { matched = false; break; }
      }
      if (!matched) continue;
      out.push({
        id: 'local_' + file.path, name: file.name, path: file.path,
        size: file.size || 0, mtime: file.modifiedAt || '',
        type: file.type || 'other', managed: false, missing: false,
        pathCount: 1, versionGroupId: '', snippet: '',
        source: 'local', _score: score || 1,
      });
    }
    out.sort((a, b) => {
      if (b._score !== a._score) return b._score - a._score;
      return String(b.mtime || '').localeCompare(String(a.mtime || ''));
    });
    const total = out.length;
    const items = out.slice(0, limit).map(({ _score, ...rest }) => rest);
    return { items, total };
  }

  handle('doclib:search', (payload = {}) => {
    const params = {
      query: String(payload.query || '').slice(0, 200),
      filters: payload.filters && typeof payload.filters === 'object' ? payload.filters : {},
      limit: payload.limit,
      offset: payload.offset,
    };
    let doclib = { items: [], total: 0, source: 'doclib', indexed: 0 };
    try {
      doclib = getSearchIndex().search(params);
    } catch (e) {
      log('[Doclib] search failed:', e.message);
    }

    const wantsLocal = params.filters.source !== 'doclib';
    const forced = params.filters.fallback === true || params.filters.source === 'all' ||
      params.filters.source === 'local';
    const query = String(params.query || '').trim();
    let local = { items: [], total: 0 };
    if (wantsLocal && (forced || (query && doclib.items.length < (parseInt(params.limit, 10) || 50)))) {
      local = localCandidates(params);
      if (params.filters.source === 'local') {
        return { items: local.items, total: local.total, source: 'local', indexed: doclib.indexed || 0 };
      }
    }

    const seen = new Set(doclib.items.map(i => i.path));
    const merged = doclib.items.concat(local.items.filter(i => !seen.has(i.path)));
    const source = doclib.items.length && local.items.length ? 'mixed'
      : (doclib.items.length ? 'doclib' : (local.items.length ? 'local' : 'doclib'));
    return {
      items: merged, total: doclib.total + local.total, source,
      indexed: doclib.indexed || 0, localTotal: local.total,
    };
  });

  handle('doclib:search-status', () => getSearchIndex().status());
}

module.exports = { registerSearch };
