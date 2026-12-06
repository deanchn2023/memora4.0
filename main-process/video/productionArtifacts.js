'use strict';

/**
 * 会话中间产物同步（Ark Files API）
 *
 * - 按会话拉取已注册产物，仅处理 status=active 的文件；
 * - 图片/视频/文档等统一下载到 project/artifacts，供制作页实时展示；
 * - download_url 是临时签名地址，只在内存中使用，绝不落盘；
 * - 每次轮询最多下载 2 个新文件，避免阻塞进度轮询。
 */

const path = require('path');

const MAX_ARTIFACTS = 40;
const MAX_DOWNLOADS_PER_SYNC = 2;
const MAX_ARTIFACT_BYTES = 200 * 1024 * 1024;
const MAX_ATTEMPTS = 3;

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'text/plain': '.txt',
  'text/markdown': '.md'
};

function toIso(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  const ms = n < 1e12 ? n * 1000 : n;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function artifactFilename(file, mime) {
  const raw = path.basename(String(file && file.filename || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  const ext = path.extname(raw);
  const stem = (ext ? raw.slice(0, -ext.length) : raw).replace(/^\.+/, '').slice(0, 60) || 'artifact';
  const suffix = ext && ext.length <= 12 ? ext : (EXT_BY_MIME[mime] || '.bin');
  const id = String((file && file.id) || '');
  return `${stem}-${id.slice(-8)}${suffix}`;
}

function createArtifactSync({ ark, store, downloader, nowIso, logger } = {}) {
  const log = logger && typeof logger.error === 'function' ? logger : console;

  return async function syncArtifacts(project) {
    const session = project && project.session;
    if (!session || !session.id) return null;
    if (!ark || typeof ark.listFiles !== 'function') return null;
    let listed;
    try {
      listed = await ark.listFiles(session.id);
    } catch (e) {
      log.error('[VideoArtifacts] 查询产物失败:', e && e.message);
      return null;
    }
    if (!listed || !listed.ok) return null;

    const existing = Array.isArray(project.artifacts)
      ? project.artifacts.map((item) => Object.assign({}, item))
      : [];
    const byId = new Map(existing.map((item) => [String(item.id), item]));
    let downloads = 0;
    let changed = false;
    let dir = '';

    for (const file of listed.files) {
      if (!file || !file.id) continue;
      if (String(file.status || 'active') !== 'active') continue;
      const id = String(file.id);
      const prev = byId.get(id);
      if (prev && prev.file) continue;
      if (prev && Number(prev.attempts) >= MAX_ATTEMPTS) continue;
      if (!prev && existing.length >= MAX_ARTIFACTS) continue;

      const mime = String(file.mime_type || '');
      const bytes = Number(file.bytes) || 0;
      let entry = prev;
      if (!entry) {
        entry = {
          id,
          filename: String(file.filename || id).slice(0, 200),
          mimeType: mime,
          bytes,
          createdAt: toIso(file.created_at),
          file: '',
          size: 0,
          skipped: '',
          attempts: 0,
          error: ''
        };
        existing.push(entry);
        byId.set(id, entry);
        changed = true;
      }
      if (!file.download_url || bytes > MAX_ARTIFACT_BYTES) {
        if (entry.skipped !== (file.download_url ? 'too_large' : 'no_url')) {
          entry.skipped = file.download_url ? 'too_large' : 'no_url';
          changed = true;
        }
        entry.attempts = MAX_ATTEMPTS;
        continue;
      }
      if (downloads >= MAX_DOWNLOADS_PER_SYNC) continue;
      downloads += 1;
      if (!dir) {
        try {
          dir = path.join(store.getProjectDir(project.id), 'artifacts');
        } catch (_) {
          dir = '';
        }
      }
      if (!dir) {
        entry.error = 'FILE_ERROR';
        entry.attempts = MAX_ATTEMPTS;
        changed = true;
        continue;
      }
      entry.attempts = Number(entry.attempts || 0) + 1;
      let result;
      try {
        result = await downloader.downloadToFile(file.download_url, dir, {
          filename: artifactFilename(file, mime)
        });
      } catch (e) {
        result = { ok: false, error: { message: e && e.message } };
      }
      if (result && result.ok) {
        entry.file = result.file;
        entry.size = Number(result.size) || bytes;
        entry.error = '';
        entry.downloadedAt = nowIso();
      } else {
        entry.error = String((result && result.error && result.error.message) || 'DOWNLOAD_FAILED');
      }
      changed = true;
    }

    return changed ? existing : null;
  };
}

module.exports = { createArtifactSync, MAX_ARTIFACTS, MAX_ARTIFACT_BYTES };
