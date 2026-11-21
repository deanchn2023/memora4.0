'use strict';

/**
 * 豆包 CLI 子进程 IO：环境过滤、stdin（FIFO）与进程组终止。
 * 从 runner.js 拆出，控制单文件体积。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ENV_KEEP = /^(PATH|HOME|SHELL|USER|LOGNAME|TMPDIR|LANG|LC_.*|TERM|PWD|SSH_AUTH_SOCK|http_proxy|https_proxy|all_proxy|no_proxy|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY)$/;

function cleanEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (ENV_KEEP.test(k)) out[k] = v;
  }
  const extra = 'doubao.com,.doubao.com,byteimg.com,.byteimg.com';
  out.no_proxy = [out.no_proxy, extra].filter(Boolean).join(',');
  out.NO_PROXY = [out.NO_PROXY, extra].filter(Boolean).join(',');
  return out;
}

/**
 * CLI 的 Deno 运行时只接受终端 / FIFO / 普通文件作为 stdin，
 * Node 默认的 pipe 在 macOS 上是 socketpair，会被 CLI 拒绝。
 * 这里优先创建 FIFO；失败时退回 pipe（保留审批写入能力）。
 */
function openStdin(dir) {
  if (process.platform === 'win32') return { target: 'pipe', fd: null, fifo: null };
  const fifo = path.join(dir, '.stdin.fifo');
  try {
    execFileSync('/usr/bin/mkfifo', [fifo], { stdio: 'ignore' });
    const fd = fs.openSync(fifo, fs.constants.O_RDWR);
    return { target: fd, fd, fifo };
  } catch (e) {
    return { target: 'pipe', fd: null, fifo: null };
  }
}

function closeStdin(entry) {
  if (!entry) return;
  if (entry.stdinFd != null) {
    try { fs.closeSync(entry.stdinFd); } catch (_) {}
    entry.stdinFd = null;
  }
  if (entry.stdinFifo) {
    try { fs.unlinkSync(entry.stdinFifo); } catch (_) {}
    entry.stdinFifo = null;
  }
}

function writeStdin(entry, text) {
  if (!entry) return false;
  if (entry.child && entry.child.stdin) {
    entry.child.stdin.write(text);
    return true;
  }
  if (entry.stdinFd != null) {
    fs.writeSync(entry.stdinFd, text);
    return true;
  }
  return false;
}

function killTree(child, signal) {
  if (!child || !child.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (e) {
    try { child.kill(signal); } catch (_) { /* 已退出 */ }
  }
}

module.exports = { cleanEnv, openStdin, closeStdin, writeStdin, killTree };
