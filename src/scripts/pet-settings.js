'use strict';

/**
 * 设置页「桌面宠物」配置绑定
 *
 * 独立模块，避免继续向 2 万行的 app.js 追加代码。
 * 入口：window.initPetSettings()（由 app.js 在设置页初始化时调用一次）
 */

(function () {
  const api = () => window.electronAPI || {};
  const $ = (id) => document.getElementById(id);

  const FALLBACK = {
    'settings.pet.avatar': '桌宠形象',
    'settings.pet.avatarDesc': '选择桌面上的陪伴形象，默认「豆姐」，切换后立即生效',
    'settings.pet.name': '桌宠名称',
    'settings.pet.nameDesc': '显示在托盘、右键菜单与系统通知中',
    'settings.pet.scale': '桌宠大小',
    'settings.pet.scaleDesc': '60% ~ 160%，调整后立即生效',
    'settings.pet.lookFollow': '眼神跟随',
    'settings.pet.lookFollowDesc': '鼠标靠近时桌宠会看向你，离开后回到正视',
    'settings.pet.mode': '桌宠模式',
    'settings.pet.modeDesc': '单宠陪伴；桌宠团由助理每天挑选 8 位技能豆姐上桌，其余可点名呼唤',
    'settings.pet.modeSingle': '单宠',
    'settings.pet.modeTeam': '桌宠团',
    'settings.pet.position': '初始位置',
    'settings.pet.positionDesc': '拖动桌宠到想要的位置后，点击「使用当前位置」保存',
    'settings.pet.useCurrent': '使用当前位置',
    'settings.pet.resetPosition': '恢复默认',
    'settings.pet.positionValue': '当前位置：{x}, {y}',
    'settings.pet.positionUnset': '尚未保存初始位置',
  };

  function t(key, params) {
    let text = FALLBACK[key] || key;
    try {
      const i18n = window.i18n;
      if (i18n && typeof i18n.t === 'function') {
        const translated = i18n.t(key);
        if (translated && translated !== key) text = translated;
      }
    } catch (_) {}
    if (params && typeof params === 'object') {
      text = String(text).replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? String(params[k]) : m));
    }
    return text;
  }

  function toast(message, type) {
    const app = window.App;
    const fn = app && (app._showToast || app.showToast);
    if (typeof fn === 'function') {
      try { return fn.call(app, message, type || 'success'); } catch (_) {}
    }
    return undefined;
  }

  let avatarList = [];

  function avatarLabel(avatar) {
    const key = `settings.pet.avatar.${avatar.id}`;
    const label = t(key);
    return label === key ? (avatar.name || avatar.id) : label;
  }

  /** 形象选项以主进程目录为准；语言切换时强制重建以刷新名称 */
  function renderAvatarOptions(list, force) {
    if (Array.isArray(list)) avatarList = list;
    const select = $('petAvatarSelect');
    if (!select || !avatarList.length) return;
    const signature = avatarList.map((a) => a.id).join(',');
    if (!force && select.dataset.avatarOptions === signature) return;
    const previous = select.value;
    select.innerHTML = '';
    for (const avatar of avatarList) {
      const option = document.createElement('option');
      option.value = avatar.id;
      option.textContent = avatarLabel(avatar);
      select.appendChild(option);
    }
    select.dataset.avatarOptions = signature;
    if (previous && avatarList.some((a) => a.id === previous)) select.value = previous;
  }

  function applyI18n() {
    const pairs = [
      ['petAvatarTitle', 'settings.pet.avatar'],
      ['petAvatarDesc', 'settings.pet.avatarDesc'],
      ['petNameTitle', 'settings.pet.name'],
      ['petNameDesc', 'settings.pet.nameDesc'],
      ['petScaleTitle', 'settings.pet.scale'],
      ['petScaleDesc', 'settings.pet.scaleDesc'],
      ['petLookTitle', 'settings.pet.lookFollow'],
      ['petLookDesc', 'settings.pet.lookFollowDesc'],
      ['petModeTitle', 'settings.pet.mode'],
      ['petModeDesc', 'settings.pet.modeDesc'],
      ['petModeSingle', 'settings.pet.modeSingle'],
      ['petModeTeam', 'settings.pet.modeTeam'],
      ['petPosTitle', 'settings.pet.position'],
      ['petPosDesc', 'settings.pet.positionDesc'],
      ['petSetInitialPos', 'settings.pet.useCurrent'],
      ['petResetPos', 'settings.pet.resetPosition'],
    ];
    for (const [id, key] of pairs) {
      const el = $(id);
      if (el) el.textContent = t(key);
    }
    renderAvatarOptions(null, true);
  }

  async function refreshPosition() {
    const el = $('petPosText');
    if (!el) return;
    try {
      const getPosition = api().petGetPosition;
      const pos = typeof getPosition === 'function' ? await getPosition() : null;
      el.textContent = pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)
        ? t('settings.pet.positionValue', { x: pos.x, y: pos.y })
        : t('settings.pet.positionUnset');
    } catch (_) {
      el.textContent = '';
    }
  }

  async function refresh() {
    try {
      const getConfig = api().petGetConfig;
      const cfg = typeof getConfig === 'function' ? await getConfig() : null;
      if (cfg) {
        const toggle = $('petEnabledToggle');
        if (toggle && document.activeElement !== toggle) toggle.checked = cfg.enabled !== false;
        renderAvatarOptions(cfg.avatars);
        const avatarSelect = $('petAvatarSelect');
        if (avatarSelect && document.activeElement !== avatarSelect) {
          avatarSelect.value = cfg.avatar || 'doujie';
        }
        const nameInput = $('petNameInput');
        if (nameInput && document.activeElement !== nameInput) nameInput.value = cfg.name || '';
        const range = $('petScaleRange');
        if (range && document.activeElement !== range) range.value = String(cfg.scale || 1);
        const valueEl = $('petScaleValue');
        if (valueEl) valueEl.textContent = `${Math.round((Number(cfg.scale) || 1) * 100)}%`;
        const lookToggle = $('petLookToggle');
        if (lookToggle && document.activeElement !== lookToggle) lookToggle.checked = cfg.lookFollow !== false;
      }
    } catch (_) {}
    refreshPosition();
    refreshMode();
  }

  let petMode = 'pet';

  function updateModeButtons() {
    const single = $('petModeSingle');
    const team = $('petModeTeam');
    if (single) single.classList.toggle('active', petMode !== 'team');
    if (team) team.classList.toggle('active', petMode === 'team');
  }

  async function refreshMode() {
    try {
      const getState = api().expertTeamGetState;
      const state = typeof getState === 'function' ? await getState() : null;
      petMode = state && state.mode === 'team' ? 'team' : 'pet';
    } catch (_) {
      petMode = 'pet';
    }
    updateModeButtons();
  }

  function bindMode() {
    const single = $('petModeSingle');
    const team = $('petModeTeam');
    if (!single || !team || single.dataset.petModeBound) return;
    single.dataset.petModeBound = '1';
    const apply = async (mode) => {
      if (mode === petMode) return;
      try {
        const setMode = api().expertTeamSetMode;
        if (typeof setMode !== 'function') {
          toast('桌宠团服务未就绪，请稍后再试', 'error');
          return;
        }
        const res = await setMode(mode);
        petMode = res && res.mode === 'team' ? 'team' : 'pet';
        updateModeButtons();
        toast(petMode === 'team'
          ? '已开启桌宠团，助理正在安排今天的 8 位豆姐'
          : '已切回单宠模式');
      } catch (e) {
        toast('切换模式失败：' + (e && e.message ? e.message : e), 'error');
        refreshMode();
      }
    };
    single.addEventListener('click', () => apply('pet'));
    team.addEventListener('click', () => apply('team'));
    updateModeButtons();
  }

  function bindToggle() {
    const toggle = $('petEnabledToggle');
    if (!toggle || toggle.dataset.petBound) return;
    toggle.dataset.petBound = '1';
    toggle.addEventListener('change', async () => {
      const want = toggle.checked;
      try {
        if (typeof api().petSetEnabled !== 'function') {
          toggle.checked = !want;
          toast('桌宠服务未就绪，请稍后再试', 'error');
          return;
        }
        const cfg = await api().petSetEnabled(want);
        if (cfg && typeof cfg.enabled === 'boolean') toggle.checked = cfg.enabled;
        const name = (cfg && cfg.name) || t('settings.pet.name');
        toast(cfg && cfg.enabled
          ? `${name}已显示`
          : `${name}已隐藏，可随时在此或菜单栏托盘重新调出`);
      } catch (e) {
        toggle.checked = !want;
        toast('操作失败：' + (e && e.message ? e.message : e), 'error');
      }
    });
  }

  function bindName() {
    const input = $('petNameInput');
    if (!input || input.dataset.petBound) return;
    input.dataset.petBound = '1';
    const save = async () => {
      try {
        if (typeof api().petSetOption !== 'function') return;
        const cfg = await api().petSetOption('pet.name', input.value);
        if (cfg && cfg.name) input.value = cfg.name;
        toast(cfg ? `桌宠名称已改为「${cfg.name}」` : '桌宠名称已更新');
      } catch (e) {
        toast('保存名称失败：' + (e && e.message ? e.message : e), 'error');
      }
    };
    input.addEventListener('change', save);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
    });
  }

  function bindAvatar() {
    const select = $('petAvatarSelect');
    if (!select || select.dataset.petBound) return;
    select.dataset.petBound = '1';
    select.addEventListener('change', async () => {
      const id = select.value;
      const avatar = avatarList.find((a) => a.id === id) || { id, name: id };
      try {
        if (typeof api().petSetOption !== 'function') return;
        await api().petSetOption('pet.avatar', id);
        toast(`桌宠形象已切换为「${avatarLabel(avatar)}」`);
      } catch (e) {
        toast('切换形象失败：' + (e && e.message ? e.message : e), 'error');
        refresh();
      }
    });
  }

  function bindScale() {
    const range = $('petScaleRange');
    if (!range || range.dataset.petBound) return;
    range.dataset.petBound = '1';
    let timer = null;
    const publish = () => {
      const scale = Math.round((Number(range.value) || 1) * 10) / 10;
      const valueEl = $('petScaleValue');
      if (valueEl) valueEl.textContent = `${Math.round(scale * 100)}%`;
      try {
        const setOption = api().petSetOption;
        if (typeof setOption === 'function') setOption('pet.scale', scale).catch(() => {});
      } catch (_) {}
    };
    range.addEventListener('input', () => {
      const valueEl = $('petScaleValue');
      if (valueEl) valueEl.textContent = `${Math.round((Number(range.value) || 1) * 100)}%`;
      clearTimeout(timer);
      timer = setTimeout(publish, 260);
    });
    range.addEventListener('change', () => {
      clearTimeout(timer);
      publish();
    });
  }

  function bindLookToggle() {
    const toggle = $('petLookToggle');
    if (!toggle || toggle.dataset.petBound) return;
    toggle.dataset.petBound = '1';
    toggle.addEventListener('change', async () => {
      const want = toggle.checked;
      try {
        if (typeof api().petSetOption !== 'function') return;
        await api().petSetOption('pet.lookFollow', want);
        toast(want ? '已开启眼神跟随' : '已关闭眼神跟随，桌宠将始终正视前方');
      } catch (e) {
        toggle.checked = !want;
        toast('操作失败：' + (e && e.message ? e.message : e), 'error');
      }
    });
  }

  function bindPosition() {
    const setBtn = $('petSetInitialPos');
    if (setBtn && !setBtn.dataset.petBound) {
      setBtn.dataset.petBound = '1';
      setBtn.addEventListener('click', async () => {
        try {
          await api().petSetInitialPosition?.();
          await refreshPosition();
          toast('已将当前位置设为初始位置');
        } catch (e) {
          toast('保存位置失败：' + (e && e.message ? e.message : e), 'error');
        }
      });
    }
    const resetBtn = $('petResetPos');
    if (resetBtn && !resetBtn.dataset.petBound) {
      resetBtn.dataset.petBound = '1';
      resetBtn.addEventListener('click', async () => {
        try {
          await api().petResetPosition?.();
          await refreshPosition();
          toast('已恢复默认位置');
        } catch (e) {
          toast('恢复位置失败：' + (e && e.message ? e.message : e), 'error');
        }
      });
    }
  }

  let initialized = false;

  window.initPetSettings = function initPetSettings() {
    applyI18n();
    if (initialized) {
      refresh();
      return;
    }
    initialized = true;
    bindToggle();
    bindAvatar();
    bindName();
    bindScale();
    bindLookToggle();
    bindPosition();
    bindMode();
    // 托盘/桌宠团关闭时同步设置页按钮态
    try {
      const subscribe = api().expertTeamOnStateChanged;
      if (typeof subscribe === 'function') {
        subscribe((payload) => {
          if (payload && payload.mode) {
            petMode = payload.mode === 'team' ? 'team' : 'pet';
            updateModeButtons();
          }
        });
      }
    } catch (_) {}
    // 语言切换后同步刷新本区块文案（这些节点用 id 绑定，不在全局 data-i18n 扫描范围）
    if (window.i18n && typeof window.i18n.onChange === 'function') {
      window.i18n.onChange(() => applyI18n());
    }
    // 每次打开「外观」页都刷新，保证与托盘/右键菜单状态一致
    const tab = document.querySelector('.settings-tab[data-tab="appearance"]');
    if (tab && !tab.dataset.petBound) {
      tab.dataset.petBound = '1';
      tab.addEventListener('click', refresh);
    }
    refresh();
  };
})();
