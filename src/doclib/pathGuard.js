// ============================================================
// pathGuard.js - 归档源路径安全守卫（主进程，纯函数、可单测）
//
// 目的：归档（移动 / 建链）前，从根上杜绝破坏系统的可能：
//   1. 危险“源根目录”硬拦截：/ 、/System、/Library、/usr、/Applications、
//      用户主目录本身、~/Library、应用/程序安装目录等，绝不允许作为整理源。
//   2. 遍历时剪枝：系统目录、程序目录、代码目录（node_modules/.git/venv/
//      build/dist/.app 等）一律跳过，不产生候选、不移动、不建链。
//   3. 支持用户自定义拦截目录（config.blockDirs / pruneDirNames）。
//
// 纯 Node（path/fs/os），不依赖 Electron，便于 harness 单测。
// ============================================================

const path = require('path');
const fs = require('fs');
const os = require('os');

/* ---------- 危险源根（按平台）：选择这些目录做整理源 → 直接拒绝 ---------- */

// 各平台统一的绝对前缀（realpath 后比较）
const DANGEROUS_PREFIXES_COMMON = [
  '/',           // 根目录（精确匹配，见 isDangerousRoot）
  '/system', '/library', '/usr', '/bin', '/sbin', '/etc', '/var',
  '/private', '/dev', '/cores', '/opt',
  '/applications',
  '/network', '/volumes',
];

// macOS 特殊挂载点（根下），命中即危险
const MAC_VOLUME_DATA = '/system/volumes/macintosh hd';

/* ---------- 遍历时始终剪枝的目录名（小写集合） ---------- */

// 系统 / 隐藏关键
const PRUNE_NAMES_SYSTEM = new Set([
  '$recycle.bin', 'system volume information', 'windows', 'system32',
  'boot', 'efi', 'recovery', 'programdata', 'program files', 'program files (x86)',
  'perflogs', 'drivers', 'etc', 'var', 'proc', 'sys',
]);

// 代码 / 工程目录
const PRUNE_NAMES_CODE = new Set([
  'node_modules', '.git', '.svn', '.hg', '.bzr',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox',
  'venv', '.venv', 'env', '.env', 'virtualenv', '.idea', '.vscode',
  'build', 'dist', 'out', 'target', 'bin', 'obj',
  'coverage', '.gradle', '.cargo', 'vendor', 'packages',
]);

// 程序 / 应用包识别

const APP_BUNDLE_EXTS = new Set(['.app', '.framework', '.kext', '.plugin', '.bundle', '.wdgt']);

/* ---------- 代码文件（按扩展名，小写集合）：一律不整理 ---------- */

const CODE_EXT = new Set([
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'svelte',
  'py', 'pyw', 'ipynb',
  'go', 'java', 'kt', 'kts', 'scala', 'groovy',
  'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'cs', 'rs', 'rb', 'php',
  'swift', 'm', 'mm',
  'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'sql', 'r', 'lua', 'dart', 'pl', 'pm',
  'ex', 'exs', 'erl', 'hs', 'jl', 'clj', 'cljs',
  'vb', 'fs', 'fsx',
  'asm', 's', 'f', 'f90', 'f95',
  'lisp', 'lsp', 'scm', 'v', 'zig', 'sol', 'gradle', 'proto',
]);

/* 代码工程根的工程文件扩展名：出现即强烈指示工程根 */
const CODE_ROOT_EXT = new Set([
  'sln', 'csproj', 'vcxproj', 'vcproj', 'xcodeproj', 'xcworkspace',
]);

/* 代码工程根标记文件名（小写；含隐藏 .git） */
const CODE_ROOT_MARKERS = new Set([
  'package.json', 'tsconfig.json', 'jsconfig.json',
  'requirements.txt', 'pipfile', 'setup.py', 'pyproject.toml',
  'go.mod', 'cargo.toml', 'pom.xml',
  'build.gradle', 'build.gradle.kts', 'settings.gradle',
  'composer.json', 'gemfile', 'cmakelists.txt', 'makefile', 'gnumakefile',
  '.git', '.hg', '.svn',
]);

