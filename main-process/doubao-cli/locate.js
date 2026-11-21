'use strict';

/**
 * 豆包 CLI 定位与只读探测（纯 Node）
 *
 * 已知安装形态：
 *  - 原生二进制：~/Library/Application Support/doubao_cli/app/current/doubao
 *  - npm 包装器：@bytedance-dev/doubao-cli（PATH 上的 doubao）
 *
 * 探测失败最常见的原因不是没装，而是运行环境无权写
 * ~/Library/Application Support/doubao_cli（CLI 需要 runtime.lock）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');

const LOGIN_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'doubao_cli', 'doubao-cli-pc-login');

function loginDir() {
  return LOGIN_DIR;
}

/**
 * 登录态兜底判断：CLI 的 auth status 在实例锁被占用时会直接失败，
 * 但登录目录里已经落盘的 account + 用户目录足以证明已登录。
 */
function loginArtifactsExist() {
  try {
    const account = path.join(LOGIN_DIR, 'account');
    if (!fs.existsSync(account)) return false;
    const st = fs.statSync(account);
    if (!st.isFile() || st.size === 0) return false;
    return fs.readdirSync(LOGIN_DIR, { withFileTypes: true }).some((e) => e.isDirectory());
  } catch (_) {
    return false;
  }
}

function candidatePaths() {
  const list = [
    process.env.DOUBAO_CLI_BIN,
    path.join(os.homedir(), 'Library', 'Application Support', 'doubao_cli', 'app', 'current', 'doubao'),
    path.join(os.homedir(), 'Library', 'Application Support', 'doubao_cli', 'app', 'current', 'bin', 'doubao'),
    path.join(os.homedir(), '.local', 'bin', 'doubao'),
    '/opt/homebrew/bin/doubao',
    '/usr/local/bin/doubao',
    '/usr/bin/doubao',
  ];
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) list.push(path.join(dir, 'doubao'));
  return list.filter(Boolean);
}

function findBinarySync() {
  const seen = new Set();
  for (const p of candidatePaths()) {
    const abs = path.resolve(p);
    if (seen.has(abs)) continue;
    seen.add(abs);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
    } catch (e) {
      /* ignore */
    }
  }
  return '';
}

function redact(text) {
  return String(text || '')
    .replace(/(token|secret|password|cookie|api[_-]?key)\s*[:=]\s*\S+/gi, '$1=***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***');
}

function runSync(bin, args, timeout = 5000) {
  try {
    const stdout = execFileSync(bin, args, {
      timeout,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    return { ok: true, code: 0, stdout: String(stdout || ''), stderr: '' };
  } catch (e) {
    return {
      ok: false,
      code: typeof e.status === 'number' ? e.status : -1,
      stdout: String(e.stdout || ''),
      stderr: String(e.stderr || e.message || ''),
    };
  }
}

let _statusCache = { at: 0, value: null };
let _statusPending = null;

/**
 * 安装 / 版本 / 登录态。
 * @param {{force?: boolean}} [opts]
 */
function getStatus(opts = {}) {
  const now = Date.now();
  if (!opts.force && _statusCache.value && now - _statusCache.at < 30 * 1000) {
    return _statusCache.value;
  }

  const bin = findBinarySync();
  const status = {
    installed: !!bin,
    bin,
    version: '',
    loggedIn: false,
    loginDirExists: fs.existsSync(LOGIN_DIR),
    error: null,
    authError: null,
  };

  if (bin) {
    const v = runSync(bin, ['--version'], 5000);
    status.version = (v.stdout || v.stderr).trim().split('\n')[0] || '';
    if (!v.ok) status.error = redact(status.version).slice(0, 200) || 'version check failed';

    const a = runSync(bin, ['auth', 'status'], 6000);
    const authText = `${a.stdout}\n${a.stderr}`;
    status.loggedIn = (a.ok && /userid|deviceid|login|已登录/i.test(authText)) || loginArtifactsExist();
    if (!a.ok) status.authError = redact((a.stderr || a.stdout).trim()).slice(0, 200);
  }

  _statusCache = { at: now, value: status };
  return status;
}

function runAsync(bin, args, timeout) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, encoding: 'utf8', env: process.env }, (err, stdout, stderr) => {
      if (err) {
        resolve({
          ok: false,
          code: typeof err.code === 'number' ? err.code : -1,
          stdout: String(stdout || ''),
          stderr: String(stderr || err.message || ''),
        });
        return;
      }
      resolve({ ok: true, code: 0, stdout: String(stdout || ''), stderr: '' });
    });
  });
}

/**
 * 异步版状态探测（供 Electron 主进程使用，避免 execFileSync 阻塞 UI）。
 * skipProbe=true 时不启动 CLI 子进程（例如本进程有任务在跑，避免抢 runtime.lock），
 * 直接复用上次结果；没有缓存则只返回安装信息。
 */
async function getStatusAsync(opts = {}) {
  const now = Date.now();
  if (!opts.force && _statusCache.value && now - _statusCache.at < 30 * 1000) return _statusCache.value;
  if (_statusPending) return _statusPending;
  if (opts.skipProbe) {
    const loggedIn = loginArtifactsExist();
    if (_statusCache.value) {
      return { ..._statusCache.value, loggedIn: _statusCache.value.loggedIn || loggedIn };
    }
    const bin = findBinarySync();
    return {
      installed: !!bin,
      bin,
      version: '',
      loggedIn,
      loginDirExists: fs.existsSync(LOGIN_DIR),
      error: null,
      authError: null,
    };
  }

  _statusPending = (async () => {
    const bin = findBinarySync();
    const status = {
      installed: !!bin,
      bin,
      version: '',
      loggedIn: false,
      loginDirExists: fs.existsSync(LOGIN_DIR),
      error: null,
      authError: null,
    };
    if (bin) {
      const v = await runAsync(bin, ['--version'], 5000);
      status.version = (v.stdout || v.stderr).trim().split('\n')[0] || '';
      if (!v.ok) status.error = redact(status.version).slice(0, 200) || 'version check failed';

      const a = await runAsync(bin, ['auth', 'status'], 6000);
      const authText = `${a.stdout}\n${a.stderr}`;
      status.loggedIn = (a.ok && /userid|deviceid|login|已登录/i.test(authText)) || loginArtifactsExist();
      if (!a.ok) status.authError = redact((a.stderr || a.stdout).trim()).slice(0, 200);
    }
    _statusCache = { at: Date.now(), value: status };
    return status;
  })().finally(() => { _statusPending = null; });

  return _statusPending;
}

/** doubao --list：返回原始文本（格式未文档化，交给上层 Agent 阅读） */
function listSessions(opts = {}) {
  const bin = findBinarySync();
  if (!bin) return { ok: false, error: 'DOUBAO_CLI_NOT_FOUND', raw: '' };
  const r = runSync(bin, ['--list'], 15000);
  const raw = redact(`${r.stdout}${r.stderr ? '\n' + r.stderr : ''}`).slice(0, 20000);
  return { ok: r.ok, code: r.code, raw };
}

module.exports = {
  findBinarySync,
  getStatus,
  getStatusAsync,
  listSessions,
  loginDir,
  loginArtifactsExist,
};
