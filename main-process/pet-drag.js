'use strict';

/**
 * PetDrag —— 桌宠拖拽（系统光标轮询驱动）
 *
 * 不使用 setIgnoreMouseEvents：窗口全程保持可交互，窗口每帧跟随指针，
 * 指针始终被窗口「兜住」，mouseup 才能正常回流到渲染层。
 * 切穿透会吞掉 mouseup，一旦松手后指针不再移动，窗口会永久停在穿透态。
 */

const { screen } = require('electron');

const POLL_MS = 16;
const IDLE_MS = 3000; // 无 move 心跳即视为已松手

/**
 * @param {object} deps
 * @param {()=>BrowserWindow|null} deps.getWindow 实时取窗口
 * @param {()=>void} [deps.onStart] 拖拽开始（设置拖拽态）
 * @param {()=>void} [deps.onEnd] 拖拽收尾（吸附落位、清拖拽态）
 */
function createDragController(deps) {
  const getWindow = deps.getWindow;
  const onStart = deps.onStart || (() => {});
  const onEnd = deps.onEnd || (() => {});

  let offset = null;
  let pollTimer = null;
  let idleTimer = null;

  function stopTimers() {
    clearInterval(pollTimer);
    pollTimer = null;
    clearTimeout(idleTimer);
    idleTimer = null;
  }

  function moveTo(p) {
    const win = getWindow && getWindow();
    if (!win || win.isDestroyed() || !offset || !p) return;
    win.setPosition(Math.round(p.x - offset.x), Math.round(p.y - offset.y));
  }

  function armIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(end, IDLE_MS);
    if (idleTimer.unref) idleTimer.unref();
  }

  function end() {
    if (!offset) return;
    offset = null;
    stopTimers();
    onEnd();
  }

  return {
    isDragging: () => !!offset,
    start(p) {
      const win = getWindow && getWindow();
      if (!win || win.isDestroyed() || !p || offset) return;
      const b = win.getBounds();
      offset = { x: p.x - b.x, y: p.y - b.y };
      onStart();
      clearInterval(pollTimer);
      pollTimer = setInterval(() => {
        const w = getWindow && getWindow();
        if (!w || w.isDestroyed() || !offset) return;
        moveTo(screen.getCursorScreenPoint());
      }, POLL_MS);
      if (pollTimer.unref) pollTimer.unref();
      armIdle();
    },
    move(p) {
      if (!offset) return;
      moveTo(p);
      armIdle();
    },
    /** 展开层扩/缩导致窗口顶边位移时的抓取点补偿 */
    shift(dy) {
      if (offset) offset.y += dy;
    },
    end,
    /** 销毁窗口时清理计时器（不触发 onEnd） */
    stop() {
      offset = null;
      stopTimers();
    },
  };
}

module.exports = { createDragController };
