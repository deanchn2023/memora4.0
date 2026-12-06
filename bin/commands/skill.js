/**
 * bin/commands/skill.js
 * memora skill install：把仓库内 skills/<name>/ 安装到本机 Trae Skills 目录
 *
 * 用法：
 *   memora skill install [--name <skill>] [--dir <目标目录>] [--force] [--json]
 *
 * 版本比较：读取 SKILL.md frontmatter 的 version 行；不同版本且未 --force 时拒绝覆盖。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SKILL_NAMES = ['memora-engineering', 'memora-release'];

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function sourceDir(name) {
  return path.join(__dirname, '..', '..', 'skills', name);
}

function targetDir(name, flags) {
  if (flags.dir && flags.dir !== true) {
    const base = path.resolve(String(flags.dir));
    return flags.name && flags.name !== true ? base : path.join(base, name);
  }
  return path.join(os.homedir(), '.trae-cn', 'skills', name);
}

function readVersion(dir) {
  try {
    const raw = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    const match = raw.match(/^version:\s*(.+)$/m);
    return match ? match[1].trim() : '';
  } catch (_) {
    return '';
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function installOne(name, flags) {
  const source = sourceDir(name);
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) throw fail('SKILL_SOURCE_MISSING', name + ' 源文件不存在');

  const target = targetDir(name, flags);
  const sourceVersion = readVersion(source);
  const exists = fs.existsSync(path.join(target, 'SKILL.md'));
  const targetVersion = exists ? readVersion(target) : '';

  if (exists && targetVersion === sourceVersion && !flags.force) {
    return { installed: false, upToDate: true, version: sourceVersion, target };
  }
  if (exists && targetVersion !== sourceVersion && !flags.force) {
    throw fail('VERSION_CONFLICT',
      name + ' 已安装版本 ' + (targetVersion || '未知') + '，仓库版本 ' + (sourceVersion || '未知') + '；如需覆盖请加 --force');
  }

  copyDir(source, target);
  return {
    installed: true,
    upToDate: false,
    previousVersion: targetVersion || '',
    version: sourceVersion,
    target,
  };
}

function install(flags) {
  let names = SKILL_NAMES.slice();
  if (flags.name && flags.name !== true) {
    const name = String(flags.name);
    if (!SKILL_NAMES.includes(name)) throw fail('UNKNOWN_SKILL', '未知 Skill: ' + name);
    names = [name];
  }
  const skills = names.map(name => Object.assign({ name }, installOne(name, flags)));
  const data = {
    installed: skills.some(s => s.installed),
    upToDate: skills.every(s => s.upToDate),
    skills,
  };
  if (skills.length === 1) {
    data.target = skills[0].target;
    data.version = skills[0].version;
  }
  return data;
}

function run(action, flags = {}) {
  try {
    if (action !== 'install') throw fail('UNKNOWN_ACTION', '未知操作: memora skill ' + action);
    const data = install(flags);
    if (flags.json) {
      console.log(JSON.stringify({ ok: true, data }));
    } else {
      (data.skills || []).forEach((s) => {
        if (s.upToDate) console.log('✓ ' + s.name + ' 已是最新版本 ' + s.version + ': ' + s.target);
        else console.log('✓ 已安装 ' + s.name + ' ' + s.version + ' -> ' + s.target);
      });
    }
    return data;
  } catch (e) {
    const error = (e && (e.message || e.code)) || 'ERROR';
    if (flags.json) console.log(JSON.stringify({ ok: false, error }));
    else console.error('✗ ' + error);
    process.exitCode = 1;
    return null;
  }
}

module.exports = { run };
