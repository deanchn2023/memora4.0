'use strict';

/**
 * 桌宠团窗口 preload：只暴露白名单 IPC，不暴露 Node / 文件系统 / CLI。
 */

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => {
    try { callback(payload); } catch (_) {}
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('expertTeam', {
  getState: () => ipcRenderer.invoke('expert-team:get-state'),
  refreshPlan: () => ipcRenderer.invoke('expert-team:refresh-plan'),
  setMode: (mode) => ipcRenderer.invoke('expert-team:set-mode', { mode }),
  close: () => ipcRenderer.invoke('expert-team:close'),
  trigger: (payload) => ipcRenderer.invoke('expert-team:trigger', payload || {}),
  summon: (payload) => ipcRenderer.invoke('expert-team:summon', payload || {}),
  usage: () => ipcRenderer.invoke('expert-team:usage'),
  roleDetail: (payload) => ipcRenderer.invoke('expert-team:role-detail', payload || {}),
  tasks: (payload) => ipcRenderer.invoke('expert-team:tasks', payload || {}),
  openTask: (payload) => ipcRenderer.invoke('expert-team:open-task', payload || {}),
  openSkill: (payload) => ipcRenderer.invoke('expert-team:open-skill', payload || {}),
  openMain: () => ipcRenderer.invoke('expert-team:open-main'),
  resetLayout: () => ipcRenderer.invoke('expert-team:reset-layout'),
  setInteractive: (on) => ipcRenderer.send('expert-team:set-interactive', !!on),
  setTyping: (on) => ipcRenderer.send('expert-team:set-typing', !!on),
  onEvent: (callback) => subscribe('expert-team:event', callback),
  onStateChanged: (callback) => subscribe('expert-team:state-changed', callback),
});
