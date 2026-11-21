/**
 * vaultLogStore.js
 * 加密访问日志：append-only 独立帧（.mlf）
 *
 * 帧布局（读取时逐帧解析）：
 *   0  magic "MLF0"(4) | 4 ver(1)=1 | 5 ivLen(1)=12 | 6 tagLen(1)=16 |
 *   7 reserved(1) | 8 payloadLen uint32BE(4) | 12 iv(12) |
 *   24 ciphertext(N) | 24+N tag(16)
 * 每帧独立 IV/tag（GCM 不可追加，故逐帧封装）。
 * 锁定态（无 CMK）生命周期事件 → 内存环形缓冲，解锁后统一封帧（设计 C）。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ALGO = 'aes-256-gcm';
const MAGIC = Buffer.from('MLF0', 'ascii');
const VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;
const FRAME_HEAD = 24;
const MAX_BUFFERED = 200;

function encodeFrame(cmk, obj) {
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, cmk, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const head = Buffer.alloc(FRAME_HEAD);
  MAGIC.copy(head, 0);
  head[4] = VERSION;
  head[5] = IV_LEN;
  head[6] = TAG_LEN;
  head[7] = 0;
  head.writeUInt32BE(plaintext.length, 8);
  iv.copy(head, 12);
  return Buffer.concat([head, ciphertext, tag]);
}

function createVaultLogStore(rootDir, { maxFramesPerSegment = 1000, maxKeep = 1000 } = {}) {
  let cmk = null;
  let lifecycleBuffer = [];

  function logsDir() { return path.join(rootDir, 'logs'); }

  function listSegments() {
    const dir = logsDir();
    try {
      return fs.readdirSync(dir).filter(f => /^logs-\d+\.mlf$/.test(f)).sort();
    } catch (_) { return []; }
  }

  function countSegment(file) {
    // 顺序走帧计数（不做解密）
    const buf = fs.readFileSync(file);
    let off = 0, count = 0;
    while (off + FRAME_HEAD < buf.length) {
      const n = buf.readUInt32BE(off + 8);
      off += FRAME_HEAD + n + TAG_LEN;
      count++;
    }
    return count;
  }

  function activeSegment(forWrite) {
    const dir = logsDir();
    let segs = listSegments();
    let file = segs.length ? segs[segs.length - 1] : 'logs-000001.mlf';
    if (forWrite && fs.existsSync(path.join(dir, file)) && countSegment(path.join(dir, file)) >= maxFramesPerSegment) {
      const num = parseInt(file.match(/(\d+)/)[1], 10) + 1;
      file = 'logs-' + String(num).padStart(6, '0') + '.mlf';
    }
    return path.join(dir, file);
  }

  /** 无 CMK 时缓存生命周期事件（锁定/解锁失败等） */
  function bufferLifecycle(obj) {
    lifecycleBuffer.push(obj);
    if (lifecycleBuffer.length > MAX_BUFFERED) lifecycleBuffer.shift();
  }

  const store = {
    setKey(key) { cmk = key; },
    hasKey() { return !!cmk; },

    /** 追加一条日志（解锁期）；无 CMK 时转入内存缓冲 */
    append(obj, nowIso) {
      const entry = Object.assign({ at: nowIso || new Date().toISOString() }, obj);
      if (!cmk) { bufferLifecycle(entry); return; }
      const file = activeSegment(true);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, encodeFrame(cmk, entry), { mode: 0o600 });
    },

    /** 解锁成功后把锁定段缓冲事件统一封帧 */
    flushBuffer() {
      if (!cmk || !lifecycleBuffer.length) return 0;
      const items = lifecycleBuffer; lifecycleBuffer = [];
      const file = activeSegment(true);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const frames = Buffer.concat(items.map(e => encodeFrame(cmk, e)));
      fs.appendFileSync(file, frames, { mode: 0o600 });
      return items.length;
    },

    bufferedCount() { return lifecycleBuffer.length; },

    /** 顺序解帧；损坏帧跳过并计数 */
    readAll() {
      if (!cmk) return { logs: [], corrupt: 0, locked: true };
      const out = []; let corrupt = 0;
      for (const seg of listSegments()) {
        const buf = fs.readFileSync(path.join(logsDir(), seg));
        let off = 0;
        while (off + FRAME_HEAD <= buf.length) {
          if (!buf.slice(off, off + 4).equals(MAGIC)) break;
          const n = buf.readUInt32BE(off + 8);
          const iv = buf.slice(off + 12, off + 24);
          const ciphertext = buf.slice(off + 24, off + 24 + n);
          const tag = buf.slice(off + 24 + n, off + 24 + n + TAG_LEN);
          const frameEnd = off + FRAME_HEAD + n + TAG_LEN;
          if (frameEnd > buf.length) break;
          try {
            const d = crypto.createDecipheriv(ALGO, cmk, iv);
            d.setAuthTag(tag);
            const plain = Buffer.concat([d.update(ciphertext), d.final()]);
            out.push(JSON.parse(plain.toString('utf8')));
          } catch (_) { corrupt++; }
          off = frameEnd;
        }
      }
      return { logs: out, corrupt, locked: false };
    },

    /** 裁剪到最近 maxKeep 条（仅解锁期维护） */
    compact() {
      if (!cmk) return 0;
      const { logs } = this.readAll();
      const kept = logs.slice(-maxKeep);
      const dir = logsDir();
      for (const seg of listSegments()) { try { fs.unlinkSync(path.join(dir, seg)); } catch (_) {} }
      if (!kept.length) return 0;
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'logs-000001.mlf'), Buffer.concat(kept.map(e => encodeFrame(cmk, e))), { mode: 0o600 });
      return logs.length - kept.length;
    },
  };

  return store;
}

module.exports = { createVaultLogStore, encodeFrame, MAGIC, FRAME_HEAD };
