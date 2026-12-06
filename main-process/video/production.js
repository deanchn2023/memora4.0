'use strict';

/**
 * 知识视频制作任务编排（主进程常驻）
 *
 * - 创建方舟会话（非幂等，超时不自动重试）→ 提交制作说明 → 轮询事件；
 * - 进度落盘并通过 video:job-progress 广播（只发精简信息，不发 brief/材料/Key）；
 * - 轮询 5 秒一次，429 按 retry_after，总等待上限 60 分钟；
 * - 应用重启后只恢复已有会话的任务，绝不对 creating/create_unknown 自动重试。
 */

const codeScan = require('./codeScan');
const materials = require('./materials');
const { retriesExhausted, collectEvents, mergeMessages, mergeActivities, findResultUrl, lastAgentText } = require('./productionEvents');
const { createProductionState } = require('./productionState');
const { createProductionStarter } = require('./productionStart');
const { createArtifactSync } = require('./productionArtifacts');

const DEFAULT_POLL_MS = 5000;
const DEFAULT_MAX_WAIT_MS = 60 * 60 * 1000;
const ATTENTION_FACTOR = 6;
const CREATE_STALE_MS = 10 * 60 * 1000;
const MAX_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 4000;
const MAX_ACTIVITIES = 100;
const MAX_PAGES = 5;
const TERMINAL = new Set(['completed', 'failed', 'terminated']);
const ATTENTION_RE = /(请(?:您|你)?(?:确认|补充|提供|选择|回复)|需要(?:您|你)(?:确认|补充|提供)|确认后|补充材料|材料不足|是否继续|请回复)/;

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function charLength(text) {
  return Array.from(String(text == null ? '' : text)).length;
}

