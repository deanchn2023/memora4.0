'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 面板窗口受控桥：白名单 API，渲染层无 Node 能力
contextBridge.exposeInMainWorld('panelAPI', {
  // 对话
  chatSend: (payload) => ipcRenderer.invoke('agent:chat:send', payload),
  chatStop: (payload) => ipcRenderer.invoke('agent:chat:stop', payload),
  chatNewSession: () => ipcRenderer.invoke('agent:chat:new-session'),
  chatHistory: (payload) => ipcRenderer.invoke('agent:chat:history', payload || {}),
  saveChatAttachment: (payload) => ipcRenderer.invoke('agent:chat:save-attachment', payload || {}),
  chatAttachPaths: (payload) => ipcRenderer.invoke('agent:chat:attach-paths', payload || {}),
  onChatStream: (cb) => ipcRenderer.on('agent:chat:stream', (_e, d) => cb(d)),

  // 文件检索（本机 + 豆包归档/产物）
  search: (payload) => ipcRenderer.invoke('agent:search', payload || {}),
  searchRoots: () => ipcRenderer.invoke('agent:search:roots'),
  searchOpen: (payload) => ipcRenderer.invoke('agent:search:open', payload || {}),
  searchClipboard: (payload) => ipcRenderer.invoke('agent:search:clipboard', payload || {}),

  // 豆包任务（CLI + 桌面端输出物）
  doubaoStatus: (payload) => ipcRenderer.invoke('doubao-cli:status', payload || {}),
  doubaoList: (payload) => ipcRenderer.invoke('doubao-cli:list', payload || {}),
  doubaoDetail: (payload) => ipcRenderer.invoke('doubao-cli:detail', payload || {}),
  doubaoRun: (payload) => ipcRenderer.invoke('doubao-cli:run', payload || {}),
  doubaoCancel: (payload) => ipcRenderer.invoke('doubao-cli:cancel', payload || {}),
  doubaoApprove: (payload) => ipcRenderer.invoke('doubao-cli:approve', payload || {}),
  doubaoArchive: (payload) => ipcRenderer.invoke('doubao-cli:archive', payload || {}),
  doubaoDelete: (payload) => ipcRenderer.invoke('doubao-cli:delete', payload || {}),
  doubaoOpen: (payload) => ipcRenderer.invoke('doubao-cli:open', payload || {}),
  doubaoOpenLink: (payload) => ipcRenderer.invoke('doubao-cli:open-link', payload || {}),
  doubaoArchiveDesktop: (payload) => ipcRenderer.invoke('doubao-cli:archive-desktop', payload || {}),
  doubaoOpenDesktop: (payload) => ipcRenderer.invoke('doubao-cli:open-desktop', payload || {}),
  doubaoPickFiles: () => ipcRenderer.invoke('doubao-cli:pick-files', {}),
  doubaoSearchArtifacts: (payload) => ipcRenderer.invoke('doubao-cli:artifacts-search', payload || {}),
  doubaoSearchDocs: (payload) => ipcRenderer.invoke('doubao-cli:docs-search', payload || {}),
  doubaoOpenPath: (payload) => ipcRenderer.invoke('doubao-cli:open-path', payload || {}),
  onDoubaoChanged: (cb) => ipcRenderer.on('doubao-cli:changed', (_e, d) => cb(d)),

  // 复制文本（复用主进程通用剪贴板通道）
  copyText: (text) => ipcRenderer.invoke('write-clipboard-text', String(text == null ? '' : text)),

  // 桌宠形象（面板头像跟随当前形象）
  getPetConfig: () => ipcRenderer.invoke('pet:get-config'),

  // 窗口与设置
  closePanel: () => ipcRenderer.send('pet:panel-close'),
  minimizePanel: () => ipcRenderer.send('pet:panel-minimize'),
  toggleMaximizePanel: () => ipcRenderer.invoke('pet:panel-maximize'),
  onWindowState: (cb) => ipcRenderer.on('panel:window-state', (_e, d) => cb(d)),
  setOption: (key, value) => ipcRenderer.invoke('pet:set-option', { key, value }),
  onSeed: (cb) => ipcRenderer.on('panel:seed', (_e, d) => cb(d)),
});
