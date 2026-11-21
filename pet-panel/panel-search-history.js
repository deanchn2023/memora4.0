'use strict';

/**
 * 文件检索记录：近 7 天，按时间倒序，localStorage 持久化。
 * 同一关键词只保留最新一条，最多 40 条。
 */

window.PanelSearchHistory = (function () {
  const KEY = 'pet.search.history.v1';
  const MAX_DAYS = 7;
  const MAX_ITEMS = 40;

  function read() {
    let list = [];
    try {
      const raw = localStorage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) list = parsed;
    } catch (_) {
      list = [];
    }
    const since = Date.now() - MAX_DAYS * 24 * 60 * 60 * 1000;
    const seen = new Set();
    const out = [];
    for (const row of list) {
      const q = String((row && row.q) || '').trim();
      const ts = Number(row && row.ts) || 0;
      if (!q || ts < since) continue;
      const key = q.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ q, ts, count: Number(row.count) || 0 });
    }
    out.sort((a, b) => b.ts - a.ts);
    return out.slice(0, MAX_ITEMS);
  }

  function write(list) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch (_) {}
  }

  function record(query, count) {
    const q = String(query || '').trim();
    if (!q) return read();
    const list = read().filter((row) => row.q.toLowerCase() !== q.toLowerCase());
    list.unshift({ q, ts: Date.now(), count: Number(count) || 0 });
    const trimmed = list.slice(0, MAX_ITEMS);
    write(trimmed);
    return trimmed;
  }

  function clear() {
    write([]);
  }

  return { read, record, clear, maxDays: MAX_DAYS };
})();
