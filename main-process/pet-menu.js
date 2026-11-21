'use strict';

/**
 * 桌宠右键菜单模板
 *
 * 通过 ctx 注入 PetManager（只调用其公开方法），不持有窗口引用，
 * 与 pet-window.js 解耦，避免窗口管理文件继续膨胀。
 */

const { Notification } = require('electron');
const { ALERT_ITEMS } = require('./pet-config');
const { formatRemaining } = require('./pet-power');
const petCapture = require('./pet-capture');

const SCALE_PRESETS = [0.6, 0.8, 1, 1.2, 1.4, 1.6];

/**
 * 豆包工作连接状态（菜单构建时读取，模块未就绪时静默降级）
 * 原生菜单不支持文字着色，用 🟢 表达连接成功；状态项 enabled:true 避免灰色显示。
 * CLI 任务数独立于桌面端连接态（跨进程任务也计入）。
 */
function doubaoStatusLabel() {
  let cli = 0;
  try { cli = require('./doubao-cli/runner').countRunningFromDisk(); } catch (_) {}
  try {
    const s = require('./doubao/service').getStatus();
    if (s.connected) return `🟢 已连接 · 桌面端 ${s.pending || 0} · CLI ${cli}`;
    if (s.running) return `🟠 需要重启连接${s.lastError ? ` · ${_clip(s.lastError)}` : ''}`;
    if (cli > 0) return `🟢 CLI 运行 ${cli} 个任务`;
    if (s.installed) return '⚪️ 客户端未运行';
    return '⚪️ 未找到客户端';
  } catch (_) {
    return cli > 0 ? `🟢 CLI 运行 ${cli} 个任务` : '⚪️ 未就绪';
  }
}

