// ============================================================
// linkHelper.js - 跨平台零副本链接层（NP1，主进程）
//
// 收敛文档库所有“建立引用”的动作，屏蔽平台 / 权限差异：
//   - macOS / Linux：fs.symlink（dir / file 自动判型）
//   - Windows：优先目录 junction / 文件 symlink；EPERM（无开发者模式/
//     非管理员）降级为 .lnk（PowerShell WScript.Shell）；仍失败 → 路径索引
//
// 设计原则：
//   - 绝不复制文件本体；
//   - 已存在目标不覆盖（抛 EEXIST）；
//   - 权限不足时尽量降级，只有“索引模式”（不产出磁盘链接）这一安全兜底，
//     由上层在 DB 中保留路径记录。
// ============================================================

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// 测试钩子：强制 symlink 报指定错误（如 EPERM），用于验证降级路径
let _forceError = null;
function __setForceError(code) { _forceError = code || null; }

/** 当前平台能力（同步启发式；不做写探测） */
function linkCapability() {
  switch (process.platform) {
    case 'darwin':
    case 'linux':
      return { platform: process.platform, mode: 'symlink', elevated: false };
    case 'win32':
      // 目录用 junction 通常无需特权；文件 symlink 可能 EPERM，故默认 junction，
      // makeLink 时按目标类型再决定 symlink / lnk。
      return { platform: 'win32', mode: 'junction', elevated: false };
    default:
      return { platform: process.platform, mode: 'index', elevated: false };
  }
}

/** 目标是目录还是普通文件（跟随链接判型） */
function targetKind(target) {
  const st = fs.statSync(target);
  return st.isDirectory() ? 'dir' : 'file';
}

function exists(target) {
  try { fs.lstatSync(target); return true; } catch (e) { return false; }
}

/** Windows：用 PowerShell + WScript.Shell 建立 .lnk 快捷方式 */
function createWindowsShortcut(target, lnkPath) {
  const q = (s) => String(s).replace(/'/g, "''");
  const ps =
    "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('" + q(lnkPath) + "');" +
    "$s.TargetPath='" + q(target) + "';$s.Save()";
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps],
    { stdio: 'ignore', windowsHide: true });
  return exists(lnkPath);
}

/**
 * 建立指向 target 的链接 linkPath。
 * @returns {{mode:'symlink'|'junction'|'lnk'|'index', linkPath:string|null}}
 *   mode==='index' 表示权限不足，未在磁盘产出链接（调用方仅保留路径索引）。
 * @throws  目标已存在（EEXIST）、目标不存在（ENOENT）等不可降级错误。
 */
function makeLink(target, linkPath /*, opts */) {
  if (!fs.existsSync(target)) {
    const e = new Error('LINK_TARGET_NOT_FOUND: ' + target);
    e.code = 'ENOENT'; throw e;
  }
  if (exists(linkPath)) {
    const e = new Error('LINK_PATH_EXISTS: ' + linkPath);
    e.code = 'EEXIST'; throw e;
  }
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });

  const platform = process.platform;

  // ---- POSIX（macOS / Linux）----
  if (platform === 'darwin' || platform === 'linux') {
    try {
      if (_forceError) { const e = new Error('forced ' + _forceError); e.code = _forceError; throw e; }
      fs.symlinkSync(target, linkPath, targetKind(target));
      return { mode: 'symlink', linkPath };
    } catch (e) {
      if (e.code === 'EPERM') {
        // POSIX 一般不会发生；权限被限时安全降级为索引模式，绝不抛断流程
        return { mode: 'index', linkPath: null };
      }
      throw e;
    }
  }

  // ---- Windows ----
  if (platform === 'win32') {
    const kind = targetKind(target);
    // 目录：优先 junction（无需特权）；文件：尝试 file symlink
    const winType = kind === 'dir' ? 'junction' : 'file';
    try {
      if (_forceError) { const e = new Error('forced ' + _forceError); e.code = _forceError; throw e; }
      fs.symlinkSync(target, linkPath, winType);
      return { mode: kind === 'dir' ? 'junction' : 'symlink', linkPath };
    } catch (e) {
      if (e.code !== 'EPERM') throw e;
      // 降级 1：.lnk 快捷方式
      try {
        if (createWindowsShortcut(target, linkPath)) return { mode: 'lnk', linkPath };
      } catch (e2) { /* continue */ }
      // 降级 2：路径索引模式
      return { mode: 'index', linkPath: null };
    }
  }

  // 未知平台：仅索引
  return { mode: 'index', linkPath: null };
}

/** 读取链接指向（非链接或失败返回 null） */
function readLink(linkPath) {
  try { return fs.readlinkSync(linkPath); } catch (e) { return null; }
}

/**
 * 判定链接是否断裂：lstat 为符号链接，但其指向的目标不存在。
 * Windows junction 也以 isSymbolicLink 报告。
 */
function isBroken(linkPath) {
  let lst;
  try { lst = fs.lstatSync(linkPath); } catch (e) { return false; }
  if (!lst.isSymbolicLink()) return false;
  try {
    const st = fs.statSync(linkPath); // 跟随；目标不存在会抛
    return !st;
  } catch (e) {
    return true;
  }
}

module.exports = {
  makeLink,
  linkCapability,
  isBroken,
  readLink,
  targetKind,
  __setForceError,
};
