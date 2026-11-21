'use strict';

/**
 * 桌宠 IPC 收敛层（pet:* 统一注册）
 *
 * 只做通道与 manager 方法的接线；业务与窗口逻辑全部在 PetManager 内。
 * 通过 registerPetIPC(manager) 注入，不 require 主入口，避免循环依赖。
 */

const { ipcMain } = require('electron');

function registerPetIPC(manager) {
  const defs = [
    { channel: 'pet:get-config', kind: 'handle', fn: () => manager.getConfig() },
    {
      channel: 'pet:set-config', kind: 'on',
      fn: (_e, payload) => {
        if (payload && typeof payload.key === 'string') manager.updateSetting(payload.key, payload.value);
      },
    },
    // 设置页使用：写入并返回最新配置（invoke 可拿到结果）
    {
      channel: 'pet:set-option', kind: 'handle',
      fn: (_e, payload) => {
        if (!payload || typeof payload.key !== 'string') return manager.getConfig();
        return manager.updateSetting(payload.key, payload.value);
      },
    },
    { channel: 'pet:set-enabled', kind: 'handle', fn: (_e, enabled) => manager.setEnabled(enabled) },
    { channel: 'pet:get-position', kind: 'handle', fn: () => manager.getPosition() },
    { channel: 'pet:set-initial-position', kind: 'handle', fn: () => manager.setInitialPosition() },
    { channel: 'pet:reset-position', kind: 'handle', fn: () => manager.resetPosition() },
    { channel: 'pet:power-status', kind: 'handle', fn: () => manager.powerStatus() },
    { channel: 'pet:power-sleep', kind: 'handle', fn: (_e, minutes) => manager.scheduleSleep(minutes) },
    { channel: 'pet:power-cancel', kind: 'handle', fn: () => manager.cancelSleep() },
    { channel: 'pet:action', kind: 'on', fn: (_e, payload) => manager.openMainAt(payload && payload.action) },
    // 面板/气泡/chip 显隐：渲染层驱动窗口向上扩高（贴猫身窗口始终可交互）
    { channel: 'pet:expanded', kind: 'on', fn: (_e, need) => manager.setLayerExpanded(need) },
    { channel: 'pet:drag-start', kind: 'on', fn: (_e, p) => manager.startDrag(p) },
    { channel: 'pet:drag-move', kind: 'on', fn: (_e, p) => manager.moveDrag(p) },
    { channel: 'pet:drag-end', kind: 'on', fn: () => manager.finishDrag() },
    { channel: 'pet:menu', kind: 'on', fn: () => manager.popupMenu() },
    { channel: 'pet:hide', kind: 'on', fn: () => manager.hide() },
    // 主窗口番茄钟状态上报（渲染层 localStorage 是状态唯一真实来源，事件驱动零轮询）
    { channel: 'pet:pomodoro-state', kind: 'on', fn: (_e, st) => manager.bus.setFocus(!!(st && st.isRunning)) },
    // 待办新增/完成即时反馈（不依赖批量 DB 同步）
    {
      channel: 'pet:task-event', kind: 'on',
      fn: (_e, p) => {
        if (!p || typeof p.type !== 'string') return;
        if (p.type === 'done') {
          manager.bus.happy('task-done', p.bubble || '完成一个待办，真棒');
        } else if (p.type === 'add') {
          const title = p.title ? String(p.title).slice(0, 16) : '';
          manager.bus.notify('task-add', p.bubble || (title ? `新待办：${title}` : '有新待办'));
        }
      },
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

module.exports = { registerPetIPC };
