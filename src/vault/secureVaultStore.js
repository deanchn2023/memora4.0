/**
 * secureVaultStore.js
 * 新版保险箱存储（全量加密、独立根、零明文落盘）
 *
 *  - crypto.json 信封（CMK 双包裹，沿用 vaultCrypto）
 *  - entries.json 外层极简索引：[{id,v,blob,blobRef,metaRef}]（原子写 + .bak）
 *  - metas/<xx>/<id>.mjm 每条目独立加密 meta（encryptJSON）
 *  - blobs/<xx>/<id>.mvl 文件类条目流式容器（vaultContainer）
 *  - logs/ 加密访问日志（vaultLogStore）
 *
 * 加密为「硬策略」：不信任渲染端 encrypt 标志；未解锁任何写操作抛 LOCKED。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const vaultCrypto = require('./vaultCrypto');
const container = require('./vaultContainer');
const { writeAtomic, readJsonOrBak } = require('./atomicFs');
const { createVaultLogStore } = require('./vaultLogStore');

function newId() {
  return 'v_' + Date.now().toString(36) + crypto.randomBytes(5).toString('hex');
}

function createSecureVaultStore(rootDir) {
  const cryptoPath = path.join(rootDir, 'crypto.json');
  const entriesPath = path.join(rootDir, 'entries.json');
  const logs = createVaultLogStore(rootDir);

  let cmk = null;

  function shardPath(kind, id, ext) {
    return path.join(rootDir, kind, id.slice(0, 2), id + ext);
  }

  function readOuter() {
    try {
      const o = readJsonOrBak(entriesPath);
      if (o && Array.isArray(o.entries)) return o;
    } catch (_) {}
    return { schemaVersion: 2, entries: [] };
  }

  function saveOuter(o) { writeAtomic(entriesPath, JSON.stringify(o, null, 0), { keepBak: true, mode: 0o600 }); }

  function assertUnlocked() {
    if (!cmk) throw Object.assign(new Error('LOCKED'), { code: 'LOCKED' });
  }

  function writeMeta(id, meta) {
    const payload = vaultCrypto.encryptJSON(cmk, meta);
    const ref = path.relative(rootDir, shardPath('metas', id, '.mjm'));
    writeAtomic(shardPath('metas', id, '.mjm'), JSON.stringify(payload), { mode: 0o600 });
    return ref;
  }

  function readMeta(id) {
    const rec = JSON.parse(fs.readFileSync(shardPath('metas', id, '.mjm'), 'utf8'));
    return vaultCrypto.decryptJSON(cmk, rec);
  }

  const store = {
    rootDir,
    isInitialized() { return fs.existsSync(cryptoPath); },
    isUnlocked() { return !!cmk; },

    /** 取当前已解封的 CMK（Touch ID 令牌包裹用）；未解锁抛 LOCKED */
    getKey() {
      if (!cmk) throw Object.assign(new Error('LOCKED'), { code: 'LOCKED' });
      return cmk;
    },

    /** 直接注入已解封 CMK（Touch ID 通过后恢复会话，无需主密码） */
    applyKey(key, method) {
      cmk = key;
      logs.setKey(key);
      logs.append({ event: 'unlock', method: method || 'touchid' });
      return true;
    },

    /** 建立保险箱：生成 CMK + 主密码/恢复码双包裹 */
    initialize(password) {
      const { cmk: key, recoveryCode, file } = vaultCrypto.createVault(password);
      fs.mkdirSync(rootDir, { recursive: true });
      writeAtomic(cryptoPath, JSON.stringify(file, null, 2), { mode: 0o600 });
      cmk = key;
      logs.setKey(key);
      logs.append({ event: 'setup' });
      return { recoveryCode };
    },

    /** 用主密码或恢复码解锁（异步派生，不阻塞）；含防重入 */
    async unlock(secret) {
      if (this._unlocking) throw Object.assign(new Error('ALREADY_UNLOCKING'), { code: 'ALREADY_UNLOCKING' });
      this._unlocking = true;
      try {
        const file = JSON.parse(fs.readFileSync(cryptoPath, 'utf8'));
        let key;
        // 先试主密码，失败再试恢复码
        try { key = await vaultCrypto.unwrapKeyAsync(file.password, secret, file.iterations); }
        catch (e1) {
          try { key = await vaultCrypto.unwrapKeyAsync(file.recovery, secret, file.iterations); }
          catch (e2) {
            logs.append({ event: 'unlock_failed' });
            throw Object.assign(new Error('INVALID_CREDENTIALS'), { code: 'INVALID_CREDENTIALS' });
          }
        }
        cmk = key;
        logs.setKey(key);
        const flushed = logs.flushBuffer();
        logs.append({ event: 'unlock', flushed });
        return true;
      } finally {
        this._unlocking = false;
      }
    },

    lock() {
      if (cmk) logs.append({ event: 'lock' });
      cmk = null;
      logs.setKey(null);
    },

    /** 修改主密码（要求已解锁；CMK 不变，重封双包裹），返回新恢复码 */
    changePassword(newPassword) {
      if (!cmk) throw Object.assign(new Error('LOCKED'), { code: 'LOCKED' });
      const { file, recoveryCode } = vaultCrypto.rotateCredentials(cmk, newPassword);
      writeAtomic(cryptoPath, JSON.stringify(file, null, 2), { keepBak: true, mode: 0o600 });
      logs.append({ event: 'change_password' });
      return recoveryCode;
    },

    /** 新建笔记（内容加密入 .mjm，无 blob） */
    addNote({ title = '', content = '', extra = {} } = {}) {
      assertUnlocked();
      const id = newId();
      const now = new Date().toISOString();
      const meta = Object.assign({
        kind: 'note', title, content, createdAt: now, updatedAt: now,
      }, extra);
      const metaRef = writeMeta(id, meta);

      const outer = readOuter();
      outer.entries.push({ id, v: 2, blob: false, metaRef });
      saveOuter(outer);
      logs.append({ event: 'note_add', id });
      return id;
    },

    /** 导入文件（流式封容器，不删源）；记录原名/大小/明文哈希 */
    async importFile(sourcePath, { name, relPath = '' } = {}, onProgress = null) {
      assertUnlocked();
      const id = newId();
      const targetAbs = shardPath('blobs', id, '.mvl');
      const seal = await container.sealFile({
        cmk, entryId: id, metaVersion: 1, sourcePath, targetPath: targetAbs, onProgress,
      });
      const now = new Date().toISOString();
      const meta = {
        kind: 'file',
        name: name || path.basename(sourcePath),
        size: seal.size,
        mime: '',
        relPath,
        plainSha256: seal.plainSha256,
        createdAt: now, updatedAt: now,
        source: { type: 'import', path: sourcePath },
      };
      const metaRef = writeMeta(id, meta);
      const blobRef = path.relative(rootDir, targetAbs);

      const outer = readOuter();
      outer.entries.push({ id, v: 2, blob: true, blobRef, metaRef });
      saveOuter(outer);
      logs.append({ event: 'file_import', id, size: seal.size });
      return { id, meta };
    },

    /** 更新已有笔记（保留 createdAt/source 等，刷新 updatedAt） */
    updateNote(id, { title, content } = {}) {
      assertUnlocked();
      const meta = readMeta(id);
      if (meta.kind !== 'note') throw Object.assign(new Error('NOT_A_NOTE'), { code: 'NOT_A_NOTE' });
      meta.title = title == null ? meta.title : title;
      meta.content = content == null ? meta.content : content;
      meta.updatedAt = new Date().toISOString();
      writeMeta(id, meta);
      logs.append({ event: 'note_update', id });
      return meta;
    },

    /** 新建富媒体笔记：携带 payload（HTML + 标签 + 附件 blob 引用），无独立 blob */
    addRichNote({ title = '', content = '', payload = null, source = null } = {}) {
      assertUnlocked();
      const id = newId();
      const now = new Date().toISOString();
      const meta = {
        kind: 'note', title, content, payload, source,
        createdAt: now, updatedAt: now,
      };
      const metaRef = writeMeta(id, meta);
      const outer = readOuter();
      outer.entries.push({ id, v: 2, blob: false, metaRef });
      saveOuter(outer);
      logs.append({ event: 'note_add', id });
      return id;
    },

    /** 更新富媒体笔记：合并 title/content/payload，刷新 updatedAt */
    updateRichNote(id, patch = {}) {
      assertUnlocked();
      const meta = readMeta(id);
      if (meta.kind !== 'note') throw Object.assign(new Error('NOT_A_NOTE'), { code: 'NOT_A_NOTE' });
      if (patch.title != null) meta.title = patch.title;
      if (patch.content != null) meta.content = patch.content;
      if (patch.payload != null) meta.payload = patch.payload;
      meta.updatedAt = new Date().toISOString();
      writeMeta(id, meta);
      logs.append({ event: 'note_update', id });
      return meta;
    },

    /**
     * 列表：锁定态返回外层占位（locked），解锁后返回解密摘要。
     * 锁定态绝不泄露标题/类型文本（blob 仅布尔，不构成内容泄露）。
     */
    listEntries() {
      const outer = readOuter().entries;
      if (!cmk) {
        return outer.map(e => ({ id: e.id, locked: true, blob: !!e.blob, encrypted: true }));
      }
      return outer.map(e => {
        try {
          const m = readMeta(e.id);
          return {
            id: e.id,
            locked: false,
            encrypted: true,
            kind: m.kind,
            hasPayload: !!m.payload,
            title: m.title || (m.kind === 'file' ? (m.name || '') : ''),
            content: m.kind === 'note' ? (m.content || '') : undefined,
            name: m.name || '',
            size: m.size || 0,
            mime: m.mime || '',
            relPath: m.relPath || '',
            source: m.source || null,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
            plainSha256: m.plainSha256 || '',
          };
        } catch (err) {
          return { id: e.id, locked: true, blob: !!e.blob, encrypted: true };
        }
      });
    },

    /** 取条目解密 meta（笔记/文件通用） */
    getEntry(id) {
      assertUnlocked();
      return readMeta(id);
    },

    /** 外层占位（不含标题/类型/内容），锁定态可渲染 */
    listOuter() {
      return readOuter().entries.map(e => ({ id: e.id, blob: !!e.blob }));
    },

    /**
     * 解密导出文件到 outPath（outPath 不得预先存在），并校验字节哈希一致
     */
    async exportFile(id, outPath) {
      assertUnlocked();
      const meta = readMeta(id);
      const outer = readOuter().entries.find(e => e.id === id);
      if (!outer || !outer.blob) throw Object.assign(new Error('NOT_A_FILE'), { code: 'NOT_A_FILE' });
      const res = await container.openFile({
        cmk, entryId: id, metaVersion: 1,
        containerPath: path.join(rootDir, outer.blobRef), outPath,
      });
      if (meta.plainSha256 && res.plainSha256 !== meta.plainSha256) {
        try { fs.unlinkSync(outPath); } catch (_) {}
        throw Object.assign(new Error('HASH_MISMATCH'), { code: 'HASH_MISMATCH' });
      }
      logs.append({ event: 'file_export', id });
      return { meta, plainSha256: res.plainSha256, size: res.size };
    },

    deleteEntry(id) {
      assertUnlocked();
      const outer = readOuter();
      const idx = outer.entries.findIndex(e => e.id === id);
      if (idx < 0) return false;
      const rec = outer.entries[idx];
      try { fs.unlinkSync(shardPath('metas', id, '.mjm')); } catch (_) {}
      if (rec.blob) { try { fs.unlinkSync(path.join(rootDir, rec.blobRef)); } catch (_) {} }
      // 注：富笔记 payload 内的 fileRefs/urlRefs 仅为本地路径链接，绝不删除源文件
      outer.entries.splice(idx, 1);
      saveOuter(outer);
      logs.append({ event: 'entry_delete', id });
      return true;
    },

    logs,
  };

  return store;
}

module.exports = { createSecureVaultStore, newId };
