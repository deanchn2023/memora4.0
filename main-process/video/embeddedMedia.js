'use strict';

/**
 * Office 文档内嵌媒体提取
 *
 * PPTX / DOCX / XLSX 本质是 zip，视频、图片、音频位于 ppt|word|xl 下的 media 目录。
 * 提取到项目目录后，作为独立素材上传并挂载给云端 Agent，
 * 避免 Agent 只看到 PPT 文字而忽略其中的视频画面。
 */

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const OFFICE_ZIP_EXT = new Set(['.pptx', '.pptm', '.ppsx', '.docx', '.docm', '.xlsx', '.xlsm']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.svg']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus']);

const MAX_MEDIA_FILES = 40;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 300 * 1024 * 1024;
const MANIFEST = 'manifest.json';

function extOf(name) {
  return path.extname(String(name || '')).toLowerCase();
}

function isOfficeArchive(name) {
  return OFFICE_ZIP_EXT.has(extOf(name));
}

function mediaKindOf(name) {
  const ext = extOf(name);
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  return '';
}

function safeBase(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/'))
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim();
  return (base || 'media').slice(0, 120);
}

function readManifest(dir, source) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
    if (!raw || !raw.source || !Array.isArray(raw.files)) return null;
    if (Number(raw.source.size) !== source.size || Number(raw.source.mtimeMs) !== Math.round(source.mtimeMs)) {
      return null;
    }
    for (const item of raw.files) {
      if (!item || !item.file) return null;
      const stat = fs.statSync(item.file);
      if (!stat.isFile()) return null;
    }
    return raw.files;
  } catch (_) {
    return null;
  }
}

/**
 * 提取一个 Office 文件中的媒体。
 * @returns {{files:Array<{file:string,name:string,kind:string,bytes:number,entry:string}>, warnings:string[], reused:boolean}}
 */
function extractArchive({ filePath, outDir, logger } = {}) {
  const log = logger && typeof logger.error === 'function' ? logger : console;
  const warnings = [];
  let source;
  try {
    source = fs.statSync(filePath);
  } catch (_) {
    return { files: [], warnings: ['素材文件不存在'], reused: false };
  }
  if (!source.isFile()) return { files: [], warnings: ['素材不是文件'], reused: false };

  const cached = readManifest(outDir, source);
  if (cached) return { files: cached, warnings, reused: true };

  let zip;
  try {
    zip = new AdmZip(filePath);
  } catch (e) {
    log.error('[VideoEmbeddedMedia] 读取 Office 文件失败:', e && e.message);
    return { files: [], warnings: ['无法读取 Office 文件，可能不是有效的压缩结构'], reused: false };
  }

  try {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
  } catch (e) {
    log.error('[VideoEmbeddedMedia] 创建提取目录失败:', e && e.message);
    return { files: [], warnings: ['无法创建媒体提取目录'], reused: false };
  }

  const files = [];
  let total = 0;
  for (const entry of zip.getEntries()) {
    if (!entry || entry.isDirectory) continue;
    const entryName = String(entry.entryName || '');
    if (!/(^|\/)(ppt|word|xl)\/media\//i.test(entryName)) continue;
    const kind = mediaKindOf(entryName);
    if (!kind) continue;
    if (files.length >= MAX_MEDIA_FILES) {
      warnings.push(`内嵌媒体超过 ${MAX_MEDIA_FILES} 个，其余已省略`);
      break;
    }
    const bytes = Number(entry.header && entry.header.size) || 0;
    if (bytes > MAX_MEDIA_BYTES) {
      warnings.push(`内嵌媒体过大已跳过：${safeBase(entryName)}`);
      continue;
    }
    if (total + bytes > MAX_TOTAL_BYTES) {
      warnings.push('内嵌媒体总量超过上限，其余已省略');
      break;
    }
    const name = `${String(files.length + 1).padStart(2, '0')}-${safeBase(entryName)}`;
    const file = path.join(outDir, name);
    try {
      const data = entry.getData();
      fs.writeFileSync(file, data);
      total += data.length;
      files.push({ file, name, kind, bytes: data.length, entry: entryName });
    } catch (e) {
      log.error('[VideoEmbeddedMedia] 写入媒体失败:', e && e.message);
      warnings.push(`内嵌媒体提取失败：${safeBase(entryName)}`);
    }
  }

  try {
    fs.writeFileSync(path.join(outDir, MANIFEST), JSON.stringify({
      source: { path: filePath, size: source.size, mtimeMs: Math.round(source.mtimeMs) },
      files
    }, null, 2));
  } catch (_) { /* 缓存失败不影响本次使用 */ }

  return { files, warnings, reused: false };
}

module.exports = {
  extractArchive,
  isOfficeArchive,
  mediaKindOf,
  MAX_MEDIA_FILES,
  MAX_MEDIA_BYTES,
  MAX_TOTAL_BYTES
};
