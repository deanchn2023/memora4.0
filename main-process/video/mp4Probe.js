'use strict';

/**
 * MP4/MOV 尺寸探测（无 ffprobe 依赖）
 *
 * 在 moov/trak/tkhd 中读取 16.16 定点宽高。生成器通常把 moov
 * 放在文件头或文件尾，因此只读取头尾片段，避免整文件进内存。
 */

const fs = require('fs');

const HEAD_BYTES = 1024 * 1024;
const TAIL_BYTES = 8 * 1024 * 1024;

function readChunks(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const size = stat.size;
    if (!size) return [];
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      return [buf];
    }
    const head = Buffer.alloc(HEAD_BYTES);
    fs.readSync(fd, head, 0, HEAD_BYTES, 0);
    const tail = Buffer.alloc(TAIL_BYTES);
    fs.readSync(fd, tail, 0, TAIL_BYTES, size - TAIL_BYTES);
    return [head, tail];
  } finally {
    fs.closeSync(fd);
  }
}

function sizeFromTkhd(buf, index) {
  const typeIndex = index;
  if (typeIndex < 4 || typeIndex + 8 > buf.length) return null;
  const version = buf[typeIndex + 4];
  if (version !== 0 && version !== 1) return null;
  const widthOffset = typeIndex + (version === 1 ? 92 : 80);
  const heightOffset = widthOffset + 4;
  if (heightOffset + 4 > buf.length) return null;
  const width = Math.round(buf.readUInt32BE(widthOffset) / 65536);
  const height = Math.round(buf.readUInt32BE(heightOffset) / 65536);
  if (width <= 0 || height <= 0 || width > 20000 || height > 20000) return null;
  return { width, height };
}

function scan(buf) {
  let index = buf.indexOf('tkhd');
  while (index >= 0) {
    const found = sizeFromTkhd(buf, index);
    if (found) return found;
    index = buf.indexOf('tkhd', index + 1);
  }
  return null;
}

function probeVideoSize(file) {
  if (!file || !/\.(mp4|m4v|mov|qt)$/i.test(String(file))) return null;
  try {
    for (const buf of readChunks(file)) {
      const found = scan(buf);
      if (found) return found;
    }
  } catch (_) { /* 探测失败不阻断下载 */ }
  return null;
}

module.exports = { probeVideoSize };
