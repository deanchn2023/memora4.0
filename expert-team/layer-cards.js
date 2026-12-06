'use strict';

/**
 * 桌宠层 · 四角信息卡（默认隐藏）
 *
 * 与桌宠同层渲染：今日日程 / 助理安排 / 今日使用 / 最近任务。
 * 显隐由主进程 expert-team:layer-cards 驱动。
 */

(function () {
  const $ = (id) => document.getElementById(id);

  let api = {};
  let toast = () => {};
  let state = null;
  let open = false;
  let planning = false;
  let refreshTimer = null;

  function init(deps) {
    api = deps.api || {};
    toast = deps.toast || (() => {});
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 400);
  }

  async function refresh() {
    try {
      const next = await api.getState();
      if (!next) return;
      state = next;
      render(state);
      if (state.planPending) ensurePlan();
    } catch (e) {
      toast(`读取失败：${e && e.message ? e.message : e}`);
    }
  }

  async function ensurePlan() {
    if (planning || !state || !state.planPending) return;
    planning = true;
    try {
      const res = await api.refreshPlan();
      if (res && res.state) {
        state = res.state;
        render(state);
      }
    } catch (_) {
      // 计划失败不阻塞卡片展示
    } finally {
      planning = false;
    }
  }

  async function refreshPlan() {
    if (planning) return;
    planning = true;
    const btn = $('refreshPlan');
    if (btn) btn.disabled = true;
    const greeting = $('planGreeting');
    if (greeting) greeting.textContent = '正在重新安排今天的豆姐…';
    try {
      const res = await api.refreshPlan();
      if (res && res.state) {
        state = res.state;
        render(state);
        toast('助理已重新安排今日豆姐');
      }
    } catch (e) {
      toast(`重新安排失败：${e && e.message ? e.message : e}`);
    } finally {
      planning = false;
      if (btn) btn.disabled = false;
    }
  }

  // ───────── 渲染 ─────────

  function renderSchedule() {
    const day = (state && state.schedule) || { items: [] };
    const list = $('scheduleList');
    const empty = $('scheduleEmpty');
    if (!list || !empty) return;
    list.innerHTML = '';
    $('scheduleCount').textContent = String(day.total || 0);
    const items = (day.items || []).slice(0, 6);
    empty.classList.toggle('hidden', items.length > 0);
    for (const item of items) {
      const li = document.createElement('li');
      if (item.overdue) li.classList.add('overdue');
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = item.time;
      const title = document.createElement('span');
      title.className = 'title';
      title.textContent = item.title;
      li.appendChild(time);
      li.appendChild(title);
      list.appendChild(li);
    }
  }

  function renderPlan() {
    const plan = state && state.plan;
    const greeting = $('planGreeting');
    const focus = $('planFocus');
    const tags = $('planTags');
    if (!greeting || !focus || !tags) return;
    tags.innerHTML = '';
    if (!plan) {
      greeting.textContent = '助理豆姐正在看使用记录与今日日程…';
      focus.textContent = '';
      return;
    }
    greeting.textContent = plan.greeting || '今日豆姐已上桌。';
    focus.textContent = plan.focus || '';
    const roles = (state && state.roles) || [];
    for (const id of plan.roles || []) {
      const role = roles.find((r) => r.id === id);
      if (!role) continue;
      const tag = document.createElement('span');
      tag.className = 'plan-tag';
      tag.textContent = role.name.replace('豆姐', '');
      tag.title = (plan.reasons && plan.reasons[id]) || role.name;
      tags.appendChild(tag);
    }
  }

  function renderUsage() {
    const stats = (state && state.usage) || { roles: [], totalToday: 0 };
    const list = $('usageList');
    const empty = $('usageEmpty');
    if (!list || !empty) return;
    list.innerHTML = '';
    $('usageTotal').textContent = String(stats.totalToday || 0);
    const rows = (stats.roles || [])
      .filter((r) => Number(r.countToday) > 0)
      .sort((a, b) => b.countToday - a.countToday)
      .slice(0, 5);
    empty.classList.toggle('hidden', rows.length > 0);
    const max = Math.max(1, ...rows.map((r) => Number(r.countToday) || 0));
    const roles = (state && state.roles) || [];
    for (const row of rows) {
      const role = roles.find((r) => r.id === row.roleId);
      const li = document.createElement('li');
      li.style.setProperty('--role-color', (role && role.color) || '#4FB3A5');
      const name = document.createElement('span');
      name.textContent = role ? role.name.replace('豆姐', '') : row.roleId;
      const bar = document.createElement('span');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.round((Number(row.countToday) / max) * 100)}%`;
      bar.appendChild(fill);
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = String(row.countToday);
      li.appendChild(name);
      li.appendChild(bar);
      li.appendChild(num);
      list.appendChild(li);
    }
  }

  async function renderTasks() {
    const list = $('taskList');
    const empty = $('taskEmpty');
    if (!list || !empty) return;
    let tasks = [];
    try { tasks = (await api.tasks({ limit: 8 })) || []; } catch (_) {}
    list.innerHTML = '';
    empty.classList.toggle('hidden', tasks.length > 0);
    for (const t of tasks.slice(0, 5)) {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      const st = String(t.status || '');
      dot.className = 'state';
      if (st === 'running' || st === 'starting' || st === 'waiting_approval') dot.classList.add('running');
      else if (st === 'done') dot.classList.add('done');
      else if (st === 'failed' || st === 'canceled') dot.classList.add('failed');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = t.title || t.id;
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = t.artifactsCount ? `${t.artifactsCount} 产物` : '';
      li.appendChild(dot);
      li.appendChild(name);
      li.appendChild(count);
      li.addEventListener('click', () => api.openTask(t.id));
      list.appendChild(li);
    }
  }

  function render() {
    if (!state) return;
    renderPlan();
    renderSchedule();
    renderUsage();
    renderTasks();
  }

  // ───────── 显隐与事件 ─────────

  function setOpen(next) {
    const wasOpen = open;
    open = !!next;
    $('cards').classList.toggle('hidden', !open);
    if (open && !wasOpen) refresh();
  }

  function bind() {
    $('refreshPlan').addEventListener('click', refreshPlan);
    $('openMain').addEventListener('click', () => api.openMain());
    $('cardsClose').addEventListener('click', () => {
      setOpen(false);
      api.toggleCards(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        setOpen(false);
        api.toggleCards(false);
      }
    });
  }

  function onEvent(ev) {
    if (ev && ev.type === 'task' && (ev.state === 'finished' || ev.state === 'started')) {
      scheduleRefresh();
    }
  }

  window.LayerCards = { init, bind, setOpen, onEvent, refresh };
})();
