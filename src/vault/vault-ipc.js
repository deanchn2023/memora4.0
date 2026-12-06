// ============================================================
// vault-ipc.js - 保险库 IPC 收敛层（主进程）
//
// 所有 vault:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 双引擎：legacy（VaultStore 明文/混合）/ secure（SecureVaultStore 全量加密）
//   - active() 按 vault-engine.json 指针路由；缺省自动检测（有旧数据→legacy）
//   - 迁移完成后指针置 secure，旧库保留可回滚
// ============================================================
const { ipcMain, app, dialog, shell, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');

const { VaultStore } = require('./vaultStore');
const { createSecureVaultStore } = require('./secureVaultStore');
const { createSecureVaultEngine } = require('./secureVaultEngine');
const { createVaultRootManager } = require('./vaultRoot');
const { createVaultMigrator } = require('./vaultMigrator');
const { restoreTree, exportZip } = require('./vaultRestore');

let legacyEngine = null;
let rootMgr = null;
let secureStore = null;
let secureEngine = null;

function userData() { return app.getPath('userData'); }
function enginePointerPath() { return path.join(userData(), 'vault-engine.json'); }

function getLegacy() {
  if (!legacyEngine) {
    legacyEngine = new VaultStore(path.join(userData(), 'vault'));
    legacyEngine.ensure();
  }
  return legacyEngine;
}

function getRootMgr() {
  if (!rootMgr) {
    rootMgr = createVaultRootManager({
      pointerPath: path.join(userData(), 'secure-vault-root.json'),
      defaultRoot: path.join(userData(), 'secure-vault'),
    });
  }
  return rootMgr;
}

function getSecureStore() {
  if (!secureStore) secureStore = createSecureVaultStore(getRootMgr().effectiveRoot());
  return secureStore;
}

function getSecureEngine() {
  if (!secureEngine) secureEngine = createSecureVaultEngine(getSecureStore());
  return secureEngine;
}

/* ---- 引擎指针 ---- */
function readMode() {
  try {
    if (fs.existsSync(enginePointerPath())) {
      const m = JSON.parse(fs.readFileSync(enginePointerPath(), 'utf8')).mode;
      if (m === 'secure' || m === 'legacy') return m;
    }
  } catch (_) {}
  return null;
}

function writeMode(mode) {
  const tmp = enginePointerPath() + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ mode, updatedAt: new Date().toISOString() }));
  fs.renameSync(tmp, enginePointerPath());
}

/** 缺省自动检测：存在旧条目则保持 legacy，否则直接 secure */
function detectMode() {
  const m = readMode();
  if (m) return m;
  return getLegacy().entries.length ? 'legacy' : 'secure';
}

function active() {
  return detectMode() === 'secure' ? getSecureEngine() : getLegacy();
}

/* ---- Touch ID 能力（仅 macOS；secure 引擎不使用） ---- */
function touchIDAvailable() {
  if (process.platform !== 'darwin') return false;
  try {
    return !!(systemPreferences && systemPreferences.canPromptTouchID && systemPreferences.canPromptTouchID());
  } catch (e) { return false; }
}

async function promptTouchID() {
  await systemPreferences.promptTouchID('Unlock vault encrypted session');
}

/* 递归展开所选文件/文件夹为文件绝对路径列表（跳过隐藏、深度受限） */
function expandToFiles(absPath, depth, out) {
  let st;
  try { st = fs.lstatSync(absPath); } catch (e) { return; }
  if (st.isFile()) { out.push(absPath); return; }
  if (st.isDirectory() && depth < 8) {
    let ents;
    try { ents = fs.readdirSync(absPath, { withFileTypes: true }); } catch (e) { return; }
    for (const en of ents) {
      if (out.length >= 1000) return;
      if (en.name.startsWith('.') || en.name.startsWith('~$')) continue;
      expandToFiles(path.join(absPath, en.name), depth + 1, out);
    }
  }
}

