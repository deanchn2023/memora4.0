// ============================================================
// segmentsStore.js — 转写旁车 v2 纯数据层（无 Electron 依赖）
//
// 职责：把 v1/v2/缺失旁车归一化为 v2：
//   { version:2, language, durationMs, speakers[], utterances[], chapters[] }
// 供 audioSegments IPC、导出、AI 章节/关键词共用。
// ============================================================

const MAX_UTTERANCES = 2000;
const MAX_CHAPTERS = 50;
const MAX_TEXT = 8000;
const MAX_ANSWERS = 100;
const MAX_QUESTION_TEXT = 1000;
const MAX_ANSWER_TEXT = 4000;
const MAX_SOURCES = 5;
const MAX_DIGEST_ITEMS = 60;
const MAX_TRANSLATIONS = 2000;
const MAX_TRANSLATION_TEXT = 4000;
const SPEAKER_COLORS = ['#007aff', '#34c759', '#ff9500', '#af52de', '#ff3b30', '#5ac8fa'];

function toInt(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : (fallback || 0);
}

function toText(v) {
  return String(v == null ? '' : v).slice(0, MAX_TEXT);
}

/** 仅按句末标点/换行切句（与现有音频知识页规则一致） */
function splitSentences(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  try {
    return raw.split(/(?<=[。！？!?])|[\r\n]+/).map(s => s.trim()).filter(Boolean);
  } catch (_) {
    const parts = raw.match(/[^。！？!?\r\n]+[。！？!?]?/g);
    return parts ? parts.map(s => s.trim()).filter(Boolean) : [];
  }
}

/** 无时间戳文本 → 按字数占比估算 utterance（旧录音迁移兜底） */
function estimateUtterances(text, durationMs) {
  const segs = splitSentences(text).slice(0, MAX_UTTERANCES);
  if (!segs.length) return [];
  const weights = segs.map(s => Math.max(1, s.replace(/\s/g, '').length));
  const total = weights.reduce((a, b) => a + b, 0);
  const totalMs = durationMs > 0 ? durationMs : Math.max(60000, segs.length * 4000);
  let acc = 0;
  return segs.map((s, i) => {
    const startMs = Math.round((acc / total) * totalMs);
    acc += weights[i];
    const endMs = i === segs.length - 1 ? totalMs : Math.round((acc / total) * totalMs);
    return {
      id: 'u' + (i + 1),
      text: s,
      startMs,
      endMs: Math.max(startMs + 1, endMs),
      speakerId: null,
      confidence: null,
      edited: false,
      estimated: true
    };
  });
}

function cleanSpeakers(list) {
  const out = [];
  const seen = new Set();
  (Array.isArray(list) ? list : []).forEach((s, i) => {
    if (!s) return;
    const id = String(s.id || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      label: toText(s.label).trim() || ('说话人 ' + String.fromCharCode(65 + (i % 26))),
      color: /^#[0-9a-f]{6}$/i.test(String(s.color || '')) ? s.color : SPEAKER_COLORS[i % SPEAKER_COLORS.length]
    });
  });
  return out;
}

function cleanUtterances(list) {
  if (!Array.isArray(list)) return [];
  const map = new Map();
  let autoId = 0;
  for (const u of list) {
    if (!u) continue;
    const text = toText(u.text).trim();
    const startMs = toInt(u.startMs != null ? u.startMs : u.start_time, NaN);
    let endMs = toInt(u.endMs != null ? u.endMs : u.end_time, NaN);
    if (!text || !isFinite(startMs) || !isFinite(endMs) || endMs < startMs) continue;
    if (endMs === startMs) endMs = startMs + 1;
    autoId += 1;
    const speakerId = u.speakerId != null && u.speakerId !== '' ? String(u.speakerId) : null;
    const conf = Number(u.confidence);
    const item = {
      id: String(u.id || ('u' + autoId)),
      text,
      startMs,
      endMs,
      speakerId,
      confidence: Number.isFinite(conf) ? conf : null,
      edited: u.edited === true
    };
    // 去重键：起止时间 + 说话人；后到的稳定句覆盖先到的
    map.set(startMs + ':' + endMs + ':' + (speakerId || ''), item);
  }
  return Array.from(map.values())
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, MAX_UTTERANCES)
    .map((u, i) => ({ ...u, id: u.id || ('u' + (i + 1)) }));
}

function cleanChapters(list) {
  const out = [];
  const seen = new Set();
  (Array.isArray(list) ? list : []).forEach((c, i) => {
    if (!c) return;
    const title = toText(c.title).trim();
    const startMs = toInt(c.startMs, NaN);
    const endMs = toInt(c.endMs, NaN);
    if (!title || !isFinite(startMs) || !isFinite(endMs) || endMs <= startMs) return;
    const id = String(c.id || ('c' + (i + 1)));
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      title,
      startMs,
      endMs,
      summary: toText(c.summary).trim(),
      utteranceIds: Array.isArray(c.utteranceIds) ? c.utteranceIds.map(String).slice(0, 500) : []
    });
  });
  return out.sort((a, b) => a.startMs - b.startMs).slice(0, MAX_CHAPTERS);
}

/** 知识跟随来源引用：标题 + 命中片段，统一截断 */
function cleanSources(list) {
  const out = [];
  (Array.isArray(list) ? list : []).forEach((s) => {
    if (!s) return;
    const title = toText(s.title).trim().slice(0, 200);
    if (!title && !s.noteId) return;
    out.push({
      noteId: String(s.noteId || ''),
      title: title || '未命名笔记',
      snippet: toText(s.snippet).trim().slice(0, 400)
    });
  });
  return out.slice(0, MAX_SOURCES);
}

