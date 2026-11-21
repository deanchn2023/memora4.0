'use strict';

/**
 * 配置变更审计（本地 JSONL，不含任何配置值）
 *
 * 每条记录：{ at, source, key, action, ok, error? }
 * - 严禁写入 before/after 值，避免密钥落盘到日志。
 * - 文件超过 2MB 时轮转为 .1（只保留一份历史）。
 */
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;

function createConfigAudit(userDataPath) {
  const dir = path.join(userDataPath, 'audit');
  const file = path.join(dir, 'config-changes.jsonl');

  function rotateIfNeeded() {
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_BYTES) fs.renameSync(file, `${file}.1`);
    } catch (_) { /* 文件不存在或轮转失败都不影响主流程 */ }
  }

  function append(entry) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const line = JSON.stringify({
        at: new Date().toISOString(),
        source: entry.source || 'unknown',
        key: entry.key,
        action: entry.action || 'set',
        ok: entry.ok !== false,
        ...(entry.error ? { error: String(entry.error).slice(0, 200) } : {}),
      });
      fs.appendFileSync(file, `${line}\n`);
      rotateIfNeeded();
    } catch (e) {
      console.warn('[ConfigAudit] append failed:', e.message);
    }
  }

  function list(limit = 50) {
    const max = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (!raw) return [];
      const lines = raw.split('\n').slice(-max);
      return lines.map((l) => {
        try { return JSON.parse(l); } catch (_) { return null; }
      }).filter(Boolean).reverse();
    } catch (_) {
      return [];
    }
  }

  return { append, list };
}

module.exports = { createConfigAudit };
