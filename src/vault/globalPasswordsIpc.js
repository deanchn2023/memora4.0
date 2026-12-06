/**
 * src/vault/globalPasswordsIpc.js
 * 全部密码 IPC（engineering:passwords:*）
 *
 * 与工程密钥 IPC 解耦；统一返回 { ok: true, data } / { ok: false, error }。
 * 文件选择/导出均由主进程完成，导出文件权限 0600；审计只记动作。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, app } = require('electron');
const csv = require('./globalPasswordsCsv');

const MAX_CSV_BYTES = 5 * 1024 * 1024;

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: (e && (e.code || e.message)) || 'ERROR' };
    }
  });
}

function register({ globalPasswords } = {}) {
  function passwords() {
    if (!globalPasswords) throw fail('PASSWORDS_UNAVAILABLE');
    return globalPasswords;
  }

  handle('engineering:passwords:list', () => passwords().list());
  handle('engineering:passwords:preview', (payload = {}) => passwords().previewImport(payload));
  handle('engineering:passwords:import', (payload = {}) => passwords().importItems(payload));
  handle('engineering:passwords:remove', (payload = {}) => passwords().removeItem(payload));

  /* 选择 CSV 并在主进程解析；返回解析结果供渲染层预览，用户确认后才写入加密库 */
  handle('engineering:passwords:pick-csv', async () => {
    let defaultDir = '';
    try { defaultDir = app.getPath('downloads'); } catch (_) { defaultDir = ''; }
    const picked = await dialog.showOpenDialog({
      title: 'Import passwords CSV',
      defaultPath: defaultDir || undefined,
      properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { canceled: true };
    const file = picked.filePaths[0];
    let stat;
    try { stat = fs.statSync(file); } catch (_) { throw fail('FILE_NOT_FOUND'); }
    if (stat.size > MAX_CSV_BYTES) throw fail('FILE_TOO_LARGE');
    const parsed = csv.parseCsv(fs.readFileSync(file, 'utf8'));
    return {
      canceled: false,
      filename: path.basename(file),
      items: parsed.items,
      invalid: parsed.invalid,
    };
  });

  /* 导出明文 CSV（用户主动触发），保存位置由主进程弹窗选择 */
  handle('engineering:passwords:export-csv', async () => {
    const data = passwords().list();
    const items = Array.isArray(data && data.items) ? data.items : [];
    if (!items.length) return { empty: true, count: 0 };
    let defaultDir = '';
    try { defaultDir = app.getPath('downloads'); } catch (_) { defaultDir = ''; }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const defaultName = 'memora-passwords-' + stamp + '.csv';
    const picked = await dialog.showSaveDialog({
      title: 'Export passwords CSV',
      defaultPath: defaultDir ? path.join(defaultDir, defaultName) : defaultName,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (picked.canceled || !picked.filePath) return { canceled: true };
    fs.writeFileSync(picked.filePath, csv.toCsv(items), { mode: 0o600 });
    try { passwords().recordAudit({ action: 'passwords-export' }); } catch (_) { /* 审计失败不阻断导出 */ }
    return { canceled: false, file: picked.filePath, count: items.length };
  });

  /* 动作审计：只接收动作名，不接收、不记录任何密码值 */
  handle('engineering:passwords:audit', (payload = {}) => passwords().recordAudit({
    action: payload.action,
  }));
}

module.exports = { register };
