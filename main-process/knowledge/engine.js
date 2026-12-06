'use strict';

/**
 * 小忆速记 · 知识跟随引擎（豆包 CLI）
 *
 * 把一段「会议上下文 + 资料 + 问题」的 prompt 交给已登录的豆包 CLI，
 * 以低推理强度一次性取回纯文本答案。不弹确认、不产生面板任务。
 *
 * 依赖注入：runner / locate 为纯 Node 模块，运行态不缓存窗口或服务实例。
 */

const runner = require('../doubao-cli/runner');
const locate = require('../doubao-cli/locate');
const tasks = require('../doubao-cli/tasks');

const TIMEOUT_MS = 3 * 60 * 1000;
const MAX_ANSWER = 20000;
// 豆包 CLI 会在 stderr 输出 {"type":"session","session_id":"..."}；
// 取出后带 --resume 复用，实现「一场录音同一个会话」。
const SESSION_ID_RE = /"session_id"\s*:\s*"([^"]+)"/;

/** 去掉 CLI 可能在首尾输出的空行，并限制答案长度 */
function cleanAnswer(text) {
  return String(text || '').replace(/^\s+|\s+$/g, '').slice(0, MAX_ANSWER);
}

function parseSessionId(stderr) {
  const m = SESSION_ID_RE.exec(String(stderr || ''));
  return m ? m[1] : '';
}

function taskFailed(task) {
  if (!task) return true;
  return task.status !== 'done';
}

function failureText(task, stderr) {
  return `${(task && task.error) || ''}\n${stderr || ''}`;
}

/**
 * 执行一次豆包问答。
 * @param {{prompt:string, systemRole?:string, timeoutMs?:number}} p
 * @returns {Promise<{success:boolean, answer?:string, error?:string, hint?:string}>}
 */
async function askDoubao(p) {
  const text = String((p && p.prompt) || '').trim();
  if (!text) return { success: false, error: 'EMPTY_PROMPT' };

  const status = locate.getStatus();
  if (!status.installed) return { success: false, error: 'DOUBAO_CLI_NOT_FOUND' };

  const systemRole = String((p && p.systemRole) || '').trim();
  const prompt = systemRole ? `${systemRole}\n\n---\n\n${text}` : text;
  const timeoutMs = Math.min(Math.max(Number(p && p.timeoutMs) || TIMEOUT_MS, 15000), TIMEOUT_MS);

  const base = {
    prompt,
    title: '小忆速记 · 知识跟随',
    permissionMode: 'ask_risky',
    timeoutMs,
    hidden: true,
    source: 'knowledge-follow',
    // 同一场录音内传入上一次的会话 id，CLI 以 --resume 续聊；首次为空则新建
    sessionId: String((p && p.sessionId) || '').trim() || undefined,
  };

  // 低推理强度；个别模型不支持该档位时按错误提示回退一次
  let attempt = await attemptRun({ ...base, effort: 'low' }, timeoutMs);
  if (!attempt.ok && /effort/i.test(attempt.text)) {
    attempt = await attemptRun(base, timeoutMs);
  }
  if (!attempt.ok) {
    return {
      success: false,
      error: friendlyError(attempt),
      hint: attempt.hint || '',
    };
  }
  return { success: true, answer: attempt.answer, sessionId: attempt.sessionId || '' };
}

/** 把 CLI 的原始失败翻译成用户能处理的中文提示 */
function friendlyError(attempt) {
  const text = String(attempt.text || '');
  if (/无法开始运行|close other Doubao CLI|other instance/i.test(text)) {
    return '豆包 CLI 被其他实例占用：请先关闭其他豆包 CLI 实例或等待更新结束后重试';
  }
  if (attempt.error === 'TIMEOUT') return '豆包速记超时，请稍后重试';
  if (/effort/i.test(text)) return '当前豆包模型不支持低推理强度，请更换模型后重试';
  if (attempt.error === 'DOUBAO_EMPTY_ANSWER') return '豆包没有返回内容，请重试';
  const line = text.split('\n').map((s) => s.trim()).filter(Boolean).pop();
  return line ? `豆包速记失败：${line.slice(0, 160)}` : (attempt.error || '豆包速记失败');
}

async function attemptRun(opts, timeoutMs) {
  const started = await runner.run(opts);
  if (!started.ok) {
    return { ok: false, error: started.error, hint: started.hint, text: '' };
  }
  const done = await runner.wait(started.task.id, timeoutMs + 5000);
  if (!done.ok && done.error === 'WAIT_TIMEOUT') {
    return { ok: false, error: 'TIMEOUT', text: 'timeout' };
  }
  const task = done.task || started.task || {};
  const taskDir = done.taskDir || started.taskDir;
  const outputs = taskDir ? tasks.readOutputs(taskDir, MAX_ANSWER) : { output: '', stderr: '' };
  const text = failureText(task, outputs.stderr);

  if (taskFailed(task)) {
    return { ok: false, error: task.error || 'DOUBAO_TASK_FAILED', text };
  }
  const answer = cleanAnswer(outputs.output || task.outputExcerpt || '');
  if (!answer) {
    return { ok: false, error: 'DOUBAO_EMPTY_ANSWER', text };
  }
  return { ok: true, answer, text, sessionId: parseSessionId(outputs.stderr) };
}

module.exports = { askDoubao };
