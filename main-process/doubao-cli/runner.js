'use strict';

/**
 * 豆包 CLI 非交互执行器（纯 Node）
 *
 * 职责：并发控制 → 建任务目录 → spawn CLI → 捕获 stdout/stderr →
 *       对比工作区产物 → 落盘任务档案 → 支持 wait/cancel。
 *
 * 安全约束：
 *  - cwd 必须在 DoubaoWork 根目录内（workspace.assertInsideRoot）
 *  - 默认 always_allow，调用方需先获得用户确认；禁止默认 bypass
 *  - 环境变量过滤，不透传密钥类变量
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const locate = require('./locate');
const workspace = require('./workspace');
const tasks = require('./tasks');
const artifacts = require('./artifacts');
const attachments = require('../attachments/prepare');
const io = require('./spawn-io');

const MAX_CONCURRENT = 2;
const DEFAULT_TIMEOUT = 10 * 60 * 1000;
const MAX_TIMEOUT = 30 * 60 * 1000;
const DEFAULT_WAIT = 10 * 60 * 1000;
/** CLI --effort 支持的推理强度档位 */
const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const active = new Map();
const finished = new Map();
const listeners = new Set();

// 非交互模式下的审批提示（best-effort）：命中后把任务置为 waiting_approval，等待 approve()
const APPROVAL_PROMPT = /(\[y\/n\]|\(y\/n\)|\(yes\/no\)|\by\/n\b|是否允许|是否继续|允许执行|需要授权|需要确认|permission required|approve this|allow this|continue\?)/i;

function onEvent(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(ev) {
  const payload = { at: Date.now(), ...(ev || {}) };
  for (const fn of listeners) {
    try { fn(payload); } catch (_) { /* 监听器异常不影响执行器 */ }
  }
}

function clampTimeout(value, fallback = DEFAULT_TIMEOUT) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(n, 10 * 1000), MAX_TIMEOUT);
}

function buildArgs({ prompt, sessionId, cwd, model, permissionMode, effort }) {
  const args = [];
  if (sessionId) args.push('--resume', sessionId);
  args.push('-p', prompt);
  args.push('-C', cwd);
  args.push('--permission-mode', permissionMode);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  return args;
}

function remember(record) {
  finished.set(record.id, record);
  if (finished.size > 50) {
    const oldest = finished.keys().next().value;
    finished.delete(oldest);
  }
}

function finalize(entry, code, signal, error) {
  if (entry.finalized) return;
  entry.finalized = true;
  if (entry.timer) clearTimeout(entry.timer);

  const rec = entry.record;
  const now = Date.now();
  rec.finishedAt = new Date(now).toISOString();
  rec.exitCode = typeof code === 'number' ? code : null;
  rec.signal = signal || null;
  rec.durationMs = entry.startedMs ? now - entry.startedMs : null;
  rec.status = entry.canceled ? 'canceled' : (error || code !== 0 ? 'failed' : 'done');
  if (entry.timedOut) rec.error = 'TIMEOUT';
  else if (error) rec.error = String(error.message || error);

  let list = [];
  try {
    const after = artifacts.snapshot(entry.cwd);
    list = artifacts.diff(entry.before, after);
    tasks.writeArtifacts(entry.dir, list);
  } catch (e) {
    rec.error = rec.error || `artifacts: ${e.message}`;
  }

  try {
    const trunc = tasks.writeOutputs(entry.dir, entry.stdout, entry.stderr);
    rec.stdoutTruncated = trunc.stdoutTruncated;
    rec.stderrTruncated = trunc.stderrTruncated;
  } catch (e) {
    rec.error = rec.error || `output: ${e.message}`;
  }

  rec.stdoutBytes = Buffer.byteLength(entry.stdout || '', 'utf8');
  rec.stderrBytes = Buffer.byteLength(entry.stderr || '', 'utf8');
  rec.artifactsCount = list.length;
  rec.outputExcerpt = String(entry.stdout || '').slice(0, 4000);

  try {
    tasks.writeSummary(entry.dir, rec, list);
    tasks.writeRecord(entry.dir, rec);
  } catch (e) {
    /* 落盘失败不阻断等待方 */
  }

  io.closeStdin(entry);
  active.delete(rec.id);
  remember(rec);
  emit({ type: 'finished', task: rec, taskDir: entry.dir, artifacts: list });

  const payload = { ok: true, task: rec, taskDir: entry.dir, artifacts: list };
  for (const waiter of entry.waiters.splice(0)) {
    try { waiter(payload); } catch (_) { /* ignore */ }
  }
}

