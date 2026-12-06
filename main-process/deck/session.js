'use strict';

/**
 * 豆包会话定位
 *
 * CLI 启动后会在 stderr 打印 {"type":"session","session_id":"<id>"}。
 * 捕获后可通过 doubaowork://doubaowork-chat/chat/<id> 在豆包工作中打开对应任务。
 */

const fs = require('fs');
const path = require('path');

const SESSION_RE = /\{"type"\s*:\s*"session"\s*,\s*"session_id"\s*:\s*"(\d+)"\}/;

function parseSessionId(text) {
  const m = String(text || '').match(SESSION_RE);
  return m ? m[1] : '';
}

/** 从运行中任务或落盘 stderr 捕获会话 id（只补不覆盖） */
function capture(job, text) {
  if (!job || job.doubaoSessionId) return false;
  const id = parseSessionId(text);
  if (!id) return false;
  job.doubaoSessionId = id;
  return true;
}

/** 旧任务：从 CLI 任务目录的 stderr.log / stdout.log 回捞会话 id */
function readFromTaskDir(dir) {
  if (!dir) return '';
  for (const name of ['stderr.log', 'output.md']) {
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      const id = parseSessionId(text);
      if (id) return id;
    } catch (_) { /* 文件不存在 */ }
  }
  return '';
}

function deepLink(sessionId) {
  const id = String(sessionId || '').replace(/\D/g, '');
  return id ? `doubaowork://doubaowork-chat/chat/${id}` : '';
}

module.exports = { parseSessionId, capture, readFromTaskDir, deepLink };
