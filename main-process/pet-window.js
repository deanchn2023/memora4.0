'use strict';

/**
 * PetWindow —— 桌面宠物窗口管理（独立可移植模块）
 *
 * 边界：① 透明置顶窗口与鼠标穿透；② 拖拽/吸附/多屏；③ 右键菜单；
 *      ④ 动作唤起主窗口；⑤ 状态总线下发。
 * 配置读取、位置计算、IPC 注册分别由 pet-config.js / pet-position.js / ipc/pet.js 承担。
 *
 * 移植到其他 Electron 应用时，只需提供 deps：
 *  - getSetting/setSetting：扁平 key 的设置读写
 *  - ensureMainWindow()：返回（必要时创建并显示）主窗口
 *  - getPower()：可选，定时睡眠实例（schedule/cancel/status）
 */

const path = require('path');
const { app, BrowserWindow, Menu, screen } = require('electron');
const { PetStateBus } = require('./pet-state-bus');
const { readConfig, normalizeName, normalizeScale, normalizePosition } = require('./pet-config');
const { winSize, defaultPosition, snapClamp, clampPosition } = require('./pet-position');
const { registerPetIPC } = require('./ipc/pet');
const { buildMenuTemplate } = require('./pet-menu');
const { createLayerController } = require('./pet-layer');
const { createDragController } = require('./pet-drag');
const { createLookController } = require('./pet-look');

class PetManager {
  /**
   * @param {object} deps
   * @param {(key:string)=>any} deps.getSetting
   * @param {(key:string,value:any)=>void} deps.setSetting
   * @param {()=>BrowserWindow} deps.ensureMainWindow 唤起/创建主窗口并返回
   * @param {()=>BrowserWindow|null} [deps.getMainWindow]
   * @param {()=>object|null} [deps.getPower] 定时睡眠实例（每次调用时取，避免加载时快照）
   * @param {(cfg:object)=>void} [deps.onConfigChange] 配置变化（托盘菜单刷新）
   * @param {(visible:boolean)=>void} [deps.onVisibilityChange]
   */
  constructor(deps) {
    this._d = deps;
    /** @type {BrowserWindow|null} */
    this.win = null;
    // 会话级隐藏态：仅存在于内存。托盘/右键「隐藏」只影响本次运行，
    // 不写 pet.enabled，下次启动仍按设置项决定是否自启。
    this._sessionHidden = false;
    this.bus = new PetStateBus({ getSetting: (k) => this._get(k) });
    this._dragging = false;
    this._dragCtl = null; // 拖拽控制（系统光标轮询）
    this._layer = null; // 展开层（面板/气泡/chip）尺寸控制
    this._look = null; // 眼神跟随（光标轮询 → pet:look）
    this._disposeIPC = null;
    this._onBusChange = (snap) => { this._send('pet:state', snap); };
    this._displayHandlers = {
      removed: () => this._clampIntoScreen(),
      metricsChanged: () => this._clampIntoScreen(),
    };
  }

  _get(key) {
    return typeof this._d.getSetting === 'function' ? this._d.getSetting(key) : undefined;
  }

  _set(key, value) {
    if (typeof this._d.setSetting === 'function') this._d.setSetting(key, value);
  }

  _power() {
    return typeof this._d.getPower === 'function' ? this._d.getPower() : null;
  }

  /** 合并默认值后的完整配置（渲染层与菜单共用） */
  getConfig() {
    // 必须用箭头包装：readConfig 内部以裸函数调用，方法引用会丢失 this
    return readConfig((key) => this._get(key));
  }

  _broadcastConfig() {
    const cfg = this.getConfig();
    this._send('pet:config', cfg);
    this._d.onConfigChange?.(cfg);
  }

  init() {
    this._disposeIPC = registerPetIPC(this);
    this.bus.on('change', this._onBusChange);
    screen.on('display-removed', this._displayHandlers.removed);
    screen.on('display-metrics-changed', this._displayHandlers.metricsChanged);
    // 启动策略：仅 pet.enabled===false 时不自启；会话内「隐藏」重启后照常自启
    if (this._get('pet.enabled') !== false) {
      this._createWindow();
    }
  }

