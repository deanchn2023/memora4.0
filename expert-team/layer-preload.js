'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 豆姐桌宠层受控桥：只暴露白名单能力，业务全部经主进程 expert-team 管理器
contextBridge.exposeInMainWorld('layerApi', {
  state: () => ipcRenderer.invoke('expert-team:layer-state'),
  getState: () => ipcRenderer.invoke('expert-team:get-state'),
  trigger: (payload) => ipcRenderer.invoke('expert-team:trigger', payload || {}),
  summon: (text) => ipcRenderer.invoke('expert-team:summon', { text }),
  refreshPlan: () => ipcRenderer.invoke('expert-team:refresh-plan'),
  tasks: (payload) => ipcRenderer.invoke('expert-team:tasks', payload || {}),
  openTask: (taskId) => ipcRenderer.invoke('expert-team:open-task', { taskId }),
  openMain: () => ipcRenderer.invoke('expert-team:open-main'),
  toggleCards: (show) => ipcRenderer.invoke('expert-team:cards-toggle', { show: !!show }),
  savePosition: (payload) => ipcRenderer.invoke('expert-team:layer-save-position', payload || {}),
  resetPositions: () => ipcRenderer.invoke('expert-team:reset-layout'),
  setInteractive: (on) => ipcRenderer.send('expert-team:layer-interactive', !!on),
  setTyping: (on) => ipcRenderer.send('expert-team:layer-typing', !!on),
  onRoster: (cb) => ipcRenderer.on('expert-team:layer-roster', (_e, p) => cb(p || {})),
  onRefresh: (cb) => ipcRenderer.on('expert-team:layer-refresh', () => cb()),
  onCards: (cb) => ipcRenderer.on('expert-team:layer-cards', (_e, p) => cb(p || {})),
  onDisplay: (cb) => ipcRenderer.on('expert-team:layer-display', (_e, p) => cb(p || {})),
  onReset: (cb) => ipcRenderer.on('expert-team:layer-reset', () => cb()),
  onEvent: (cb) => ipcRenderer.on('expert-team:layer-event', (_e, p) => cb(p || {})),
});
