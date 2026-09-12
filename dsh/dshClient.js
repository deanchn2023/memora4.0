/**
 * DeepSeek Harness (dsh) 运行时客户端
 *
 * 通过 spawn Node 子进程运行 `dsh --profile sdk`，以 newline-delimited
 * JSON-RPC 2.0 over stdio 协议驱动完整 dsh agent runtime。
 *
 * 协议（与官方 @deepseek-ai/dsh-sdk-client 相同）：
 *   请求: initialize / session/prompt / shutdown
 *   通知: session.event / session.status / subagent.started / subagent.finished
 *
 * 不直接使用官方 SDK client 的原因：
 *   1. 官方 client 硬编码 process.execPath 作为 spawn 命令 —— 在 Electron
 *      主进程中那是 Electron 二进制（内置 Node 18，低于 dsh 要求的 22.19）
 *   2. 本模块优先使用系统 Node（≥22.19）运行 dsh，兼容性可控
 */

const { spawn, spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');

/** dsh 官方要求的最低 Node 版本（major.minor） */
const DSH_MIN_NODE = [22, 19];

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
  for (let i = 0; i < 2; i++) {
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
 * 解析用于运行 dsh 的 Node 命令。
 * 优先级：DSH_NODE_PATH 环境变量 > PATH 上的 node（版本需 ≥22.19）>
 * Electron 自带 node（ELECTRON_RUN_AS_NODE，版本可能过低，仅兜底）。
 * @returns {{command: string, extraEnv: Object, warning: string|null}}
 */
function resolveNodeCommand() {
  // 1. 显式指定的路径
  const configured = process.env.DSH_NODE_PATH;
  if (configured && fs.existsSync(configured)) {
    return { command: configured, extraEnv: {}, warning: null };
  }
  // 2. 系统 PATH 上的 node
  const sysVersion = probeNodeVersion('node');
  if (sysVersion && versionAtLeast(sysVersion, DSH_MIN_NODE)) {
    return { command: 'node', extraEnv: {}, warning: null };
  }
  // 3. Electron 内置 node 兜底（大概率版本不足，让上层给出可读错误）
  return {
    command: process.execPath,
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
    warning: sysVersion
      ? `系统 Node 版本 v${sysVersion.join('.')} 低于 dsh 要求的 v22.19.0，请安装 Node 22+ 或设置 DSH_NODE_PATH`
      : '未找到系统 Node，请安装 Node 22+ 或设置 DSH_NODE_PATH 指向 Node 可执行文件',
  };
}

/**
 * 解析 @deepseek-ai/dsh 包内 bin 的绝对路径（兼容打包后 asar 解包路径）
 */
function resolveDshBin() {
  const candidates = [];
  try {
    // 开发环境：require.resolve 定位
    candidates.push(require.resolve('@deepseek-ai/dsh/package.json'));
  } catch (_) {}
  // 开发/打包环境：相对本文件向上找 node_modules
  candidates.push(path.join(__dirname, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  // 打包环境：asarUnpack 解包路径
  if (typeof process !== 'undefined' && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  }
  for (const manifestPath of candidates) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const bin = manifest.bin && (typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.dsh);
      if (!bin) continue;
      const binPath = path.resolve(path.dirname(manifestPath), bin);
      if (fs.existsSync(binPath)) return binPath;
    } catch (_) {}
  }
  return null;
}

/**
 * dsh 运行时：持有子进程，管理 JSON-RPC 请求与通知分发
 */
class DshRuntime {
  constructor() {
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();      // id -> {resolve, reject}
    this.notificationHandlers = new Set();
    this.buf = '';
    this.stderrTail = '';
    this.lastActivityAt = 0;      // 最近一次收到任何子进程输出的时间（心跳用）
    this.startPromise = null;
    this.startOptions = null;
    this.exited = false;
  }

  get running() {
    return !!this.child && !this.exited;
  }

  /** 注册通知回调，返回取消注册函数 */
  onNotification(fn) {
    this.notificationHandlers.add(fn);
    return () => this.notificationHandlers.delete(fn);
  }

  /**
   * 启动子进程并完成 initialize 握手（幂等，配置变更时外部应先 shutdown）
   * @param {{nodeEnv:Object, dshHome:string, cwd:string, provider:string, model:string}} options
   */
  async start(options) {
    if (this.running) {
      // 配置未变化则复用现有进程
      const same = this.startOptions
        && this.startOptions.dshHome === options.dshHome
        && this.startOptions.provider === options.provider
        && this.startOptions.model === options.model
        && this.startOptions.cwd === options.cwd
        && JSON.stringify(this.startOptions.nodeEnv) === JSON.stringify(options.nodeEnv);
      if (same) return;
      await this.shutdown();
    }
    this.startOptions = options;
    this.exited = false;

    const binPath = resolveDshBin();
    if (!binPath) {
      throw new Error('未找到 @deepseek-ai/dsh 可执行文件，请先运行 npm install');
    }
    const { command, extraEnv, warning } = resolveNodeCommand();
    if (warning) console.warn('[DSH]', warning);

    fs.mkdirSync(options.dshHome, { recursive: true });
    fs.mkdirSync(options.cwd, { recursive: true });

    this.child = spawn(command, [binPath, '--profile', 'sdk'], {
      cwd: options.cwd,
      env: {
        ...process.env,
        ...extraEnv,
        ...options.nodeEnv,
        DSH_HOME: options.dshHome,
        DSH_TELEMETRY_DISABLED: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child.stderr.on('data', (d) => {
      const text = d.toString();
      this.stderrTail = (this.stderrTail + text).slice(-4000);
      const trimmed = text.trim();
      if (trimmed) console.error('[DSH:stderr]', trimmed.substring(0, 300));
    });

    this.child.on('exit', (code, signal) => {
      this.exited = true;
      const err = new Error(`dsh 运行时已退出 (code=${code}, signal=${signal})`);
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
    });

    this.child.stdout.on('data', (d) => { this._onStdout(d); });

    // initialize 握手
    const result = await this.request('initialize', {
      cwd: options.cwd,
      provider: options.provider,
      model: options.model,
    });
    console.log(`[DSH] runtime initialized: ${JSON.stringify(result)}`);
  }

  _onStdout(data) {
    this.lastActivityAt = Date.now();
    this.buf += data.toString();
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        console.warn('[DSH] 非JSON行:', line.substring(0, 200));
        continue;
      }
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        for (const fn of this.notificationHandlers) {
          try { fn(msg); } catch (e) { console.error('[DSH] notification handler error:', e.message); }
        }
      }
    }
  }

  request(method, params) {
    if (!this.running) return Promise.reject(new Error('dsh 运行时未启动'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  /** 发送一轮对话。返回入队回执 messageId */
  async prompt(sessionId, contentBlocks) {
    return this.request('session/prompt', { sessionId, contentBlocks });
  }

  /** 新的会话 ID（dsh 端首次 prompt 时懒创建） */
  newSessionId() {
    return 'memora-dsh-' + randomUUID().replaceAll('-', '');
  }

  async shutdown() {
    const child = this.child;
    this.child = null;
    this.startOptions = null;
    if (!child) return;
    try { await this.request('shutdown', undefined); } catch (_) {}
    try { child.stdin.end(); } catch (_) {}
    const killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 3000);
    try { child.kill('SIGTERM'); } catch (_) {}
    await new Promise((resolve) => {
      child.once('exit', () => { clearTimeout(killTimer); resolve(); });
      // SIGTERM 后 3s 兜底 SIGKILL，exit 事件由 killTimer 路径触发
    });
  }
}

module.exports = {
  DshRuntime,
  resolveNodeCommand,
  resolveDshBin,
  probeNodeVersion,
  versionAtLeast,
};
