// ============================================================
// audioSidecar.js — 渲染层旁车 v2 辅助（纯函数 + IPC 封装）
//
// 与主进程 segmentsStore 的 schema 对齐；负责加载、保存、
// 旧正文估算、时间格式化与二分查找。挂 window.AudioSidecar。
// ============================================================
(function () {
  'use strict';

  const MAX_UTTERANCES = 2000;

  function fmtClock(ms) {
    const t = Math.max(0, Math.round(Number(ms) || 0));
    const h = Math.floor(t / 3600000);
    const m = Math.floor((t % 3600000) / 60000);
    const s = Math.floor((t % 60000) / 1000);
    return [h, m, s].map(v => String(v).padStart(2, '0')).join(':');
  }

  function fmtShort(ms) {
    const t = Math.max(0, Math.round(Number(ms) || 0));
    const m = Math.floor(t / 60000);
    const s = Math.floor((t % 60000) / 1000);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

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

  /** 无旁车时把正文估算为 utterance（等比时间轴） */
  function estimateFromContent(content, durationMs) {
    const segs = splitSentences(content).slice(0, MAX_UTTERANCES);
    if (!segs.length) return [];
    const weights = segs.map(s => Math.max(1, s.replace(/\s/g, '').length));
    const total = weights.reduce((a, b) => a + b, 0);
    const totalMs = durationMs > 0 ? durationMs : Math.max(60000, segs.length * 4000);
    let acc = 0;
    return segs.map((s, i) => {
      const startMs = Math.round((acc / total) * totalMs);
      acc += weights[i];
      return {
        id: 'u' + (i + 1),
        text: s,
        startMs,
        endMs: i === segs.length - 1 ? totalMs : Math.max(startMs + 1, Math.round((acc / total) * totalMs)),
        speakerId: null,
        confidence: null,
        edited: false,
        estimated: true
      };
    });
  }

  function emptySegments() {
    return {
      version: 2, language: 'zh-CN', durationMs: 0, speakers: [],
      utterances: [], chapters: [], answers: [], translations: {}
    };
  }

  /** 加载旁车；旁车为空时用正文估算兜底 */
  async function load(note) {
    const E = window.electronAPI;
    let seg = null;
    if (note?.audioPath && E?.audioSegmentsGet) {
      try { seg = await E.audioSegmentsGet(note.audioPath); } catch (_) {}
    }
    if (!seg || !Array.isArray(seg.utterances)) seg = emptySegments();
    if (!seg.utterances.length && note?.content) {
      const durationMs = Math.round((Number(note.audioDuration) || 0) * 1000);
      seg.utterances = estimateFromContent(note.content, durationMs);
      if (!seg.durationMs) seg.durationMs = durationMs || (seg.utterances.length ? seg.utterances[seg.utterances.length - 1].endMs : 0);
    }
    if (!seg.durationMs) {
      seg.durationMs = Math.round((Number(note?.audioDuration) || 0) * 1000)
        || (seg.utterances.length ? seg.utterances[seg.utterances.length - 1].endMs : 0);
    }
    seg.speakers = Array.isArray(seg.speakers) ? seg.speakers : [];
    seg.chapters = Array.isArray(seg.chapters) ? seg.chapters : [];
    seg.answers = Array.isArray(seg.answers) ? seg.answers : [];
    seg.translations = seg.translations && typeof seg.translations === 'object' ? seg.translations : {};
    seg.qaDigest = seg.qaDigest && Array.isArray(seg.qaDigest.items) ? seg.qaDigest : null;
    return seg;
  }

  async function save(note, segments) {
    const E = window.electronAPI;
    if (!note?.audioPath || !E?.audioSegmentsSave) return { success: false, error: 'no-audio' };
    try {
      return await E.audioSegmentsSave({
        audioPath: note.audioPath,
        durationMs: segments.durationMs,
        language: segments.language,
        speakers: segments.speakers,
        utterances: segments.utterances,
        chapters: segments.chapters,
        answers: segments.answers || [],
        translations: segments.translations || {},
        // 保存转写/说话人时保留已生成的问题整理结果
        qaDigest: segments.qaDigest || null
      });
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  /** 二分查找当前时间所在句（无命中返回 -1） */
  function indexAt(utterances, ms) {
    let lo = 0;
    let hi = (utterances || []).length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const u = utterances[mid];
      if (ms < u.startMs) hi = mid - 1;
      else if (ms > u.endMs) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  /** 文本 → 首个可能对应的句子时间（用于摘要/关键词跳转） */
  function findTimeForText(text, utterances) {
    const probe = String(text || '').replace(/\s/g, '').slice(0, 8);
    if (!probe) return 0;
    for (let len = Math.min(probe.length, 8); len >= 3; len--) {
      const key = probe.slice(0, len);
      const hit = (utterances || []).find(u => String(u.text || '').replace(/\s/g, '').includes(key));
      if (hit) return hit.startMs;
    }
    return 0;
  }

  function speakerOf(segments, speakerId) {
    return (segments.speakers || []).find(s => s.id === speakerId) || null;
  }

  function plainTranscript(segments) {
    return (segments.utterances || [])
      .map(u => {
        const spk = speakerOf(segments, u.speakerId);
        return (spk ? spk.label + '：' : '') + u.text;
      })
      .join('\n');
  }

  window.AudioSidecar = {
    fmtClock,
    fmtShort,
    splitSentences,
    estimateFromContent,
    emptySegments,
    load,
    save,
    indexAt,
    findTimeForText,
    speakerOf,
    plainTranscript
  };
})();
