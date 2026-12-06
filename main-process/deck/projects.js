'use strict';

/**
 * DeckCraft 每日项目归档
 *
 * 豆包 CLI 目前不支持「项目」参数，因此以「每日一个项目目录 + 任务标题归属」
 * 的方式在 Memora 侧完成归档：所有当天任务落在 deck/projects/<YYYY-MM-DD>/，
 * 并在 project.json 中记录项目名，避免与豆包原有任务混在一起。
 */

const fs = require('fs');
const path = require('path');

function dateKey(d) {
  const date = d instanceof Date ? d : new Date(d || Date.now());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

function projectNameOf(key) {
  return `Memora · DeckCraft · ${key}`;
}

function projectDir(root, key) {
  return path.join(root, 'deck', 'projects', key);
}

/** 确保当天项目目录存在，并写入项目描述 */
function ensureProject(root, key) {
  const dir = projectDir(root, key);
  fs.mkdirSync(dir, { recursive: true });
  const meta = path.join(dir, 'project.json');
  if (!fs.existsSync(meta)) {
    const data = {
      name: projectNameOf(key),
      date: key,
      source: 'memora',
      type: 'deckcraft',
      createdAt: Date.now()
    };
    try { fs.writeFileSync(meta, JSON.stringify(data, null, 2), 'utf8'); } catch (_) { /* 只读目录不阻断 */ }
  }
  return dir;
}

/** 任务所属项目（旧任务没有 projectKey 时按创建日期推导） */
function projectOf(job) {
  const key = (job && job.projectKey) || dateKey(job && job.createdAt);
  return { key, name: projectNameOf(key) };
}

module.exports = { dateKey, projectNameOf, projectDir, ensureProject, projectOf };
