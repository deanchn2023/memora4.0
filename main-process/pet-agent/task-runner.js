'use strict';

/**
 * 待办执行器：任务入队 → 拼 prompt → 调用共享 DSH 轮次 → 回写任务
 *
 * 产物只写入 <userData>/agent-work/<taskId>/（或自定义根下同名子目录），
 * 不触碰授权根以外的文件；默认不自动勾选任务完成。
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DOC_EXT = new Set(['md', 'txt', 'doc', 'docx', 'ppt', 'pptx', 'pdf', 'xlsx', 'csv']);

function createTaskRunner(deps) {
  const {
    getDb,
    getSetting,
    queue,
    getTurnService,
    onAgentChange,
    emit,
    onState,
    notify,
    log = console,
  } = deps || {};

  const executions = new Map(); // taskId -> { entry, sessionId, workdir, startedMs }

  function findTask(taskId) {
    const db = getDb && getDb();
    if (!db) return null;
    return (db.getTasks() || []).find((t) => t.id === taskId) || null;
  }

  function writeAgent(taskId, patch) {
    const db = getDb && getDb();
    if (!db) return null;
    const task = findTask(taskId);
    if (!task) return null;
    const agent = { ...(task.agent || {}), ...patch };
    db.updateTask(taskId, { agent });
    try { db.save(); } catch (_) {}
    try { onAgentChange && onAgentChange(taskId, agent); } catch (_) {}
    return agent;
  }

  function workdirFor(taskId) {
    const custom = getSetting ? getSetting('pet.agent.workdir') : '';
    const root = custom ? path.join(String(custom), 'agent-work') : path.join(app.getPath('userData'), 'agent-work');
    return path.join(root, String(taskId));
  }

  function collectOutputs(workdir, sinceMs) {
    const out = [];
    let ents = [];
    try { ents = fs.readdirSync(workdir, { withFileTypes: true }); } catch (_) { return out; }
    for (const ent of ents) {
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).replace(/^\./, '').toLowerCase();
      if (!DOC_EXT.has(ext)) continue;
      const full = path.join(workdir, ent.name);
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (sinceMs && st.mtimeMs + 5000 < sinceMs) continue;
      out.push({ path: full, name: ent.name, size: st.size });
    }
    return out.slice(0, 20);
  }

  function buildPrompt(task, workdir, docType) {
    const desc = String(task.description || '').trim();
    return [
      '你是 Memora 的文档写作助手。请完成下面的待办，并把最终文档写入指定目录。',
      `任务标题：${task.title || ''}`,
      desc ? `任务描述：${desc}` : '',
      `文档类型：${docType || 'doc'}`,
      `输出目录（必须写入此目录）：${workdir}`,
      '要求：使用 Markdown（.md）或合适的文档格式；文件名清晰；不要读写该目录以外的文件。',
      '完成后用一句话说明生成了哪个文件。',
    ].filter(Boolean).join('\n');
  }

  function preview(taskId) {
    const task = findTask(taskId);
    if (!task) return { ok: false, error: '任务不存在' };
    return {
      ok: true,
      task: { id: task.id, title: task.title, description: task.description || '', status: task.status },
      docType: task.agentIntent?.docType || 'doc',
      workdir: task.agent?.workdir || workdirFor(taskId),
      agent: task.agent || null,
      queuedAhead: queue ? queue.pendingCount() : 0,
    };
  }

  function run(taskId) {
    const task = findTask(taskId);
    if (!task) return { accepted: false, error: '任务不存在' };
    const existing = executions.get(taskId);
    if (existing) return { accepted: false, error: '该任务正在执行' };

    const sessionId = `pet-task-${taskId}-${Date.now()}`;
    const workdir = workdirFor(taskId);
    const startedMs = Date.now();
    try { fs.mkdirSync(workdir, { recursive: true }); } catch (_) {}

    const docType = task.agentIntent?.docType || 'doc';
    const prompt = buildPrompt(task, workdir, docType);
    writeAgent(taskId, {
      status: 'queued',
      sessionId,
      workdir,
      outputs: [],
      startedAt: null,
      finishedAt: null,
      error: null,
    });

    const entry = queue.enqueue(async () => {
      writeAgent(taskId, { status: 'running', startedAt: new Date().toISOString() });
      try { emit && emit({ event: 'info', sessionId, content: `开始执行待办：${task.title || ''}` }); } catch (_) {}

      let text = '';
      const result = await getTurnService().runTurn({
        message: prompt,
        sessionId,
        workdir,
        sink: (ev) => {
          if (ev.event === 'delta' && ev.content) text += ev.content;
          try { emit && emit(ev); } catch (_) {}
        },
        onState,
      });

      const outputs = collectOutputs(workdir, startedMs);
      let status = 'succeeded';
      let error = null;
      if (result && result.success === false) {
        status = 'failed';
        error = result.error || 'DSH 执行失败';
      } else if (!outputs.length && result && result.aborted) {
        status = 'cancelled';
      } else if (!outputs.length) {
        status = 'succeeded';
      }

      writeAgent(taskId, {
        status,
        outputs,
        finishedAt: new Date().toISOString(),
        error,
      });

      if (status === 'succeeded') {
        try {
          if (getSetting && getSetting('pet.agent.autoComplete') === true) {
            const db = getDb && getDb();
            if (db) {
              db.updateTask(taskId, { status: 'completed', completedAt: new Date().toISOString() });
              db.save();
              onAgentChange && onAgentChange(taskId, findTask(taskId)?.agent);
            }
          }
        } catch (_) {}
        try { notify && notify(outputs.length ? '文档写好了' : '小忆没有写出文件，点此查看过程'); } catch (_) {}
      } else if (status === 'failed') {
        try { notify && notify('文档没写成，点此查看原因'); } catch (_) {}
      }

      try { emit && emit({ event: 'done', sessionId, result: text, outputs, aborted: status === 'cancelled' }); } catch (_) {}
      executions.delete(taskId);
      return { status, outputs, error };
    }, { kind: 'task', taskId });

    executions.set(taskId, { entry, sessionId, workdir, startedMs });
    return { accepted: true, sessionId, queuedAhead: entry.ahead() };
  }

  async function cancel(taskId) {
    const ex = executions.get(taskId);
    if (ex) {
      const wasQueued = ex.entry.cancel();
      if (!wasQueued) {
        // 正在执行：仅中止当前轮次
        try { await getTurnService().abortTurn(); } catch (e) { log.warn('[PetAgent] 中止失败:', e.message); }
      }
      executions.delete(taskId);
      writeAgent(taskId, { status: 'cancelled', finishedAt: new Date().toISOString(), error: null });
      return { cancelled: true };
    }
    const task = findTask(taskId);
    if (!task || !task.agent) return { cancelled: false };
    if (task.agent.status === 'queued' || task.agent.status === 'running') {
      writeAgent(taskId, { status: 'cancelled', finishedAt: new Date().toISOString() });
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  function list() {
    const db = getDb && getDb();
    const tasks = (db && db.getTasks()) || [];
    return tasks
      .filter((t) => t && ((t.agent && t.agent.status) || (t.agentIntent && t.agentIntent.isWritable)))
      .map((t) => ({
        taskId: t.id,
        title: t.title,
        status: (t.agent && t.agent.status) || 'candidate',
        docType: t.agentIntent?.docType || 'doc',
        outputs: (t.agent && t.agent.outputs) || [],
        error: (t.agent && t.agent.error) || null,
        updatedAt: t.updatedAt,
      }));
  }

  return { preview, run, cancel, list };
}

module.exports = { createTaskRunner };
