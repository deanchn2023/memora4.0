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
 *      主进程中那是 Electron 二进制（内置 Node 18，低于 dsh 要求的 24.22.3）
 *   2. 本模块优先使用系统 Node（≥24.22.3）运行 dsh，兼容性可控
 */

const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
// Node 运行时解析（随包 Node 24.22.3 优先，dsh 0.2.3+ 要求）
const { resolveNodeCommand, probeNodeVersion, versionAtLeast } = require('./node-runtime');

// Node 运行时解析已抽到 ./node-runtime（bundledNodeCandidates / nodeCandidatePaths /
// resolveNodeCommand），保持原导出接口不变。


/**
 * 用户目录 overlay 根（userData/dsh-runtime），由主进程注入。
 * 其中 node_modules/@deepseek-ai/dsh 为一键升级安装的自包含运行树，
 * 优先级高于随 App 分发的内置副本；删除该目录即回退内置版本。
 * 模块不直接 require electron，故用注入方式解耦。
 */
let _dshOverlayDir = null;

function setDshOverlayDir(dir) {
  _dshOverlayDir = dir || null;
}

function getDshOverlayDir() {
  return _dshOverlayDir;
}

/** overlay 内 dsh package.json 的预期路径（可能不存在） */
function overlayManifestPath() {
  if (!_dshOverlayDir) return null;
  return path.join(_dshOverlayDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
}

/**
 * dsh package.json 候选路径（按优先级）：
 * 用户目录 overlay > asar 解包内置（打包）> require.resolve（开发）> 相对路径
 */
function dshManifestCandidates() {
  const candidates = [];
  const overlay = overlayManifestPath();
  if (overlay) candidates.push(overlay);
  // 打包环境：asarUnpack 解包路径——独立 Node（非 Electron）无法读取 app.asar
  if (typeof process !== 'undefined' && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  }
  try {
    // 开发环境：require.resolve 定位
    candidates.push(require.resolve('@deepseek-ai/dsh/package.json'));
  } catch (_) {}
  // 开发/打包环境：相对本文件向上找 node_modules
  candidates.push(path.join(__dirname, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  return candidates;
}

function readDshManifest(manifestPath) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (_) {
    return null;
  }
}

/** 由 package.json 路径解析出实际存在的 bin 绝对路径，否则 null */
function binFromManifest(manifestPath) {
  const manifest = readDshManifest(manifestPath);
  if (!manifest) return null;
  const bin = manifest.bin && (typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.dsh);
  if (!bin) return null;
  const binPath = path.resolve(path.dirname(manifestPath), bin);
  return fs.existsSync(binPath) ? binPath : null;
}

/**
 * 解析 @deepseek-ai/dsh 包内 bin 的绝对路径（overlay 优先，兼容打包后 asar 解包路径）
 */
function resolveDshBin() {
  for (const manifestPath of dshManifestCandidates()) {
    const binPath = binFromManifest(manifestPath);
    if (binPath) return binPath;
  }
  return null;
}

/**
 * dsh 运行时版本信息（用于设置面板展示与升级链路）。
 * @returns {{builtinVersion:string|null, overlayVersion:string|null, overlayDir:string|null,
 *            activeVersion:string|null, activeSource:('overlay'|'builtin'|null),
 *            builtinPath:string|null, overlayPath:string|null}}
 */
function getDshVersionInfo() {
  const overlay = overlayManifestPath();
  let overlayVersion = null;
  if (overlay) {
    const m = readDshManifest(overlay);
    if (m && m.version && binFromManifest(overlay)) overlayVersion = m.version;
  }
  let builtinPath = null;
  let builtinVersion = null;
  for (const p of dshManifestCandidates()) {
    if (p === overlay) continue;
    const m = readDshManifest(p);
    if (m && m.version && binFromManifest(p)) {
      builtinPath = p;
      builtinVersion = m.version;
      break;
    }
  }
  let activeVersion = null;
  let activeSource = null;
  if (overlayVersion) {
    activeVersion = overlayVersion;
    activeSource = 'overlay';
  } else if (builtinVersion) {
    activeVersion = builtinVersion;
    activeSource = 'builtin';
  }
  return {
    builtinVersion,
    overlayVersion,
    overlayDir: _dshOverlayDir,
    activeVersion,
    activeSource,
    builtinPath,
    overlayPath: overlayVersion ? overlay : null,
  };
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

    const child = this.child;

    child.stderr.on('data', (d) => {
      const text = d.toString();
      this.stderrTail = (this.stderrTail + text).slice(-4000);
      const trimmed = text.trim();
      if (trimmed) console.error('[DSH:stderr]', trimmed.substring(0, 300));
    });

    child.on('exit', (code, signal) => {
      // shutdown 后旧进程的迟到 exit 不得影响新进程的 pending / 状态
      if (this.child !== child) return;
      this.exited = true;
      this._failAll(new Error(`dsh 运行时已退出 (code=${code}, signal=${signal})`));
    });

    child.on('error', (err) => {
      if (this.child !== child) return;
      this.exited = true;
      this._failAll(err);
    });

    child.stdout.on('data', (d) => { this._onStdout(d); });

    // 子进程提前退出后，stdin.write 会以 'error' 事件异步抛 EPIPE；
    // 没有监听器时它会冒泡为 uncaughtException 并触发 Electron 原生错误框
    child.stdin.on('error', (err) => {
      if (this.child !== child) return;
      this.exited = true;
      const wrapped = err && err.code === 'EPIPE'
        ? new Error('dsh 运行时管道已关闭（EPIPE），子进程可能已提前退出')
        : err;
      this._failAll(wrapped);
    });
    child.stdout.on('error', (err) => {
      if (this.child === child) this.exited = true;
      console.error('[DSH:stdout error]', err && err.message);
    });
    child.stderr.on('error', () => {});

    // initialize 握手
    const result = await this.request('initialize', {
      cwd: options.cwd,
      provider: options.provider,
      model: options.model,
    });
    console.log(`[DSH] runtime initialized: ${JSON.stringify(result)}`);
  }

  /** 拒绝所有在途请求（幂等：清空后再次调用无副作用） */
  _failAll(err) {
    for (const { reject } of this.pending.values()) {
      try { reject(err); } catch (_) {}
    }
    this.pending.clear();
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
    const child = this.child;
    const stdin = child && child.stdin;
    // 管道已关闭时直接拒绝，避免 write 异步抛 EPIPE
    if (!stdin || stdin.destroyed || stdin.writableEnded) {
      this.exited = true;
      return Promise.reject(new Error('dsh 运行时管道已关闭，无法发送请求'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const settle = (fn, arg) => {
        this.pending.delete(id);
        try { fn(arg); } catch (_) {}
      };
      try {
        stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (err) => {
          // EPIPE 可能先于 'exit' 到达；回调报错时立即拒绝，无需等待 exit
          if (err) {
            if (this.child === child) this.exited = true;
            settle(reject, err.code === 'EPIPE'
              ? new Error('dsh 运行时管道已关闭（EPIPE），子进程可能已提前退出')
              : err);
          }
        });
      } catch (e) {
        settle(reject, e);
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
  setDshOverlayDir,
  getDshOverlayDir,
  getDshVersionInfo,
  probeNodeVersion,
  versionAtLeast,
};
