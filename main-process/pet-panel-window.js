'use strict';

/**
 * 小忆面板窗口（独立可聚焦窗口）
 *
 * 为什么独立：宠物窗口 focusable:false + 鼠标穿透，无法承载输入框；
 * 面板负责对话 / 文件检索 / 豆包三个 Tab，宠物窗口只做入口与状态显示。
 */

const path = require('path');
const { BrowserWindow, screen, shell, app } = require('electron');

const DEFAULT_WIDTH = 440;
const DEFAULT_HEIGHT = 600;
const MIN_WIDTH = 380;
const MIN_HEIGHT = 460;

let allowDestroy = false;
app.on('before-quit', () => { allowDestroy = true; });

function clamp(v, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, v));
}

function createPetPanelWindow(deps) {
  const { getSetting, setSetting, getPetAnchor, getMainWindow } = deps || {};
  /** @type {BrowserWindow|null} */
  let win = null;
  let pendingSeed = null;
  let saveTimer = null;

  function readBounds() {
    const saved = getSetting ? getSetting('pet.panel.bounds') : null;
    if (!saved || typeof saved !== 'object') return null;
    const width = Number(saved.width) || DEFAULT_WIDTH;
    const height = Number(saved.height) || DEFAULT_HEIGHT;
    return {
      x: Number.isFinite(Number(saved.x)) ? Number(saved.x) : null,
      y: Number.isFinite(Number(saved.y)) ? Number(saved.y) : null,
      width,
      height,
    };
  }

  function defaultBounds() {
    const width = DEFAULT_WIDTH;
    const height = DEFAULT_HEIGHT;
    const cursorDisplay = screen.getPrimaryDisplay();
    const area = cursorDisplay.workArea;
    const anchor = typeof getPetAnchor === 'function' ? getPetAnchor() : null;
    let x = Math.round((area.width - width) / 2) + area.x;
    let y = Math.round((area.height - height) / 2) + area.y;
    if (anchor && Number.isFinite(anchor.x)) {
      x = Math.round(anchor.x + (anchor.width || 0) + 24);
      y = Math.round(anchor.y + ((anchor.height || 0) - height) / 2);
    }
    const display = screen.getDisplayNearestPoint({ x, y });
    return {
      x: clamp(x, display.workArea.x + 8, display.workArea.x + display.workArea.width - width - 8),
      y: clamp(y, display.workArea.y + 8, display.workArea.y + display.workArea.height - height - 8),
      width,
      height,
    };
  }

  function persistBounds() {
    if (!win || win.isDestroyed() || !setSetting) return;
    // 最大化时保存还原后的尺寸，避免下次打开只剩最大化大小
    const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    setSetting('pet.panel.bounds', { x: b.x, y: b.y, width: b.width, height: b.height });
  }

  function schedulePersist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistBounds, 400);
    if (saveTimer.unref) saveTimer.unref();
  }

  function create() {
    const saved = readBounds();
    const bounds = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : defaultBounds();
    const alwaysOnTop = !(getSetting && getSetting('pet.panel.alwaysOnTop') === false);

    win = new BrowserWindow({
      width: Math.max(MIN_WIDTH, bounds.width),
      height: Math.max(MIN_HEIGHT, bounds.height),
      x: bounds.x,
      y: bounds.y,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      frame: false,
      resizable: true,
      show: false,
      skipTaskbar: true,
      alwaysOnTop,
      backgroundColor: '#FBFBFB',
      hasShadow: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, '..', 'pet-panel', 'panel-preload.js'),
      },
    });

    if (alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
    win.loadFile(path.join(__dirname, '..', 'pet-panel', 'index.html'));

    // Markdown 里的链接交给系统浏览器打开，禁止在面板内新开窗口/跳转
    const openLink = (url) => { if (/^(https?:|file:)/i.test(url || '')) shell.openExternal(url).catch(() => {}); };
    win.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { e.preventDefault(); openLink(url); });

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      win.showInactive();
      if (pendingSeed) {
        send('panel:seed', pendingSeed);
        pendingSeed = null;
      }
    });
    win.on('moved', schedulePersist);
    win.on('resized', schedulePersist);
    win.on('maximize', notifyState);
    win.on('unmaximize', notifyState);
    // 关闭改为隐藏：保留对话与进行中任务的实时状态，重新打开时原样恢复。
    // 应用退出时 before-quit 已放开，窗口才会真正销毁。
    win.on('close', (e) => {
      persistBounds();
      if (allowDestroy) return;
      e.preventDefault();
      win.hide();
    });
    win.on('closed', () => { win = null; });
    return win;
  }

  /** 最大化状态变化推给渲染层，用于切换按钮图标 */
  function notifyState() {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('panel:window-state', { maximized: win.isMaximized() });
  }

  function send(channel, payload) {
    if (!win || win.isDestroyed()) return;
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', () => {
        if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
      });
      return;
    }
    win.webContents.send(channel, payload);
  }

  /** 打开 / 聚焦面板 */
  function open(tab, seed) {
    const payload = { tab: tab || (getSetting ? getSetting('pet.panel.tab') : 'chat') || 'chat', seed: seed || null };
    if (!win || win.isDestroyed()) {
      pendingSeed = payload;   // create() 的 ready-to-show 负责投递 seed 并显示
      const created = create();
      created.webContents.once('did-finish-load', () => {
        if (win && !win.isDestroyed() && !win.isVisible()) win.showInactive();
      });
      return { ok: true, created: true };
    }
    send('panel:seed', payload);
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.showInactive();
    return { ok: true, created: false };
  }

  function close() {
    if (!win || win.isDestroyed()) return;
    // 隐藏而非销毁：保留对话与进行中任务的实时状态，重新打开时原样恢复
    persistBounds();
    // macOS：关闭 key 窗口时 AppKit 会把同 App 的下一个可聚焦窗口（Memora 主窗口）
    // 提为 key 并顶到前台，形成「关小忆面板 → 主窗口弹出」的联动。
    // 关闭前临时让主窗口不可聚焦、关闭后恢复，AppKit 就不会把它带出来。
    // 仅在主窗口可见且当前未聚焦（即用户不在主窗口上）时生效；用户正在主窗口操作不受影响。
    const mainWin = process.platform === 'darwin' && typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isFocused()) {
      try {
        mainWin.setFocusable(false);
        const timer = setTimeout(() => {
          try { if (!mainWin.isDestroyed()) mainWin.setFocusable(true); } catch (_) {}
        }, 300);
        if (timer.unref) timer.unref();
      } catch (_) {}
    }
    win.hide();
  }

  function minimize() {
    if (!win || win.isDestroyed()) return { ok: false };
    win.minimize();
    return { ok: true };
  }

  /** 最大化 / 还原，返回切换后的状态 */
  function toggleMaximize() {
    if (!win || win.isDestroyed()) return { ok: false, maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { ok: true, maximized: win.isMaximized() };
  }

  function isOpen() {
    return !!(win && !win.isDestroyed());
  }

  function getWindow() {
    return win && !win.isDestroyed() ? win : null;
  }

  function destroy() {
    clearTimeout(saveTimer);
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    pendingSeed = null;
  }

  return { open, close, minimize, toggleMaximize, send, isOpen, getWindow, destroy };
}

module.exports = { createPetPanelWindow };
