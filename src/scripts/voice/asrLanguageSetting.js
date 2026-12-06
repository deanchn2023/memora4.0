// ============================================================
// asrLanguageSetting.js — 语音设置「识别语种」读写
//
// 语种持久化为 asr_language（主进程 settings），asr:start 时生效。
// 挂 window.AsrLanguageSetting = { init, sync, get }。
// ============================================================
(function () {
  'use strict';

  var OPTIONS = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'auto'];

  function el() {
    return document.getElementById('asrLanguage');
  }

  function get() {
    var sel = el();
    var v = sel ? String(sel.value || '') : '';
    return OPTIONS.indexOf(v) >= 0 ? v : 'zh-CN';
  }

  /** 配置载入后回填下拉框 */
  function sync(config) {
    var sel = el();
    if (!sel) return;
    var lang = String((config && config.language) || 'zh-CN');
    sel.value = OPTIONS.indexOf(lang) >= 0 ? lang : 'zh-CN';
  }

  function init() {
    var sel = el();
    if (!sel || sel.dataset.bound) return;
    sel.dataset.bound = '1';
    // 选择后立即持久化，避免用户忘记点「保存配置」
    sel.addEventListener('change', function () {
      var E = window.electronAPI;
      if (!E || !E.asrSetConfig) return;
      E.asrSetConfig({ language: get() }).catch(function () {});
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.AsrLanguageSetting = { init: init, sync: sync, get: get };
})();
