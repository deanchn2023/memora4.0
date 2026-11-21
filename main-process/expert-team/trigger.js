'use strict';

/**
 * 技能豆姐触发
 *
 * 两段式：未 confirmed 只返回预览（技能、工作区、权限）；confirmed 后调用豆包 CLI runner。
 * 触发即记账（usage.record），任务完成后向团队窗口广播事件。
 */

const { getRole } = require('./roster');

const MAX_PROMPT = 6000;

function createTrigger({ skills, usage, runner, emit, log = console }) {
  const roleByTask = new Map();

  function buildPrompt(role, skill, text) {
    const prefix = skills.buildPrefix(role, skill);
    return [
      `你现在以「${role.name}」的身份工作。`,
      `人设：${role.persona}`,
      prefix || '（该角色未绑定技能包，请直接按人设完成。）',
      '',
      '任务：',
      text,
    ].join('\n');
  }

  function preview({ roleId, prompt }) {
    const role = getRole(roleId);
    if (!role) return { ok: false, error: 'UNKNOWN_ROLE' };
    const text = String(prompt || '').trim();
    if (!text) return { ok: false, error: 'EMPTY_PROMPT' };
    const skill = skills.resolve(role);
    return {
      ok: true,
      requiresConfirm: true,
      role: { id: role.id, name: role.name, emoji: role.emoji, color: role.color },
      skill: skill ? { skillId: skill.skillId, name: skill.name, path: skill.path } : null,
      skillMissing: !!(role.skillId && !skill),
      permissionMode: 'ask_risky',
      promptPreview: text.slice(0, 200),
    };
  }

  async function run({ roleId, prompt, confirmed }) {
    const role = getRole(roleId);
    if (!role) return { ok: false, error: 'UNKNOWN_ROLE' };
    const text = String(prompt || '').trim();
    if (!text) return { ok: false, error: 'EMPTY_PROMPT' };
    if (text.length > MAX_PROMPT) return { ok: false, error: 'PROMPT_TOO_LONG' };
    if (confirmed !== true) return preview({ roleId, prompt: text });

    const skill = skills.resolve(role);
    const fullPrompt = buildPrompt(role, skill, text);
    const title = `${role.name} · ${text.replace(/\s+/g, ' ').slice(0, 30)}`;
    let result;
    try {
      result = await runner.run({
        prompt: fullPrompt,
        title,
        cwd: undefined,
        source: 'expert-team',
        permissionMode: 'ask_risky',
      });
    } catch (e) {
      log.error?.('[ExpertTeam] 触发失败:', e && e.message);
      return { ok: false, error: 'RUN_FAILED', message: e && e.message };
    }
    if (!result || !result.ok) return result || { ok: false, error: 'RUN_FAILED' };

    const taskId = result.task && result.task.id;
    if (taskId) roleByTask.set(taskId, role.id);
    usage.record(role.id, { source: 'trigger', taskId });
    emit({
      type: 'task',
      state: 'started',
      taskId,
      roleId: role.id,
      title,
    });
    return {
      ok: true,
      taskId,
      taskDir: result.taskDir,
      role: { id: role.id, name: role.name },
      skill: skill ? { skillId: skill.skillId, name: skill.name } : null,
    };
  }

  const off = typeof runner.onEvent === 'function'
    ? runner.onEvent((ev) => {
      const task = ev && ev.task;
      if (!task || task.source !== 'expert-team') return;
      if (ev.type !== 'finished') return;
      const roleId = roleByTask.get(task.id) || null;
      if (task.id) roleByTask.delete(task.id);
      emit({
        type: 'task',
        state: 'finished',
        taskId: task.id,
        roleId,
        status: task.status,
        artifactsCount: task.artifactsCount || 0,
        title: task.title,
        error: task.error || null,
      });
    })
    : () => {};

  return { preview, run, dispose: off };
}

module.exports = { createTrigger };
