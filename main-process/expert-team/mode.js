'use strict';

/**
 * 单宠 / 桌宠团 模式切换
 *
 * pet.mode 持久化；单宠与豆姐桌宠互斥显示。
 * team：隐藏单宠，打开单窗口桌宠层（全部豆姐 + 信息卡同层）。
 * pet ：关闭桌宠层，恢复小忆单宠。
 * 单宠显隐用 PetManager 的会话级 show/hide，不写 pet.enabled。
 */

function createMode({
  getSetting, setSetting, getPet, getLayer, onModeChange, log = console,
}) {
  function getMode() {
    return getSetting('pet.mode') === 'team' ? 'team' : 'pet';
  }

  function petAllowed() {
    return getSetting('pet.enabled') !== false;
  }

  function apply(mode) {
    const pet = typeof getPet === 'function' ? getPet() : null;
    const layer = typeof getLayer === 'function' ? getLayer() : null;
    if (mode === 'team') {
      // 不能依赖 isVisible()：启动时窗口尚未 ready-to-show，此时也必须落下会话级隐藏标记，
      // 否则 ready-to-show 的 show() 会把单宠重新显示出来（与桌宠团层叠）。
      if (pet) pet.hide();
      layer?.open();
    } else {
      layer?.close();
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

  /**
   * 启动默认单宠「豆姐」（pet）；桌宠团（team）只在本会话手动开启，不跨重启恢复。
   * 这样上次停留在桌宠团也不会导致下次启动满屏豆姐。
   */
  function init() {
    const result = apply('pet');
    try { setSetting('pet.mode', 'pet'); } catch (e) {
      log.warn?.('[ExpertTeam] 重置 pet.mode 失败:', e && e.message);
    }
    return result;
  }

  return { getMode, setMode, toggle, init };
}

module.exports = { createMode };
