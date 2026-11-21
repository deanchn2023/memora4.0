'use strict';

/**
 * 桌宠团管理器（装配层）
 *
 * 组合 roster / usage / schedule / daily-plan / skills / trigger / window / mode。
 * 不直接 require 主入口；运行态实例一律经 deps getter 取用。
 */

const { shell } = require('electron');
const { FILES } = require('./store');
const store = require('./store');
const { createUsage } = require('./usage');
const { createSchedule } = require('./schedule');
const { createDailyPlan } = require('./daily-plan');
const { createSkills } = require('./skills');
const { createTrigger } = require('./trigger');
const { createTeamWindow } = require('./window');
const { createMode } = require('./mode');
const { listSkillRoles, getRole, toPublic, resolveByAlias } = require('./roster');
const workspace = require('../doubao-cli/workspace');

function createExpertTeam(deps) {
  const {
    getSetting, setSetting, getPet, getMainWindow, ensureMainWindow,
    callLLM, getTasks, onModeChange, log = console,
  } = deps || {};

  const usage = createUsage({ store });
  const schedule = createSchedule({ getTasks });
  const planSvc = createDailyPlan({ store, usage, schedule, callLLM, log });
  const skills = createSkills({ log });

  function notify(channel, payload) {
    teamWindow.send(channel, payload);
    try {
      const mw = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (mw && !mw.isDestroyed()) mw.webContents.send(channel, payload);
    } catch (_) {}
  }

  const teamWindow = createTeamWindow({
    log,
    onClose: () => {
      // 用户从窗口侧关闭（如 Esc）：回单宠，但不覆盖 pet.mode 的显式设置
      if (getSetting('pet.mode') === 'team') {
        try { setSetting('pet.mode', 'pet'); } catch (_) {}
        const pet = getPet?.();
        if (pet && getSetting('pet.enabled') !== false && !pet.isVisible()) pet.show();
      }
      notify('expert-team:state-changed', { mode: 'pet', open: false });
    },
  });

  const trigger = createTrigger({
    skills,
    usage,
    runner: require('../doubao-cli/runner'),
    emit: (ev) => notify('expert-team:event', ev),
    log,
  });

  const mode = createMode({
    getSetting,
    setSetting,
    getPet,
    getTeamWindow: () => teamWindow,
    onModeChange: (next) => {
      notify('expert-team:state-changed', { mode: next });
      if (typeof onModeChange === 'function') onModeChange(next);
    },
    log,
  });

  function roleState(plan) {
    const planned = new Set((plan && plan.roles) || []);
    const stats = usage.getStats();
    const byId = new Map(stats.roles.map((r) => [r.roleId, r]));
    return listSkillRoles().map((role) => {
      const s = byId.get(role.id) || {};
      const skill = skills.resolve(role);
      return toPublic(role, {
        planned: planned.has(role.id),
        countToday: Number(s.countToday) || 0,
        count7: Number(s.count7) || 0,
        lastUsedAt: s.lastUsedAt || null,
        skill: skill ? {
          skillId: skill.skillId,
          name: skill.name,
          description: skill.description,
          available: true,
        } : {
          skillId: role.skillId || null,
          available: false,
          missing: !!role.skillId,
        },
        reason: (plan && plan.reasons && plan.reasons[role.id]) || '',
      });
    });
  }

  function directorState() {
    return toPublic(getRole('director'), { alwaysOn: true });
  }

  function getState() {
    const plan = planSvc.getTodayCached();
    return {
      mode: mode.getMode(),
      teamOpen: teamWindow.isOpen(),
      director: directorState(),
      roles: roleState(plan),
      plan,
      planPending: !plan,
      usage: usage.getStats(),
      schedule: schedule.getToday(),
      skillsCount: skills.list().length,
    };
  }

  async function refreshPlan() {
    const { plan, cached } = await planSvc.generate({ force: true });
    notify('expert-team:state-changed', { mode: mode.getMode(), planUpdated: true });
    return { ok: true, plan, cached, state: getState() };
  }

  async function triggerRole(payload) {
    const result = await trigger.run(payload || {});
    if (result && result.ok) {
      notify('expert-team:state-changed', { usage: true, roleId: result.role && result.role.id });
    }
    return result;
  }

  function summon(text) {
    const role = resolveByAlias(text);
    if (!role) return { ok: false, error: 'NOT_FOUND', text: String(text || '') };
    usage.record(role.id, { source: 'summon' });
    if (mode.getMode() !== 'team') mode.setMode('team');
    else teamWindow.open();
    const payload = {
      type: 'summon',
      role: toPublic(role, { countToday: usage.getStats().roles.find((r) => r.roleId === role.id)?.countToday || 0 }),
    };
    notify('expert-team:event', payload);
    notify('expert-team:state-changed', { usage: true, roleId: role.id });
    return { ok: true, role: payload.role, state: getState() };
  }

  function roleDetail(roleId) {
    const role = getRole(roleId);
    if (!role) return { ok: false, error: 'UNKNOWN_ROLE' };
    const skill = skills.resolve(role);
    const day = usage.getToday();
    const used = day[role.id] || {};
    const recent = (used.taskIds || []).slice(-5).map((taskId) => {
      const info = require('../doubao-cli/runner').getTask(taskId);
      if (!info || !info.task) return { taskId, status: 'unknown' };
      return {
        taskId,
        title: info.task.title,
        status: info.task.status,
        finishedAt: info.task.finishedAt,
        artifactsCount: info.task.artifactsCount || 0,
      };
    });
    return {
      ok: true,
      role: toPublic(role, { reason: '' }),
      skill: skill ? {
        skillId: skill.skillId, name: skill.name, description: skill.description, path: skill.path,
      } : null,
      skillMissing: !!(role.skillId && !skill),
      countToday: Number(used.count) || 0,
      recent,
    };
  }

  function recentTasks(limit = 12) {
    try {
      return require('../doubao-cli/runner').listTasks(limit).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        source: t.source,
        createdAt: t.createdAt,
        finishedAt: t.finishedAt,
        artifactsCount: t.artifactsCount || 0,
        taskDir: t.taskDir,
      }));
    } catch (_) {
      return [];
    }
  }

  function openTaskDir(taskId) {
    const dir = workspace.findTaskDir(taskId);
    if (!dir) return { ok: false, error: 'NOT_FOUND' };
    shell.openPath(dir).catch(() => {});
    return { ok: true, dir };
  }

  function openSkillDir(roleId) {
    const role = getRole(roleId);
    if (!role) return { ok: false, error: 'UNKNOWN_ROLE' };
    const skill = skills.resolve(role);
    if (!skill) return { ok: false, error: 'SKILL_NOT_FOUND' };
    shell.showItemInFolder(skill.path);
    return { ok: true, path: skill.path };
  }

  function openMain() {
    try {
      const mw = typeof ensureMainWindow === 'function' ? ensureMainWindow() : getMainWindow?.();
      return { ok: !!mw };
    } catch (e) {
      return { ok: false, error: e && e.message };
    }
  }

  function init() {
    try { skills.list(true); } catch (e) {
      log.warn?.('[ExpertTeam] 技能扫描失败:', e && e.message);
    }
    mode.init();
    if (!planSvc.getTodayCached()) {
      planSvc.generate().catch((e) => log.warn?.('[ExpertTeam] 生成今日计划失败:', e && e.message));
    }
  }

  function dispose() {
    trigger.dispose();
    teamWindow.dispose();
  }

  return {
    init,
    dispose,
    getState,
    refreshPlan,
    triggerRole,
    summon,
    roleDetail,
    recentTasks,
    openTaskDir,
    openSkillDir,
    openMain,
    setMode: mode.setMode,
    toggleMode: mode.toggle,
    getMode: mode.getMode,
    isOpen: () => teamWindow.isOpen(),
    setInteractive: teamWindow.setInteractive,
    setTyping: teamWindow.setTyping,
    usage: { getStats: usage.getStats, getToday: usage.getToday },
    resetLayout: () => store.remove(FILES.layout),
  };
}

module.exports = { createExpertTeam };
