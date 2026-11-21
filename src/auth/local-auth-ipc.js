/**
 * local-auth-ipc.js
 * 集中注册本地账号 IPC：local-auth:register / login / logout / reset-code / reset-password
 * 会话建立/注销通过回调与 main.js 解耦：
 *   establish(user, rememberMe) / logout()
 * 找回密码为「模拟验证码」：主进程生成 6 位码并直接回传渲染层自动填入（不发真实短信）。
 */
'use strict';

const { MOBILE_RE } = require('./localAuthStore');

const CODE_TTL_MS = 5 * 60 * 1000;

function registerLocalAuthIPC({ ipcMain, localStore, establish, logout }) {
  const resetCodes = new Map(); // mobile -> { code, expiresAt }

  function pruneCodes() {
    const now = Date.now();
    for (const [k, v] of resetCodes) if (v.expiresAt <= now) resetCodes.delete(k);
  }

  ipcMain.handle('local-auth:register', async (event, payload = {}) => {
    try {
      const res = localStore.register(payload);
      if (!res.ok) return { success: false, errorCode: res.errorCode };
      // 注册即登录
      await establish(res.user, true);
      return { success: true, user: res.user };
    } catch (e) {
      console.error('[LocalAuth] Register error:', e.message);
      return { success: false, errorCode: 'INTERNAL' };
    }
  });

  ipcMain.handle('local-auth:login', async (event, payload = {}) => {
    try {
      const res = localStore.verifyLogin(payload);
      if (!res.ok) {
        return { success: false, errorCode: res.errorCode, retryAfter: res.retryAfter || null };
      }
      await establish(res.user, payload.rememberMe !== false);
      return { success: true, user: res.user };
    } catch (e) {
      console.error('[LocalAuth] Login error:', e.message);
      return { success: false, errorCode: 'INTERNAL' };
    }
  });

  /** 生成模拟验证码（不发送短信，直接回传给界面自动填入） */
  ipcMain.handle('local-auth:reset-code', async (event, payload = {}) => {
    try {
      const mobile = String(payload.mobile || '').trim();
      if (!MOBILE_RE.test(mobile)) return { success: false, errorCode: 'INVALID_MOBILE' };
      pruneCodes();
      const code = String(cryptoRandomCode());
      resetCodes.set(mobile, { code, expiresAt: Date.now() + CODE_TTL_MS });
      return { success: true, code, expiresIn: Math.round(CODE_TTL_MS / 1000), simulated: true };
    } catch (e) {
      console.error('[LocalAuth] Reset code error:', e.message);
      return { success: false, errorCode: 'INTERNAL' };
    }
  });

  ipcMain.handle('local-auth:reset-password', async (event, payload = {}) => {
    try {
      const mobile = String(payload.mobile || '').trim();
      const code = String(payload.code || '').trim();
      const newPassword = String(payload.newPassword || '');
      if (!MOBILE_RE.test(mobile)) return { success: false, errorCode: 'INVALID_MOBILE' };
      if (newPassword.length < 6) return { success: false, errorCode: 'PASSWORD_TOO_SHORT' };

      const rec = resetCodes.get(mobile);
      if (!rec || rec.expiresAt <= Date.now()) {
        resetCodes.delete(mobile);
        return { success: false, errorCode: 'CODE_EXPIRED' };
      }
      if (rec.code !== code) return { success: false, errorCode: 'CODE_INVALID' };

      const res = localStore.resetPassword({ mobile, newPassword });
      if (!res.ok) return { success: false, errorCode: res.errorCode };

      resetCodes.delete(mobile);
      await establish(res.user, true);
      return { success: true, user: res.user, created: !!res.created };
    } catch (e) {
      console.error('[LocalAuth] Reset password error:', e.message);
      return { success: false, errorCode: 'INTERNAL' };
    }
  });

  ipcMain.handle('local-auth:logout', async () => {
    try {
      await logout();
      return { success: true };
    } catch (e) {
      console.error('[LocalAuth] Logout error:', e.message);
      return { success: false };
    }
  });
}

function cryptoRandomCode() {
  const n = require('crypto').randomInt(100000, 1000000);
  return n;
}

module.exports = { registerLocalAuthIPC };
