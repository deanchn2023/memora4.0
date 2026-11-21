// ============================================================
// audioPlayerPrefs.js — 语音工作台播放偏好（P1-3）
//
// 跳静音 / 句间循环开关的读取、持久化与循环区间重新武装。
// 偏好写入 Store 设置（audioSkipSilence / audioSentenceLoop），默认关闭。
// 所有函数以工作台实例 ws 作为第一参数，避免循环依赖。
// 挂 window.AudioPlayerPrefs。
// ============================================================
(function () {
  'use strict';

  const AudioPlayerPrefs = {
    /** 每次打开详情页时恢复开关状态（默认关闭） */
    restore(ws) {
      let s = {};
      try { s = window.Store?.getSettings?.() || {}; } catch (_) {}
      ws._prefs = {
        skipSilence: s.audioSkipSilence === true,
        sentenceLoop: s.audioSentenceLoop === true
      };
      const skip = document.getElementById('aksSkipSilence');
      if (skip) skip.checked = ws._prefs.skipSilence;
      window.AudioPlayer.setSkipSilence(ws._prefs.skipSilence);
      window.AudioPlayer.setSentenceLoop(-1);
      const loop = document.getElementById('aksSentenceLoop');
      if (loop) loop.checked = ws._prefs.sentenceLoop;
    },

    /** 写入单个偏好键，尽力而为 */
    save(key, value) {
      try {
        const Store = window.Store;
        const settings = Store.getSettings();
        settings[key] = value;
        Store.saveSettings(settings);
      } catch (_) {}
    },

    /** 跳静音开关 */
    setSkipSilence(ws, on) {
      ws._prefs.skipSilence = !!on;
      window.AudioPlayer.setSkipSilence(!!on);
      this.save('audioSkipSilence', !!on);
      ws._toast(on ? '已开启跳静音' : '已关闭跳静音');
    },

    /** 句间循环开关：无当前句时仅记住偏好，等激活后自动武装 */
    setLoop(ws, on) {
      ws._prefs.sentenceLoop = !!on;
      this.save('audioSentenceLoop', !!on);
      const box = document.getElementById('aksSentenceLoop');
      if (box) box.checked = !!on;
      const idx = on ? (window.AudioTranscript._active ?? -1) : -1;
      window.AudioPlayer.setSentenceLoop(idx);
      ws._toast(on ? '句间循环已开启，点击句子切换循环句' : '句间循环已关闭');
    },

    /** 播放推进到新句时，把循环区间跟随到该句 */
    rearmLoop(ws, idx) {
      if (!ws._prefs?.sentenceLoop || idx < 0) return;
      if (window.AudioPlayer.getLoopIndex() === idx) return;
      window.AudioPlayer.setSentenceLoop(idx);
    }
  };

  window.AudioPlayerPrefs = AudioPlayerPrefs;
})();
