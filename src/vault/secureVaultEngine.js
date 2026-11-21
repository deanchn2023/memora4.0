/**
 * secureVaultEngine.js
 * 新版全量加密保险箱 -> 旧 VaultStore 形状适配层（主进程）
 *
 * 让现有 vault-ipc.js / vaultView.js 在不改动交互的前提下，
 * 将存储后端切换为 SecureVaultStore。差异在此收敛：
 *  - 所有条目硬加密；locked 时只给占位
 *  - 文件打开：解封到隔离临时区返回路径；锁定即清理
 *  - Touch ID：本次运行密码解锁/建库后，锁定时用内存密钥包裹 CMK 生成令牌
 *  - setEncrypted 为 no-op
 *  - 导入直接走流式 importFile（保留源文件，不读入整缓冲）
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');

const { createTempSession } = require('./tempSession');
const { uniqueInside, safeName } = require('./vaultRestore');
const { writeAtomic } = require('./atomicFs');

function createSecureVaultEngine(secureStore) {
  let session = null;
  // Touch ID 令牌：secret 为内存随机密钥（本次运行），token 为其加密 CMK 的密文
  let touchSecret = null;
  let touchToken = null;
  // 重启后从磁盘恢复的持久化令牌（token 明文落盘，secret 经系统 Keychain/safeStorage 包裹）
  let persistedTouch = null;

  function touchPath() { return path.join(secureStore.rootDir, 'touch.json'); }

  /* 把 Touch ID 令牌持久化（仅在系统密钥链可用时），使重启后指纹仍可解锁 */
  function persistTouchToken() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      const encSecret = safeStorage.encryptString(touchSecret.toString('base64')).toString('base64');
      writeAtomic(touchPath(), JSON.stringify({ v: 1, token: touchToken, secret: encSecret }), { mode: 0o600 });
      persistedTouch = null; // 重读
      return true;
    } catch (e) { return false; }
  }

  function clearPersistedTouchToken() {
    persistedTouch = null;
    try { if (fs.existsSync(touchPath())) fs.unlinkSync(touchPath()); } catch (_) {}
  }

  function loadPersistedTouchToken() {
    if (persistedTouch) return persistedTouch;
    try {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const p = JSON.parse(fs.readFileSync(touchPath(), 'utf8'));
      if (p && p.v === 1 && p.token && p.secret) persistedTouch = p;
    } catch (_) {}
    return persistedTouch;
  }

  function ensureSession() {
    if (!session) session = createTempSession();
    return session;
  }
  function dropSession() {
    if (session) { try { session.cleanup(); } catch (_) {} session = null; }
  }

  /* 用内存随机密钥 AES-256-GCM 包裹 CMK，生成 Touch ID 回解令牌并持久化 */
  function prepareTouchToken() {
    if (!secureStore.isUnlocked()) return false;
    touchSecret = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', touchSecret, iv);
    const ct = Buffer.concat([cipher.update(secureStore.getKey()), cipher.final()]);
    touchToken = Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
    persistTouchToken();
    return true;
  }

  const engine = {
    mode: 'secure',

    status(touchPrepared) {
      const list = secureStore.listEntries();
      return {
        encryptionEnabled: secureStore.isInitialized(),
        hasEncrypted: list.length > 0,
        unlocked: secureStore.isUnlocked(),
        touchIDAvailable: !!touchPrepared,
        total: list.length,
        engine: 'secure',
      };
    },

    /* 内存令牌或磁盘持久令牌任一存在，即支持指纹解锁 */
    isTouchUnlockPrepared() {
      if (touchToken && touchSecret) return true;
      return !!loadPersistedTouchToken();
    },

    /** Touch ID 系统门已通过（vault-ipc 调用 promptTouchID）后，恢复 CMK 会话 */
    unlockWithTouchID() {
      let secret = touchSecret;
      let tokenB64 = touchToken;
      // 重启后内存令牌丢失：从磁盘恢复（secret 经系统 Keychain 解密）
      if (!secret || !tokenB64) {
        const p = loadPersistedTouchToken();
        if (!p) {
          const err = new Error('TOUCH_UNAVAILABLE'); err.code = 'TOUCH_UNAVAILABLE'; throw err;
        }
        try {
          secret = Buffer.from(safeStorage.decryptString(Buffer.from(p.secret, 'base64')), 'base64');
        } catch (e) {
          const err = new Error('TOUCH_UNAVAILABLE'); err.code = 'TOUCH_UNAVAILABLE'; throw err;
        }
        tokenB64 = p.token;
      }
      const buf = Buffer.from(tokenB64, 'base64');
      const iv = buf.slice(0, 12);
      const tag = buf.slice(12, 28);
      const ct = buf.slice(28);
      let key;
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', secret, iv);
        decipher.setAuthTag(tag);
        key = Buffer.concat([decipher.update(ct), decipher.final()]);
      } catch (e) {
        const err = new Error('TOUCH_UNAVAILABLE'); err.code = 'TOUCH_UNAVAILABLE'; throw err;
      }
      // 提升为内存令牌，便于本次运行后续锁定/解锁
      touchSecret = secret;
      touchToken = tokenB64;
      secureStore.applyKey(key, 'touchid');
      return true;
    },

    setup(password) {
      clearPersistedTouchToken();
      const { recoveryCode } = secureStore.initialize(password);
      try { prepareTouchToken(); } catch (_) {}
      return recoveryCode;
    },

    async unlockWithPassword(password) {
      await secureStore.unlock(password);
      // 密码解锁成功即生成并持久化指纹令牌，保证重启后仍可用指纹
      try { prepareTouchToken(); } catch (_) {}
      return true;
    },

    async unlockWithRecovery(code) {
      // secureStore.unlock 自动先试主密码再试恢复码
      await secureStore.unlock(String(code).trim());
      return true;
    },

    lock() {
      // 锁定前准备 Touch ID 令牌（本次运行内可快捷回解），必须在 CMK 清除前
      if (secureStore.isUnlocked()) prepareTouchToken();
      secureStore.lock();
      dropSession();
    },

    changePassword(newPassword) {
      return secureStore.changePassword(newPassword);
    },

    listEntries(search = '') {
      const items = secureStore.listEntries();
      const shaped = items.map(e => {
        if (e.locked) {
          return {
            id: e.id, kind: e.blob ? 'file' : 'note', encrypted: true, pinned: false,
            createdAt: null, updatedAt: null, source: null, locked: true,
            title: null, name: '', size: 0, mime: '',
          };
        }
        return {
          id: e.id,
          kind: e.kind,
          encrypted: true,
          pinned: false,
          createdAt: e.createdAt,
          updatedAt: e.updatedAt,
          source: e.source,
          locked: false,
          title: e.kind === 'note' ? (e.title || '') : (e.name || ''),
          content: e.kind === 'note' ? (e.content || '') : undefined,
          name: e.name || '',
          size: e.size || 0,
          mime: e.mime || '',
          relPath: e.relPath || '',
        };
      });

      const q = String(search || '').trim().toLowerCase();
      if (!q) return shaped;
      return shaped.filter(s => {
        if (s.locked) return false;
        return [s.title, s.content, s.name].filter(Boolean).some(x => String(x).toLowerCase().includes(q));
      });
    },

    getDetail(id) {
      if (!secureStore.isUnlocked()) {
        const exists = secureStore.listOuter().some(x => x.id === id);
        if (!exists) return null;
        return {
          id, kind: 'note', encrypted: true, locked: true,
          pinned: false, content: null, title: null, name: '', size: 0, mime: '',
        };
      }
      const meta = secureStore.getEntry(id);
      if (!meta) return null;
      return {
        id,
        kind: meta.kind,
        encrypted: true,
        locked: false,
        pinned: false,
        source: meta.source,
        title: meta.kind === 'note' ? (meta.title || '') : (meta.name || ''),
        content: meta.kind === 'note' ? (meta.content || '') : null,
        name: meta.name || '',
        size: meta.size || 0,
        mime: meta.mime || '',
        relPath: meta.relPath || '',
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        hasPayload: !!meta.payload,
        payload: meta.payload || null,
      };
    },

    /** 导入富媒体笔记（携带 payload + source），返回新条目 id */
    importRichNote({ title = '', content = '', payload = null, source = null }) {
      const id = secureStore.addRichNote({ title, content, payload, source });
      return { id };
    },

    /** 更新富媒体笔记（title/content/payload） */
    updateRichNote(id, patch) {
      return secureStore.updateRichNote(id, patch);
    },

    saveNote({ id = null, title = '', content = '' }) {
      if (id && secureStore.listEntries().some(e => e.id === id)) {
        secureStore.updateNote(id, { title, content });
        return { id };
      }
      const newId = secureStore.addNote({ title, content });
      return { id: newId };
    },

    /** 导入对话框逐文件调用：流式封容器、保留源 */
    async importFromPath(fp, onProgress = null) {
      return await secureStore.importFile(fp, { name: path.basename(fp) }, onProgress);
    },

    setEncrypted() { return []; },

    async resolveOpenablePath(id) {
      const meta = secureStore.getEntry(id);
      if (meta.kind !== 'file') return null;
      const sess = ensureSession();
      const tmp = sess.tempFile(path.extname(meta.name || ''));
      sess.register(tmp, id, 'open');
      await secureStore.exportFile(id, tmp);
      return tmp;
    },

    exportEntry(id, targetDir /* , decrypt */) {
      const meta = secureStore.getEntry(id);
      fs.mkdirSync(targetDir, { recursive: true });
      if (meta.kind === 'note') {
        const out = uniqueInside(targetDir, safeName(meta.title || id, id) + '.md');
        fs.writeFileSync(out, meta.content || '', { mode: 0o600 });
        return out;
      }
      const rel = [meta.relPath, meta.name].filter(Boolean).join(path.sep);
      const out = uniqueInside(targetDir, rel || safeName(meta.name, id));
      // exportFile 需要 outPath 不存在；uniqueInside 已保证
      return (async () => { await secureStore.exportFile(id, out); return out; })();
    },

    deleteEntry(id) { return secureStore.deleteEntry(id); },

    getLogs(limit = 200) {
      if (!secureStore.isUnlocked()) return [];
      try {
        const { logs } = secureStore.logs.readAll();
        return logs
          .filter(p => p && p.event)
          .map(p => ({ t: p.at || null, action: p.event, ...p }))
          .slice(-limit)
          .reverse();
      } catch (e) { return []; }
    },
  };

  return engine;
}

module.exports = { createSecureVaultEngine };
