'use strict';

/**
 * 豆包 CLI 任务归档（纯 Node）
 *
 * MCP 子进程与主进程 IPC 共用同一逻辑：补齐摘要 → 标记 archived → 入索引队列。
 * 真正的文档库索引由主进程 archive-queue 异步消费。
 */

const workspace = require('./workspace');
const tasks = require('./tasks');
const queue = require('./queue');

function archiveTask(taskId) {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, error: 'NO_TASK_ID' };

  const dir = workspace.findTaskDir(id);
  if (!dir) return { ok: false, error: 'NOT_FOUND' };

  const record = tasks.readRecord(dir);
  if (!record) return { ok: false, error: 'BAD_RECORD' };
  if (record.status === 'running' || record.status === 'starting' || record.status === 'waiting_approval') {
    return { ok: false, error: 'RUNNING' };
  }

  const items = tasks.readArtifacts(dir);
  record.archived = true;
  record.archivedAt = new Date().toISOString();
  try {
    tasks.writeSummary(dir, record, items);
    tasks.writeRecord(dir, record);
  } catch (e) {
    return { ok: false, error: 'WRITE_FAILED', message: e.message };
  }

  const q = queue.enqueue(dir);
  return {
    ok: true,
    taskId: record.id,
    taskDir: dir,
    artifactsCount: items.length,
    indexQueued: q.ok,
    queue: q.queue,
  };
}

module.exports = { archiveTask };
