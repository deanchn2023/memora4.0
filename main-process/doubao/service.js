'use strict';

/**
 * 豆包工作对接服务（装配层）
 *
 * 每 2s：探测客户端/端口 → 采样 → 状态机 → 提醒 + 每日笔记。
 * 所有依赖经 init(deps) 注入，不 require 主入口。
 */

const path = require('path');
const { app, dialog, Notification } = require('electron');
const platform = require('./platform');
const { createMonitor } = require('./monitor');
const { createState } = require('./state');
const { createStore } = require('./store');
const { createSink } = require('./notebook-sink');
const { createArchiver } = require('./feishu-archive');
const { createCompletions } = require('./completions');
const { createLoop } = require('./loop');

const POLL_MS = 2000;
const HEALTH_TTL_MS = 5000;
const SAVE_SESSIONS_MS = 30000;
const MISS_RESET_STREAK = 3;

const defaults = {
  getSetting: () => undefined,
  setSetting: () => {},
  getBus: () => null,
  sendChip: () => {},
  getNotebook: () => null,
  notifyRefresh: () => {},
  getMainWindow: () => null,
  log: console,
};

let deps = { ...defaults };
let ctx = null;
let api = null;

function _log(...args) {
  try { (deps.log || console).log(...args); } catch (_) {}
}
function _warn(...args) {
  try { (deps.log || console).warn(...args); } catch (_) {}
}

function _dayLabel() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function _isOff(value) {
  return value === false || value === 'false' || value === 0 || value === '0';
}

function _enabled() {
  return !_isOff(deps.getSetting('pet.doubao.enabled'));
}

function _notify(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (_) {}
  // 打包版系统通知常被忽略：同步在小忆气泡里反馈，确保操作有可见结果
  try { const bus = deps.getBus && deps.getBus(); bus && bus.notify && bus.notify('doubao-state', `${title}：${body}`); } catch (_) {}
}

