'use strict';

/**
 * PetSpriteLayer —— 双图层交叉淡入换图
 *
 * 单 <img> 直接改 src 会白闪一帧；改为 A/B 两层叠放，新图先填到隐藏层，
 * 解码完成后淡入并隐藏旧层，实现无闪烁的贴图切换。
 * 只负责「给定贴图路径 → 平滑切换」，不判断业务状态。
 */
(function () {
  /**
   * @param {object} opts
   * @param {HTMLImageElement[]} opts.layers 两层 img
   * @param {string} [opts.fallback] 图片缺失时的兜底路径
   */
  function create(opts) {
    const layers = opts.layers || [];
    const fallback = opts.fallback || '';
    if (layers.length < 2) return { set: () => {}, current: () => '' };

    let front = 0; // 当前可见层下标
    let currentSrc = layers[0].getAttribute('src') || '';
    let token = 0; // 每次切换自增，用于作废尚未执行的淡入
    const broken = new Set();

    function resolve(src) {
      if (!src) return fallback;
      return broken.has(src) ? fallback : src;
    }

    function set(src) {
      const next = resolve(src);
      if (!next) return;
      if (next === currentSrc) {
        token += 1; // 回退到当前图：作废挂起的淡入
        return;
      }

      const my = ++token;
      const hidIdx = 1 - front;
      const visEl = layers[front];
      const hidEl = layers[hidIdx];

      hidEl.classList.remove('show');
      hidEl.onerror = () => {
        broken.add(next);
        if (fallback && next !== fallback) hidEl.src = fallback;
        else hidEl.onerror = null;
      };
      hidEl.src = next;

      const reveal = () => {
        if (my !== token) return; // 已被更晚的切换取代
        front = hidIdx;
        currentSrc = next;
        hidEl.classList.add('show');
        visEl.classList.remove('show');
      };

      if (typeof hidEl.decode === 'function') {
        hidEl.decode().then(() => requestAnimationFrame(reveal)).catch(() => {});
      } else if (hidEl.complete) {
        requestAnimationFrame(reveal);
      } else {
        hidEl.onload = () => requestAnimationFrame(reveal);
      }
    }

    return {
      set,
      current: () => currentSrc,
    };
  }

  window.PetSpriteLayer = { create };
})();
