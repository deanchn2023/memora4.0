'use strict';

/**
 * 桌宠团渲染（纯展示）
 *
 * 由 team.js 注入回调；本文件不持有业务状态，不直接调用触发/派单。
 */

(function () {
  const $ = (id) => document.getElementById(id);
  let deps = {};

  function init(options) {
    deps = options || {};
  }

  function skillLabel(role) {
    if (!role) return '';
    const skill = role.skill || {};
    if (skill.skillId && skill.available) return `技能：${skill.name || skill.skillId}`;
    if (skill.missing) return '未找到绑定技能，可去豆包工作安装';
    return '未绑定技能，按人设直接执行';
  }

  function makeRoleCard(role, opts) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'role-card';
    card.dataset.hot = 'role';
    card.dataset.roleId = role.id;
    card.style.setProperty('--role-color', role.color);
    card.style.setProperty('--role-soft', role.colorSoft || 'rgba(31,36,48,0.06)');
    if (opts && opts.extra) card.classList.add('summoned');

    const avatar = document.createElement('span');
    avatar.className = 'role-avatar';
    const emoji = document.createElement('span');
    emoji.className = 'fallback-emoji';
    emoji.textContent = role.emoji;
    const img = document.createElement('img');
    img.src = `../pet/assets/doujie-team/${role.id}.png`;
    img.alt = '';
    img.draggable = false;
    img.addEventListener('error', () => { img.remove(); });
    avatar.appendChild(emoji);
    avatar.appendChild(img);

    const name = document.createElement('span');
    name.className = 'role-name';
    name.textContent = role.name;

    const meta = document.createElement('span');
    meta.className = 'role-meta';
    const count = Number(role.countToday) || 0;
    meta.textContent = count > 0 ? `今日 ${count} 次` : (role.reason || '待命中');

    card.appendChild(avatar);
    card.appendChild(name);
    card.appendChild(meta);

    if (opts && opts.badge) {
      const badge = document.createElement('span');
      badge.className = 'role-badge';
      badge.textContent = opts.badge;
      card.appendChild(badge);
    }
    card.title = role.reason ? `${role.name}：${role.reason}` : `${role.name} · ${skillLabel(role)}`;
    card.addEventListener('click', () => deps.onRoleClick && deps.onRoleClick(role));
    return card;
  }

  function skeleton(n) {
    return Array.from({ length: n }, () => {
      const el = document.createElement('div');
      el.className = 'role-card';
      el.style.opacity = '0.45';
      el.innerHTML = '<span class="role-avatar">…</span><span class="role-name">安排中</span>';
      return el;
    });
  }

  function renderRoles(state) {
    const top = $('rolesTop');
    const bottom = $('rolesBottom');
    const extra = $('rolesExtra');
    if (!top || !bottom || !extra) return;
    top.innerHTML = '';
    bottom.innerHTML = '';
    extra.innerHTML = '';
    const roles = (state && state.roles) || [];
    const plan = state && state.plan;
    if (!plan) {
      skeleton(4).forEach((el) => top.appendChild(el));
      skeleton(4).forEach((el) => bottom.appendChild(el));
      return;
    }
    const planned = [];
    for (const id of plan.roles || []) {
      const role = roles.find((r) => r.id === id);
      if (role) planned.push(role);
    }
    planned.slice(0, 4).forEach((role) => top.appendChild(makeRoleCard(role, { badge: '今日' })));
    planned.slice(4, 8).forEach((role) => bottom.appendChild(makeRoleCard(role, { badge: '今日' })));

    const summoned = typeof deps.getSummoned === 'function' ? deps.getSummoned() : new Set();
    const extraRoles = roles.filter((r) => summoned.has(r.id) && !(plan.roles || []).includes(r.id));
    extraRoles.forEach((role) => extra.appendChild(makeRoleCard(role, { extra: true, badge: '点名' })));
  }

  function renderSchedule(state) {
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

  function renderPlan(state) {
    const plan = state && state.plan;
    const greeting = $('planGreeting');
    const focus = $('planFocus');
    const tags = $('planTags');
    if (!greeting || !focus || !tags) return;
    tags.innerHTML = '';
    if (!plan) {
      greeting.textContent = '助理豆姐正在安排今天的 8 位豆姐…';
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

  function renderUsage(state) {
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
    try {
      tasks = (await deps.tasks({ limit: 8 })) || [];
    } catch (_) {
      tasks = [];
    }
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
      li.addEventListener('click', () => deps.onTaskClick && deps.onTaskClick(t));
      list.appendChild(li);
    }
  }

  function renderDirector(state) {
    const director = (state && state.director) || { name: '助理豆姐', emoji: '🧭' };
    const plan = state && state.plan;
    $('directorName').textContent = director.name || '助理豆姐';
    $('directorEmoji').textContent = director.emoji || '🧭';
    const bubble = $('directorBubble');
    if (!plan) bubble.textContent = '正在看使用记录和今日日程…';
    else bubble.textContent = plan.focus || plan.greeting || '今天想让谁上桌？';
    const img = $('directorImg');
    if (img) {
      img.onerror = () => { img.style.display = 'none'; };
      if (!img.getAttribute('src')) img.src = '../pet/assets/doujie-team/director.png';
      if (img.complete && img.naturalWidth === 0) img.style.display = 'none';
    }
    $('director').onclick = () => deps.onRoleClick && deps.onRoleClick(director);
  }

  function render(state) {
    if (!state) return;
    renderDirector(state);
    renderPlan(state);
    renderRoles(state);
    renderSchedule(state);
    renderUsage(state);
    renderTasks();
  }

  window.TeamRender = { init, render, renderRoles, renderUsage, skillLabel };
})();
