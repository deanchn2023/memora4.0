'use strict';

/**
 * 豆包 Skill 注册表
 *
 * CLI 没有 --skill 参数，因此以「SKILL.md 路径 + 先阅读并遵循」注入提示词。
 * 扫描用户技能与内置技能目录，按 skillId 解析；缓存 5 分钟。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE_MS = 5 * 60 * 1000;

function cliRoot() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'doubao_cli');
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'doubao_cli');
  }
  return path.join(os.homedir(), '.doubao_cli');
}

function workspaceDirs() {
  const base = path.join(cliRoot(), 'agent_mode');
  let ids = [];
  try {
    ids = fs.readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => path.join(base, e.name, 'workspace'));
  } catch (_) {
    return [];
  }
  return ids.filter((dir) => fs.existsSync(dir));
}

/** 读取 SKILL.md frontmatter 的 name/description（只读前 40 行） */
function parseSkill(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
  const lines = text.split(/\r?\n/).slice(0, 40);
  let name = '';
  let description = '';
  if (lines[0] && lines[0].trim() === '---') {
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i].trim() === '---') break;
      const m = lines[i].match(/^(name|description)\s*:\s*(.+)$/i);
      if (m) {
        const value = m[2].replace(/^["']|["']$/g, '').trim();
        if (m[1].toLowerCase() === 'name') name = value;
        else description = value;
      }
    }
  }
  const dir = path.dirname(file);
  return {
    skillId: path.basename(dir),
    name: name || path.basename(dir),
    description: description.slice(0, 200),
    path: file,
    dir,
    source: dir.includes(`${path.sep}.user_skills${path.sep}`) ? 'user' : 'builtin',
    available: true,
  };
}

function createSkills({ log = console, cacheMs = CACHE_MS } = {}) {
  let cache = null;
  let cachedAt = 0;

  function scan() {
    const found = new Map();
    for (const ws of workspaceDirs()) {
      for (const folder of ['.user_skills', '.skills']) {
        const dir = path.join(ws, folder);
        let entries = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (_) {
          continue;
        }
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
          const file = path.join(dir, ent.name, 'SKILL.md');
          if (!fs.existsSync(file)) continue;
          const item = parseSkill(file);
          if (!item) continue;
          // 用户技能优先于内置技能（同名覆盖）
          if (!found.has(item.skillId) || item.source === 'user') found.set(item.skillId, item);
        }
      }
    }
    return [...found.values()].sort((a, b) => a.skillId.localeCompare(b.skillId));
  }

  function list(force = false) {
    const now = Date.now();
    if (!force && cache && now - cachedAt < cacheMs) return cache;
    cache = scan();
    cachedAt = now;
    log.log?.(`[ExpertTeam] 技能扫描：${cache.length} 个`);
    return cache;
  }

  /** 按角色绑定的 skillId 依次尝试，返回第一个可用的 */
  function resolve(role) {
    if (!role) return null;
    const ids = [role.skillId, ...(role.fallbackSkills || [])].filter(Boolean);
    if (!ids.length) return null;
    const all = list();
    for (const id of ids) {
      const hit = all.find((s) => s.skillId === id);
      if (hit) return { ...hit, matched: id };
    }
    return null;
  }

  function availability() {
    const map = {};
    for (const skill of list()) map[skill.skillId] = true;
    return map;
  }

  /** 技能注入前缀；无技能时返回 null（触发层只用人设提示词） */
  function buildPrefix(role, skill) {
    if (!skill) return null;
    return [
      `使用技能：${skill.name}（${skill.skillId}）`,
      `技能目录：${skill.dir}`,
      '请先读取该目录下的 SKILL.md，并严格遵循其中的流程与约束，不要跳过必读步骤。',
    ].join('\n');
  }

  return { list, resolve, availability, buildPrefix, workspaceDirs, cliRoot };
}

module.exports = { createSkills, cliRoot, workspaceDirs, parseSkill };