function _clip(text, max = 32) {
  const out = String(text || '').replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/** Trae 任务监听状态（数据在 main-process/trae/*） */
function traeStatus() {
  try {
    const s = require('./trae/service').getStatus();
    if (s.lastError === 'not-ready') return null;
    return s;
  } catch (_) {
    return null;
  }
}

function traeStatusLabel() {
  const s = traeStatus();
  if (!s) return '⚪️ 未就绪';
  if (!s.enabled) return '⚪️ 已关闭';
  if (s.lastError) return `🟠 监听异常 · ${_clip(s.lastError)}`;
  return `🟢 监听中 · 运行 ${s.pending || 0} 个任务`;
}

/**
 * @param {object} ctx
 * @param {object} ctx.manager PetManager 实例
 * @param {object} ctx.cfg 当前配置
 * @param {boolean} ctx.visible 当前是否可见
 */
function buildMenuTemplate(ctx) {
  const { manager, cfg, visible } = ctx;
  const name = cfg.name;

  const dblClickSubmenu = [
    { label: '新建记事本（默认）', type: 'radio', checked: cfg.doubleClickAction === 'new-note',
      click: () => manager.updateSetting('pet.doubleClickAction', 'new-note') },
    { label: '和 dsh 对话', type: 'radio', checked: cfg.doubleClickAction === 'dsh',
      click: () => manager.updateSetting('pet.doubleClickAction', 'dsh') },
    { label: '打开小忆面板', type: 'radio', checked: cfg.doubleClickAction === 'panel',
      click: () => manager.updateSetting('pet.doubleClickAction', 'panel') },
    { label: '不响应', type: 'radio', checked: cfg.doubleClickAction === 'none',
      click: () => manager.updateSetting('pet.doubleClickAction', 'none') },
  ];

  const alertSubmenu = [
    { label: '开启状态提醒', type: 'checkbox', checked: cfg.alerts.enabled,
      click: (item) => manager.updateSetting('pet.alert.enabled', item.checked) },
    { type: 'separator' },
    ...ALERT_ITEMS.map((it) => ({
      label: it.label,
      type: 'checkbox',
      checked: cfg.alerts[it.key] !== false,
      click: (item) => manager.updateSetting(`pet.alert.${it.key}`, item.checked),
    })),
  ];

  const sizeSubmenu = SCALE_PRESETS.map((s) => ({
    label: `${Math.round(s * 100)}%`,
    type: 'radio',
    checked: Math.abs(cfg.scale - s) < 0.01,
    click: () => manager.updateSetting('pet.scale', s),
  }));

  const avatars = Array.isArray(cfg.avatars) ? cfg.avatars : require('./pet-avatar').AVATARS;
  const avatarSubmenu = avatars.map((a) => ({
    label: a.name,
    type: 'radio',
    checked: cfg.avatar === a.id,
    click: () => manager.updateSetting('pet.avatar', a.id),
  }));

  const powerStatus = manager.powerStatus();
  const powerSubmenu = [
    { label: '30 分钟后睡眠', click: () => manager.scheduleSleep(30) },
    { label: '1 小时后睡眠', click: () => manager.scheduleSleep(60) },
    { label: '2 小时后睡眠', click: () => manager.scheduleSleep(120) },
    { type: 'separator' },
    {
      label: powerStatus.active ? `取消定时（剩余 ${formatRemaining(powerStatus.remainingMs)}）` : '取消定时',
      enabled: !!powerStatus.active,
      click: () => manager.cancelSleep(),
    },
  ];

  // 快捷操作：面板 / 豆包任务 / 文件检索 / 关闭所有文件夹窗口 / 整理今日网址
  const quickActions = [
    { label: '关闭所有文件夹窗口', click: () => manager.closeFolderWindows() },
    { label: '文件检索…', click: () => manager.openPanel('search') },
    { label: '打开小忆面板…', click: () => manager.openPanel('chat') },
    { label: '豆包任务…', click: () => manager.openPanel('doubao') },
    { type: 'separator' },
    {
      label: '整理今日网址 → 记事本',
      // 业务在 url-digest.js，依赖由装配层 init() 注入；未就绪时静默失败
      click: () => { try { require('./url-digest').digestToday().catch(() => {}); } catch (_) {} },
    },
    { type: 'separator' },
    {
      // 复用 macOS 系统 screencapture：交互式选区，按系统「截屏」设置保存/复制
      label: '截图（选择区域）',
      click: () => { petCapture.takeScreenshot(); },
    },
    {
      label: petCapture.isRecording() ? '停止录屏' : '录屏（选择区域）',
      click: () => {
        if (petCapture.isRecording()) petCapture.stopRecording();
        else petCapture.startRecording();
      },
    },
    {
      label: '豆包工作',
      submenu: [
        { label: `状态：${doubaoStatusLabel()}`, enabled: true },
        {
          label: '连接（需要时重启）',
          // 业务在 doubao/service.js；重启前会在 service 内弹窗确认
          click: () => { try { require('./doubao/service').requestConnect().catch(() => {}); } catch (_) {} },
        },
        {
          label: '立即整理任务 → 记事本',
          click: () => { try { require('./doubao/service').digestNow().catch(() => {}); } catch (_) {} },
        },
        {
          label: '产物归档到飞书云盘',
          type: 'checkbox',
          checked: (() => {
            try { return !!require('./doubao/service').getStatus().archiveEnabled; } catch (_) { return true; }
          })(),
          click: (item) => manager.updateSetting('pet.doubao.feishuArchive', item.checked),
        },
        {
          label: '断开轮询',
          click: () => { try { require('./doubao/service').disconnect(); } catch (_) {} },
        },
      ],
    },
    {
      label: 'Trae 任务',
      submenu: [
        { label: `状态：${traeStatusLabel()}`, enabled: true },
        {
          label: '监听 Trae 任务',
          type: 'checkbox',
          checked: !!traeStatus() && traeStatus().enabled,
          // 业务在 main-process/trae/service.js（只读 rollout，不写记事本）
          click: (item) => { try { require('./trae/service').setEnabled(item.checked); } catch (_) {} },
        },
      ],
    },
  ];

  return [
    { label: visible ? `隐藏${name}` : `显示${name}`, click: () => manager.toggle() },
    { label: '展开 / 收起桌宠团', click: () => manager.toggleTeam() },
    { label: '窗口置顶', type: 'checkbox', checked: cfg.alwaysOnTop !== false,
      click: (item) => manager.updateSetting('pet.alwaysOnTop', item.checked) },
    { label: '大小', submenu: sizeSubmenu },
    { label: '切换桌宠', submenu: avatarSubmenu },
    { label: '定时睡眠', submenu: powerSubmenu },
    { type: 'separator' },
    { label: '将当前位置设为初始位置', click: () => manager.setInitialPosition() },
    { label: '恢复默认位置', click: () => manager.resetPosition() },
    { type: 'separator' },
    { label: '双击动作', submenu: dblClickSubmenu },
    { label: '状态提醒', submenu: alertSubmenu },
    { type: 'separator' },
    { label: '快捷操作', submenu: quickActions },
    { type: 'separator' },
    {
      label: `关于${name}`,
      click: () => {
        try {
          new Notification({
            title: name,
            body: '住在 Memora Vault 里的记忆管理员 · 双击快速记事，悬停唤起功能',
          }).show();
        } catch (_) {}
      },
    },
  ];
}

module.exports = { buildMenuTemplate };
