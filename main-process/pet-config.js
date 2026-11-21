'use strict';

/**
 * PetConfig —— 桌宠配置的默认值、归一化与读取
 *
 * 纯函数模块：不依赖 Electron、不读写文件；由调用方注入 getSetting。
 */

const { AVATARS, resolveAvatar } = require('./pet-avatar');

const DEFAULT_CONFIG = {
  enabled: true,
  alwaysOnTop: true,
  scale: 1,
  name: '豆姐',
  sleepAfterMin: 3,
  doubleClickAction: 'new-note',
  lookFollow: true,
};

const SCALE_MIN = 0.6;
const SCALE_MAX = 1.6;
const NAME_MAX = 12;
const CHAT_MODES = ['quick', 'deep', 'doubao'];

const DEFAULT_ALERTS = {
  enabled: true,
  taskAdd: true,
  taskDone: true,
  reminder: true,
  autoNote: true,
  pomodoro: true,
  doubaoTaskDone: true,
  traeTaskDone: true,
};

const ALERT_ITEMS = [
  { key: 'taskAdd', label: '新待办提醒' },
  { key: 'taskDone', label: '待办完成庆祝' },
  { key: 'reminder', label: '日历/到期提醒' },
  { key: 'autoNote', label: '记事本自动记录' },
  { key: 'pomodoro', label: '番茄钟完成' },
  { key: 'doubaoTaskDone', label: '豆包任务完成提醒' },
  { key: 'traeTaskDone', label: 'Trae 任务完成提醒' },
];

/** 名称：去空白、截断；空值回落默认名（默认名跟随形象） */
function normalizeName(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text.slice(0, NAME_MAX) : (fallback || DEFAULT_CONFIG.name);
}

/** 缩放：限制在 0.6 ~ 1.6，非法值回落 1 */
function normalizeScale(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_CONFIG.scale;
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, num));
}

/** 位置：只接受有限的 x/y，其余视为未设置 */
function normalizePosition(value) {
  if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) return null;
  return { x: Math.round(value.x), y: Math.round(value.y) };
}

/** 对话默认类型：快速问答 / 深度执行 / 豆包工作，非法值回落快速问答 */
function normalizeChatMode(value) {
  return CHAT_MODES.includes(value) ? value : 'quick';
}

/** 合并默认值后的完整配置（渲染层与菜单共用） */
function readConfig(getSetting) {
  const get = typeof getSetting === 'function' ? getSetting : () => undefined;
  const alerts = {};
  for (const key of Object.keys(DEFAULT_ALERTS)) {
    alerts[key] = get(`pet.alert.${key}`) !== false;
  }
  const avatar = resolveAvatar(get('pet.avatar'));
  return {
    enabled: get('pet.enabled') !== false,
    alwaysOnTop: get('pet.alwaysOnTop') !== false,
    scale: normalizeScale(get('pet.scale')),
    name: normalizeName(get('pet.name'), avatar.name),
    avatar: avatar.id,
    avatarDir: avatar.dir,
    avatars: AVATARS.map(({ id, name, dir }) => ({ id, name, dir })),
    sleepAfterMin: Number(get('pet.sleepAfterMin')) || DEFAULT_CONFIG.sleepAfterMin,
    doubleClickAction: get('pet.doubleClickAction') || DEFAULT_CONFIG.doubleClickAction,
    lookFollow: get('pet.lookFollow') !== false,
    chatDefaultMode: normalizeChatMode(get('pet.chat.defaultMode')),
    position: normalizePosition(get('pet.position')),
    initialPosition: normalizePosition(get('pet.initialPosition')),
    alerts,
  };
}

module.exports = {
  DEFAULT_CONFIG,
  DEFAULT_ALERTS,
  ALERT_ITEMS,
  SCALE_MIN,
  SCALE_MAX,
  NAME_MAX,
  normalizeName,
  normalizeScale,
  normalizePosition,
  readConfig,
};
