// ============================================================
// audioChapters.js — 章节列表 / 大纲渲染与生成
//
// 章节数据由旁车 v2 提供；生成走 audio:analyze（AI）。
// 挂 window.AudioChapters。
// ============================================================
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  const AudioChapters = {
    async generate(noteId, segments) {
      const E = window.electronAPI;
      if (!E?.audioAnalyze) return { success: false, error: '当前环境不支持章节生成' };
      return E.audioAnalyze({ noteId, kind: 'chapters', segments });
    },

    /** 左侧章节列表（紧凑） */
    render(container, segments, opts) {
      if (!container) return;
      const list = segments?.chapters || [];
      if (!list.length) {
        container.innerHTML =
          '<div class="aks-chapter-empty">' +
            '<p>暂无章节</p>' +
            '<button type="button" class="aks-mini-btn" data-aks-gen-chapters>生成章节大纲</button>' +
          '</div>';
        container.querySelector('[data-aks-gen-chapters]')
          ?.addEventListener('click', () => opts?.onGenerate?.());
        return;
      }
      const S = window.AudioSidecar;
      container.innerHTML =
        '<div class="aks-section-head"><span>章节</span>' +
        '<button type="button" class="aks-mini-btn" data-aks-gen-chapters>重新生成</button></div>' +
        list.map((c, i) =>
          '<button type="button" class="aks-chapter" data-ms="' + c.startMs + '">' +
            '<span class="aks-chapter-idx">' + (i + 1) + '</span>' +
            '<span class="aks-chapter-body">' +
              '<span class="aks-chapter-title">' + esc(c.title) + '</span>' +
              '<span class="aks-chapter-time">' + S.fmtShort(c.startMs) + ' · ' +
                S.fmtShort(c.endMs - c.startMs) + '</span>' +
            '</span>' +
          '</button>').join('');
      container.querySelectorAll('.aks-chapter').forEach(btn => {
        btn.addEventListener('click', () => opts?.onJump?.(Number(btn.dataset.ms)));
      });
      container.querySelector('[data-aks-gen-chapters]')
        ?.addEventListener('click', () => opts?.onGenerate?.());
    },

    /** 大纲 Tab（带一句话摘要） */
    renderOutline(container, segments, opts) {
      if (!container) return;
      const list = segments?.chapters || [];
      if (!list.length) {
        container.innerHTML =
          '<div class="aks-empty">' +
            '<p>还没有章节大纲。30 分钟以上的录音可自动生成 5-12 个章节。</p>' +
            '<button type="button" class="aks-primary-btn" data-aks-gen-chapters>生成章节大纲</button>' +
          '</div>';
        container.querySelector('[data-aks-gen-chapters]')
          ?.addEventListener('click', () => opts?.onGenerate?.());
        return;
      }
      const S = window.AudioSidecar;
      container.innerHTML =
        '<div class="aks-outline-head">' +
          '<h3>章节大纲</h3>' +
          '<button type="button" class="aks-mini-btn" data-aks-gen-chapters>重新生成</button>' +
        '</div>' +
        list.map((c, i) =>
          '<button type="button" class="aks-outline-item" data-ms="' + c.startMs + '">' +
            '<span class="aks-outline-idx">' + String(i + 1).padStart(2, '0') + '</span>' +
            '<span class="aks-outline-main">' +
              '<span class="aks-outline-title">' + esc(c.title) + '</span>' +
              (c.summary ? '<span class="aks-outline-sum">' + esc(c.summary) + '</span>' : '') +
              '<span class="aks-outline-time">' + S.fmtClock(c.startMs) + ' - ' + S.fmtClock(c.endMs) +
                (c.local ? ' · 本地生成' : '') + '</span>' +
            '</span>' +
          '</button>').join('');
      container.querySelectorAll('.aks-outline-item').forEach(btn => {
        btn.addEventListener('click', () => opts?.onJump?.(Number(btn.dataset.ms)));
      });
      container.querySelector('[data-aks-gen-chapters]')
        ?.addEventListener('click', () => opts?.onGenerate?.());
    },

    setActiveByMs(container, ms) {
      if (!container) return;
      let hit = null;
      container.querySelectorAll('.aks-chapter').forEach(btn => {
        const start = Number(btn.dataset.ms);
        btn.classList.remove('active');
        if (start <= ms) hit = btn;
      });
      hit?.classList.add('active');
    }
  };

  window.AudioChapters = AudioChapters;
})();
