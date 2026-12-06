/**
 * src/vault/vaultAccess.js
 * 研发库解锁门（主进程）：状态 / 初始化 / 密码解锁（失败限速）/ Touch ID / 锁定
 *
 * 安全约定：
 *  - 失败限速只在内存中记录：连续失败 5 次后 30 秒内拒绝重试（RATE_LIMITED + waitMs）；
 *  - 审计只记录 unlock/lock/setup 动作，绝不记录密码或密钥。
 */
'use strict';

const MAX_FAILURES = 5;
const LOCK_MS = 30 * 1000;

function fail(code, extra) {
  const e = new Error(code);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

function touchAvailable() {
  if (process.platform !== 'darwin') return false;
  try {
    const { systemPreferences } = require('electron');
    return !!(systemPreferences && systemPreferences.canPromptTouchID && systemPreferences.canPromptTouchID());
  } catch (_) {
    return false;
  }
}

function createVaultAccess({ getSecureEngine, audit } = {}) {
  const auditLog = audit && typeof audit.write === 'function'
    ? audit
    : { write() {} };

  let failures = 0;
  let lockedUntil = 0;

  function engineOf() {
    const engine = getSecureEngine ? getSecureEngine() : null;
    if (!engine) throw fail('UNAVAILABLE');
    return engine;
  }

  function snapshot() {
    const engine = engineOf();
    const prepared = typeof engine.isTouchUnlockPrepared === 'function' && engine.isTouchUnlockPrepared();
    return engine.status(prepared);
  }

  function status() {
    let s = null;
    try { s = snapshot(); } catch (_) {}
    return {
      initialized: !!(s && s.encryptionEnabled),
      unlocked: !!(s && s.unlocked),
      touchAvailable: !!(s && s.touchIDAvailable && touchAvailable()),
    };
  }

  function setup(password) {
    if (!password || typeof password !== 'string') throw fail('PASSWORD_REQUIRED');
    const engine = engineOf();
    const recoveryCode = engine.setup(password);
    auditLog.write({ action: 'setup' });
    return { recoveryCode: recoveryCode || '' };
  }

  async function unlockWithPassword(password) {
    const now = Date.now();
    if (failures >= MAX_FAILURES) {
      if (lockedUntil > now) {
        throw fail('RATE_LIMITED', { waitMs: lockedUntil - now });
      }
      failures = 0;
      lockedUntil = 0;
    }

    const engine = engineOf();
    try {
      await engine.unlockWithPassword(password || '');
      failures = 0;
      lockedUntil = 0;
      auditLog.write({ action: 'unlock' });
      return { method: 'password' };
    } catch (e) {
      if (e && e.code === 'ALREADY_UNLOCKING') throw e;
      failures += 1;
      if (failures >= MAX_FAILURES) {
        lockedUntil = Date.now() + LOCK_MS;
        throw fail('RATE_LIMITED', { waitMs: LOCK_MS });
      }
      throw fail('INVALID_CREDENTIALS');
    }
  }

  async function unlockWithTouchID() {
    if (!touchAvailable()) throw fail('TOUCH_UNAVAILABLE');
    const engine = engineOf();
    if (typeof engine.isTouchUnlockPrepared !== 'function' || !engine.isTouchUnlockPrepared()) {
      throw fail('TOUCH_UNAVAILABLE');
    }
    if (typeof engine.unlockWithTouchID !== 'function') throw fail('TOUCH_UNAVAILABLE');
    const { systemPreferences } = require('electron');
    await systemPreferences.promptTouchID('Unlock Memora R&D Vault');
    engine.unlockWithTouchID();
    failures = 0;
    lockedUntil = 0;
    auditLog.write({ action: 'unlock' });
    return { method: 'touchid' };
  }

  function lock() {
    const engine = engineOf();
    engine.lock();
    failures = 0;
    lockedUntil = 0;
    auditLog.write({ action: 'lock' });
    return true;
  }

  function isUnlocked() {
    try {
      return !!snapshot().unlocked;
    } catch (_) {
      return false;
    }
  }

  return { status, setup, unlockWithPassword, unlockWithTouchID, lock, isUnlocked };
}

module.exports = { createVaultAccess };
