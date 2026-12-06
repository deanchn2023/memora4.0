// ============================================================
// audioWorkspaceDom.js — 语音工作台 DOM 模板
//
// 只提供静态骨架，不持有状态、不绑定事件；由 audioWorkspace 负责注入与装配。
// 类名统一前缀 aks-，样式见 styles/audio-workspace.css。
// ============================================================
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function template() {
    return '' +
    '<header class="aks-topbar">' +
      '<button type="button" class="aks-back" id="aksBack" title="返回">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg><span>返回</span>' +
      '</button>' +
      '<input type="text" class="aks-title" id="aksTitle" placeholder="未命名音频" aria-label="标题">' +
      '<div class="aks-top-actions">' +
        '<button type="button" class="aks-top-btn" id="aksSearchBtn" title="搜索转写 ⌘F">🔍 搜索</button>' +
        '<button type="button" class="aks-top-btn" id="aksExportBtn" title="导出 ⌘E">导出</button>' +
        '<button type="button" class="aks-top-btn" id="aksMoreBtn">更多</button>' +
      '</div>' +
    '</header>' +
    '<div class="aks-searchbar hidden" id="aksSearchBar">' +
      '<input type="search" id="aksSearchInput" placeholder="搜索转写内容…">' +
      '<span class="aks-search-count" id="aksSearchCount">0 处</span>' +
      '<button type="button" class="aks-search-nav" id="aksSearchPrev" title="上一个">↑</button>' +
      '<button type="button" class="aks-search-nav" id="aksSearchNext" title="下一个">↓</button>' +
      '<button type="button" class="aks-search-nav" id="aksSearchClose" title="关闭">✕</button>' +
    '</div>' +
    '<div class="aks-body">' +
      '<aside class="aks-left">' +
        '<section class="aks-player-card">' +
          '<audio id="aksAudio" preload="metadata"></audio>' +
          '<canvas id="aksWave" class="aks-wave" title="点击波形跳转"></canvas>' +
          '<div class="aks-progress-row">' +
            '<span class="aks-time" id="aksCur">00:00:00</span>' +
            '<div class="aks-progress" id="aksProgress"><div class="aks-progress-fill" id="aksFill"></div><div class="aks-progress-thumb" id="aksThumb"></div></div>' +
            '<span class="aks-time" id="aksTotal">00:00:00</span>' +
          '</div>' +
          '<div class="aks-controls">' +
            '<button type="button" class="aks-ctrl" id="aksRewind" title="后退 15 秒">−15</button>' +
            '<button type="button" class="aks-ctrl aks-play" id="aksPlay" title="播放 / 暂停">▶</button>' +
            '<button type="button" class="aks-ctrl" id="aksForward" title="前进 15 秒">+15</button>' +
            '<button type="button" class="aks-ctrl aks-speed" id="aksSpeed" title="播放倍速">1x</button>' +
            '<label class="aks-switch" title="自动跳过 1.5 秒以上的停顿"><input type="checkbox" id="aksSkipSilence"><span>跳静音</span></label>' +
            '<label class="aks-switch" title="循环播放当前句（⌘L）"><input type="checkbox" id="aksSentenceLoop"><span>循环</span></label>' +
          '</div>' +
        '</section>' +
        '<section class="aks-side-card" id="aksChapters"></section>' +
        '<section class="aks-side-card">' +
          '<div class="aks-section-head"><span>追加录音</span><button type="button" class="aks-mini-btn" id="aksAppendBtn">+ 追加</button></div>' +
          '<div class="aks-append-list" id="aksAppendList"></div>' +
        '</section>' +
      '</aside>' +
      '<main class="aks-right">' +
        '<div class="aks-tabs">' +
          '<button type="button" class="aks-tab active" data-aks-tab="transcript">转写</button>' +
          '<button type="button" class="aks-tab" data-aks-tab="summary">摘要</button>' +
          '<button type="button" class="aks-tab" data-aks-tab="outline">大纲</button>' +
          '<button type="button" class="aks-tab" data-aks-tab="qa" data-i18n="kf.qaTab">问答</button>' +
          '<span class="aks-tabs-spacer"></span>' +
          '<span class="aks-lang hidden" id="aksLang"></span>' +
          '<div class="aks-speakers" id="aksSpeakers"></div>' +
        '</div>' +
        '<div class="aks-panel" id="aksPanelTranscript">' +
          '<div class="aks-transcript" id="aksTranscript"></div>' +
        '</div>' +
        '<div class="aks-panel hidden" id="aksPanelSummary">' +
          '<div class="aks-summary-bar">' +
            '<button type="button" class="aks-primary-btn" id="aksSummaryGen">重新生成摘要</button>' +
            '<span class="aks-summary-status" id="aksSummaryStatus"></span>' +
          '</div>' +
          '<div class="aks-summary" id="aksSummary"></div>' +
        '</div>' +
        '<div class="aks-panel hidden" id="aksPanelOutline"><div class="aks-outline" id="aksOutline"></div></div>' +
        '<div class="aks-panel hidden" id="aksPanelQa">' +
          '<div class="aks-qa-digest" id="aksQaDigest"></div>' +
          '<div class="aks-qa-history" id="aksQaHistory"></div>' +
        '</div>' +
        '<aside class="kf-drawer hidden" id="aksQaDrawer">' +
          '<header class="kf-drawer-head">' +
            '<span class="kf-drawer-title" data-i18n="kf.drawerTitle">知识跟随</span>' +
            '<button type="button" class="kf-drawer-close" id="aksQaDrawerClose" title="收起" data-i18n-title="kf.drawerClose">✕</button>' +
          '</header>' +
          '<div class="kf-drawer-hint" id="aksQaHint"></div>' +
          '<div class="kf-drawer-list" id="aksQaList"></div>' +
        '</aside>' +
      '</main>' +
    '</div>' +
    '<div class="aks-toast" id="aksToast"></div>';
  }

  window.AudioWorkspaceDom = { template, esc };
})();
