'use strict';

/**
 * 面板装配：Tab 路由、窗口事件与外部种子消息
 */

(function () {
  const api = window.panelAPI;
  if (!api) return;

  // 未捕获异常/未处理 Promise 都写进提示行，避免「点了没反应」无从排查
  function surfaceError(text) {
    try {
      const hintEl = document.getElementById('searchHint');
      if (hintEl) hintEl.textContent = text;
      console.error('[Panel]', text);
    } catch (_) {}
  }
  window.addEventListener('error', (e) => surfaceError(`前端异常：${e.message}`));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    surfaceError(`前端异常：${r && r.message ? r.message : String(r)}`);
  });

  const $ = (id) => document.getElementById(id);

  const els = {
    tabs: $('tabs'),
    minBtn: $('minBtn'),
    maxBtn: $('maxBtn'),
    closeBtn: $('closeBtn'),
    views: { chat: $('viewChat'), search: $('viewSearch'), doubao: $('viewDoubao') },
    chat: {
      list: $('chatList'),
      input: $('chatInput'),
      sendBtn: $('sendBtn'),
      stopBtn: $('stopBtn'),
      newSessionBtn: $('newSessionBtn'),
      modeBtn: $('modeBtn'),
      modeMenu: $('modeMenu'),
      pickBtn: $('chatPickFiles'),
      chips: $('chatAttachments'),
      hint: $('chatHint'),
    },
    search: {
      searchInput: $('searchInput'),
      sourceSelect: $('sourceSelect'),
      scopeSelect: $('scopeSelect'),
      searchBtn: $('searchBtn'),
      hint: $('searchHint'),
      list: $('searchList'),
      footer: $('searchFooter'),
    },
  };

  function setTab(tab) {
    if (!els.views[tab]) return;
    els.tabs.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    Object.entries(els.views).forEach(([k, v]) => v.classList.toggle('active', k === tab));
    api.setOption('pet.panel.tab', tab);
    if (tab === 'chat') {
      window.PanelChat.onShown();
      window.PanelChat.focus();
    }
    if (tab === 'search') window.PanelSearch.focus();
    if (window.PanelDoubao) window.PanelDoubao.setActive(tab === 'doubao');
  }

  function giveToChat(path) {
    setTab('chat');
    const input = els.chat.input;
    input.value = `${input.value ? input.value + '\n' : ''}[文件: ${path}]`;
    input.focus();
  }

  // ── 事件 ──

  els.tabs.addEventListener('click', (e) => {
    const tab = e.target && e.target.dataset && e.target.dataset.tab;
    if (tab) setTab(tab);
  });
  els.closeBtn.addEventListener('click', () => api.closePanel());
  if (els.minBtn) els.minBtn.addEventListener('click', () => api.minimizePanel());
  if (els.maxBtn) els.maxBtn.addEventListener('click', () => api.toggleMaximizePanel());

  function setMaxState(maximized) {
    if (!els.maxBtn) return;
    const iconMax = els.maxBtn.querySelector('.ico-max');
    const iconRestore = els.maxBtn.querySelector('.ico-restore');
    if (iconMax) iconMax.hidden = !!maximized;
    if (iconRestore) iconRestore.hidden = !maximized;
    const label = maximized ? '还原' : '最大化';
    els.maxBtn.title = label;
    els.maxBtn.setAttribute('aria-label', label);
  }
  if (api.onWindowState) api.onWindowState((d) => setMaxState(!!(d && d.maximized)));
  if (els.search.searchBtn) {
    els.search.searchBtn.addEventListener('click', () => window.PanelSearch.runNow());
  }

  document.querySelectorAll('.footer-actions button').forEach((b) => {
    b.addEventListener('click', () => window.PanelSearch.actionsForSelected(b.dataset.act));
  });

  api.onChatStream((d) => window.PanelChat.onStream(d));
  api.onSeed((payload) => {
    if (!payload) return;
    if (payload.tab) setTab(payload.tab);
    const seed = payload.seed || null;
    if (seed && seed.query) window.PanelSearch.openWith(seed);
  });

  if (window.PanelAvatar) window.PanelAvatar.init({ api });
  window.PanelChat.init({ api, els: els.chat });
  window.PanelSearch.init({ api, els: els.search, onGiveToChat: giveToChat });
  if (window.PanelDoubao) window.PanelDoubao.init({ api });
  // 初始 Tab：上次记忆（主进程打开时已经带了 tab 种子）
  setTab('chat');
})();
