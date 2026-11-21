/**
 * tempSession.js
 * 保险箱解密临时明文隔离区
 *  - 每次运行独立目录 <os.tmpdir()>/memora-vault-<random>，权限 0700
 *  - marker 记录 pid/创建时间，供启动清扫判定
 *  - 解密文件随机名（保留扩展名以兼容系统按扩展名选程序），0600
 *  - 锁定/退出/超时清理；占用中(EBUSY)标记待删，不阻塞
 *  - 启动清扫：删除非本次、超龄的会话目录
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PREFIX = 'memora-vault-';
const STALE_MS = 12 * 60 * 60 * 1000; // 超龄 12 小时

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function createTempSession() {
  const dir = path.join(os.tmpdir(), PREFIX + crypto.randomBytes(8).toString('hex'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (_) {}

  const registered = new Map(); // path -> { entryId, purpose, createdAt }
  const pendingDelete = [];

  fs.writeFileSync(path.join(dir, 'marker'), JSON.stringify({
    pid: process.pid, createdAt: new Date().toISOString(),
  }), { mode: 0o600 });

  function tempFile(ext) {
    const name = crypto.randomBytes(12).toString('hex') + (ext ? path.extname(ext) || (ext.startsWith('.') ? ext : '.' + ext) : '');
    const file = path.join(dir, name);
    return file;
  }

  function register(file, entryId, purpose) {
    registered.set(file, { entryId, purpose, createdAt: Date.now() });
    return file;
  }

  function release(file) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch (e) {
      if (e.code === 'EBUSY' || e.code === 'EPERM') pendingDelete.push(file);
    }
    registered.delete(file);
  }

  function cleanup() {
    for (const file of Array.from(registered.keys())) release(file);
    // 目录仍可能含外部程序产生的旁文件；尝试整体删除
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e; }
    return { released: registered.size, pending: pendingDelete.length };
  }

  return {
    dir, tempFile, register, release, cleanup,
    pendingDelete: () => pendingDelete.slice(),
  };
}

/** 启动清扫：删除非本次活动或超龄的会话目录，回收崩溃/被杀残留明文 */
function cleanupStaleSessions(now = Date.now()) {
  const tmp = os.tmpdir();
  let removed = 0; const failed = [];
  let names;
  try { names = fs.readdirSync(tmp).filter(n => n.startsWith(PREFIX)); } catch (_) { return { removed, failed }; }
  for (const name of names) {
    const dir = path.join(tmp, name);
    let stale = true;
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(dir, 'marker'), 'utf8'));
      const old = now - new Date(marker.createdAt).getTime() > STALE_MS;
      stale = !pidAlive(marker.pid) || old;
    } catch (_) { stale = true; }
    if (!stale) continue;
    try { fs.rmSync(dir, { recursive: true, force: true }); removed++; }
    catch (e) { failed.push(dir); }
  }
  return { removed, failed };
}

module.exports = { createTempSession, cleanupStaleSessions, PREFIX, pidAlive };