function _confirm(title, message, okLabel, cancelLabel) {
  return new Promise((resolve) => {
    try {
      const opts = {
        type: 'question',
        title,
        message,
        buttons: [okLabel, cancelLabel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      };
      const win = deps.getMainWindow && deps.getMainWindow();
      // 主窗口不可见/最小化时不要挂 sheet（否则对话框藏在窗口后，看起来像「无响应」）
      const attach = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
      const pending = attach ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
      pending.then((r) => resolve(r.response === 0)).catch(() => resolve(false));
    } catch (_) {
      resolve(false);
    }
  });
}

function _reasonText(reason) {
  const map = {
    'no-chat-page': '未找到豆包工作聊天页（请打开任意会话）',
    'page-failed': '页面读取失败，已跳过本轮',
    timeout: '调试端口响应超时',
    'port-timeout': '重启后 30 秒内调试端口未就绪',
    'quit-timeout': '豆包工作未能退出，请手动关闭后重试',
    'not-installed': '未找到豆包工作客户端',
    'missing-executable': '豆包工作安装不完整',
  };
  return map[reason] || reason || '未知错误';
}

function _createRuntime() {
  const store = createStore({
    filePath: path.join(app.getPath('userData'), 'doubao-pet-state.json'),
    log: deps.log || console,
  });
  const state = createState();
  if (store.get().sessions) state.hydrate(store.get().sessions);
  const monitor = createMonitor({ log: deps.log || console });
  const sink = createSink({
    getNotebook: () => deps.getNotebook && deps.getNotebook(),
    notifyRefresh: (payload) => { try { deps.notifyRefresh && deps.notifyRefresh(payload); } catch (_) {} },
    log: deps.log || console,
  });
  const archive = createArchiver({
    getSetting: (key) => deps.getSetting && deps.getSetting(key),
    log: deps.log || console,
  });
  const runtime = {
    store,
    state,
    monitor,
    sink,
    archive,
    notRunningStreak: 0,
    prevRunning: null,
    healthAt: 0,
    healthOk: false,
    lastSessionsSave: 0,
    lastSessionsSig: '',
    status: {
      installed: false,
      running: false,
      available: false,
      connected: false,
      enabled: true,
      pending: 0,
      noteId: null,
      lastError: null,
      tasks: [],
      day: '',
    },
  };
  runtime.completions = createCompletions({
    getStore: () => runtime.store,
    getSink: () => runtime.sink,
    archive: (entry) => runtime.archive.archiveEntry(entry),
    dayLabel: _dayLabel,
    log: deps.log || console,
    persistSessions: () => _persistSessions(true),
    remind: (fresh) => _remind(fresh),
    onNoteId: (id) => { runtime.status.noteId = id; },
  });
  runtime.loop = createLoop({
    poll: () => _pollOnce(),
    pollMs: POLL_MS,
    log: deps.log || console,
  });
  return runtime;
}

/** 会话 id → 最近一次完成时间（状态机 doneAt / 今日完成记录 stoppedAt） */
function _taskStamps() {
  const map = new Map();
  try {
    const snap = ctx.state.snapshot();
    for (const [id, rec] of Object.entries((snap && snap.sessions) || {})) {
      const at = Number(rec.doneAt) || Number(rec.stoppedAt) || 0;
      if (at) map.set(String(id), at);
    }
  } catch (_) {}
  try {
    for (const e of ctx.store.get().entries || []) {
      const id = String((e && e.sessionId) || '');
      const at = Number(e && e.stoppedAt) || 0;
      if (id && at && !map.has(id)) map.set(id, at);
    }
  } catch (_) {}
  return map;
}

function getStatus() {
  if (!ctx) {
    return { installed: false, running: false, available: false, connected: false, enabled: false, pending: 0, noteId: null, lastError: 'not-ready', tasks: [] };
  }
  const enabled = _enabled();
  const data = ctx.store.get();
  // 侧栏顺序按项目分组、不是时间轴：补上真实完成时间，供面板按最新排序
  const stamps = _taskStamps();
  const tasks = ctx.status.tasks.map((t) => {
    const at = stamps.get(String(t.id));
    return at ? { ...t, stoppedAt: at } : t;
  });
  return {
    installed: ctx.status.installed,
    running: ctx.status.running,
    available: !!ctx.healthOk,
    connected: !!ctx.healthOk,
    enabled,
    pending: ctx.state.pending(),
    noteId: data.noteId,
    archiveEnabled: !_isOff(deps.getSetting('pet.doubao.feishuArchive')),
    lastError: ctx.status.lastError,
    tasks,
    day: data.date,
  };
}

async function _refreshHealth(force) {
  const nowMs = Date.now();
  if (!force && nowMs - ctx.healthAt < HEALTH_TTL_MS) return ctx.healthOk;
  ctx.healthAt = nowMs;
  const res = await platform.health(platform.PORT);
  ctx.healthOk = !!res.ok;
  return ctx.healthOk;
}

function _setUnknown(reason) {
  ctx.status.available = false;
  ctx.status.connected = false;
  ctx.status.tasks = [];
  ctx.status.lastError = reason || null;
}

function _persistSessions(force) {
  const nowMs = Date.now();
  if (!force && nowMs - ctx.lastSessionsSave < SAVE_SESSIONS_MS) return;
  ctx.lastSessionsSave = nowMs;
  let snap = null;
  try { snap = ctx.state.snapshot(); } catch (_) { return; }
  const sig = JSON.stringify(snap);
  if (!force && sig === ctx.lastSessionsSig) return;
  ctx.lastSessionsSig = sig;
  try { ctx.store.setSessions(snap); } catch (e) { _warn('[DoubaoPet] session save failed:', e.message); }
}

function _remind(fresh) {
  if (_isOff(deps.getSetting('pet.alert.enabled')) || _isOff(deps.getSetting('pet.alert.doubaoTaskDone'))) return;
  const latest = fresh.slice().sort((a, b) => (b.stoppedAt || 0) - (a.stoppedAt || 0))[0];
  const bus = deps.getBus && deps.getBus();
  const bubble = fresh.length === 1
    ? `「${_short(latest.title, 16)}」跑完了 ✓`
    : `${fresh.length} 个豆包任务已完成`;
  try { bus && bus.happy('doubao-task-done', bubble); } catch (_) {}
  try {
    deps.sendChip && deps.sendChip({
      type: 'doubao',
      taskId: latest.sessionId,
      text: fresh.length === 1
        ? `「${_short(latest.title, 14)}」跑完了`
        : `「${_short(latest.title, 12)}」等 ${fresh.length} 个任务`,
    });
  } catch (_) {}
}

function _short(text, max) {
  const out = String(text || '').replace(/\s+/g, ' ').trim() || '豆包任务';
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

async function _handleCompletions(events) {
  if (!ctx) return;
  await ctx.completions.handle(events);
}

async function _pollOnce() {
  if (!ctx) return;
  const enabled = _enabled();
  ctx.status.enabled = enabled;
  if (!enabled) {
    _setUnknown();
    return;
  }

  const info = platform.findApp();
  ctx.status.installed = !!info;
  if (!info) {
    _setUnknown(_reasonText('not-installed'));
    return;
  }

  const running = await platform.isRunning(info.exeName);
  ctx.status.running = running;
  if (!running) {
    // pgrep 偶发抖动（系统繁忙/进程瞬时不可见）不应清空状态机：连续 3 次未运行才确认退出
    ctx.notRunningStreak += 1;
    _setUnknown();
    _persistSessions(false);
    if (ctx.notRunningStreak >= MISS_RESET_STREAK && ctx.prevRunning !== false) {
      ctx.state.reset();
      ctx.prevRunning = false;
    }
    return;
  }
  ctx.notRunningStreak = 0;
  ctx.prevRunning = true;

  const healthy = await _refreshHealth(false);
  if (!healthy) {
    ctx.status.available = false;
    ctx.status.connected = false;
    ctx.status.tasks = [];
    ctx.status.lastError = '需要重启豆包工作以开启本机调试端口';
    return;
  }

  ctx.status.available = true;
  ctx.status.connected = true;
  const sample = await ctx.monitor.sample();
  if (!sample.ok) {
    ctx.status.lastError = _reasonText(sample.reason);
    return;
  }

  ctx.status.lastError = null;
  ctx.status.tasks = (sample.tasks || []).map((t) => ({
    id: t.id,
    title: t.title,
    running: !!t.running,
    active: !!t.active,
    unread: t.unread == null ? null : !!t.unread,
    elapsed: t.elapsed != null ? t.elapsed : null,
    turns: t.turns != null ? t.turns : null,
    artifacts: Array.isArray(t.artifacts) ? t.artifacts.slice(0, 12) : [],
  }));
  const result = ctx.state.observe(sample.tasks, Date.now());
  _persistSessions(false);
  if (result.events.length) await _handleCompletions(result.events);
}

function _tickNow() {
  if (!ctx || !ctx.loop) return Promise.resolve();
  return ctx.loop.tick();
}

async function _restartAndConnect(info) {
  const running = await platform.isRunning(info.exeName);
  const message = running
    ? '要读取豆包工作的任务状态，需要重启一次客户端以开启本机调试端口。重启会中断正在生成的任务，是否继续？'
    : '豆包工作当前未运行。需要以本机调试端口启动它，是否继续？';
  const ok = await _confirm(
    running ? '需要重启豆包工作' : '需要启动豆包工作',
    message,
    running ? '重启并连接' : '启动并连接',
    '取消'
  );
  if (!ok) return { ok: false, reason: 'cancelled' };

  const result = await platform.restart({ app: info });
  if (!result.ok) {
    const text = _reasonText(result.reason);
    ctx.status.lastError = text;
    _notify('豆包工作连接失败', text);
    return { ok: false, reason: result.reason, message: text };
  }
  deps.setSetting('pet.doubao.enabled', true);
  ctx.status.lastError = null;
  ctx.healthAt = 0;
  await _refreshHealth(true);
  await _tickNow();
  _notify('豆包工作已连接', '开始监听豆包工作任务，完成后会提醒你。');
  return { ok: true, connected: true };
}

async function requestConnect() {
  if (!ctx) return { ok: false, reason: 'not-ready' };
  const info = platform.findApp(true);
  if (!info) {
    _notify('未找到豆包工作', '请先安装「豆包工作」客户端。');
    return { ok: false, reason: 'not-installed' };
  }
  const running = await platform.isRunning(info.exeName);
  if (running) {
    const healthy = await _refreshHealth(true);
    if (healthy) {
      deps.setSetting('pet.doubao.enabled', true);
      ctx.status.enabled = true;
      await _tickNow();
      _notify('豆包工作已连接', '调试端口可用，开始监听任务。');
      return { ok: true, connected: true };
    }
  }
  return _restartAndConnect(info);
}

async function requestRestart() {
  if (!ctx) return { ok: false, reason: 'not-ready' };
  const info = platform.findApp(true);
  if (!info) {
    _notify('未找到豆包工作', '请先安装「豆包工作」客户端。');
    return { ok: false, reason: 'not-installed' };
  }
  return _restartAndConnect(info);
}

function setEnabled(enabled) {
  deps.setSetting('pet.doubao.enabled', !!enabled);
  if (ctx) {
    ctx.status.enabled = !!enabled;
    if (!enabled) _setUnknown();
    else _tickNow();
  }
  return getStatus();
}

function setArchiveEnabled(enabled) {
  deps.setSetting('pet.doubao.feishuArchive', !!enabled);
  return getStatus();
}

function disconnect() {
  const status = setEnabled(false);
  _notify('已断开豆包工作', '不再轮询豆包工作任务。');
  return status;
}

async function digestNow() {
  if (!ctx) return { ok: false, reason: 'not-ready' };
  if (_enabled()) await _tickNow();
  const day = _dayLabel();
  if (ctx.store.get().date !== day) ctx.store.resetDay(day);
  const entries = ctx.store.get().entries;
  if (!entries.length) {
    _notify('还没有豆包任务记录', '今天还没有采集到已完成的豆包任务。');
    return { ok: false, reason: 'empty' };
  }
  const upsert = ctx.sink.upsert({
    day,
    entries,
    noteId: ctx.store.get().noteId,
  });
  if (!upsert.ok) return { ok: false, reason: upsert.reason };
  ctx.store.setNoteId(upsert.noteId);
  ctx.status.noteId = upsert.noteId;
  _notify('已整理豆包任务', `已写入 ${entries.length} 项到记事本。`);
  return { ok: true, noteId: upsert.noteId, count: entries.length };
}

async function openTask(sessionId) {
  if (!ctx) return { ok: false, reason: 'not-ready' };
  const id = String(sessionId || '');
  if (!id) return { ok: false, reason: 'no-session' };
  const result = await ctx.monitor.openTask(id);
  if (!result.ok) {
    _notify('没有找到这个豆包会话', '请打开豆包工作，确认该会话仍然存在。');
    return { ok: false, reason: result.reason };
  }
  try {
    const info = platform.findApp();
    if (info) await platform.activate(info);
  } catch (_) {}
  return { ok: true };
}

function init(injected) {
  deps = { ...defaults, ...(injected || {}) };
  ctx = _createRuntime();
  ctx.status.enabled = _enabled();
  ctx.loop.start();

  api = {
    getStatus,
    requestConnect,
    requestRestart,
    setEnabled,
    disconnect,
    digestNow,
    openTask,
    stop,
    _pollOnce,
    _createRuntime,
  };
  _log('[DoubaoPet] service ready');
  return api;
}

function stop() {
  if (ctx && ctx.loop) ctx.loop.stop();
}

// 菜单等装配层可直接 require 本模块调用（与 url-digest 同一范式）
module.exports = {
  init,
  getStatus: () => getStatus(),
  requestConnect: () => requestConnect(),
  requestRestart: () => requestRestart(),
  setEnabled: (v) => setEnabled(v),
  setArchiveEnabled: (v) => setArchiveEnabled(v),
  disconnect: () => disconnect(),
  digestNow: () => digestNow(),
  openTask: (id) => openTask(id),
};
