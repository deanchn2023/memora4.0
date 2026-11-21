// ============================================================
// ffmpeg.js — ffmpeg 可执行文件定位与一次性调用（主进程）
//
// 与 ipc/asr.js 的候选路径规则保持一致，但仅服务音频导出/波形/片段。
// 每次调用按运行时环境解析路径，不在模块加载时快照。
// ============================================================
const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function resolveFfmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const bundledName = process.arch === 'arm64' ? 'ffmpeg-arm64' : 'ffmpeg-x64';
  const candidates = [];
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'bin', bundledName));
    candidates.push(path.join(process.resourcesPath, 'bin', bundledName));
    candidates.push(path.join(process.resourcesPath, 'resources', 'bin', bundledName));
  }
  candidates.push(path.join(__dirname, '..', '..', 'resources', 'bin', bundledName));
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch (_) {}
  }
  return 'ffmpeg';
}

/**
 * 执行一次 ffmpeg，收集 stdout。
 * 返回 { code, stdout, stderr }；超时/启动失败时 reject。
 */
function runFfmpeg(args, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawn(resolveFfmpegPath(), args);
    } catch (e) {
      return reject(e);
    }
    const chunks = [];
    let stderr = '';
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      finish(reject, new Error('ffmpeg 超时'));
    }, o.timeoutMs || 60000);

    proc.stdout.on('data', d => chunks.push(d));
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', err => finish(reject, err));
    proc.on('close', code => finish(resolve, {
      code,
      stdout: Buffer.concat(chunks),
      stderr: stderr.trim()
    }));
  });
}

module.exports = { resolveFfmpegPath, runFfmpeg };
