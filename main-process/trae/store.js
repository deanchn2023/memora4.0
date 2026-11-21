'use strict';

/**
 * Trae 任务已提醒记录（跨重启去重）
 *
 * 只保留最近 500 条 turn_id，文件位于 userData/trae-pet-state.json。
 */

const fs = require('fs');
const path = require('path');

const MAX_KEYS = 500;

function createStore({ filePath, log = console } = {}) {
  const file = filePath || '';
  let data = { keys: [] };

  if (file) {
    try {
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (raw && Array.isArray(raw.keys)) data.keys = raw.keys.slice(-MAX_KEYS);
      }
    } catch (e) {
      try { log.warn('[TraePet] state load failed:', e.message); } catch (_) {}
    }
  }

  const index = new Set(data.keys);

  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ keys: data.keys.slice(-MAX_KEYS) }));
    } catch (e) {
      try { log.warn('[TraePet] state save failed:', e.message); } catch (_) {}
    }
  }

  return {
    has(key) { return index.has(String(key)); },
    mark(key) {
      const k = String(key);
      if (index.has(k)) return;
      index.add(k);
      data.keys.push(k);
      if (data.keys.length > MAX_KEYS) {
        const dropped = data.keys.splice(0, data.keys.length - MAX_KEYS);
        for (const d of dropped) index.delete(d);
      }
      persist();
    },
    size() { return index.size; },
  };
}

module.exports = { createStore };
