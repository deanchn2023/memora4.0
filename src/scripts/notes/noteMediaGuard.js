// ============================================================
// noteMediaGuard.js — 笔记编辑器媒体播放守卫
//   · 编辑器隐藏 / 切换笔记 / 重建引用区前统一 pause 并释放媒体资源
//   · 浏览器行为：元素仅从 DOM 移除（或所在容器被 display:none）不会停止
//     播放，必须显式 pause()，否则退出页面后音频仍在后台播放。
//   · MutationObserver 覆盖日历、AI 助手等直接给 #noteEditorView 加 hidden
//     的外部路径，不依赖各入口逐一改造。
// ============================================================
(function () {
  'use strict';

  var VIEW_ID = 'noteEditorView';

  /**
   * 暂停并释放 root 内全部 <audio>/<video>
   * @param {Element} root
   * @returns {number} 处理的元素个数
   */
  function pauseIn(root) {
    if (!root || !root.querySelectorAll) return 0;
    var els = root.querySelectorAll('audio, video');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      try { el.pause(); } catch (_) {}
      try {
        // 释放解码器与缓冲；load() 在无 src 时不会触发 error，仅重置元素
        if (el.hasAttribute('src')) {
          el.removeAttribute('src');
          el.load();
        }
      } catch (_) {}
    }
    return els.length;
  }

  /** 暂停编辑器内全部媒体（退出 / 切换笔记 / 重建引用区时调用） */
  function pauseAll() {
    return pauseIn(document.getElementById(VIEW_ID));
  }

  /** #noteEditorView 被加 hidden 时兜底暂停（覆盖外部视图切换路径） */
  function watch() {
    var view = document.getElementById(VIEW_ID);
    if (!view || view.dataset.mediaGuard === '1') return;
    view.dataset.mediaGuard = '1';
    var obs = new MutationObserver(function () {
      if (view.classList.contains('hidden')) pauseAll();
    });
    obs.observe(view, { attributes: true, attributeFilter: ['class'] });
  }

  window.NoteMediaGuard = {
    pauseAll: pauseAll,
    pauseIn: pauseIn
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watch);
  } else {
    watch();
  }
})();
