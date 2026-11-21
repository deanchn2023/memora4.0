'use strict';

/**
 * 配置域 IPC（renderer ↔ main）
 *
 * 仅做参数透传；校验、审计、生效全部在 config/service.js。
 * 渲染层（关于页 / 设置页）通过 preload 暴露的 config.* 调用。
 */
function registerConfigIPC({ ipcMain, getService }) {
  const service = () => {
    const s = getService && getService();
    if (!s) throw new Error('配置服务尚未就绪');
    return s;
  };

  ipcMain.handle('config:list-schema', (_event, opts) => service().listSchema(opts || {}));
  ipcMain.handle('config:get-values', (_event, opts) => service().getValues(opts || {}));
  ipcMain.handle('config:set-values', (_event, opts) => service().setValues({ ...(opts || {}), source: 'ui' }));
  ipcMain.handle('config:reset-values', (_event, opts) => service().resetValues({ ...(opts || {}), source: 'ui' }));
  ipcMain.handle('config:audit', (_event, opts) => service().auditList(opts && opts.limit));
}

module.exports = { registerConfigIPC };
