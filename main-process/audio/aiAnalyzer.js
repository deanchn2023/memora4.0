// ============================================================
// aiAnalyzer.js — 章节 / 关键词 / 翻译（主进程，依赖注入 callAI）
//
// 输入统一为 v2 segments；输出经过边界吸附与 schema 收敛。
// 章节时间点必须落在真实 utterance 边界，否则丢弃。
// ============================================================
const { fmtClock } = require('./exporter');

const MAX_CHUNK_CHARS = 8000;
const CHAPTER_MIN_DURATION_MS = 2 * 60 * 1000;

function speakerLabel(id, speakers) {
  const hit = (speakers || []).find(s => s.id === id);
  return hit ? hit.label : '';
}

/** [mm:ss] 说话人A: 文本 */
function buildLines(segments) {
  return (segments.utterances || []).map(u => {
    const label = speakerLabel(u.speakerId, segments.speakers);
    return '[' + fmtClock(u.startMs) + ']' + (label ? ' ' + label + ':' : '') + ' ' + u.text;
  });
}

/** 按字符数分块，块间重叠 3 句 */
function chunkLines(lines) {
  const chunks = [];
  let buf = [];
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    buf.push(line);
    size += line.length + 1;
    if (size >= MAX_CHUNK_CHARS) {
      chunks.push(buf.join('\n'));
      buf = buf.slice(-3);
      size = buf.reduce((a, s) => a + s.length + 1, 0);
    }
  }
  if (buf.length && size > 0) chunks.push(buf.join('\n'));
  return chunks.length ? chunks : [''];
}

async function callJson(ctx, moduleName, system, user) {
  const { response } = await ctx.callAI({
    module: moduleName,
    category: 'highvol',
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ]
  });
  if (!response || !response.ok) throw new Error(response?._errorDetail || 'AI 服务暂不可用');
  let text = response._fullContent;
  if (!text) {
    try {
      const data = await response.json();
      text = data.choices?.[0]?.message?.content || '';
    } catch (_) {
      text = await response.text().catch(() => '');
    }
  }
  const parsed = ctx.extractJson(text);
  if (!parsed || typeof parsed !== 'object') throw new Error('AI 返回格式无法解析');
  return parsed;
}

function nearestUtterance(utterances, ms, edge) {
  let best = null;
  let bestDiff = Infinity;
  for (const u of utterances) {
    const v = edge === 'end' ? u.endMs : u.startMs;
    const diff = Math.abs(v - ms);
    if (diff < bestDiff) { bestDiff = diff; best = u; }
  }
  return best && bestDiff <= 30000 ? best : null;
}

