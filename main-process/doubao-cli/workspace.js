'use strict';

/**
 * 豆包 CLI 任务工作区（纯 Node，无 electron 依赖）
 *
 * 所有由 Memora 发起的豆包任务都落在同一个根目录下：
 *   ~/Documents/Memora/DoubaoWork/
 *     <YYYYMMDD>-<slug>-<taskId>/
 *       task.json / prompt.md / output.md / stderr.log / artifacts.json / summary.md
 *       workspace/   ← CLI 的 -C 目录，真实产物在这里
 *
 * 根目录可用 MEMORA_DOUBAO_WORK_ROOT 覆盖（主进程与 MCP 子进程共用同一变量）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ENV_ROOT = 'MEMORA_DOUBAO_WORK_ROOT';

function getRoot() {
  const configured = String(process.env[ENV_ROOT] || '').trim();
  if (configured) return path.resolve(configured);
  return path.join(os.homedir(), 'Documents', 'Memora', 'DoubaoWork');
}

function ensureRoot() {
  const root = getRoot();
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function isInside(root, target) {
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

/** cwd 白名单校验：只允许工作区内的路径 */
function assertInsideRoot(target) {
  const root = getRoot();
  if (!isInside(root, target)) {
    throw new Error(`cwd 必须在豆包工作区内: ${root}`);
  }
  return path.resolve(target);
}

function slugify(title, fallback = 'task') {
  const s = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || fallback;
}

function datePart(d = new Date()) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}${mm}${dd}`;
}

function newTaskId() {
  return 'dbc_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/** 建任务目录，返回 { dir, workspace, root, name } */
function createTaskDir(title, taskId) {
  const root = ensureRoot();
  const name = `${datePart()}-${slugify(title)}-${taskId}`;
  const dir = path.join(root, name);
  const workspaceDir = path.join(dir, 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  return { dir, workspace: workspaceDir, root, name };
}

/** 按目录名倒序（日期前缀天然可排）列出含 task.json 的任务目录 */
function listTaskDirs(limit = 50) {
  const root = getRoot();
  if (!fs.existsSync(root)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => path.join(root, e.name))
    .filter((dir) => fs.existsSync(path.join(dir, 'task.json')))
    .sort((a, b) => path.basename(b).localeCompare(path.basename(a)))
    .slice(0, Math.max(1, limit));
}

/** 按 taskId 找任务目录（task.json 内 id 匹配） */
function findTaskDir(taskId) {
  const id = String(taskId || '');
  if (!id) return null;
  const dirs = listTaskDirs(1000);
  for (const dir of dirs) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
      if (rec && rec.id === id) return dir;
    } catch (e) {
      /* 跳过损坏记录 */
    }
  }
  return null;
}

module.exports = {
  ENV_ROOT,
  getRoot,
  ensureRoot,
  isInside,
  assertInsideRoot,
  slugify,
  newTaskId,
  createTaskDir,
  listTaskDirs,
  findTaskDir,
};
