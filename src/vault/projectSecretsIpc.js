/**
 * src/vault/projectSecretsIpc.js
 * 研发库·工程密钥档案 IPC（engineering:secrets:*）
 *
 * 与 vault-ipc 解耦：独立注册，避免继续向 541 行的 vault-ipc.js 追加业务。
 * 所有通道统一返回 { ok: true, data } / { ok: false, error, waitMs? }。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, app } = require('electron');

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: (e && (e.code || e.message)) || 'ERROR', waitMs: e && e.waitMs };
    }
  });
}

function register({ getVaultAccess, projectSecrets, getStore } = {}) {
  function access() {
    const a = getVaultAccess ? getVaultAccess() : null;
    if (!a) {
      const e = new Error('VAULT_UNAVAILABLE');
      e.code = 'VAULT_UNAVAILABLE';
      throw e;
    }
    return a;
  }

  function secrets() {
    const s = projectSecrets;
    if (!s) {
      const e = new Error('SECRETS_UNAVAILABLE');
      e.code = 'SECRETS_UNAVAILABLE';
      throw e;
    }
    return s;
  }

  /* ---- 解锁门 ---- */
  handle('engineering:secrets:status', () => access().status());
  handle('engineering:secrets:setup', (payload) => access().setup(payload && payload.password));
  handle('engineering:secrets:unlock', (payload) => access().unlockWithPassword(payload && payload.password));
  handle('engineering:secrets:touchid', () => access().unlockWithTouchID());
  handle('engineering:secrets:lock', () => access().lock());

  /* ---- 档案 ---- */
  handle('engineering:secrets:list', (payload) => {
    const projectId = payload && typeof payload === 'object' ? payload.projectId : payload;
    return secrets().listProfiles(projectId || '');
  });

  handle('engineering:secrets:get', (payload) => {
    const entryId = payload && typeof payload === 'object' ? payload.entryId || payload.id : payload;
    if (!entryId) throw new Error('ENTRY_ID_REQUIRED');
    return secrets().getProfile(entryId);
  });

  handle('engineering:secrets:save', (payload = {}) => secrets().saveProfile(payload));

  /* ---- 全局密钥（跨工程） ---- */
  handle('engineering:secrets:overview', () => {
    const projects = getStore ? (getStore().listProjects() || []) : [];
    const names = new Map(projects.map(p => [p.id, p.name]));
    return secrets().listSecretItems({}).map(item => Object.assign({}, item, {
      projectName: item.projectName || names.get(item.projectId) || '',
    }));
  });

  handle('engineering:secrets:update', (payload = {}) => secrets().propagateUpdate(payload));

  handle('engineering:secrets:import', (payload = {}) => secrets().importItems(payload));

  handle('engineering:secrets:delete', (payload = {}) => secrets().deleteProfiles(payload));

  /** 导出 JSON：由主进程弹保存框并写文件，值为用户主动导出，审计只记动作 */
  handle('engineering:secrets:export-json', async (payload = {}) => {
    const data = payload && payload.data && typeof payload.data === 'object' ? payload.data : null;
    if (!data) throw new Error('DATA_REQUIRED');
    let defaultDir = '';
    try { defaultDir = app.getPath('downloads'); } catch (_) { defaultDir = ''; }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const defaultName = String(payload.filename || ('memora-secrets-' + stamp + '.json'));
    const picked = await dialog.showSaveDialog({
      title: 'Export secrets JSON',
      defaultPath: defaultDir ? path.join(defaultDir, defaultName) : defaultName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePath) return { canceled: true };
    fs.writeFileSync(picked.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
    try {
      secrets().recordAudit({
        action: 'secrets-export',
        projectId: payload.projectId || '',
        environment: payload.environment || '',
      });
    } catch (_) { /* 审计失败不阻断导出 */ }
    return { canceled: false, file: picked.filePath };
  });

  /* ---- 动作审计（只接收定位字段，不接收值） ---- */
  handle('engineering:secrets:audit', (payload = {}) => secrets().recordAudit({
    action: payload.action,
    projectId: payload.projectId,
    environment: payload.environment,
    entryId: payload.entryId,
    key: payload.key,
  }));
}

module.exports = { register };
