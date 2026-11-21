// ============================================================
// audioSummary.js — 录音摘要 / 关键词 / 金句 / 待办转任务
//
// 摘要沿用 recsummary:* 结果结构；关键词/金句走 audio:analyze。
// 挂 window.AudioSummary。
// ============================================================
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function timeChip(ms, label) {
    if (!(ms > 0)) return '';
    return '<button type="button" class="aks-timechip" data-ms="' + ms + '">' +
      (label || window.AudioSidecar.fmtShort(ms)) + ' ↗</button>';
  }

  function listBlock(icon, title, items, utterances) {
    const list = (items || []).filter(x => x != null && String(x).trim());
    if (!list.length) return '';
    return '<section class="aks-sum-block">' +
      '<h5>' + icon + ' ' + esc(title) + '</h5><ul>' +
      list.map(x => {
        const text = String(x).trim();
        const ms = window.AudioSidecar.findTimeForText(text, utterances);
        return '<li><span>' + esc(text) + '</span>' + timeChip(ms) + '</li>';
      }).join('') +
      '</ul></section>';
  }

  const AudioSummary = {
    render(container, note, opts) {
      if (!container) return;
      const data = note?.aiSummaryStruct;
      const utterances = opts?.utterances || [];
      if (!data || typeof data !== 'object') {
        container.innerHTML =
          '<div class="aks-empty"><p>暂无摘要。点击「重新生成」由 AI 提炼核心观点与待办。</p></div>';
        return;
      }

      const parts = [];
      // 一句话结论
      const conclusion = data.title || (data.coreViewpoints || [])[0] || '';
      if (conclusion) {
        parts.push('<div class="aks-conclusion">' +
          (data.templateName ? '<span class="aks-tplbadge">' + esc(data.templateName) + '</span>' : '') +
          '<p>' + esc(conclusion) + '</p></div>');
      }

      // 关键词 + 金句（P1-5）
      const keywords = Array.isArray(note.audioKeywords) ? note.audioKeywords : [];
      if (keywords.length) {
        parts.push('<div class="aks-keywords"><span class="aks-kw-label">关键词</span>' +
          keywords.map(k => {
            const ms = window.AudioSidecar.findTimeForText(k, utterances);
            return '<button type="button" class="aks-kw" data-ms="' + (ms || 0) + '">' + esc(k) + '</button>';
          }).join('') + '</div>');
      }
      const quotes = Array.isArray(note.audioQuotes) ? note.audioQuotes : [];
      if (quotes.length) {
        parts.push('<div class="aks-quotes"><span class="aks-kw-label">金句</span>' +
          quotes.map(q => '<blockquote data-ms="' + (q.startMs || 0) + '">' +
            '“' + esc(q.text || '') + '”' + timeChip(q.startMs) + '</blockquote>').join('') + '</div>');
      }

      parts.push(listBlock('💡', '核心观点', data.coreViewpoints, utterances));

      const todos = (data.todos || []).filter(t => t && (t.task || String(t).trim()));
      if (todos.length) {
        parts.push('<section class="aks-sum-block"><h5>✅ 待办事项</h5><ul class="aks-todos">' +
          todos.map(t => {
            const o = typeof t === 'string' ? { task: t } : t;
            const task = String(o.task || '').trim();
            const meta = [o.owner, o.due].filter(x => x && String(x).trim()).map(String).join(' · ');
            const ms = window.AudioSidecar.findTimeForText(task, utterances);
            return '<li data-task="' + esc(task) + '" data-ms="' + ms + '">' +
              '<span class="aks-todo-main">' + esc(task) +
                (meta ? '<em>' + esc(meta) + '</em>' : '') + '</span>' +
              '<span class="aks-todo-actions">' + timeChip(ms) +
                '<button type="button" class="aks-task-btn" data-create-task>建任务</button>' +
              '</span></li>';
          }).join('') + '</ul></section>');
      }

      parts.push(listBlock('🤝', '达成一致', data.agreements, utterances));
      parts.push(listBlock('⚠️', '未达成一致 / 分歧', data.disagreements, utterances));
      (data.sections || []).forEach(sec => {
        if (sec && sec.heading) parts.push(listBlock('📌', sec.heading, sec.items, utterances));
      });

      container.innerHTML = parts.filter(Boolean).join('') ||
        '<div class="aks-empty"><p>未从录音中识别出可总结的内容。</p></div>';

      container.querySelectorAll('[data-ms]').forEach(el => {
        el.addEventListener('click', (e) => {
          if (e.target.closest('[data-create-task]')) return;
          const ms = Number(el.dataset.ms);
          if (ms > 0) opts?.onJump?.(ms);
        });
      });
      container.querySelectorAll('[data-create-task]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const li = btn.closest('li[data-task]');
          opts?.onCreateTask?.({
            task: li?.dataset.task || '',
            startMs: Number(li?.dataset.ms) || 0
          });
        });
      });
    },

    async generate(noteId, segments, note) {
      const E = window.electronAPI;
      if (!E?.recsummaryGenerate) return { success: false, error: '当前环境不支持摘要生成' };
      const transcript = window.AudioSidecar.plainTranscript(segments);
      if (!transcript.trim()) return { success: false, error: '缺少录音转写文本' };
      const res = await E.recsummaryGenerate({ transcript });
      if (res?.success && res.data) {
        note.aiSummaryStruct = res.data;
        try { await E.notebookUpdateNote(noteId, { aiSummaryStruct: res.data }); } catch (_) {}
      }
      return res;
    },

    async generateInsights(noteId, segments, note) {
      const E = window.electronAPI;
      if (!E?.audioAnalyze) return { success: false, error: '当前环境不支持关键词生成' };
      const res = await E.audioAnalyze({ noteId, kind: 'keywords', segments });
      if (res?.success) {
        note.audioKeywords = res.keywords || [];
        note.audioQuotes = res.quotes || [];
        try {
          await E.notebookUpdateNote(noteId, {
            audioKeywords: note.audioKeywords,
            audioQuotes: note.audioQuotes
          });
        } catch (_) {}
      }
      return res;
    }
  };

  window.AudioSummary = AudioSummary;
})();
