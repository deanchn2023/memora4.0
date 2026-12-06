'use strict';

/**
 * 视频结果下载（无需鉴权）
 *
 * - 仅允许 https；
 * - 请求不携带 Authorization；
 * - 先写 <file>.part，完成后 rename，失败清理临时文件；
 * - 文件名只保留 basename 并清洗非法字符，防止路径穿越。
 */

const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const MAX_STEM = 80;
const MAX_EXT = 12;

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function safeName(input, url) {
  let name = typeof input === 'string' ? input.trim() : '';
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (_) {
      name = '';
    }
  }
  name = String(name || 'video.mp4').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  name = path.basename(name).replace(/^\.+/, '').trim();
  if (!name || name === '.' || name === '..') return 'video.mp4';

  const ext = path.extname(name);
  const stem = path.basename(name, ext).replace(/^\.+/, '').slice(0, MAX_STEM) || 'video';
  const suffix = ext && ext.length <= MAX_EXT && /^\.[a-zA-Z0-9]+$/.test(ext) ? ext : '.mp4';
  return `${stem}${suffix}`;
}

function contentTypeOf(response) {
  try {
    if (response && response.headers && typeof response.headers.get === 'function') {
      return String(response.headers.get('content-type') || '').split(';')[0].trim();
    }
  } catch (_) { /* ignore */ }
  return '';
}

function nodeStreamOf(body) {
  if (body && typeof body.pipe === 'function') return body;
  return Readable.fromWeb(body);
}

async function downloadToFile(url, destDir, { filename } = {}) {
  if (typeof url !== 'string' || !url.trim()) return fail('INVALID_URL', '下载链接不能为空');
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch (_) {
    return fail('INVALID_URL', '下载链接不合法');
  }
  if (parsed.protocol !== 'https:') return fail('INVALID_URL', '仅支持 https 下载链接');

  const dir = typeof destDir === 'string' ? destDir.trim() : '';
  if (!dir) return fail('INVALID_DEST', '下载目录不可用');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {
    return fail('FILE_ERROR', '无法创建下载目录');
  }

  const name = safeName(filename, url);
  const file = path.join(dir, name);
  const part = `${file}.part`;

  let response;
  try {
    response = await fetch(url.trim(), { method: 'GET', redirect: 'follow' });
  } catch (_) {
    return fail('NETWORK', '视频下载失败，请检查网络连接');
  }
  if (!response || !response.ok) {
    return fail('HTTP_ERROR', `视频下载失败（HTTP ${(response && response.status) || 0}）`);
  }
  if (!response.body) return fail('DOWNLOAD_FAILED', '视频下载失败，请稍后重试');

  let size = 0;
  try {
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length;
        callback(null, chunk);
      }
    });
    await pipeline(nodeStreamOf(response.body), counter, fs.createWriteStream(part));
    fs.renameSync(part, file);
  } catch (_) {
    try { fs.unlinkSync(part); } catch (_) { /* ignore */ }
    return fail('DOWNLOAD_FAILED', '视频下载失败，请稍后重试');
  }

  return { ok: true, file, size, contentType: contentTypeOf(response) };
}

module.exports = { downloadToFile };
