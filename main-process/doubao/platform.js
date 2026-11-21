'use strict';

/**
 * 豆包工作客户端平台适配（macOS）
 *
 * 职责（只做本机操作，不读业务数据）：
 *  - 发现 /Applications 下的「豆包工作」安装路径与可执行文件；
 *  - 进程存活检测、调试端口健康检查；
 *  - 带调试参数启动、确认退出后重启、激活窗口。
 *
 * 约束：
 *  - 不 require 主入口，全部依赖为 Node/macOS 原生命令；
 *  - 重启必须由上层显式调用，本模块绝不自动重启。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');

const PORT = 9222;
const DEBUG_ARGS = [
  `--remote-debugging-port=${PORT}`,
  '--remote-debugging-address=127.0.0.1',
];

const APP_CANDIDATES = [
  '/Applications/DoubaoWork.app',
  '/Applications/豆包工作（专属版）.app',
  '/Applications/Doubao Work.app',
];

// 打包版安装位置可能不是 /Applications（如 ~/Applications），按名称扫描兜底
const APP_NAME_RE = /(豆包\s*工作|Doubao\s*Work|DoubaoWork)/i;
const SEARCH_DIRS = ['/Applications', path.join(os.homedir(), 'Applications')];

function _scanApps() {
  const out = [];
  for (const dir of SEARCH_DIRS) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    for (const name of names) {
      if (name.endsWith('.app') && APP_NAME_RE.test(name)) out.push(path.join(dir, name));
    }
  }
  return out;
}

const DISCOVERY_TTL_MS = 60000;
let discoveryCache = null;
let discoveryAt = 0;

/** 执行命令，永不抛异常 */
function run(cmd, args, { timeout = 5000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, encoding: 'utf8', maxBuffer: 1024 * 1024 }, (err, stdout) => {
      resolve({ err, stdout: String(stdout || '').trim() });
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 读取 Info.plist 关键字段 */
function readInfo(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plist)) return null;
  const read = (key) => {
    try {
      const out = execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], {
        encoding: 'utf8',
        timeout: 4000,
      }).trim();
      return out || '';
    } catch (_) {
      return '';
    }
  };
  const executable = read('CFBundleExecutable');
  if (!executable) return null;
  return {
    executable,
    bundleName: read('CFBundleName') || path.basename(appPath, '.app'),
    bundleId: read('CFBundleIdentifier') || '',
  };
}

/**
 * 发现豆包工作客户端（60s 缓存）
 * @param {boolean} force 忽略缓存
 * @returns {{appPath:string, exeName:string, exePath:string, bundleName:string, bundleId:string}|null}
 */
function findApp(force = false) {
  const nowMs = Date.now();
  if (!force && discoveryCache && nowMs - discoveryAt < DISCOVERY_TTL_MS) return discoveryCache;
  discoveryAt = nowMs;
  discoveryCache = null;
  const candidates = APP_CANDIDATES.concat(_scanApps());
  for (const appPath of candidates) {
    if (!fs.existsSync(appPath)) continue;
    const info = readInfo(appPath);
    if (!info) continue;
    const exePath = path.join(appPath, 'Contents', 'MacOS', info.executable);
    if (!fs.existsSync(exePath)) continue;
    discoveryCache = {
      appPath,
      exeName: info.executable,
      exePath,
      bundleName: info.bundleName,
      bundleId: info.bundleId,
    };
    break;
  }
  return discoveryCache;
}

/** 主进程是否存活（pgrep -x 精确匹配主可执行文件，排除 Helper） */
async function isRunning(exeName) {
  if (!exeName) return false;
  const { err } = await run('pgrep', ['-x', exeName], { timeout: 4000 });
  return !err;
}

/** GET /json/version，仅回环地址 */
function health(port = PORT, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const req = http.get(
      { host: '127.0.0.1', port, path: '/json/version', timeout: timeoutMs },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try {
            done({ ok: true, data: JSON.parse(raw) });
          } catch (_) {
            done({ ok: false, reason: 'bad-json' });
          }
        });
      }
    );
    req.on('timeout', () => {
      try { req.destroy(); } catch (_) {}
      done({ ok: false, reason: 'timeout' });
    });
    req.on('error', (e) => done({ ok: false, reason: e.code || 'error' }));
  });
}

function _osaEscape(text) {
  return String(text || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** 优雅退出（AppleScript quit；无 bundleId 时按名称） */
async function quitApp(app) {
  if (!app) return { ok: false, reason: 'not-installed' };
  const script = app.bundleId
    ? `tell application id "${_osaEscape(app.bundleId)}" to quit`
    : `tell application "${_osaEscape(app.bundleName)}" to quit`;
  const { err } = await run('osascript', ['-e', script], { timeout: 8000 });
  return err ? { ok: false, reason: 'quit-failed' } : { ok: true };
}

/** 带调试参数启动（open --args 仅在进程未运行时传递参数） */
async function launch(app) {
  if (!app) return { ok: false, reason: 'not-installed' };
  const { err } = await run('open', ['-a', app.appPath, '--args', ...DEBUG_ARGS], { timeout: 10000 });
  return err ? { ok: false, reason: 'launch-failed' } : { ok: true };
}

/** 激活已有窗口（open -a 对运行中实例只做前台激活） */
async function activate(app) {
  const inst = app || findApp();
  if (!inst) return { ok: false, reason: 'not-installed' };
  const { err } = await run('open', ['-a', inst.appPath], { timeout: 5000 });
  if (!err) return { ok: true };
  if (inst.bundleId) {
    const r = await run('osascript', ['-e', `tell application id "${_osaEscape(inst.bundleId)}" to activate`], { timeout: 5000 });
    return r.err ? { ok: false, reason: 'activate-failed' } : { ok: true };
  }
  return { ok: false, reason: 'activate-failed' };
}

/** 轮询等待条件成立 */
async function waitFor(check, { interval = 500, timeout = 8000 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return true;
    await delay(interval);
  }
  return false;
}

/**
 * 确认退出后重启，并等待调试端口就绪（最多 30s）
 * 调用方必须先完成用户确认。
 */
async function restart(options = {}) {
  const app = options.app || findApp(true);
  if (!app) return { ok: false, reason: 'not-installed' };
  if (!fs.existsSync(app.exePath)) return { ok: false, reason: 'missing-executable', app };

  const running = await isRunning(app.exeName);
  if (running) {
    await quitApp(app);
    let gone = await waitFor(async () => !(await isRunning(app.exeName)), { interval: 500, timeout: 8000 });
    if (!gone) {
      await run('pkill', ['-x', app.exeName], { timeout: 4000 });
      gone = await waitFor(async () => !(await isRunning(app.exeName)), { interval: 500, timeout: 4000 });
    }
    if (!gone) return { ok: false, reason: 'quit-timeout', app };
  }

  const launched = await launch(app);
  if (!launched.ok) return { ok: false, reason: launched.reason, app };

  const up = await waitFor(async () => (await health(PORT)).ok, { interval: 2000, timeout: 30000 });
  if (!up) return { ok: false, reason: 'port-timeout', app };
  return { ok: true, app, port: PORT };
}

module.exports = {
  PORT,
  DEBUG_ARGS,
  findApp,
  readInfo,
  isRunning,
  health,
  quitApp,
  launch,
  activate,
  restart,
};