/** 知识跟随问答：校验 / 截断 / 按 id 去重，单场保留最新 100 条 */
function cleanAnswers(list) {
  const map = new Map();
  (Array.isArray(list) ? list : []).forEach((a, i) => {
    if (!a) return;
    const question = toText(a.question).trim().slice(0, MAX_QUESTION_TEXT);
    if (!question) return;
    const id = String(a.id || ('a' + (i + 1)));
    const startMs = Math.max(0, toInt(a.startMs, 0));
    const createdAt = a.createdAt && !isNaN(Date.parse(a.createdAt))
      ? new Date(a.createdAt).toISOString()
      : new Date().toISOString();
    map.set(id, {
      id,
      mode: a.mode === 'auto' ? 'auto' : 'manual',
      question,
      answer: toText(a.answer).trim().slice(0, MAX_ANSWER_TEXT),
      utteranceId: a.utteranceId ? String(a.utteranceId) : '',
      startMs,
      endMs: Math.max(startMs, toInt(a.endMs, startMs)),
      speakerId: a.speakerId ? String(a.speakerId) : '',
      sources: cleanSources(a.sources),
      createdAt
    });
  });
  return Array.from(map.values())
    .sort((a, b) => a.startMs - b.startMs)
    .slice(-MAX_ANSWERS);
}

/** 会议结束后的「问题清单 + 统一答复」：合并重复问题后的整理结果 */
function cleanDigest(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
  const items = raw.items.map((it) => {
    if (!it) return null;
    const question = toText(it.question).trim().slice(0, MAX_QUESTION_TEXT);
    if (!question) return null;
    return {
      question,
      answer: toText(it.answer).trim().slice(0, MAX_ANSWER_TEXT)
    };
  }).filter(Boolean).slice(0, MAX_DIGEST_ITEMS);
  if (!items.length) return null;
  const ts = raw.generatedAt && !isNaN(Date.parse(raw.generatedAt))
    ? new Date(raw.generatedAt).toISOString()
    : new Date().toISOString();
  return { generatedAt: ts, items };
}

/**
 * 单句译文：{ utteranceId: 中文译文 }。
 * 传入 utterances 时仅保留仍存在的句子，防止旁车无限增长。
 */
function cleanTranslations(raw, utterances) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const valid = new Set((Array.isArray(utterances) ? utterances : []).map(u => String(u.id)));
  const out = {};
  let count = 0;
  Object.keys(src).forEach((key) => {
    if (count >= MAX_TRANSLATIONS) return;
    const id = String(key);
    if (valid.size && !valid.has(id)) return;
    const text = toText(src[key]).trim().slice(0, MAX_TRANSLATION_TEXT);
    if (!text) return;
    out[id] = text;
    count += 1;
  });
  return out;
}

/**
 * 归一化为 v2。
 * opts: { content, durationMs, language, isNew }
 *   content  — 旁车为空时用于估算 utterance 的笔记正文
 *   isNew    — 新录音保存时确保存在说话人（全部兜底为「说话人 A」）
 */
function normalize(raw, opts) {
  const o = opts || {};
  const src = raw && typeof raw === 'object' ? raw : {};
  const durationMs = toInt(o.durationMs != null ? o.durationMs : src.durationMs, 0);
  let utterances = cleanUtterances(src.utterances);
  if (!utterances.length && o.content) utterances = estimateUtterances(o.content, durationMs);

  let speakers = cleanSpeakers(src.speakers);
  const known = new Set(speakers.map(s => s.id));

  // 从 utterance 的 speakerId 反推说话人表（ASR 已返回 diarization 时）
  utterances.forEach(u => {
    if (!u.speakerId || known.has(u.speakerId)) return;
    known.add(u.speakerId);
    speakers.push({
      id: u.speakerId,
      label: '说话人 ' + String.fromCharCode(65 + (speakers.length % 26)),
      color: SPEAKER_COLORS[speakers.length % SPEAKER_COLORS.length]
    });
  });

  // 新录音：无任何说话人数据时兜底单说话人，保证「每句都有说话人」
  if (o.isNew === true && utterances.length && !speakers.length) {
    speakers = [{ id: 'spk1', label: '说话人 A', color: SPEAKER_COLORS[0] }];
    assignSpeaker(utterances, 'spk1');
  }

  // 丢弃指向不存在说话人的引用，避免 UI 出现空标签
  if (speakers.length) {
    const ids = new Set(speakers.map(s => s.id));
    utterances = utterances.map(u => (u.speakerId && !ids.has(u.speakerId) ? { ...u, speakerId: null } : u));
  }

  return {
    version: 2,
    language: String(src.language || o.language || 'zh-CN').slice(0, 32),
    durationMs,
    speakers,
    utterances,
    chapters: cleanChapters(src.chapters),
    answers: cleanAnswers(src.answers),
    translations: cleanTranslations(src.translations, utterances),
    qaDigest: cleanDigest(src.qaDigest)
  };
}

function assignSpeaker(list, speakerId) {
  list.forEach(u => { if (!u.speakerId) u.speakerId = speakerId; });
}

module.exports = {
  MAX_UTTERANCES,
  MAX_CHAPTERS,
  MAX_ANSWERS,
  MAX_DIGEST_ITEMS,
  SPEAKER_COLORS,
  cleanAnswers,
  cleanDigest,
  splitSentences,
  estimateUtterances,
  cleanSpeakers,
  cleanUtterances,
  cleanChapters,
  cleanTranslations,
  normalize
};
