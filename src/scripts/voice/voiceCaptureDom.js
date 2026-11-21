// ============================================================
// voiceCaptureDom.js — 实时语音采集工作台 DOM 模板
//
// 只提供静态骨架，不持有状态、不绑定事件；由 voiceCapture 装配。
// 类名统一前缀 vc-，样式见 styles/voice-capture.css。
// 静态文案挂 data-i18n* 属性，由 App._applyLocale 统一翻译。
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
      '<header class="vc-topbar">' +
        '<button type="button" class="vc-icon-btn" id="vcClose" title="返回" data-i18n-title="voice.capture.back">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>' +
        '</button>' +
        '<input type="text" class="vc-title" id="vcTitle" aria-label="标题" placeholder="未命名语音" data-i18n-placeholder="voice.capture.titlePlaceholder">' +
        '<span class="vc-timer" id="vcTimer">00:00</span>' +
        '<span class="vc-status" id="vcStatus"><i class="vc-dot"></i><span id="vcStatusText" data-i18n="voice.capture.status.idle">准备中</span></span>' +
        '<label class="vc-switch" id="vcFollowWrap" title="识别到问题后自动调用 DSH 解答" data-i18n-title="voice.capture.followTitle">' +
          '<input type="checkbox" id="vcKnowledgeFollow"><span data-i18n="voice.capture.follow">知识跟随</span>' +
        '</label>' +
        '<button type="button" class="vc-primary" id="vcFinish" data-i18n="voice.capture.finish">完成</button>' +
      '</header>' +
      '<div class="vc-body">' +
        '<main class="vc-main">' +
          '<div class="vc-transcript" id="vcTranscript"></div>' +
          '<div class="vc-partial" id="vcPartial"></div>' +
          '<div class="vc-empty" id="vcEmpty" data-i18n="voice.capture.empty">点击话筒即开始录音，说话内容会实时出现在这里。</div>' +
        '</main>' +
        '<aside class="vc-answers" id="vcAnswers">' +
          '<div class="vc-answers-head">' +
            '<span data-i18n="voice.capture.follow">知识跟随</span><span class="vc-answers-count" id="vcAnswersCount">0</span>' +
          '</div>' +
          '<div class="vc-answers-list" id="vcAnswersList"></div>' +
          '<div class="vc-answers-hint" id="vcAnswersHint" data-i18n="voice.capture.hintOff">知识跟随已关闭。开启后，会议中的问题会自动检索记事本并推送答案；也可以双击某句话手动提问。</div>' +
        '</aside>' +
      '</div>' +
      '<footer class="vc-footer">' +
        '<div class="vc-level" title="音量"><div class="vc-level-fill" id="vcLevelFill"></div></div>' +
        '<button type="button" class="vc-btn" id="vcPause" data-i18n="voice.capture.pause">暂停</button>' +
        '<button type="button" class="vc-btn" id="vcMark" data-i18n="voice.capture.mark">标记</button>' +
        '<span class="vc-count" id="vcCount"></span>' +
        '<span class="vc-spacer"></span>' +
        '<button type="button" class="vc-btn danger" id="vcCancel" data-i18n="voice.capture.cancel">取消</button>' +
      '</footer>' +
      '<div class="vc-toast" id="vcToast"></div>';
  }

  window.VoiceCaptureDom = { template, esc };
})();