/** 章节边界吸附与合法性校验 */
function snapChapters(list, segments) {
  const utts = segments.utterances || [];
  if (!utts.length) return [];
  const out = [];
  (Array.isArray(list) ? list : []).forEach((c, i) => {
    if (!c) return;
    const title = String(c.title || '').trim();
    const rawStart = Number(c.startMs != null ? c.startMs : c.start_ms);
    const rawEnd = Number(c.endMs != null ? c.endMs : c.end_ms);
    if (!title || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return;
    const s = nearestUtterance(utts, rawStart, 'start');
    const e = nearestUtterance(utts, rawEnd, 'end');
    if (!s || !e || e.endMs <= s.startMs) return;
    out.push({
      id: 'c' + (i + 1),
      title,
      startMs: s.startMs,
      endMs: e.endMs,
      summary: String(c.summary || '').trim(),
      utteranceIds: utts.filter(u => u.startMs >= s.startMs && u.endMs <= e.endMs).map(u => u.id)
    });
  });
  out.sort((a, b) => a.startMs - b.startMs);
  // 去重叠：后一章起点不得早于前一章终点
  for (let i = 1; i < out.length; i++) {
    if (out[i].startMs < out[i - 1].endMs) out[i].startMs = out[i - 1].endMs;
  }
  return out.filter(c => c.endMs > c.startMs).slice(0, 12);
}

/** 本地兜底章节：按时间等分，用每段首句作标题 */
function localChapters(segments) {
  const utts = segments.utterances || [];
  const total = segments.durationMs || (utts.length ? utts[utts.length - 1].endMs : 0);
  if (!utts.length || total < CHAPTER_MIN_DURATION_MS) return [];
  const count = Math.max(4, Math.min(8, Math.round(total / (8 * 60 * 1000)) || 4));
  const span = total / count;
  const out = [];
  for (let i = 0; i < count; i++) {
    const startMs = Math.round(i * span);
    const endMs = i === count - 1 ? total : Math.round((i + 1) * span);
    const inRange = utts.filter(u => u.startMs < endMs && u.endMs > startMs);
    if (!inRange.length) continue;
    const first = inRange[0];
    const title = String(first.text || '').replace(/[。！？!?，,；;：:].*$/, '').slice(0, 18) || ('第 ' + (i + 1) + ' 段');
    out.push({
      id: 'c' + (i + 1),
      title,
      startMs: inRange[0].startMs,
      endMs: inRange[inRange.length - 1].endMs,
      summary: '',
      utteranceIds: inRange.map(u => u.id),
      local: true
    });
  }
  return out;
}

async function analyzeChapters(ctx, segments) {
  const utts = segments.utterances || [];
  const total = segments.durationMs || (utts.length ? utts[utts.length - 1].endMs : 0);
  if (!utts.length) return { success: true, chapters: [], local: false };
  if (total < CHAPTER_MIN_DURATION_MS) return { success: true, chapters: [], local: false, skipped: 'too-short' };

  const system =
`你是专业的录音章节分析助手。请根据带时间戳的转写文本，把整场录音按主题划分为 5-12 个章节。
只输出合法 JSON，不要解释，不要 markdown 代码块：
{"chapters":[{"title":"不超过14字的章节标题","startMs":0,"endMs":510000,"summary":"一句话概括该章节"}]}
规则：
- startMs/endMs 必须是毫秒整数，范围覆盖整场录音且首尾相接、不重叠。
- 章节标题要具体（如「预算拆分讨论」），不要写「第一部分」这类空泛标题。
- 无法判断时输出较少的章节，但不少于 4 个。`;

  const chunks = chunkLines(buildLines(segments));
  const merged = [];
  for (const chunk of chunks) {
    const data = await callJson(ctx, 'audio_chapters', system, '以下是录音转写：\n\n' + chunk);
    if (Array.isArray(data.chapters)) merged.push(...data.chapters);
    ctx.incrementAICallCount();
  }
  let chapters = snapChapters(merged, segments);
  if (chapters.length < 2) chapters = localChapters(segments);
  if (chapters.length > 12) chapters = chapters.slice(0, 12);
  return { success: true, chapters, local: false };
}

function snapQuotes(list, segments) {
  const utts = segments.utterances || [];
  const out = [];
  (Array.isArray(list) ? list : []).forEach(q => {
    const text = String((q && q.text) || '').trim();
    if (!text) return;
    let ms = Number(q.startMs != null ? q.startMs : q.start_ms);
    let hit = null;
    if (Number.isFinite(ms)) hit = nearestUtterance(utts, ms, 'start');
    if (!hit) {
      const probe = text.slice(0, 6);
      hit = utts.find(u => String(u.text || '').includes(probe));
    }
    if (!hit) return;
    out.push({ text, startMs: hit.startMs, utteranceId: hit.id });
  });
  return out.slice(0, 6);
}

async function analyzeKeywords(ctx, segments) {
  const lines = buildLines(segments);
  const text = lines.slice(0, 600).join('\n');
  const system =
`你是录音内容分析助手。请从转写中提炼关键词与金句。
只输出合法 JSON，不要解释，不要 markdown 代码块：
{"keywords":["关键词"],"quotes":[{"text":"原句","startMs":0}]}
规则：keywords 6-12 个，优先人名/项目/产品/指标等实体；quotes 3-5 条，必须逐字来自原文，startMs 为该句起始毫秒。`;
  const data = await callJson(ctx, 'audio_keywords', system, '以下是录音转写：\n\n' + text);
  ctx.incrementAICallCount();
  return {
    success: true,
    keywords: (Array.isArray(data.keywords) ? data.keywords : [])
      .map(k => String(k || '').trim()).filter(Boolean).slice(0, 12),
    quotes: snapQuotes(data.quotes, segments)
  };
}

async function translateSegments(ctx, segments, targetLang) {
  const utts = segments.utterances || [];
  if (!utts.length) return { success: true, translations: {} };
  const system =
`你是专业翻译。请把每条录音转写翻译为${targetLang || '英文'}，保持原意与语气。
只输出合法 JSON，不要解释，不要 markdown 代码块：
{"translations":[{"id":"u1","text":"译文"}]}
规则：必须覆盖输入中的每一个 id，不得合并或省略。`;
  const translations = {};
  const batches = [];
  for (let i = 0; i < utts.length; i += 60) batches.push(utts.slice(i, i + 60));
  for (const batch of batches.slice(0, 20)) {
    const payload = JSON.stringify(batch.map(u => ({ id: u.id, text: u.text })));
    const data = await callJson(ctx, 'audio_translate', system, payload);
    (data.translations || []).forEach(t => {
      if (t && t.id) translations[String(t.id)] = String(t.text || '');
    });
    ctx.incrementAICallCount();
  }
  return { success: true, translations };
}

/** 单句翻译（双击非中文句子时调用），返回 { success, text } */
async function translateText(ctx, text, targetLang) {
  const src = String(text || '').trim().slice(0, 4000);
  if (!src) return { success: false, error: 'empty text' };
  const system =
`你是专业翻译。请把用户给出的文本翻译为${targetLang || '中文'}，保持原意与语气。
只输出合法 JSON，不要解释，不要 markdown 代码块：
{"text":"译文"}`;
  const data = await callJson(ctx, 'audio_translate_one', system, src);
  ctx.incrementAICallCount();
  const out = String(data.text || '').trim();
  if (!out) return { success: false, error: 'empty translation' };
  return { success: true, text: out };
}

module.exports = {
  analyzeChapters,
  analyzeKeywords,
  translateSegments,
  translateText,
  localChapters,
  snapChapters,
  chunkLines
};
