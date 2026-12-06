/**
 * node-runtime.js — DSH 子进程使用的 Node 运行时解析
 *
 * 背景：Electron 28 内置 Node 18，而 dsh 0.2.3-alpha.2 要求 Node
 * ^24.22.3 || >=26.13.1，因此必须用独立的 Node 运行 dsh（随包内置优先）。
 * 本模块只负责“找哪个 Node 跑 dsh”，不涉及 dsh 进程管理。
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

/** dsh 官方要求的最低 Node 版本（major.minor.patch）
 *  0.2.3-alpha.2 起为 ^24.22.3 || >=26.13.1，随包/系统 Node 均需 24.22.3+ */
const DSH_MIN_NODE = [24, 22, 3];

/**
 * 解析形如 v22.22.2 的版本号为 [major, minor, patch]
 */
function parseNodeVersion(versionStr) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(versionStr || '');
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

function versionAtLeast(version, min) {
  if (!version) return false;
  for (let i = 0; i < 3; i++) {
    if (version[i] !== min[i]) return version[i] > min[i];
  }
  return true;
}

/**
 * 探测某个 node 可执行文件的版本（不可用返回 null）
 */
function probeNodeVersion(command) {
  try {
    const r = spawnSync(command, ['--version'], { timeout: 5000, encoding: 'utf8' });
    if (r.status === 0 && r.stdout) {
      return parseNodeVersion(r.stdout.trim().split('\n')[0]);
    }
  } catch (_) {}
  return null;
}

/**
 * 收集随 App 打包内置的 Node 运行时路径（DMG 一键安装、目标机器无需自带 Node）。
 * 打包后位于 <resourcesPath>/app.asar.unpacked/vendor/<platform-arch>/node；
 * 开发环境回退到仓库根 vendor/<platform-arch>/node。
 */
function bundledNodeCandidates() {
  const out = [];
  try {
    const isWin = process.platform === 'win32';
    const exeName = isWin ? 'node.exe' : 'node';
    const roots = [
      path.join(process.resourcesPath || '', 'app.asar.unpacked', 'vendor'),
      path.join(__dirname, '..', 'vendor')
    ];
    // vendor 下每个目录代表一个平台架构（如 darwin-arm64），优先取与当前平台匹配者
    const preferred = `${process.platform}-${process.arch}`;
    for (const vendorRoot of roots) {
      if (!vendorRoot || !fs.existsSync(vendorRoot)) continue;
      const dirs = fs.readdirSync(vendorRoot);
      const ordered = [preferred, ...dirs.filter(d => d !== preferred)];
      for (const d of ordered) {
        const exe = path.join(vendorRoot, d, exeName);
        if (fs.existsSync(exe) && out.indexOf(exe) < 0) out.push(exe);
      }
    }
  } catch (_) {}
  return out;
}

/**
 * 收集除 PATH 之外的常见 Node 安装位置（GUI 启动的 Electron 拿不到 shell PATH）。
 * 返回绝对可执行文件路径数组，顺序即优先级。
 */
function nodeCandidatePaths() {
  const isWin = process.platform === 'win32';
  const exeName = isWin ? 'node.exe' : 'node';
  // 内置随包 Node 优先级最高（打包环境），不存在时（开发环境）自然跳过
  const cands = bundledNodeCandidates();

  if (isWin) {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    cands.push(path.join(pf, 'nodejs', exeName));
    cands.push(path.join(pf86, 'nodejs', exeName));
    try {
      const localRoot = path.join(os.homedir(), '.local', 'lib', 'nodejs');
      cands.push(path.join(localRoot, 'current', exeName));
      if (fs.existsSync(localRoot)) {
        fs.readdirSync(localRoot)
          .filter(d => /^node-v/.test(d))
          .sort((a, b) => {
            const va = parseNodeVersion(a.slice(5)) || [0, 0, 0];
            const vb = parseNodeVersion(b.slice(5)) || [0, 0, 0];
            for (let i = 0; i < 3; i++) if (va[i] !== vb[i]) return vb[i] - va[i];
            return 0;
          })
          .forEach(d => cands.push(path.join(localRoot, d, exeName)));
      }
    } catch (_) {}
    return cands;
  }

  // macOS / Linux：专用运行时优先（current 软链，其次最高版本目录）
  try {
    const localRoot = path.join(os.homedir(), '.local', 'lib', 'nodejs');
    cands.push(path.join(localRoot, 'current', 'bin', exeName));
    if (fs.existsSync(localRoot)) {
      fs.readdirSync(localRoot)
        .filter(d => /^node-v/.test(d))
        .sort((a, b) => {
          const va = parseNodeVersion(a.slice(5)) || [0, 0, 0];
          const vb = parseNodeVersion(b.slice(5)) || [0, 0, 0];
          for (let i = 0; i < 3; i++) if (va[i] !== vb[i]) return vb[i] - va[i];
          return 0;
        })
        .forEach(d => cands.push(path.join(localRoot, d, 'bin', exeName)));
    }
  } catch (_) {}

  // Homebrew / 系统包管理器常见位置
  cands.push('/opt/homebrew/bin/node');
  cands.push('/opt/homebrew/opt/node/bin/node');
  cands.push('/usr/local/bin/node');
  cands.push('/usr/bin/node');
  return cands;
}

/**
 * 解析用于运行 dsh 的 Node 命令。
 * 优先级：DSH_NODE_PATH 环境变量 > 随包内置 Node（打包版）> 已知安装路径（~/.local、Homebrew 等）>
 * PATH 上的 node（版本需 ≥24.22.3）> Electron 自带 node（版本可能过低，仅兜底）。
 * @returns {{command: string, extraEnv: Object, warning: string|null}}
 */
function resolveNodeCommand() {
  // 1. 显式指定的路径
  const configured = process.env.DSH_NODE_PATH;
  if (configured && fs.existsSync(configured)) {
    return { command: configured, extraEnv: {}, warning: null };
  }
  // 2. 已知安装路径（不依赖 shell PATH）
  let anyLocalVersion = null;
  for (const candidate of nodeCandidatePaths()) {
    if (!fs.existsSync(candidate)) continue;
    const v = probeNodeVersion(candidate);
    if (!v) continue;
    if (!anyLocalVersion) anyLocalVersion = v;
    if (versionAtLeast(v, DSH_MIN_NODE)) {
      return { command: candidate, extraEnv: {}, warning: null };
    }
  }
  // 3. 系统 PATH 上的 node
  const sysVersion = probeNodeVersion('node');
  if (sysVersion && versionAtLeast(sysVersion, DSH_MIN_NODE)) {
    return { command: 'node', extraEnv: {}, warning: null };
  }
  // 4. Electron 内置 node 兜底（大概率版本不足，让上层给出可读错误）
  const foundVersion = sysVersion || anyLocalVersion;
  return {
    command: process.execPath,
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
    warning: foundVersion
      ? `系统 Node 版本 v${foundVersion.join('.')} 低于 dsh 要求的 v24.22.3，请安装 Node 24.22.3+ 或设置 DSH_NODE_PATH`
      : '未找到系统 Node，请安装 Node 24.22.3+ 或设置 DSH_NODE_PATH 指向 Node 可执行文件',
  };
}

module.exports = {
  DSH_MIN_NODE,
  parseNodeVersion,
  versionAtLeast,
  probeNodeVersion,
  bundledNodeCandidates,
  nodeCandidatePaths,
  resolveNodeCommand
};
