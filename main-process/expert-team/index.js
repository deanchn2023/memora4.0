'use strict';

/**
 * 桌宠团管理器（装配层）
 *
 * 组合 roster / usage / schedule / daily-plan / skills / trigger /
 * team-layer（单透明层承载全部豆姐与信息卡）/ mode。
 * 不直接 require 主入口；运行态实例一律经 deps getter 取用。
 */

const { shell } = require('electron');
const store = require('./store');
const { createUsage } = require('./usage');
const { createSchedule } = require('./schedule');
const { createDailyPlan } = require('./daily-plan');
const { createSkills } = require('./skills');
const { createTrigger } = require('./trigger');
const { createTeamLayer } = require('./team-layer');
const { createMode } = require('./mode');
const { getRole, listSkillRoles, toPublic, resolveByAlias } = require('./roster');
const workspace = require('../doubao-cli/workspace');

const MAX_LAYER_PETS = 13;

function createExpertTeam(deps) {
  const {
    getSetting, setSetting, getPet, getMainWindow, ensureMainWindow,
    callLLM, getTasks, onModeChange, onCardsChange, log = console,
  } = deps || {};

  const usage = createUsage({ store });
  const schedule = createSchedule({ getTasks });
  const planSvc = createDailyPlan({ store, usage, schedule, callLLM, log });
  const skills = createSkills({ log });

  function notify(channel, payload) {
    try {
      const mw = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (mw && !mw.isDestroyed()) mw.webContents.send(channel, payload);
    } catch (_) {}
  }

  // 单窗口桌宠层：全部豆姐 + 气泡 + 四角信息卡共用一个渲染进程
  const layer = createTeamLayer({
    store,
    log,
    onCardsChange: (open) => {
      notify('expert-team:state-changed', { mode: mode.getMode(), cardsOpen: open });
      if (typeof onCardsChange === 'function') onCardsChange(open);
    },
  });

  const trigger = createTrigger({
    skills,
    usage,
    runner: require('../doubao-cli/runner'),
    emit: (ev) => {
      notify('expert-team:event', ev);
      layer.notifyEvent(ev);
      if (ev && ev.type === 'task' && ev.state === 'finished') {
        syncLayer();
        layer.refresh();
      }
    },
    log,
  });

  const mode = createMode({
    getSetting,
    setSetting,
    getPet,
    getLayer: () => layer,
    onModeChange: (next) => {
      if (next === 'team') syncLayer();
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
    const used = usage.getToday().director || {};
    return toPublic(getRole('director'), {
      alwaysOn: true,
      countToday: Number(used.count) || 0,
      planned: true,
      reason: '',
    });
  }

  /** 上桌名单：助理 + 今日计划前 4 位 + 今天点名呼唤的豆姐 */
  function rosterIds() {
    const plan = planSvc.getTodayCached();
    const ids = ['director'];
    for (const id of (plan && plan.roles) || []) {
      if (ids.length >= 5) break;
      if (getRole(id) && !ids.includes(id)) ids.push(id);
    }
    for (const id of layer.getSummoned()) {
      if (ids.length >= MAX_LAYER_PETS) break;
      if (getRole(id) && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  function rosterState() {
    const plan = planSvc.getTodayCached();
    const stats = usage.getStats();
    const byId = new Map(stats.roles.map((r) => [r.roleId, r]));
    const planned = new Set((plan && plan.roles) || []);
    const summoned = new Set(layer.getSummoned());
    return rosterIds().map((id) => {
      const role = getRole(id);
      const used = byId.get(id) || {};
      const skill = id === 'director' ? null : skills.resolve(role);
      return toPublic(role, {
        planned: id === 'director' || planned.has(id),
        summoned: summoned.has(id),
        countToday: Number(used.countToday) || 0,
        count7: Number(used.count7) || 0,
        reason: id === 'director' ? '' : ((plan && plan.reasons && plan.reasons[id]) || ''),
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
      });
    });
  }

  function layerPayload() {
    return {
      display: layer.displayInfo(),
      layout: layer.getLayout(),
      roster: rosterState(),
      mode: mode.getMode(),
      cardsOpen: layer.isCardsOpen(),
    };
  }

  function syncLayer() {
    layer.sync(layerPayload());
  }

  function getState() {
    const plan = planSvc.getTodayCached();
    return {
      mode: mode.getMode(),
      layerOpen: layer.isOpen(),
      cardsOpen: layer.isCardsOpen(),
      pets: rosterState(),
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
    syncLayer();
    layer.refresh();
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
    layer.markSummoned(role.id);
    if (mode.getMode() !== 'team') mode.setMode('team');
    else layer.open();
    syncLayer();
    layer.refresh();
    const payload = {
      type: 'summon',
      role: toPublic(role, {
        countToday: usage.getStats().roles.find((r) => r.roleId === role.id)?.countToday || 0,
      }),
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

  function toggleCards(show) {
    const open = typeof show === 'boolean' ? show : !layer.isCardsOpen();
    if (open && mode.getMode() !== 'team') mode.setMode('team');
    layer.setCards(open);
    return { ok: true, open };
  }

  function savePetPosition(roleId, x, y) {
    return layer.savePosition(roleId, Number(x), Number(y));
  }

  function resetLayout() {
    layer.resetLayout();
    syncLayer();
    layer.refresh();
    return { ok: true };
  }

  function init() {
    try { skills.list(true); } catch (e) {
      log.warn?.('[ExpertTeam] 技能扫描失败:', e && e.message);
    }
    mode.init();
    if (!planSvc.getTodayCached()) {
      planSvc.generate()
        .then(() => { syncLayer(); layer.refresh(); })
        .catch((e) => log.warn?.('[ExpertTeam] 生成今日计划失败:', e && e.message));
    }
  }

  function dispose() {
    trigger.dispose();
    layer.dispose();
  }

  return {
    init,
    dispose,
    getState,
    layerState: layerPayload,
    refreshPlan,
    triggerRole,
    summon,
    roleDetail,
    recentTasks,
    openTaskDir,
    openSkillDir,
    openMain,
    toggleCards,
    isCardsOpen: () => layer.isCardsOpen(),
    savePetPosition,
    setMode: mode.setMode,
    toggleMode: mode.toggle,
    getMode: mode.getMode,
    isOpen: layer.isOpen,
    setInteractive: (on) => layer.setInteractive(!!on),
    setTyping: (on) => layer.setTyping(!!on),
    usage: { getStats: usage.getStats, getToday: usage.getToday },
    resetLayout,
  };
}

module.exports = { createExpertTeam };
