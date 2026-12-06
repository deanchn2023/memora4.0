'use strict';

/**
 * 豆姐桌宠层（单窗口）
 *
 * 一个全屏透明、默认点击穿透的 BrowserWindow 承载全部豆姐与信息卡，
 * 只保留一个渲染进程。窗口内按角色绝对定位，拖拽/气泡全部在渲染层完成；
 * 主进程只负责窗口、位置持久化、焦点与穿透开关。
 */

const path = require('path');
const { app, BrowserWindow, screen } = require('electron');
const { FILES } = require('./store');

const DEBOUNCE_MS = 60;

function dateKey(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function createTeamLayer(deps) {
  const { store, log = console, onCardsChange, onTypingChange } = deps || {};

  /** @type {BrowserWindow|null} */
  let win = null;
  let ready = false;
  let cardsOpen = false;
  let typing = false;
  let interactive = false;
  let wantInteractive = false;
  let hitTimer = null;
  let pendingState = null;
  let layout = loadLayout();

  function loadLayout() {
    const raw = store.readJson(FILES.layout, null) || {};
    return {
      pets: raw.pets && typeof raw.pets === 'object' ? raw.pets : {},
      summoned: Array.isArray(raw.summoned) ? raw.summoned : [],
      date: raw.date || null,
    };
  }

  function saveLayout() {
    try {
      store.writeJson(FILES.layout, {
        pets: layout.pets,
        summoned: layout.summoned,
        date: layout.date,
      });
    } catch (e) {
      log.warn?.('[TeamLayer] 保存位置失败:', e && e.message);
    }
  }

  function todaySummoned() {
    if (layout.date !== dateKey()) {
      layout.date = dateKey();
      layout.summoned = [];
      saveLayout();
    }
    return layout.summoned;
  }

  function displayInfo() {
    const d = screen.getPrimaryDisplay();
    return {
      bounds: { ...d.bounds },
      workArea: {
        x: d.workArea.x - d.bounds.x,
        y: d.workArea.y - d.bounds.y,
        width: d.workArea.width,
        height: d.workArea.height,
      },
      scaleFactor: d.scaleFactor,
    };
  }

  function send(channel, payload) {
    if (!win || win.isDestroyed() || !ready) return false;
    try {
      win.webContents.send(channel, payload);
      return true;
    } catch (_) {
      return false;
    }
  }

  function create() {
    if (win && !win.isDestroyed()) return win;
    const info = displayInfo();
    const b = info.bounds;
    win = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // macOS 上 skipTaskbar:true 会让整个 App 变 accessory（Dock 消失），必须为 false
      skipTaskbar: process.platform === 'win32' || process.platform === 'linux',
      alwaysOnTop: true,
      focusable: false,
      acceptFirstMouse: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '..', '..', 'expert-team', 'layer-preload.js'),
      },
    });
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (process.platform === 'darwin') {
      try { app.setActivationPolicy('regular'); } catch (_) {}
    }
    win.loadFile(path.join(__dirname, '..', '..', 'expert-team', 'layer.html'));
    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      ready = true;
      try { win.setIgnoreMouseEvents(true, { forward: true }); } catch (_) {}
      win.showInactive();
      positionWindow();
      send('expert-team:layer-display', displayInfo());
      if (pendingState) send('expert-team:layer-roster', pendingState);
      send('expert-team:layer-cards', { open: cardsOpen });
    });
    win.on('closed', () => {
      win = null;
      ready = false;
      interactive = false;
      typing = false;
    });
    return win;
  }

  function positionWindow() {
    if (!win || win.isDestroyed()) return;
    const b = displayInfo().bounds;
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  }

  function open() {
    create();
    if (!win) return { ok: false };
    if (!win.isVisible()) win.showInactive();
    positionWindow();
    return { ok: true };
  }

  function close() {
    if (!win || win.isDestroyed()) {
      cardsOpen = false;
      return { ok: true };
    }
    const w = win;
    win = null;
    ready = false;
    interactive = false;
    typing = false;
    cardsOpen = false;
    try { w.destroy(); } catch (_) {}
    if (typeof onCardsChange === 'function') onCardsChange(false);
    if (typeof onTypingChange === 'function') onTypingChange(false);
    return { ok: true };
  }

  function isOpen() {
    return !!(win && !win.isDestroyed() && win.isVisible());
  }

  function setCards(openCards) {
    cardsOpen = !!openCards;
    if (cardsOpen) open();
    send('expert-team:layer-cards', { open: cardsOpen });
    if (typeof onCardsChange === 'function') onCardsChange(cardsOpen);
    return { ok: true, open: cardsOpen };
  }

  function sync(state) {
    pendingState = state || null;
    if (pendingState) send('expert-team:layer-roster', pendingState);
  }

  function refresh() {
    send('expert-team:layer-refresh', {});
  }

  function notifyEvent(ev) {
    send('expert-team:layer-event', ev);
  }

  /** 鼠标穿透：只让桌宠 / 气泡 / 卡片接管点击（60ms 去抖） */
  function setInteractive(on) {
    wantInteractive = !!on;
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => {
      hitTimer = null;
      if (!win || win.isDestroyed() || wantInteractive === interactive) return;
      interactive = wantInteractive;
      try {
        win.setIgnoreMouseEvents(!interactive, { forward: true });
      } catch (e) {
        log.warn?.('[TeamLayer] setIgnoreMouseEvents 失败:', e && e.message);
      }
    }, DEBOUNCE_MS);
    if (hitTimer.unref) hitTimer.unref();
  }

  /** 气泡输入需要键盘焦点；关闭后回到不抢焦点 */
  function setTyping(on) {
    typing = !!on;
    if (!win || win.isDestroyed()) return { ok: false };
    try {
      win.setFocusable(typing);
      if (typing) {
        win.showInactive();
        win.focus();
        win.webContents.focus();
      } else {
        win.blur();
      }
    } catch (_) {}
    if (typeof onTypingChange === 'function') onTypingChange(typing);
    return { ok: true, typing };
  }

  function getLayout() {
    todaySummoned();
    return {
      pets: { ...layout.pets },
      summoned: layout.summoned.slice(),
      date: layout.date,
    };
  }

  function getSummoned() {
    return todaySummoned().slice();
  }

  function markSummoned(roleId) {
    const id = String(roleId || '');
    if (!id) return;
    todaySummoned();
    if (!layout.summoned.includes(id)) {
      layout.summoned.push(id);
      saveLayout();
    }
  }

  function savePosition(roleId, x, y) {
    const id = String(roleId || '');
    if (!id || !Number.isFinite(x) || !Number.isFinite(y)) return { ok: false };
    layout.pets[id] = { x: Math.round(x), y: Math.round(y) };
    layout.date = dateKey();
    saveLayout();
    return { ok: true };
  }

  function resetLayout() {
    layout.pets = {};
    layout.summoned = [];
    layout.date = dateKey();
    saveLayout();
    send('expert-team:layer-reset', {});
    return { ok: true };
  }

  function onDisplayChange() {
    positionWindow();
    send('expert-team:layer-display', displayInfo());
  }

  screen.on('display-metrics-changed', onDisplayChange);
  screen.on('display-added', onDisplayChange);
  screen.on('display-removed', onDisplayChange);

  function dispose() {
    screen.removeListener('display-metrics-changed', onDisplayChange);
    screen.removeListener('display-added', onDisplayChange);
    screen.removeListener('display-removed', onDisplayChange);
    clearTimeout(hitTimer);
    close();
  }

  return {
    open,
    close,
    isOpen,
    setCards,
    isCardsOpen: () => cardsOpen,
    sync,
    refresh,
    notifyEvent,
    setInteractive,
    setTyping,
    getLayout,
    getSummoned,
    markSummoned,
    savePosition,
    resetLayout,
    displayInfo,
    send,
    getVisible: isOpen,
    dispose,
  };
}

module.exports = { createTeamLayer };
