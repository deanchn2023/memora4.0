// ============================================================
// audioTaskRef.js — 录音来源待办的「回到原句」入口（P0-6）
//
// 语音工作台创建待办时会把 memora-audio://<noteId>?t=<ms> 写入 description。
// 本模块提供任务行的按钮模板与点击处理，app.js 仅做一行接线，
// 避免把业务逻辑继续堆进入口巨型文件。
// 挂 window.AudioTaskRef。
// ============================================================
(function () {
  'use strict';

  const REF_RE = /memora-audio:\/\/([^?\s]+)(?:\?t=(\d+))?/;

  const AudioTaskRef = {
    /** 解析任务描述里的音频引用 */
    parse(task) {
      const m = REF_RE.exec(task?.description || '');
      if (!m) return null;
      return { noteId: m[1], startMs: Number(m[2]) || 0 };
    },

    /** 任务行按钮 HTML；无引用时返回空串 */
    buttonFor(task) {
      if (!this.parse(task)) return '';
      return '<button class="task-action-btn audio-ref-btn" title="回到原句">🎧</button>';
    },

    /** 事件委托处理；命中并处理返回 true */
    handleClick(e, taskId) {
      if (!e.target.closest('.audio-ref-btn')) return false;
      e.stopPropagation();
      const task = window.Store?.getTasks?.().find(t => t.id === taskId);
      const ref = this.parse(task);
      if (!ref) return true;
      // 等详情页载入完成、时长探测结束后再 seek，确保定位准确
      Promise.resolve(window.App?.openAudioKnowledge?.(ref.noteId)).then(async () => {
        const player = window.AudioPlayer;
        if (!player) return;
        try { await player.whenSeekable?.(); } catch (_) {}
        player.seekMs?.(ref.startMs, true);
      });
      return true;
    }
  };

  window.AudioTaskRef = AudioTaskRef;
})();
