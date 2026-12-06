'use strict';

/**
 * 制作任务状态流转（进度视图 / 结果下载 / 失败与超时）
 *
 * 由 production.js 注入 store、下载器、广播与定时器能力；
 * 本模块只读写项目状态，不创建会话、不发起轮询。
 */

const path = require('path');
const { probeVideoSize } = require('./mp4Probe');

function createProductionState({
  store,
  downloader,
  emit,
  clearTimer,
  schedule,
  backoff,
  pollMs,
  attentionDelayMs,
  maxWait,
  nowIso,
  clock,
  logger
}) {
  function save(id, patch) {
    try {
      return store.update({ id, patch });
    } catch (e) {
      logger.error('[VideoProduction] 保存项目失败:', e && e.message);
      return null;
    }
  }

  /** 广播给渲染层的精简任务信息，禁止包含 brief / materials / Key */
  function publicJob(project) {
    const session = project.session && typeof project.session === 'object' ? project.session : {};
    const result = project.result && typeof project.result === 'object' ? project.result : {};
    const messages = (Array.isArray(project.messages) ? project.messages : []).slice(-20);
    const activities = (Array.isArray(project.activities) ? project.activities : []).slice(-30).map((item) => ({
      id: String(item && item.id || ''),
      name: String(item && item.name || '').slice(0, 40),
      status: String(item && item.status || ''),
      startedAt: String(item && item.startedAt || ''),
      endedAt: String(item && item.endedAt || '')
    }));
    const artifacts = (Array.isArray(project.artifacts) ? project.artifacts : []).map((item) => ({
      id: String(item && item.id || ''),
      filename: String(item && item.filename || '').slice(0, 200),
      mimeType: String(item && item.mimeType || ''),
      bytes: Number(item && item.bytes) || 0,
      createdAt: String(item && item.createdAt || ''),
      file: String(item && item.file || ''),
      size: Number(item && item.size) || 0,
      skipped: String(item && item.skipped || ''),
      error: String(item && item.error || '')
    }));
    return {
      id: project.id,
      title: String(project.title || ''),
      status: String(project.status || 'draft'),
      step: Number(project.step) || 1,
      session: {
        id: String(session.id || ''),
        status: String(session.status || ''),
        lastCheckedAt: String(session.lastCheckedAt || '')
      },
      messages: messages.map((item) => ({
        id: String(item && item.id || ''),
        type: String(item && item.type || ''),
        text: String(item && item.text || '').slice(0, 300),
        processedAt: String(item && item.processedAt || '')
      })),
      activities,
      artifacts,
      result: result.url ? {
        url: String(result.url),
        foundAt: String(result.foundAt || ''),
        downloadError: String(result.downloadError || '')
      } : null,
      outputsCount: Array.isArray(project.outputs) ? project.outputs.length : 0,
      error: session.error || null
    };
  }

  function extensionOf(url) {
    try {
      const ext = path.extname(new URL(url).pathname).toLowerCase();
      if (/^\.[a-z0-9]{1,8}$/.test(ext)) return ext;
    } catch (_) { /* ignore */ }
    return '.mp4';
  }

  async function saveOutput(project, url) {
    if (!downloader || typeof downloader.downloadToFile !== 'function') {
      return { ok: false, error: { code: 'DOWNLOAD_UNAVAILABLE', message: '下载器不可用' } };
    }
    const outputs = Array.isArray(project.outputs) ? project.outputs.slice() : [];
    const version = outputs.reduce((max, item) => Math.max(max, Number(item && item.version) || 0), 0) + 1;
    const filename = `video-v${version}${extensionOf(url)}`;
    let dir;
    try {
      dir = path.join(store.getProjectDir(project.id), 'outputs');
    } catch (_) {
      return { ok: false, error: { code: 'FILE_ERROR', message: '下载目录不可用' } };
    }
    let result;
    try {
      result = await downloader.downloadToFile(url, dir, { filename });
    } catch (e) {
      return { ok: false, error: { code: 'DOWNLOAD_FAILED', message: '视频下载失败，请稍后重试' } };
    }
    if (!result || !result.ok) {
      return { ok: false, error: (result && result.error) || { code: 'DOWNLOAD_FAILED', message: '视频下载失败' } };
    }
    const entry = {
      file: String(result.file || path.join(dir, filename)),
      url,
      size: Number(result.size) || 0,
      downloadedAt: nowIso(),
      version,
      contentType: String(result.contentType || '')
    };
    const probe = probeVideoSize(entry.file);
    if (probe) {
      entry.width = probe.width;
      entry.height = probe.height;
      const expectedWidth = Math.round(Number(project.options && project.options.width) || 0);
      const expectedHeight = Math.round(Number(project.options && project.options.height) || 0);
      if (expectedWidth && expectedHeight && (probe.width !== expectedWidth || probe.height !== expectedHeight)) {
        entry.expectedWidth = expectedWidth;
        entry.expectedHeight = expectedHeight;
        entry.specWarning = `实际 ${probe.width}×${probe.height}，与设定 ${expectedWidth}×${expectedHeight} 不一致`;
      }
    }
    outputs.push(entry);
    return { ok: true, entry, outputs };
  }

  function failJob(project, code, message, extra = {}) {
    const session = {
      ...project.session,
      status: 'failed',
      tracking: false,
      lastCheckedAt: nowIso(),
      error: {
        code,
        message,
        sessionId: extra.sessionId || (project.session && project.session.id) || '',
        requestId: extra.requestId || '',
        at: nowIso()
      }
    };
    const updated = save(project.id, { status: 'failed', session }) || project;
    try { store.appendDecision(project.id, { action: '制作失败', detail: message }); } catch (_) { /* ignore */ }
    emit(updated);
    clearTimer(project.id);
    backoff.delete(project.id);
  }

  function timeoutJob(project) {
    const session = {
      ...project.session,
      status: 'timeout',
      tracking: false,
      lastCheckedAt: nowIso(),
      error: {
        code: 'TIMEOUT',
        message: '制作等待超过 60 分钟，已停止自动轮询',
        sessionId: (project.session && project.session.id) || '',
        at: nowIso()
      }
    };
    const updated = save(project.id, { status: 'timeout', session }) || project;
    try { store.appendDecision(project.id, { action: '制作等待超时', detail: '已停止自动轮询' }); } catch (_) { /* ignore */ }
    emit(updated);
    clearTimer(project.id);
    backoff.delete(project.id);
  }

  function timedOut(project) {
    const since = Date.parse(String((project.session && (project.session.trackingSince || project.session.createdAt)) || ''));
    return Number.isFinite(since) && since > 0 && Number(clock()) - since > maxWait;
  }

  function handlePollFailure(project, result) {
    const code = (result && result.error && result.error.code) || 'HTTP_ERROR';
    const message = (result && result.error && result.error.message) || '轮询失败';
    const requestId = (result && result.requestId) || '';
    const retryAfter = Number(result && result.error && result.error.retryAfter) || 0;

    if (code === 'NOT_FOUND') {
      failJob(project, 'SESSION_NOT_FOUND', '制作会话不存在', { requestId });
      return;
    }
    if (code === 'NO_KEY' || code === 'AUTH') {
      const session = {
        ...project.session,
        tracking: true,
        lastCheckedAt: nowIso(),
        error: { code, message, requestId, at: nowIso() }
      };
      const updated = save(project.id, { status: 'needs_attention', session }) || project;
      emit(updated);
      schedule(project.id, attentionDelayMs);
      return;
    }
    if (code === 'RATE_LIMIT') {
      const count = (backoff.get(project.id) || 0) + 1;
      backoff.set(project.id, count);
      const delay = retryAfter > 0
        ? retryAfter * 1000
        : Math.min(pollMs * Math.pow(2, Math.min(count - 1, 4)), 60000);
      const session = {
        ...project.session,
        tracking: true,
        lastCheckedAt: nowIso(),
        error: { code, message, retryAfter, at: nowIso() }
      };
      const updated = save(project.id, { status: project.status, session }) || project;
      emit(updated);
      schedule(project.id, delay);
      return;
    }
    schedule(project.id, pollMs);
  }

  return { publicJob, saveOutput, failJob, timeoutJob, timedOut, handlePollFailure };
}

module.exports = { createProductionState };
