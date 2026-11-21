// ============================================================
// versionGroups.js — 近似同名「版本族」识别（纯函数，可单测）
//
// 职责：
//   1. normalizeName：去扩展名 / 副本标记 / 版本标记 / 日期后缀，折叠分隔符
//   2. extractVersion：抽取版本号用于排序（v1.2 / _3 / 第2版）
//   3. groupVersions：按归一化名 + token 相似度（Jaccard / 编辑距离）归族
//   4. sortVersions：版本号优先、mtime 次之，标出「最新版本」
//
// 不做任何磁盘操作；由 IPC 层传入文档视图。
// ============================================================

const COPY_MARK_RE = /(\(|（|\[)\s*\d{1,3}\s*(\)|）|\])/g;
const COPY_WORD_RE = /(^|[\s\-_.])(副本|copy|final|最终版|定稿|最新版|修改版|备份)(?=$|[\s\-_.])/gi;
const CORE_VERSION_RE = /(^|[\s\-_.])(v|ver|version)\s*(\d+(?:\.\d+)*)/gi;

function stripExt(name) {
  const base = String(name || '');
  const idx = base.lastIndexOf('.');
  if (idx > 0 && base.length - idx <= 12) return base.slice(0, idx);
  return base;
}

/** 归一化名：小写、去副本/版本/日期标记、分隔符折叠为单空格 */
function normalizeName(name) {
  let s = stripExt(name).toLowerCase();
  s = s.replace(COPY_MARK_RE, ' ');
  s = s.replace(/\b(copy|final)\b/gi, ' ');
  s = s.replace(COPY_WORD_RE, '$1');
  // 日期后缀：_20250101 / -2025-01-01 / 2025年1月1日
  s = s.replace(/[_\- ]20\d{2}[-_.年]?\d{1,2}[-_.月]?\d{1,2}日?/g, ' ');
  // 版本标记：v1 / v1.2.3 / version_2
  s = s.replace(CORE_VERSION_RE, '$1');
  // 末尾纯数字（如「方案 3」）不参与归一化名，但保留在版本号中
  s = s.replace(/[_\-—–]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s || stripExt(name).toLowerCase();
}

/** 抽取版本号（数组形式便于比较）；无版本返回 null */
function extractVersion(name) {
  const raw = stripExt(name);
  let m = raw.match(/(?:^|[\s\-_.])(?:v|ver|version)\s*(\d+(?:\.\d+)*)/i);
  if (!m) m = raw.match(/(?:^|[\s\-_])第\s*(\d+)\s*版/);
  if (!m) m = raw.match(/_(\d+(?:\.\d+)+)$/);
  if (!m) m = raw.match(/[\s\-](\d{1,3})$/);
  if (!m) return null;
  return m[1].split('.').map(n => parseInt(n, 10)).filter(n => Number.isFinite(n));
}

/** 归一化名 → token（中文连续串生成双字 + 单字，英文按词） */
function tokenize(norm) {
  const out = new Set();
  const parts = String(norm || '').split(/[\s_\-—–,，、]+/).filter(Boolean);
  for (const part of parts) {
    out.add(part);
    if (/[\u4e00-\u9fff]/.test(part)) {
      for (let i = 0; i < part.length; i++) {
        out.add(part[i]);
        if (i + 1 < part.length) out.add(part.slice(i, i + 2));
      }
    }
  }
  return [...out].slice(0, 24);
}

function jaccard(a, b) {
  const sa = new Set(a);
  const sb = new Set(b);
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/** 编辑距离（带上限提前退出） */
function editDistance(a, b, max = 3) {
  const s = String(a), t = String(b);
  if (Math.abs(s.length - t.length) > max) return max + 1;
  let prev = new Array(t.length + 1);
  let cur = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;
  for (let i = 1; i <= s.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    const tmp = prev; prev = cur; cur = tmp;
  }
  return prev[t.length];
}

function cmpVersion(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function makeMember(doc) {
  const name = doc.name || (doc.primaryPath ? doc.primaryPath.split('/').pop() : '');
  return {
    id: doc.id || '',
    name,
    path: doc.primaryPath || '',
    size: Number(doc.size) || 0,
    mtime: doc.mtime || '',
    type: doc.type || 'other',
    hash: doc.hash || '',
    missing: !!doc.missing,
    nameNorm: normalizeName(name),
    version: extractVersion(name),
    tokens: tokenize(normalizeName(name)),
  };
}

/** 版本排序：版本号降序 → mtime 降序 → 路径短者优先 */
function sortVersions(members) {
  return members.slice().sort((a, b) => {
    const v = cmpVersion(b.version, a.version);
    if (v) return v;
    const m = String(b.mtime || '').localeCompare(String(a.mtime || ''));
    if (m) return m;
    return String(a.path || '').length - String(b.path || '').length;
  });
}

/**
 * 归族。docs: [{id,name,primaryPath,size,mtime,type,hash,missing}]
 * opts: { fuzzyThreshold=0.86, maxEditDistance=3, maxGroupSize=50 }
 * 返回 [{ groupId, label, latest, versions:[{...,isLatest}] }]
 */
function groupVersions(docs, opts = {}) {
  const threshold = Number(opts.fuzzyThreshold) || 0.86;
  const maxEdit = Number.isFinite(opts.maxEditDistance) ? opts.maxEditDistance : 3;
  const maxGroup = Number(opts.maxGroupSize) || 50;

  const members = (docs || []).map(makeMember).filter(m => m.path && !m.missing);
  const groups = [];
  const byNorm = new Map();
  const tokenIndex = new Map(); // token → Set<groupIndex>

  const linkGroup = (gi, m) => {
    groups[gi].members.push(m);
    for (const tk of m.tokens) {
      if (!tokenIndex.has(tk)) tokenIndex.set(tk, new Set());
      tokenIndex.get(tk).add(gi);
    }
  };

  for (const m of members) {
    // 1) 归一化名完全相同 → 直接归族
    if (byNorm.has(m.nameNorm)) {
      const gi = byNorm.get(m.nameNorm);
      if (groups[gi].members.length < maxGroup) { linkGroup(gi, m); continue; }
    }

    // 2) 模糊匹配：仅在同 token 的候选族中比较（控制复杂度）
    let best = -1;
    let bestScore = 0;
    const cand = new Set();
    for (const tk of m.tokens.slice(0, 8)) {
      for (const gi of (tokenIndex.get(tk) || [])) cand.add(gi);
    }
    for (const gi of cand) {
      const g = groups[gi];
      if (g.members.length >= maxGroup) continue;
      const leader = g.members[0];
      const lenDiff = Math.abs(leader.nameNorm.length - m.nameNorm.length);
      if (lenDiff > Math.max(3, leader.nameNorm.length * 0.3)) continue;
      const score = jaccard(leader.tokens, m.tokens);
      const dist = editDistance(leader.nameNorm, m.nameNorm, maxEdit);
      const ok = score >= threshold || dist <= maxEdit;
      if (!ok) continue;
      const rank = score + (dist <= maxEdit ? 0.05 : 0);
      if (rank > bestScore) { bestScore = rank; best = gi; }
    }
    if (best >= 0) { linkGroup(best, m); continue; }

    // 3) 新族
    const gi = groups.length;
    groups.push({
      groupId: 'vg_' + String(m.nameNorm).replace(/[^\w\u4e00-\u9fff]+/g, '_').slice(0, 40),
      label: m.nameNorm,
      members: [],
    });
    for (const tk of m.tokens) {
      if (!tokenIndex.has(tk)) tokenIndex.set(tk, new Set());
      tokenIndex.get(tk).add(gi);
    }
    groups[gi].members.push(m);
    byNorm.set(m.nameNorm, gi);
  }

  const out = [];
  for (const g of groups) {
    if (g.members.length < 2) continue;
    const versions = sortVersions(g.members).map((m, i) => ({ ...m, isLatest: i === 0 }));
    out.push({
      groupId: g.groupId || ('vg_' + out.length),
      label: versions[0].name,
      latest: versions[0],
      versions,
      totalSize: versions.reduce((n, v) => n + v.size, 0),
    });
  }
  out.sort((a, b) => (b.versions.length - a.versions.length) ||
    String(b.latest.mtime || '').localeCompare(String(a.latest.mtime || '')));
  return out;
}

module.exports = {
  normalizeName,
  extractVersion,
  tokenize,
  jaccard,
  editDistance,
  groupVersions,
  sortVersions,
};
