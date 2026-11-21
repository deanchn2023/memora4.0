// ============================================================
// knowledgeI18n.js — 语音采集 / 知识跟随模块的统一取词
//
// window.i18n 缺失该 key 时回退中文原文；支持 {name} 占位符。
// ============================================================
(function () {
  'use strict';

  function t(key, fallback, params) {
    var text = '';
    try { text = (window.i18n && window.i18n.t(key)) || ''; } catch (_) {}
    if (!text || text === key) text = fallback || key;
    text = String(text);
    if (params) {
      text = text.replace(/\{(\w+)\}/g, function (m, k) {
        return params[k] != null ? String(params[k]) : m;
      });
    }
    return text;
  }

  window.KnowledgeI18n = { t: t };
})();
