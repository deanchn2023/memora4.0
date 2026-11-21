// ============================================================
// searchIndex.js — 文档库统一检索索引（主进程，内存态）
//
// 数据来源：doclibStore 的 docs（只读），正文片段来自 textExtract 缓存。
// 匹配：名称 > 归一化名 > 拼音全拼/首字母 > 路径 > 正文；支持轻量修饰符
//       type:pdf  dir:客户A  before:2025-01  after:2025-01  source:managed|local
//       status:dup|version|missing
// 索引在 lastScanned / 文档数变化后自动重建；2 万文件线性扫描满足 P95 <120ms。
// ============================================================

const { pinyinOf } = require('./pinyin');
const { normalizeName, groupVersions } = require('./versionGroups');

function lower(s) { return String(s || '').toLowerCase(); }

function parseDate(s) {
  const v = String(s || '').trim();
  if (!v) return 0;
  if (/^\d{4}-\d{2}$/.test(v)) return new Date(v + '-01T00:00:00').getTime();
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
}

function parseQuery(raw) {
  const tokens = [];
  const filters = {};
  for (const part of String(raw || '').trim().split(/\s+/)) {
    if (!part) continue;
    const m = part.match(/^(type|dir|before|after|source|status):(.+)$/i);
    if (m) { filters[m[1].toLowerCase()] = m[2]; continue; }
    tokens.push(part.toLowerCase());
  }
  return { tokens, filters, raw: String(raw || '').trim() };
}

