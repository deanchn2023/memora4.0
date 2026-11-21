// ============================================================
// system-ipc.js - 系统壳能力 IPC 收敛层（主进程）
//   system:reveal-path  在 Finder 中显示本地文件/文件夹（不直接打开文件）
// main.js 只需 require 并调用 register()；本文件无业务状态、可在 ready 前安全 require。
// ============================================================
const { ipcMain, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_PATH_LEN = 4096;

/**
 * 归一化本地路径：
 *   · 去掉首尾空白与包裹的反引号 / 中英文引号（正文里常写成 `路径`）
 *   · file:// URI 解码为本地路径
 *   · 展开 ~
 *   · 仅接受绝对路径，其余一律拒绝
 */
function normalizeLocalPath(input) {
  if (typeof input !== 'string') return '';
  let p = input.trim();
  if (!p || p.length > MAX_PATH_LEN) return '';
  p = p.replace(/^[`'"“”‘’]+/, '').replace(/[`'"“”‘’]+$/, '').trim();
  if (!p) return '';
  if (/^file:\/\//i.test(p)) {
    try { p = decodeURIComponent(p.replace(/^file:\/\//i, '')); } catch (_) { return ''; }
  }
  if (p === '~') p = os.homedir();
  else if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
  if (!path.isAbsolute(p)) return '';
  return path.normalize(p);
}

function register() {
  ipcMain.handle('system:reveal-path', async (event, rawPath) => {
    const p = normalizeLocalPath(rawPath);
    if (!p) return { success: false, error: 'INVALID_PATH' };
    if (!fs.existsSync(p)) return { success: false, error: 'NOT_FOUND' };
    try {
      shell.showItemInFolder(p);
      return { success: true, path: p };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register, normalizeLocalPath };
