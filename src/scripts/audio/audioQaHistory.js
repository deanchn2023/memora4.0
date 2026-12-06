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
  // 采集保存后打标：工作台打开该录音时自动整理一次问题清单
  var DIGEST_PENDING_KEY = 'memora:qaDigestPending';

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
      // 切换录音时清理上一场的整理状态
      ws._digesting = false;
      ws._digestError = '';
      ws._digestStale = false;
      ws._digestAutoTried = false;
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
          if (ws._segments && ws._segments.qaDigest) ws._digestStale = true;
          if (ws._tab === 'qa') AudioQaHistory.refresh(ws);
          AudioQaHistory.refreshDigest(ws);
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
      // 会议刚结束：打开录音时自动整理一次；历史录音只显示手动入口
      AudioQaHistory.refreshDigest(ws);
    },

    refresh(ws) {
      var host = document.getElementById('aksQaHistory');
      if (!host || !ws) return;
      AudioQaHistory.refreshDigest(ws);
      AudioQaHistory.render(host, ws._segments?.answers || [], {
        speakerLabel: (id) => (ws._segments?.speakers || []).find(s => s.id === id),
        onLocate: (a) => {
          ws.switchTab('transcript');
          window.AudioPlayer?.seekMs?.(a.startMs || 0, true);
        },
        onDelete: (a) => window.KnowledgeFollow?.deleteAnswer?.(a)
      });
    },

    /** 渲染 / 触发「问题清单 + 统一答复」 */
    refreshDigest(ws) {
      var host = document.getElementById('aksQaDigest');
      if (!host || !ws) return;
      var digest = ws._segments && ws._segments.qaDigest;
      var answers = (ws._segments && ws._segments.answers) || [];
      if (ws._digesting) {
        host.innerHTML = '<div class="aks-digest-state">' +
          t('kf.digest.loading', '正在整理本场问题与答复…') + '</div>';
        return;
      }
      if (digest && Array.isArray(digest.items) && digest.items.length) {
        host.innerHTML = AudioQaHistory._digestHtml(digest, { stale: ws._digestStale });
        AudioQaHistory._bindDigest(host, ws);
        return;
      }
      if (ws._digestError) {
        host.innerHTML = '<div class="aks-digest-state err">' + esc(ws._digestError) +
          ' <button type="button" data-act="regen">' + t('kf.digest.retry', '重试') + '</button></div>';
        AudioQaHistory._bindDigest(host, ws);
        return;
      }
      if (answers.length < 2) { host.innerHTML = ''; return; }
      // 刚结束的录音自动整理一次，避免每次打开历史录音都产生模型调用
      var pending = '';
      try { pending = sessionStorage.getItem(DIGEST_PENDING_KEY) || ''; } catch (_) {}
      if (pending && ws._note && ws._note.audioPath === pending && !ws._digestAutoTried) {
        ws._digestAutoTried = true;
        try { sessionStorage.removeItem(DIGEST_PENDING_KEY); } catch (_) {}
        AudioQaHistory.generateDigest(ws, { auto: true });
        return;
      }
      host.innerHTML = '<div class="aks-digest-state"><button type="button" class="aks-digest-gen" data-act="regen">' +
        t('kf.digest.generate', '整理本场问题') + '（' + answers.length + '）</button></div>';
      AudioQaHistory._bindDigest(host, ws);
    },

    async generateDigest(ws, opts) {
      var o = opts || {};
      if (!ws || ws._digesting || !window.VoiceQaDigest) return;
      var seg = ws._segments;
      var answers = (seg && seg.answers) || [];
      var audioPath = ws._note && ws._note.audioPath;
      if (answers.length < 2 || !audioPath) return;
      ws._digesting = true;
      ws._digestError = '';
      AudioQaHistory.refreshDigest(ws);
      var res;
      try {
        res = await window.VoiceQaDigest.generate(answers, { title: ws._note && ws._note.title });
      } catch (e) {
        res = { ok: false, error: e && e.message };
      }
      // 整理期间用户可能切到别的录音：只回写发起时的那一场
      var same = ws._segments === seg;
      if (same) ws._digesting = false;
      if (!res || !res.ok) {
        if (same) {
          ws._digestError = (res && res.error) || t('kf.digest.failed', '问题整理失败');
          AudioQaHistory.refreshDigest(ws);
        }
        if (!o.auto && ws._toast) ws._toast((res && res.error) || t('kf.digest.failed', '问题整理失败'));
        return;
      }
      var E = window.electronAPI;
      var saved = true;
      if (E && E.audioSegmentsSetDigest) {
        try {
          var ret = await E.audioSegmentsSetDigest({ audioPath: audioPath, digest: res.digest });
          saved = !!(ret && ret.success);
        } catch (_) { saved = false; }
      }
      if (same) {
        if (saved) {
          seg.qaDigest = res.digest;
          ws._digestStale = false;
          ws._digestError = '';
        } else {
          ws._digestError = t('kf.digest.saveFailed', '整理结果保存失败');
        }
        AudioQaHistory.refreshDigest(ws);
      }
    },

    _bindDigest(host, ws) {
      host.onclick = function (e) {
        var btn = e.target.closest('[data-act="regen"]');
        if (!btn) return;
        e.preventDefault();
        AudioQaHistory.generateDigest(ws, { auto: false });
      };
    },

    _digestHtml(digest, opts) {
      var items = Array.isArray(digest.items) ? digest.items : [];
      var stale = opts && opts.stale
        ? '<span class="aks-digest-stale">' + t('kf.digest.stale', '有新问答，建议重新整理') + '</span>'
        : '';
      var when = '';
      var d = new Date(digest.generatedAt);
      if (!isNaN(d.getTime())) {
        when = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      }
      return '<section class="aks-digest">' +
        '<header class="aks-digest-head">' +
          '<div class="aks-digest-title">' + t('kf.digest.title', '问题清单 · 统一答复') +
            '<span class="aks-digest-count">' + t('kf.digest.count', '共 {n} 条', { n: items.length }) + '</span>' +
            stale +
          '</div>' +
          '<button type="button" class="aks-digest-regen" data-act="regen">' +
            t('kf.digest.regen', '重新整理') + '</button>' +
        '</header>' +
        '<div class="aks-digest-list">' + items.map(function (it, i) {
          return '<article class="aks-digest-item">' +
            '<div class="aks-digest-q"><span class="aks-digest-idx">' + (i + 1) + '</span>' +
              nl2br(it.question) + '</div>' +
            '<div class="aks-digest-a">' +
              nl2br(it.answer || t('kf.digest.noAnswer', '会议中未明确')) + '</div>' +
          '</article>';
        }).join('') + '</div>' +
        (when ? '<div class="aks-digest-foot">' +
          t('kf.digest.updatedAt', '整理于 {time}', { time: when }) + '</div>' : '') +
      '</section>';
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
