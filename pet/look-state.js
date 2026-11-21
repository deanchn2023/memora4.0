'use strict';

/**
 * PetLookState —— 观望方向判定与滞回去抖（纯函数，无 DOM、无 Electron）
 *
 * 同一份逻辑被两处使用：
 *  - 主进程 main-process/pet-look.js：光标轮询后判定方向并下发；
 *  - 渲染层 pet.js：作为无主进程数据时的正视兜底。
 * 采用 UMD 包装，既能被 require，也能作为 <script> 挂到 window.PetLookState。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PetLookState = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // 半径按 scale=1 的 CSS px 计；调用方负责把屏幕距离换算回基准尺度
  const DEFAULTS = {
    axisBias: 1.15,   // 斜向时优先判左右：头的左右转比上下转更自然
    deadZone: 64,     // 死区：太近（指针压在身上）视为正视
    nearRadius: 260,  // 进入跟随的半径
    farRadius: 325,   // 退出跟随的半径（滞回，避免边缘闪烁）
    holdMs: 120,      // 方向切换最小驻留时间
  };

  /**
   * 4 向 + 正视判定
   * @param {number} dx 光标相对头心的水平偏移（右为正）
   * @param {number} dy 光标相对头心的垂直偏移（下为正）
   * @param {number} dist 距离（与原函数同一尺度）
   * @param {object} [opts] 覆盖 DEFAULTS 的部分字段
   * @returns {'front'|'up'|'down'|'left'|'right'}
   */
  function pickDirection(dx, dy, dist, opts) {
    const cfg = opts || DEFAULTS;
    const dead = Number.isFinite(cfg.deadZone) ? cfg.deadZone : DEFAULTS.deadZone;
    if (!Number.isFinite(dist) || dist < dead) return 'front';
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ay > ax * DEFAULTS.axisBias) return dy < 0 ? 'up' : 'down';
    return dx < 0 ? 'left' : 'right';
  }

  /**
   * 观望状态机：距离滞回 + 方向驻留
   * feed() 每次采样调用一次；changed 为 true 时才需要下发/切图。
   */
  function createLookState(opts) {
    const cfg = Object.assign({}, DEFAULTS, opts || {});
    let dir = 'front';
    let near = false;
    let candidate = 'front';
    let since = 0;

    function now() {
      return Date.now();
    }

    return {
      dir: () => dir,
      near: () => near,
      /**
       * @param {{dx:number, dy:number, dist:number}} input
       * @returns {{dir:string, near:boolean, changed:boolean}}
       */
      feed(input) {
        const prevDir = dir;
        const prevNear = near;
        const t = now();
        const dist = Number(input && input.dist);
        const dx = Number(input && input.dx) || 0;
        const dy = Number(input && input.dy) || 0;

        if (!near) {
          if (Number.isFinite(dist) && dist <= cfg.nearRadius) near = true;
        } else if (Number.isFinite(dist) && dist > cfg.farRadius) {
          near = false;
        }

        if (!near) {
          dir = 'front';
          candidate = 'front';
          since = t;
          return { dir, near, changed: prevDir !== dir || prevNear !== near };
        }

        const want = pickDirection(dx, dy, dist, cfg);
        if (want === dir) {
          candidate = want;
        } else if (want !== candidate) {
          candidate = want;
          since = t;
        } else if (t - since >= cfg.holdMs) {
          dir = want;
          since = t;
        }
        return { dir, near, changed: prevDir !== dir || prevNear !== near };
      },
      /** 窗口隐藏 / 拖拽 / 关闭跟随时复位，返回是否需要通知渲染层 */
      reset() {
        const changed = near || dir !== 'front';
        near = false;
        dir = 'front';
        candidate = 'front';
        since = now();
        return { dir, near, changed };
      },
    };
  }

  return { DEFAULTS, pickDirection, createLookState };
});
