// ============================================================
// knowledgeRetriever.js — 记事本检索（关键词 + 向量合并 Top3）
//
// 关键词走 notebookSearch（本地全量），语义走 vectorSearchNotes；
// 向量未就绪时静默降级。输出 { keywords, sources:[{noteId,title,snippet}] }。
// ============================================================
(function () {
  'use strict';

  var STOP_WORDS = [
    '什么', '为什么', '怎么', '如何', '是否', '能否', '请问', '多少', '哪里', '哪个',
    '哪些', '谁', '何时', '多久', '可以', '可不可以', '有没有', '我们', '你们', '他们',
    '这个', '那个', '这些', '那些', '一个', '一下', '现在', '目前', '是不是', '的话',
    '以及', '还是', '或者', '因为', '所以', '但是', '如果', '关于', '对于', '这边',
    '那边', '问题', '主要', '来自', '需要', '应该', '可能', '觉得', '认为', '知道'
  ];
  var SPLIT_RE = /[\s，。！？!?；;：:、“”‘’"'（）()【】\[\]{}<>《》…—\-·,./\\|]+/;
  var PUNCT_RE = /[\s，。！？!?；;：:、“”‘’"'（）()【】\[\]{}<>《》…—\-·,.]/g;

  function stripHtml(html) {
    return String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<img\b[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 从问题中提取 2-4 个关键词（去停用词与标点） */
  function extractKeywords(question) {
    var text = String(question || '');
    STOP_WORDS.forEach(function (w) { text = text.split(w).join(' '); });
    var parts = text.split(SPLIT_RE)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length >= 2 && s.length <= 12; });
    var seen = {};
    var out = [];
    parts.sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < parts.length && out.length < 4; i++) {
      var key = parts[i].toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push(parts[i].slice(0, 12));
    }
    return out;
  }

  function snippetOf(content, keywords) {
    var text = stripHtml(content);
    if (!text) return '';
    var pos = -1;
    for (var i = 0; i < keywords.length; i++) {
      var idx = text.indexOf(keywords[i]);
      if (idx >= 0 && (pos < 0 || idx < pos)) pos = idx;
    }
    if (pos < 0) return text.slice(0, 400);
    var start = Math.max(0, pos - 120);
    var piece = text.slice(start, start + 400);
    return (start > 0 ? '…' : '') + piece + (start + 400 < text.length ? '…' : '');
  }

  function mergeHit(map, id, patch) {
    if (!id) return;
    var cur = map[id] || { noteId: id, title: '', content: '', hits: 0, vectorScore: 0, updatedAt: 0 };
    if (patch.title && !cur.title) cur.title = patch.title;
    if (patch.content && !cur.content) cur.content = patch.content;
    if (patch.keyword) cur.hits += 1;
    if (patch.vectorScore) cur.vectorScore = Math.max(cur.vectorScore, patch.vectorScore);
    if (patch.updatedAt) cur.updatedAt = Math.max(cur.updatedAt, patch.updatedAt);
    map[id] = cur;
  }

  function toMs(value) {
    if (!value) return 0;
    var t = Date.parse(value);
    return isNaN(t) ? 0 : t;
  }

  /**
   * @param {Object} p { question, excludeNoteId, limit }
   * @returns {Promise<{keywords:string[], sources:Array}>}
   */
  async function search(p) {
    var params = p || {};
    var question = String(params.question || '').trim();
    var limit = Number(params.limit) || 3;
    var keywords = extractKeywords(question);
    var map = {};
    var E = window.electronAPI;

    if (!question || !E) return { keywords: keywords, sources: [] };

    // 1) 关键词多路召回
    if (E.notebookSearch) {
      for (var i = 0; i < keywords.length; i++) {
        try {
          var res = await E.notebookSearch(keywords[i]);
          (res && res.notes ? res.notes : []).slice(0, 20).forEach(function (n) {
            if (!n || !n.id || n.id === params.excludeNoteId) return;
            mergeHit(map, n.id, {
              title: n.title,
              content: n.content,
              keyword: true,
              updatedAt: toMs(n.updatedAt || n.createdAt)
            });
          });
        } catch (_) {}
      }
    }

    // 2) 向量语义召回（失败静默降级）
    if (E.vectorSearchNotes) {
      try {
        var vr = await E.vectorSearchNotes({ query: question, limit: 5 });
        (vr && vr.results ? vr.results : []).forEach(function (r) {
          var id = r && (r.source_id || r.noteId);
          if (!id || id === params.excludeNoteId) return;
          mergeHit(map, id, {
            title: r.title,
            content: r.content_preview || r.content || '',
            vectorScore: Number(r.score) || 0
          });
        });
      } catch (_) {}
    }

    // 3) 排序：关键词命中数 > 向量相似度 > 最近更新
    var list = Object.keys(map).map(function (id) {
      var hit = map[id];
      var ageDays = hit.updatedAt ? (Date.now() - hit.updatedAt) / 86400000 : 365;
      hit.score = hit.hits * 10 + hit.vectorScore * 5 + Math.max(0, 1 - ageDays / 365) * 2;
      return hit;
    }).filter(function (h) { return h.hits > 0 || h.vectorScore > 0; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, limit);

    return {
      keywords: keywords,
      sources: list.map(function (h) {
        return {
          noteId: h.noteId,
          title: String(h.title || '未命名笔记').slice(0, 200),
          snippet: snippetOf(h.content, keywords)
        };
      })
    };
  }

  window.KnowledgeRetriever = {
    extractKeywords: extractKeywords,
    stripHtml: stripHtml,
    search: search
  };
})();
