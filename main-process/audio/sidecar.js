// ============================================================
// sidecar.js — 音频旁车文件读写（主进程共享）
//
// 统一路径安全校验与读写，供 audioSegments / audioStudio 使用。
// 仅允许访问 userData/notebook/audio 目录内的文件。
// ============================================================
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

function audioRoot() {
  return path.join(app.getPath('userData'), 'notebook', 'audio');
}

function isSafeAudioPath(p) {
  if (typeof p !== 'string' || !p.trim()) return false;
  const normalized = path.normalize(p);
  if (!path.isAbsolute(normalized)) return false;
  const root = path.normalize(audioRoot()) + path.sep;
  return normalized.startsWith(root);
}

function sidecarPath(audioPath) {
  return String(audioPath) + '.asr.json';
}

function wavePath(audioPath) {
  return String(audioPath) + '.wave.json';
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.warn('[AudioSidecar] read failed:', file, e.message);
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
}

function readSidecar(audioPath) {
  return readJson(sidecarPath(audioPath), null);
}

function writeSidecar(audioPath, data) {
  writeJson(sidecarPath(audioPath), data);
}

module.exports = {
  audioRoot,
  isSafeAudioPath,
  sidecarPath,
  wavePath,
  readJson,
  writeJson,
  readSidecar,
  writeSidecar
};