function createProduction({
  store,
  ark,
  briefBuilder,
  download,
  broadcast,
  log,
  pollIntervalMs = DEFAULT_POLL_MS,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  now = () => Date.now()
} = {}) {
  const logger = log && typeof log.error === 'function' ? log : console;
  const pollMs = Math.max(10, Number(pollIntervalMs) || DEFAULT_POLL_MS);
  const maxWait = Math.max(1, Number(maxWaitMs) || DEFAULT_MAX_WAIT_MS);
  const clock = typeof now === 'function' ? now : () => Date.now();
  const downloader = typeof download === 'function' ? { downloadToFile: download } : (download || {});
  const timers = new Map();
  const inFlight = new Set();
  const backoff = new Map();
  const lastSig = new Map();
  let disposed = false;

  function nowIso() {
    return new Date(Number(clock()) || Date.now()).toISOString();
  }

  function save(id, patch) {
    try {
      return store.update({ id, patch });
    } catch (e) {
      logger.error('[VideoProduction] 保存项目失败:', e && e.message);
      return null;
    }
  }

  function currentProject(id) {
    try { return store.get(id); } catch (_) { return null; }
  }

  function appendDecisionSafe(id, action, detail) {
    try { store.appendDecision(id, { action, detail: detail || '' }); } catch (_) { /* ignore */ }
  }

  function emit(project) {
    if (!project || !project.id) return;
    const job = state.publicJob(project);
    const sig = JSON.stringify(job);
    if (lastSig.get(job.id) === sig) return;
    lastSig.set(job.id, sig);
    try {
      if (typeof broadcast === 'function') broadcast(job);
    } catch (e) {
      logger.error('[VideoProduction] 广播失败:', e && e.message);
    }
  }

  function clearTimer(id) {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
  }

  function schedule(id, delay) {
    if (disposed) return;
    clearTimer(id);
    const timer = setTimeout(() => {
      timers.delete(id);
      poll(id).catch((e) => logger.error('[VideoProduction] 轮询异常:', (e && e.name) || 'Error'));
    }, Math.max(0, Number(delay) || 0));
    if (timer && typeof timer.unref === 'function') timer.unref();
    timers.set(id, timer);
  }

  function latestTracked(id) {
    const project = currentProject(id);
    return project && project.session && project.session.tracking !== false ? project : null;
  }

  function readMaterials(project, mounts) {
    const source = project && project.source && typeof project.source === 'object' ? project.source : {};
    const files = Array.isArray(source.files) ? source.files : [];
    let legacy = [];
    try {
      legacy = codeScan.readMaterials(files, { log: (msg) => logger.error(msg) })
        .map((item) => ({ name: item.name, path: item.path, text: item.text, truncated: item.truncated }));
    } catch (_) {
      legacy = [];
    }
    return materials.collect(project, mounts).concat(legacy);
  }

  const syncArtifacts = createArtifactSync({
    ark,
    store,
    downloader,
    nowIso,
    logger
  });

  const state = createProductionState({
    store,
    downloader,
    emit,
    clearTimer,
    schedule,
    backoff,
    pollMs,
    attentionDelayMs: pollMs * ATTENTION_FACTOR,
    maxWait,
    nowIso,
    clock,
    logger
  });

  function resume(id) {
    const project = currentProject(id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const session = project.session && typeof project.session === 'object' ? project.session : {};
    if (!session.id) return fail('NO_SESSION', '没有可恢复的制作会话');
    if (TERMINAL.has(session.status) || project.status === 'completed') {
      return fail('SESSION_ENDED', '会话已结束，无法恢复');
    }
    const updated = save(id, {
      status: 'running',
      session: { ...session, tracking: true, trackingSince: nowIso(), error: null }
    }) || project;
    emit(updated);
    schedule(id, 0);
    return { ok: true, project: updated };
  }

  const starter = createProductionStarter({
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
    appendDecision: appendDecisionSafe,
    logger
  });

  async function poll(id) {
    if (disposed || inFlight.has(id)) return;
    let project = currentProject(id);
    if (!project || !project.session || !project.session.id) {
      clearTimer(id);
      return;
    }
    if (state.timedOut(project)) {
      state.timeoutJob(project);
      return;
    }
    inFlight.add(id);
    try {
      const sessionId = String(project.session.id);
      let sessionResult;
      try {
        sessionResult = await ark.getSession(sessionId);
      } catch (_) {
        sessionResult = { ok: false, error: { code: 'NETWORK', message: '网络请求失败，请检查网络连接' } };
      }
      if (!sessionResult || !sessionResult.ok) {
        const latest = latestTracked(id);
        if (latest) state.handlePollFailure(latest, sessionResult || {});
        return;
      }
      backoff.delete(id);
      const remote = sessionResult.data && typeof sessionResult.data === 'object' ? sessionResult.data : {};
      const remoteStatus = String(remote.status || project.session.status || 'running');
      const requestId = sessionResult.requestId || project.session.requestId || '';

      if (remoteStatus === 'failed' || remoteStatus === 'terminated') {
        state.failJob(project, 'SESSION_FAILED', `制作会话状态：${remoteStatus}`, { sessionId, requestId });
        return;
      }
      if (remoteStatus === 'idle' && retriesExhausted(remote)) {
        state.failJob(project, 'SESSION_FAILED', '制作重试次数已耗尽', { sessionId, requestId });
        return;
      }

      let eventsResult;
      try {
        eventsResult = await collectEvents(ark, sessionId, MAX_PAGES);
      } catch (_) {
        eventsResult = { ok: false, error: { code: 'NETWORK', message: '网络请求失败，请检查网络连接' } };
      }
      if (!eventsResult || !eventsResult.ok) {
        const latest = latestTracked(id);
        if (latest) state.handlePollFailure(latest, eventsResult || {});
        return;
      }
      if (eventsResult.exhausted) {
        state.failJob(project, 'SESSION_FAILED', '制作重试次数已耗尽', {
          sessionId,
          requestId: eventsResult.requestId || requestId
        });
        return;
      }

      // 用户可能已在请求期间停止跟踪，此处以最新落盘状态为准，避免把任务重新唤醒
      const latest = latestTracked(id);
      if (!latest) return;
      project = latest;
      const messages = mergeMessages(project.messages, eventsResult.events, {
        clock,
        maxMessages: MAX_MESSAGES,
        maxChars: MAX_MESSAGE_CHARS
      });
      const activities = mergeActivities(project.activities, eventsResult.events, {
        maxActivities: MAX_ACTIVITIES
      });
      const artifacts = await syncArtifacts(project);
      const artifactPatch = artifacts ? { artifacts } : {};
      const url = findResultUrl(eventsResult.events, messages);
      const lastText = lastAgentText(eventsResult.events)
        || (messages.length ? String(messages[messages.length - 1].text || '') : '');
      const session = {
        ...project.session,
        status: remoteStatus,
        tracking: true,
        lastCheckedAt: nowIso(),
        requestId,
        error: null
      };

      if (url) {
        const saved = await state.saveOutput(project, url);
        if (!saved.ok) {
          const failedSession = {
            ...session,
            status: 'needs_attention',
            tracking: false,
            error: {
              code: (saved.error && saved.error.code) || 'DOWNLOAD_FAILED',
              message: (saved.error && saved.error.message) || '视频下载失败',
              sessionId,
              requestId,
              at: nowIso()
            }
          };
          const updated = save(id, {
            status: 'needs_attention', session: failedSession, messages, activities,
            result: { url, foundAt: nowIso(), downloadError: failedSession.error.message }
          }) || project;
          appendDecisionSafe(id, '视频下载失败', failedSession.error.message);
          emit(updated);
          clearTimer(id);
          return;
        }
        const completedSession = { ...session, status: 'completed', tracking: false, error: null };
        const updated = save(id, {
          status: 'completed',
          step: 6,
          session: completedSession,
          messages,
          activities,
          outputs: saved.outputs,
          result: { url, foundAt: nowIso(), downloadError: '' },
          ...artifactPatch
        }) || project;
        appendDecisionSafe(id, '制作完成', `v${saved.entry.version} ${saved.entry.file}`);
        emit(updated);
        clearTimer(id);
        backoff.delete(id);
        return;
      }

      const needsAttention = remoteStatus === 'idle' && ATTENTION_RE.test(lastText);
      const nextStatus = remoteStatus === 'idle' ? (needsAttention ? 'needs_attention' : 'idle') : 'running';
      const updated = save(id, {
        status: nextStatus, session, messages, activities, ...artifactPatch
      }) || project;
      emit(updated);
      schedule(id, nextStatus === 'needs_attention' ? pollMs * ATTENTION_FACTOR : pollMs);
    } catch (e) {
      logger.error('[VideoProduction] 轮询失败:', (e && e.name) || 'Error');
      schedule(id, pollMs);
    } finally {
      inFlight.delete(id);
    }
  }

  function stop(id) {
    const project = currentProject(id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    clearTimer(id);
    backoff.delete(id);
    const session = { ...(project.session || {}), tracking: false, stoppedAt: nowIso() };
    const updated = save(id, { session }) || project;
    emit(updated);
    return { ok: true, project: updated };
  }

  async function reply(id, text) {
    const clean = String(text == null ? '' : text).trim();
    if (!clean) return fail('INVALID_REQUEST', '回复内容不能为空');
    if (charLength(clean) > 32000) return fail('INVALID_REQUEST', '回复内容超过 32000 字符');
    if (inFlight.has(id)) return fail('IN_FLIGHT', '任务正在处理中，请稍候');
    const project = currentProject(id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const session = project.session && typeof project.session === 'object' ? project.session : {};
    if (!session.id) return fail('NO_SESSION', '当前没有进行中的制作会话');
    if (TERMINAL.has(session.status) || project.status === 'completed') {
      return fail('SESSION_ENDED', '会话已结束，无法回复');
    }

    inFlight.add(id);
    try {
      let submitted;
      try {
        submitted = await ark.submitMessage(session.id, [{ type: 'text', text: clean }]);
      } catch (_) {
        submitted = { ok: false, error: { code: 'NETWORK', message: '回复发送失败，请稍后重试' } };
      }
      if (!submitted || !submitted.ok) {
        return {
          ok: false,
          error: (submitted && submitted.error) || { code: 'HTTP_ERROR', message: '回复发送失败' },
          project
        };
      }
      const data = submitted.data && typeof submitted.data === 'object' ? submitted.data : {};
      const receipt = {
        id: String(data.id || (Array.isArray(data.events) && data.events[0] && data.events[0].id) || ''),
        requestId: submitted.requestId || '',
        at: nowIso(),
        kind: 'reply'
      };
      const nextSession = {
        ...session,
        status: session.status === 'idle' ? 'running' : (session.status || 'running'),
        tracking: true,
        trackingSince: session.trackingSince || nowIso(),
        lastCheckedAt: nowIso(),
        error: null
      };
      const updated = save(id, { status: 'running', step: 5, session: nextSession, receipt }) || project;
      appendDecisionSafe(id, '发送补充内容', clean.slice(0, 200));
      emit(updated);
      schedule(id, pollMs);
      return { ok: true, project: updated };
    } finally {
      inFlight.delete(id);
    }
  }

  function recover() {
    let projects = [];
    try {
      projects = typeof store.listAllProjects === 'function' ? store.listAllProjects() : [];
    } catch (e) {
      logger.error('[VideoProduction] 恢复任务失败:', e && e.message);
      return { ok: false, error: { code: 'RECOVER_FAILED', message: '恢复制作任务失败' } };
    }
    const allowed = new Set(['running', 'idle', 'needs_attention', 'timeout']);
    let recovered = 0;
    for (const project of projects) {
      const session = project && project.session && typeof project.session === 'object' ? project.session : null;
      if (!session || !session.id) {
        // 创建请求可能已发出但从未拿到会话 ID：超过 10 分钟视为结果未知，只标记状态，绝不自动创建
        if (!project || project.status !== 'creating') continue;
        const createdAt = Date.parse(String((session && session.createdAt) || project.updatedAt || ''));
        if (!Number.isFinite(createdAt) || createdAt <= 0) continue;
        if (Number(clock()) - createdAt <= CREATE_STALE_MS) continue;
        const updated = save(project.id, {
          status: 'create_unknown',
          session: {
            ...(session || {}),
            status: 'create_unknown',
            tracking: false,
            error: {
              code: 'CREATE_UNKNOWN',
              message: '创建会话超过 10 分钟未拿到会话 ID，请人工确认后重试',
              at: nowIso()
            }
          }
        }) || project;
        appendDecisionSafe(project.id, '创建结果未知', '应用启动检查：创建超过 10 分钟未拿到会话 ID');
        emit(updated);
        continue;
      }
      if (!allowed.has(String(project.status || ''))) continue;
      if (timers.has(project.id)) continue;
      const updated = save(project.id, {
        status: 'running',
        session: { ...session, tracking: true, trackingSince: nowIso(), error: null }
      }) || project;
      emit(updated);
      schedule(project.id, pollMs);
      recovered += 1;
    }
    return { ok: true, recovered };
  }

  function listActive() {
    const jobs = [];
    const ids = new Set([...timers.keys(), ...inFlight]);
    for (const id of ids) {
      const project = currentProject(id);
      if (project) jobs.push(state.publicJob(project));
    }
    return jobs;
  }

  async function downloadOutput(id, url) {
    const project = currentProject(id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const outputs = Array.isArray(project.outputs) ? project.outputs : [];
    let target = typeof url === 'string' ? url.trim() : '';
    if (!target) {
      const latest = outputs[outputs.length - 1];
      target = latest && typeof latest.url === 'string' ? latest.url : '';
      if (!target) return fail('NO_OUTPUT', '暂无可下载的视频');
    } else {
      const allowed = new Set();
      for (const item of outputs) {
        if (item && typeof item.url === 'string') allowed.add(item.url);
      }
      for (const message of Array.isArray(project.messages) ? project.messages : []) {
        const found = findResultUrl([{ type: 'agent.message', text: message && message.text }], []);
        if (found) allowed.add(found);
      }
      if (!allowed.has(target)) return fail('URL_NOT_ALLOWED', '下载链接不在允许范围内');
    }
    const saved = await state.saveOutput(project, target);
    if (!saved.ok) return { ok: false, error: saved.error, project };
    const updated = save(id, { outputs: saved.outputs }) || project;
    appendDecisionSafe(id, '下载视频', `v${saved.entry.version} ${saved.entry.file}`);
    emit(updated);
    return { ok: true, output: saved.entry, project: updated };
  }

  function dispose() {
    disposed = true;
    for (const id of Array.from(timers.keys())) clearTimer(id);
    inFlight.clear();
    backoff.clear();
    lastSig.clear();
  }

  return {
    start: starter.start,
    poll,
    stop,
    resume,
    retryCreate: starter.retryCreate,
    reply,
    recover,
    listActive,
    downloadOutput,
    dispose
  };
}

module.exports = { createProduction };
