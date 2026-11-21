// ============================================================
// knowledgeSettings.js — 设置面板「知识跟随」开关与引擎选择
//
// 与采集页顶栏开关共用 Store.settings.knowledgeFollow。
// 引擎：doubao（豆包 CLI，默认）/ dsh（DSH 极简模式）。
// 只做 DOM 同步与持久化，不发起任何请求。
// ============================================================
(function () {
  'use strict';

  var ENGINE_DEFAULT = 'doubao';
  var ENGINES = ['doubao', 'dsh'];

  function readEnabled() {
    try {
      return Store.getSettings().knowledgeFollow === true;
    } catch (_) {
      return false;
    }
  }

  function writeEnabled(on) {
    try {
      var s = Store.getSettings();
      s.knowledgeFollow = !!on;
      Store.saveSettings(s);
    } catch (_) {}
  }

  /** 读取引擎；非法值回退到默认 doubao */
  function readEngine() {
    try {
      var v = Store.getSettings().knowledgeFollowEngine;
      return ENGINES.indexOf(v) >= 0 ? v : ENGINE_DEFAULT;
    } catch (_) {
      return ENGINE_DEFAULT;
    }
  }

  function writeEngine(engine) {
    if (ENGINES.indexOf(engine) < 0) return;
    try {
      var s = Store.getSettings();
      s.knowledgeFollowEngine = engine;
      Store.saveSettings(s);
    } catch (_) {}
  }

  function sync() {
    var cb = document.getElementById('knowledgeFollowToggle');
    if (cb) cb.checked = readEnabled();
    var sel = document.getElementById('knowledgeFollowEngine');
    if (sel) sel.value = readEngine();
  }

  function init() {
    var cb = document.getElementById('knowledgeFollowToggle');
    if (cb) {
      cb.addEventListener('change', function () {
        writeEnabled(cb.checked);
        if (window.KnowledgeFollow && window.KnowledgeFollow.setEnabled) {
          window.KnowledgeFollow.setEnabled(cb.checked);
        }
      });
    }
    var sel = document.getElementById('knowledgeFollowEngine');
    if (sel) {
      sel.addEventListener('change', function () {
        writeEngine(sel.value);
      });
    }
    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.KnowledgeSettings = {
    sync: sync,
    getEngine: readEngine,
    setEngine: writeEngine
  };
})();
