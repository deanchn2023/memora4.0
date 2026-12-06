/**
 * 制作页媒体播放状态保持
 *
 * 进度每 5 秒重绘一次，重绘前记录 video 的播放位置，重绘后恢复，
 * 避免中间产物播放器被重置。
 */
(function () {
  'use strict';

  function capture(root) {
    if (!root) return [];
    return Array.from(root.querySelectorAll('video'))
      .map((video) => ({
        src: video.getAttribute('src') || '',
        time: Number(video.currentTime) || 0,
        paused: !!video.paused
      }))
      .filter((item) => item.src);
  }

  function restore(root, states) {
    if (!root || !Array.isArray(states) || !states.length) return;
    const videos = Array.from(root.querySelectorAll('video'));
    for (const state of states) {
      const video = videos.find((item) => (item.getAttribute('src') || '') === state.src);
      if (!video) continue;
      const apply = () => {
        try {
          if (state.time > 0.2) video.currentTime = state.time;
        } catch (_) { /* ignore */ }
        if (!state.paused) {
          const playing = video.play();
          if (playing && typeof playing.catch === 'function') playing.catch(() => {});
        }
      };
      if (video.readyState >= 1) apply();
      else video.addEventListener('loadedmetadata', apply, { once: true });
    }
  }

  window.VideoProductionMedia = { capture, restore };
})();
