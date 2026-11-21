/**
 * atomicFs.js
 * 统一原子写工具（保险箱所有落盘写入使用）
 *  1. 同目录写随机临时文件（可选 0600）
 *  2. fsync 文件内容
 *  3. rename 为目标名（同设备原子）
 *  4. 尽力 fsync 父目录
 * 跨设备 EXDEV：copy(fsync) → 校验 → unlink 源
 * 读取侧：维护上一版 <target>.bak 以便坏索引回退。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function fsyncFile(fd) {
  try { fs.fsyncSync(fd); } catch (_) { /* 某些平台/文件系统不支持 */ }
}

function fsyncDir(dir) {
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (_) { /* windows/不支持则忽略 */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
}

/**
 * 原子写 Buffer/string 到 target
 * @param {string} target 目标绝对路径
 * @param {Buffer|string} data
 * @param {{mode?:number, keepBak?:boolean}} opts
 */
function writeAtomic(target, data, opts = {}) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  const tmp = path.join(dir, '.aw-' + crypto.randomBytes(6).toString('hex') + '.tmp');
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', opts.mode || 0o600);
    fs.writeFileSync(fd, buf, { length: buf.length });
    fsyncFile(fd);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
  if (opts.keepBak && fs.existsSync(target)) {
    const bak = target + '.bak';
    try { fs.copyFileSync(target, bak); } catch (_) {}
  }
  fs.renameSync(tmp, target);
  fsyncDir(dir);
}

/**
 * 跨设备安全移动：同设备 rename；EXDEV 时 copy→fsync→（可选校验）→unlink
 * @param {{verify?:(src,dst)=>boolean}} opts
 */
function moveAtomic(src, dst, opts = {}) {
  const dir = path.dirname(dst);
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.renameSync(src, dst);
    fsyncDir(dir);
    return;
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
  }
  copyAtomic(src, dst);
  if (typeof opts.verify === 'function') {
    if (!opts.verify(src, dst)) {
      try { fs.unlinkSync(dst); } catch (_) {}
      throw Object.assign(new Error('MOVE_VERIFY_FAILED'), { code: 'MOVE_VERIFY_FAILED' });
    }
  }
  fs.unlinkSync(src);
  fsyncDir(path.dirname(src));
}

function copyAtomic(src, dst) {
  const dir = path.dirname(dst);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = dst + '.copying-' + crypto.randomBytes(4).toString('hex');
  const BUF = 1024 * 1024;
  let inFd, outFd;
  try {
    inFd = fs.openSync(src, 'r');
    outFd = fs.openSync(tmp, 'w', 0o600);
    const buf = Buffer.allocUnsafe(BUF);
    let n;
    while ((n = fs.readSync(inFd, buf, 0, BUF, null)) > 0) {
      fs.writeSync(outFd, buf, 0, n);
    }
    fsyncFile(outFd);
  } finally {
    if (inFd !== undefined) try { fs.closeSync(inFd); } catch (_) {}
    if (outFd !== undefined) try { fs.closeSync(outFd); } catch (_) {}
  }
  fs.renameSync(tmp, dst);
  fsyncDir(dir);
}

/** 读取并解析 JSON；损坏时尝试 <file>.bak；都失败抛错 */
function readJsonOrBak(file) {
  function parse(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  try {
    return parse(file);
  } catch (e) {
    if (fs.existsSync(file + '.bak')) return parse(file + '.bak');
    throw e;
  }
}

module.exports = { writeAtomic, moveAtomic, copyAtomic, readJsonOrBak, fsyncDir };
