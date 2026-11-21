'use strict';

/**
 * 归档索引队列（纯 Node）
 *
 * MCP 子进程不能直接改主进程持有的 doclib 索引，因此只追加一行请求；
 * 主进程的 archive-queue 轮询到后统一建立根目录并扫描。
 */

const fs = require('fs');
const path = require('path');
const workspace = require('./workspace');

const QUEUE_NAME = '.archive-queue.jsonl';

function queuePath() {
  return path.join(workspace.getRoot(), QUEUE_NAME);
}

function enqueue(taskDir) {
  workspace.ensureRoot();
  const line = JSON.stringify({ taskDir: String(taskDir || ''), at: new Date().toISOString() });
  fs.appendFileSync(queuePath(), line + '\n');
  return { ok: true, queue: queuePath() };
}

function readAll() {
  const file = queuePath();
  if (!fs.existsSync(file)) return [];
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function clear() {
  try { fs.truncateSync(queuePath(), 0); } catch (e) { /* 队列不存在 */ }
}

module.exports = { QUEUE_NAME, queuePath, enqueue, readAll, clear };
