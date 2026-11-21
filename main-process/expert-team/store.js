'use strict';

/**
 * 豆姐团本地存储（userData/expert-team）
 *
 * 运行态路径必须在调用时获取（app.getPath 在模块加载阶段不可用），
 * 因此 baseDir() 是函数而不是常量。
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const FILES = {
  usage: 'usage.json',
  plan: 'daily-plan.json',
  layout: 'layout.json',
};

function baseDir() {
  return path.join(app.getPath('userData'), 'expert-team');
}

function ensureDir() {
  fs.mkdirSync(baseDir(), { recursive: true });
  return baseDir();
}

function filePath(name) {
  return path.join(ensureDir(), name);
}

function readJson(name, fallback) {
  try {
    const raw = fs.readFileSync(filePath(name), 'utf8');
    const data = JSON.parse(raw);
    return data == null ? fallback : data;
  } catch (_) {
    return fallback;
  }
}

function writeJson(name, data) {
  const file = filePath(name);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
  return true;
}

function remove(name) {
  try { fs.unlinkSync(filePath(name)); } catch (_) {}
}

module.exports = { FILES, baseDir, ensureDir, filePath, readJson, writeJson, remove };
