'use strict';

/**
 * DSH 会话索引（只读）
 *
 * 从 <dshHome>/storages/session_projcache/sessions 读取会话元数据，
 * 供小忆面板「深度执行 · 最近任务」使用。不启动 DSH、不读写会话事件流。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_LIMIT = 6;

function createDshSessionIndex(opts) {
  const options = opts || {};
  const getDshHome = options.getDshHome || (() => '');
  const log = options.log || console;

  function readJson(file) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  function archivedIds(storagesDir) {
    const ws = readJson(path.join(storagesDir, 'workspace.json'));
    const list = ws && ws.global && Array.isArray(ws.global.archivedSessionIds)
      ? ws.global.archivedSessionIds
      : [];
    return new Set(list.map(String));
  }

  function rowOf(file, id) {
    const j = readJson(file);
    const record = j && j.record;
    const rows = record && record.rows;
    if (!rows) return null;

    const meta = (rows.sessionListMetadata && rows.sessionListMetadata.val) || {};
    if (meta.blank) return null;

    // 子代理会话不作为独立任务展示
    const sub = rows.subagent && rows.subagent.val;
    if (sub && sub.identity) return null;

    const stats = (rows.sessionStats && rows.sessionStats.val) || {};
    const turns = Number(stats.turns) || 0;
    if (!turns) return null; // 尚未产生对话的会话

    const identity = record.identity || {};
    const at = Number(meta.lastPromptAt) || Number(identity.createdAt) || 0;
    if (!at) return null;

    const rawTitle = String((rows.title && rows.title.val) || '').replace(/\s+/g, ' ').trim();
    return {
      id,
      title: rawTitle.slice(0, 40) || '深度执行',
      updatedAt: new Date(at).toISOString(),
      messageCount: turns,
    };
  }

  /** 最近 N 个 DSH 会话（按最后提问时间倒序） */
  function recent(limit) {
    const n = Number(limit) > 0 ? Number(limit) : DEFAULT_LIMIT;
    const home = String(getDshHome() || '');
    if (!home) return [];

    const storagesDir = path.join(home, 'storages');
    const dir = path.join(storagesDir, 'session_projcache', 'sessions');
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch (e) {
      if (log && log.warn) log.warn('[DSH] 读取会话索引失败:', e.message);
      return [];
    }

    const archived = archivedIds(storagesDir);
    const out = [];
    for (const f of files) {
      const id = f.replace(/\.json$/, '');
      if (archived.has(id)) continue;
      const row = rowOf(path.join(dir, f), id);
      if (row) out.push(row);
    }
    out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return out.slice(0, n);
  }

  return { recent };
}

module.exports = { createDshSessionIndex, DEFAULT_LIMIT };
