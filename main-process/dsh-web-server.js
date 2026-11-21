/**
 * 原生 dsh Web 工作台进程管理
 *
 * 启动命令：
 *   <system-node> <dsh-bin> web --no-open --port 0 --host 127.0.0.1
 * stdout 就绪行：
 *   dsh web: http://127.0.0.1:<port>/?token=<43字符>
 *
 * 职责：
 *   - start 幂等（starting/running 且参数未变时复用）
 *   - 就绪 URL 解析（20s 超时），--port 0 由系统分配端口
 *   - stdio 三管道全部挂 error 监听（EPIPE 防护，沿用 dshClient 修复模式）
 *   - 异常退出自动重启（最多 3 次，退避 1s/2s/4s；稳定运行 30s 后计数清零）
 *   - stop：SIGTERM → 3s → SIGKILL
 *
 * 设计：不直接依赖 electron，状态经 onStatus 回调上抛，由 main.js 转发 IPC。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const { resolveNodeCommand, resolveDshBin } = require('../dsh/dshClient');

const READY_TIMEOUT_MS = 20000;
const MAX_RESTARTS = 3;
const RESTART_BACKOFF_MS = [1000, 2000, 4000];
const STABLE_RESET_MS = 30000;
const SIGKILL_DELAY_MS = 3000;
const READY_URL_RE = /dsh web:\s*(https?:\/\/\S+)/;

class DshWebServer {
  constructor() {
    this.child = null;
    this.state = 'idle'; // idle | starting | running | error
    this.url = null;
    this.lastOptions = null;
    this.startPromise = null;
    this.restartCount = 0;
    this.manualStop = false;
    this.restartTimer = null;
    this.stableTimer = null;
    this.readyTimer = null;
    this.killTimer = null;
    this.stdoutBuf = '';
    this.stderrTail = '';
    this.statusListeners = new Set();
    this.logListeners = new Set();
  }

  /** 注册状态回调，返回取消注册函数 */
  onStatus(fn) {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** 注册日志回调 (level, message)，返回取消注册函数 */
  onLog(fn) {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  }

  _emitStatus(extra) {
    const status = Object.assign({
      state: this.state,
      url: this.url,
      restartCount: this.restartCount,
      pid: this.child ? this.child.pid : null,
    }, extra || {});
    for (const fn of this.statusListeners) {
      try { fn(status); } catch (_) {}
    }
  }

  _log(level, message) {
    for (const fn of this.logListeners) {
      try { fn(level, message); } catch (_) {}
    }
  }

  getStatus() {
    return {
      state: this.state,
      url: this.url,
      restartCount: this.restartCount,
      pid: this.child ? this.child.pid : null,
    };
  }

  _sameOptions(options) {
    const a = this.lastOptions;
    if (!a || !options) return false;
    return a.dshHome === options.dshHome
      && a.cwd === options.cwd
      && JSON.stringify(a.nodeEnv || {}) === JSON.stringify(options.nodeEnv || {});
  }

  /**
   * 启动（或复用）web server，resolve 为带 token 的就绪 URL。
   * @param {{dshHome:string, cwd:string, nodeEnv:Object}} options
   */
  start(options) {
    if (this.state === 'running' && this.url && this._sameOptions(options)) {
      return Promise.resolve(this.url);
    }
    if (this.startPromise) return this.startPromise;
    this.manualStop = false;
    this.startPromise = this._spawnChild(options)
      .catch((err) => {
        this.startPromise = null;
        throw err;
      })
      .then((url) => {
        this.startPromise = null;
        return url;
      });
    return this.startPromise;
  }

  /** 配置变更后重启（无参数时复用最近一次 options） */
  async restart(options) {
    const opts = options || this.lastOptions;
    await this.stop();
    if (!opts) return null;
    return this.start(opts);
  }

  _spawnChild(options) {
    return new Promise((resolve, reject) => {
      this.lastOptions = options;
      this.url = null;
      this.state = 'starting';
      this._emitStatus();

      const binPath = resolveDshBin();
      if (!binPath) {
        this.state = 'error';
        const err = new Error('未找到 @deepseek-ai/dsh 可执行文件（内置副本缺失且无 overlay）');
        this._emitStatus({ error: err.message });
        reject(err);
        return;
      }
      const { command, extraEnv, warning } = resolveNodeCommand();
      if (warning) this._log('warn', warning);

      try {
        fs.mkdirSync(options.dshHome, { recursive: true });
        fs.mkdirSync(options.cwd, { recursive: true });
      } catch (e) {
        this.state = 'error';
        this._emitStatus({ error: `目录准备失败: ${e.message}` });
        reject(e);
        return;
      }

      let child;
      try {
        child = spawn(command, [binPath, 'web', '--no-open', '--port', '0', '--host', '127.0.0.1'], {
          cwd: options.cwd,
          env: Object.assign({}, process.env, extraEnv, options.nodeEnv || {}, {
            DSH_HOME: options.dshHome,
            DSH_TELEMETRY_DISABLED: '1',
          }),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        this.state = 'error';
        this._emitStatus({ error: `spawn 失败: ${e.message}` });
        reject(e);
        return;
      }

      this.child = child;
      this.stdoutBuf = '';
      let settled = false;

      const failStart = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(this.readyTimer);
        this._killChild(child);
        this.state = 'error';
        this._emitStatus({ error: err.message });
        reject(err);
      };

      this.readyTimer = setTimeout(() => {
        failStart(new Error(`dsh web 启动超时（${READY_TIMEOUT_MS / 1000}s）${this.stderrTail ? `: ${this.stderrTail.slice(-300)}` : ''}`));
      }, READY_TIMEOUT_MS);

      child.stdout.on('data', (d) => {
        this.stdoutBuf += d.toString();
        let idx;
        while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
          const line = this.stdoutBuf.slice(0, idx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
          if (!line) continue;
          const m = READY_URL_RE.exec(line);
          if (m && !settled) {
            settled = true;
            clearTimeout(this.readyTimer);
            this.url = m[1];
            this.state = 'running';
            this._armStableReset();
            this._log('info', `dsh web 就绪: ${m[1]}`);
            this._emitStatus();
            resolve(this.url);
          } else if (!m) {
            this._log('info', line.substring(0, 300));
          }
        }
      });

      child.stderr.on('data', (d) => {
        const text = d.toString();
        this.stderrTail = (this.stderrTail + text).slice(-4000);
        const trimmed = text.trim();
        if (trimmed) this._log('warn', trimmed.substring(0, 300));
      });

      child.on('error', (err) => {
        if (this.child !== child) return;
        this._log('error', `dsh web 进程错误: ${err.message}`);
        if (!settled) {
          failStart(err);
        } else {
          this._handleUnexpectedExit(err);
        }
      });

      child.on('exit', (code, signal) => {
        if (this.child !== child) return;
        this._clearChildTimers(child);
        this.child = null;
        this.url = null;
        this._log('warn', `dsh web 退出 (code=${code}, signal=${signal})`);
        if (!settled) {
          // 启动阶段退出
          failStart(new Error(`dsh web 启动失败 (code=${code}, signal=${signal})${this.stderrTail ? `: ${this.stderrTail.slice(-300)}` : ''}`));
          return;
        }
        if (this.manualStop) {
          // 状态广播由 stop() 的退出回调统一发出，避免 idle 重复广播
          this.state = 'idle';
          return;
        }
        this._handleUnexpectedExit(null, code, signal);
      });

      // EPIPE 防护：流错误不允许冒泡为 uncaughtException（异步 error 无法 try/catch）
      child.stdin.on('error', (err) => {
        this._log('error', `dsh web stdin: ${err.message}`);
      });
      child.stdout.on('error', (err) => {
        this._log('error', `dsh web stdout: ${err.message}`);
      });
      child.stderr.on('error', () => {});
    });
  }

  /** 运行中异常退出：状态广播 + 有限次自动重启 */
  _handleUnexpectedExit(err, code, signal) {
    this.state = 'error';
    if (this.restartCount >= MAX_RESTARTS) {
      const msg = `dsh web 已连续退出 ${this.restartCount} 次，停止自动重启 (code=${code}, signal=${signal})`;
      this._log('error', msg);
      this._emitStatus({ error: err ? err.message : msg });
      return;
    }
    const delay = RESTART_BACKOFF_MS[Math.min(this.restartCount, RESTART_BACKOFF_MS.length - 1)];
    this.restartCount += 1;
    this._log('warn', `将在 ${delay}ms 后第 ${this.restartCount}/${MAX_RESTARTS} 次重启 dsh web`);
    this._emitStatus({ error: err ? err.message : `进程退出，${delay / 1000}s 后自动重启`, willRestart: true });
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.manualStop || !this.lastOptions) return;
      this.start(this.lastOptions).catch((e) => {
        this._log('error', `自动重启失败: ${e.message}`);
      });
    }, delay);
  }

  /** 稳定运行后清零重启计数，避免长期运行中的偶发退出耗尽额度 */
  _armStableReset() {
    clearTimeout(this.stableTimer);
    this.stableTimer = setTimeout(() => {
      if (this.restartCount > 0) {
        this.restartCount = 0;
        this._emitStatus();
      }
    }, STABLE_RESET_MS);
  }

  _clearChildTimers(child) {
    clearTimeout(this.readyTimer);
    clearTimeout(this.stableTimer);
    clearTimeout(this.killTimer);
  }

  _killChild(child) {
    if (!child || child.killed) return;
    try { child.kill('SIGTERM'); } catch (_) {}
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) {}
    }, SIGKILL_DELAY_MS);
    child.once('exit', () => clearTimeout(timer));
    // 兜底：即便 exit 事件异常未到，也保留 timer 被下次 _clearChildTimers 清理
    this.killTimer = timer;
  }

  /** 停止 web server（manualStop，不触发自动重启） */
  stop() {
    this.manualStop = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    clearTimeout(this.readyTimer);
    clearTimeout(this.stableTimer);
    // 主动停止会令启动中的 startPromise reject，吞掉该 rejection 避免噪音
    if (this.startPromise) this.startPromise.catch(() => {});
    const child = this.child;
    if (!child) {
      this.state = 'idle';
      this.url = null;
      this._emitStatus();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.child = null;
        this.state = 'idle';
        this.url = null;
        this._emitStatus();
        resolve();
      };
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch (_) {}
      }, SIGKILL_DELAY_MS);
      child.once('exit', done);
      try { child.kill('SIGTERM'); } catch (_) {}
    });
  }
}

module.exports = {
  DshWebServer,
  READY_URL_RE,
  READY_TIMEOUT_MS,
  MAX_RESTARTS,
};
