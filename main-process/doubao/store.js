'use strict';

/**
 * 豆包任务持久化（userData/doubao-pet-state.json）
 *
 * 保存：
 *  - date：当前日（YYYY-MM-DD），跨天自动重置当天数据；
 *  - noteId：当天「豆包工作任务」笔记 ID；
 *  - entries：当天已完成任务（最新在最前）；
 *  - reported：已完成上报去重键（sessionId + stoppedAt 2s 窗口）；
 *  - sessions：状态机快照，应用重启后继续跟踪。
 */

const fs = require('fs');
const path = require('path');

const EMPTY = () => ({ date: '', noteId: null, entries: [], reported: {}, sessions: null });

function _normalize(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  return {
    date: typeof data.date === 'string' ? data.date : '',
    noteId: typeof data.noteId === 'string' ? data.noteId : null,
    entries: Array.isArray(data.entries) ? data.entries : [],
    reported: data.reported && typeof data.reported === 'object' && !Array.isArray(data.reported)
      ? data.reported
      : {},
    sessions: data.sessions && typeof data.sessions === 'object' ? data.sessions : null,
  };
}

function _load(filePath, log) {
  try {
    if (!fs.existsSync(filePath)) return EMPTY();
    return _normalize(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch (e) {
    try { log.warn('[DoubaoPet] state load failed:', e.message); } catch (_) {}
    return EMPTY();
  }
}

function createStore(options = {}) {
  const filePath = options.filePath;
  const log = options.log || console;
  const maxEntries = options.maxEntries || 500;
  const maxReported = options.maxReported || 2000;
  if (!filePath) throw new Error('store: filePath required');

  let data = _load(filePath, log);
  let saveWarned = false;

  function save() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (e) {
      if (!saveWarned) {
        saveWarned = true;
        try { log.warn('[DoubaoPet] state save failed:', e.message); } catch (_) {}
      }
    }
  }

  function get() {
    return data;
  }

  function update(patch) {
    data = _normalize({ ...data, ...(patch || {}) });
    save();
    return data;
  }

  /** 跨天：重置当天数据，保留状态机会话快照 */
  function resetDay(date) {
    data = {
      date,
      noteId: null,
      entries: [],
      reported: {},
      sessions: data.sessions,
    };
    save();
  }

  function addEntry(entry) {
    if (!entry) return;
    data.entries = [entry].concat(data.entries).slice(0, maxEntries);
    save();
  }

  function setNoteId(noteId) {
    data.noteId = noteId || null;
    save();
  }

  function hasReported(key) {
    return !!(key && data.reported[key]);
  }

  function markReported(key, at) {
    if (!key) return;
    data.reported[key] = at || Date.now();
    const keys = Object.keys(data.reported);
    if (keys.length > maxReported) {
      keys.sort((a, b) => data.reported[a] - data.reported[b]);
      for (const k of keys.slice(0, keys.length - maxReported)) delete data.reported[k];
    }
    save();
  }

  function setSessions(snapshot) {
    data.sessions = snapshot || null;
    save();
  }

  return {
    path: filePath,
    get,
    update,
    resetDay,
    addEntry,
    setNoteId,
    hasReported,
    markReported,
    setSessions,
  };
}

module.exports = { createStore };
