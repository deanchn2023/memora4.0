// ============================================================
// exporter.js — 转写导出（Markdown / TXT / SRT / VTT）
// 纯函数，无 Electron 依赖；由 ipc/audioStudio.js 调用。
// ============================================================

function pad(n, w) {
  return String(Math.max(0, Math.floor(n))).padStart(w || 2, '0');
}

/** 毫秒 → HH:MM:SS（时间戳展示） */
function fmtClock(ms) {
  const t = Math.max(0, Math.round(Number(ms) || 0));
  return pad(t / 3600000) + ':' + pad((t % 3600000) / 60000) + ':' + pad((t % 60000) / 1000);
}

/** 毫秒 → HH:MM:SS,mmm（SRT） */
function fmtSrt(ms) {
  const t = Math.max(0, Math.round(Number(ms) || 0));
  return fmtClock(t) + ',' + pad(t % 1000, 3);
}

/** 毫秒 → HH:MM:SS.mmm（VTT） */
function fmtVtt(ms) {
  return fmtSrt(ms).replace(',', '.');
}

function speakerLabel(speakerId, speakers) {
  if (!speakerId) return '';
  const hit = (speakers || []).find(s => s && s.id === speakerId);
  return hit ? String(hit.label || '') : '';
}

function transcriptLines(segments, opts) {
  const o = opts || {};
  return (segments.utterances || []).map(u => {
    const label = o.speaker === false ? '' : speakerLabel(u.speakerId, segments.speakers);
    const time = o.time === false ? '' : '[' + fmtClock(u.startMs) + '] ';
    const prefix = (time + (label ? label + '：' : '')).trim();
    return { prefix, text: String(u.text || '') };
  });
}

function summaryBlocks(data) {
  if (!data || typeof data !== 'object') return [];
  const out = [];
  const list = (title, items) => {
    const arr = (items || []).filter(x => x != null && String(x).trim());
    if (!arr.length) return;
    out.push('### ' + title, '');
    arr.forEach(x => out.push('- ' + String(x).trim()));
    out.push('');
  };
  list('核心观点', data.coreViewpoints);
  const todos = (data.todos || []).filter(t => t && (t.task || String(t).trim()));
  if (todos.length) {
    out.push('### 待办事项', '');
    todos.forEach(t => {
      const o = typeof t === 'string' ? { task: t } : t;
      const meta = [o.owner, o.due].filter(Boolean).join(' · ');
      out.push('- [ ] ' + String(o.task || '').trim() + (meta ? '（' + meta + '）' : ''));
    });
    out.push('');
  }
  list('达成一致', data.agreements);
  list('未达成一致 / 分歧', data.disagreements);
  (data.sections || []).forEach(sec => {
    if (sec && sec.heading) list(sec.heading, sec.items);
  });
  return out;
}

function buildMarkdown(note, segments) {
  const title = note.title || note.content?.slice(0, 24) || '语音记录';
  const total = segments.durationMs || (segments.utterances.length
    ? segments.utterances[segments.utterances.length - 1].endMs : 0);
  const lines = ['# ' + title, ''];
  lines.push('- 创建时间：' + (note.createdAt ? new Date(note.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—'));
  lines.push('- 时长：' + fmtClock(total));
  if (segments.speakers?.length) lines.push('- 发言人：' + segments.speakers.map(s => s.label).join('、'));
  lines.push('');

  if (segments.chapters?.length) {
    lines.push('## 章节', '');
    segments.chapters.forEach((c, i) => {
      lines.push(`${i + 1}. [${fmtClock(c.startMs)} - ${fmtClock(c.endMs)}] ${c.title}` +
        (c.summary ? ` — ${c.summary}` : ''));
    });
    lines.push('');
  }

  if (note.aiSummaryStruct && typeof note.aiSummaryStruct === 'object') {
    lines.push('## 摘要', '');
    lines.push.apply(lines, summaryBlocks(note.aiSummaryStruct));
  }

  lines.push('## 全文转写', '');
  transcriptLines(segments).forEach(line => {
    lines.push(line.prefix ? '**' + line.prefix + '**  ' : '', line.text, '');
  });
  return lines.join('\n');
}

function buildTxt(note, segments) {
  const lines = [note.title || '语音记录', ''];
  transcriptLines(segments).forEach(line => {
    lines.push(line.prefix ? line.prefix + line.text : line.text);
  });
  return lines.join('\n');
}

function buildSrt(segments) {
  const blocks = [];
  (segments.utterances || []).forEach((u, i) => {
    const label = speakerLabel(u.speakerId, segments.speakers);
    blocks.push(
      String(i + 1),
      fmtSrt(u.startMs) + ' --> ' + fmtSrt(u.endMs),
      (label ? label + '：' : '') + String(u.text || ''),
      ''
    );
  });
  return blocks.join('\n');
}

function buildVtt(segments) {
  const blocks = ['WEBVTT', ''];
  (segments.utterances || []).forEach((u, i) => {
    const label = speakerLabel(u.speakerId, segments.speakers);
    blocks.push(
      String(i + 1),
      fmtVtt(u.startMs) + ' --> ' + fmtVtt(u.endMs),
      (label ? '<v ' + label + '>' : '') + String(u.text || ''),
      ''
    );
  });
  return blocks.join('\n');
}

const FORMATS = {
  md: { ext: 'md', build: buildMarkdown },
  txt: { ext: 'txt', build: buildTxt },
  srt: { ext: 'srt', build: (note, seg) => buildSrt(seg) },
  vtt: { ext: 'vtt', build: (note, seg) => buildVtt(seg) }
};

function buildContent(format, note, segments) {
  const f = FORMATS[String(format || '').toLowerCase()];
  if (!f) return null;
  return { ext: f.ext, content: f.build(note || {}, segments || { utterances: [], speakers: [] }) };
}

module.exports = {
  FORMATS,
  fmtClock,
  fmtSrt,
  fmtVtt,
  buildMarkdown,
  buildTxt,
  buildSrt,
  buildVtt,
  buildContent
};
