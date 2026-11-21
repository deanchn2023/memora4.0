'use strict';

/**
 * PetLook —— 眼神跟随数据源（主进程光标轮询）
 *
 * 宠物窗口只有 220×200，猫附近绝大部分落在窗口之外，渲染层拿不到 mousemove。
 * 因此由主进程按 100ms 轮询系统光标，判定方向后经 'pet:look' 推给渲染层；
 * 指针远离时只推一次 near=false，之后静默，几乎零开销。
 *
 * 只算「方向 + 是否靠近」，不碰窗口显隐与业务；运行态依赖全部每次调用时取。
 */

const { screen } = require('electron');
const { createLookState } = require('../pet/look-state');

const POLL_MS = 100;
// 头心在窗口内的位置（pet.css：#cat left:22 / bottom:14 / 176×176，头心 82,58）
const HEAD_X_FROM_LEFT = 110; // 22 + 88（身体中线）
const HEAD_Y_FROM_BOTTOM = 132; // 14 + (176 - 58)

/**
 * @param {object} deps
 * @param {()=>BrowserWindow|null} deps.getWindow 实时取窗口
 * @param {()=>number} deps.getScale 当前缩放
 * @param {()=>boolean} [deps.isDragging] 拖拽中（抓取态接管，暂停跟随）
 * @param {()=>boolean} [deps.isEnabled] 眼神跟随开关
 * @param {(channel:string, payload:object)=>void} deps.send 下发通道
 */
function createLookController(deps) {
  const getWindow = deps.getWindow;
  const getScale = deps.getScale || (() => 1);
  const isDragging = deps.isDragging || (() => false);
  const isEnabled = deps.isEnabled || (() => true);
  const send = deps.send || (() => {});

  const state = createLookState();
  let timer = null;
  let last = { dir: 'front', near: false };

  function flush(payload) {
    if (payload.dir === last.dir && payload.near === last.near) return;
    last = { dir: payload.dir, near: payload.near };
    try { send('pet:look', last); } catch (_) {}
  }

  function headCenter(win, scale) {
    const b = win.getBounds();
    return {
      x: b.x + HEAD_X_FROM_LEFT * scale,
      y: b.y + b.height - HEAD_Y_FROM_BOTTOM * scale,
    };
  }

  function tick() {
    try {
      const win = getWindow && getWindow();
      if (!win || win.isDestroyed() || !win.isVisible()) {
        flush(state.reset()); // 窗口不可见：回到正视并停发
        return;
      }
      const scale = Number(getScale()) || 1;
      if (!isEnabled() || isDragging()) {
        flush(state.reset());
        return;
      }
      const point = screen.getCursorScreenPoint();
      const center = headCenter(win, scale);
      const dx = point.x - center.x;
      const dy = point.y - center.y;
      const dist = Math.hypot(dx, dy) / scale; // 半径统一按 scale=1 的 CSS px 衡量
      flush(state.feed({ dx: dx / scale, dy: dy / scale, dist }));
    } catch (_) {
      // 屏幕/窗口异常时保持静默，下一轮自愈
    }
  }

  const api = {
    start() {
      if (timer) return;
      timer = setInterval(tick, POLL_MS);
      if (timer.unref) timer.unref();
      tick();
    },
    stop() {
      clearInterval(timer);
      timer = null;
      state.reset();
      last = { dir: 'front', near: false };
    },
  };

  api.start(); // 创建即开始轮询，窗口关闭时由调用方 stop()
  return api;
}

module.exports = { createLookController };
