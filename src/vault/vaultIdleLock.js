/**
 * src/vault/vaultIdleLock.js
 * 研发库闲置自动锁定（主进程）
 *
 * 每 60 秒检查一次系统闲置时长；超过阈值（默认 10 分钟，可用
 * MEMORA_VAULT_IDLE_MINUTES 或参数覆盖）且 secure store 处于解锁态时锁定并审计。
 */
'use strict';

const CHECK_INTERVAL_MS = 60 * 1000;
const DEFAULT_IDLE_MINUTES = 10;

function startIdleLock({ getSecureStore, idleMinutes, audit } = {}) {
  const auditLog = audit && typeof audit.write === 'function' ? audit : { write() {} };
  const envMinutes = parseInt(process.env.MEMORA_VAULT_IDLE_MINUTES, 10);
  const minutes = Number(idleMinutes) > 0
    ? Number(idleMinutes)
    : (Number.isFinite(envMinutes) && envMinutes > 0 ? envMinutes : DEFAULT_IDLE_MINUTES);
  const thresholdSeconds = minutes * 60;

  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    let powerMonitor;
    try {
      powerMonitor = require('electron').powerMonitor;
    } catch (_) {
      return; // 非 Electron 环境（如单测）直接跳过
    }
    if (!powerMonitor || typeof powerMonitor.getSystemIdleTime !== 'function') return;
    const idle = Number(powerMonitor.getSystemIdleTime()) || 0;
    if (idle < thresholdSeconds) return;
    try {
      const store = getSecureStore ? getSecureStore() : null;
      if (store && typeof store.isUnlocked === 'function' && store.isUnlocked()) {
        store.lock();
        auditLog.write({ action: 'idle-lock' });
      }
    } catch (_) { /* 锁定失败不影响下轮检查 */ }
  }, CHECK_INTERVAL_MS);
  if (timer.unref) timer.unref();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

module.exports = { startIdleLock };