/* ---- 统一应答封装：成功 {ok:true,data}，失败 {ok:false,error} ---- */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e.code || e.message || 'ERROR', waitMs: e.waitMs || undefined };
    }
  });
}

/* 同 handle，但把 IPC event 作为第一参数交给 fn（用于向渲染层回推进度） */
function handleEvent(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(event, ...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e.code || e.message || 'ERROR', waitMs: e.waitMs || undefined };
    }
  });
}

/* 定位记事本附件的磁盘文件（notebook/attachments/<id>/<savedName>） */
function resolveNotebookAttachmentFile(id) {
  const dir = path.join(userData(), 'notebook', 'attachments', id);
  if (!fs.existsSync(dir)) return null;
  let savedName = null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    savedName = meta.savedName || meta.name;
  } catch (_) { savedName = null; }
  if (!savedName) return null;
  const f = path.join(dir, savedName);
  return fs.existsSync(f) ? f : null;
}

function stripPlainText(html) {
  return String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 计算文件 SHA256（流式，供路径链接归一化） */
function hashFileAsync(absPath) {
  return new Promise((resolve, reject) => {
    const h = require('crypto').createHash('sha256');
    const s = fs.createReadStream(absPath);
    s.on('data', d => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function migrationPath() { return path.join(getRootMgr().effectiveRoot(), 'migration.json'); }

function register() {
  /* ---- 引擎信息 ---- */
  handle('vault:engine', () => {
    const mode = detectMode();
    let initialized = false;
    try { initialized = getSecureStore().isInitialized(); } catch (_) {}
    return {
      mode,
      secureRoot: getRootMgr().effectiveRoot(),
      secureInitialized: initialized,
      secureUnlocked: secureStore ? secureStore.isUnlocked() : false,
      legacyCount: getLegacy().entries.length,
      legacyHasEncrypted: getLegacy().entries.some(e => e.encrypted),
      legacyUnlocked: getLegacy().isUnlocked(),
    };
  });

  handle('vault:set-mode', ({ mode } = {}) => {
    if (mode !== 'secure' && mode !== 'legacy') throw new Error('BAD_MODE');
    writeMode(mode); return detectMode();
  });

  handle('vault:choose-secure-root', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choose secure vault location',
      properties: ['openDirectory', 'createDirectories'],
    });
    if (res.canceled || !res.filePaths.length) {
      const e = new Error('CANCELED'); e.code = 'CANCELED'; throw e;
    }
    const v = getRootMgr().validateCandidate(res.filePaths[0]);
    if (!v.ok) throw Object.assign(new Error(v.errorCode), { code: v.errorCode });
    getRootMgr().writePointer(v.root);
    // 仅在尚未初始化时允许重建到新根
    if (secureStore && !secureStore.isInitialized()) { secureStore = null; secureEngine = null; }
    return { root: v.root };
  });

  /* ---- 状态 / 加密会话 ---- */
  handle('vault:status', () => {
    const s = active();
    const t = touchIDAvailable() && s.isTouchUnlockPrepared && s.isTouchUnlockPrepared();
    return s.status(t);
  });

  handle('vault:setup', ({ password } = {}) => {
    const recoveryCode = active().setup(password);
    return { recoveryCode };
  });

  handle('vault:unlock', async (payload = {}) => {
    const s = active();
    const method = payload.method || 'password';
    if (method === 'password') {
      await s.unlockWithPassword(payload.password || '');
      return { method };
    }
    if (method === 'recovery') {
      await s.unlockWithRecovery(payload.code || '');
      // 恢复码解锁后强制改密重置（用后即废）
      return { method, requiresReset: true };
    }
    if (method === 'touchid') {
      if (!touchIDAvailable() || !s.unlockWithTouchID) {
        const e = new Error('TOUCH_UNAVAILABLE'); e.code = 'TOUCH_UNAVAILABLE'; throw e;
      }
      await promptTouchID();          // 系统生物识别授权门
      s.unlockWithTouchID();
      return { method };
    }
    const e = new Error('UNKNOWN_METHOD'); e.code = 'UNKNOWN_METHOD'; throw e;
  });

  handle('vault:lock', () => { active().lock(); return true; });

  handle('vault:change-password', ({ newPassword } = {}) => {
    const recoveryCode = active().changePassword(newPassword);
    return { recoveryCode };
  });

  /* ---- 条目查询 ---- */
  handle('vault:list', ({ search } = {}) => active().listEntries(search));

  handle('vault:get', ({ id } = {}) => active().getDetail(id));

  /* ---- 笔记写入 ---- */
  handle('vault:save-note', (data = {}) => {
    const e = active().saveNote({
      id: data.id || null,
      title: data.title || '',
      content: data.content || '',
      encrypt: !!data.encrypt,
      pinned: data.pinned,
      source: data.source || null
    });
    return { id: e.id };
  });

  /* ---- 富媒体笔记移入：仅加密笔记内容/元数据，文件一律零拷贝路径链接 ---- */
  handle('vault:import-note', async (data = {}) => {
    if (detectMode() !== 'secure') {
      throw Object.assign(new Error('SECURE_ONLY'), { code: 'SECURE_ONLY' });
    }
    const note = data.note || {};

    // 统一文件引用列表（refId 作为 HTML 内联锚点），全部是本地路径链接，不复制
    const fileRefs = [];
    const oldToRef = new Map();
    let seq = 0;
    const addRef = async ({ path: fp, name, size, isDir }) => {
      if (!fp || !fs.existsSync(fp)) return null;
      let hash = '';
      let realSize = size || 0;
      if (!isDir) {
        try { const st = fs.statSync(fp); if (!realSize) realSize = st.size; } catch (_) {}
        try { hash = await hashFileAsync(fp); } catch (_) { hash = ''; }
      }
      const refId = 'r' + (seq++);
      fileRefs.push({ refId, path: fp, name: name || path.basename(fp),
                      size: realSize, hash, isDir: !!isDir });
      return refId;
    };

    // ① 原记事本「复制型附件」→ 解析为绝对路径链接（不封包、不复制）
    for (const a of (note.attachments || [])) {
      if (!a || !a.id) continue;
      const fp = resolveNotebookAttachmentFile(a.id);
      if (!fp) continue; // 源文件缺失：跳过，不阻断
      const refId = await addRef({ path: fp, name: a.name, size: a.size });
      if (refId) oldToRef.set(a.id, refId);
    }

    // ② 原有零拷贝 fileRefs 保持
    for (const r of (Array.isArray(note.fileRefs) ? note.fileRefs : [])) {
      await addRef({ path: r.path, name: r.name, size: r.size, isDir: r.isDir });
    }

    // ③ HTML：内联附件锚点改指路径链接；去掉任何明文 src
    let html = String(note.htmlContent || '');
    if (oldToRef.size) {
      html = html.replace(/data-attachment-id="([^"]+)"/g, (m, old) =>
        oldToRef.has(old) ? 'data-ref="' + oldToRef.get(old) + '"' : m);
    }
    html = html.replace(/\ssrc="(?!data:image\/svg)[^"]*"/g, '');

    const payload = {
      htmlContent: html,
      category: note.category || 'general',
      tags: Array.isArray(note.tags) ? note.tags : [],
      customer: note.customer || '',
      stage: note.stage || '',
      confidential: !!note.confidential,
      fileRefs,
      urlRefs: Array.isArray(note.urlRefs) ? note.urlRefs : [],
    };
    const content = note.content || stripPlainText(html);
    const { id } = getSecureEngine().importRichNote({
      title: note.title || '', content, payload,
      source: { type: 'notebook', noteId: note.id || null },
    });
    return { id };
  });

  /* ---- 更新保险箱内富媒体笔记（文件仍为路径链接，仅刷新加密内容） ---- */
  handle('vault:update-note', (data = {}) => {
    const meta = getSecureEngine().updateRichNote(data.id, {
      title: data.title, content: data.content, payload: data.payload,
    });
    return { id: data.id, updatedAt: meta.updatedAt };
  });

  handle('vault:delete', ({ id } = {}) => active().deleteEntry(id));

  handle('vault:set-encrypted', ({ ids = [], encrypted = false } = {}) => {
    const s = active();
    if (!s.setEncrypted) return [];
    return s.setEncrypted(ids, encrypted);
  });

  /* ---- 文件导入（直接打开文件/文件夹对话框；来源记录为 import） ---- */
  handleEvent('vault:import-files', async (event, { encrypt = false } = {}) => {
    const mode = detectMode();
    const result = await dialog.showOpenDialog({
      title: 'Import files or a folder into Vault',
      properties: ['openFile', 'openDirectory', 'multiSelections', 'createDirectories']
    });
    if (result.canceled || !result.filePaths.length) return { added: [], canceled: true };

    // 展开所选目录为文件列表（跳过隐藏项，限制数量）
    const allFiles = [];
    for (const fp of result.filePaths) expandToFiles(fp, 0, allFiles);
    const files = allFiles.slice(0, 1000);
    if (!files.length) return { added: [] };

    const count = files.length;
    // 预先取得每个文件大小，便于总体进度
    const sizes = files.map(fp => { try { return fs.statSync(fp).size; } catch (_) { return 0; } });
    const overallTotal = sizes.reduce((a, b) => a + b, 0);
    let completedBytes = 0;

    const send = (payload) => {
      try {
        if (!event.sender.isDestroyed()) event.sender.send('vault:import-progress', payload);
      } catch (_) {}
    };

    const added = [];
    const failed = [];

    if (mode === 'secure') {
      const eng = getSecureEngine();
      for (let i = 0; i < files.length; i++) {
        const fp = files[i];
        const base = path.basename(fp);
        send({ phase: 'file-start', index: i + 1, count, name: base,
               overallBytes: completedBytes, overallTotal });
        try {
          const r = await eng.importFromPath(fp, (bytes, total) => {
            send({ phase: 'encrypt', index: i + 1, count, name: base,
                   fileBytes: bytes, fileTotal: total || sizes[i],
                   overallBytes: completedBytes + bytes, overallTotal });
          });
          added.push({ id: r.id, name: base });
        } catch (err) {
          failed.push({ name: base, reason: err.code || err.message || 'ERROR' });
        }
        completedBytes += sizes[i];
        send({ phase: 'file-done', index: i + 1, count, name: base,
               overallBytes: completedBytes, overallTotal });
      }
      return { added, failed };
    }

    const s = getLegacy();
    if (encrypt && !s.isUnlocked()) {
      const e = new Error('LOCKED'); e.code = 'LOCKED'; throw e;
    }
    for (let i = 0; i < files.length; i++) {
      const fp = files[i];
      const base = path.basename(fp);
      send({ phase: 'file-start', index: i + 1, count, name: base,
             overallBytes: completedBytes, overallTotal });
      try {
        const buffer = fs.readFileSync(fp);
        const entry = s.addFile({
          name: base, buffer, encrypt: !!encrypt,
          source: { type: 'import', path: fp },
        });
        added.push({ id: entry.id, name: base });
      } catch (err) {
        failed.push({ name: base, reason: err.code || err.message || 'ERROR' });
      }
      completedBytes += sizes[i];
      send({ phase: 'file-done', index: i + 1, count, name: base,
             overallBytes: completedBytes, overallTotal });
    }
    return { added, failed };
  });

  /* ---- 文件打开 ---- */
  handle('vault:open-file', async ({ id } = {}) => {
    const p = await active().resolveOpenablePath(id);
    if (p) {
      const err = await shell.openPath(p);
      if (err) throw new Error(err);
    }
    return true;
  });

  /* ---- 单条目导出 ---- */
  handle('vault:export-entry', async ({ id, decrypt = false } = {}) => {
    const s = active();
    const result = await dialog.showOpenDialog({
      title: 'Choose export folder',
      properties: ['openDirectory', 'createDirectories']
    });
    if (result.canceled || !result.filePaths.length) {
      const e = new Error('CANCELED'); e.code = 'CANCELED'; throw e;
    }
    const outPath = await s.exportEntry(id, result.filePaths[0], !!decrypt);
    return { path: outPath };
  });

  /* ---- 访问日志 ---- */
  handle('vault:logs', ({ limit = 200 } = {}) => active().getLogs(limit));

  /* ============ 迁移（legacy -> secure） ============ */

  handle('vault:migration-state', () => {
    const mig = createVaultMigrator({
      legacyStore: getLegacy(), secureStore: getSecureStore(),
      migrationPath: migrationPath(),
    });
    return mig.getState();
  });

  ipcMain.handle('vault:migrate', async (event, payload = {}) => {
    try {
      const store = getSecureStore();
      if (!store.isInitialized()) {
        store.initialize(payload.password || '');
      } else if (!store.isUnlocked()) {
        await store.unlock(payload.password || '');
      }

      // 旧库若含加密条目，需要旧主密码解锁旧会话以便解密后重封
      const legacy = getLegacy();
      const needLegacyUnlock = legacy.entries.some(e => e.encrypted) && !legacy.isUnlocked();
      if (needLegacyUnlock) {
        if (!payload.legacyPassword) {
          const e = new Error('NEED_LEGACY_PASSWORD'); e.code = 'NEED_LEGACY_PASSWORD'; throw e;
        }
        legacy.unlockWithPassword(payload.legacyPassword);
      }

      const mig = createVaultMigrator({
        legacyStore: legacy, secureStore: store,
        migrationPath: migrationPath(),
        verify: payload.verify !== false,
      });
      mig.plan();
      const info = await mig.run({
        onProgress: p => event.sender.send('vault:migration-progress', p),
      });
      if (info.status === 'done') writeMode('secure');
      return { ok: true, data: info };
    } catch (e) {
      return { ok: false, error: e.code || e.message || 'ERROR' };
    }
  });

  /* ============ 整库导出（目录树 / ZIP），需 secure 已解锁 ============ */

  ipcMain.handle('vault:export-all', async (event, payload = {}) => {
    try {
      const store = getSecureStore();
      if (!store.isUnlocked()) {
        const e = new Error('LOCKED'); e.code = 'LOCKED'; throw e;
      }
      const fmt = payload.format === 'zip' ? 'zip' : 'tree';

      if (fmt === 'tree') {
        const res = await dialog.showOpenDialog({
          title: 'Choose export folder',
          properties: ['openDirectory', 'createDirectories'],
        });
        if (res.canceled || !res.filePaths.length) {
          const e = new Error('CANCELED'); e.code = 'CANCELED'; throw e;
        }
        const r = await restoreTree(store, res.filePaths[0], {
          onProgress: p => event.sender.send('vault:export-progress', p),
        });
        return { ok: true, data: r };
      }

      const res = await dialog.showSaveDialog({
        title: 'Export vault as ZIP',
        defaultPath: path.join(app.getPath('home'), 'memora-vault.zip'),
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      });
      if (res.canceled || !res.filePath) {
        const e = new Error('CANCELED'); e.code = 'CANCELED'; throw e;
      }
      const r = await exportZip(store, res.filePath, {
        deflate: !!payload.deflate,
        onProgress: p => event.sender.send('vault:export-progress', p),
      });
      return { ok: true, data: r };
    } catch (e) {
      return { ok: false, error: e.code || e.message || 'ERROR' };
    }
  });
}

module.exports = { register, getStore: getLegacy, getSecureStore, getSecureEngine, isSecureUnlocked: () => getSecureStore().isInitialized() && getSecureStore().isUnlocked() };
