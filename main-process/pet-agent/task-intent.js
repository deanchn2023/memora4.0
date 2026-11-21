'use strict';

/**
 * 待办写作意图判定
 *
 * 管线：否定词短路 → 规则命中（confidence 0.9）→ LLM 兜底（失败 fail-closed）。
 * 结果按「标题+描述」哈希缓存，同一待办不重复判定。
 * 纯依赖注入：LLM 由装配层以 classifyLLM(prompt) 注入，不 require 主入口。
 */

const crypto = require('crypto');

const NEGATIVE_WORDS = [
  '阅读', '学习', '开会', '沟通', '打电话', '报销', '审批',
  '付款', '拜访', '面试', '体检',
];

const POSITIVE_GROUPS = [
  { docType: 'doc', words: ['撰写', '起草', '整理成文档', '输出文档', '生成文档', '文档化', '写'] },
  { docType: 'report', words: ['报告', '周报', '月报', '复盘', '总结', '纪要'] },
  { docType: 'plan', words: ['方案', 'prd', '需求文档', '设计文档', '技术方案', '投标文件'] },
  { docType: 'slides', words: ['ppt', '演示稿', '幻灯片'] },
  { docType: 'doc', words: ['手册', '说明书', 'sow', '报价单'] },
];

const EXT_DOC_TYPE = [
  { re: /\.md\b/i, docType: 'doc' },
  { re: /\.docx?\b/i, docType: 'doc' },
  { re: /\.pptx?\b/i, docType: 'slides' },
  { re: /\.xlsx?\b/i, docType: 'sheet' },
  { re: /\.pdf\b/i, docType: 'doc' },
];

const LLM_TIMEOUT_MS = 6000;
const CACHE_MAX = 200;

function hashOf(title, description) {
  return crypto.createHash('sha1')
    .update(`${title || ''}\u0000${description || ''}`)
    .digest('hex');
}

function matchNegative(text) {
  for (const w of NEGATIVE_WORDS) {
    if (text.includes(w)) return w;
  }
  return null;
}

function matchRule(text) {
  const lower = text.toLowerCase();
  for (const ext of EXT_DOC_TYPE) {
    if (ext.re.test(lower)) return { docType: ext.docType, word: '扩展名' };
  }
  for (const group of POSITIVE_GROUPS) {
    for (const w of group.words) {
      if (lower.includes(w)) return { docType: group.docType, word: w };
    }
  }
  return null;
}

function parseJsonLoose(text) {
  const s = String(text || '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch (_) { return null; }
}

function createTaskIntent(deps) {
  const { getSetting, classifyLLM, log = console } = deps || {};
  const cache = new Map();

  function enabled() {
    const v = getSetting ? getSetting('pet.agent.enabled') : undefined;
    return v !== false && v !== 'false';
  }

  function llmEnabled() {
    const v = getSetting ? getSetting('pet.agent.intentLLM') : undefined;
    return v !== false && v !== 'false' && typeof classifyLLM === 'function';
  }

  function remember(hash, result) {
    if (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value;
      cache.delete(first);
    }
    cache.set(hash, result);
  }

  function buildPrompt(title, description) {
    return [
      '判断下面这条待办是否属于「需要产出文档/报告/方案/演示」的写作类任务。',
      '只输出 JSON，不要解释：',
      '{"isWritable":true|false,"docType":"report|plan|doc|slides|sheet|mail","confidence":0~1,"reason":"不超过40字"}',
      '',
      `标题：${title || ''}`,
      `描述：${description || ''}`,
    ].join('\n');
  }

  async function detect(payload) {
    const title = String(payload?.title || '').trim();
    const description = String(payload?.description || '').trim();
    const taskType = payload?.taskType || '';
    const hash = hashOf(title, description);

    if (!enabled()) {
      return { isWritable: false, docType: null, confidence: 0, reason: '已关闭小忆能力', source: 'config', hash };
    }
    if (taskType === 'ai_scheduled') {
      // 已由 AI 小助手调度的任务不重复接管
      return { isWritable: false, docType: null, confidence: 0, reason: 'AI 小助手任务', source: 'rule', hash };
    }
    if (cache.has(hash)) return cache.get(hash);

    const text = `${title} ${description}`;
    const neg = matchNegative(text);
    if (neg) {
      const result = { isWritable: false, docType: null, confidence: 0.95, reason: `命中非写作词：${neg}`, source: 'rule', hash };
      remember(hash, result);
      return result;
    }

    const hit = matchRule(text);
    if (hit) {
      const result = { isWritable: true, docType: hit.docType, confidence: 0.9, reason: `命中写作词：${hit.word}`, source: 'rule', hash };
      remember(hash, result);
      return result;
    }

    if (!llmEnabled()) {
      return { isWritable: false, docType: null, confidence: 0, reason: '规则未命中', source: 'rule', hash };
    }

    try {
      const raw = await Promise.race([
        classifyLLM(buildPrompt(title, description)),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), LLM_TIMEOUT_MS)),
      ]);
      const parsed = parseJsonLoose(raw);
      if (!parsed || typeof parsed.isWritable !== 'boolean') {
        return { isWritable: false, docType: null, confidence: 0, reason: 'LLM 输出不可解析', source: 'llm', hash };
      }
      const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
      const result = {
        isWritable: !!parsed.isWritable,
        docType: parsed.docType || 'doc',
        confidence,
        reason: String(parsed.reason || '').slice(0, 60),
        source: 'llm',
        hash,
      };
      remember(hash, result);
      return result;
    } catch (e) {
      log.warn('[PetAgent] 意图 LLM 判定失败:', e.message);
      return { isWritable: false, docType: null, confidence: 0, reason: 'LLM 判定失败', source: 'llm', hash };
    }
  }

  return { detect, hashOf };
}

module.exports = { createTaskIntent };
