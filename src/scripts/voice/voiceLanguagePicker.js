// ============================================================
// voiceLanguagePicker.js — 语音速记顶栏「识别语种」选择器
//
// 背景：语种原本只在「设置 → 语音」里，录音入口看不到；默认中文模型
// 能识别英文，但日语/韩语必须显式指定语种（走 nostream 按段返回）。
// 这里把语种选择前置到录音顶栏，并把选择作为本场 asrStart 的权威语种。
//
// 约定：
//  - 持久化仍用 asr_language，与设置页下拉框双向同步；
//  - 录音中切换会广播 voice:language-change，由采集会话就地重启 ASR；
//  - 仅做 DOM 装配与持久化，不持有采集状态。
// ============================================================
(function () {
  'use strict';

  var OPTIONS = [
    { v: 'zh-CN', label: '中文' },
    { v: 'en-US', label: '英语' },
    { v: 'ja-JP', label: '日语' },
    { v: 'ko-KR', label: '韩语' },
    { v: 'auto', label: '自动识别' }
  ];
  var VALID = OPTIONS.map(function (o) { return o.v; });
  var current = 'zh-CN';
  var sel = null;
  var readyPromise = null;
  var observer = null;

  function norm(v) {
    v = String(v || '');
    return VALID.indexOf(v) >= 0 ? v : 'zh-CN';
  }

  function t(key, fallback) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback);
    }
    return fallback || key;
  }

  function api() {
    return window.electronAPI || {};
  }

  function labelOf(v) {
    for (var i = 0; i < OPTIONS.length; i++) {
      if (OPTIONS[i].v === v) return OPTIONS[i].label;
    }
    return '中文';
  }

  function toast(msg) {
    var root = document.getElementById('voiceCaptureRoot');
    var el = root && root.querySelector('#vcToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { el.classList.remove('show'); }, 3000);
  }

  function persist(lang) {
    if (api().asrSetConfig) {
      Promise.resolve(api().asrSetConfig({ language: lang })).catch(function () {});
    }
    // 与设置页下拉框保持同一份值
    var s = document.getElementById('asrLanguage');
    if (s && s.value !== lang) s.value = lang;
  }

  function onChange() {
    if (!sel) return;
    current = norm(sel.value);
    persist(current);
    if (current === 'ja-JP' || current === 'ko-KR' || current === 'auto') {
      toast('已切换为' + labelOf(current) + '，按段返回（约 15 秒）');
    }
    var empty = document.querySelector('#voiceCaptureRoot #vcEmpty');
    if (empty && (current === 'ja-JP' || current === 'ko-KR' || current === 'auto')) {
      empty.textContent = '已切换为' + labelOf(current) + '：语音会在约 15 秒后按段出现在这里。';
    }
    try {
      window.dispatchEvent(new CustomEvent('voice:language-change', {
        detail: { language: current }
      }));
    } catch (_) {}
  }

  function mount() {
    var root = document.getElementById('voiceCaptureRoot');
    if (!root) return false;
    var bar = root.querySelector('.vc-topbar');
    if (!bar) return false;
    if (bar.querySelector('#vcLanguage')) return true;

    var wrap = document.createElement('label');
    wrap.className = 'vc-lang';
    wrap.title = t('voice.capture.languageTitle', '识别语种：日语/韩语约 15 秒按段返回，自动识别适合多语种混说');
    sel = document.createElement('select');
    sel.id = 'vcLanguage';
    sel.setAttribute('aria-label', t('voice.capture.language', '识别语种'));
    OPTIONS.forEach(function (o) {
      var op = document.createElement('option');
      op.value = o.v;
      op.textContent = o.label;
      sel.appendChild(op);
    });
    sel.value = current;
    sel.addEventListener('change', onChange);
    wrap.appendChild(sel);

    var anchor = bar.querySelector('#vcFollowWrap') || bar.querySelector('#vcFinish');
    bar.insertBefore(wrap, anchor);
    return true;
  }

  function startWatch() {
    if (mount()) return;
    if (observer || !document.body) return;
    observer = new MutationObserver(function () {
      if (mount() && observer) {
        observer.disconnect();
        observer = null;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  /** 读取已保存语种（面板打开时用，确保首场录音就用对语种） */
  function load() {
    if (readyPromise) return readyPromise;
    var E = api();
    readyPromise = !E.asrGetConfig
      ? Promise.resolve(current)
      : E.asrGetConfig().then(function (c) {
          current = norm(c && c.language);
          if (sel) sel.value = current;
          return current;
        }).catch(function () { return current; });
    return readyPromise;
  }

  function init() {
    load();
    startWatch();
    // 设置页下拉框变化时，同步到录音顶栏
    var s = document.getElementById('asrLanguage');
    if (s && !s.dataset.vcLangSync) {
      s.dataset.vcLangSync = '1';
      s.addEventListener('change', function () {
        current = norm(s.value);
        if (sel) sel.value = current;
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.VoiceLanguagePicker = {
    get: function () { return sel ? norm(sel.value) : current; },
    // 等待首次配置加载完成，并返回当前顶栏最新选择（避免用缓存旧值）
    ready: function () {
      return load().then(function () { return sel ? norm(sel.value) : current; });
    }
  };
})();