  isVisible() {
    return !!(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  /** 会话级显示（托盘/右键菜单）。不修改 pet.enabled */
  show() {
    this._sessionHidden = false;
    if (!this.win || this.win.isDestroyed()) this._createWindow();
    else if (!this.win.isVisible()) this.win.show();
    this._emitVisibility();
  }

  /** 会话级隐藏（托盘/右键菜单/pet:hide）。不写 pet.enabled */
  hide() {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide();
    this._sessionHidden = true;
    this._emitVisibility();
  }

  toggle() {
    if (this.isVisible()) this.hide();
    else this.show();
  }

  /** 桌宠团开关（实现由装配层注入，避免宠物窗口反向依赖专家团） */
  toggleTeam() {
    if (typeof this._d.toggleTeam === 'function') return this._d.toggleTeam();
    return null;
  }

  /**
   * 设置开关专用：持久化启用态并立即显隐。
   * 开：pet.enabled=true 并显示；关：pet.enabled=false 并隐藏（下次启动不自启）
   */
  setEnabled(enabled) {
    const on = !!enabled;
    this._set('pet.enabled', on);
    this._sessionHidden = false;
    if (on) {
      if (!this.win || this.win.isDestroyed()) this._createWindow();
      else if (!this.win.isVisible()) this.win.show();
    } else if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide();
    }
    this._emitVisibility();
    return this.getConfig();
  }

  _emitVisibility() {
    this._d.onVisibilityChange?.(this.isVisible());
  }

  // ───────────────────────── 窗口 ─────────────────────────

  _createWindow() {
    if (this.win && !this.win.isDestroyed()) return;

    const cfg = this.getConfig();
    const size = winSize(cfg.scale, false);
    const pos = this._startPosition(cfg, size);

    this.win = new BrowserWindow({
      width: size.w,
      height: size.h,
      x: pos.x,
      y: pos.y,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // macOS 上 skipTaskbar:true 会把整个 App 切到 accessory 激活策略，
      // 导致 Memora 从底部 Dock 和系统菜单栏消失；该平台必须为 false。
      skipTaskbar: process.platform === 'win32' || process.platform === 'linux',
      alwaysOnTop: cfg.alwaysOnTop !== false,
      hasShadow: false,
      backgroundColor: '#00000000',
      focusable: false, // 不抢焦点：其他 App 全屏写作时也能操作
      // macOS：非激活窗口的第一下点击也投递给网页内容，避免「点了没反应」
      acceptFirstMouse: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '..', 'pet', 'pet-preload.js'),
      },
    });

