'use strict';

/**
 * PetPosition —— 桌宠窗口尺寸、默认停靠位、边缘吸附与越界 clamp
 *
 * 纯函数模块：不依赖 Electron；display 由调用方传入
 * （{ bounds, workArea } 结构，与 Electron Display 对象兼容）。
 */

// 设计基准尺寸：220×300 时猫身 176×176 位于窗口底部居中。
const BASE_W = 220;
const BASE_H = 300;
// 收起态窗口高度：猫身顶边 190（bottom:14 + height:176）+ 10px 悬停放大留白。
// 窗口贴住猫身即可始终保持可交互，不必在「穿透 / 可点」之间切换。
const COLLAPSED_H = 200;
const SNAP_DIST = 24; // 距屏幕边小于该值则吸附
// 猫身命中区顶边距窗口底部的距离（pet.css：#cat bottom:14 + height:176 = 190）。
// 拖到屏幕底部时允许窗口继续下沉，使猫头顶到 Dock（底部菜单栏）上沿。
const CAT_TOP_FROM_WIN_BOTTOM = 190;

/**
 * 窗口尺寸随缩放等比变化。
 * @param {number} scale
 * @param {boolean} [expanded] true=展开层（面板/气泡/待办 chip）可见时的 220×300；
 *   false=收起态仅贴合猫身的 220×200
 */
function winSize(scale, expanded) {
  const s = Number.isFinite(Number(scale)) ? Number(scale) : 1;
  const h = expanded ? BASE_H : COLLAPSED_H;
  return {
    // 必须允许小于基准尺寸：60% 时窗口同步缩到 132×120，
    // 否则 #stage 以左下角为原点缩放后，猫身会偏到窗口左侧。
    w: Math.max(1, Math.round(BASE_W * s)),
    h: Math.max(1, Math.round(h * s)),
  };
}

/** 猫头顶边距窗口底部的距离（随缩放） */
function catTopFromWinBottom(scale) {
  const s = Number.isFinite(Number(scale)) ? Number(scale) : 1;
  return Math.round(CAT_TOP_FROM_WIN_BOTTOM * s);
}

/** 无历史位置时停靠主屏左下角 */
function defaultPosition(workArea, size) {
  return {
    x: Math.round(workArea.x + 12),
    y: Math.round(workArea.y + workArea.height - size.h - 12),
  };
}

/**
 * 边缘吸附 + 越界 clamp
 * @param {number} x 目标窗口左上角 X
 * @param {number} y 目标窗口左上角 Y
 * @param {object} opts
 * @param {{bounds:object, workArea:object}} opts.display 目标显示器
 * @param {{w:number,h:number}} opts.size 窗口尺寸
 * @param {boolean} [opts.snap] 是否启用吸附（松手时 true）
 * @param {number} [opts.scale] 当前缩放，用于计算猫头停靠位
 */
function snapClamp(x, y, opts) {
  const display = opts.display;
  const size = opts.size;
  const scale = Number.isFinite(Number(opts.scale)) ? Number(opts.scale) : 1;
  const a = display.workArea;
  const b = display.bounds;
  const catTop = catTopFromWinBottom(scale);
  // Dock 位于屏幕底部时，bounds 底 - workArea 底 = Dock 高度；自动隐藏/无 Dock 时为 0
  const bottomDockH = Math.max(0, b.y + b.height - (a.y + a.height));
  // 底部两个停靠位：① 窗底贴 Dock 上沿（整猫在 Dock 之上）
  const yDockTop = a.y + a.height - size.h;
  // ② 猫头与 Dock 上沿平齐（窗底沉入 Dock 区，猫身少遮挡文档）
  const yHeadAligned = a.y + a.height + catTop - size.h;

  let nx = x;
  let ny = y;
  if (opts.snap) {
    if (Math.abs(x - a.x) < SNAP_DIST) nx = a.x;
    else if (Math.abs(x + size.w - (a.x + a.width)) < SNAP_DIST) nx = a.x + a.width - size.w;
    if (Math.abs(y - a.y) < SNAP_DIST) ny = a.y;
    else if (bottomDockH > 0 && Math.abs(y - yHeadAligned) < SNAP_DIST) ny = yHeadAligned;
    else if (Math.abs(y - yDockTop) < SNAP_DIST) ny = yDockTop;
  }

  const minX = a.x;
  const maxX = Math.max(a.x, a.x + a.width - size.w);
  const minY = a.y;
  // 有底部 Dock：最多沉到「猫头平齐 Dock 上沿」；无 Dock（自动隐藏等）：最多到屏幕物理底边
  const maxWindowBottom = bottomDockH > 0
    ? a.y + a.height + catTop
    : b.y + b.height;
  const maxY = Math.max(a.y, maxWindowBottom - size.h);
  nx = Math.min(Math.max(nx, minX), maxX);
  ny = Math.min(Math.max(ny, minY), maxY);
  return { x: Math.round(nx), y: Math.round(ny) };
}

/** 仅越界 clamp（不吸附） */
function clampPosition(x, y, opts) {
  return snapClamp(x, y, { ...opts, snap: false });
}

module.exports = {
  BASE_W,
  BASE_H,
  COLLAPSED_H,
  SNAP_DIST,
  CAT_TOP_FROM_WIN_BOTTOM,
  winSize,
  catTopFromWinBottom,
  defaultPosition,
  snapClamp,
  clampPosition,
};
