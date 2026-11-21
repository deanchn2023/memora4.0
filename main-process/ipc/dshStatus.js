// ============================================================
// dshStatus.js — DSH 只读状态 IPC（知识跟随排队判断）
//
// 通道：dsh:get-status → { success, busy, searchUsed, searchLimit }
// 纯依赖注入：运行态单例经 getter 实时获取，不 require 主入口。
// ============================================================
const { ipcMain } = require('electron');

function register(deps) {
  const ctx = deps || {};

  ipcMain.handle('dsh:get-status', async () => {
    let busy = false;
    try {
      const svc = ctx.getTurnService && ctx.getTurnService();
      busy = !!(svc && svc.isBusy && svc.isBusy());
    } catch (_) {}
    let usage = null;
    try {
      usage = ctx.getSearchUsage && ctx.getSearchUsage();
    } catch (_) {}
    return {
      success: true,
      busy,
      searchUsed: Number(usage?.used) || 0,
      searchLimit: Number(usage?.limit) || 0
    };
  });
}

module.exports = { register };