/* 明确非代码的扩展名（文档 / 图片 / 音视频 / 压缩包）：直接保留，不问 LLM */
const KNOWN_NONCODE_EXT = new Set([
  // 文档
  'doc', 'docx', 'pdf', 'txt', 'md', 'markdown', 'rtf', 'odt',
  'pages', 'key', 'numbers', 'xls', 'xlsx', 'csv', 'ppt', 'pptx',
  'epub', 'tex', 'log', 'json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'xml', 'html', 'htm',
  // 图片
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'tiff', 'ico', 'raw', 'psd', 'ai',
  // 音频
  'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'aiff', 'amr',
  // 视频
  'mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv', 'm4v', 'mpg', 'mpeg',
  // 压缩包
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz',
]);

function fileExt(name) { return path.extname(String(name || '')).replace(/^\./, '').toLowerCase(); }

function isCodeFileName(name) { return CODE_EXT.has(fileExt(name)); }

/** 目录是否含代码工程根标记：entryNames 为本层全部条目名（含隐藏条目） */
function dirHasCodeRootMarker(entryNames) {
  for (const n of entryNames) {
    if (CODE_ROOT_MARKERS.has(String(n).toLowerCase())) return true;
    if (CODE_ROOT_EXT.has(fileExt(n))) return true;
  }
  return false;
}

/**
 * 名称是否“是否代码不明确”：既非已知代码、又非已知非代码，或无扩展名。
 * 此类文件交给大模型判断；模型不确定则跳过。
 */
function isAmbiguousName(name) {
  const e = fileExt(name);
  if (!e) return true;
  return !CODE_EXT.has(e) && !KNOWN_NONCODE_EXT.has(e);
}


/* ---------- 工具 ---------- */

function realOrResolve(p) {
  const r = path.resolve(String(p || ''));
  try { return fs.realpathSync(r); } catch (e) { return r; }
}

function unixLower(p) { return String(p).toLowerCase(); }

/**
 * 判定一个绝对路径是否是“危险源根”（精确等于关键目录，或位于其下）。
 * opts: { home, platform }
 */
function isDangerousRoot(absPath, opts = {}) {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const t = realOrResolve(absPath);
  const tl = unixLower(t);

  // 根目录本体
  if (t === '/') return { dangerous: true, reason: 'ROOT_FS' };

  // 常见系统前缀（位于其下即危险）
  for (const pre of DANGEROUS_PREFIXES_COMMON) {
    if (pre === '/') continue;
    if (tl === pre || tl.startsWith(pre + '/')) return { dangerous: true, reason: 'SYSTEM_PREFIX:' + pre };
  }
  if (tl === unixLower(MAC_VOLUME_DATA) || tl.startsWith(unixLower(MAC_VOLUME_DATA) + '/')) {
    return { dangerous: true, reason: 'MAC_SYSTEM_VOLUME' };
  }

  // Windows 盘符根（如 C:\）本体
  if (platform === 'win32' && /^[a-z]:\\?$/i.test(t)) {
    return { dangerous: true, reason: 'DRIVE_ROOT' };
  }

  // 用户主目录本体，及其系统子目录
  const homeReal = realOrResolve(home);
  if (t === homeReal) return { dangerous: true, reason: 'HOME_DIR' };
  const homeSys = ['library', 'applications', '.trash', 'movies', 'music', 'pictures'];
  for (const sub of homeSys) {
    const p = path.join(homeReal, sub);
    if (t === p || t.startsWith(p + path.sep)) {
      // 注意：movies/music/pictures 常含用户真实素材，但属系统管理库目录，
      // 默认仍拦截（用户显式授权根可放行该子路径）。
      return { dangerous: true, reason: 'HOME_SYSTEM:' + sub };
    }
  }

  // .app 等程序包内部
  const segs = t.split(path.sep);
  for (const s of segs) {
    const ext = path.extname(s).toLowerCase();
    if (APP_BUNDLE_EXTS.has(ext)) return { dangerous: true, reason: 'APP_BUNDLE' };
  }

  return { dangerous: false };
}

