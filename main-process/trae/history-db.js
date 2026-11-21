'use strict';

/**
 * Trae CLI 历史库只读探针
 *
 * trae-cli 0.211 起把会话历史迁移到 ~/.trae/cli/thread_history_<N>.sqlite
 * （thread_turns / thread_items），rollout JSONL 不再随任务生成，
 * 旧监控因此看不到新任务。这里用系统 sqlite3 以只读 URI 打开历史库，
 * 联表 state 库的 threads 取 cwd / 标题；只在库文件（含 -wal）变化时
 * 才真正查询，避免每 4s 轮询反复起进程。不写任何文件。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CLI_ROOT = path.join(os.homedir(), '.trae', 'cli');
const RECENT_MS = 12 * 60 * 60 * 1000;
const MAX_ROWS = 50;
const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 60000;
const SQLITE_BIN = process.env.MEMORA_SQLITE3 || (process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3');
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'canceled', 'aborted', 'error', 'interrupted', 'truncated']);

/** 在 ~/.trae/cli 下取序号最大的 <prefix>_<N>.sqlite（库会随迁移升版本） */
function latestDb(prefix) {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(CLI_ROOT); } catch (_) { return null; }
  for (const name of names) {
    const m = new RegExp(`^${prefix}_(\\d+)\\.sqlite$`).exec(name);
    if (!m) continue;
    const n = Number(m[1]);
    if (!best || n > best.n) best = { n, file: path.join(CLI_ROOT, name) };
  }
  return best ? best.file : null;
}

/** 库文件与其 WAL 的 size+mtime 指纹 */
function statSig(file) {
  if (!file) return 'none';
  let out = '';
  for (const f of [file, `${file}-wal`]) {
    try {
      const st = fs.statSync(f);
      out += `${st.size}:${st.mtimeMs}|`;
    } catch (_) { out += '-|'; }
  }
  return out;
}

function queryTurns(turnsDb, stateDb, cutoffSec) {
  const lines = [];
  if (stateDb) {
    lines.push(`ATTACH DATABASE 'file:${stateDb.replace(/'/g, "''")}?mode=ro' AS st;`);
  }
  lines.push('SELECT t.thread_id AS threadId, t.turn_id AS turnId, t.status AS status,');
  lines.push(' t.started_at AS startedAt, t.completed_at AS completedAt, t.duration_ms AS durationMs,');
  if (stateDb) {
    lines.push(' th.cwd AS cwd, th.title AS title, th.preview AS preview, th.first_user_message AS firstUserMessage');
  } else {
    lines.push(' NULL AS cwd, NULL AS title, NULL AS preview, NULL AS firstUserMessage');
  }
  lines.push(stateDb
    ? 'FROM thread_turns t LEFT JOIN st.threads th ON th.id = t.thread_id'
    : 'FROM thread_turns t');
  lines.push(`WHERE COALESCE(t.completed_at, t.started_at, 0) >= ${cutoffSec}`);
  lines.push(`ORDER BY COALESCE(t.completed_at, t.started_at) DESC LIMIT ${MAX_ROWS};`);

  const raw = execFileSync(SQLITE_BIN, ['-readonly', '-json', turnsDb, lines.join('\n')], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const text = String(raw || '').trim();
  return text ? JSON.parse(text) : [];
}

function createHistorySource({ log = console } = {}) {
  let sig = '';
  let rows = [];
  let warned = false;
  let failures = 0;
  let retryAt = 0;
  let lastOkAt = 0;

  function poll(nowMs = Date.now()) {
    const turnsDb = latestDb('thread_history');
    if (!turnsDb) {
      sig = 'none';
      rows = [];
      return rows;
    }
    const stateDb = latestDb('state');
    const nextSig = `${turnsDb}|${stateDb}|${statSig(turnsDb)}|${statSig(stateDb)}`;
    // 指纹只有在查询成功后才前进，避免查询失败后被永久跳过（漏掉后续入库的 turn）
    if (nextSig === sig) return rows;
    // 失败后退避重试：库仍在变（如被 CLI 长期占用）时不会每 4s 起一次 sqlite 进程
    if (nowMs < retryAt) return rows;

    try {
      const list = queryTurns(turnsDb, stateDb, Math.floor((nowMs - RECENT_MS) / 1000));
      rows = list.map((r) => ({
        threadId: r.threadId || '',
        turnId: r.turnId || '',
        status: String(r.status || ''),
        startedAt: r.startedAt ? r.startedAt * 1000 : null,
        completedAt: r.completedAt ? r.completedAt * 1000 : null,
        durationMs: typeof r.durationMs === 'number' ? r.durationMs : null,
        cwd: r.cwd || '',
        title: r.title || '',
        preview: r.preview || '',
        firstUserMessage: r.firstUserMessage || '',
      }));
      sig = nextSig;
      failures = 0;
      retryAt = 0;
      lastOkAt = nowMs;
      warned = false;
    } catch (e) {
      // 保留上一轮成功结果：读取失败不代表任务不存在，不能让 runningCount 归零
      failures += 1;
      retryAt = nowMs + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * Math.pow(2, failures - 1));
      if (!warned) {
        warned = true;
        try { (log || console).warn('[TraePet] history db read failed:', e && e.message); } catch (_) {}
      }
    }
    return rows;
  }

  /** 库中标记为未结束的 turn（新版 CLI 通常只在完成时落库，多为 0） */
  function runningCount() {
    let n = 0;
    for (const r of rows) if (r.status && !TERMINAL.has(r.status)) n += 1;
    return n;
  }

  /** 只读健康度：连续失败次数与最近一次成功时间（用于状态展示/诊断） */
  function health() {
    return { ok: failures === 0, failures, lastOkAt };
  }

  function reset() {
    sig = '';
    rows = [];
    warned = false;
    failures = 0;
    retryAt = 0;
    lastOkAt = 0;
  }

  return { poll, runningCount, reset, health, CLI_ROOT };
}

module.exports = { createHistorySource, CLI_ROOT };
