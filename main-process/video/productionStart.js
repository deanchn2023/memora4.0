'use strict';

/**
 * 制作任务创建流程
 *
 * 创建方舟会话是非幂等操作：
 * - 超时 / 网络失败 / 响应缺少会话 ID 一律落为 create_unknown，绝不自动重试；
 * - 只有用户显式确认后，retryCreate 才会用新的 attemptId / clientJobId 重新创建。
 */

const crypto = require('crypto');
const materialMounts = require('./materialMounts');

const TERMINAL = new Set(['completed', 'failed', 'terminated']);
const CREATE_UNKNOWN_CODES = new Set(['TIMEOUT', 'NETWORK', 'INVALID_RESPONSE']);
const ACTIONABLE_CODES = new Set(['NO_KEY', 'AUTH', 'NOT_FOUND', 'RATE_LIMIT', 'INVALID_REQUEST']);
const CREATE_PENDING_MS = 60 * 1000;

/** 创建会话的落盘时间；缺失或非法时返回 0（视为不足以确认已超时） */
function createdAtMs(session) {
  const parsed = Date.parse(String((session && session.createdAt) || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function createProductionStarter({
  store,
  ark,
  briefBuilder,
  readMaterials,
  nowIso,
  emit,
  schedule,
  inFlight,
  pollMs,
  resume,
  appendDecision,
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

  function createFailed(projectId, brief, sessionBase, result) {
    const code = (result && result.error && result.error.code) || 'HTTP_ERROR';
    const message = (result && result.error && result.error.message) || '创建会话失败';
    const unknown = CREATE_UNKNOWN_CODES.has(code);
    const status = unknown ? 'create_unknown' : (ACTIONABLE_CODES.has(code) ? 'needs_attention' : 'failed');
    const session = {
      ...sessionBase,
      status,
      tracking: false,
      error: {
        code,
        message,
        requestId: (result && result.requestId) || '',
        clientJobId: sessionBase.clientJobId,
        at: nowIso()
      }
    };
    const updated = save(projectId, { status, step: 5, session, brief });
    appendDecision(projectId, unknown ? '创建结果未知' : '创建制作任务失败', `${code} ${message}`);
    emit(updated);
    return { ok: false, error: { code, message }, project: updated };
  }

  async function start(id) {
    if (typeof id !== 'string' || !id.trim()) return fail('INVALID_ID', '项目 ID 非法');
    if (inFlight.has(id)) return fail('IN_FLIGHT', '任务正在处理中，请稍候');
    let project;
    try {
      project = store.get(id);
    } catch (_) {
      return fail('INVALID_ID', '项目 ID 非法');
    }
    if (!project) return fail('NOT_FOUND', '项目不存在');

    const session = project.session && typeof project.session === 'object' ? project.session : {};
    if (session.status === 'creating' || session.status === 'create_unknown') {
      return fail('CREATE_PENDING', session.status === 'create_unknown' ? '上次创建结果未知，请确认后重试创建' : '会话正在创建中');
    }
    if (session.id) {
      if (session.status === 'completed' || project.status === 'completed') {
        return fail('ALREADY_COMPLETED', '视频已生成');
      }
      if (!TERMINAL.has(session.status)) return resume(id);
    }

    const scenes = Array.isArray(project.storyboard && project.storyboard.scenes) ? project.storyboard.scenes : [];
    if (!scenes.length) return fail('NO_STORYBOARD', '请先生成分镜脚本');
    const empty = scenes.find((scene) => !scene || !String(scene.narration || '').trim());
    if (empty) return fail('INVALID_STORYBOARD', `第 ${(empty && empty.id) || '?'} 镜旁白为空`);
    if (!briefBuilder || typeof briefBuilder.buildProductionBrief !== 'function') {
      return fail('BRIEF_FAILED', '制作说明生成器不可用');
    }

    let mountResult;
    try {
      mountResult = await materialMounts.prepare({ ark, store, project, logger });
    } catch (e) {
      logger.error('[VideoProduction] 参考文件上传失败:', e && e.message);
      mountResult = { ok: false, error: { code: 'MATERIAL_UPLOAD_FAILED', message: '参考文件上传失败' } };
    }
    if (!mountResult || !mountResult.ok) {
      const message = (mountResult && mountResult.error && mountResult.error.message) || '参考文件上传失败';
      appendDecision(id, '参考文件上传失败', message);
      return fail('MATERIAL_UPLOAD_FAILED', message);
    }
    if (mountResult.mounts.length) {
      project = Object.assign({}, project, {
        brief: Object.assign({}, project.brief || {}, { mounts: mountResult.mounts })
      });
    }

    let brief;
    try {
      brief = briefBuilder.buildProductionBrief({
        project,
        materials: readMaterials(project, mountResult.mounts),
        mounts: mountResult.mounts
      });
    } catch (e) {
      logger.error('[VideoProduction] 制作说明生成失败:', e && e.message);
      return fail('BRIEF_FAILED', '制作说明生成失败');
    }
    if (mountResult.warnings.length) {
      brief.warnings = (Array.isArray(brief.warnings) ? brief.warnings : []).concat(mountResult.warnings);
    }
    if (mountResult.mounts.length) brief.mounts = mountResult.mounts;
    if (!brief || !Array.isArray(brief.contentBlocks) || !brief.contentBlocks.length) {
      return fail('BRIEF_FAILED', '制作说明为空');
    }

    const attemptId = crypto.randomUUID();
    const clientJobId = `${project.id}:${attemptId}`;
    const sessionBase = {
      attemptId,
      clientJobId,
      createdAt: nowIso(),
      id: '',
      status: 'creating',
      tracking: false,
      lastCheckedAt: '',
      requestId: '',
      error: null
    };
    let updated = save(id, { status: 'creating', step: 5, session: sessionBase, brief, result: null });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    appendDecision(id, '创建制作任务', brief.title);
    emit(updated);

    inFlight.add(id);
    try {
      let created;
      try {
        created = await ark.createSession({
          title: brief.title,
          clientJobId,
          resources: mountResult.resources
        });
      } catch (e) {
        created = { ok: false, error: { code: 'NETWORK', message: '创建会话失败，请检查网络连接' } };
      }
      if (!created || !created.ok) return createFailed(id, brief, sessionBase, created || {});

      const data = created.data && typeof created.data === 'object' ? created.data : {};
      const sessionId = String(data.id || data.session_id || data.sessionId || '');
      if (!sessionId) {
        return createFailed(id, brief, sessionBase, {
          ok: false,
          requestId: created.requestId || '',
          error: { code: 'INVALID_RESPONSE', message: '创建会话返回缺少会话 ID' }
        });
      }
      const remoteStatus = String(data.status || 'initializing');
      const createdSession = {
        ...sessionBase,
        id: sessionId,
        status: remoteStatus,
        tracking: true,
        lastCheckedAt: nowIso(),
        requestId: created.requestId || '',
        createdRequestId: created.requestId || ''
      };
      updated = save(id, { status: 'running', step: 5, session: createdSession, brief });
      if (!updated) return fail('NOT_FOUND', '项目不存在');
      emit(updated);

      let submitted;
      try {
        submitted = await ark.submitMessage(sessionId, brief.contentBlocks);
      } catch (e) {
        submitted = { ok: false, error: { code: 'NETWORK', message: '提交制作任务失败，请稍后重试' } };
      }
      if (!submitted || !submitted.ok) {
        const code = (submitted && submitted.error && submitted.error.code) || 'HTTP_ERROR';
        const message = (submitted && submitted.error && submitted.error.message) || '提交制作任务失败';
        const failedSession = {
          ...createdSession,
          tracking: false,
          lastCheckedAt: nowIso(),
          error: { code, message, requestId: (submitted && submitted.requestId) || '', sessionId, at: nowIso() }
        };
        const next = save(id, { status: 'needs_attention', step: 5, session: failedSession }) || updated;
        appendDecision(id, '提交制作任务失败', `${code} ${message}`);
        emit(next);
        return { ok: false, error: { code, message }, project: next };
      }

      const submitData = submitted.data && typeof submitted.data === 'object' ? submitted.data : {};
      const eventId = String(
        submitData.id || (Array.isArray(submitData.events) && submitData.events[0] && submitData.events[0].id) || ''
      );
      const receipt = { id: eventId, requestId: submitted.requestId || '', at: nowIso(), kind: 'submit' };
      const runningSession = {
        ...createdSession,
        status: remoteStatus,
        tracking: true,
        trackingSince: nowIso(),
        lastCheckedAt: nowIso(),
        error: null
      };
      updated = save(id, { status: 'running', step: 5, session: runningSession, receipt, brief });
      if (!updated) return fail('NOT_FOUND', '项目不存在');
      appendDecision(id, '提交制作任务', `${sessionId} ${receipt.id}`);
      emit(updated);
      schedule(id, pollMs);
      return { ok: true, project: updated };
    } finally {
      inFlight.delete(id);
    }
  }

  async function retryCreate(id) {
    let project;
    try {
      project = store.get(id);
    } catch (_) {
      return fail('INVALID_ID', '项目 ID 非法');
    }
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const session = project.session && typeof project.session === 'object' ? project.session : {};
    let reason = '';
    if (project.status === 'create_unknown') {
      reason = '用户确认后重新创建';
    } else if (project.status === 'creating' && !session.id) {
      // 创建请求可能已发出但未拿到会话 ID：需等待超过 60 秒，且必须由用户显式确认（IPC 层已强制 confirm）
      const createdAt = createdAtMs(session);
      if (!createdAt || Date.now() - createdAt < CREATE_PENDING_MS) {
        return fail('CREATE_PENDING', '会话正在创建中，请等待至少 60 秒后再确认重试');
      }
      reason = '创建超过 60 秒仍未拿到会话 ID，按结果未知处理，用户确认后重新创建';
    } else {
      return fail('INVALID_STATUS', '仅创建结果未知的项目可以重试创建');
    }
    const reset = save(id, { status: 'draft', session: null, receipt: null }) || project;
    appendDecision(id, '重试创建会话', reason);
    return start(reset.id);
  }

  return { start, retryCreate };
}

module.exports = { createProductionStarter };