function createSearchIndex({ getStore, getExtractor, log = console.warn }) {
  let entries = [];
  let idMap = new Map();
  let builtKey = '';
  let builtAt = 0;
  let building = false;

  const ext = () => getExtractor();

  function docsFromStore() {
    const store = getStore();
    const raw = store && store.data && Array.isArray(store.data.docs) ? store.data.docs : null;
    if (raw) {
      return raw.map(d => ({
        id: d.id, name: d.name, type: d.type, size: d.size, mtime: d.mtime,
        missing: !!d.missing, primaryPath: d.primaryPath, hash: d.hash,
        paths: Array.isArray(d.paths) ? d.paths : [],
      }));
    }
    return store.listDocs('');
  }

  function makeEntry(doc) {
    const name = doc.name || '';
    const paths = doc.paths || [];
    const pathList = paths.map(p => p.path).filter(Boolean);
    const managed = paths.some(p => p.source && (p.source.kind === 'scan' || p.source.kind === 'note'));
    const py = pinyinOf(name);
    return {
      id: doc.id,
      name,
      nameLower: lower(name),
      norm: normalizeName(name),
      pyFull: py.full,
      pyInit: py.initials,
      type: doc.type || 'other',
      size: Number(doc.size) || 0,
      mtime: doc.mtime || '',
      missing: !!doc.missing,
      primaryPath: doc.primaryPath || pathList[0] || '',
      pathLower: lower(pathList.join('\n')),
      pathCount: pathList.length,
      managed,
      hash: doc.hash || '',
      groupId: '',
      textRaw: '',
      textLower: '',
    };
  }

  function rebuild() {
    if (building) return;
    building = true;
    try {
      const docs = docsFromStore();
      const groups = groupVersions(docs, {});
      const gmap = new Map();
      for (const g of groups) for (const v of g.versions) gmap.set(v.id, g.groupId);

      const next = [];
      const map = new Map();
      for (const doc of docs) {
        if (!doc || !doc.id) continue;
        const e = makeEntry(doc);
        e.groupId = gmap.get(e.id) || '';
        const preview = ext() ? ext().get(e.id) : '';
        if (preview) { e.textRaw = preview; e.textLower = lower(preview); }
        next.push(e);
        map.set(e.id, e);
        if (ext()) {
          const st = ext().ensure(doc);
          if (st === 'pending' && !e.textRaw) e.pendingText = true;
        }
      }
      entries = next;
      idMap = map;
      builtKey = currentKey();
      builtAt = Date.now();
    } catch (e) {
      log('[Doclib] search index build failed:', e.message);
    } finally {
      building = false;
    }
  }

  function currentKey() {
    const store = getStore();
    const data = store && store.data;
    if (!data) return '';
    return String(data.lastScanned || '') + '|' + (Array.isArray(data.docs) ? data.docs.length : 0);
  }

  function ensureBuilt(force = false) {
    if (force) { builtKey = ''; }
    if (builtKey !== currentKey() || !entries.length) rebuild();
  }

  /** 正文抽取完成后回填单个条目，避免整表重建 */
  function onExtractReady(docId) {
    const e = idMap.get(docId);
    if (!e || !ext()) return;
    const text = ext().get(docId);
    if (!text) return;
    e.textRaw = text;
    e.textLower = lower(text);
    delete e.pendingText;
  }

  function scoreOf(e, tokens) {
    if (!tokens.length) return 1;
    let score = 0;
    for (const tk of tokens) {
      let best = 0;
      if (e.nameLower === tk) best = 2000;
      else if (e.nameLower.startsWith(tk)) best = 600;
      else if (e.nameLower.includes(tk)) best = 420;
      else if (e.norm.includes(tk)) best = 380;
      else if (e.pyFull.startsWith(tk)) best = 320;
      else if (e.pyInit.startsWith(tk)) best = 300;
      else if (e.pyFull.includes(tk)) best = 240;
      else if (e.pyInit.includes(tk)) best = 220;
      else if (e.pathLower.includes(tk)) best = 120;
      else if (e.textLower.includes(tk)) best = 70;
      if (!best) return 0; // 多 token 采用 AND 语义
      score += best;
    }
    return score;
  }

  function matchFilters(e, f) {
    if (f.type && f.type !== 'all') {
      const wanted = String(f.type).split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      if (wanted.length && !wanted.includes(lower(e.type))) return false;
    }
    if (f.dir && !e.pathLower.includes(lower(f.dir))) return false;
    if (f.source === 'managed' && !e.managed) return false;
    if (f.source === 'local') return false; // 未纳管结果由 local-files 回退补充
    if (f.since) {
      const t = parseDate(f.since);
      if (t && new Date(e.mtime || 0).getTime() < t) return false;
    }
    if (f.before) {
      const t = parseDate(f.before);
      if (t && new Date(e.mtime || 0).getTime() >= t) return false;
    }
    if (f.status === 'dup' && e.pathCount < 2) return false;
    if (f.status === 'version' && !e.groupId) return false;
    if (f.status === 'missing' && !e.missing) return false;
    return true;
  }

  function snippetOf(e, tokens) {
    if (!e.textRaw) return '';
    for (const tk of tokens) {
      const i = e.textLower.indexOf(tk);
      if (i >= 0) {
        const start = Math.max(0, i - 40);
        return (start ? '…' : '') + e.textRaw.slice(start, i + 120).replace(/\s+/g, ' ') + '…';
      }
    }
    return e.textRaw.slice(0, 140).replace(/\s+/g, ' ') + (e.textRaw.length > 140 ? '…' : '');
  }

  function toItem(e, tokens) {
    return {
      id: e.id, name: e.name, path: e.primaryPath, size: e.size, mtime: e.mtime,
      type: e.type, hash: e.hash, missing: e.missing,
      managed: e.managed, pathCount: e.pathCount, versionGroupId: e.groupId,
      snippet: snippetOf(e, tokens),
      source: 'doclib',
    };
  }

  /**
   * 检索。params: { query, filters:{type,dir,since,before,source,status}, limit, offset }
   * 返回 { items, total, source:'doclib' }
   */
  function search(params = {}) {
    ensureBuilt();
    const parsed = parseQuery(params.query);
    const filters = Object.assign({}, parsed.filters, params.filters || {});
    const tokens = parsed.tokens;
    const limit = Math.min(Math.max(parseInt(params.limit, 10) || 50, 1), 200);
    const offset = Math.max(parseInt(params.offset, 10) || 0, 0);

    const scored = [];
    for (const e of entries) {
      if (!matchFilters(e, filters)) continue;
      const score = scoreOf(e, tokens);
      if (!score) continue;
      scored.push({ e, score });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.e.missing !== b.e.missing) return a.e.missing ? 1 : -1;
      const m = String(b.e.mtime || '').localeCompare(String(a.e.mtime || ''));
      if (m) return m;
      return a.e.nameLower.localeCompare(b.e.nameLower);
    });

    const total = scored.length;
    const items = scored.slice(offset, offset + limit).map(s => toItem(s.e, tokens));
    return { items, total, source: 'doclib', indexed: entries.length, builtAt };
  }

  function status() {
    ensureBuilt();
    const counters = ext() ? ext().status() : { cached: 0, pending: 0, skipped: 0, queue: 0 };
    return {
      indexed: entries.length,
      textCached: counters.cached,
      textPending: counters.pending + counters.queue,
      textSkipped: counters.skipped,
      builtAt,
      lastScanned: (getStore() && getStore().data && getStore().data.lastScanned) || '',
    };
  }

  function invalidate() { builtKey = ''; }

  return { search, status, invalidate, onExtractReady, rebuild };
}

module.exports = { createSearchIndex, parseQuery };