/**
 * 遍历时是否剪枝某个目录。
 * name: 目录名；absPath: 该目录绝对路径
 * opts: { config, platform, home }
 * 返回 { prune, reason }
 */
function shouldPruneDir(name, absPath, opts = {}) {
  const nl = unixLower(name);

  if (PRUNE_NAMES_SYSTEM.has(nl)) return { prune: true, reason: 'SYSTEM_DIR' };
  if (PRUNE_NAMES_CODE.has(nl)) return { prune: true, reason: 'CODE_DIR' };

  // .app/Contents 之类：父目录是程序包时，其内部整体剪枝
  const parent = path.dirname(String(absPath || ''));
  if (nl === 'contents' && APP_BUNDLE_EXTS.has(path.extname(parent))) {
    return { prune: true, reason: 'APP_BUNDLE_CONTENTS' };
  }

  // 程序包目录整体剪枝
  if (APP_BUNDLE_EXTS.has(path.extname(String(name).toLowerCase()))) {
    return { prune: true, reason: 'APP_BUNDLE' };
  }

  // 用户自定义剪枝目录名
  const cfg = opts.config || {};
  const extraNames = new Set((cfg.pruneDirNames || []).map(s => unixLower(s)));
  if (extraNames.has(nl)) return { prune: true, reason: 'USER_PRUNE_NAME' };

  // 用户自定义拦截目录（绝对路径 realpath 命中）
  if (absPath && Array.isArray(cfg.blockDirs)) {
    const t = realOrResolve(absPath);
    for (const b of cfg.blockDirs) {
      if (!b) continue;
      const br = realOrResolve(b);
      if (t === br || t.startsWith(br + path.sep)) return { prune: true, reason: 'USER_BLOCK_DIR' };
    }
  }

  return { prune: false };
}

/**
 * 归档源入口体检：选好散乱目录后调用。
 * 返回 { ok, reason?, blockedBy?, root }
 */
function inspectSource(absPath, opts = {}) {
  if (!absPath) return { ok: false, reason: 'EMPTY_SOURCE' };
  const r = path.resolve(absPath);
  let st;
  try { st = fs.statSync(r); } catch (e) { return { ok: false, reason: 'SOURCE_NOT_FOUND' }; }
  if (!st.isDirectory()) return { ok: false, reason: 'SOURCE_NOT_DIR' };

  const d = isDangerousRoot(r, opts);
  if (d.dangerous) return { ok: false, reason: d.reason, root: realOrResolve(r) };

  return { ok: true, root: realOrResolve(r) };
}

/**
 * 单个候选文件落盘前的最终校验（applyPlan 防御纵深）：
 * 文件必须真实存在且是普通文件；位于危险目录则拒绝。
 */
function isSafeCandidateFile(absPath, opts = {}) {
  let st;
  try { st = fs.lstatSync(absPath); } catch (e) { return { safe: false, reason: 'MISSING' }; }
  if (!st.isFile()) return { safe: false, reason: 'NOT_FILE' };
  const d = isDangerousRoot(absPath, opts);
  if (d.dangerous) return { safe: false, reason: d.reason };
  return { safe: true };
}

module.exports = {
  isDangerousRoot,
  shouldPruneDir,
  inspectSource,
  isSafeCandidateFile,
  realOrResolve,
  PRUNE_NAMES_SYSTEM,
  PRUNE_NAMES_CODE,
  APP_BUNDLE_EXTS,
  CODE_EXT,
  CODE_ROOT_EXT,
  CODE_ROOT_MARKERS,
  KNOWN_NONCODE_EXT,
  fileExt,
  isCodeFileName,
  dirHasCodeRootMarker,
  isAmbiguousName,
};
