'use strict';

/**
 * 制作素材上传与挂载
 *
 * 云端 Managed Agent 无法访问本地路径，因此制作前必须：
 * 1. 把图片 / 视频 / 音频 / 文档（PDF/Word/PPT/Excel/Markdown/TXT 等）上传到方舟 Files API；
 * 2. 把 Office 文档中的内嵌媒体提取为独立文件一并上传；
 * 3. 创建会话时通过 resources 挂载到 /mnt/session/uploads/materials/。
 *
 * file_id 按「路径 + 大小 + mtime」缓存在 project.source.arkFiles，
 * 重试创建时不会重复上传。任何上传失败都阻止启动，避免静默忽略素材。
 */

const fs = require('fs');
const path = require('path');
const embeddedMedia = require('./embeddedMedia');

const MAX_MOUNTS = 40;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 300 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 200;
const MOUNT_DIR = 'materials';

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function safeId(value, fallback) {
  const text = String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  return text || fallback;
}

/** 沙箱路径使用 ASCII 名称，便于 bash/ffmpeg 直接引用 */
function mountName(index, name, kind) {
  const ext = path.extname(String(name || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
  const stem = path.basename(String(name || ''), path.extname(String(name || '')))
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${String(index + 1).padStart(2, '0')}-${stem || kind || 'material'}${ext}`;
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function statOf(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat : null;
  } catch (_) {
    return null;
  }
}

function needsMount(material) {
  if (!material || !material.path) return false;
  const kind = String(material.kind || '');
  // 所有文档都挂载，保证 Agent 能直接读取 Markdown/TXT/PDF/Office 原始内容
  return kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'document';
}

/** 收集需要挂载的本地文件（原始素材 + Office 内嵌媒体） */
function collectCandidates(project, projectDir, logger) {
  const source = project && project.source && typeof project.source === 'object' ? project.source : {};
  const materials = Array.isArray(source.materials) ? source.materials : [];
  const candidates = [];
  const warnings = [];
  const seen = new Set();

  const add = (item) => {
    const key = path.resolve(item.path);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(item);
  };

  materials.forEach((material, index) => {
    if (!needsMount(material)) return;
    const file = String(material.path);
    add({ name: String(material.name || path.basename(file)), path: file, kind: material.kind, origin: 'material' });
    if (!embeddedMedia.isOfficeArchive(material.name || file)) return;
    const outDir = path.join(projectDir, 'extracted', safeId(material.id, `m${index + 1}`));
    const result = embeddedMedia.extractArchive({ filePath: file, outDir, logger });
    result.warnings.forEach((warning) => {
      warnings.push(`${material.name || path.basename(file)}：${warning}`);
    });
    result.files.forEach((media) => {
      add({
        name: `${material.name || path.basename(file)} / ${media.name}`,
        path: media.file,
        kind: media.kind,
        origin: 'extracted'
      });
    });
  });

  return { candidates, warnings };
}

function readCache(project) {
  const source = project && project.source && typeof project.source === 'object' ? project.source : {};
  const raw = source.arkFiles && typeof source.arkFiles === 'object' ? source.arkFiles : {};
  const cache = {};
  Object.keys(raw).forEach((key) => {
    const item = raw[key];
    if (item && typeof item.fileId === 'string' && item.fileId) {
      cache[key] = { fileId: item.fileId, at: Number(item.at) || 0 };
    }
  });
  return cache;
}

function pruneCache(cache) {
  const keys = Object.keys(cache).sort((a, b) => (cache[b].at || 0) - (cache[a].at || 0));
  const next = {};
  keys.slice(0, MAX_CACHE_ENTRIES).forEach((key) => { next[key] = cache[key]; });
  return next;
}

function persistCache(store, project, cache, logger) {
  try {
    const latest = store.get(project.id) || project;
    const source = Object.assign({}, latest.source || {}, { arkFiles: pruneCache(cache) });
    store.update({ id: project.id, patch: { source } });
    project.source = source;
  } catch (e) {
    if (logger && logger.error) logger.error('[VideoMounts] 保存上传缓存失败:', e && e.message);
  }
}

/**
 * 上传并生成会话挂载资源。
 * @returns {Promise<{ok:true,resources:Array,mounts:Array,warnings:Array}|{ok:false,error:object}>}
 */
async function prepare({ ark, store, project, logger } = {}) {
  if (!project || !project.id) return fail('INVALID_ID', '项目 ID 非法');
  const log = logger && typeof logger.error === 'function' ? logger : console;
  let projectDir;
  try {
    projectDir = store.getProjectDir(project.id);
  } catch (_) {
    return fail('FILE_ERROR', '项目目录不可用');
  }

  const { candidates, warnings } = collectCandidates(project, projectDir, log);
  if (!candidates.length) {
    return { ok: true, resources: [], mounts: [], warnings };
  }
  if (!ark || typeof ark.uploadFile !== 'function') {
    return fail('UPLOAD_UNAVAILABLE', '当前客户端不支持上传参考文件');
  }

  const cache = readCache(project);
  const resources = [];
  const mounts = [];
  let total = 0;
  let changed = false;

  for (let index = 0; index < candidates.length && mounts.length < MAX_MOUNTS; index += 1) {
    const candidate = candidates[index];
    const stat = statOf(candidate.path);
    if (!stat) {
      warnings.push(`参考文件不存在，已跳过：${candidate.name}`);
      continue;
    }
    if (stat.size > MAX_UPLOAD_BYTES) {
      warnings.push(`参考文件过大（${formatSize(stat.size)}），未挂载：${candidate.name}`);
      continue;
    }
    if (total + stat.size > MAX_TOTAL_BYTES) {
      warnings.push(`参考文件总量超过 ${formatSize(MAX_TOTAL_BYTES)}，其余未挂载`);
      break;
    }

    const mountPath = `${MOUNT_DIR}/${mountName(index, candidate.name, candidate.kind)}`;
    const cacheKey = `${path.resolve(candidate.path)}|${stat.size}|${Math.round(stat.mtimeMs)}`;
    let fileId = cache[cacheKey] && cache[cacheKey].fileId;
    if (!fileId) {
      let uploaded;
      try {
        uploaded = await ark.uploadFile(candidate.path, { filename: path.basename(mountPath) });
      } catch (e) {
        uploaded = { ok: false, error: { message: (e && e.message) || '上传失败' } };
      }
      if (!uploaded || !uploaded.ok || !uploaded.fileId) {
        persistCache(store, project, cache, log);
        const reason = (uploaded && uploaded.error && uploaded.error.message) || '参考文件上传失败';
        return fail('MATERIAL_UPLOAD_FAILED', `${reason}：${candidate.name}`);
      }
      fileId = uploaded.fileId;
      cache[cacheKey] = { fileId, at: Date.now() };
      changed = true;
    }

    resources.push({ type: 'file', file_id: fileId, mount_path: mountPath });
    mounts.push({
      name: candidate.name,
      kind: candidate.kind,
      origin: candidate.origin,
      bytes: stat.size,
      mountPath: `/mnt/session/uploads/${mountPath}`
    });
    total += stat.size;
  }

  if (candidates.length > MAX_MOUNTS) {
    warnings.push(`素材超过 ${MAX_MOUNTS} 个，其余未挂载`);
  }
  if (changed) persistCache(store, project, cache, log);
  return { ok: true, resources, mounts, warnings };
}

module.exports = { prepare, collectCandidates, MAX_MOUNTS, MAX_UPLOAD_BYTES, MAX_TOTAL_BYTES };
