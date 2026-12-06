'use strict';

/**
 * 模板拆解学习方向：版式始终执行，故事线/知识可选。
 */

const ALL = ['layout', 'storyline', 'knowledge'];

function normalizeLearnTargets(value) {
  const picked = new Set(Array.isArray(value) ? value.map((v) => String(v || '').trim()) : []);
  const out = ['layout'];
  if (picked.has('storyline')) out.push('storyline');
  if (picked.has('knowledge')) out.push('knowledge');
  return out;
}

module.exports = { ALL, normalizeLearnTargets };
