'use strict';

/**
 * 小忆渲染层：状态呈现 + 悬停面板 + 单击/双击/拖拽 + 命中区上报
 * 无 Node 能力，全部经 window.petAPI 与主进程通信。
 */
(function () {
  const api = window.petAPI;
  if (!api) return;

  const stage = document.getElementById('stage');
  const catEl = document.getElementById('cat');
  const spriteA = document.getElementById('spriteA');
  const spriteB = document.getElementById('spriteB');
  const sprite = spriteA; // alt/标题等以主图层为准
  const panel = document.getElementById('quickActions');
  const bubble = document.getElementById('bubble');
  const taskChip = document.getElementById('taskChip');
  const zzz = document.getElementById('zzz');
  const catWrap = document.getElementById('catWrap');

  // 指针靠近猫身时放大命中半径：更容易悬停 / 单击 / 右击 / 拖拽
  const NEAR_PAD = 20;

  // 持续态 + 瞬时态全部状态图（drag 复用 idle，不单独出图）
  const STATES = [
    'idle', 'focus', 'thinking', 'sleep', 'notify', 'happy',
    'connecting', 'working', 'speaking', 'asking', 'error', 'subagent',
    // 待确认（等待授权）专用形象，与 asking 语义绑定
    'pending-approval',
  ];
  const EXTRA_SPRITES = {
    'pending-approval': 'assets/pet-pending-approval.png',
  };
  // 形象包：多形象贴图由 avatar-pack.js 解析，缺失时自动回退内置默认形象
  const LOOK_DIRS = ['front', 'up', 'down', 'left', 'right'];
  const pack = window.PetAvatarPack
    ? window.PetAvatarPack.create({ states: STATES, looks: LOOK_DIRS })
    : null;
  const spriteFor = (state) => (pack ? pack.stateSrc(state) : (EXTRA_SPRITES[state] || `assets/pet-${state}.png`));
  const lookSrc = (dir) => (pack ? pack.lookSrc(dir) : `assets/pet-look-${dir}.png`);
  const grabSrc = () => (pack ? pack.grabSrc() : 'assets/pet-grab.png');
  // 观望只在「空闲态」生效：专注（番茄钟）/思考/执行/说话/睡眠等保留各自图像语义
  const LOOKABLE = new Set(['idle']);

  // 双图层交叉淡入，换图不白闪
  const spriteLayer = window.PetSpriteLayer
    ? window.PetSpriteLayer.create({ layers: [spriteA, spriteB], fallback: spriteFor('idle') })
    : null;

  const config = {
    name: '豆姐',
    scale: 1,
    sleepAfterMin: 3,
    doubleClickAction: 'new-note',
  };

  let snap = { base: 'idle', flash: null };
  let sleeping = false;
  let flashClassTimer = null;

  // ───────── 面板：悬停展开 + 单击钉住 ─────────

  let hovered = false;
  let pinned = false;
  let nearCat = false;   // 指针进入猫身外侧扩展命中环
  let hoverHideTimer = null;
  let lookDir = 'front'; // 主进程下发的观望方向
  let lookNear = false;  // 指针是否在跟随半径内

  function markHover(v) {
    clearTimeout(hoverHideTimer);
    if (v) {
      hovered = true;
    } else {
      // 猫 → 面板之间留 140ms 过桥时间，避免间隙抖动
      hoverHideTimer = setTimeout(() => { hovered = false; renderPanel(); }, 140);
    }
    renderPanel();
  }

  function renderPanel() {
    const shouldShow = hovered || pinned || nearCat;
    const visible = !panel.hidden;
    if (shouldShow && !visible) {
      panel.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.add('show')));
    } else if (!shouldShow && visible) {
      panel.classList.remove('show');
      const onEnd = () => {
        panel.hidden = true;
        panel.removeEventListener('transitionend', onEnd);
        syncExpand();
      };
      panel.addEventListener('transitionend', onEnd);
      setTimeout(onEnd, 180); // 兜底
    }
    bubble.classList.toggle('near', !shouldShow);
    syncExpand();
  }

  // ───────── 待办 chip：可点气泡（8 秒自动消失，拖拽时立即收起） ─────────

  let chipTaskId = null;
  let chipTaskType = null;
  let chipTimer = null;

  function hideTaskChip() {
    clearTimeout(chipTimer);
    chipTimer = null;
    chipTaskId = null;
    chipTaskType = null;
    taskChip.classList.add('hidden');
    taskChip.classList.remove('show');
    syncExpand();
  }

  function showTaskChip(payload) {
    if (!payload || !payload.text) return;
    clearTimeout(chipTimer);
    chipTaskId = payload.taskId || null;
    chipTaskType = payload.type || null;
    taskChip.textContent = String(payload.text).slice(0, 24);
    taskChip.classList.remove('hidden');
    requestAnimationFrame(() => taskChip.classList.add('show'));
    // 芯片位于猫身上方：仅在有浮层内容时临时扩高窗口，其余时间窗口只贴猫身
    syncExpand();
    chipTimer = setTimeout(hideTaskChip, 8000);
  }

  taskChip.addEventListener('click', (e) => {
    e.stopPropagation();
    const taskId = chipTaskId;
    const taskType = chipTaskType;
    hideTaskChip();
    if (!taskId) return;
    if (taskType === 'doubao') api.doubaoOpenTask({ sessionId: taskId });
    else if (taskType === 'doubao-cli') api.openPanel({ tab: 'doubao' });
    else api.chipAction({ taskId });
  });

  catEl.addEventListener('mouseenter', () => { wake(); if (!drag.active && !drag.moved) markHover(true); });
  catEl.addEventListener('mouseleave', () => { if (!drag.active && !drag.moved) markHover(false); });
  panel.addEventListener('mouseenter', () => markHover(true));
  panel.addEventListener('mouseleave', () => markHover(false));

  panel.querySelectorAll('.qa-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = btn.dataset.action;
      pinned = false;
      renderPanel();
      api.action(action);
    });
  });

  // ───────── 单击（钉住面板）/ 双击（配置动作），220ms 判定 ─────────

  let clickTimer = null;
  catEl.addEventListener('click', () => {
    if (drag.suppressClick) { drag.suppressClick = false; return; }
    wake();
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; return; } // 第二次点击交给 dblclick
    clickTimer = setTimeout(() => {
      clickTimer = null;
      pinned = !pinned;
      renderPanel();
    }, 220);
  });
  catEl.addEventListener('dblclick', () => {
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
    pinned = false;
    renderPanel();
    if (config.doubleClickAction && config.doubleClickAction !== 'none') {
      api.action(config.doubleClickAction);
    }
  });

  catEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    api.showMenu();
  });

  // ───────── 拖拽（自实现，与动态点击穿透兼容） ─────────

  const drag = {
    active: false,
    moved: false,
    suppressClick: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastTs: 0,
  };

  catEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    drag.active = true;
    drag.moved = false;
    drag.startX = e.screenX;
    drag.startY = e.screenY;
    drag.lastX = e.screenX;
    drag.lastTs = performance.now();
  });

  // 拖拽收尾：mouseup（窗内）、mousemove 中 buttons===0（窗外松开后回流的 forward 事件）、
  // 窗口失焦 / 页面隐藏（切到其他 App）均兜底，杜绝拖拽态卡死
  function endDrag() {
    if (!drag.active) return;
    drag.active = false;
    const wasGrab = drag.moved;
    if (wasGrab) {
      api.dragEnd();
      drag.suppressClick = true; // 拖拽产生的 click 不触发单击逻辑
      setTimeout(() => { drag.suppressClick = false; }, 0);
    }
    drag.moved = false;
    if (wasGrab) exitGrab();
  }

  window.addEventListener('mousemove', (e) => {
    updatePointerFocus(e.clientX, e.clientY);
    if (!drag.active) return;
    // 窗外松开：forward 回流的 mousemove 带 buttons=0
    if (e.buttons === 0) { endDrag(); return; }
    if (!drag.moved) {
      if (Math.abs(e.screenX - drag.startX) < 4 && Math.abs(e.screenY - drag.startY) < 4) return;
      drag.moved = true;
      pinned = false;
      hovered = false;
      hideTaskChip(); // 拖拽与 chip 互斥
      renderPanel();
      enterGrab();
      api.dragStart({ x: drag.startX, y: drag.startY });
    }
    api.dragMove({ x: e.screenX, y: e.screenY });
    if (drag.moved) trackGrabSwing(e.screenX);
  });

  window.addEventListener('mouseup', endDrag);
  window.addEventListener('blur', endDrag);
  document.addEventListener('visibilitychange', () => { if (document.hidden) endDrag(); });

  // 鼠标离开整个窗口：仅重置指针反馈（窗口本身不切换穿透态）
  document.addEventListener('mouseleave', () => {
    resetPointerFocus();
  });

  // ───────── 抓取表现（被提起：贴图 + 抬升 + 摆动 + 落地回弹）─────────

  const grabVx = []; // 最近 4 次水平速度（px/ms）
  let grabSettleTimer = null;
  let dropTimer = null;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function enterGrab() {
    grabVx.length = 0;
    catEl.classList.add('dragging');
    stage.dataset.drop = '0';
    stage.dataset.grab = '1';
    catWrap.style.setProperty('--grab-lift', '-3px');
    applySprite();
  }

  function exitGrab() {
    catEl.classList.remove('dragging');
    catWrap.style.setProperty('--grab-angle', '0deg');
    catWrap.style.setProperty('--grab-lift', '0px');
    clearTimeout(grabSettleTimer);
    stage.dataset.grab = '0';
    stage.dataset.drop = '1';
    applySprite();
    clearTimeout(dropTimer);
    dropTimer = setTimeout(() => { stage.dataset.drop = '0'; }, 330);
  }

  /** 拖动时按水平速度算摆动角：越快越倾斜，停下 400ms 回正 */
  function trackGrabSwing(x) {
    if (reduceMotion.matches) return; // 减少动态偏好：不摆动
    const ts = performance.now();
    const dt = Math.max(8, ts - drag.lastTs);
    grabVx.push((x - drag.lastX) / dt);
    if (grabVx.length > 4) grabVx.shift();
    drag.lastX = x;
    drag.lastTs = ts;
    const avg = grabVx.reduce((sum, v) => sum + v, 0) / grabVx.length;
    const angle = Math.max(-12, Math.min(12, avg * 30));
    catWrap.style.setProperty('--grab-angle', `${angle.toFixed(2)}deg`);
    clearTimeout(grabSettleTimer);
    grabSettleTimer = setTimeout(() => {
      catWrap.style.setProperty('--grab-angle', '0deg');
    }, 400);
  }

  // ───────── 窗口展开层（面板 / 气泡 / 待办 chip）─────────

  let expandState = null;

  /**
   * 有任一浮层需要猫身上方空间时，通知主进程把窗口向上扩高；
   * 全部收起后窗口回到只贴猫身的收起态（始终可交互，不做穿透切换）。
   */
  function syncExpand() {
    const need = !panel.hidden
      || !bubble.classList.contains('hidden')
      || !taskChip.classList.contains('hidden');
    if (need === expandState) return;
    expandState = need;
    api.setExpanded(need);
  }

  function paddedRectContains(el, x, y, pad) {
    const r = el.getBoundingClientRect();
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  }

  /**
   * 指针靠近时的「转身」反馈：
   * 指针在猫身哪一侧，身体就朝那边倾斜/靠近一点，并轻微放大，
   * 既像「猫脸转过来看你」，也让猫身更容易点中。
   */
  function updatePointerFocus(x, y) {
    const near = paddedRectContains(catEl, x, y, NEAR_PAD);
    if (near !== nearCat) {
      nearCat = near;
      if (near) wake();
      renderPanel();
      applySprite();
    }
    if (drag.active) return;
    if (!near) { resetPointerFocus(); return; }
    const r = catEl.getBoundingClientRect();
    const half = Math.max(1, r.width / 2);
    const dx = Math.max(-1, Math.min(1, (x - (r.left + half)) / half));
    catWrap.style.setProperty('--pet-tilt', `${(dx * 5).toFixed(2)}deg`);
    catWrap.style.setProperty('--pet-shift', `${(dx * 3).toFixed(1)}px`);
    catWrap.style.setProperty('--cat-hover-scale', '1.04');
  }

  function resetPointerFocus() {
    if (nearCat) { nearCat = false; renderPanel(); applySprite(); }
    catWrap.style.setProperty('--pet-tilt', '0deg');
    catWrap.style.setProperty('--pet-shift', '0px');
    catWrap.style.setProperty('--cat-hover-scale', '1');
  }

  // ───────── 状态渲染 ─────────

  function currentSpriteState() {
    // 待确认（等待授权）必须使用专用形象，且不被 happy/notify 瞬时态抢占
    if (snap.base === 'asking') return 'pending-approval';
    if (snap.flash) return snap.flash.type; // 'notify' | 'happy'
    if (sleeping) return 'sleep';
    if (snap.base === 'drag') return 'idle';
    return STATES.includes(snap.base) ? snap.base : 'idle'; // 其余持续态直接映射同名图
  }

  /**
   * 当前应显示的贴图：抓取 > 瞬时/持续态 > 悬停正视 > 观望 > 基准
   * 观望只在空闲态且指针进入跟随半径时接管；指针远离时回到 idle 基准图。
   */
  function targetSprite(state) {
    if (drag.active && drag.moved) return grabSrc();
    if (!LOOKABLE.has(state)) return spriteFor(state);
    if (nearCat) return lookSrc('front'); // 指针压在身上：正视用户，更容易点中
    if (lookNear) return lookSrc(lookDir);
    return spriteFor(state);
  }

  function applySprite() {
    const state = currentSpriteState();
    const grabbing = drag.active && drag.moved;
    const lookActive = !grabbing && LOOKABLE.has(state) && (nearCat || lookNear);
    stage.dataset.look = lookActive ? '1' : '0';
    if (spriteLayer) spriteLayer.set(targetSprite(state));
  }

  function renderState() {
    const state = currentSpriteState();
    stage.dataset.state = sleeping ? 'sleep' : (snap.base || 'idle');
    applySprite();
    zzz.classList.toggle('hidden', state !== 'sleep');

    // 待确认（等待授权）时不叠加成功/提醒类瞬时表现，避免「成功的形象」压过待确认
    const flash = snap.base === 'asking' ? null : snap.flash;
    if (flash) {
      const cls = flash.type === 'happy' ? 'flash-happy' : 'flash-notify';
      stage.classList.remove('flash-notify', 'flash-happy');
      void stage.offsetWidth; // 重新触发一次性动画
      stage.classList.add(cls);
      clearTimeout(flashClassTimer);
      flashClassTimer = setTimeout(() => stage.classList.remove('flash-notify', 'flash-happy'), 650);
      showBubble(flash.bubble);
    } else {
      hideBubble();
    }
  }

  function showBubble(text) {
    if (!text) { hideBubble(); return; }
    bubble.textContent = text;
    bubble.classList.remove('hidden');
    requestAnimationFrame(() => bubble.classList.add('show'));
    renderPanel(); // 刷新 near 定位
  }

  function hideBubble() {
    bubble.classList.remove('show');
    bubble.classList.add('hidden');
    syncExpand();
  }

  // idle 无任务时保持安静呼吸，不再附加眨眼/翻转等动作

  // ───────── 本地睡眠（空闲计时，不读业务） ─────────

  let sleepTimer = null;
  function armSleep() {
    clearTimeout(sleepTimer);
    const minutes = Math.max(0.5, Number(config.sleepAfterMin) || 3);
    sleepTimer = setTimeout(() => {
      if (snap.base === 'idle' && !snap.flash) {
        sleeping = true;
        renderState();
      } else {
        armSleep();
      }
    }, minutes * 60 * 1000);
  }

  function wake() {
    const wasSleeping = sleeping;
    sleeping = false;
    if (wasSleeping) renderState();
    armSleep();
  }

  // ───────── 主进程订阅 ─────────

  api.onTaskChip((payload) => showTaskChip(payload));

  // 眼神跟随：主进程按光标方向下发（仅方向/靠近状态变化时才推送）
  api.onLook((payload) => {
    if (!payload) return;
    const dir = LOOK_DIRS.includes(payload.dir) ? payload.dir : 'front';
    const near = !!payload.near;
    if (dir === lookDir && near === lookNear) return;
    lookDir = dir;
    lookNear = near;
    applySprite();
  });

  api.onState((next) => {
    snap = next || { base: 'idle', flash: null };
    // 专注/思考/瞬时事件到来时自动唤醒
    if (sleeping && (snap.base !== 'idle' || snap.flash)) wake();
    renderState();
    if (snap.flash) { wake(); } else { armSleep(); }
  });

  // 配置应用：名称用于标题/无障碍文案，缩放作用于整个舞台（窗口同步 resize）
  function applyConfig(cfg) {
    Object.assign(config, cfg || {});
    stage.style.setProperty('--pet-scale', String(config.scale ?? 1));
    const name = String(config.name || '').trim() || '豆姐';
    if (document.title !== name) document.title = name;
    if (sprite.alt !== name) sprite.alt = name;
    // 形象切换：重新探测贴图目录，完成后按新贴图重绘当前状态
    if (pack) pack.setAvatar(config.avatarDir, () => renderState());
  }

  api.onConfig((cfg) => {
    applyConfig(cfg);
    renderState();
    renderPanel();
  });

  api.getConfig().then((cfg) => {
    applyConfig(cfg);
    armSleep();
    renderPanel();
  });

  // 初始：无浮层 → 窗口保持贴合猫身的收起态；贴图先落到正视
  syncExpand();
  applySprite();
})();
