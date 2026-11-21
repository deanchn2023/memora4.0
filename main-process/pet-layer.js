'use strict';

/**
 * PetLayer —— 桌宠展开层（面板 / 气泡 / 待办 chip）窗口尺寸切换
 *
 * 收起态窗口只贴合猫身（始终可交互）；浮层需要猫身上方空间时向上扩高。
 * 扩/缩均保持窗口底边不动，猫身视觉位置不变。
 * 只做窗口尺寸，不读写业务数据；窗口与依赖均由调用方在运行时取用。
 */

const { winSize } = require('./pet-position');

const COLLAPSE_DELAY_MS = 180; // 与面板收起动画对齐，避免展开/收缩抖动

/**
 * @param {object} deps
 * @param {()=>BrowserWindow|null} deps.getWindow 实时取窗口
 * @param {()=>number} deps.getScale 当前缩放
 * @param {(x:number,y:number,size:object)=>object} deps.getDisplayFor 目标显示器
 * @param {()=>boolean} [deps.isDragging] 拖拽中
 * @param {(dy:number)=>void} [deps.onShift] 窗口顶边位移回调（拖拽抓取点补偿）
 */
function createLayerController(deps) {
  const getWindow = deps.getWindow;
  const getScale = deps.getScale || (() => 1);
  const getDisplayFor = deps.getDisplayFor;
  const isDragging = deps.isDragging || (() => false);
  const onShift = deps.onShift || (() => {});

  let expanded = false;
  let timer = null;

  function resize() {
    const win = getWindow && getWindow();
    if (!win || win.isDestroyed()) return;
    const size = winSize(getScale(), expanded);
    const b = win.getBounds();
    if (b.width === size.w && b.height === size.h) return;
    const display = getDisplayFor(b.x, b.y, size);
    const bottom = b.y + b.height;
    // 向上扩展时不越过屏幕顶边
    const y = Math.max(display.workArea.y, bottom - size.h);
    win.setBounds({ x: b.x, y, width: size.w, height: size.h });
    if (isDragging() && y !== b.y) onShift(y - b.y);
  }

  return {
    isExpanded: () => expanded,
    /** 浮层显隐：true 立即扩高；false 延迟收起 */
    set(need) {
      clearTimeout(timer);
      timer = null;
      if (need) {
        expanded = true;
        resize();
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        expanded = false;
        resize();
      }, COLLAPSE_DELAY_MS);
      if (timer.unref) timer.unref();
    },
    /** 仅标记收起（位置重置时由调用方自行落位） */
    markCollapsed() {
      clearTimeout(timer);
      timer = null;
      expanded = false;
    },
    stop() {
      clearTimeout(timer);
      timer = null;
    },
  };
}

module.exports = { createLayerController };
