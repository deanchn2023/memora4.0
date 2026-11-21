'use strict';

/**
 * Trae 任务对接服务（装配层）
 *
 * 每 4s 只读采样 ~/.trae/cli/sessions 下的 rollout 追加内容，
 * 任务完成时经小忆气泡提醒；不写记事本、不改任何 Trae 数据。
 * 依赖全部经 init(deps) 注入，不 require 主入口。
 */

const path = require('path');
const { app, powerMonitor } = require('electron');
const { createMonitor } = require('./monitor');
const { createStore } = require('./store');

const POLL_MS = 4000;
const KICK_MS = 3000;
const WATCHDOG_MS = 10000;
const STALL_MS = POLL_MS * 3; // 连续 12s 没有 tick 视为定时器停摆（休眠/App Nap/被清掉）

const defaults = {
  getSetting: () => undefined,
  setSetting: () => {},
  getBus: () => null,
  log: console,
};

let deps = { ...defaults };
let ctx = null;

function _log(...args) {
  try { (deps.log || console).log(...args); } catch (_) {}
}
function _warn(...args) {
  try { (deps.log || console).warn(...args); } catch (_) {}
}
function _isOff(value) {
  return value === false || value === 'false' || value === 0 || value === '0';
}
function _enabled() {
  return !_isOff(deps.getSetting('pet.trae.enabled'));
}
function _short(text, max) {
  const out = String(text || '').replace(/\s+/g, ' ').trim() || 'Trae 任务';
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

function _remind(fresh) {
  const latest = fresh.slice().sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0))[0];
  const bubble = fresh.length === 1
    ? `「${_short(latest.title, 16)}」跑完了 ✓`
    : `${fresh.length} 个 Trae 任务已完成`;
  try {
    const bus = deps.getBus && deps.getBus();
    if (bus) bus.notify('trae-task-done', bubble);
  } catch (_) {}
}

function _createRuntime() {
  return {
    monitor: createMonitor({ log: deps.log || console }),
    store: createStore({
      filePath: path.join(app.getPath('userData'), 'trae-pet-state.json'),
      log: deps.log || console,
    }),
    timer: null,
    watchdog: null,
    powerHandlers: null,
    busy: false,
    primed: false,
    lastTickAt: 0,
    stalls: 0,
    status: { enabled: true, pending: 0, lastError: null, lastCompletedAt: null, dbOk: true },
  };
}

function _tick() {
  if (!ctx || ctx.busy) return;
  ctx.lastTickAt = Date.now();
  ctx.busy = true;
  try {
    const enabled = _enabled();
    ctx.status.enabled = enabled;
    if (!enabled) return;

    const events = ctx.monitor.poll();
    const fresh = [];
    for (const ev of events) {
      const key = ev.turnId || `${ev.sessionId}|${ev.completedAt}`;
      if (ctx.store.has(key)) continue;
      ctx.store.mark(key);
      if (ctx.primed) fresh.push(ev); // 首次采样只建立基线，不补发历史提醒
    }
    ctx.status.pending = ctx.monitor.runningCount();
    ctx.status.dbOk = ctx.monitor.health().ok;
    ctx.status.lastError = null;
    if (fresh.length) {
      ctx.status.lastCompletedAt = Date.now();
      _remind(fresh);
      _log('[TraePet] completed:', fresh.length, '| title:', fresh[fresh.length - 1].title);
    }
    ctx.primed = true;
  } catch (e) {
    ctx.status.lastError = e && e.message ? e.message : 'poll-failed';
    _warn('[TraePet] poll failed:', ctx.status.lastError);
  } finally {
    ctx.busy = false;
  }
}

/** 重建轮询定时器（定时器被清掉或系统唤醒后调用，保证调度始终存在） */
function _armTimer() {
  if (!ctx) return;
  if (ctx.timer) clearInterval(ctx.timer);
  ctx.timer = setInterval(_tick, POLL_MS);
  if (ctx.timer.unref) ctx.timer.unref();
}

/**
 * 停摆看门狗：正常情况下 4s 一次 tick，连续 12s 没有 tick 说明调度断了
 * （休眠后未恢复、App Nap 节流、定时器被误清），立即重建并补一次采样。
 */
function _watchdog() {
  if (!ctx || !ctx.status.enabled) return;
  if (!ctx.timer) _armTimer();
  const age = Date.now() - (ctx.lastTickAt || 0);
  if (age <= STALL_MS) return;
  ctx.stalls += 1;
  _warn('[TraePet] watchdog: no tick for', Math.round(age / 1000) + 's, re-arm timer');
  _armTimer();
  _tick();
}

function getStatus() {
  if (!ctx) return { enabled: false, pending: 0, lastError: 'not-ready' };
  return { ...ctx.status, lastTickAt: ctx.lastTickAt, stalls: ctx.stalls };
}

function setEnabled(enabled) {
  deps.setSetting('pet.trae.enabled', !!enabled);
  if (ctx) {
    ctx.status.enabled = !!enabled;
    if (enabled) _tick();
  }
  return getStatus();
}

function init(injected) {
  deps = { ...defaults, ...(injected || {}) };
  ctx = _createRuntime();
  ctx.status.enabled = _enabled();
  _armTimer();
  ctx.watchdog = setInterval(_watchdog, WATCHDOG_MS);
  if (ctx.watchdog.unref) ctx.watchdog.unref();
  try {
    // 系统唤醒后立即补一次采样：休眠期间定时器不触发，历史库里新增的完成事件不应等到下一个周期
    const onResume = () => { _armTimer(); _tick(); };
    powerMonitor.on('resume', onResume);
    ctx.powerHandlers = { onResume };
  } catch (_) {}
  const kick = setTimeout(_tick, KICK_MS);
  if (kick.unref) kick.unref();
  _log('[TraePet] service ready');
  return { getStatus, setEnabled, _tick };
}

function stop() {
  if (!ctx) return;
  if (ctx.timer) clearInterval(ctx.timer);
  if (ctx.watchdog) clearInterval(ctx.watchdog);
  ctx.timer = null;
  ctx.watchdog = null;
  if (ctx.powerHandlers) {
    try { powerMonitor.removeListener('resume', ctx.powerHandlers.onResume); } catch (_) {}
    ctx.powerHandlers = null;
  }
}

module.exports = {
  init,
  getStatus: () => getStatus(),
  setEnabled: (v) => setEnabled(v),
  stop: () => stop(),
};
