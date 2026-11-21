// ============================================================
// organizeRules.js — 用户归类规则 + 桌面清理分组（纯函数，可单测）
//
// 规则结构：
//   { id, name, match:{ ext:[], nameKeywords:[], dirPrefix, mtimeBefore },
//     target, priority }
// 优先级：priority 大者先；用户规则命中则覆盖内置分类器的 primary 建议，
// 但仍保留 links（多视角链接），不改变计划结构。
// ============================================================

const CATEGORY_GROUPS = [
  { key: 'doc', label: '文档', types: ['document', 'spreadsheet', 'presentation'] },
  { key: 'image', label: '图片', types: ['image'] },
  { key: 'installer', label: '安装包', types: [], exts: ['dmg', 'pkg', 'exe', 'msi', 'appimage', 'deb', 'rpm'] },
  { key: 'archive', label: '压缩包', types: ['archive'], exts: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2'] },
  { key: 'shortcut', label: '快捷方式', types: [], exts: ['lnk', 'webloc', 'url', 'alias', 'desktop'] },
  { key: 'media', label: '音视频', types: ['video', 'audio'] },
  { key: 'other', label: '其他', types: ['code', 'other'] },
];

function extOf(p) {
  return String(p || '').split('.').pop().toLowerCase();
}

function normalizeRule(raw = {}) {
  const match = raw.match || {};
  const rule = {
    id: String(raw.id || ('or_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6))),
    name: String(raw.name || '').trim().slice(0, 40),
    target: String(raw.target || '').replace(/^[/\\]+|[/\\]+$/g, '').trim().slice(0, 120),
    priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 50,
    match: {
      ext: Array.isArray(match.ext)
        ? match.ext.map(x => String(x).toLowerCase().replace(/^\./, '')).filter(Boolean).slice(0, 20)
        : String(match.ext || '').split(/[,，\s]+/).map(x => x.toLowerCase().replace(/^\./, '')).filter(Boolean).slice(0, 20),
      nameKeywords: Array.isArray(match.nameKeywords)
        ? match.nameKeywords.map(x => String(x).trim()).filter(Boolean).slice(0, 20)
        : String(match.nameKeywords || '').split(/[,，]+/).map(x => x.trim()).filter(Boolean).slice(0, 20),
      dirPrefix: String(match.dirPrefix || '').trim(),
      mtimeBefore: String(match.mtimeBefore || '').trim(),
    },
  };
  return rule;
}

function validateRule(rule) {
  if (!rule.target) return { ok: false, error: 'TARGET_REQUIRED' };
  if (/\.\./.test(rule.target)) return { ok: false, error: 'BAD_TARGET' };
  const m = rule.match;
  if (!m.ext.length && !m.nameKeywords.length && !m.dirPrefix) return { ok: false, error: 'MATCH_REQUIRED' };
  return { ok: true };
}

function matchRule(item, rule) {
  if (!item || !rule) return false;
  const name = String(item.name || '').toLowerCase();
  const source = String(item.source || '');
  const m = rule.match || {};
  if (m.ext && m.ext.length) {
    const ext = extOf(item.source || item.name);
    if (!m.ext.includes(ext)) return false;
  }
  if (m.dirPrefix) {
    const prefix = String(m.dirPrefix).toLowerCase();
    if (!source.toLowerCase().startsWith(prefix)) return false;
  }
  if (m.nameKeywords && m.nameKeywords.length) {
    const hit = m.nameKeywords.some(k => name.includes(String(k).toLowerCase()));
    if (!hit) return false;
  }
  if (m.mtimeBefore) {
    const t = new Date(m.mtimeBefore).getTime();
    if (Number.isFinite(t) && item.mtime) {
      if (new Date(item.mtime).getTime() >= t) return false;
    }
  }
  return true;
}

/** 将命中的用户规则覆盖到计划条目；返回 { plan, matched }（就地修改 items） */
function applyRulesToPlan(plan, rules) {
  const list = (Array.isArray(rules) ? rules : [])
    .map(normalizeRule)
    .filter(r => validateRule(r).ok)
    .sort((a, b) => b.priority - a.priority);
  if (!list.length || !plan || !Array.isArray(plan.items)) return { plan, matched: 0 };

  let matched = 0;
  for (const item of plan.items) {
    const rule = list.find(r => matchRule(item, r));
    if (!rule) continue;
    matched++;
    item.primary = {
      axis: 'rule',
      segments: rule.target.split('/').filter(Boolean),
      confidence: 'high',
      reasons: ['rule:' + (rule.name || rule.id)],
    };
    if (item.status !== 'link-only') item.status = 'move';
    item.selected = true;
    item.ruleId = rule.id;
  }
  return { plan, matched };
}

/** 按桌面清理分类分组（用于向导展示） */
function groupItems(items) {
  const groups = CATEGORY_GROUPS.map(g => ({ ...g, items: [], size: 0 }));
  const byKey = new Map(groups.map(g => [g.key, g]));
  for (const it of Array.isArray(items) ? items : []) {
    const ext = extOf(it.source || it.name);
    let g = groups.find(x => (x.exts || []).includes(ext)) ||
            groups.find(x => (x.types || []).includes(it.type));
    if (!g) g = byKey.get('other');
    g.items.push(it);
    g.size += Number(it.size) || 0;
  }
  return groups.filter(g => g.items.length).map(g => ({
    key: g.key, label: g.label, count: g.items.length, size: g.size, items: g.items,
  }));
}

function summarize(items) {
  const list = Array.isArray(items) ? items : [];
  const selected = list.filter(i => i.selected);
  return {
    total: list.length,
    selected: selected.length,
    selectedSize: selected.reduce((n, i) => n + (Number(i.size) || 0), 0),
    unmatched: list.filter(i => i.primary && i.primary.axis === 'unmatched').length,
    linkOnly: list.filter(i => i.status === 'link-only').length,
  };
}

module.exports = {
  CATEGORY_GROUPS,
  normalizeRule,
  validateRule,
  matchRule,
  applyRulesToPlan,
  groupItems,
  summarize,
};
