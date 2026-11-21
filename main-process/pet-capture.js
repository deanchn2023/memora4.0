'use strict';

/**
 * 桌宠右键「截图 / 录屏」：直接复用 macOS 系统自带的 screencapture。
 *
 * 边界：只负责拉起系统界面与进程生命周期，不做画布合成、不读取屏幕内容、
 * 不写业务数据。文件按系统「截屏」偏好目录落盘（缺失时回退桌面）。
 *
 * 参数要点（实测）：
 *  - `-i -o <png>`：交互式选区截图，必须显式给文件路径，否则秒退并报
 *    "no file specified"；`-v` 与 `-i` 互斥（"video not valid with -i"）。
 *  - `-i -U <mov>`：交互式工具栏，可在系统工具栏里选「录制所选部分」，
 *    按菜单栏停止按钮结束。系统同一时刻只允许一个交互式截图/录屏。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { Notification, shell, app } = require('electron');

const SCREENCAP = '/usr/sbin/screencapture';
const PERMISSION_RE = /not permitted|not authorized|denied|could not create image/i;

/** @type {{child:import('child_process').ChildProcess,file:string,stderr:string}|null} */
let recording = null;
/** 系统同一时刻只允许一个交互式截屏会话 */
let interactiveBusy = false;
let quitHookBound = false;

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function notify(title, body) {
  try { new Notification({ title, body }).show(); } catch (_) {}
}

/** 系统「截屏」偏好里的保存目录（不可用时回退桌面） */
function captureDir() {
  try {
    const dir = execFileSync('/usr/bin/defaults', ['read', 'com.apple.screencapture', 'location'], { encoding: 'utf8' })
      .trim()
      .replace(/^~/, os.homedir());
    if (dir && fs.existsSync(dir)) return dir;
  } catch (_) {}
  try {
    const desktop = path.join(os.homedir(), 'Desktop');
    if (fs.existsSync(desktop)) return desktop;
  } catch (_) {}
  return os.homedir();
}

function makeFile(kind, ext) {
  return path.join(captureDir(), `小忆${kind} ${stamp()}.${ext}`);
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (_) { return -1; }
}

/** 系统「屏幕录制」权限未授予时的提示（screencapture 会静默失败） */
function permissionHint() {
  notify('需要「屏幕录制」权限', '请到 系统设置 → 隐私与安全性 → 屏幕录制，勾选 Memora Vault 后重试。');
  try { shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'); } catch (_) {}
}

function reportFailure(error, file) {
  if (PERMISSION_RE.test(error)) { permissionHint(); return; }
  const brief = String(error || '').split('\n')[0].replace(/screencapture:\s*/i, '').trim();
  notify('截图/录屏没能启动', brief ? `系统提示：${brief}` : '请稍后重试。');
}

function finish(file, title) {
  if (fileSize(file) <= 0) return false;
  notify(title, path.basename(file));
  try { shell.showItemInFolder(file); } catch (_) {}
  return true;
}

/** 交互式选区截图：系统选区界面 → 保存到系统截屏偏好目录 */
function takeScreenshot() {
  return new Promise((resolve) => {
    if (recording || interactiveBusy) {
      notify('已有截屏/录屏进行中', '请先结束当前截屏或录屏，再试一次。');
      resolve({ ok: false, reason: 'busy' });
      return;
    }
    const file = makeFile('截图', 'png');
    let child;
    try {
      child = spawn(SCREENCAP, ['-i', '-o', file], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (_) {
      notify('截图不可用', '无法启动系统截图。');
      resolve({ ok: false, reason: 'spawn-failed' });
      return;
    }
    interactiveBusy = true;
    let stderr = '';
    let done = false;
    const settle = (result) => {
      if (done) return;
      done = true;
      interactiveBusy = false;
      resolve(result);
    };
    child.stderr.on('data', (d) => { stderr += String(d || ''); });
    child.on('error', () => {
      interactiveBusy = false;
      notify('截图不可用', '无法启动系统截图。');
      settle({ ok: false, reason: 'spawn-failed' });
    });
    child.on('close', (code) => {
      interactiveBusy = false;
      if (fileSize(file) > 0) { finish(file, '截图已保存'); settle({ ok: true, file }); return; }
      if (code !== 0 && stderr) { reportFailure(stderr, file); settle({ ok: false, reason: 'failed' }); return; }
      settle({ ok: false, reason: 'cancelled' }); // Esc 取消，静默
    });
  });
}

function bindQuitHook() {
  if (quitHookBound) return;
  quitHookBound = true;
  try {
    app.once('will-quit', () => {
      if (recording) {
        try { recording.child.kill('SIGINT'); } catch (_) {}
      }
    });
  } catch (_) {}
}

/**
 * 录屏：拉起系统截图工具栏（-U），在工具栏里选「录制所选部分」→ 录制；
 * 结束时点菜单栏停止按钮或右键「停止录屏」，视频保存到系统截屏目录。
 */
function startRecording() {
  if (recording) return { ok: false, reason: 'busy' };
  if (interactiveBusy) {
    notify('已有截屏/录屏进行中', '请先结束当前截屏或录屏，再试一次。');
    return { ok: false, reason: 'busy' };
  }
  const file = makeFile('录屏', 'mov');
  let child;
  try {
    child = spawn(SCREENCAP, ['-i', '-U', file], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (_) {
    notify('录屏不可用', '无法启动系统录屏。');
    return { ok: false, reason: 'spawn-failed' };
  }
  bindQuitHook();
  const rec = { child, file, stderr: '', startedAt: Date.now() };
  recording = rec;
  child.stderr.on('data', (d) => { rec.stderr += String(d || ''); });
  child.on('error', () => {
    if (recording === rec) recording = null;
    notify('录屏不可用', '无法启动系统录屏。');
  });
  child.on('close', (code) => {
    if (recording === rec) recording = null;
    if (finish(file, '录屏已保存')) return;
    if (code !== 0 && rec.stderr) { reportFailure(rec.stderr, file); return; }
    notify('录屏已结束', '没有生成视频文件；若刚打开工具栏就关闭，可再次从菜单开始。');
  });
  notify('录屏已就绪', '在系统工具栏选择「录制所选部分」并点录制；结束时点菜单栏停止按钮。');
  return { ok: true, file };
}

/** 停止录屏：向系统进程发送中断信号，使其正常收尾并写入视频文件 */
function stopRecording() {
  if (!recording) return { ok: false, reason: 'idle' };
  try { recording.child.kill('SIGINT'); } catch (_) {}
  return { ok: true };
}

function isRecording() {
  return !!recording;
}

module.exports = { takeScreenshot, startRecording, stopRecording, isRecording };
