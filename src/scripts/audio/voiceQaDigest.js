// ============================================================
// voiceQaDigest.js — 会议结束后的问答整理
//
// 把一场录音中产生的全部问答交给当前知识跟随引擎（豆包 CLI / DSH），
// 合并重复问题，输出「问题清单 + 统一答复」。
// 只负责生成与解析，不碰 DOM 与存储；由 audioQaHistory 调用与落盘。
// ============================================================
(function () {
  'use strict';

  var MAX_INPUT_ITEMS = 40;
  var MAX_INPUT_CHARS = 16000;
  var MAX_ITEMS = 40;
  var GEN_TIMEOUT_MS = 180000;

  function t(key, fallback) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback);
    }
    return fallback || key;
  }

  function buildPrompt(answers, opts) {
    var list = (Array.isArray(answers) ? answers : [])
      .filter(function (a) { return a && String(a.question || '').trim(); })
      .sort(function (a, b) { return (a.startMs || 0) - (b.startMs || 0); })
      .slice(-MAX_INPUT_ITEMS);
    var lines = [];
    var used = 0;
    list.forEach(function (a, i) {
      var q = String(a.question || '').trim().slice(0, 300);
      var ans = String(a.answer || '').trim().slice(0, 800);
      var block = (i + 1) + '. 问：' + q + '\n答：' + (ans || '（无答案）');
      if (used + block.length > MAX_INPUT_CHARS) return;
      used += block.length;
      lines.push(block);
    });
    var title = String((opts && opts.title) || '').trim();
    return [
      '你是会议问答整理助手。下面是一场会议中产生的问答记录（来自实时知识跟随，可能重复或表述不一致）。',
      '请合并语义重复的问题，用统一口径给出答复，只输出 JSON（不要 markdown 代码块、不要额外说明）：',
      '{"items":[{"question":"规范化后的问题","answer":"统一后的答复"}]}',
      '要求：',
      '1. 只保留有信息量的问题，按主题合并，最多 ' + MAX_ITEMS + ' 条；',
      '2. 答复综合所有相关答案，保留关键结论、数字、负责人、时间等事实；说法冲突时采用更具体、更晚的记录；',
      '3. 不得编造记录之外的信息；确实无法回答的写「会议中未明确」；',
      '4. 问题列表按重要度排序。',
      '5. 无论原始问答是何语种，问题与答复统一使用简体中文输出。',
      title ? '会议标题：' + title : '',
      '问答记录：',
      lines.join('\n') || '（无问答记录）'
    ].filter(Boolean).join('\n');
  }

  function parseJson(text) {
    var raw = String(text || '').trim();
    if (!raw) return null;
    raw = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    var start = raw.indexOf('{');
    var end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(raw.slice(start, end + 1)); } catch (_) { return null; }
  }

  function sanitize(parsed) {
    var items = parsed && Array.isArray(parsed.items) ? parsed.items : [];
    var out = [];
    items.forEach(function (it) {
      if (!it) return;
      var question = String(it.question || '').trim().slice(0, 1000);
      if (!question) return;
      out.push({
        question: question,
        answer: String(it.answer || '').trim().slice(0, 4000)
      });
    });
    out = out.slice(0, MAX_ITEMS);
    if (!out.length) return null;
    return { generatedAt: new Date().toISOString(), items: out };
  }

  /**
   * 整理一场录音的全部问答。
   * @param {Array} answers 旁车 answers（含 question/answer/startMs）
   * @param {{title?:string}} [opts]
   * @returns {Promise<{ok:boolean, digest?:Object, error?:string}>}
   */
  async function generate(answers, opts) {
    if (!Array.isArray(answers) || answers.length < 2) {
      return { ok: false, error: t('kf.digest.tooFew', '问答少于 2 条，无需整理') };
    }
    if (!window.KnowledgeRunner || !window.KnowledgeRunner.runPrompt) {
      return { ok: false, error: t('kf.digest.unavailable', '问答引擎不可用') };
    }
    var res = await window.KnowledgeRunner.runPrompt(
      buildPrompt(answers, opts), {}, { timeoutMs: GEN_TIMEOUT_MS }
    );
    if (!res || res.status !== 'done') {
      return { ok: false, error: (res && res.error) || t('kf.digest.failed', '问题整理失败') };
    }
    var digest = sanitize(parseJson(res.answer));
    if (!digest) {
      return { ok: false, error: t('kf.digest.parseFailed', '整理结果解析失败，可重试') };
    }
    return { ok: true, digest: digest };
  }

  window.VoiceQaDigest = { generate: generate, buildPrompt: buildPrompt, parseJson: parseJson };
})();
