/**
 * vaultContainer.js
 * 流式 AES-256-GCM 二进制容器（.mvl）——大文件不整载内存
 *
 * 定长头 36 字节，tag 前置：
 *   0  magic "MVLT"(4) | 4 ver(1) | 5 flags(1) | 6 ivLen(1)=12 |
 *   7 tagLen(1)=16 | 8 iv(12) | 20 tag(16) | 36 ciphertext...
 * AAD = 头前 20 字节(magic..iv) + entryId + metaVersion（防容器搬运到其它条目）。
 * 单遍读取并 tee 计算 SHA-256。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const stream = require('stream');

const ALGO = 'aes-256-gcm';
const MAGIC = Buffer.from('MVLT', 'ascii');
const VERSION = 0x01;
const IV_LEN = 12;
const TAG_LEN = 16;
const PREFIX_LEN = 20;
const HEADER_LEN = 36;

/** 异步 PBKDF2 派生（不阻塞主进程事件循环） */
function deriveKEKAsync(password, salt, iterations = 310000) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(String(password), salt, iterations, 32, 'sha512', (err, key) =>
      err ? reject(err) : resolve(key));
  });
}

function buildPrefix(iv) {
  const b = Buffer.alloc(PREFIX_LEN);
  MAGIC.copy(b, 0);
  b[4] = VERSION;
  b[5] = 0;
  b[6] = IV_LEN;
  b[7] = TAG_LEN;
  iv.copy(b, 8);
  return b;
}

function aadFor(prefix, entryId, metaVersion) {
  return Buffer.concat([prefix, Buffer.from(String(entryId), 'utf8'), Buffer.from(String(metaVersion), 'utf8')]);
}

/** 通过流的同时更新哈希（单遍 tee） */
function shaTap(hash) {
  return new stream.Transform({
    transform(chunk, enc, cb) { hash.update(chunk); cb(null, chunk); },
  });
}

/**
 * 流式加密文件到容器
 * @param {(bytes:number,total:number)=>void} [onProgress] 进度回调（内部按 ~200ms 节流）
 * @returns {Promise<{plainSha256:string,size:number}>}
 */
async function sealFile({ cmk, entryId, metaVersion = 1, sourcePath, targetPath, onProgress = null }) {
  const iv = crypto.randomBytes(IV_LEN);
  const prefix = buildPrefix(iv);
  const cipher = crypto.createCipheriv(ALGO, cmk, iv);
  cipher.setAAD(aadFor(prefix, entryId, metaVersion));

  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.seal-' + crypto.randomBytes(6).toString('hex'));
  const outFd = fs.openSync(tmp, 'w', 0o600);
  // 占位头（tag 先写 0，final 后按偏移补写）
  fs.writeSync(outFd, Buffer.concat([prefix, Buffer.alloc(TAG_LEN)]), 0, HEADER_LEN, 0);

  const plainHash = crypto.createHash('sha256');
  const input = fs.createReadStream(sourcePath);
  const output = fs.createWriteStream(tmp, { fd: outFd, start: HEADER_LEN, flags: 'w' });

  let totalBytes = 0;
  try { totalBytes = fs.statSync(sourcePath).size; } catch (_) {}
  let size = 0;
  let lastEmit = 0;
  const emit = (force) => {
    if (typeof onProgress !== 'function') return;
    const now = Date.now();
    if (!force && now - lastEmit < 200) return;
    lastEmit = now;
    try { onProgress(size, totalBytes); } catch (_) {}
  };
  const counter = new stream.Transform({
    transform(chunk, enc, cb) { size += chunk.length; emit(false); cb(null, chunk); },
  });

  try {
    await stream.promises.pipeline(input, shaTap(plainHash), counter, cipher, output);
    emit(true);
    const tag = cipher.getAuthTag();
    // 重新打开以补写 tag（output 已接管 fd 并关闭）
    const tagFd = fs.openSync(tmp, 'r+');
    try {
      fs.writeSync(tagFd, tag, 0, TAG_LEN, PREFIX_LEN);
      try { fs.fsyncSync(tagFd); } catch (_) {}
    } finally { try { fs.closeSync(tagFd); } catch (_) {} }
  } catch (e) {
    try { fs.closeSync(outFd); } catch (_) {}
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
  fs.renameSync(tmp, targetPath);
  return { plainSha256: plainHash.digest('hex'), size };
}

/** 解析 36B 头；非法返回错误码 */
function parseHeader(buf) {
  if (buf.length < HEADER_LEN) return { errorCode: 'CORRUPT_CONTAINER' };
  if (!buf.slice(0, 4).equals(MAGIC)) return { errorCode: 'CORRUPT_CONTAINER' };
  if (buf[4] !== VERSION) return { errorCode: 'UNSUPPORTED_VERSION' };
  if (buf[6] !== IV_LEN || buf[7] !== TAG_LEN) return { errorCode: 'CORRUPT_CONTAINER' };
  return { iv: buf.slice(8, 20), tag: buf.slice(20, 36) };
}

/**
 * 流式解密容器到 outPath（outPath 不得已存在，避免覆盖；调用方应先写临时位置）
 * @returns {Promise<{plainSha256:string,size:number}>}
 */
async function openFile({ cmk, entryId, metaVersion = 1, containerPath, outPath }) {
  if (fs.existsSync(outPath)) {
    throw Object.assign(new Error('OUTPUT_EXISTS'), { code: 'OUTPUT_EXISTS' });
  }

  const fd = fs.openSync(containerPath, 'r');
  let prefix, iv, tag;
  try {
    const hb = Buffer.alloc(HEADER_LEN);
    const n = fs.readSync(fd, hb, 0, HEADER_LEN, 0);
    const header = parseHeader(n < HEADER_LEN ? hb.slice(0, n) : hb);
    if (header.errorCode) throw Object.assign(new Error(header.errorCode), { code: header.errorCode });
    prefix = hb.slice(0, PREFIX_LEN);
    iv = header.iv;
    tag = header.tag;
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }

  const decipher = crypto.createDecipheriv(ALGO, cmk, iv);
  decipher.setAAD(aadFor(prefix, entryId, metaVersion));
  decipher.setAuthTag(tag);

  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  const plainHash = crypto.createHash('sha256');
  // 从第 36 字节开始为密文
  const input = fs.createReadStream(containerPath, { start: HEADER_LEN });
  const output = fs.createWriteStream(outPath, { mode: 0o600 });

  let size = 0;
  const counter = new stream.Transform({
    transform(chunk, enc, cb) { size += chunk.length; cb(null, chunk); },
  });

  try {
    await stream.promises.pipeline(input, decipher, shaTap(plainHash), counter, output);
  } catch (e) {
    try { fs.unlinkSync(outPath); } catch (_) {}
    if (e && /Unsupported state|auth|authTag/i.test(e.message)) {
      throw Object.assign(new Error('CORRUPT_CONTAINER'), { code: 'CORRUPT_CONTAINER' });
    }
    throw e;
  }
  return { plainSha256: plainHash.digest('hex'), size };
}

module.exports = {
  ALGO, MAGIC, VERSION, HEADER_LEN, PREFIX_LEN, IV_LEN, TAG_LEN,
  deriveKEKAsync, buildPrefix, aadFor, parseHeader, sealFile, openFile,
};
