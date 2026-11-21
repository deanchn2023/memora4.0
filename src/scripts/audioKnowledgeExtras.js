// ============================================================
// AudioKnowledgeExtras — 音频知识视图增强（与 app.js 解耦）
//   · 正文预览区点击：打开全屏笔记编辑器修正转写正文
//   · 转写文本可选中复制（样式见 styles/audioKnowledgeExtras.css）
//   · 点击转写句子：定位并播放该句对应的录音片段
// 纯 <script> 加载，挂 window.AKAudioExtras，注册到 ModuleRegistry
// ============================================================
(function () {
  'use strict';

  const AKAudioExtras = {
    _endAt: null,      // 当前句子播放终点（秒）
    _bound: false,

    init() {
      this._bind();
    },

    $(id) { return document.getElementById(id); },

    _audio() { return this.$('akAudio'); },

    _note() { return window.App?._akNote || null; },

    _bind() {
      if (this._bound) return;
      this._bound = true;

      const box = this.$('akTranscript');
      if (box) box.addEventListener('click', (e) => this._onTranscriptClick(e));

      const audio = this._audio();
      if (audio) {
        audio.addEventListener('timeupdate', () => this._onTimeUpdate());
        audio.addEventListener('pause', () => this._clearActive());
        audio.addEventListener('ended', () => this._clearActive());
      }

      // 正文预览区：点击等同于原「编辑」按钮，直接打开全屏编辑器
      const inline = this.$('akInlineEditBody');
      if (inline) inline.addEventListener('click', () => this._editNote());
    },

    /** 打开音频知识页时同步正文到只读预览区 */
    loadNote(note) {
      const el = this.$('akInlineEditBody');
      if (!el) return;
      el.value = String(note?.content || '');
      el.scrollTop = 0;
    },

    /* 打开全屏笔记编辑器，修正转写正文后自动保存并回写笔记 */
    _editNote() {
      const id = window.App?._akNoteId;
      if (!id) { this._toast('暂无可编辑的记事项'); return; }
      if (!window.NoteCompose?.openEditor) { this._toast('编辑器尚未就绪'); return; }
      window.NoteCompose.openEditor(id);
    },

    _toast(msg) {
      try { window.App?._akToast?.(msg); } catch (_) {}
    },

    /* 与音频知识视图一致的切句规则：仅按句末标点 / 换行切分 */
    _segments() {
      const content = this._note()?.content || '';
      let segs;
      try {
        segs = content.split(/(?<=[。！？!?])|[\r\n]+/).map(s => s.trim()).filter(Boolean);
      } catch (_) {
        const parts = content.match(/[^。！？!?\r\n]+[。！？!?]?/g);
        segs = parts ? parts.map(s => s.trim()).filter(Boolean) : [];
      }
      return segs;
    },

    /* 归一化：去掉空白/标点/符号，仅保留可用于对齐的字符 */
    _normText(s) {
      return String(s || '').replace(/[\s\p{P}\p{S}]/gu, '');
    },

    /* 基于 ASR utterances 的精确分句时间映射（毫秒 → 秒） */
    _preciseSegments() {
      const utts = Array.isArray(window.App?._akAsrUtterances) ? window.App._akAsrUtterances : [];
      const segs = this._segments();
      if (!utts.length || !segs.length) return [];

      const tokens = utts.map(u => ({
        text: String(u.text || ''),
        start: Number(u.startMs != null ? u.startMs : u.start_time),
        end: Number(u.endMs != null ? u.endMs : u.end_time)
      })).filter(t => t.text && isFinite(t.start) && isFinite(t.end) && t.end >= t.start);
      if (!tokens.length) return [];

      const norms = tokens.map(t => this._normText(t.text));
      const totalLen = norms.reduce((a, b) => a + b.length, 0);
      if (!totalLen) return [];

      // 每句在 utterances 拼接串中的起始偏移
      const prefix = [];
      let acc = 0;
      norms.forEach(n => { prefix.push(acc); acc += n.length; });
      const combined = norms.join('');
      const totalMs = tokens[tokens.length - 1].end;

      // 字符偏移 → 时间（秒），按 utterance 内部匀速插值
      const timeAt = (off) => {
        if (off <= 0) return tokens[0].start / 1000;
        if (off >= totalLen) return totalMs / 1000;
        let lo = 0;
        let hi = tokens.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (off >= prefix[mid]) lo = mid;
          else hi = mid - 1;
        }
        const t = tokens[lo];
        const len = norms[lo].length || 1;
        const frac = Math.min(1, Math.max(0, (off - prefix[lo]) / len));
        return (t.start + (t.end - t.start) * frac) / 1000;
      };

      // 顺序对齐：每句归一化文本在 utterances 拼接串中查找，失败则按游标推进
      let cursor = 0;
      return segs.map(text => {
        const norm = this._normText(text);
        let startOff = norm ? combined.indexOf(norm, cursor) : -1;
        if (startOff < 0) startOff = cursor;
        const endOff = Math.min(totalLen, startOff + norm.length);
        cursor = endOff;
        const start = timeAt(startOff);
        // 句末若正好落在 utterance 边界，取上一句的 end，避免把句间停顿算进本句
        const end = Math.max(start + 0.05, timeAt(endOff > 0 ? endOff - 1e-4 : endOff));
        return { text, start, end };
      });
    },

    _duration() {
      const audio = this._audio();
      if (audio && isFinite(audio.duration) && audio.duration > 0) return audio.duration;
      const d = Number(window.App?._akDuration) || 0;
      return d > 0 ? d : 0;
    },

    /* 优先使用 ASR utterances 精确时间戳；旧录音无时间戳时按字数占比估算 */
    _segmentsWithTime() {
      const precise = this._preciseSegments();
      if (precise.length) return precise;

      const segs = this._segments();
      const dur = this._duration();
      if (!segs.length || !(dur > 0)) return [];
      const weights = segs.map(s => Math.max(1, s.replace(/\s/g, '').length));
      const total = weights.reduce((a, b) => a + b, 0);
      let acc = 0;
      return segs.map((text, i) => {
        const start = (acc / total) * dur;
        acc += weights[i];
        const end = i === segs.length - 1 ? dur : (acc / total) * dur;
        return { text, start, end };
      });
    },

    async _ensureDuration() {
      if (this._duration() > 0) return true;
      try { await window.App?._akResolveDuration?.(); } catch (_) {}
      return this._duration() > 0;
    },

    async _onTranscriptClick(e) {
      const p = e.target.closest('#akTranscript p');
      if (!p) return;

      // 拖动选中文本时不触发播放，保证选中复制体验
      const sel = document.getSelection();
      if (sel && sel.toString().trim() && sel.anchorNode && p.contains(sel.anchorNode)) return;

      if (!window.App?._akHasAudio) { this._toast('暂无音频文件'); return; }

      const ok = await this._ensureDuration();
      const segs = this._segmentsWithTime();
      if (!ok || !segs.length) { this._toast('音频时长未知，暂时无法定位本句'); return; }

      const nodes = Array.from(this.$('akTranscript').querySelectorAll('p'));
      const idx = nodes.indexOf(p);
      const seg = segs[idx];
      if (!seg) return;

      const audio = this._audio();
      try {
        audio.currentTime = Math.max(0, Math.min(this._duration() - 0.01, seg.start));
      } catch (_) {}
      this._endAt = seg.end;
      this._setActive(idx);
      try { await audio.play(); } catch (_) {}
    },

    _onTimeUpdate() {
      const audio = this._audio();
      if (!audio || this._endAt == null) return;
      if (audio.currentTime >= this._endAt - 0.01) {
        this._endAt = null;
        try { audio.pause(); } catch (_) {}
        this._setActive(-1);
      }
    },

    _setActive(idx) {
      const nodes = this.$('akTranscript')?.querySelectorAll('p') || [];
      nodes.forEach((n, i) => n.classList.toggle('ak-sentence-active', i === idx));
    },

    _clearActive() {
      this._endAt = null;
      this._setActive(-1);
    }
  };

  window.AKAudioExtras = AKAudioExtras;

  // 自注册并初始化（幂等）
  if (window.ModuleRegistry) {
    window.ModuleRegistry.register('akAudioExtras', AKAudioExtras, { order: 120 });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.ModuleRegistry.init('akAudioExtras'));
    } else {
      window.ModuleRegistry.init('akAudioExtras');
    }
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => AKAudioExtras.init());
  } else {
    AKAudioExtras.init();
  }
})();
