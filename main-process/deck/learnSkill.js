'use strict';

/**
 * 持续学习技能沉淀：默认写回生成该 PPT 的技能，输入新名称时创建用户技能。
 * 所有沉淀同时归档到 userData/deck/learned-skills，升级不丢失。
 */

const fs = require('fs');
const path = require('path');
const skills = require('./skills');

const MAX_ARCHIVES = 20;
const POINTER = 'references/deckcraft-learning.md';

function linesOf(value, max) {
  return (Array.isArray(value) ? value : [])
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .slice(0, max);
}

function collect(learning) {
  const history = Array.isArray(learning && learning.history) ? learning.history : [];
  const learned = [];
  const notLearned = [];
  const rules = [];
  const guidance = [];
  for (const item of history) {
    linesOf(item.learned, 10).forEach((t) => learned.push(t));
    linesOf(item.notLearned, 10).forEach((t) => notLearned.push(t));
    linesOf(item.learnings, 10).forEach((t) => rules.push(t));
    if (item.guidance) guidance.push(String(item.guidance).trim());
  }
  const uniq = (arr) => [...new Set(arr)];
  return {
    learned: uniq(learned).slice(-20),
    notLearned: uniq(notLearned).slice(-20),
    rules: uniq(rules).slice(-20),
    guidance: uniq(guidance).slice(-10)
  };
}

function sectionMarkdown({ template, learning }) {
  const data = collect(learning);
  const id = String((template && template.id) || 'template');
  const name = String((template && template.name) || id);
  const best = Number(learning && learning.bestOverall) || 0;
  const rounds = Array.isArray(learning && learning.history) ? learning.history.length : 0;
  const body = [];
  body.push(`### ${name}`);
  body.push(`- 学习轮次：${rounds}；最佳对齐度：${best}；目标评分：${learning && learning.targetScore ? learning.targetScore : 95}`);
  if (data.rules.length) body.push(`- 可执行规则：\n${data.rules.map((t) => `  - ${t}`).join('\n')}`);
  if (data.learned.length) body.push(`- 已达成：\n${data.learned.map((t) => `  - ${t}`).join('\n')}`);
  if (data.notLearned.length) body.push(`- 尚未掌握：\n${data.notLearned.map((t) => `  - ${t}`).join('\n')}`);
  if (data.guidance.length) body.push(`- 人工补充指导：\n${data.guidance.map((t) => `  - ${t}`).join('\n')}`);
  return `<!-- deckcraft-learning:${id}:begin -->\n${body.join('\n')}\n<!-- deckcraft-learning:${id}:end -->`;
}

function mergeReference(file, template, learning) {
  const section = sectionMarkdown({ template, learning });
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { /* 新文件 */ }
  if (!raw.trim()) {
    raw = '# DeckCraft 持续学习附录\n\n> 由人工纠正样本对比学习生成，按模板分节累计。\n';
  }
  const id = String((template && template.id) || 'template');
  const re = new RegExp(`<!-- deckcraft-learning:${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:begin -->[\\s\\S]*?<!-- deckcraft-learning:${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:end -->`);
  raw = re.test(raw) ? raw.replace(re, section) : `${raw.trimEnd()}\n\n${section}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, raw, 'utf8');
}

function ensurePointer(skillFile) {
  let raw = fs.readFileSync(skillFile, 'utf8');
  if (raw.includes(POINTER)) return false;
  try {
    const stamp = Date.now();
    fs.copyFileSync(skillFile, `${skillFile}.bak-${stamp}`);
    const baks = fs.readdirSync(path.dirname(skillFile))
      .filter((f) => f.startsWith('SKILL.md.bak-')).sort().reverse();
    baks.slice(3).forEach((f) => { try { fs.rmSync(path.join(path.dirname(skillFile), f), { force: true }); } catch (_) {} });
  } catch (_) { /* 备份失败不阻断 */ }
  raw = `${raw.trimEnd()}\n\n## 持续学习附录（DeckCraft）\n\n- 经验规则见 \`${POINTER}\`，按模板分节累计；生成时优先遵守。\n`;
  fs.writeFileSync(skillFile, raw, 'utf8');
  return true;
}

function archive({ getUserData, skillName, dir, template }) {
  const base = getUserData && getUserData();
  if (!base) return '';
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const dest = path.join(base, 'deck', 'learned-skills', skillName, stamp);
  try {
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(path.join(dir, 'SKILL.md'), path.join(dest, 'SKILL.md'));
    const ref = path.join(dir, 'references', 'deckcraft-learning.md');
    if (fs.existsSync(ref)) {
      fs.mkdirSync(path.join(dest, 'references'), { recursive: true });
      fs.copyFileSync(ref, path.join(dest, 'references', 'deckcraft-learning.md'));
    }
    const root = path.join(base, 'deck', 'learned-skills', skillName);
    const dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse();
    dirs.slice(MAX_ARCHIVES).forEach((name) => {
      try { fs.rmSync(path.join(root, name), { recursive: true, force: true }); } catch (_) {}
    });
    return dest;
  } catch (e) {
    console.warn('[Deck] 归档学习技能失败:', e.message);
    return '';
  }
}

/**
 * 写回技能。
 * @returns {{ok:boolean, skillName?:string, skillPath?:string, mode?:'appended'|'created'|'failed', archivePath?:string, error?:string}}
 */
function writeLearning({ getUserData, skillName, baseSkill, template, learning }) {
  const name = skills.normalizeSkill(skillName || baseSkill || '');
  if (!name || name === '.' || name === '..' || name.includes('..')) return { ok: false, error: 'INVALID_SKILL' };
  const found = skills.find(name);
  let dir = '';
  let mode = 'appended';
  if (found) {
    if (!found.writable) return { ok: false, error: 'SKILL_READONLY', skillName: name, skillPath: found.dir };
    try {
      ensurePointer(path.join(found.dir, 'SKILL.md'));
      mergeReference(path.join(found.dir, 'references', 'deckcraft-learning.md'), template, learning);
      dir = found.dir;
    } catch (e) {
      return { ok: false, error: 'SKILL_WRITE_FAILED', message: e.message, skillName: name, skillPath: found.dir };
    }
  } else {
    dir = skills.userSkillDir(name);
    try {
      fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
      const base = skills.normalizeSkill(baseSkill || '');
      const desc = base && base !== name
        ? `在 /${base} 基础上叠加 DeckCraft 人工纠正学习结论的用户技能`
        : 'DeckCraft 持续学习沉淀的用户技能';
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\n${desc}。\n\n## 持续学习附录（DeckCraft）\n\n- 经验规则见 \`${POINTER}\`，按模板分节累计；生成时优先遵守。\n`, 'utf8');
      mergeReference(path.join(dir, 'references', 'deckcraft-learning.md'), template, learning);
      mode = 'created';
    } catch (e) {
      return { ok: false, error: 'SKILL_CREATE_FAILED', message: e.message, skillName: name, skillPath: dir, mode: 'failed' };
    }
  }
  const archivePath = archive({ getUserData, skillName: name, dir, template });
  return { ok: true, skillName: name, skillPath: dir, mode, archivePath };
}

module.exports = { writeLearning, collect };
