'use strict';

// 面板「对话」页：三种对话类型、流式气泡、步骤胶囊、产物卡、停止与新会话。
window.PanelChat = (function () {
  const { el, icon, avatarEl, hhmm } = window.PanelChatDom;

  let api = null;
  let els = null;
  let modes = null;
  let recent = null;
  let attach = null;
  let doubao = null;
  let taskWatcher = null;
  let sessionId = null;
  let busy = false;
  let current = null;
  let accText = '';
  let hintTimer = null;

  const MAX_STEPS = 12;
  const MAX_INPUT_H = 132;

  // 深度执行走 DSH，豆包工作走豆包，快速问答直连模型；标签用于历史消息还原
  function metaLabel(at, msgMode) {
    if (msgMode === 'deep') return `小忆 · DSH · ${hhmm(at)}`;
    if (msgMode === 'doubao') return `小忆 · 豆包 · ${hhmm(at)}`;
    return `小忆 · ${hhmm(at)}`;
  }

  function scrollToBottom() {
    els.list.scrollTop = els.list.scrollHeight;
  }

  function mdToHtml(text) {
    if (window.PanelMarkdown) return window.PanelMarkdown.render(text);
    return el('span', '', text || '').outerHTML;
  }

  function removeWelcome() {
    const w = els.list.querySelector('.welcome');
    if (w) w.remove();
  }

  function clearList() {
    if (taskWatcher) taskWatcher.stopAll();
    els.list.innerHTML = '';
    current = null;
    accText = '';
  }

  async function copyText(text) {
    if (api && api.copyText) return api.copyText(text);
    return navigator.clipboard.writeText(text);
  }

  function addCopyButton(col, text) {
    window.PanelChatDom.copyButton(col, text, copyText);
  }

  function renderMessage(msg) {
    const isUser = msg.role === 'user';
    const wrap = el('div', isUser ? 'msg user' : 'msg');
    if (!isUser) wrap.appendChild(avatarEl('m-ava'));
    const col = el('div', 'col');
    col.appendChild(el('div', 'meta', isUser ? hhmm(msg.at) : metaLabel(msg.at, msg.mode)));
    const bubble = el('div', isUser ? 'bubble u' : 'bubble');
    if (isUser) {
      bubble.textContent = msg.text || '';
      const files = Array.isArray(msg.files) ? msg.files : [];
      if (files.length) {
        const box = el('div', 'msg-files');
        files.forEach((name) => box.appendChild(el('span', 'msg-file', name)));
        bubble.appendChild(box);
      }
    } else {
      const body = el('div', 'body');
      body.innerHTML = mdToHtml(msg.text || '');
      bubble.appendChild(body);
      if (Array.isArray(msg.steps) && msg.steps.length) {
        bubble.appendChild(window.PanelChatRender.renderSteps(msg.steps));
      }
      if (Array.isArray(msg.outputs) && msg.outputs.length) {
        bubble.appendChild(window.PanelChatRender.renderFiles(msg.outputs, api));
      }
    }
    col.appendChild(bubble);
    if (!isUser) {
      if (msg.aborted) col.appendChild(el('div', 'error', '已中止'));
      else addCopyButton(col, msg.text);
    }
    wrap.appendChild(col);
    els.list.appendChild(wrap);
    return wrap;
  }

  function renderWelcome() {
    const box = window.PanelChatWelcome.render({
      mode: modes.current(),
      recent,
      onPick: (prompt) => {
        els.input.value = prompt;
        autoGrow();
        refreshSendState();
        focus();
      },
    });
    els.list.appendChild(box);
    els.list.scrollTop = 0;
  }

  function refreshWelcome() {
    if (!els || !els.list.querySelector('.welcome')) return;
    els.list.innerHTML = '';
    renderWelcome();
  }

  function startAssistant() {
    removeWelcome();
    const wrap = el('div', 'msg');
    wrap.appendChild(avatarEl('m-ava'));
    const col = el('div', 'col');
    const meta = el('div', 'meta', '小忆 · 正在输入');
    const bubble = el('div', 'bubble');
    const typing = el('span', 'typing');
    typing.appendChild(el('i'));
    typing.appendChild(el('i'));
    typing.appendChild(el('i'));
    bubble.appendChild(typing);
    col.appendChild(meta);
    col.appendChild(bubble);
    wrap.appendChild(col);
    els.list.appendChild(wrap);
    current = { wrap, col, meta, bubble, body: null, steps: null, mode: modes.current().id };
    accText = '';
    scrollToBottom();
  }

  function ensureBody() {
    if (!current) startAssistant();
    if (!current.body) {
      const typing = current.bubble.querySelector('.typing');
      if (typing) typing.remove();
      current.body = el('div', 'body');
      current.bubble.insertBefore(current.body, current.bubble.firstChild);
    }
    return current.body;
  }

  function appendDelta(text) {
    if (!text) return;
    if (!current) startAssistant();
    const body = ensureBody();
    body.className = 'body';
    accText += text;
    body.textContent = accText;
    current.meta.textContent = metaLabel(null, current.mode);
    scrollToBottom();
  }

  function addStep(name) {
    if (!current) startAssistant();
    if (!current.steps) {
      current.steps = el('div', 'steps');
      current.bubble.appendChild(current.steps);
    }
    if (current.steps.children.length >= MAX_STEPS) return;
    const label = String(name || '工具');
    const step = el('span', 'step');
    step.appendChild(icon(window.PanelChatRender.stepIcon(label)));
    step.appendChild(document.createTextNode(label));
    current.steps.appendChild(step);
    scrollToBottom();
  }

  function appendError(text) {
    if (!current) startAssistant();
    let err = current.col.querySelector('.error');
    if (!err) {
      err = el('div', 'error');
      current.col.appendChild(err);
    }
    err.textContent = text;
  }

  function showError(text) {
    appendError(text || '出错了');
  }

  function showWait(ahead) {
    if (!current || accText) return;
    const body = ensureBody();
    body.className = 'body thinking';
    body.textContent = `小忆在等前面的 ${ahead} 个任务…`;
    scrollToBottom();
  }

  function finish(aborted, finalText) {
    const finishedMode = current && current.mode;
    if (current) {
      const text = String(finalText || accText || '').trim();
      const body = ensureBody();
      body.className = 'body';
      if (text) body.innerHTML = mdToHtml(text);
      else if (!body.textContent) body.textContent = aborted ? '已中止' : '（无输出）';
      current.meta.textContent = metaLabel(null, current.mode);
      if (aborted) appendError('已中止');
      else if (text) addCopyButton(current.col, text);
    }
    current = null;
    accText = '';
    setBusy(false);
    // 深度执行结束：让「最近执行任务」尽快反映新会话（欢迎页可见时才会触发重绘）
    if (recent && finishedMode && finishedMode !== 'quick') recent.refresh();
  }

  function refreshSendState() {
    if (!els) return;
    const has = !!els.input.value.trim() || !!(attach && attach.count());
    els.sendBtn.disabled = busy || !has;
    els.sendBtn.classList.toggle('muted', busy || !has);
    els.stopBtn.hidden = !busy;
  }

  function setBusy(v) {
    busy = !!v;
    refreshSendState();
  }

  function showChatHint(text) {
    if (!els || !els.hint) return;
    els.hint.textContent = text || '';
    els.hint.hidden = !text;
    if (hintTimer) clearTimeout(hintTimer);
    if (text) {
      hintTimer = setTimeout(() => { els.hint.hidden = true; }, 4000);
    }
  }

  function autoGrow() {
    const t = els.input;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, MAX_INPUT_H)}px`;
  }

  function onModeChange(def) {
    if (!els) return;
    const canAttach = def.id !== 'quick';
    if (els.input) els.input.placeholder = def.placeholder;
    if (els.pickBtn) els.pickBtn.hidden = !canAttach;
    if (!canAttach && attach) {
      if (attach.count()) showChatHint('快速问答不支持附件，已清空');
      attach.clear();
    }
    refreshWelcome();
    refreshSendState();
  }

  async function openSession(target) {
    const row = typeof target === 'string' ? { id: target } : (target || {});
    const id = row.id;
    if (busy || !id) return;
    try {
      const res = await api.chatHistory({ sessionId: id });
      const s = res && res.session;
      if (!s || !Array.isArray(s.messages) || !s.messages.length) {
        // DSH 历史会话不在本地存档：接入该会话，继续输入即可接续执行
        sessionId = id;
        clearList();
        els.list.appendChild(window.PanelChatWelcome.renderSession(row.title));
        showChatHint('已接入 DSH 会话，可直接继续');
        return;
      }
      sessionId = s.id;
      clearList();
      s.messages.forEach((m) => renderMessage(m));
      scrollToBottom();
      setBusy(false);
    } catch (_) {
      showChatHint('读取会话失败');
    }
  }

  async function sendDoubao(text, files) {
    const r = await doubao.submit(text, files);
    if (!r.ok) {
      showError(r.error);
      finish(false);
      return;
    }
    if (attach) attach.clear();
    const task = r.task || {};
    const body = ensureBody();
    body.className = 'body';
    body.textContent = `已交给豆包执行：${task.title || text.slice(0, 40)}`;
    current.bubble.appendChild(doubao.card(task));
    current.meta.textContent = metaLabel(null, 'doubao');
    const bubble = current.bubble;
    current = null;
    accText = '';
    setBusy(false);
    if (recent) recent.refresh();
    showChatHint('已交给豆包执行，正在等待输出…');
    if (taskWatcher && task.id) {
      taskWatcher.watch({
        task,
        bubble,
        onSettled: () => { if (recent) recent.refresh(); },
      });
    }
  }

  async function send() {
    const text = els.input.value.trim();
    const files = attach ? attach.payload() : [];
    if (busy || (!text && !files.length)) return;
    const def = modes.current();
    if (def.id === 'quick' && files.length) {
      showChatHint('快速问答不支持附件，请切换到「深度执行」或「豆包工作」');
      return;
    }
    const finalText = text || '请查看附件';
    els.input.value = '';
    autoGrow();
    refreshSendState();
    removeWelcome();
    renderMessage({
      role: 'user',
      text: finalText,
      files: files.map((f) => f.name),
      at: Date.now(),
    });
    startAssistant();
    setBusy(true);
    if (def.id === 'doubao') {
      await sendDoubao(finalText, files);
      return;
    }
    try {
      const res = await api.chatSend({
        sessionId,
        text: finalText,
        mode: def.id,
        attachments: files,
      });
      if (!res || !res.ok) {
        if (res && res.error) showError(res.error);
        finish(false);
        return;
      }
      if (attach) attach.clear();
      if (res.sessionId) sessionId = res.sessionId;
      if (res.ahead > 0) showWait(res.ahead);
    } catch (e) {
      showError((e && e.message) || '发送失败');
      finish(false);
    }
  }

  function onStream(d) {
    if (!d || (d.sessionId && sessionId && d.sessionId !== sessionId)) return;
    switch (d.event) {
      case 'delta':
        appendDelta(d.content || '');
        break;
      case 'tool_use':
        addStep(d.name);
        break;
      case 'error':
        showError(d.error);
        break;
      case 'queued':
        if (d.ahead > 0) showWait(d.ahead);
        break;
      case 'done':
        finish(!!d.aborted, accText || d.result || '');
        break;
      default:
        break;
    }
  }

  async function newSession() {
    if (busy) {
      try { await api.chatStop({ sessionId }); } catch (_) {}
    }
    let res = null;
    try { res = await api.chatNewSession(); } catch (_) {}
    sessionId = (res && res.sessionId) || null;
    clearList();
    setBusy(false);
    renderWelcome();
    focus();
  }

  async function restore() {
    // 深度执行 / 豆包工作默认落在最近任务，而不是上次的快速问答会话
    if (modes.current().recent) {
      renderWelcome();
      return;
    }
    try {
      const res = await api.chatHistory({});
      const latest = res && res.latest;
      if (latest && Array.isArray(latest.messages) && latest.messages.length) {
        sessionId = latest.id;
        clearList();
        latest.messages.forEach((m) => renderMessage(m));
        scrollToBottom();
        return;
      }
    } catch (_) {}
    await newSession();
  }

  function bind() {
    els.sendBtn.addEventListener('click', send);
    els.newSessionBtn.addEventListener('click', newSession);
    els.stopBtn.addEventListener('click', async () => {
      try {
        const res = await api.chatStop({ sessionId });
        if (res && res.cancelled) finish(true);
      } catch (_) {}
    });
    els.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });
    els.input.addEventListener('input', () => {
      autoGrow();
      refreshSendState();
    });
  }

  async function init(opts) {
    api = opts.api;
    els = opts.els;
    modes = window.PanelChatModes.create({
      api,
      modeBtn: els.modeBtn,
      menu: els.modeMenu,
      onChange: onModeChange,
    });
    recent = window.PanelChatRecent.create({
      api,
      onOpenSession: openSession,
      onHint: showChatHint,
    });
    doubao = window.PanelChatDoubao.create({ api });
    if (window.PanelChatTask) {
      taskWatcher = window.PanelChatTask.create({ api, onHint: showChatHint });
    }
    if (window.PanelDoubaoAttach) {
      attach = window.PanelDoubaoAttach.create({ api, onHint: showChatHint });
      attach.bind({ pick: els.pickBtn, chips: els.chips });
    }
    if (window.PanelChatPaste) {
      window.PanelChatPaste.create({
        api,
        attach,
        onHint: showChatHint,
        getMode: () => modes.current().id,
      }).bind(els.input);
    }
    bind();
    autoGrow();
    refreshSendState();
    await modes.init();
    await restore();
    if (api.onDoubaoChanged) {
      api.onDoubaoChanged(() => {
        if (modes.current().id === 'doubao') recent.refresh();
      });
    }
  }

  function focus() {
    if (els && els.input) els.input.focus();
  }

  /** 面板复用（隐藏后重开）/ 切回对话 Tab：重新拉取最近执行任务，避免展示旧列表 */
  function onShown() {
    if (recent) recent.refresh();
  }

  return { init, onStream, focus, onShown, newSession };
})();
