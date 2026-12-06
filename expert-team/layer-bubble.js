'use strict';

/**
 * 桌宠层 · 气泡内容（技能豆姐派单 / 助理今日安排）
 *
 * 全层共用一个气泡，由 layer.js 负责锚点定位与显隐；本模块只负责内容与动作。
 */

(function () {
  const $ = (id) => document.getElementById(id);

  const ERR = {
    BUSY: '豆包正在忙（并发上限 2），稍后再试',
    DOUBAO_CLI_NOT_FOUND: '未找到豆包 CLI，请先安装并登录',
    EMPTY_PROMPT: '先告诉豆姐要做什么',
    UNKNOWN_ROLE: '没有找到这位豆姐',
    PROMPT_TOO_LONG: '任务描述太长，请精简到 6000 字以内',
  };

  let api = {};
  let toast = () => {};
  let pulse = () => {};
  let onClose = () => {};
  let role = null;
  let busy = false;
  let preview = '';
  let token = 0;

  function esc(value) {
    const d = document.createElement('div');
    d.textContent = String(value == null ? '' : value);
    return d.innerHTML;
  }

  function setHint(text, warn) {
    const el = $('bHint');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('warn', !!warn);
  }

  function resetPreview() {
    preview = '';
    const box = $('bConfirm');
    if (box) box.classList.add('hidden');
    const btn = $('bRun');
    if (btn) btn.textContent = '派给豆姐';
  }

  function init(deps) {
    api = deps.api || {};
    toast = deps.toast || (() => {});
    pulse = deps.pulse || (() => {});
    onClose = deps.onClose || (() => {});
    $('bClose').addEventListener('click', () => onClose());
    $('bubble').addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  function render(nextRole) {
    if (!nextRole) return;
    role = nextRole;
    busy = false;
    token += 1;
    const skill = role.skill;
    $('bEmoji').textContent = role.emoji || '🧭';
    $('bName').textContent = role.name || '豆姐';
    $('bMeta').textContent = role.reason
      || (skill && skill.available ? `技能：${skill.name}` : '')
      || (role.id === 'director' ? '今日安排 · 使用记录' : '');
    $('bBody').innerHTML = '<p class="hint">加载中…</p>';
    $('bFoot').innerHTML = '';
    if (role.id === 'director') renderDirector(token);
    else renderSkill();
  }

  // ───────── 技能豆姐：派单 ─────────

  function renderSkill() {
    const body = $('bBody');
    body.innerHTML = `
      <p class="persona">${esc(role.persona || '')}</p>
      <div class="chips" id="chips"></div>
      <textarea id="bInput" rows="3" placeholder="让${esc(role.name)}做什么？"></textarea>
      <div id="bConfirm" class="confirm hidden"></div>
    `;
    const foot = $('bFoot');
    foot.innerHTML = `
      <p id="bHint" class="hint"></p>
      <div class="actions"><button id="bRun" class="btn primary" type="button">派给豆姐</button></div>
    `;
    const chips = $('chips');
    for (const text of role.quickPrompts || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.onclick = () => {
        const input = $('bInput');
        if (!input) return;
        input.value = text;
        input.focus();
        resetPreview();
      };
      chips.appendChild(btn);
    }
    const input = $('bInput');
    input.addEventListener('input', resetPreview);
    input.onkeydown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') runPreview();
    };
    $('bRun').onclick = runPreview;
    if (role.skill && role.skill.available === false && role.skill.missing) {
      setHint('本机未找到绑定技能，将按人设直接执行', true);
    } else if (role.skill && role.skill.available) {
      setHint(`技能已就绪：${role.skill.name}`);
    }
    setTimeout(() => { const el = $('bInput'); if (el) el.focus(); }, 140);
  }

  async function runPreview() {
    if (!role || busy) return;
    const input = $('bInput');
    if (!input) return;
    const prompt = input.value.trim();
    if (!prompt) {
      setHint(ERR.EMPTY_PROMPT, true);
      return;
    }
    if (preview === prompt) {
      runConfirmed();
      return;
    }
    busy = true;
    const btn = $('bRun');
    if (btn) btn.disabled = true;
    try {
      const res = await api.trigger({ roleId: role.id, prompt, confirmed: false });
      if (!res || !res.ok) {
        setHint(ERR[res && res.error] || `无法派单：${(res && res.error) || '未知错误'}`, true);
        return;
      }
      preview = prompt;
      const lines = [];
      lines.push(res.skill ? `将使用技能：${res.skill.name}` : '未绑定技能，将按人设直接执行');
      if (res.skillMissing) lines.push('本机没有该技能，建议先去豆包工作安装');
      lines.push('涉及写文件/对外操作时，由豆包 CLI 权限机制确认。');
      const box = $('bConfirm');
      if (box) {
        box.textContent = lines.join(' ');
        box.classList.remove('hidden');
      }
      if (btn) btn.textContent = '确认执行';
      setHint('再次点击确认执行');
    } catch (e) {
      setHint(`派单失败：${(e && e.message) || e}`, true);
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function runConfirmed() {
    if (!role || busy || !preview) return;
    busy = true;
    const btn = $('bRun');
    if (btn) btn.disabled = true;
    try {
      const res = await api.trigger({ roleId: role.id, prompt: preview, confirmed: true });
      if (!res || !res.ok) {
        setHint(ERR[res && res.error] || `执行失败：${(res && res.error) || '未知错误'}`, true);
        return;
      }
      pulse(role.id, 'working');
      toast('已交给豆姐，任务已开始');
      setTimeout(onClose, 800);
    } catch (e) {
      setHint(`执行失败：${(e && e.message) || e}`, true);
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  }

  // ───────── 助理：今日安排 ─────────

  async function renderDirector(myToken) {
    const body = $('bBody');
    body.innerHTML = '<p class="hint">读取今日安排…</p>';
    let state = null;
    try { state = await api.getState(); } catch (_) {}
    if (myToken !== token) return;
    if (!state) {
      body.innerHTML = '<p class="hint warn">暂时读不到今日安排</p>';
      return;
    }
    const plan = state.plan;
    const roleMap = new Map((state.roles || []).map((r) => [r.id, r]));
    const tags = ((plan && plan.roles) || [])
      .map((id) => roleMap.get(id))
      .filter(Boolean)
      .map((r) => `<span>${esc(r.emoji)} ${esc(r.name)}</span>`)
      .join('');
    const usage = state.usage || {};
    const top = ((usage.roles || [])
      .filter((r) => Number(r.countToday) > 0)
      .sort((a, b) => b.countToday - a.countToday)
      .slice(0, 3))
      .map((r) => {
        const item = roleMap.get(r.roleId);
        return `${esc(item ? item.name : r.roleId)} ${r.countToday}`;
      })
      .join(' · ') || '今天还没派过任务';

    let taskItems = [];
    try { taskItems = (await api.tasks({ limit: 3 })) || []; } catch (_) {}
    if (myToken !== token) return;
    const tasks = taskItems.slice(0, 2)
      .map((t) => `<li data-task-id="${esc(t.id)}"><span class="st ${esc(t.status)}"></span><span class="t">${esc(t.title || '未命名任务')}</span></li>`)
      .join('');

    body.innerHTML = `
      <div class="sec"><b>今日安排</b><p>${esc((plan && plan.greeting) || '今天还没有安排')}</p>${tags ? `<div class="tags">${tags}</div>` : ''}</div>
      <div class="sec"><b>今日使用</b><p>共 ${Number(usage.totalToday) || 0} 次 · ${top}</p></div>
      ${tasks ? `<div class="sec"><b>最近任务</b><ul class="mini-list">${tasks}</ul></div>` : ''}
    `;
    const foot = $('bFoot');
    foot.innerHTML = `
      <div class="action-row">
        <button class="btn ghost" id="btnCards" type="button">信息卡</button>
        <button class="btn ghost" id="btnRefresh" type="button">重新安排</button>
        <button class="btn ghost" id="btnMain" type="button">主窗口</button>
      </div>
      <form class="summon-form" id="summonForm">
        <input id="summonInput" placeholder="点名呼唤豆姐，如：翻译豆姐" />
        <button type="submit">呼唤</button>
      </form>
      <p class="hint" id="bHint"></p>
    `;
    $('btnCards').onclick = async () => {
      const res = await api.toggleCards(true);
      toast(res && res.ok ? '已显示四角信息卡' : '信息卡打开失败');
    };
    $('btnRefresh').onclick = async () => {
      setHint('正在重新安排…');
      const btn = $('btnRefresh');
      if (btn) btn.disabled = true;
      try {
        const res = await api.refreshPlan();
        if (myToken === token) render(role);
        toast(res && res.ok ? '已重新安排今天的豆姐' : '重新安排失败');
      } catch (_) {
        setHint('重新安排失败', true);
      }
    };
    $('btnMain').onclick = () => api.openMain();
    body.querySelectorAll('[data-task-id]').forEach((li) => {
      li.onclick = () => api.openTask(li.dataset.taskId);
    });
    $('summonForm').onsubmit = async (e) => {
      e.preventDefault();
      const input = $('summonInput');
      const text = input.value.trim();
      if (!text) return;
      const res = await api.summon(text);
      if (res && res.ok) {
        input.value = '';
        toast(`${res.role.name} 已到桌面`);
      } else {
        toast(res && res.error === 'NOT_FOUND'
          ? '没找到这位豆姐，试试：方案、纪要、翻译…'
          : '呼唤失败');
      }
    };
  }

  window.LayerBubble = { init, render };
})();
