'use strict';

/**
 * 桌宠团 IPC 收敛层（expert-team:*）
 *
 * 只做参数校验与转发；业务全部在 main-process/expert-team/*。
 * 桌宠层（单窗口）通过 layer-* 通道读写 roster / 位置 / 穿透 / 焦点。
 */

const { ipcMain } = require('electron');

function registerExpertTeamIPC(manager) {
  if (!manager) return () => {};

  const defs = [
    { channel: 'expert-team:get-state', kind: 'handle', fn: () => manager.getState() },
    { channel: 'expert-team:layer-state', kind: 'handle', fn: () => manager.layerState() },
    { channel: 'expert-team:refresh-plan', kind: 'handle', fn: () => manager.refreshPlan() },
    {
      channel: 'expert-team:set-mode', kind: 'handle',
      fn: (_e, payload) => manager.setMode(payload && payload.mode === 'team' ? 'team' : 'pet'),
    },
    { channel: 'expert-team:close', kind: 'handle', fn: () => manager.setMode('pet') },
    {
      channel: 'expert-team:trigger', kind: 'handle',
      fn: (_e, payload) => {
        if (!payload || typeof payload !== 'object') return { ok: false, error: 'BAD_PAYLOAD' };
        return manager.triggerRole({
          roleId: String(payload.roleId || ''),
          prompt: String(payload.prompt || ''),
          confirmed: payload.confirmed === true,
        });
      },
    },
    {
      channel: 'expert-team:summon', kind: 'handle',
      fn: (_e, payload) => manager.summon(payload && payload.text),
    },
    { channel: 'expert-team:usage', kind: 'handle', fn: () => manager.usage.getStats() },
    {
      channel: 'expert-team:role-detail', kind: 'handle',
      fn: (_e, payload) => manager.roleDetail(payload && payload.roleId),
    },
    {
      channel: 'expert-team:tasks', kind: 'handle',
      fn: (_e, payload) => manager.recentTasks(Number(payload && payload.limit) || 12),
    },
    {
      channel: 'expert-team:open-task', kind: 'handle',
      fn: (_e, payload) => manager.openTaskDir(payload && payload.taskId),
    },
    {
      channel: 'expert-team:open-skill', kind: 'handle',
      fn: (_e, payload) => manager.openSkillDir(payload && payload.roleId),
    },
    { channel: 'expert-team:open-main', kind: 'handle', fn: () => manager.openMain() },
    { channel: 'expert-team:reset-layout', kind: 'handle', fn: () => manager.resetLayout() },
    {
      channel: 'expert-team:cards-toggle', kind: 'handle',
      fn: (_e, payload) => manager.toggleCards(payload && payload.show),
    },

    // ── 单窗口桌宠层 ──
    {
      channel: 'expert-team:layer-save-position', kind: 'handle',
      fn: (_e, payload) => manager.savePetPosition(
        payload && payload.roleId,
        payload && payload.x,
        payload && payload.y,
      ),
    },
    {
      channel: 'expert-team:layer-interactive', kind: 'on',
      fn: (_e, on) => manager.setInteractive(!!on),
    },
    {
      channel: 'expert-team:layer-typing', kind: 'on',
      fn: (_e, on) => manager.setTyping(!!on),
    },
  ];

  for (const d of defs) {
    if (d.kind === 'handle') ipcMain.handle(d.channel, d.fn);
    else ipcMain.on(d.channel, d.fn);
  }

  return function dispose() {
    for (const d of defs) {
      if (d.kind === 'handle') ipcMain.removeHandler(d.channel);
      else ipcMain.removeListener(d.channel, d.fn);
    }
  };
}

module.exports = { registerExpertTeamIPC };