    this._applyAlwaysOnTop(cfg.alwaysOnTop !== false);
    // visibleOnFullScreen:true：其他 App（含 Memora 自身）进入全屏 Space 时依旧可见。
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // macOS 注意：上面的 visibleOnFullScreen 会把 App 的激活策略切为 accessory，
    // 导致 Memora 从底部 Dock 与系统菜单栏消失。这里必须立刻恢复 regular。
    if (process.platform === 'darwin') {
      try { app.setActivationPolicy('regular'); } catch (_) {}
    }
    // 贴猫身的小窗口始终可交互，不再依赖 forward 命中检测做穿透切换；
    // 需要显示面板/气泡/待办 chip 时再向上临时扩高（setLayerExpanded）。
    this._layer = createLayerController({
      getWindow: () => this.win,
      getScale: () => this.getConfig().scale,
      getDisplayFor: (x, y, size) => this._displayFor(x, y, size),
      isDragging: () => this._dragging,
      onShift: (dy) => this._dragCtl?.shift(dy),
    });
    this._dragCtl = createDragController({
      getWindow: () => this.win,
      onStart: () => {
        this._dragging = true;
        this.bus.setDragging(true);
      },
      onEnd: () => this._endDrag(),
    });
    // 眼神跟随：窗口太小拿不到窗外鼠标事件，交由主进程按光标轮询下发
    this._look = createLookController({
      getWindow: () => this.win, getScale: () => this.getConfig().scale,
      isDragging: () => this._dragging, isEnabled: () => this.getConfig().lookFollow !== false,
      send: (channel, payload) => this._send(channel, payload),
    });
    this.win.loadFile(path.join(__dirname, '..', 'pet', 'pet.html'));
    this.win.once('ready-to-show', () => {
      // 桌宠团模式下 mode.init() 会先调用 hide()，但此时窗口尚未 ready-to-show，
      // isVisible() 为 false 导致 hide 不生效；这里必须尊重会话级隐藏标记，避免单宠被重新拉起。
      if (!this._sessionHidden) this.win.show();
      this._emitVisibility();
    });
    this.win.on('closed', () => {
      this._layer?.stop();
      this._layer = null;
      this._dragCtl?.stop();
      this._dragCtl = null;
      this._look?.stop();
      this._look = null;
      this.win = null;
    });
  }

  _displayFor(x, y, size) {
    return screen.getDisplayNearestPoint({ x: Math.round(x + size.w / 2), y: Math.round(y + size.h / 2) });
  }

  /** 启动位置：显式初始位置 → 上次拖拽位置 → 默认左下角 */
  _startPosition(cfg, size) {
    const initial = normalizePosition(cfg.initialPosition);
    const saved = normalizePosition(cfg.position);
    const anchor = initial || saved;
    const display = anchor ? this._displayFor(anchor.x, anchor.y, size) : screen.getPrimaryDisplay();
    const candidate = anchor || defaultPosition(display.workArea, size);
    return clampPosition(candidate.x, candidate.y, { display, size, scale: cfg.scale });
  }

  /** 越界 clamp（不吸附），多屏分辨率变化/拨屏后调用 */
  _clampIntoScreen() {
    if (!this.win || this.win.isDestroyed()) return;
    const cfg = this.getConfig();
    const b = this.win.getBounds();
    const size = { w: b.width, h: b.height };
    const display = this._displayFor(b.x, b.y, size);
    const p = clampPosition(b.x, b.y, { display, size, scale: cfg.scale });
    if (p.x !== b.x || p.y !== b.y) this.win.setPosition(p.x, p.y);
  }

  /** 当前窗口坐标（设置页展示用） */
  getPosition() {
    if (!this.win || this.win.isDestroyed()) return null;
    const b = this.win.getBounds();
    return { x: b.x, y: b.y };
  }

  /** 把「当前位置」保存为启动初始位置（用户拖动到目标位置后点击） */
  setInitialPosition() {
    if (this.win && !this.win.isDestroyed()) {
      const cfg = this.getConfig();
      const collapsed = winSize(cfg.scale, false);
      const b = this.win.getBounds();
      // 保存收起态等价位置：面板展开时窗口更高，需按底边换算，避免下次启动上移
      this._set('pet.initialPosition', { x: b.x, y: b.y + b.height - collapsed.h });
    }
    this._broadcastConfig();
    return this.getConfig();
  }

  /** 清除初始位置与历史位置，并回到默认左下角 */
  resetPosition() {
    const cfg = this.getConfig();
    const size = winSize(cfg.scale, false);
    const display = screen.getPrimaryDisplay();
    const base = defaultPosition(display.workArea, size);
    const p = clampPosition(base.x, base.y, { display, size, scale: cfg.scale });
    this._set('pet.initialPosition', null);
    this._set('pet.position', null);
    this._layer?.markCollapsed();
    if (this.win && !this.win.isDestroyed()) {
      this.win.setBounds({ x: p.x, y: p.y, width: size.w, height: size.h });
    }
    this._broadcastConfig();
    return this.getConfig();
  }

  /** 缩放时窗口同步 resize，保持窗口左下角不动，再越界修正 */
  applyScale(scale) {
    if (!this.win || this.win.isDestroyed()) return;
    const s = normalizeScale(scale);
    const size = winSize(s, !!this._layer?.isExpanded());
    const old = this.win.getBounds();
    const targetY = old.y + old.height - size.h;
    const display = this._displayFor(old.x, targetY, size);
    const p = clampPosition(old.x, targetY, { display, size, scale: s });
    this.win.setBounds({ x: p.x, y: p.y, width: size.w, height: size.h });
  }

  /** 展开层显隐（渲染层调用）：面板 / 气泡 / 待办 chip 需要猫身上方空间时扩高 */
  setLayerExpanded(need) {
    this._layer?.set(!!need);
  }

  /** 设置项写入 + 副作用（置顶/缩放立即生效） */
  updateSetting(key, value) {
    if (key === 'pet.name') value = normalizeName(value);
    else if (key === 'pet.scale') value = normalizeScale(value);
    this._set(key, value);
    if (key === 'pet.alwaysOnTop') this._applyAlwaysOnTop(value !== false);
    if (key === 'pet.scale') this.applyScale(value);
    this._broadcastConfig();
    return this.getConfig();
  }

  scheduleSleep(minutes) {
    const power = this._power();
    return power ? power.schedule(minutes) : { active: false };
  }

  cancelSleep() {
    const power = this._power();
    return power ? power.cancel() : { active: false };
  }

  powerStatus() {
    const power = this._power();
    return power ? power.status() : { active: false };
  }

  // ───────────────────────── 动作唤起 ─────────────────────────

  /**
   * 置顶档位：'pop-up-menu' 高于普通全屏窗口（normal 级），
   * 配合 visibleOnFullScreen 可保证不被 Memora 自身全屏覆盖。
   */
  _applyAlwaysOnTop(on) {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.setAlwaysOnTop(on !== false, 'pop-up-menu');
  }

  /** 主进程 → 宠物渲染层的定向消息（任务 chip / 状态扩展用） */
  send(channel, payload) {
    this._send(channel, payload);
  }

  /** 打开小忆面板（tab: 'chat' | 'search' | 'doubao'），未装配时返回空结果 */
  openPanel(tab) {
    return typeof this._d.openPanel === 'function' ? this._d.openPanel(tab) : { ok: false };
  }

  /** 一键关闭所有文件夹窗口（依赖装配层注入，未装配时为 null） */
  closeFolderWindows() {
    return typeof this._d.closeFolderWindows === 'function' ? this._d.closeFolderWindows() : null;
  }

  /** 三按钮 / 双击统一入口：'panel' 打开小忆面板，其余唤起主窗口并投递 pet:open */
  openMainAt(action) {
    if (!action || action === 'none') return;
    if (action === 'panel') { this.openPanel('chat'); return; }
    let mainWin = null;
    try {
      if (this._d.ensureMainWindow) mainWin = this._d.ensureMainWindow();
      else mainWin = this._d.getMainWindow && this._d.getMainWindow();
    } catch (e) {
      console.error('[Pet] ensureMainWindow error:', e);
      return;
    }
    if (!mainWin || mainWin.isDestroyed()) return;

    const deliver = () => {
      if (mainWin.isDestroyed()) return;
      const send = () => {
        if (!mainWin.isDestroyed()) mainWin.webContents.send('pet:open', { action });
      };
      if (mainWin.webContents.isLoading()) mainWin.webContents.once('did-finish-load', send);
      else send();
    };

    const activateApp = () => {
      try { if (process.platform === 'darwin' && !app.isActive()) app.focus({ steal: true }); } catch (_) {}
    };

    // macOS 最小化恢复是异步动画：必须等 restore 真正完成再投递，否则偶现空视图
    try {
      if (mainWin.isMinimized()) {
        let done = false;
        const finish = () => {
          if (done || mainWin.isDestroyed()) return;
          done = true;
          try {
            activateApp();
            mainWin.show();
            mainWin.focus();
            mainWin.moveTop && mainWin.moveTop();
          } catch (_) {}
          setTimeout(deliver, 150);
        };
        mainWin.once('restore', finish);
        try { mainWin.restore(); } catch (_) {}
        let tries = 0;
        const fallback = setInterval(() => {
          tries += 1;
          if (done || mainWin.isDestroyed()) { clearInterval(fallback); return; }
          if (!mainWin.isMinimized() || tries > 20) { clearInterval(fallback); finish(); }
        }, 50);
        if (fallback.unref) fallback.unref();
      } else if (!mainWin.isVisible()) {
        let done = false;
        const finish = () => {
          if (done || mainWin.isDestroyed()) return;
          done = true;
          try {
            activateApp();
            mainWin.focus();
            mainWin.moveTop && mainWin.moveTop();
          } catch (_) {}
          setTimeout(deliver, 120);
        };
        mainWin.once('show', finish);
        try { mainWin.show(); } catch (_) {}
        setTimeout(finish, 600);
      } else {
        activateApp();
        try { mainWin.focus(); mainWin.moveTop && mainWin.moveTop(); } catch (_) {}
        setTimeout(deliver, 60);
      }
    } catch (e) {
      console.error('[Pet] openMainAt bring-up error:', e);
      deliver();
    }
  }

  // ───────────────────────── 右键菜单 ─────────────────────────

  popupMenu() {
    if (!this.win || this.win.isDestroyed()) return;
    const menu = Menu.buildFromTemplate(this._buildMenuTemplate());
    menu.popup({ window: this.win });
  }

  _buildMenuTemplate() {
    return buildMenuTemplate({ manager: this, cfg: this.getConfig(), visible: this.isVisible() });
  }

  // ───────────────────────── 穿透 / 拖拽 ─────────────────────────

  startDrag(p) {
    if (this._dragging) return;
    this._dragCtl?.start(p);
  }

  moveDrag(p) {
    this._dragCtl?.move(p);
  }

  /** 强制收尾（渲染层 drag-end / 空闲看门狗） */
  finishDrag() {
    this._dragCtl?.end();
  }

  /** 拖拽收尾：吸附落位并保存位置（窗口全程保持可交互） */
  _endDrag() {
    this._dragging = false;
    if (this.win && !this.win.isDestroyed()) {
      const cfg = this.getConfig();
      const b = this.win.getBounds();
      const size = { w: b.width, h: b.height };
      const display = this._displayFor(b.x, b.y, size);
      const clamped = snapClamp(b.x, b.y, { display, size, scale: cfg.scale, snap: true });
      this.win.setPosition(clamped.x, clamped.y);
      this._set('pet.position', clamped);
    }
    this.bus.setDragging(false);
  }

  _send(channel, payload) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  destroy() {
    if (this._disposeIPC) this._disposeIPC();
    this._disposeIPC = null;
    this._layer?.stop();
    this._layer = null;
    this._dragCtl?.stop();
    this._dragCtl = null;
    screen.removeListener('display-removed', this._displayHandlers.removed);
    screen.removeListener('display-metrics-changed', this._displayHandlers.metricsChanged);
    this.bus.removeListener('change', this._onBusChange);
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

/** 初始化桌面宠物 */
function initPet(deps) {
  const manager = new PetManager(deps);
  manager.init();
  return manager;
}

module.exports = { initPet, PetManager };
