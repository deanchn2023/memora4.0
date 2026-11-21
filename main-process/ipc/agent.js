'use strict';

/**
 * 小忆 Agent IPC 收敛层（agent:* / pet:panel-* / pet:chip-action）
 *
 * 只做通道接线，业务在 pet-agent/* 与 dsh/turn-service 中。
 * 所有运行态对象（窗口 / db / DSH）必须经 getter 在调用时获取。
 */

const { ipcMain, shell, clipboard, app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function safeFileName(name) {
  const base = path.basename(String(name || '').replace(/[\\/]+/g, '_'))
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  return (base || 'paste.png').slice(0, 120);
}

function registerAgentIPC(deps) {
  const {
    panelWindow,
    chatStore,
    dshSessionIndex,
    queue,
    taskIntent,
    taskRunner,
    fileSearch,
    systemActions,
    getDb,
    getMainWindow,
    getPetManager,
    getTurnService,
    onTurnState,
    quickChat,
  } = deps || {};

  const chatEntries = new Map(); // sessionId -> queue entry
  const quickAborts = new Map(); // sessionId -> AbortController（快速问答）
  const QUICK_TIMEOUT_MS = 90000;

  function panelSend(payload) {
    try { panelWindow.send('agent:chat:stream', payload); } catch (_) {}
  }

  function pushTaskChanged(taskId, agent) {
    const payload = { taskId, agent: agent || null };
    try {
      const main = getMainWindow && getMainWindow();
      if (main && !main.isDestroyed()) main.webContents.send('agent:task:changed', payload);
    } catch (_) {}
    try { panelWindow.send('agent:task:changed', payload); } catch (_) {}
  }

  function persistIntent(taskId, intent) {
    const db = getDb && getDb();
    if (!db || !taskId) return;
    const task = (db.getTasks() || []).find((t) => t.id === taskId);
    if (!task) return;
    db.updateTask(taskId, { agentIntent: intent });
    try { db.save(); } catch (_) {}
    pushTaskChanged(taskId, task.agent || null);
  }

  function showChip(taskId, title) {
    try {
      const pet = getPetManager && getPetManager();
      if (pet && typeof pet.send === 'function') {
        pet.send('pet:task-chip', { taskId, text: '这个待办要写文档？交给我' });
      }
    } catch (_) {}
  }

  const defs = [
    // ── 面板窗口 ──
    { channel: 'pet:panel-open', kind: 'handle', fn: (_e, p) => panelWindow.open(p?.tab, p?.seed) },
    { channel: 'pet:panel-close', kind: 'on', fn: () => panelWindow.close() },
    { channel: 'pet:panel-minimize', kind: 'on', fn: () => panelWindow.minimize() },
    { channel: 'pet:panel-maximize', kind: 'handle', fn: () => panelWindow.toggleMaximize() },
    {
      channel: 'pet:chip-action', kind: 'on',
      fn: () => {
        // 队列页已移除，chip 点击统一落到对话页
        panelWindow.open('chat');
      },
    },

    // ── 待办意图 / 执行 ──
    {
      channel: 'agent:task:intent', kind: 'handle',
      fn: async (_e, p) => {
        const result = await taskIntent.detect(p || {});
        const intent = { ...result, at: new Date().toISOString() };
        persistIntent(p?.taskId, intent);
        if (intent.isWritable && intent.confidence >= 0.7) showChip(p?.taskId, p?.title);
        return intent;
      },
    },
    { channel: 'agent:task:preview', kind: 'handle', fn: (_e, p) => taskRunner.preview(p?.taskId) },
    { channel: 'agent:task:run', kind: 'handle', fn: (_e, p) => taskRunner.run(p?.taskId) },
    { channel: 'agent:task:cancel', kind: 'handle', fn: (_e, p) => taskRunner.cancel(p?.taskId) },
    { channel: 'agent:task:list', kind: 'handle', fn: () => taskRunner.list() },

    // ── 系统快捷操作 ──
    {
      channel: 'agent:system:close-folder-windows', kind: 'handle',
      fn: async () => {
        const r = await systemActions.closeFolderWindows();
        try {
          const pet = getPetManager && getPetManager();
          if (pet && typeof pet.bus?.notify === 'function') {
            const text = r.closed
              ? (r.count ? `已关闭 ${r.count} 个文件夹窗口` : '没有可关闭的文件夹窗口')
              : '关闭失败：请检查自动化权限';
            pet.bus.notify('system', text);
          }
        } catch (_) {}
        return r;
      },
    },

    // ── 本地文件检索 ──
    {
      channel: 'agent:search', kind: 'handle',
      fn: async (_e, p) => {
        // 宠物状态即反馈：检索中专注，完成后气泡报数
        const pet = getPetManager && getPetManager();
        try { pet?.bus?.setFocus?.(true); } catch (_) {}
        try {
          const res = await fileSearch.search(p || {});
          try {
            const n = Array.isArray(res?.items) ? res.items.length : 0;
            pet?.bus?.notify?.('system', n ? `找到 ${n} 个文件` : '没找到匹配文件');
          } catch (_) {}
          return res;
        } catch (e) {
          console.warn('[PetAgent] 检索失败:', e?.message || e);
          try { pet?.bus?.notify?.('system', '检索出错了'); } catch (_) {}
          return { items: [], source: 'error', error: e?.message || String(e), elapsedMs: 0 };
        } finally {
          try { pet?.bus?.setFocus?.(false); } catch (_) {}
        }
      },
    },
    { channel: 'agent:search:roots', kind: 'handle', fn: () => fileSearch.rootsInfo() },
    {
      channel: 'agent:search:open', kind: 'handle',
      fn: async (_e, p) => {
        const fp = String(p?.path || '');
        if (!fp) return { success: false, error: '缺少路径' };
        try {
          if (p?.reveal) shell.showItemInFolder(fp);
          else {
            const err = await shell.openPath(fp);
            if (err) return { success: false, error: err };
          }
          return { success: true };
        } catch (e) {
          return { success: false, error: e.message };
        }
      },
    },
    {
      channel: 'agent:search:clipboard', kind: 'handle',
      fn: (_e, p) => {
        const fp = String(p?.path || '');
        if (!fp) return { success: false, error: '缺少路径' };
        clipboard.writeText(fp);
        return { success: true };
      },
    },

    // ── 面板对话 ──
    {
      channel: 'agent:chat:new-session', kind: 'handle',
      fn: () => {
        const s = chatStore.newSession();
        return { sessionId: s.id };
      },
    },
    {
      channel: 'agent:chat:history', kind: 'handle',
      fn: (_e, p) => {
        if (p?.sessionId) return { session: chatStore.getSession(p.sessionId) };
        const merged = [];
        const seen = new Set();
        const push = (rows) => {
          for (const row of rows || []) {
            if (!row || !row.id || seen.has(row.id)) continue;
            seen.add(row.id);
            merged.push(row);
          }
        };
        try { push(dshSessionIndex && dshSessionIndex.recent(6)); } catch (_) {}
        try { push(chatStore.recentByMode('deep', 6)); } catch (_) {}
        merged.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
        return {
          sessions: chatStore.list(),
          latest: chatStore.latest(),
          deepRecent: merged.slice(0, 6),
        };
      },
    },
    {
      channel: 'agent:chat:save-attachment', kind: 'handle',
      fn: (_e, p) => {
        const buf = p && p.data;
        const size = buf ? (Buffer.isBuffer(buf) ? buf.length : buf.byteLength) : 0;
        if (!size) return { ok: false, error: '附件为空' };
        if (size > MAX_ATTACHMENT_BYTES) return { ok: false, error: '单个附件不能超过 50MB' };
        const name = safeFileName(p && p.name);
        const dir = path.join(app.getPath('temp'), 'memora-panel-paste');
        try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
        const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${name}`);
        try {
          fs.writeFileSync(file, Buffer.from(buf));
        } catch (e) {
          return { ok: false, error: `保存附件失败：${e.message}` };
        }
        return { ok: true, path: file, name, size };
      },
    },
    {
      // 贴入的路径文本（如 Finder 里复制的文件夹）：校验存在性后交给附件清单
      channel: 'agent:chat:attach-paths', kind: 'handle',
      fn: (_e, p) => {
        const list = Array.isArray(p?.paths) ? p.paths.slice(0, 20) : [];
        const items = [];
        for (const raw of list) {
          const cleaned = String(raw || '').trim().replace(/^file:\/\//i, '');
          if (!cleaned) continue;
          let abs = '';
          try { abs = path.resolve(decodeURIComponent(cleaned)); } catch (_) { continue; }
          if (abs === path.parse(abs).root) continue;
          let st;
          try { st = fs.statSync(abs); } catch (_) { continue; }
          if (!st.isFile() && !st.isDirectory()) continue;
          items.push({
            path: abs,
            name: path.basename(abs),
            size: st.isFile() ? st.size : 0,
            dir: st.isDirectory(),
          });
        }
        return items.length ? { ok: true, items } : { ok: false, error: '未找到可添加的文件或文件夹' };
      },
    },
    {
      channel: 'agent:chat:send', kind: 'handle',
      fn: async (_e, p) => {
        const attachments = (Array.isArray(p?.attachments) ? p.attachments : [])
          .filter((a) => a && a.path);
        const text = String(p?.text || '').trim() || (attachments.length ? '请查看附件' : '');
        if (!text) return { ok: false, error: '消息不能为空' };
        const sessionId = p?.sessionId || chatStore.newSession().id;
        if (p?.sessionId) chatStore.ensureSession(sessionId);
        const mode = p?.mode === 'deep' ? 'deep' : 'quick';
        if (mode === 'quick' && attachments.length) {
          return { ok: false, error: '快速问答不支持附件，请切换到「深度执行」或「豆包工作」' };
        }
        const prior = chatStore.getSession(sessionId);
        const history = prior && Array.isArray(prior.messages) ? prior.messages : [];
        chatStore.append(sessionId, {
          role: 'user',
          text,
          files: attachments.map((a) => a.name || path.basename(a.path)),
          at: Date.now(),
        });

        // 快速问答：直连 LLM，不占用 DSH 全局队列，适合翻译/术语/润色
        if (mode === 'quick' && quickChat) {
          const oldCtl = quickAborts.get(sessionId);
          if (oldCtl) { try { oldCtl.abort(); } catch (_) {} }
          const ctl = new AbortController();
          quickAborts.set(sessionId, ctl);
          const timer = setTimeout(() => { try { ctl.abort(); } catch (_) {} }, QUICK_TIMEOUT_MS);
          (async () => {
            let finalText = '';
            let aborted = false;
            let errorText = '';
            try {
              const res = await quickChat.run({
                message: text,
                history,
                signal: ctl.signal,
                onDelta: (chunk) => panelSend({ event: 'delta', sessionId, content: chunk, mode }),
              });
              finalText = (res && res.text) || '';
              aborted = !!(res && res.aborted);
              errorText = (res && res.error) || '';
            } catch (e) {
              errorText = (e && e.message) || '快速回答失败';
            } finally {
              clearTimeout(timer);
              if (quickAborts.get(sessionId) === ctl) quickAborts.delete(sessionId);
              if (errorText) panelSend({ event: 'error', sessionId, error: errorText, mode });
              panelSend({ event: 'done', sessionId, result: finalText, aborted, mode });
              chatStore.append(sessionId, { role: 'assistant', text: finalText, mode, aborted, at: Date.now() });
              chatStore.persist();
            }
          })();
          return { ok: true, sessionId, ahead: 0, mode };
        }

        let acc = '';
        let finalText = '';
        let aborted = false;
        const steps = [];

        const entry = queue.enqueue(async () => {
          const result = await getTurnService().runTurn({
            message: text,
            attachments,
            sessionId,
            sink: (ev) => {
              if (ev.event === 'delta' && ev.content) acc += ev.content;
              if (ev.event === 'tool_use' && ev.name) steps.push({ name: ev.name });
              if (ev.event === 'done') {
                finalText = ev.result || acc;
                aborted = !!ev.aborted;
              }
              panelSend({
                event: ev.event,
                sessionId: ev.sessionId || sessionId,
                content: ev.content,
                error: ev.error,
                level: ev.level,
                name: ev.name,
                mode,
                result: ev.event === 'done' ? (ev.result || acc) : undefined,
                aborted: ev.aborted,
              });
            },
            onState: onTurnState,
          });

          if (result && result.success === false) {
            panelSend({ event: 'error', sessionId, error: result.error });
          }
          chatStore.append(sessionId, {
            role: 'assistant',
            text: finalText || acc,
            steps,
            mode,
            aborted,
            at: Date.now(),
          });
          chatStore.persist();
          chatEntries.delete(sessionId);
          return result;
        }, { kind: 'chat', sessionId });

        chatEntries.set(sessionId, entry);
        panelSend({ event: 'queued', sessionId, ahead: entry.ahead() });
        return { ok: true, sessionId, ahead: entry.ahead() };
      },
    },
    {
      channel: 'agent:chat:stop', kind: 'handle',
      fn: async (_e, p) => {
        const sessionId = p?.sessionId;
        // 快速问答：中断在途 LLM 请求，完成事件由 run 的 finally 统一发出
        const quickCtl = sessionId ? quickAborts.get(sessionId) : null;
        if (quickCtl) {
          quickAborts.delete(sessionId);
          try { quickCtl.abort(); } catch (_) {}
          return { cancelled: true };
        }
        const entry = sessionId ? chatEntries.get(sessionId) : null;
        let cancelled = false;
        if (entry && entry.cancel()) {
          cancelled = true;
        } else {
          const turn = getTurnService();
          if (!sessionId || turn.getSessionId() === sessionId) {
            try { await turn.abortTurn(); cancelled = true; } catch (_) {}
          }
        }
        if (cancelled) panelSend({ event: 'done', sessionId, aborted: true, result: '' });
        return { cancelled };
      },
    },
  ];

  for (const d of defs) {
    if (d.kind === 'handle') ipcMain.handle(d.channel, d.fn);
    else ipcMain.on(d.channel, d.fn);
  }

  return function dispose() {
    for (const d of defs) {
      if (d.kind === 'handle') ipcMain.removeHandler(d.channel);
      else ipcMain.removeListener(d.channel, d.fn);
    }
    for (const ctl of quickAborts.values()) { try { ctl.abort(); } catch (_) {} }
    quickAborts.clear();
    chatEntries.clear();
  };
}

module.exports = { registerAgentIPC };
