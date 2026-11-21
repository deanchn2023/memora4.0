'use strict';

/**
 * 豆包轮询循环（定时器 / 忙锁 / 系统挂起 / 卡死自愈）
 *
 * 只负责调度与存活，业务采样由 poll 回调注入；本模块不读业务数据。
 *  - 忙锁：同一时刻只有一轮采样，避免状态机被并发观察打乱；
 *  - 卡死自愈：单轮超过 HARD_STALL_MS 仍未结束（CDP/pgrep 卡住）时强制释放忙锁，
 *    否则后续所有 tick 都会被 busy 挡掉，监控会永久停摆；
 *  - 挂起自愈：suspend 后若 resume 事件丢失，定时器恢复时超过宽限期自动解除挂起；
 *  - 看门狗：定时器丢失/唤醒后不触发时重建定时器并立即补一次采样。
 */

const { powerMonitor } = require('electron');

const DEFAULT_POLL_MS = 2000;
const HARD_STALL_MS = 60000;
const SUSPEND_GRACE_MS = 30000;
const WATCHDOG_MS = 10000;
const STALL_MS = 30000;
const KICK_MS = 1500;

function createLoop({ poll, pollMs = DEFAULT_POLL_MS, log = console } = {}) {
  let timer = null;
  let watchdog = null;
  let kickTimer = null;
  let powerHandlers = null;
  let busy = false;
  let busySince = 0;
  let suspended = false;
  let suspendedAt = 0;
  let stopped = false;
  let lastTickAt = 0;
  let lastOkAt = 0;
  let stalls = 0;

  function _warn(...args) {
    try { log.warn('[DoubaoPet]', ...args); } catch (_) {}
  }

  async function tick() {
    if (stopped || busy) return;
    const nowMs = Date.now();
    if (suspended) {
      if (nowMs - suspendedAt < SUSPEND_GRACE_MS) return;
      suspended = false; // resume 事件丢失：定时器仍在跑，说明系统已经唤醒
      _warn('suspend flag self-healed');
    }
    busy = true;
    busySince = nowMs;
    try {
      await poll();
      lastOkAt = Date.now();
    } catch (e) {
      _warn('poll failed:', (e && e.message) || e);
    } finally {
      busy = false;
      busySince = 0;
      lastTickAt = Date.now();
    }
  }

  function _armTimer() {
    if (timer) clearInterval(timer);
    timer = setInterval(_onTimer, pollMs);
    if (timer.unref) timer.unref();
  }

  function _onTimer() {
    const nowMs = Date.now();
    if (busy && busySince && nowMs - busySince > HARD_STALL_MS) {
      stalls += 1;
      _warn('poll stuck >', HARD_STALL_MS, 'ms, force release');
      busy = false;
      busySince = 0;
    }
    tick();
  }

  function _guard() {
    if (stopped) return;
    if (!timer) _armTimer();
    const age = Date.now() - (lastTickAt || 0);
    if (age <= STALL_MS) return;
    stalls += 1;
    _warn('watchdog: no tick for', Math.round(age / 1000) + 's, re-arm timer');
    _armTimer();
    tick();
  }

  function start() {
    if (timer) return;
    stopped = false;
    _armTimer();
    watchdog = setInterval(_guard, WATCHDOG_MS);
    if (watchdog.unref) watchdog.unref();
    try {
      const onSuspend = () => { suspended = true; suspendedAt = Date.now(); };
      const onResume = () => { suspended = false; tick(); };
      powerMonitor.on('suspend', onSuspend);
      powerMonitor.on('resume', onResume);
      powerHandlers = { onSuspend, onResume };
    } catch (_) {}
    kickTimer = setTimeout(tick, KICK_MS);
    if (kickTimer.unref) kickTimer.unref();
  }

  function stop() {
    stopped = true;
    suspended = false;
    busy = false;
    busySince = 0;
    if (timer) clearInterval(timer);
    if (watchdog) clearInterval(watchdog);
    if (kickTimer) clearTimeout(kickTimer);
    timer = null;
    watchdog = null;
    kickTimer = null;
    if (powerHandlers) {
      try { powerMonitor.removeListener('suspend', powerHandlers.onSuspend); } catch (_) {}
      try { powerMonitor.removeListener('resume', powerHandlers.onResume); } catch (_) {}
      powerHandlers = null;
    }
  }

  function vitals() {
    return { lastTickAt, lastOkAt, busy, suspended, stalls };
  }

  return { start, stop, tick, vitals };
}

module.exports = { createLoop, HARD_STALL_MS, SUSPEND_GRACE_MS };
