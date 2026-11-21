'use strict';

/**
 * 桌宠团交互层
 *
 * 职责：状态缓存、快捷触发气泡、点名呼唤、点击穿透热区、事件订阅。
 * 纯展示渲染全部委托给 team-render.js（window.TeamRender）。
 * 执行 / 计划 / 记账全部在主进程。
 */

(function () {
  const api = () => window.expertTeam || {};
  const $ = (id) => document.getElementById(id);

  const ERR = {
    BUSY: '豆包正在忙（并发上限 2），稍后再试',
    DOUBAO_CLI_NOT_FOUND: '未找到豆包 CLI，请先安装并登录',
    EMPTY_PROMPT: '先告诉豆姐要做什么',
    UNKNOWN_ROLE: '没有找到这位豆姐',
    NOT_FOUND: '没有找到这位豆姐，试试：方案、纪要、翻译…',
    PROMPT_TOO_LONG: '任务描述太长，请精简到 6000 字以内',
  };

  let state = null;
  let popRole = null;
  let preview = null;
  let lastZone = null;
  let toastTimer = null;
  let refreshTimer = null;
  let summoned = new Set();

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function loadSummoned() {
    try {
      const raw = localStorage.getItem(`expertTeam.summoned.${todayKey()}`);
      const list = raw ? JSON.parse(raw) : [];
      summoned = new Set(Array.isArray(list) ? list : []);
    } catch (_) {
      summoned = new Set();
    }
  }

  function saveSummoned() {
    try {
      localStorage.setItem(`expertTeam.summoned.${todayKey()}`, JSON.stringify([...summoned]));
    } catch (_) {}
  }

  function toast(text) {
    const el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  async function refreshData() {
    try {
      const next = await api().getState();
      if (!next) return;
      state = next;
      TeamRender.render(state);
      if (state.planPending) await ensurePlan();
    } catch (e) {
      toast(`读取失败：${e && e.message ? e.message : e}`);
    }
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshData, 400);
  }

  async function ensurePlan() {
    if (!state || !state.planPending) return;
    $('planGreeting').textContent = '助理豆姐正在看使用记录和今日日程，安排今天的 8 位豆姐…';
    try {
      const res = await api().refreshPlan();
      if (res && res.state) {
        state = res.state;
        TeamRender.render(state);
      }
    } catch (e) {
      toast(`助理安排失败：${e && e.message ? e.message : e}`);
    }
  }

  async function refreshPlan() {
    const btn = $('refreshPlan');
    if (btn) btn.disabled = true;
    $('planGreeting').textContent = '正在重新安排今天的 8 位豆姐…';
    try {
      const res = await api().refreshPlan();
      if (res && res.state) {
        state = res.state;
        TeamRender.render(state);
        toast('助理已重新安排今日豆姐');
      }
    } catch (e) {
      toast(`重新安排失败：${e && e.message ? e.message : e}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ───────────── 快捷触发气泡 ─────────────

  function openPop(role) {
    if (!role) return;
    popRole = role;
    preview = null;
    $('popEmoji').textContent = role.emoji || '🧭';
    $('popName').textContent = role.name || '豆姐';
    $('popPersona').textContent = role.persona || '';
    $('popSkill').textContent = TeamRender.skillLabel(role);
    $('popSkill').onclick = () => {
      if (role.skill && role.skill.available) api().openSkill({ roleId: role.id });
    };
    const chips = $('popChips');
    chips.innerHTML = '';
    for (const text of role.quickPrompts || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.addEventListener('click', () => {
        $('popPrompt').value = text;
        $('popPrompt').focus();
      });
      chips.appendChild(btn);
    }
    $('popPrompt').value = '';
    $('popConfirm').classList.add('hidden');
    $('popConfirmRun').classList.add('hidden');
    $('popRun').classList.remove('hidden');
    $('rolePop').classList.remove('hidden');
    lastZone = 'hot';
    api().setInteractive(true);
    api().setTyping(true);
    setTimeout(() => $('popPrompt').focus(), 30);

    if (role.id && role.id !== 'director') {
      api().roleDetail({ roleId: role.id }).then((detail) => {
        if (!detail || !detail.ok || popRole !== role) return;
        if (detail.skill) {
          $('popSkill').textContent = `技能：${detail.skill.name} · 已就绪`;
          $('popSkill').title = detail.skill.path;
        } else if (detail.skillMissing) {
          $('popSkill').textContent = '未找到绑定技能，可去豆包工作安装';
        }
      }).catch(() => {});
    }
  }

  function closePop() {
    popRole = null;
    preview = null;
    $('rolePop').classList.add('hidden');
    $('popConfirm').classList.add('hidden');
    api().setTyping(false);
    lastZone = 'blank';
  }

  async function runPreview() {
    if (!popRole) return;
    const prompt = $('popPrompt').value.trim();
    if (!prompt) {
      toast(ERR.EMPTY_PROMPT);
      return;
    }
    if (preview) return;
    const btn = $('popRun');
    btn.disabled = true;
    try {
      const res = await api().trigger({ roleId: popRole.id, prompt, confirmed: false });
      if (!res || !res.ok) {
        toast(ERR[res && res.error] || `无法派单：${(res && res.error) || '未知错误'}`);
        return;
      }
      preview = { prompt, res };
      const lines = [];
      lines.push(res.skill ? `将使用技能：${res.skill.name}` : '未绑定技能，将按人设直接执行');
      if (res.skillMissing) lines.push('提示：未在本机找到该技能，建议先去豆包工作安装。');
      lines.push('执行时涉及写文件/对外操作，会由豆包 CLI 权限机制确认。');
      const box = $('popConfirm');
      box.textContent = lines.join(' ');
      box.classList.remove('hidden');
      $('popRun').classList.add('hidden');
      $('popConfirmRun').classList.remove('hidden');
    } catch (e) {
      toast(`派单失败：${e && e.message ? e.message : e}`);
    } finally {
      btn.disabled = false;
    }
  }

  async function runConfirmed() {
    if (!popRole || !preview) return;
    const btn = $('popConfirmRun');
    btn.disabled = true;
    const roleId = popRole.id;
    try {
      const res = await api().trigger({ roleId, prompt: preview.prompt, confirmed: true });
      if (!res || !res.ok) {
        toast(ERR[res && res.error] || `执行失败：${(res && res.error) || '未知错误'}`);
        return;
      }
      toast(`已交给 ${popRole.name}，任务已开始`);
      markRole(roleId, 'working');
      closePop();
      scheduleRefresh();
    } catch (e) {
      toast(`执行失败：${e && e.message ? e.message : e}`);
    } finally {
      btn.disabled = false;
    }
  }

  function markRole(roleId, cls) {
    const el = document.querySelector(`.role-card[data-role-id="${CSS.escape(roleId)}"]`);
    if (!el) return;
    el.classList.remove('working', 'happy', 'failed');
    if (cls) el.classList.add(cls);
    if (cls === 'happy' || cls === 'failed') {
      setTimeout(() => el.classList.remove('happy', 'failed'), 3200);
    }
  }

  // ───────────── 点名呼唤 ─────────────

  async function summon(text) {
    const value = String(text || '').trim();
    if (!value) return;
    try {
      const res = await api().summon({ text: value });
      if (!res || !res.ok) {
        toast(ERR[res && res.error] || '没有找到这位豆姐');
        return;
      }
      const role = res.role;
      summoned.add(role.id);
      saveSummoned();
      if (res.state) {
        state = res.state;
        TeamRender.render(state);
      }
      toast(`${role.name} 已到桌面`);
      openPop(role);
      $('popPrompt').value = '';
      $('summonInput').value = '';
    } catch (e) {
      toast(`呼唤失败：${e && e.message ? e.message : e}`);
    }
  }

  // ───────────── 穿透热区 ─────────────

  function updateHit(x, y) {
    if (popRole) {
      if (lastZone !== 'hot') {
        lastZone = 'hot';
        api().setInteractive(true);
      }
      return;
    }
    const el = document.elementFromPoint(x, y);
    const hot = el && el.closest && el.closest('[data-hot]');
    const zone = hot ? 'hot' : 'blank';
    if (zone === lastZone) return;
    lastZone = zone;
    api().setInteractive(zone === 'hot');
  }

  function bind() {
    $('refreshPlan').addEventListener('click', refreshPlan);
    $('openMain').addEventListener('click', () => api().openMain());
    $('summonBar').addEventListener('submit', (e) => {
      e.preventDefault();
      summon($('summonInput').value);
    });
    $('popClose').addEventListener('click', closePop);
    $('popCancel').addEventListener('click', closePop);
    $('popRun').addEventListener('click', runPreview);
    $('popConfirmRun').addEventListener('click', runConfirmed);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popRole) closePop();
    });
    document.addEventListener('mousemove', (e) => updateHit(e.clientX, e.clientY));
    window.addEventListener('blur', () => {
      if (popRole) return;
      lastZone = 'blank';
      api().setInteractive(false);
    });
    const off = api().onEvent((ev) => {
      if (!ev) return;
      if (ev.type === 'task') {
        if (ev.roleId) {
          markRole(ev.roleId, ev.state === 'started' ? 'working' : (ev.status === 'done' ? 'happy' : 'failed'));
        }
        if (ev.state === 'finished') scheduleRefresh();
      } else if (ev.type === 'summon' && ev.role) {
        summoned.add(ev.role.id);
        saveSummoned();
        TeamRender.renderRoles(state);
      }
    });
    const offState = api().onStateChanged(() => scheduleRefresh());
    window.addEventListener('beforeunload', () => {
      if (typeof off === 'function') off();
      if (typeof offState === 'function') offState();
    });
  }

  TeamRender.init({
    onRoleClick: (role) => openPop(role),
    onTaskClick: (task) => api().openTask({ taskId: task.id }),
    getSummoned: () => summoned,
    tasks: (params) => api().tasks(params),
  });

  loadSummoned();
  bind();
  refreshData();
})();
