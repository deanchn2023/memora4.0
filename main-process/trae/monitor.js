'use strict';

/**
 * Trae CLI 任务只读探针
 *
 * 两个数据源，统一产出同样的完成任务事件：
 * 1. 旧版 rollout：读 ~/.trae/cli/sessions/<YYYY>/<MM>/<DD>/rollout-*.jsonl 的新增字节，
 *    从 task_started / task_complete 判定状态；
 * 2. 新版 SQLite：trae-cli 0.211+ 会话历史改存 ~/.trae/cli/thread_history_<N>.sqlite，
 *    rollout 不再生成，由 history-db.js 只读查 thread_turns。
 * 不读取消息正文落库、不修改任何文件，也不调用 trae-cli（其 dashboard 只有交互式 TUI）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHistorySource } = require('./history-db');

const SESSIONS_ROOT = path.join(os.homedir(), '.trae', 'cli', 'sessions');
const RECENT_MS = 12 * 60 * 60 * 1000; // 首次发现时只看近 12 小时改动的文件
const MAX_CHUNK = 1024 * 1024;         // 单次最多解析 1MB 追加内容

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dayDirs(nowMs) {
  const out = [];
  for (const offset of [0, 1]) {
    const d = new Date(nowMs - offset * 24 * 60 * 60 * 1000);
    const dir = path.join(SESSIONS_ROOT, String(d.getFullYear()), pad2(d.getMonth() + 1), pad2(d.getDate()));
    try {
      if (fs.existsSync(dir)) out.push(dir);
    } catch (_) {}
  }
  return out;
}

function titleOf(st) {
  const cwd = st.cwd || '';
  const base = path.basename(cwd);
  const ugly = !base || /^(workdir|agent-task-)/i.test(base) || /^[0-9a-f-]{8,}$/i.test(base);
  if (!ugly) return base;
  if (st.hint) return st.hint;
  if (base) {
    const parent = path.basename(path.dirname(cwd));
    if (parent && !/^(workspaces?|tmp)$/i.test(parent)) return parent;
  }
  return 'Trae 任务';
}

/** 从用户消息里抽取可读标题：优先 Assignment goal，否则取首个非空行 */
function hintFromText(text) {
  const raw = String(text || '');
  const m = /Assignment goal[^:：]*[:：]\s*([^\n]+)/.exec(raw);
  if (m && m[1].trim()) return m[1].trim().slice(0, 24);
  const lines = raw.split('\n').map((s) => s.trim()).filter(Boolean);
  const first = lines.find((s) => !/^You are running as a local coding agent/i.test(s)) || lines[0] || '';
  return first.slice(0, 24);
}

function createMonitor({ log = console } = {}) {
  /** @type {Map<string, {offset:number,partial:string,sessionId:string|null,cwd:string|null,pending:Map<string,{startedAt:number}>}>} */
  const files = new Map();
  const history = createHistorySource({ log });

  function stateFor(file) {
    let st = files.get(file);
    if (!st) {
      st = { offset: 0, partial: '', sessionId: null, cwd: null, hint: '', pending: new Map() };
      files.set(file, st);
    }
    return st;
  }

  function readNew(file, st) {
    let size;
    try { size = fs.statSync(file).size; } catch (_) { return ''; }
    if (size < st.offset) { st.offset = 0; st.partial = ''; } // 文件被截断/轮转
    if (size === st.offset) return '';
    const from = st.offset;
    const to = Math.min(size, from + MAX_CHUNK);
    const buf = Buffer.alloc(to - from);
    let fd = null;
    try {
      fd = fs.openSync(file, 'r');
      fs.readSync(fd, buf, 0, buf.length, from);
      st.offset = to;
      return buf.toString('utf8');
    } catch (e) {
      _log(log, 'read failed:', e.message);
      return '';
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
    }
  }

  function parseChunk(chunk, st, out) {
    const data = st.partial + chunk;
    const lines = data.split('\n');
    st.partial = lines.pop() || '';
    for (const line of lines) {
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch (_) { continue; }
      const p = obj && obj.payload;
      if (!p || typeof p !== 'object') continue;
      if (obj.type === 'session_meta') {
        st.sessionId = p.session_id || p.id || st.sessionId;
        st.cwd = p.cwd || st.cwd;
        continue;
      }
      if (obj.type === 'history_mutation' && !st.hint) {
        const items = Array.isArray(p.display_completions) ? p.display_completions : [];
        for (const c of items) {
          const it = c && c.item;
          if (!it || it.type !== 'UserMessage') continue;
          const parts = Array.isArray(it.content) ? it.content : [];
          const text = parts.filter((x) => x && typeof x.text === 'string').map((x) => x.text).join('\n');
          const hint = hintFromText(text);
          if (hint) { st.hint = hint; break; }
        }
        continue;
      }
      if (obj.type !== 'event_msg') continue;
      if (p.type === 'task_started' && p.turn_id) {
        st.pending.set(p.turn_id, { startedAt: p.started_at ? p.started_at * 1000 : Date.now() });
        continue;
      }
      if (p.type === 'task_complete' && p.turn_id) {
        const started = st.pending.get(p.turn_id) || null;
        st.pending.delete(p.turn_id);
        const completedAt = obj.timestamp ? Date.parse(obj.timestamp) : Date.now();
        out.push({
          sessionId: st.sessionId || path.basename(path.dirname(path.dirname(st.cwd || ''))),
          turnId: p.turn_id,
          title: titleOf(st),
          startedAt: started ? started.startedAt : null,
          completedAt: completedAt || Date.now(),
          durationMs: started ? Math.max(0, completedAt - started.startedAt) : null,
        });
      }
    }
  }

  /** 扫描今日 + 昨日的会话文件 / SQLite 历史库，返回本轮新出现的完成任务 */
  function poll(nowMs = Date.now()) {
    const out = [];
    for (const dir of dayDirs(nowMs)) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (_) { continue; }
      for (const name of names) {
        if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
        const file = path.join(dir, name);
        let stat;
        try { stat = fs.statSync(file); } catch (_) { continue; }
        if (!files.has(file) && nowMs - stat.mtimeMs > RECENT_MS) continue;
        const st = stateFor(file);
        const chunk = readNew(file, st);
        if (chunk) parseChunk(chunk, st, out);
      }
    }
    for (const row of history.poll(nowMs)) {
      if (!row.turnId || row.status !== 'completed' || !row.completedAt) continue;
      out.push({
        sessionId: row.threadId,
        turnId: row.turnId,
        title: titleOf({ cwd: row.cwd, hint: hintFromText(row.title || row.preview || row.firstUserMessage) }),
        startedAt: row.startedAt,
        completedAt: row.completedAt,
        durationMs: row.durationMs,
      });
    }
    return out;
  }

  /** 是否有正在运行的任务（rollout 的未完成 task_started 或库中未结束 turn） */
  function runningCount() {
    let n = 0;
    for (const st of files.values()) n += st.pending.size;
    return Math.max(n, history.runningCount());
  }

  function reset() {
    files.clear();
    history.reset();
  }

  function health() {
    return history.health();
  }

  return { poll, runningCount, reset, health, SESSIONS_ROOT };
}

function _log(logger, ...args) {
  try { (logger || console).warn('[TraePet]', ...args); } catch (_) {}
}

module.exports = { createMonitor, SESSIONS_ROOT };
