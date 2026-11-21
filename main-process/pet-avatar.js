'use strict';

/**
 * PetAvatar —— 桌宠形象目录（单一事实来源）
 *
 * 形象素材放在 pet/assets/<dir>/ 下，文件命名与内置形象一致（pet-<state>.png）；
 * dir 为空表示内置默认目录（pet/assets/ 根目录）。缺失的贴图由渲染层逐张回退，
 * 因此新形象只需按命名放图即可生效，不必一次补齐全部状态。
 *
 * 纯函数模块：不依赖 Electron、不读写文件。
 */

const AVATARS = [
  { id: 'doujie', name: '豆姐', dir: 'doujie', desc: '豆搭子虚拟形象' },
  { id: 'xiaoyi', name: '小忆', dir: '', desc: '戴眼镜的橘猫' },
];

const DEFAULT_AVATAR = 'doujie';

/** 非法/未知形象统一回落到默认形象，保证配置损坏时仍能启动 */
function normalizeAvatar(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return AVATARS.some((a) => a.id === id) ? id : DEFAULT_AVATAR;
}

/** 形象 id → 元数据（永远返回有效项） */
function resolveAvatar(value) {
  return AVATARS.find((a) => a.id === normalizeAvatar(value)) || AVATARS[0];
}

module.exports = { AVATARS, DEFAULT_AVATAR, normalizeAvatar, resolveAvatar };
