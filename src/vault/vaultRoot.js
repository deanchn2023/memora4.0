/**
 * vaultRoot.js
 * 保险箱加密根：主进程权威指针 <userData>/vault-root.json
 *  - 缺失/空 rootDir → 传统默认根 userData/vault（老用户零改动）
 *  - 设置前校验：绝对路径、可写探针、拒绝系统关键目录、拒绝嵌套环
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SYSTEM_DIRS = new Set(['/', '/System', '/Library', '/usr', '/bin', '/sbin', '/etc',
  '/private', '/Applications', '/dev', '/proc', '/sys', 'C:\\Windows', 'C:\\Program Files']);

function createVaultRootManager({ pointerPath, defaultRoot }) {
  function readPointer() {
    try {
      if (fs.existsSync(pointerPath)) {
        const o = JSON.parse(fs.readFileSync(pointerPath, 'utf8'));
        if (o && typeof o === 'object') return o;
      }
    } catch (e) { console.error('[VaultRoot] Read error:', e.message); }
    return { version: 1, rootDir: '' };
  }

  function writePointer(rootDir, extra = {}) {
    fs.mkdirSync(path.dirname(pointerPath), { recursive: true });
    const o = Object.assign({
      version: 1,
      rootDir: rootDir || '',
      updatedAt: new Date().toISOString(),
    }, extra);
    const tmp = pointerPath + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(o, null, 2));
    fs.renameSync(tmp, pointerPath);
  }

  /** 生效根目录 */
  function effectiveRoot() {
    const r = readPointer().rootDir;
    return r ? path.resolve(r) : defaultRoot;
  }

  /**
   * 校验候选根；返回 { ok } 或 { ok:false, errorCode }
   */
  function validateCandidate(candidate) {
    if (!candidate || typeof candidate !== 'string') return { ok: false, errorCode: 'EMPTY' };
    if (!path.isAbsolute(candidate)) return { ok: false, errorCode: 'NOT_ABSOLUTE' };
    const norm = path.resolve(candidate);

    if (SYSTEM_DIRS.has(norm)) return { ok: false, errorCode: 'SYSTEM_DIR' };
    // 不允许指向用户主目录本体
    try {
      if (norm === path.dirname(defaultRoot) || norm === require('os').homedir()) {
        return { ok: false, errorCode: 'SYSTEM_DIR' };
      }
    } catch (_) {}

    // 嵌套环：候选不能是默认根或当前生效根的父级/自身
    const cur = effectiveRoot();
    const rel = path.relative(cur, norm);
    if (norm === cur || (rel && !rel.startsWith('..') && !path.isAbsolute(rel))) {
      return { ok: false, errorCode: 'NESTED_ROOT' };
    }

    // 可写探针
    try {
      fs.mkdirSync(norm, { recursive: true });
      const probe = path.join(norm, '.vault-probe-' + process.pid);
      fs.writeFileSync(probe, 'ok');
      try { fs.fsyncSync(fs.openSync(probe, 'r+')); } catch (_) {}
      fs.unlinkSync(probe);
    } catch (e) {
      return { ok: false, errorCode: 'NOT_WRITABLE' };
    }
    return { ok: true, root: norm };
  }

  return { readPointer, writePointer, effectiveRoot, validateCandidate };
}

module.exports = { createVaultRootManager, SYSTEM_DIRS };
