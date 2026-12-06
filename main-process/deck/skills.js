'use strict';

/**
 * 豆包技能发现（DeckCraft）
 *
 * 扫描本机豆包 CLI 的 agent workspace：
 *   .../doubao_cli/agent_mode/<agentId>/workspace/.skills      官方技能
 *   .../doubao_cli/agent_mode/<agentId>/workspace/.user_skills 用户技能（同名覆盖官方）
 * 只解析 SKILL.md 的 frontmatter，不加载技能内容；结果缓存 15s。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE_MS = 15000;
const MAX_NAME = 64;
const PPT_RE = /ppt|pptx|slides?|deck|presentation|幻灯片|演示文稿|演示稿/i;
const SAFE_NAME = /^[A-Za-z0-9._\-\u4e00-\u9fa5]+$/;

let cache = { at: 0, skills: [] };

function agentModeRoot() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'doubao_cli', 'agent_mode');
}

function agentWorkspaces() {
  const out = [];
  try {
    for (const ent of fs.readdirSync(agentModeRoot(), { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const ws = path.join(agentModeRoot(), ent.name, 'workspace');
      try {
        if (fs.statSync(ws).isDirectory()) out.push(ws);
      } catch (_) { /* workspace 不存在 */ }
    }
  } catch (_) { /* 未安装豆包 CLI */ }
  return out;
}

function extraDirs() {
  return [
    path.join(os.homedir(), '.doubao', 'skills'),
    path.join(os.homedir(), 'Documents', 'DoubaoWork', '.skills')
  ];
}

/** 读取 SKILL.md 的 YAML frontmatter（name / description / metadata.display_name） */
function readFrontmatter(file) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8').slice(0, 8000);
  } catch (_) {
    return null;
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!m) return null;
  const meta = { name: '', description: '', displayName: '' };
  let key = '';
  for (const line of m[1].split(/\r?\n/)) {
    const dn = /^\s+display_name:\s*(.+)$/.exec(line);
    if (dn) {
      meta.displayName = dn[1].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      const val = kv[2].trim();
      if (key === 'name') meta.name = val.replace(/^["']|["']$/g, '');
      else if (key === 'description') {
        meta.description = val === '>' || val === '|' ? '' : val.replace(/^["']|["']$/g, '');
      }
      continue;
    }
    if (key === 'description' && /^\s+\S/.test(line)) {
      meta.description = `${meta.description} ${line.trim()}`.trim();
    }
  }
  return meta;
}

function scanDir(dir, source) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const meta = readFrontmatter(path.join(dir, ent.name, 'SKILL.md'));
    if (!meta) continue;
    const name = String(meta.name || ent.name).trim();
    if (!name || name.length > MAX_NAME || !SAFE_NAME.test(name)) continue;
    const description = String(meta.description || '').replace(/\s+/g, ' ').trim();
    out.push({
      name,
      displayName: meta.displayName || name,
      description: description.slice(0, 240),
      source,
      ppt: PPT_RE.test(name)
    });
  }
  return out;
}

/** 列出本机技能；用户技能覆盖同名官方技能，PPT 相关优先 */
function list({ refresh } = {}) {
  if (!refresh && Date.now() - cache.at < CACHE_MS) return cache.skills;
  const map = new Map();
  const workspaces = agentWorkspaces();
  for (const ws of workspaces) {
    for (const skill of scanDir(path.join(ws, '.skills'), 'official')) map.set(skill.name, skill);
  }
  for (const ws of workspaces) {
    for (const skill of scanDir(path.join(ws, '.user_skills'), 'user')) map.set(skill.name, skill);
  }
  for (const dir of extraDirs()) {
    for (const skill of scanDir(dir, 'user')) map.set(skill.name, skill);
  }
  const skills = [...map.values()].sort((a, b) => {
    if (a.ppt !== b.ppt) return a.ppt ? -1 : 1;
    if (a.source !== b.source) return a.source === 'user' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  cache = { at: Date.now(), skills };
  return skills;
}

/** 归一化技能名：允许手写；空串表示不指定；非法返回 null */
function normalizeSkill(value) {
  const raw = String(value == null ? '' : value).trim().replace(/^\/+/, '').trim();
  if (!raw) return '';
  if (raw.length > MAX_NAME || !SAFE_NAME.test(raw)) return null;
  return raw;
}

function isWritable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch (_) {
    return false;
  }
}

/** 用户技能写入口（与 list 的扫描源一致） */
function userSkillDir(name) {
  return path.join(os.homedir(), 'Documents', 'DoubaoWork', '.skills', String(name || ''));
}

/** 定位一个技能目录；用户技能优先于官方同名技能 */
function find(name) {
  const target = String(name || '').trim();
  if (!target) return null;
  const dirs = [];
  for (const ws of agentWorkspaces()) {
    dirs.push({ dir: path.join(ws, '.user_skills'), source: 'user' });
    dirs.push({ dir: path.join(ws, '.skills'), source: 'official' });
  }
  for (const dir of extraDirs()) dirs.push({ dir, source: 'user' });
  dirs.sort((a, b) => (a.source === 'user' ? 0 : 1) - (b.source === 'user' ? 0 : 1));
  for (const item of dirs) {
    const dir = path.join(item.dir, target);
    try {
      if (fs.statSync(path.join(dir, 'SKILL.md')).isFile()) {
        return { name: target, dir, source: item.source, writable: isWritable(dir) };
      }
    } catch (_) { /* 继续 */ }
  }
  return null;
}

module.exports = { list, normalizeSkill, find, userSkillDir };
