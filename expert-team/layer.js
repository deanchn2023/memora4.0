'use strict';

/**
 * 豆姐桌宠层渲染入口
 *
 * 一个渲染进程承载全部豆姐、共用一个气泡与四角信息卡：
 * - 桌宠按角色绝对定位，拖拽只改 DOM 坐标，松手后主进程持久化；
 * - 默认整层点击穿透，仅指针命中 [data-hot]（桌宠 / 气泡 / 卡片）时接管鼠标；
 * - 气泡锚定当前桌宠，打开时申请键盘焦点，关闭后归还。
 */

(function () {
  const api = window.layerApi || {};
  const $ = (id) => document.getElementById(id);

  const petsEl = $('pets');
  const bubbleEl = $('bubble');

  const MARGIN = 14;
  const GAP = 14;
  const PER_ROW = 5;
  const SLOT_W = 168;
  const SLOT_H = 212;

  const state = {
    display: null,
    layout: { pets: {}, summoned: [] },
    roster: [],
  };
  const nodes = new Map();
  const dotTimers = new Map();

  let bubbleRole = null;
  let dragging = null;
  let lastHit = false;
  let toastTimer = null;
  let reloading = false;

  function esc(value) {
    const d = document.createElement('div');
    d.textContent = String(value == null ? '' : value);
    return d.innerHTML;
  }

  function workArea() {
    const d = state.display;
    if (d && d.workArea && d.workArea.width > 0) return d.workArea;
    return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  }

  function toast(text) {
    const el = $('toast');
    if (!el) return;
    el.textContent = text || '';
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  // ───────── 桌宠节点 ─────────

  function createPet(role) {
    const el = document.createElement('div');
    el.className = `pet${role.id === 'director' ? ' boss' : ''}`;
    el.dataset.role = role.id;
    el.dataset.hot = 'pet';
    el.style.setProperty('--role-color', role.color || '#E8C87A');
    el.title = `${role.name} · 单击安排 · 拖动摆放`;
    el.innerHTML = `
      <div class="avatar-wrap">
        <img class="avatar" alt="" draggable="false" src="../pet/assets/doujie-team/${esc(role.id)}.png" />
        <span class="fallback">${esc(role.emoji || '🧭')}</span>
        <span class="dot hidden"></span>
      </div>
      <div class="tag"><span class="p-name"></span><span class="p-count"></span></div>
    `;
    const img = el.querySelector('.avatar');
    img.addEventListener('error', () => {
      img.style.display = 'none';
      el.querySelector('.fallback').classList.add('show');
    });
    updatePet(el, role);
    bindDrag(el);
    return el;
  }

  function updatePet(el, role) {
    const name = el.querySelector('.p-name');
    const count = el.querySelector('.p-count');
    if (name) name.textContent = role.name || '豆姐';
    if (count) count.textContent = role.countToday ? `· ${role.countToday} 次` : '';
  }

  function place(el, x, y) {
    const wa = workArea();
    const w = el.offsetWidth || 150;
    const h = el.offsetHeight || 178;
    const left = Math.max(wa.x, Math.min(Math.round(x), wa.x + wa.width - w));
    const top = Math.max(wa.y, Math.min(Math.round(y), wa.y + wa.height - h));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function defaultSlot(el, index) {
    const wa = workArea();
    const w = el.offsetWidth || 150;
    const h = el.offsetHeight || 178;
    const col = index % PER_ROW;
    const row = Math.floor(index / PER_ROW);
    return {
      x: wa.x + wa.width - MARGIN - w - col * (SLOT_W + GAP),
      y: wa.y + wa.height - MARGIN - h - row * (SLOT_H + GAP),
    };
  }

  function layoutAll() {
    state.roster.forEach((role, index) => {
      const el = nodes.get(role.id);
      if (!el) return;
      const saved = state.layout.pets[role.id];
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        place(el, saved.x, saved.y);
        return;
      }
      const slot = defaultSlot(el, index);
      place(el, slot.x, slot.y);
    });
    positionBubble();
  }

  function applyRoster(payload) {
    if (!payload) return;
    if (payload.display) state.display = payload.display;
    if (payload.layout) state.layout = payload.layout;
    const list = Array.isArray(payload.roster) ? payload.roster : [];
    const ids = new Set(list.map((r) => r.id));

    for (const [id, el] of Array.from(nodes.entries())) {
      if (ids.has(id)) continue;
      el.remove();
      nodes.delete(id);
      if (bubbleRole === id) closeBubble();
    }

    list.forEach((role, index) => {
      let el = nodes.get(role.id);
      if (!el) {
        el = createPet(role);
        nodes.set(role.id, el);
        petsEl.appendChild(el);
        const saved = state.layout.pets[role.id];
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
          place(el, saved.x, saved.y);
        } else {
          const slot = defaultSlot(el, index);
          place(el, slot.x, slot.y);
        }
      }
      updatePet(el, role);
    });

    state.roster = list;
    if (bubbleRole) positionBubble();
  }

  // ───────── 拖拽 / 单击 / 命中 ─────────

  function bindDrag(el) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      dragging = {
        el,
        roleId: el.dataset.role,
        sx: e.clientX,
        sy: e.clientY,
        ox: rect.left,
        oy: rect.top,
        moved: false,
      };
      api.setInteractive(true);
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
    });
    el.addEventListener('pointerup', (e) => {
      if (!dragging || dragging.el !== el) return;
      finishDrag(e);
    });
  }

  function finishDrag(e) {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    d.el.classList.remove('dragging');
    if (d.moved) {
      const rect = d.el.getBoundingClientRect();
      state.layout.pets[d.roleId] = { x: Math.round(rect.left), y: Math.round(rect.top) };
      api.savePosition({ roleId: d.roleId, x: rect.left, y: rect.top });
      positionBubble();
    } else {
      toggleBubble(d.roleId);
    }
    if (e) chase(e);
  }

  window.addEventListener('pointermove', (e) => {
    if (dragging) {
      const dx = e.clientX - dragging.sx;
      const dy = e.clientY - dragging.sy;
      if (!dragging.moved && Math.hypot(dx, dy) < 4) return;
      if (!dragging.moved) {
        dragging.moved = true;
        dragging.el.classList.add('dragging');
      }
      place(dragging.el, dragging.ox + dx, dragging.oy + dy);
      if (bubbleRole === dragging.roleId) positionBubble();
      return;
    }
    chase(e);
  });

  window.addEventListener('pointerup', (e) => {
    if (dragging) finishDrag(e);
  });

  window.addEventListener('pointercancel', () => {
    if (!dragging) return;
    const d = dragging;
    dragging = null;
    d.el.classList.remove('dragging');
    if (d.moved) {
      const rect = d.el.getBoundingClientRect();
      api.savePosition({ roleId: d.roleId, x: rect.left, y: rect.top });
    }
  });

  function chase(e) {
    if (dragging) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const hot = !!(el && el.closest && el.closest('[data-hot]'));
    if (hot === lastHit) return;
    lastHit = hot;
    api.setInteractive(hot);
  }

  // ───────── 气泡 ─────────

  function positionBubble() {
    if (!bubbleRole) return;
    const pet = nodes.get(bubbleRole);
    if (!pet) return;
    const pr = pet.getBoundingClientRect();
    const bw = bubbleEl.offsetWidth || 360;
    const bh = bubbleEl.offsetHeight || 360;
    const wa = workArea();
    let left = Math.round(pr.left + pr.width / 2 - bw / 2);
    left = Math.max(wa.x + 8, Math.min(left, wa.x + wa.width - bw - 8));
    let top = Math.round(pr.top - bh - 10);
    if (top < wa.y + 8) top = Math.round(pr.bottom + 10);
    if (top + bh > wa.y + wa.height - 8) {
      top = Math.max(wa.y + 8, wa.y + wa.height - bh - 8);
    }
    bubbleEl.style.left = `${left}px`;
    bubbleEl.style.top = `${top}px`;
  }

  function openBubble(roleId) {
    const role = state.roster.find((r) => r.id === roleId);
    if (!role) return;
    bubbleRole = roleId;
    bubbleEl.classList.remove('hidden');
    window.LayerBubble.render(role);
    positionBubble();
    api.setTyping(true);
    api.setInteractive(true);
  }

  function closeBubble() {
    if (!bubbleRole) return;
    bubbleRole = null;
    bubbleEl.classList.add('hidden');
    bubbleEl.style.left = '';
    bubbleEl.style.top = '';
    api.setTyping(false);
  }

  function toggleBubble(roleId) {
    if (bubbleRole === roleId) closeBubble();
    else openBubble(roleId);
  }

  function refreshBubbleRole() {
    if (!bubbleRole) return;
    const role = state.roster.find((r) => r.id === bubbleRole);
    if (!role) {
      closeBubble();
      return;
    }
    const name = $('bName');
    const meta = $('bMeta');
    if (name) name.textContent = role.name || '豆姐';
    if (meta && role.reason) meta.textContent = role.reason;
  }

  // ───────── 状态点 ─────────

  function pulseDot(roleId, kind) {
    const el = nodes.get(roleId);
    if (!el) return;
    const dot = el.querySelector('.dot');
    if (!dot) return;
    clearTimeout(dotTimers.get(roleId));
    dot.classList.remove('hidden', 'done', 'failed');
    if (kind === 'done') dot.classList.add('done');
    else if (kind === 'failed') dot.classList.add('failed');
    dotTimers.set(roleId, setTimeout(() => {
      dot.classList.add('hidden');
      dot.classList.remove('done', 'failed');
    }, 4200));
  }

  // ───────── 主进程事件 ─────────

  async function reload() {
    if (reloading) return;
    reloading = true;
    try {
      const snapshot = await api.state();
      if (snapshot) applyRoster(snapshot);
    } catch (_) {
      // 下次刷新再试
    } finally {
      reloading = false;
    }
  }

  function bindEvents() {
    api.onDisplay((display) => {
      if (!display || !display.bounds) return;
      state.display = display;
      layoutAll();
    });
    api.onRoster((payload) => applyRoster(payload));
    api.onReset(() => {
      state.layout = { pets: {}, summoned: [] };
      layoutAll();
    });
    api.onCards((payload) => window.LayerCards.setOpen(!!(payload && payload.open)));
    api.onRefresh(() => {
      reload();
      window.LayerCards.refresh();
    });
    api.onEvent((ev) => {
      window.LayerCards.onEvent(ev);
      refreshBubbleRole();
      if (ev && ev.type === 'task' && ev.roleId) {
        if (ev.state === 'started') pulseDot(ev.roleId, 'working');
        else if (ev.state === 'finished') pulseDot(ev.roleId, ev.status === 'done' ? 'done' : 'failed');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && bubbleRole) {
        e.preventDefault();
        closeBubble();
      }
    });
    window.addEventListener('mouseleave', () => {
      if (dragging) return;
      if (lastHit) {
        lastHit = false;
        api.setInteractive(false);
      }
    });
  }

  window.LayerBubble.init({
    api,
    toast,
    pulse: pulseDot,
    onClose: closeBubble,
  });
  window.LayerCards.init({ api, toast });
  window.LayerCards.bind();
  bindEvents();

  // 气泡内容异步渲染后高度会变，重新贴回当前桌宠上方
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { if (bubbleRole) positionBubble(); }).observe(bubbleEl);
  }

  if (typeof api.onRoster === 'function') reload();
})();
