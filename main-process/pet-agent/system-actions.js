'use strict';

/**
 * 系统快捷操作：一键关闭所有文件夹窗口
 *
 * 仅关闭 Finder / 资源管理器的文件夹窗口，不动文件本身，
 * 也不影响 Memora 自己的窗口与已打开的文档应用。
 */

const { execFile } = require('child_process');

const OSASCRIPT_TIMEOUT_MS = 8000;

function run(cmd, args, timeout = OSASCRIPT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function closeMacFolderWindows() {
  // 先数窗口，再关闭；关闭失败时仍可返回数量用于文案
  const counted = await run('osascript', ['-e', 'tell application "Finder" to count windows']);
  if (counted.err) {
    const msg = `${counted.stderr} ${counted.err.message || ''}`;
    // TCC 自动化权限被拒绝（-1743）
    if (/-1743|not authorized|Not authorized/.test(msg)) {
      return { closed: false, reason: 'PERMISSION', error: '需要「系统设置 → 隐私与安全性 → 自动化」允许 Memora 控制「访达」' };
    }
    return { closed: false, reason: 'OSASCRIPT_ERROR', error: msg.trim().slice(0, 200) };
  }

  let count = 0;
  try { count = parseInt(String(counted.stdout).trim(), 10) || 0; } catch (_) {}

  if (count === 0) return { closed: true, count: 0 };

  const closed = await run('osascript', ['-e', 'tell application "Finder" to close every window']);
  if (closed.err) {
    const msg = `${closed.stderr} ${closed.err.message || ''}`;
    if (/-1743|not authorized|Not authorized/.test(msg)) {
      return { closed: false, reason: 'PERMISSION', error: '需要「系统设置 → 隐私与安全性 → 自动化」允许 Memora 控制「访达」' };
    }
    return { closed: false, reason: 'OSASCRIPT_ERROR', error: msg.trim().slice(0, 200) };
  }
  return { closed: true, count };
}

async function closeWindowsFolderWindows() {
  const ps = [
    '$shell = New-Object -ComObject Shell.Application',
    '$wins = @($shell.Windows())',
    '$n = 0',
    'foreach ($w in $wins) { try { $w.Quit(); $n++ } catch {} }',
    'Write-Output $n',
  ].join('; ');
  const res = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], 10000);
  if (res.err) {
    return { closed: false, reason: 'POWERSHELL_ERROR', error: String(res.stderr || res.err.message).slice(0, 200) };
  }
  const count = parseInt(String(res.stdout).trim(), 10) || 0;
  return { closed: true, count };
}

async function closeFolderWindows() {
  if (process.platform === 'darwin') return closeMacFolderWindows();
  if (process.platform === 'win32') return closeWindowsFolderWindows();
  return { closed: false, reason: 'UNSUPPORTED' };
}

module.exports = { closeFolderWindows };
