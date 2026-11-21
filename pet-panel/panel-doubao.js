'use strict';

/**
 * 小忆面板「豆包」页（装配层）
 *
 * 只保留任务子页；产物检索与归档文档已合并到「文件检索」。
 * 本文件负责状态卡、任务列表、输入区、执行确认与生命周期。
 */

(function () {
  const ui = window.PanelDoubaoUI;
  const el = ui.el;
  const DEFAULT_HINT = '交给豆包执行 · 输出物可连接登记到归档';

  let api = null;
  let els = null;
  let timer = null;
  let active = false;
  let refreshSeq = 0;
  let lastStatus = null;
  let lastForceAt = 0;
  let lastStatusKey = '';
  let tasks = null;
  let attach = null;

  function setHint(text) {
    if (els && els.hint) els.hint.textContent = text || DEFAULT_HINT;
  }

  // ── 运行状态卡 ──

  function renderStatus(st) {
    if (!els || !els.status) return;
    els.status.innerHTML = '';
    if (!st) {
      els.status.appendChild(ui.empty('读取豆包 CLI 状态失败'));
      return;
    }
    const card = el('div', 'db-status');
    const cli = st.installed
      ? `CLI ${st.version || ''} · ${st.loggedIn ? '已登录' : '未登录'}`
      : '未找到豆包 CLI';
    const running = st.diskRunning || st.running || 0;
    const line = el('div', 'db-status-line');
    line.appendChild(el('span', null, `${cli} · 运行中 ${running}`));
    if (st.installed && !st.loggedIn) {
      const check = ui.btn('刷新状态', () => refreshStatus(true));
      check.className = 'ghost db-inline-btn';
      line.appendChild(check);
    }
    card.appendChild(line);

    const d = st.desktop;
    let desk = '桌面端状态未知';
    if (d) {
      if (d.connected) desk = `桌面端已连接 · 跟踪 ${d.pending || 0} 个任务`;
      else if (d.running) desk = `桌面端未连接${d.lastError ? ` · ${d.lastError}` : ''}`;
      else if (d.installed) desk = '桌面端未运行';
      else desk = '未找到桌面端';
    }
    card.appendChild(el('div', 'db-status-line muted', desk));
    if (st.workRoot) card.appendChild(el('div', 'db-status-path', st.workRoot));
    els.status.appendChild(card);
  }

  function applyStatusHint(st, forceHint) {
    if (!st) return;
    const key = `${!!st.installed}|${!!st.loggedIn}`;
    let next = DEFAULT_HINT;
    if (!st.installed) next = '未找到豆包 CLI，请先安装并登录（doubao login）';
    else if (!st.loggedIn) next = '豆包 CLI 未登录：终端执行 doubao login，成功后点「刷新状态」';
    const cur = els && els.hint ? els.hint.textContent : '';
    // 状态没变化时保留操作反馈（如“已归档”），不让轮询把它冲掉
    if (!forceHint && key === lastStatusKey && cur && cur !== DEFAULT_HINT
      && cur !== '未找到豆包 CLI，请先安装并登录（doubao login）'
      && cur !== '豆包 CLI 未登录：终端执行 doubao login，成功后点「刷新状态」') {
      return;
    }
    lastStatusKey = key;
    setHint(next);
  }

  async function refreshStatus(force) {
    if (!api) return null;
    try {
      const st = await api.doubaoStatus(force ? { force: true } : {});
      lastStatus = st;
      renderStatus(st);
      applyStatusHint(st, !!force);
      return st;
    } catch (_) {
      setHint('读取豆包 CLI 状态失败');
      return null;
    }
  }

  // ── 拉取与渲染 ──

  async function refresh() {
    if (!api) return;
    const seq = ++refreshSeq;
    // 未登录时每 10 秒强制探测一次，登录成功后状态能自动恢复
    const force = !lastStatus || (!lastStatus.loggedIn && Date.now() - lastForceAt > 10000);
    if (force) lastForceAt = Date.now();
    let data = null;
    let st = null;
    try {
      [data, st] = await Promise.all([
        api.doubaoList({ limit: 100 }),
        api.doubaoStatus(force ? { force: true } : {}),
      ]);
    } catch (_) {
      setHint('读取豆包任务失败');
      return;
    }
    if (seq !== refreshSeq || !els) return;
    lastStatus = st;
    renderStatus(st);
    tasks.render(data);
    applyStatusHint(st);
  }

  // ── 执行确认 ──

  function openConfirm() {
    const prompt = (els.prompt.value || '').trim();
    if (!prompt) {
      setHint('先写一句要让豆包做什么');
      els.prompt.focus();
      return;
    }
    const perm = els.permission.value || 'always_allow';
    const n = attach ? attach.count() : 0;
    els.confirmMeta.textContent = `权限：${ui.PERMISSION_LABEL[perm] || perm} · ${n ? `附件 ${n} 个 · ` : ''}产物会自动记录`;
    els.confirmPath.textContent = (lastStatus && lastStatus.workRoot) || '';
    els.confirmPrompt.textContent = prompt.length > 160 ? `${prompt.slice(0, 160)}…` : prompt;
    els.confirmPrompt.dataset.perm = perm;
    els.confirmOverlay.classList.remove('hidden');
  }

  async function submitRun() {
    const prompt = (els.prompt.value || '').trim();
    const title = (els.title.value || '').trim();
    const permissionMode = els.confirmPrompt.dataset.perm || els.permission.value || 'always_allow';
    els.confirmOverlay.classList.add('hidden');
    if (!prompt) return;
    els.runBtn.disabled = true;
    setHint('正在启动豆包…');
    try {
      const r = await api.doubaoRun({
        prompt,
        title: title || undefined,
        permissionMode,
        attachments: attach ? attach.payload() : [],
        confirmed: true,
      });
      if (r && r.ok) {
        const n = attach ? attach.count() : 0;
        setHint(n ? `已交给豆包执行（附件 ${n} 个），完成后会提醒你` : '已交给豆包执行，完成后会提醒你');
        els.prompt.value = '';
        els.title.value = '';
        if (attach) attach.clear();
        tasks.invalidate();
        refresh();
      } else {
        setHint(`启动失败：${(r && (r.hint || r.error)) || '未知错误'}`);
      }
    } catch (e) {
      setHint(`启动失败：${e && e.message ? e.message : e}`);
    } finally {
      els.runBtn.disabled = false;
    }
  }

  // ── 生命周期 ──

  function setActive(next) {
    active = !!next;
    if (!active) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    refresh();
    if (!timer) timer = setInterval(() => { if (active) refresh(); }, 4000);
  }

  function init(options) {
    api = options && options.api;
    if (!api) return;
    const $ = (id) => document.getElementById(id);
    els = {
      status: $('doubaoStatus'),
      list: $('doubaoTaskList'),
      hint: $('doubaoHint'),
      title: $('doubaoTitle'),
      prompt: $('doubaoPrompt'),
      permission: $('doubaoPermission'),
      runBtn: $('doubaoRunBtn'),
      refreshBtn: $('doubaoRefresh'),
      pickBtn: $('doubaoPickFiles'),
      chips: $('doubaoAttachments'),
      confirmOverlay: $('doubaoConfirmOverlay'),
      confirmMeta: $('doubaoConfirmMeta'),
      confirmPath: $('doubaoConfirmPath'),
      confirmPrompt: $('doubaoConfirmPrompt'),
      confirmCancel: $('doubaoConfirmCancel'),
      confirmRun: $('doubaoConfirmRun'),
    };
    if (!els.list || !els.prompt) return;

    tasks = window.PanelDoubaoTasks.create({ api, onHint: setHint, refresh });
    tasks.bind({
      list: els.list,
      tabs: $('doubaoListTabs'),
      query: $('doubaoTaskQuery'),
      status: $('doubaoTaskStatus'),
      archived: $('doubaoTaskArchived'),
      sort: $('doubaoTaskSort'),
    });
    attach = window.PanelDoubaoAttach.create({ api, onHint: setHint });
    attach.bind({ pick: els.pickBtn, chips: els.chips, zone: $('viewDoubao') });

    els.runBtn.addEventListener('click', openConfirm);
    els.refreshBtn.addEventListener('click', async () => {
      await refreshStatus(true);
      refresh();
    });
    els.confirmCancel.addEventListener('click', () => els.confirmOverlay.classList.add('hidden'));
    els.confirmRun.addEventListener('click', submitRun);
    els.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        openConfirm();
      }
    });
    api.onDoubaoChanged(() => {
      tasks.invalidate();
      if (!active) return;
      refresh();
    });

    refreshStatus(false);
  }

  window.PanelDoubao = { init, setActive, refresh };
})();
