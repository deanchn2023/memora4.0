'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 宠物窗口受控桥：最小 API，全部动作经主进程路由，渲染层无 Node 能力
contextBridge.exposeInMainWorld('petAPI', {
  // 三按钮 / 双击：唤起主窗口并直达功能
  action: (action) => ipcRenderer.send('pet:action', { action }),
  getConfig: () => ipcRenderer.invoke('pet:get-config'),
  setConfig: (key, value) => ipcRenderer.send('pet:set-config', { key, value }),
  // 面板/气泡/chip 显隐：通知主进程临时扩大窗口（贴猫身窗口始终可点，无需命中上报）
  setExpanded: (need) => ipcRenderer.send('pet:expanded', !!need),
  // 自实现拖拽（不用 -webkit-app-region，与动态穿透兼容）
  dragStart: (pos) => ipcRenderer.send('pet:drag-start', pos),
  dragMove: (pos) => ipcRenderer.send('pet:drag-move', pos),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  // 右键原生菜单 / 隐藏
  showMenu: () => ipcRenderer.send('pet:menu'),
  hide: () => ipcRenderer.send('pet:hide'),
  // 待办 chip 点击（打开面板执行确认）
  chipAction: (payload) => ipcRenderer.send('pet:chip-action', payload || {}),
  // 豆包任务 chip 点击（定位会话并激活豆包工作）
  doubaoOpenTask: (payload) => ipcRenderer.send('doubao:open-task', payload || {}),
  // 打开小忆面板并切到指定 tab（豆包 CLI 任务提醒等）
  openPanel: (payload) => ipcRenderer.invoke('pet:panel-open', payload || {}),
  // 主进程 → 渲染层
  onState: (cb) => ipcRenderer.on('pet:state', (_e, snap) => cb(snap)),
  onConfig: (cb) => ipcRenderer.on('pet:config', (_e, cfg) => cb(cfg)),
  onTaskChip: (cb) => ipcRenderer.on('pet:task-chip', (_e, payload) => cb(payload)),
  // 眼神跟随（主进程光标轮询下发方向）
  onLook: (cb) => ipcRenderer.on('pet:look', (_e, payload) => cb(payload)),
});