/**
 * 发起一次 CLI 任务。返回 { ok, task, taskDir } 或 { ok:false, error }。
 * 默认不等待执行完成；调用方用 wait() 取结果。
 */
function run(opts = {}) {
  const status = locate.getStatus();
  if (!status.installed) {
    return Promise.resolve({
      ok: false,
      error: 'DOUBAO_CLI_NOT_FOUND',
      hint: '未找到 doubao 可执行文件，请确认已安装 @bytedance-dev/doubao-cli 并登录',
    });
  }
  if (active.size >= MAX_CONCURRENT) {
    return Promise.resolve({
      ok: false,
      error: 'BUSY',
      hint: `已有 ${active.size} 个豆包 CLI 任务在运行，请先 wait/cancel`,
      running: [...active.keys()],
    });
  }
  // 跨进程并发保护：MCP 子进程与面板可能同时发起任务，CLI 自身不允许并行实例
  const diskRunning = countRunningFromDisk(200);
  if (diskRunning >= MAX_CONCURRENT) {
    return Promise.resolve({
      ok: false,
      error: 'BUSY',
      hint: `已有 ${diskRunning} 个豆包 CLI 任务在运行（含其他进程），请稍后再试`,
    });
  }

  const prompt = String(opts.prompt || '').trim();
  if (!prompt) return Promise.resolve({ ok: false, error: 'EMPTY_PROMPT' });

  const title = String(opts.title || prompt.replace(/\s+/g, ' ').slice(0, 40)).trim();
  const id = workspace.newTaskId();
  const created = workspace.createTaskDir(title, id);

  let cwd = created.workspace;
  try {
    if (opts.cwd) cwd = workspace.assertInsideRoot(opts.cwd);
    fs.mkdirSync(cwd, { recursive: true });
  } catch (e) {
    return Promise.resolve({ ok: false, error: 'INVALID_CWD', message: e.message });
  }

  const attach = attachments.prepare(cwd, opts.attachments, prompt);
  if (!attach.ok) {
    try { fs.rmSync(created.dir, { recursive: true, force: true }); } catch (_) {}
    return Promise.resolve(attach);
  }

  const sessionId = String(opts.sessionId || '').trim();
  const model = String(opts.model || '').trim();
  const effort = EFFORT_LEVELS.includes(opts.effort) ? opts.effort : '';
  const permissionMode = ['ask_always', 'ask_risky', 'always_allow'].includes(opts.permissionMode)
    ? opts.permissionMode
    : 'always_allow';
  const timeoutMs = clampTimeout(opts.timeoutMs);

  const record = {
    id,
    title,
    prompt,
    sessionId: sessionId || null,
    model: model || null,
    effort: effort || null,
    source: String(opts.source || 'cli'),
    hidden: !!opts.hidden,
    permissionMode,
    cwd,
    workspaceDir: created.workspace,
    status: 'starting',
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    signal: null,
    durationMs: null,
    timeoutMs,
    stdoutBytes: 0,
    stderrBytes: 0,
    artifactsCount: 0,
    attachments: attach.items.map(({ name, rel, size }) => ({ name, rel, size })),
    archived: false,
    error: null,
  };

  try {
    tasks.writePrompt(created.dir, attach.prompt);
    tasks.writeRecord(created.dir, record);
  } catch (e) {
    return Promise.resolve({ ok: false, error: 'WRITE_TASK_FAILED', message: e.message });
  }

  const entry = {
    dir: created.dir,
    cwd,
    record,
    before: artifacts.snapshot(cwd),
    stdout: '',
    stderr: '',
    waiters: [],
    canceled: false,
    timedOut: false,
    finalized: false,
    startedMs: 0,
    timer: null,
    child: null,
    approvalPending: false,
  };
  active.set(id, entry);

  return new Promise((resolve) => {
    let settled = false;
    const settle = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    let child;
    try {
      const stdin = io.openStdin(created.dir);
      entry.stdinFd = stdin.fd;
      entry.stdinFifo = stdin.fifo;
      child = spawn(status.bin, buildArgs({ prompt: attach.prompt, sessionId, cwd, model, permissionMode, effort }), {
        cwd,
        env: io.cleanEnv(),
        stdio: [stdin.target, 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      io.closeStdin(entry);
      active.delete(id);
      record.status = 'failed';
      record.error = e.message;
      tasks.writeRecord(created.dir, record);
      settle({ ok: false, error: 'SPAWN_FAILED', message: e.message });
      return;
    }

    entry.child = child;
    if (child.stdout) child.stdout.setEncoding('utf8');
    if (child.stderr) child.stderr.setEncoding('utf8');

    // 审批模式需要向 CLI 写入 y/n；CLI 提前退出时忽略 EPIPE
    if (child.stdin) child.stdin.on('error', () => {});

    child.stdout.on('data', (chunk) => {
      if (entry.stdout.length < 2 * 1024 * 1024) entry.stdout += chunk;
      if (permissionMode === 'always_allow' || entry.approvalPending || entry.finalized) return;
      const tail = entry.stdout.slice(-600);
      if (!APPROVAL_PROMPT.test(tail)) return;
      entry.approvalPending = true;
      record.status = 'waiting_approval';
      record.approvalQuestion = tail.split('\n').filter(Boolean).pop().slice(0, 300);
      try { tasks.writeRecord(created.dir, record); } catch (_) {}
      emit({ type: 'approval', task: record, taskDir: created.dir });
    });
    child.stderr.on('data', (chunk) => {
      if (entry.stderr.length < 512 * 1024) entry.stderr += chunk;
    });

    child.once('spawn', () => {
      entry.startedMs = Date.now();
      record.status = 'running';
      record.startedAt = new Date().toISOString();
      record.pid = child.pid || null;
      try { tasks.writeRecord(created.dir, record); } catch (_) {}
      entry.timer = setTimeout(() => {
        entry.timedOut = true;
        io.killTree(child, 'SIGTERM');
        setTimeout(() => io.killTree(child, 'SIGKILL'), 3000);
      }, timeoutMs);
      if (entry.timer.unref) entry.timer.unref();
      emit({ type: 'started', task: record, taskDir: created.dir });
      settle({ ok: true, task: record, taskDir: created.dir });
    });

    child.once('error', (err) => {
      finalize(entry, null, null, err);
      settle({ ok: false, error: 'SPAWN_FAILED', message: err.message });
    });

    child.once('close', (code, signal) => {
      finalize(entry, code, signal, null);
      settle({ ok: true, task: record, taskDir: created.dir });
    });
  });
}

/** 等待任务结束；超时返回 WAIT_TIMEOUT，不取消任务 */
function wait(taskId, timeoutMs) {
  const id = String(taskId || '');
  if (!id) return Promise.resolve({ ok: false, error: 'NO_TASK_ID' });
  const ms = clampTimeout(timeoutMs, DEFAULT_WAIT);

  const live = active.get(id);
  if (live) {
    if (live.finalized) return Promise.resolve({ ok: true, task: live.record, taskDir: live.dir });
    return new Promise((resolve) => {
      let timer = null;
      const waiter = (payload) => {
        if (timer) clearTimeout(timer);
        resolve(payload);
      };
      live.waiters.push(waiter);
      timer = setTimeout(() => {
        live.waiters = live.waiters.filter((w) => w !== waiter);
        resolve({ ok: false, error: 'WAIT_TIMEOUT', task: live.record, taskDir: live.dir });
      }, ms);
    });
  }

  const cached = finished.get(id);
  if (cached) {
    const dir = workspace.findTaskDir(id);
    return Promise.resolve({
      ok: true,
      task: cached,
      taskDir: dir,
      finished: true,
      artifacts: dir ? tasks.readArtifacts(dir) : [],
    });
  }

  const dir = workspace.findTaskDir(id);
  const rec = dir ? tasks.readRecord(dir) : null;
  if (!rec) return Promise.resolve({ ok: false, error: 'NOT_FOUND' });
  const running = rec.status === 'running' || rec.status === 'starting';
  return Promise.resolve({
    ok: true,
    task: rec,
    taskDir: dir,
    finished: !running,
    artifacts: dir ? tasks.readArtifacts(dir) : [],
  });
}

/** 取消任务；不在本进程内时，把磁盘上残留的 running 记录标为 canceled */
function cancel(taskId) {
  const id = String(taskId || '');
  if (!id) return { ok: false, error: 'NO_TASK_ID' };

  const live = active.get(id);
  if (live) {
    live.canceled = true;
    io.killTree(live.child, 'SIGTERM');
    setTimeout(() => {
      if (!live.finalized) io.killTree(live.child, 'SIGKILL');
    }, 3000);
    return { ok: true, status: 'canceling', taskId: id };
  }

  const dir = workspace.findTaskDir(id);
  const rec = dir ? tasks.readRecord(dir) : null;
  if (!rec) return { ok: false, error: 'NOT_FOUND' };
  if (rec.status !== 'running' && rec.status !== 'starting') {
    return { ok: true, status: rec.status, taskId: id };
  }
  // 跨进程任务（MCP/DSH 子进程发起）：按记录里的 pid 终止进程组
  if (rec.pid) {
    try {
      if (process.platform !== 'win32') process.kill(-rec.pid, 'SIGTERM');
      else process.kill(rec.pid, 'SIGTERM');
    } catch (_) {
      try { process.kill(rec.pid, 'SIGTERM'); } catch (__) { /* 已退出 */ }
    }
  }
  rec.status = 'canceled';
  rec.finishedAt = new Date().toISOString();
  tasks.writeRecord(dir, rec);
  return { ok: true, status: 'canceled', taskId: id };
}

/** 审批：仅对 waiting_approval 的任务生效（best-effort，非交互 CLI 的提示文本并不稳定） */
function approve(taskId, allow) {
  const id = String(taskId || '');
  if (!id) return { ok: false, error: 'NO_TASK_ID' };
  const live = active.get(id);
  if (!live) return { ok: false, error: 'NOT_RUNNING' };
  if (!live.approvalPending) return { ok: false, error: 'NO_PENDING_APPROVAL' };
  try {
    if (!io.writeStdin(live, allow ? 'y\n' : 'n\n')) {
      return { ok: false, error: 'WRITE_FAILED', message: 'stdin 不可写' };
    }
  } catch (e) {
    return { ok: false, error: 'WRITE_FAILED', message: e.message };
  }
  live.approvalPending = false;
  live.record.status = 'running';
  live.record.approvalDecision = allow ? 'allow' : 'deny';
  try { tasks.writeRecord(live.dir, live.record); } catch (_) {}
  emit({ type: 'approved', task: live.record, taskDir: live.dir, allow: !!allow });
  return { ok: true, taskId: id, decision: allow ? 'allow' : 'deny' };
}

/** 跨进程统计仍在运行的任务（DSH/MCP 子进程发起的任务也能计数） */
function countRunningFromDisk(limit = 200) {
  let count = 0;
  for (const dir of workspace.listTaskDirs(limit)) {
    const rec = tasks.readRecord(dir);
    if (!rec) continue;
    // 桌面端归档记录不是 CLI 进程，不参与运行计数
    if (rec.source === 'desktop') continue;
    if (rec.status !== 'running' && rec.status !== 'starting' && rec.status !== 'waiting_approval') continue;
    if (rec.pid) {
      try {
        process.kill(rec.pid, 0);
        count += 1;
      } catch (_) { /* 进程已退出，记录待收尾 */ }
      continue;
    }
    const startedMs = Date.parse(rec.startedAt || rec.createdAt || '');
    const limitMs = (Number(rec.timeoutMs) || MAX_TIMEOUT) + 5 * 60 * 1000;
    if (!Number.isFinite(startedMs) || Date.now() - startedMs <= limitMs) count += 1;
  }
  return count;
}

function getTask(taskId) {
  const id = String(taskId || '');
  const live = active.get(id);
  if (live) {
    return {
      task: live.record,
      taskDir: live.dir,
      running: true,
      stdout: String(live.stdout || '').slice(-20000),
      stderr: String(live.stderr || '').slice(-4000),
    };
  }
  const cached = finished.get(id);
  if (cached) return { task: cached, taskDir: workspace.findTaskDir(id), running: false };
  const dir = workspace.findTaskDir(id);
  const rec = dir ? tasks.readRecord(dir) : null;
  if (!rec) return null;
  return { task: rec, taskDir: dir, running: rec.status === 'running' || rec.status === 'starting' };
}

function listTasks(limit = 20) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), 100);
  // hidden 任务（如小忆速记的知识跟随）不占列表名额：多取几倍再过滤
  const dirs = workspace.listTaskDirs(Math.min(n * 4, 500));
  return tasks.listRecords(dirs).filter((r) => !(r && r.hidden)).slice(0, n);
}

function runningCount() {
  return active.size;
}

function runningIds() {
  return [...active.keys()];
}

/** 删除任务记录后清掉内存缓存，避免已删除任务仍被 getTask 命中 */
function forget(taskId) {
  const id = String(taskId || '');
  if (!id) return false;
  return finished.delete(id);
}

module.exports = {
  MAX_CONCURRENT,
  run,
  wait,
  cancel,
  approve,
  forget,
  onEvent,
  countRunningFromDisk,
  getTask,
  listTasks,
  runningCount,
  runningIds,
};
