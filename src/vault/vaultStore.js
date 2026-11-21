// ============================================================
// vaultStore.js - 保险库存储层（主进程）
//
// 职责：
//  - 管理与普通区域隔离的 vault 目录（条目索引 / 明文文件 / 密文块）
//  - 默认明文存储条目；仅 encrypted=true 的条目用 CMK 加密
//  - 维护「加密会话」状态（解锁后持有 CMK，锁定即清除）
//  - 访问日志、防暴力破解状态
//
// 不直接依赖 Electron：构造时传入 baseDir（IPC 层传 userData/vault）。
// ============================================================
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const VC = require('./vaultCrypto');

function genId() {
  return 'v_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function sanitizeFileName(name) {
  return String(name || 'file')
    .replace(/[\\/:*?"<>]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 180);
}

class VaultStore {
  constructor(baseDir) {
    this.root = baseDir;
    this.filesDir = path.join(baseDir, 'files');     // 明文文件
    this.secureDir = path.join(baseDir, 'secure');   // 加密文件块
    this.entriesPath = path.join(baseDir, 'entries.json');
    this.cryptoPath = path.join(baseDir, 'crypto.json');
    this.logsPath = path.join(baseDir, 'logs.json');
    this.authPath = path.join(baseDir, 'auth.json');

    this.entries = [];
    this.cryptoFile = null;
    this.logs = [];
    this.auth = { fails: [], lockUntil: 0 };

    // 加密会话
    this._unlocked = false;
    this._cmk = null;
  }

  /* ---------- 目录与加载 ---------- */

  ensure() {
    for (const d of [this.root, this.filesDir, this.secureDir]) {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    }
    this._loadEntries();
    this._loadCrypto();
    this._loadLogs();
    this._loadAuth();
  }

  _loadEntries() {
    try {
      if (fs.existsSync(this.entriesPath)) {
        this.entries = JSON.parse(fs.readFileSync(this.entriesPath, 'utf8'));
      } else {
        this.entries = [];
      }
    } catch (e) {
      console.error('[VaultStore] entries load error:', e);
      this.entries = [];
    }
  }

  _saveEntries() {
    fs.writeFileSync(this.entriesPath, JSON.stringify(this.entries, null, 2));
  }

  _loadCrypto() {
    try {
      if (fs.existsSync(this.cryptoPath)) {
        this.cryptoFile = JSON.parse(fs.readFileSync(this.cryptoPath, 'utf8'));
      } else {
        this.cryptoFile = null;
      }
    } catch (e) {
      console.error('[VaultStore] crypto load error:', e);
      this.cryptoFile = null;
    }
  }

  _saveCrypto() {
    fs.writeFileSync(this.cryptoPath, JSON.stringify(this.cryptoFile, null, 2));
  }

  _loadLogs() {
    try {
      if (fs.existsSync(this.logsPath)) {
        this.logs = JSON.parse(fs.readFileSync(this.logsPath, 'utf8'));
      } else this.logs = [];
    } catch (e) { this.logs = []; }
  }

  _saveLogs() {
    fs.writeFileSync(this.logsPath, JSON.stringify(this.logs, null, 2));
  }

  _loadAuth() {
    try {
      if (fs.existsSync(this.authPath)) {
        this.auth = JSON.parse(fs.readFileSync(this.authPath, 'utf8'));
        this.auth.fails ||= [];
        this.auth.lockUntil ||= 0;
      }
    } catch (e) { /* keep default */ }
  }

  _saveAuth() {
    fs.writeFileSync(this.authPath, JSON.stringify(this.auth, null, 2));
  }

  /* ---------- 状态查询 ---------- */

  /** 是否启用了加密（存在 crypto.json） */
  isEncryptionEnabled() {
    return !!this.cryptoFile;
  }

  hasEncryptedEntries() {
    return this.entries.some(e => e.encrypted);
  }

  isUnlocked() {
    return this._unlocked && !!this._cmk;
  }

  _iterations() {
    return this.cryptoFile?.iterations || VC.DEFAULT_ITERATIONS;
  }

  /** 汇总状态（供 UI） */
  status(touchIDAvailable = false) {
    return {
      encryptionEnabled: this.isEncryptionEnabled(),
      hasEncrypted: this.hasEncryptedEntries(),
      unlocked: this.isUnlocked(),
      touchIDAvailable,
      total: this.entries.length
    };
  }

  /* ---------- 初始化加密 / 会话 ---------- */

  /** 首次启用加密；返回一次性恢复码 */
  setup(password) {
    if (this.isEncryptionEnabled()) {
      const err = new Error('ALREADY_INITIALIZED');
      err.code = 'ALREADY_INITIALIZED';
      throw err;
    }
    const { cmk, recoveryCode, file } = VC.createVault(password, this._iterations());
    this.cryptoFile = file;
    this._saveCrypto();
    this._setSession(cmk);
    this.addLog('setup');
    this._authReset();
    return recoveryCode;
  }

  unlockWithPassword(password) {
    this._guardAttempt();
    try {
      const cmk = VC.unwrapKey(this.cryptoFile.password, password, this._iterations());
      this._setSession(cmk);
      this.addLog('unlock', { method: 'password' });
      this._authReset();
      return true;
    } catch (e) {
      this._recordFail();
      const err = new Error('INVALID_CREDENTIAL');
      err.code = 'INVALID_CREDENTIAL';
      throw err;
    }
  }

  unlockWithRecovery(code) {
    this._guardAttempt();
    try {
      const cmk = VC.unwrapKey(this.cryptoFile.recovery, String(code).trim().toUpperCase(), this._iterations());
      this._setSession(cmk);
      this.addLog('unlock', { method: 'recovery' });
      this._authReset();
      return true; // 调用方应随后强制 rotateCredentials
    } catch (e) {
      this._recordFail();
      const err = new Error('INVALID_CREDENTIAL');
      err.code = 'INVALID_CREDENTIAL';
      throw err;
    }
  }

  /** Touch ID 授权门：仅在本次运行曾用主密码解锁、且保留 touch 令牌时可用 */
  unlockWithTouchID() {
    if (!this._touchToken) {
      const err = new Error('TOUCH_UNAVAILABLE');
      err.code = 'TOUCH_UNAVAILABLE';
      throw err;
    }
    // _touchToken = 用内存随机 KEK 包裹的 CMK；Touch ID 成功即解
    const cmk = VC.unwrapKey(this._touchToken, this._touchSecret, VC.DEFAULT_ITERATIONS);
    this._setSession(cmk);
    this.addLog('unlock', { method: 'touchid' });
    return true;
  }

  /** 应用退出前判断 Touch ID 快速重锁是否可用 */
  prepareTouchToken() {
    if (!this.isUnlocked()) return false;
    this._touchSecret = crypto.randomBytes(32).toString('hex');
    this._touchToken = VC.wrapKey(this._cmk, this._touchSecret, VC.DEFAULT_ITERATIONS);
    return true;
  }

  isTouchUnlockPrepared() {
    return !!this._touchToken;
  }

  _setSession(cmk) {
    this._cmk = cmk;
    this._unlocked = true;
  }

  lock() {
    // 锁定前准备 Touch ID 令牌（本次运行内可快捷回解）
    if (this.isUnlocked()) this.prepareTouchToken();
    this._cmk = null;
    this._unlocked = false;
    this.addLog('lock');
  }

  /** 修改主密码（要求会话已解锁）；返回新恢复码 */
  changePassword(newPassword) {
    if (!this.isUnlocked()) {
      const err = new Error('LOCKED');
      err.code = 'LOCKED';
      throw err;
    }
    const { file, recoveryCode } = VC.rotateCredentials(this._cmk, newPassword, this._iterations());
    this.cryptoFile = file;
    this._saveCrypto();
    this.addLog('change_password');
    return recoveryCode;
  }

  /* ---------- 防暴力破解 ---------- */

  _guardAttempt() {
    const now = Date.now();
    if (this.auth.lockUntil && now < this.auth.lockUntil) {
      const waitMs = this.auth.lockUntil - now;
      const err = new Error('RATE_LIMITED');
      err.code = 'RATE_LIMITED';
      err.waitMs = waitMs;
      throw err;
    }
  }

  _recordFail() {
    const now = Date.now();
    // 仅保留 15 分钟内的失败
    this.auth.fails = this.auth.fails.filter(t => now - t < 15 * 60 * 1000);
    this.auth.fails.push(now);
    if (this.auth.fails.length >= 5) {
      const over = this.auth.fails.length - 4; // 第5、6…次
      const delaySec = Math.min(30 * Math.pow(2, over - 1), 600); // 30s 起指数，封顶 10min
      this.auth.lockUntil = now + delaySec * 1000;
      this.addLog('unlock_rate_limited', { delaySec });
    }
    this.addLog('unlock_failed');
    this._saveAuth();
  }

  _authReset() {
    this.auth = { fails: [], lockUntil: 0 };
    this._saveAuth();
  }

  /* ---------- 条目查询 ---------- */

  getEntry(id) {
    return this.entries.find(e => e.id === id) || null;
  }

  /** 列表：加密条目仅解锁后返回标题，否则 locked 占位 */
  listEntries(search = '') {
    const q = String(search || '').trim().toLowerCase();
    return this.entries.map(e => this._summary(e)).filter(s => {
      if (!q) return true;
      if (s.locked) return false; // 锁定的加密条目不参与明文搜索
      return [s.title, s.name, s.content].filter(Boolean).some(x => String(x).toLowerCase().includes(q));
    });
  }

  _summary(e) {
    const base = {
      id: e.id,
      kind: e.kind,
      encrypted: e.encrypted,
      pinned: e.pinned,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
      source: e.source || null
    };
    if (!e.encrypted) {
      return {
        ...base,
        locked: false,
        title: e.title || '',
        content: e.kind === 'note' ? (e.content || '') : undefined,
        name: e.name || '',
        size: e.size || 0,
        mime: e.mime || ''
      };
    }
    if (this.isUnlocked()) {
      try {
        const meta = VC.decryptJSON(this._cmk, e.meta);
        return {
          ...base,
          locked: false,
          title: meta.title || '',
          content: e.kind === 'note' ? (meta.content || '') : undefined,
          name: meta.name || '',
          size: meta.size || 0,
          mime: meta.mime || ''
        };
      } catch (err) { /* fall through to locked */ }
    }
    return { ...base, locked: true, title: null, content: undefined, name: '', size: 0, mime: '' };
  }

  /** 详情（含笔记正文；加密条目须解锁） */
  getDetail(id) {
    const e = this.getEntry(id);
    if (!e) return null;
    const s = this._summary(e);
    if (e.encrypted && !this.isUnlocked()) {
      return { ...s, locked: true, content: null };
    }
    if (e.kind === 'note') return s;
    // 文件详情
    return { ...s, locked: false };
  }

  /* ---------- 笔记写入 ---------- */

  saveNote({ id = null, title = '', content = '', encrypt = false, pinned = undefined, source = null }) {
    if (encrypt && !this.isUnlocked()) {
      const err = new Error('LOCKED');
      err.code = 'LOCKED';
      throw err;
    }
    let e = id ? this.getEntry(id) : null;
    const now = new Date().toISOString();

    if (e) {
      e.pinned = pinned === undefined ? e.pinned : pinned;
      e.updatedAt = now;
      e.encrypted = encrypt;
      if (encrypt) {
        e.meta = VC.encryptJSON(this._cmk, { title, content });
        delete e.title; delete e.content;
      } else {
        e.title = title; e.content = content;
        delete e.meta;
      }
      this._saveEntries();
      this.addLog(encrypt ? 'note_save_encrypted' : 'note_save', { id: e.id });
      return e;
    }

    const entry = {
      id: genId(),
      kind: 'note',
      encrypted: encrypt,
      pinned: !!pinned,
      createdAt: now,
      updatedAt: now,
      source
    };
    if (encrypt) entry.meta = VC.encryptJSON(this._cmk, { title, content });
    else { entry.title = title; entry.content = content; }
    this.entries.unshift(entry);
    this._saveEntries();
    this.addLog(encrypt ? 'note_create_encrypted' : 'note_create', { id: entry.id });
    return entry;
  }

  /* ---------- 文件入库（明文 / 加密） ---------- */

  /**
   * @param {object} p { name, buffer, mime, encrypt, source }
   */
  addFile({ name, buffer, mime = '', encrypt = false, source = null }) {
    if (encrypt && !this.isUnlocked()) {
      const err = new Error('LOCKED');
      err.code = 'LOCKED';
      throw err;
    }
    const now = new Date().toISOString();
    const id = genId();
    const size = buffer.length;
    const entry = {
      id,
      kind: 'file',
      encrypted: encrypt,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      source
    };

    if (encrypt) {
      const meta = VC.encryptJSON(this._cmk, { title: name, name, size, mime });
      const blob = VC.encryptBytes(this._cmk, buffer);
      fs.writeFileSync(path.join(this.secureDir, id + '.json'), JSON.stringify(blob));
      entry.meta = meta;
      entry.blob = true;
    } else {
      const stored = id + '__' + sanitizeFileName(name);
      fs.writeFileSync(path.join(this.filesDir, stored), buffer);
      entry.title = name;
      entry.name = name;
      entry.size = size;
      entry.mime = mime;
      entry.fileName = stored;
    }

    this.entries.unshift(entry);
    this._saveEntries();
    this.addLog(encrypt ? 'file_add_encrypted' : 'file_add', { id });
    return entry;
  }

  /* ---------- 加密标记切换 ---------- */

  setEncrypted(ids, encrypt) {
    if (encrypt && !this.isUnlocked()) {
      const err = new Error('LOCKED');
      err.code = 'LOCKED';
      throw err;
    }
    if (!encrypt && !this.isUnlocked()) {
      const err2 = new Error('LOCKED');
      err2.code = 'LOCKED';
      throw err2;
    }
    const changed = [];
    for (const id of ids) {
      const e = this.getEntry(id);
      if (!e || e.encrypted === encrypt) continue;
      this._convertEntry(e, encrypt);
      changed.push(id);
    }
    this._saveEntries();
    if (changed.length) this.addLog(encrypt ? 'entries_encrypt' : 'entries_decrypt', { ids: changed });
    return changed;
  }

  _convertEntry(e, encrypt) {
    if (e.kind === 'note') {
      if (encrypt) {
        e.meta = VC.encryptJSON(this._cmk, { title: e.title || '', content: e.content || '' });
        e.encrypted = true;
        delete e.title; delete e.content;
      } else {
        const meta = VC.decryptJSON(this._cmk, e.meta);
        e.title = meta.title; e.content = meta.content;
        e.encrypted = false;
        delete e.meta;
      }
      return;
    }

    // file
    if (encrypt) {
      const stored = path.join(this.filesDir, e.fileName);
      const buffer = fs.readFileSync(stored);
      fs.unlinkSync(stored);
      e.meta = VC.encryptJSON(this._cmk, { title: e.name, name: e.name, size: e.size, mime: e.mime });
      const blob = VC.encryptBytes(this._cmk, buffer);
      fs.writeFileSync(path.join(this.secureDir, e.id + '.json'), JSON.stringify(blob));
      e.blob = true;
      e.encrypted = true;
      delete e.fileName; delete e.name; delete e.size; delete e.mime; delete e.title;
    } else {
      const blob = JSON.parse(fs.readFileSync(path.join(this.secureDir, e.id + '.json'), 'utf8'));
      const buffer = VC.decryptBytes(this._cmk, blob);
      fs.unlinkSync(path.join(this.secureDir, e.id + '.json'));
      const meta = VC.decryptJSON(this._cmk, e.meta);
      const stored = e.id + '__' + sanitizeFileName(meta.name);
      fs.writeFileSync(path.join(this.filesDir, stored), buffer);
      e.fileName = stored;
      e.name = meta.name; e.size = meta.size; e.mime = meta.mime; e.title = meta.name;
      e.encrypted = false;
      e.blob = false;
      delete e.meta;
    }
  }

  /* ---------- 删除 ---------- */

  deleteEntry(id) {
    const idx = this.entries.findIndex(e => e.id === id);
    if (idx === -1) return false;
    const e = this.entries[idx];
    this._removeEntryFiles(e);
    this.entries.splice(idx, 1);
    this._saveEntries();
    this.addLog('entry_delete', { id });
    return true;
  }

  _removeEntryFiles(e) {
    if (e.encrypted) {
      const p = path.join(this.secureDir, e.id + '.json');
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } else if (e.fileName) {
      const p = path.join(this.filesDir, e.fileName);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }

  /* ---------- 文件打开（返回可打开路径） ---------- */

  /**
   * 明文文件返回存储路径；加密文件解密到临时目录返回路径
   */
  resolveOpenablePath(id) {
    const e = this.getEntry(id);
    if (!e || e.kind !== 'file') return null;
    if (!e.encrypted) return path.join(this.filesDir, e.fileName);
    if (!this.isUnlocked()) {
      const err = new Error('LOCKED');
      err.code = 'LOCKED';
      throw err;
    }
    const meta = VC.decryptJSON(this._cmk, e.meta);
    const blob = JSON.parse(fs.readFileSync(path.join(this.secureDir, e.id + '.json'), 'utf8'));
    const buffer = VC.decryptBytes(this._cmk, blob);
    const tmpName = e.id + '__' + sanitizeFileName(meta.name);
    const tmpPath = path.join(os.tmpdir(), tmpName);
    fs.writeFileSync(tmpPath, buffer);
    this.addLog('file_open_decrypt', { id });
    return tmpPath;
  }

  /** 导出条目到指定目标目录；decrypt=false 导出密文形态，true 导出明文 */
  exportEntry(id, targetDir, decrypt) {
    const e = this.getEntry(id);
    if (!e) return null;
    let outName, outBuffer;
    if (e.kind === 'note') {
      const detail = this.getDetail(e.id);
      outName = (detail.title || e.id) + '.md';
      outBuffer = Buffer.from(detail.content || '', 'utf8');
      if (!decrypt && e.encrypted) {
        // 加密导出：直接复制密文块与 meta 说明
        outName = e.id + '.encrypted.json';
        outBuffer = Buffer.from(JSON.stringify({ kind: 'note', meta: e.meta }, null, 2));
      }
    } else {
      if (!decrypt && e.encrypted) {
        const blob = JSON.parse(fs.readFileSync(path.join(this.secureDir, e.id + '.json'), 'utf8'));
        outName = e.id + '.encrypted.json';
        outBuffer = Buffer.from(JSON.stringify({ kind: 'file', meta: e.meta, blob }, null, 2));
      } else {
        const src = this.resolveOpenablePath(e.id);
        const meta = e.encrypted ? VC.decryptJSON(this._cmk, e.meta) : e;
        outName = meta.name || e.id;
        outBuffer = fs.readFileSync(src);
      }
    }
    const outPath = path.join(targetDir, sanitizeFileName(outName));
    fs.writeFileSync(outPath, outBuffer);
    this.addLog('entry_export', { id, decrypt: !!decrypt });
    return outPath;
  }

  /* ---------- 访问日志 ---------- */

  addLog(action, extra = null) {
    try {
      this.logs.push({ t: new Date().toISOString(), action, ...(extra ? { extra } : {}) });
      // 上限 1000 条，超出丢弃最旧
      if (this.logs.length > 1000) this.logs = this.logs.slice(-1000);
      this._saveLogs();
    } catch (e) { /* ignore */ }
  }

  getLogs(limit = 200) {
    return this.logs.slice(-limit).reverse();
  }
}

module.exports = { VaultStore, genId, sanitizeFileName };
