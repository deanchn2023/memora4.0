// ============================================================
// audioQaHistory.js — 语音工作台「问答」Tab
//
// 职责：
//  1. mount()：把 KnowledgeFollow 挂到详情页抽屉（右栏悬浮，可关闭）；
//  2. render()：把旁车 answers 渲染成历史列表，支持定位原句与删除。
// 只做 DOM 与装配，提问/落盘逻辑仍在 KnowledgeFollow。
// ============================================================
(function () {
  'use strict';

  var ESC_RE = /[&<>"']/g;
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function esc(s) {
    return String(s == null ? '' : s).replace(ESC_RE, function (c) { return ESC_MAP[c]; });
  }

  function nl2br(s) {
    return esc(s).replace(/\n/g, '<br>');
  }

  function fmtTime(ms) {
    var t = Math.max(0, Math.round(Number(ms) || 0));
    var m = Math.floor(t / 60000);
    var s = Math.floor((t % 60000) / 1000);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function t(key, fallback, params) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback, params);
    }
    return fallback || key;
  }

  var AudioQaHistory = {
    /**
     * 挂载详情页知识跟随。
     * @param {Object} ws AudioWorkspace 实例
     * @param {Object} note 当前笔记
     * @param {Object} seg 旁车数据
     */
    mount(ws, note, seg) {
      var KF = window.KnowledgeFollow;
      if (!KF || !KF.attach || !ws?._root) return;
      var R = ws._root;
      KF.attach({
        mode: 'workspace',
        host: R.querySelector('#aksQaList'),
        hintEl: R.querySelector('#aksQaHint'),
        drawerEl: R.querySelector('#aksQaDrawer'),
        onLocate: (card) => {
          ws.switchTab('transcript');
          window.AudioPlayer?.seekMs?.(card.startMs || 0, true);
        },
        onCreateTask: (card) => ws._createTask?.({ task: card.question, startMs: card.startMs }),
        onAnswersSaved: (answers) => {
          if (ws._segments) ws._segments.answers = answers;
          if (ws._tab === 'qa') AudioQaHistory.refresh(ws);
        },
        onNotice: (msg) => ws._toast?.(msg)
      });
      // 工作台 DOM 为运行时注入，补一次静态文案翻译
      try { if (window.App && window.App._applyLocale) window.App._applyLocale(); } catch (_) {}
      KF.setContext({
        noteId: ws._noteId,
        title: note?.title || '',
        audioPath: note?.audioPath || '',
        utterances: seg?.utterances || [],
        answers: seg?.answers || [],
        speakerLabel: (id) => ((seg?.speakers || []).find(s => s.id === id) || {}).label ||
          t('kf.speaker', '说话人')
      });
    },

    refresh(ws) {
      var host = document.getElementById('aksQaHistory');
      if (!host || !ws) return;
      AudioQaHistory.render(host, ws._segments?.answers || [], {
        speakerLabel: (id) => (ws._segments?.speakers || []).find(s => s.id === id),
        onLocate: (a) => {
          ws.switchTab('transcript');
          window.AudioPlayer?.seekMs?.(a.startMs || 0, true);
        },
        onDelete: (a) => window.KnowledgeFollow?.deleteAnswer?.(a)
      });
    },

    /** 渲染历史列表（按时间倒序） */
    render(host, list, handlers) {
      if (!host) return;
      var h = handlers || {};
      var arr = Array.isArray(list) ? list.slice().sort((a, b) => (b.startMs || 0) - (a.startMs || 0)) : [];
      if (!arr.length) {
        host.innerHTML = '<div class="aks-qa-empty">' +
          '<p>' + t('kf.qa.emptyTitle', '还没有问答记录') + '</p>' +
          '<span>' + t('kf.qa.emptyHint', '双击右侧转写中的任意句子，可结合上文与记事本知识提问。') + '</span>' +
          '</div>';
        return;
      }
      host.innerHTML = arr.map((a) => {
        var spk = typeof h.speakerLabel === 'function' ? h.speakerLabel(a.speakerId) : null;
        var sources = Array.isArray(a.sources) && a.sources.length
          ? '<div class="aks-qa-src">' + a.sources.map((s, i) =>
              '<span class="aks-qa-src-item">' + t('kf.sourceN', '[来源{n}]', { n: i + 1 }) + ' ' +
              esc(s.title || t('kf.untitled', '未命名笔记')) + '</span>'
            ).join('') + '</div>'
          : '';
        return '<article class="aks-qa-item" data-id="' + esc(a.id) + '">' +
          '<header class="aks-qa-head">' +
            '<span class="aks-qa-time">' + fmtTime(a.startMs) + '</span>' +
            '<span class="aks-qa-mode' + (a.mode === 'auto' ? ' auto' : '') + '">' +
              (a.mode === 'auto' ? t('kf.mode.auto', '自动') : t('kf.mode.manual', '手动')) + '</span>' +
            (spk ? '<span class="aks-qa-spk"><i style="background:' + esc(spk.color) + '"></i>' +
              esc(spk.label) + '</span>' : '') +
          '</header>' +
          '<div class="aks-qa-q">' + t('kf.questionPrefix', 'Q：') + nl2br(a.question) + '</div>' +
          '<div class="aks-qa-a">' + nl2br(a.answer || t('kf.qa.noAnswer', '（无答案）')) + '</div>' +
          sources +
          '<div class="aks-qa-acts">' +
            '<button type="button" data-act="locate">' + t('kf.qa.locate', '定位原句') + '</button>' +
            '<button type="button" data-act="delete">' + t('kf.act.delete', '删除') + '</button>' +
          '</div>' +
        '</article>';
      }).join('');

      host.onclick = (e) => {
        var btn = e.target.closest('[data-act]');
        if (!btn) return;
        var item = btn.closest('.aks-qa-item');
        var data = arr.find(a => a.id === item?.dataset.id);
        if (!data) return;
        if (btn.dataset.act === 'locate' && h.onLocate) h.onLocate(data);
        if (btn.dataset.act === 'delete' && h.onDelete) h.onDelete(data);
      };
    }
  };

  window.AudioQaHistory = AudioQaHistory;
})();
