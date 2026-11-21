/**
 * localAuthStore.js
 * 本地账号库：userData/local-users.json
 * - 仅主进程使用；scrypt 内存硬化哈希 + 每用户随机盐 + timingSafeEqual
 * - 原子写（临时文件 + rename），POSIX 权限 0o600
 * - 按用户名失败计数与锁定（防暴力破解）
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const USERNAME_RE = /^[a-zA-Z0-9_-]{2,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 中国大陆手机号（登录 / 找回密码用）
const MOBILE_RE = /^1[3-9]\d{9}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const SALT_BYTES = 16;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000; // 15 分钟

function createLocalAuthStore(filePath) {
  const store = {
    _filePath: filePath,

    _read() {
      try {
        if (fs.existsSync(this._filePath)) {
          const obj = JSON.parse(fs.readFileSync(this._filePath, 'utf8'));
          if (obj && Array.isArray(obj.users)) return obj;
        }
      } catch (e) {
        console.error('[LocalAuth] Read error:', e.message);
      }
      return { version: 1, users: [] };
    },

    _write(obj) {
      const dir = path.dirname(this._filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(dir, '.local-users.' + process.pid + '.' + Date.now() + '.tmp');
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
      try { fs.chmodSync(tmp, 0o600); } catch (_) { /* windows 忽略 */ }
      fs.renameSync(tmp, this._filePath);
      try { fs.chmodSync(this._filePath, 0o600); } catch (_) {}
    },

    _public(u) {
      if (!u) return null;
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName || '',
        email: u.email || '',
        mobile: u.mobile || '',
        avatar: u.avatar || '',
      };
    },

    getById(id) {
      const u = this._read().users.find(x => x.id === id);
      return u ? this._public(u) : null;
    },

    /** 是否已注册本地用户：渲染层启动门控据此决定是否强制登录 */
    hasUsers() {
      return this._read().users.length > 0;
    },

    /** 注册：校验 + 哈希；返回 { ok, user?, errorCode? } */
    register({ username, password, displayName, email, mobile }) {
      username = String(username || '').trim();
      password = String(password || '');
      displayName = String(displayName || '').trim();
      email = String(email || '').trim();
      mobile = String(mobile || '').trim();

      if (!USERNAME_RE.test(username)) return { ok: false, errorCode: 'INVALID_USERNAME' };
      if (password.length < 6) return { ok: false, errorCode: 'PASSWORD_TOO_SHORT' };
      if (displayName && displayName.length > 30) return { ok: false, errorCode: 'INVALID_DISPLAYNAME' };
      if (email && !EMAIL_RE.test(email)) return { ok: false, errorCode: 'INVALID_EMAIL' };
      if (mobile && !MOBILE_RE.test(mobile)) return { ok: false, errorCode: 'INVALID_MOBILE' };

      const data = this._read();
      const lower = username.toLowerCase();
      if (data.users.some(u => u.usernameLower === lower)) {
        return { ok: false, errorCode: 'USERNAME_TAKEN' };
      }
      if (mobile && data.users.some(u => u.mobile === mobile)) {
        return { ok: false, errorCode: 'MOBILE_TAKEN' };
      }

      const salt = crypto.randomBytes(SALT_BYTES);
      const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, {
        N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem,
      });
      const now = new Date().toISOString();
      const user = {
        id: 'u_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
        username,
        usernameLower: lower,
        displayName,
        email,
        mobile,
        avatar: '',
        passwordHash: hash.toString('hex'),
        salt: salt.toString('hex'),
        hashParams: { algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen },
        createdAt: now,
        updatedAt: now,
        lastLoginAt: null,
        failedAttempts: 0,
        lockedUntil: null,
      };
      data.users.push(user);
      this._write(data);
      return { ok: true, user: this._public(user) };
    },

    /** 登录校验：account 支持用户名 / 手机号 / 邮箱；返回 { ok, user?, errorCode?, retryAfter? } */
    verifyLogin({ username, account, password }) {
      const key = String(account || username || '').trim();
      password = String(password || '');
      const data = this._read();
      const lower = key.toLowerCase();
      const u = data.users.find(x =>
        x.usernameLower === lower ||
        (x.mobile && x.mobile === key) ||
        (x.email && x.email.toLowerCase() === lower)
      );

      // 用户不存在：仍做一次 dummy scrypt，减少计时差异
      if (!u) {
        crypto.scryptSync(password, crypto.randomBytes(SALT_BYTES), SCRYPT.keylen, {
          N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem,
        });
        return { ok: false, errorCode: 'INVALID_CREDENTIALS' };
      }

      const now = Date.now();
      if (u.lockedUntil && now < new Date(u.lockedUntil).getTime()) {
        return {
          ok: false, errorCode: 'USER_LOCKED',
          retryAfter: Math.ceil((new Date(u.lockedUntil).getTime() - now) / 1000),
        };
      }

      const expected = Buffer.from(u.passwordHash, 'hex');
      const salt = Buffer.from(u.salt, 'hex');
      const actual = crypto.scryptSync(password, salt, expected.length, {
        N: (u.hashParams && u.hashParams.N) || SCRYPT.N,
        r: (u.hashParams && u.hashParams.r) || SCRYPT.r,
        p: (u.hashParams && u.hashParams.p) || SCRYPT.p,
        maxmem: SCRYPT.maxmem,
      });

      let match = expected.length === actual.length;
      if (match) {
        try { match = crypto.timingSafeEqual(expected, actual); } catch (_) { match = false; }
      }

      if (!match) {
        u.failedAttempts = (u.failedAttempts || 0) + 1;
        let retryAfter = null;
        if (u.failedAttempts >= MAX_FAILED) {
          u.lockedUntil = new Date(now + LOCK_MS).toISOString();
          u.failedAttempts = 0;
          retryAfter = Math.round(LOCK_MS / 1000);
        }
        u.updatedAt = new Date(now).toISOString();
        this._write(data);
        return retryAfter
          ? { ok: false, errorCode: 'USER_LOCKED', retryAfter }
          : { ok: false, errorCode: 'INVALID_CREDENTIALS' };
      }

      // 成功：清零
      u.failedAttempts = 0;
      u.lockedUntil = null;
      u.lastLoginAt = new Date(now).toISOString();
      u.updatedAt = new Date(now).toISOString();
      this._write(data);
      return { ok: true, user: this._public(u) };
    },

    /**
     * 重置密码（手机号 + 验证码由 IPC 层校验）：
     * - 手机号已绑定本地账号：改密码并清空锁定
     * - 手机号无本地账号：直接创建一个以手机号为用户名的本地账号（created: true）
     * 返回 { ok, user?, created?, errorCode? }
     */
    resetPassword({ mobile, newPassword }) {
      mobile = String(mobile || '').trim();
      newPassword = String(newPassword || '');
      if (!MOBILE_RE.test(mobile)) return { ok: false, errorCode: 'INVALID_MOBILE' };
      if (newPassword.length < 6) return { ok: false, errorCode: 'PASSWORD_TOO_SHORT' };

      const data = this._read();
      const now = new Date().toISOString();
      let u = data.users.find(x => x.mobile === mobile);
      let created = false;

      if (!u) {
        const lower = mobile.toLowerCase();
        if (data.users.some(x => x.usernameLower === lower)) {
          return { ok: false, errorCode: 'USERNAME_TAKEN' };
        }
        u = {
          id: 'u_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
          username: mobile,
          usernameLower: lower,
          displayName: '手机用户' + mobile.slice(-4),
          email: '',
          mobile,
          avatar: '',
          passwordHash: '',
          salt: '',
          hashParams: null,
          createdAt: now,
          updatedAt: now,
          lastLoginAt: null,
          failedAttempts: 0,
          lockedUntil: null,
        };
        data.users.push(u);
        created = true;
      }

      const salt = crypto.randomBytes(SALT_BYTES);
      const hash = crypto.scryptSync(newPassword, salt, SCRYPT.keylen, {
        N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem,
      });
      u.passwordHash = hash.toString('hex');
      u.salt = salt.toString('hex');
      u.hashParams = { algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen };
      u.failedAttempts = 0;
      u.lockedUntil = null;
      if (!u.mobile) u.mobile = mobile;
      u.updatedAt = now;
      u.lastLoginAt = now;
      this._write(data);
      return { ok: true, user: this._public(u), created };
    },
  };

  return store;
}

module.exports = {
  createLocalAuthStore,
  USERNAME_RE,
  MOBILE_RE,
  SCRYPT,
  MAX_FAILED,
  LOCK_MS,
};
