'use strict';

/**
 * 视频素材解析 → 豆包工作（doubao CLI）适配器
 *
 * 与知识跟随共用 doubao-cli/runner：任务隔离在 DoubaoWork 工作区，
 * 附件复制到任务目录后由 CLI 读取。失败只返回结构化错误，不抛到 IPC 层。
 */

const runner = require('./runner');
const locate = require('./locate');
const tasks = require('./tasks');

const TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TEXT = 30000;

function unavailable(message) {
  return { success: false, code: 'DOUBAO_UNAVAILABLE', error: message || '豆包工作不可用' };
}

function createVideoDoubaoRunner({ log } = {}) {
  const logger = log && typeof log.error === 'function' ? log : console;

  return async function runVideoDoubao(payload) {
    let status;
    try {
      status = locate.getStatus();
    } catch (e) {
      logger.error('[VideoDoubao] 探测失败:', e && e.message);
      return unavailable('豆包工作不可用');
    }
    if (!status || !status.installed) return unavailable('未检测到豆包工作，请先安装并登录豆包 CLI');

    const message = String((payload && payload.message) || '').trim();
    if (!message) return { success: false, code: 'DOUBAO_EMPTY_PROMPT', error: '素材解析提示词为空' };
    const systemRole = String((payload && payload.systemRole) || '').trim();
    const prompt = systemRole ? `${systemRole}\n\n---\n\n${message}` : message;

    let started;
    try {
      started = await runner.run({
        prompt,
        title: '视频素材解析',
        attachments: Array.isArray(payload && payload.attachments) ? payload.attachments : [],
        // 素材读取发生在隔离工作区内；无人值守解析不允许中途等待审批
        permissionMode: 'always_allow',
        timeoutMs: TIMEOUT_MS,
        hidden: true,
        source: 'video-material'
      });
    } catch (e) {
      logger.error('[VideoDoubao] 启动失败:', e && e.message);
      return { success: false, code: 'DOUBAO_FAILED', error: '豆包工作启动失败' };
    }
    if (!started || !started.ok) {
      if (started && started.error === 'BUSY') {
        return { success: false, code: 'DOUBAO_BUSY', error: '豆包工作正在处理其他任务' };
      }
      return unavailable((started && (started.hint || started.error)) || '豆包工作不可用');
    }

    let done;
    try {
      done = await runner.wait(started.task.id, TIMEOUT_MS + 5000);
    } catch (e) {
      return { success: false, code: 'DOUBAO_FAILED', error: (e && e.message) || '豆包工作执行失败' };
    }
    if (!done || !done.ok) {
      try { runner.cancel(started.task.id); } catch (_) { /* ignore */ }
      return { success: false, code: 'DOUBAO_TIMEOUT', error: '豆包工作解析超时' };
    }

    const task = done.task || started.task || {};
    const taskDir = done.taskDir || started.taskDir;
    const outputs = taskDir ? tasks.readOutputs(taskDir, MAX_TEXT) : { output: '', stderr: '' };
    if (task.status !== 'done') {
      const reason = String(task.error || outputs.stderr || '').trim().split('\n').pop();
      return { success: false, code: 'DOUBAO_FAILED', error: reason ? `豆包工作：${reason.slice(0, 200)}` : '豆包工作执行失败' };
    }
    const text = String(outputs.output || task.outputExcerpt || '').trim().slice(0, MAX_TEXT);
    if (!text) return { success: false, code: 'DOUBAO_EMPTY', error: '豆包工作没有返回可用内容' };
    return { success: true, text };
  };
}

module.exports = { createVideoDoubaoRunner };
