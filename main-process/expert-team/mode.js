'use strict';

/**
 * 单宠 / 桌宠团 模式切换
 *
 * pet.mode 持久化；两窗口互斥显示。
 * 单宠显隐用 PetManager 的会话级 show/hide，不写 pet.enabled。
 */

function createMode({ getSetting, setSetting, getPet, getTeamWindow, onModeChange, log = console }) {
  function getMode() {
    return getSetting('pet.mode') === 'team' ? 'team' : 'pet';
  }

  function petAllowed() {
    return getSetting('pet.enabled') !== false;
  }

  function apply(mode) {
    const pet = typeof getPet === 'function' ? getPet() : null;
    const team = typeof getTeamWindow === 'function' ? getTeamWindow() : null;
    if (mode === 'team') {
      if (pet && pet.isVisible()) pet.hide();
      team?.open();
    } else {
      team?.close();
      if (pet && petAllowed() && !pet.isVisible()) pet.show();
    }
    if (typeof onModeChange === 'function') onModeChange(mode);
    return { ok: true, mode };
  }

  function setMode(next, { persist = true } = {}) {
    const mode = next === 'team' ? 'team' : 'pet';
    if (persist) {
      try { setSetting('pet.mode', mode); } catch (e) {
        log.warn?.('[ExpertTeam] 保存 pet.mode 失败:', e && e.message);
      }
    }
    return apply(mode);
  }

  function toggle() {
    return setMode(getMode() === 'team' ? 'pet' : 'team');
  }

  /** 启动恢复：team 模式直接打开覆盖层并隐藏单宠 */
  function init() {
    return apply(getMode());
  }

  return { getMode, setMode, toggle, init };
}

module.exports = { createMode };
