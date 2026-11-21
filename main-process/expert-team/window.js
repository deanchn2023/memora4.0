'use strict';

/**
 * 桌宠团覆盖窗口
 *
 * 全屏透明、默认点击穿透；渲染层命中热区后调用 setInteractive 接管点击。
 * 输入框需要键盘时临时 setFocusable(true)，关闭后恢复为不抢焦点。
 */

const path = require('path');
const { app, BrowserWindow, screen } = require('electron');

function createTeamWindow({ onClose, log = console } = {}) {
  /** @type {BrowserWindow|null} */
  let win = null;
  let interactive = false;
  let typing = false;
  let layoutTimer = null;

  function displayBounds() {
    return screen.getPrimaryDisplay().bounds;
  }

  function position() {
    if (!win || win.isDestroyed()) return;
    const b = displayBounds();
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  }

  function create() {
    if (win && !win.isDestroyed()) return win;
    const b = displayBounds();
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
      skipTaskbar: false,
      focusable: false,
      acceptFirstMouse: true,
      show: false,
      alwaysOnTop: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '..', '..', 'expert-team', 'team-preload.js'),
      },
    });
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (process.platform === 'darwin') {
      try { app.setActivationPolicy('regular'); } catch (_) {}
    }
    win.loadFile(path.join(__dirname, '..', '..', 'expert-team', 'index.html'));
    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      win.setIgnoreMouseEvents(true, { forward: true });
      interactive = false;
      win.showInactive();
      position();
      send('expert-team:window', { open: true });
    });
    win.on('closed', () => {
      win = null;
      if (typeof onClose === 'function') onClose();
    });
    return win;
  }

  function open() {
    create();
    if (!win) return { ok: false };
    if (!win.isVisible()) win.showInactive();
    position();
    return { ok: true };
  }

  function close() {
    if (!win || win.isDestroyed()) return { ok: true };
    const w = win;
    win = null;
    w.destroy();
    return { ok: true };
  }

  function isOpen() {
    return !!(win && !win.isDestroyed() && win.isVisible());
  }

  /** 穿透开关（100ms 去抖，避免渲染层 mousemove 高频切换） */
  function setInteractive(next) {
    const want = !!next || typing;
    if (want === interactive) return;
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      if (want === interactive) return;
      interactive = want;
      try {
        win.setIgnoreMouseEvents(!want, { forward: true });
      } catch (e) {
        log.warn?.('[ExpertTeam] setIgnoreMouseEvents 失败:', e && e.message);
      }
    }, 60);
  }

  /** 快捷输入需要键盘焦点；关闭后立即回到不抢焦点 */
  function setTyping(next) {
    typing = !!next;
    if (!win || win.isDestroyed()) return;
    try { win.setFocusable(typing); } catch (_) {}
    if (typing) {
      win.show();
      win.focus();
      win.webContents.focus();
      setInteractive(true);
    } else {
      interactive = false;
      try { win.setIgnoreMouseEvents(true, { forward: true }); } catch (_) {}
      try { win.blur(); } catch (_) {}
    }
  }

  function send(channel, payload) {
    if (!win || win.isDestroyed()) return false;
    try {
      win.webContents.send(channel, payload);
      return true;
    } catch (_) {
      return false;
    }
  }

  function onDisplayChange() {
    position();
    send('expert-team:window', { open: isOpen() });
  }

  screen.on('display-metrics-changed', onDisplayChange);
  screen.on('display-added', onDisplayChange);
  screen.on('display-removed', onDisplayChange);

  function dispose() {
    screen.removeListener('display-metrics-changed', onDisplayChange);
    screen.removeListener('display-added', onDisplayChange);
    screen.removeListener('display-removed', onDisplayChange);
    close();
  }

  return { open, close, isOpen, setInteractive, setTyping, send, dispose, getWindow: () => win };
}

module.exports = { createTeamWindow };
