'use strict';

/**
 * 豆包工作 IPC 收敛层（doubao:*）
 *
 * 只做通道与服务方法接线；业务全部在 main-process/doubao/*。
 * 运行态服务经 getService() 在调用时获取，避免模块加载时快照。
 */

const { ipcMain } = require('electron');

function registerDoubaoIPC(deps) {
  const getService = () => (deps && deps.getService ? deps.getService() : null);
  const noService = { ok: false, reason: 'not-ready' };

  const defs = [
    {
      channel: 'doubao:get-status',
      kind: 'handle',
      fn: () => {
        const service = getService();
        return service ? service.getStatus() : { available: false, connected: false, enabled: false, pending: 0, noteId: null, lastError: 'not-ready' };
      },
    },
    {
      channel: 'doubao:connect',
      kind: 'handle',
      fn: () => {
        const service = getService();
        return service ? service.requestConnect() : noService;
      },
    },
    {
      channel: 'doubao:restart',
      kind: 'handle',
      fn: () => {
        const service = getService();
        return service ? service.requestRestart() : noService;
      },
    },
    {
      channel: 'doubao:set-enabled',
      kind: 'handle',
      fn: (_e, enabled) => {
        const service = getService();
        return service ? service.setEnabled(!!enabled) : noService;
      },
    },
    {
      channel: 'doubao:digest-now',
      kind: 'handle',
      fn: () => {
        const service = getService();
        return service ? service.digestNow() : noService;
      },
    },
    {
      channel: 'doubao:open-task',
      kind: 'on',
      fn: (_e, payload) => {
        const service = getService();
        if (!service) return;
        const id = payload && (payload.sessionId || payload.taskId);
        if (!id) return;
        try { service.openTask(id).catch(() => {}); } catch (_) {}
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

module.exports = { registerDoubaoIPC };
