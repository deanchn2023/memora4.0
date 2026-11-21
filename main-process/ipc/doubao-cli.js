'use strict';

/**
 * 豆包 CLI IPC 收敛层（doubao-cli:*）
 *
 * 只做通道接线；执行/档案/归档业务在 main-process/doubao-cli/*。
 * 运行态服务与窗口一律经 getter 调用时获取，避免加载时快照。
 */

const path = require('path');
const fs = require('fs');
const { ipcMain, shell, dialog } = require('electron');
const locate = require('../doubao-cli/locate');
const workspace = require('../doubao-cli/workspace');
const runner = require('../doubao-cli/runner');
const tasks = require('../doubao-cli/tasks');
const archive = require('../doubao-cli/archive');
const desktopArchive = require('../doubao-cli/desktop-archive');
const search = require('../doubao-cli/search');
const { enrichArtifactNames } = require('../doubao/artifact-names');

const ACTIVE = new Set(['running', 'starting', 'waiting_approval']);
const WATCH_MS = 5000;

function short(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim() || '豆包任务';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function isActive(status) {
  return ACTIVE.has(String(status || ''));
}

function registerDoubaoCliIPC(deps) {
  const { getService, getPetManager, getPanelWindow, getDoclibStore } = deps || {};
  const seen = new Map();
  let watchTimer = null;

  function serviceStatus() {
    const service = getService && getService();
    if (!service) return { installed: false, running: false, connected: false, enabled: false, pending: 0, tasks: [] };
    try { return service.getStatus(); } catch (_) { return null; }
  }

  function panelChanged(payload) {
    try {
      const w = getPanelWindow && getPanelWindow();
      if (w) w.send('doubao-cli:changed', payload || {});
    } catch (_) { /* 面板未打开 */ }
  }

  function petSend(payload) {
    try {
      const pet = getPetManager && getPetManager();
      if (pet && typeof pet.send === 'function') pet.send('pet:task-chip', payload);
    } catch (_) {}
  }

  function petNotify(kind, text) {
    try {
      const pet = getPetManager && getPetManager();
      pet && pet.bus && pet.bus.notify && pet.bus.notify(kind, text);
    } catch (_) {}
  }

  function petHappy(kind, text) {
    try {
      const pet = getPetManager && getPetManager();
      pet && pet.bus && pet.bus.happy && pet.bus.happy(kind, text);
    } catch (_) {}
  }

  /** 跨进程状态巡检：MCP/DSH 子进程发起的任务也能触发桌宠提醒 */
  function scan(notify) {
    const list = runner.listTasks(30);
    for (const t of list) {
      const prev = seen.get(t.id);
      seen.set(t.id, t.status);
      if (!notify || !prev || prev === t.status) continue;
      if (!isActive(prev)) continue;
      if (t.status === 'waiting_approval') {
        petNotify('doubao-cli', '豆包任务需要授权，打开小忆处理');
        petSend({ taskId: t.id, type: 'doubao-cli', text: '豆包任务需要授权' });
        continue;
      }
      if (isActive(t.status)) continue;
      petHappy('doubao-cli', `「${short(t.title, 16)}」跑完了 ✓`);
      petSend({ taskId: t.id, type: 'doubao-cli', text: `豆包：${short(t.title, 14)} ${t.status === 'done' ? '完成' : '已停止'}` });
    }
    if (notify) panelChanged({ event: 'scan' });
  }

  function startWatch() {
    if (watchTimer) return;
    scan(false);
    watchTimer = setInterval(() => { try { scan(true); } catch (_) {} }, WATCH_MS);
    if (watchTimer.unref) watchTimer.unref();
  }

  /** 解析产物路径：先看工作区内的副本，再回退到零拷贝归档登记的原始输出 */
  function resolveArtifact(found, rel) {
    const wanted = String(rel || '');
    if (!wanted) return null;
    const dir = found && found.task && (found.task.workspaceDir || found.task.cwd);
    if (dir) {
      const target = path.resolve(dir, wanted);
      if (workspace.isInside(dir, target)) {
        try {
          if (fs.statSync(target).isFile()) return target;
        } catch (_) { /* 工作区内没有副本，继续找 origin */ }
      }
    }
    const taskDir = found && found.taskDir;
    if (taskDir) {
      for (const a of tasks.readArtifacts(taskDir)) {
        if (String(a.rel || a.name || '') !== wanted) continue;
        if (a.origin) {
          try {
            if (fs.statSync(a.origin).isFile()) return a.origin;
          } catch (_) { /* 原文件已移动 */ }
        }
      }
    }
    return null;
  }

  const defs = [
    {
      channel: 'doubao-cli:status', kind: 'handle',
      fn: async (_e, p) => {
        // 有本地任务在跑时不探测 CLI（避免抢 runtime.lock），直接复用上次结果；
        // force=true 绕过 30 秒缓存，用于登录完成后手动刷新。
        const busy = runner.runningCount() > 0;
        const st = await locate.getStatusAsync({ skipProbe: busy, force: !!(p && p.force) });
        const desktop = serviceStatus();
        return {
          ...st,
          workRoot: workspace.getRoot(),
          running: runner.runningCount(),
          diskRunning: runner.countRunningFromDisk(),
          taskCount: workspace.listTaskDirs(1000).length,
          desktop: desktop
            ? {
                installed: desktop.installed,
                running: desktop.running,
                connected: desktop.connected,
                enabled: desktop.enabled,
                pending: desktop.pending,
                lastError: desktop.lastError,
              }
            : null,
        };
      },
    },
    {
      channel: 'doubao-cli:list', kind: 'handle',
      fn: (_e, p) => {
        const limit = Math.min(Math.max(Number(p && p.limit) || 30, 1), 500);
        const desktop = serviceStatus();
        return {
          tasks: runner.listTasks(limit),
          desktop: desktop && Array.isArray(desktop.tasks) ? desktop.tasks : [],
          desktopStatus: desktop
            ? { installed: desktop.installed, running: desktop.running, connected: desktop.connected, pending: desktop.pending, lastError: desktop.lastError }
            : null,
        };
      },
    },
    {
      channel: 'doubao-cli:detail', kind: 'handle',
      fn: (_e, p) => {
        const found = runner.getTask(p && p.taskId);
        if (!found) return { ok: false, error: 'NOT_FOUND' };
        const dir = found.taskDir;
        const items = dir ? tasks.readArtifacts(dir) : [];
        const outputs = dir ? tasks.readOutputs(dir, 20000) : { output: '', stderr: '' };
        return {
          ok: true,
          task: found.task,
          running: found.running,
          taskDir: dir,
          workspace: found.task && (found.task.workspaceDir || found.task.cwd),
          artifacts: items,
          output: found.stdout || outputs.output,
          stderr: found.stderr || outputs.stderr,
          files: dir
            ? {
                task: path.join(dir, 'task.json'),
                prompt: path.join(dir, 'prompt.md'),
                output: path.join(dir, 'output.md'),
                stderr: path.join(dir, 'stderr.log'),
                summary: path.join(dir, 'summary.md'),
                artifacts: path.join(dir, 'artifacts.json'),
              }
            : null,
        };
      },
    },
    {
      channel: 'doubao-cli:run', kind: 'handle',
      fn: async (_e, p) => {
        if (!p || p.confirmed !== true) return { ok: false, error: 'NEED_CONFIRM' };
        const res = await runner.run(p);
        if (res.ok) {
          seen.set(res.task.id, res.task.status);
          panelChanged({ taskId: res.task.id, event: 'started' });
        }
        return res;
      },
    },
    {
      channel: 'doubao-cli:cancel', kind: 'handle',
      fn: (_e, p) => {
        const r = runner.cancel(p && p.taskId);
        if (r.ok) panelChanged({ taskId: r.taskId, event: 'cancelled' });
        return r;
      },
    },
    {
      channel: 'doubao-cli:approve', kind: 'handle',
      fn: (_e, p) => {
        const r = runner.approve(p && p.taskId, !!(p && p.allow));
        if (r.ok) panelChanged({ taskId: r.taskId, event: 'approved' });
        else if (r.error === 'NOT_RUNNING' || r.error === 'NO_PENDING_APPROVAL') {
          return { ...r, hint: '该任务不在当前进程内，请在发起任务的会话中确认，或直接取消' };
        }
        return r;
      },
    },
    {
      channel: 'doubao-cli:archive', kind: 'handle',
      fn: (_e, p) => {
        const r = archive.archiveTask(p && p.taskId);
        if (r.ok) panelChanged({ taskId: r.taskId, event: 'archived' });
        return r;
      },
    },
    {
      channel: 'doubao-cli:delete', kind: 'handle',
      fn: async (_e, p) => {
        const id = String((p && p.taskId) || '').trim();
        if (!id) return { ok: false, error: 'NO_TASK_ID' };
        const found = runner.getTask(id);
        if (!found || !found.task) return { ok: false, error: 'NOT_FOUND' };
        if (found.running || isActive(found.task.status)) return { ok: false, error: 'RUNNING' };
        if (String(found.task.source || '') === 'desktop') {
          return { ok: false, error: 'EXTERNAL_RECORD', hint: '桌面端会话只支持从列表移除' };
        }
        const dir = workspace.findTaskDir(id);
        if (!dir) return { ok: false, error: 'NOT_FOUND' };
        try {
          await shell.trashItem(dir);
        } catch (e) {
          return { ok: false, error: 'TRASH_FAILED', message: e.message };
        }
        runner.forget(id);
        panelChanged({ taskId: id, event: 'deleted' });
        return { ok: true, taskId: id };
      },
    },
    {
      channel: 'doubao-cli:open', kind: 'handle',
      fn: async (_e, p) => {
        const found = runner.getTask(p && p.taskId);
        if (!found || !found.task) return { ok: false, error: 'NOT_FOUND' };
        const action = String((p && p.action) || 'workspace');
        if (action === 'taskDir') {
          const err = await shell.openPath(found.taskDir || '');
          return err ? { ok: false, error: err } : { ok: true };
        }
        if (action === 'artifact') {
          const target = resolveArtifact(found, p.rel);
          if (!target) return { ok: false, error: 'BAD_PATH' };
          if (p.reveal) { shell.showItemInFolder(target); return { ok: true }; }
          const err = await shell.openPath(target);
          return err ? { ok: false, error: err } : { ok: true };
        }
        if (action === 'summary') {
          const target = path.join(found.taskDir || '', 'summary.md');
          if (!fs.existsSync(target)) return { ok: false, error: 'NOT_FOUND' };
          const err = await shell.openPath(target);
          return err ? { ok: false, error: err } : { ok: true };
        }
        const dir = found.task.workspaceDir || found.task.cwd;
        const err = await shell.openPath(dir || '');
        return err ? { ok: false, error: err } : { ok: true };
      },
    },
    {
      channel: 'doubao-cli:open-link', kind: 'handle',
      fn: async (_e, p) => {
        const url = String((p && p.url) || '');
        if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'BAD_URL' };
        await shell.openExternal(url);
        return { ok: true };
      },
    },
    {
      channel: 'doubao-cli:pick-files', kind: 'handle',
      fn: async () => {
        const win = getPanelWindow && getPanelWindow();
        const r = await dialog.showOpenDialog(win || undefined, {
          title: '选择要交给豆包的文件或文件夹',
          buttonLabel: '添加',
          properties: ['openFile', 'openDirectory', 'multiSelections'],
        });
        if (r.canceled || !Array.isArray(r.filePaths)) return { ok: true, canceled: true, files: [] };
        const files = r.filePaths.map((p) => {
          let size = 0;
          try {
            const st = fs.statSync(p);
            size = st.isFile() ? st.size : 0;
          } catch (_) {}
          return { path: p, name: path.basename(p), size };
        });
        return { ok: true, canceled: false, files };
      },
    },
    {
      channel: 'doubao-cli:artifacts-search', kind: 'handle',
      fn: (_e, p) => search.searchArtifacts(p || {}),
    },
    {
      channel: 'doubao-cli:docs-search', kind: 'handle',
      fn: (_e, p) => {
        const store = getDoclibStore && getDoclibStore();
        return search.searchDocs(store, p || {});
      },
    },
    {
      channel: 'doubao-cli:open-path', kind: 'handle',
      fn: async (_e, p) => {
        const target = path.resolve(String((p && p.path) || ''));
        if (!workspace.isInside(workspace.getRoot(), target)) return { ok: false, error: 'BAD_PATH' };
        if (!fs.existsSync(target)) return { ok: false, error: 'NOT_FOUND' };
        if (p && p.reveal) { shell.showItemInFolder(target); return { ok: true }; }
        const err = await shell.openPath(target);
        return err ? { ok: false, error: err } : { ok: true };
      },
    },
    {
      channel: 'doubao-cli:archive-desktop', kind: 'handle',
      fn: async (_e, p) => {
        const sessionId = String((p && p.sessionId) || '');
        if (!sessionId) return { ok: false, error: 'NO_SESSION' };
        const s = serviceStatus();
        const task = s && Array.isArray(s.tasks) ? s.tasks.find((t) => String(t.id) === sessionId) : null;
        // 画布里的云文档标题只能从 iframe target 读，归档前补成真实文件名
        const artifacts = await enrichArtifactNames(
          (task && task.artifacts) || (p && p.artifacts) || []
        );
        const r = desktopArchive.archiveDesktopTask({
          sessionId,
          title: (task && task.title) || (p && p.title),
          running: !!(task && task.running),
          elapsed: task && task.elapsed,
          turns: task && task.turns,
          artifacts,
        });
        if (r.ok) panelChanged({ taskId: r.taskId, event: 'archived-desktop' });
        return r;
      },
    },
    {
      channel: 'doubao-cli:open-desktop', kind: 'handle',
      fn: async (_e, p) => {
        const service = getService && getService();
        if (!service) return { ok: false, error: 'NOT_READY' };
        const r = await service.openTask(p && p.sessionId);
        return r;
      },
    },
  ];

  for (const d of defs) {
    if (d.kind === 'handle') ipcMain.handle(d.channel, d.fn);
    else ipcMain.on(d.channel, d.fn);
  }

  const offEvent = runner.onEvent((ev) => {
    panelChanged({ event: ev.type, taskId: ev.task && ev.task.id });
  });
  startWatch();

  return function dispose() {
    offEvent();
    if (watchTimer) clearInterval(watchTimer);
    watchTimer = null;
    seen.clear();
    for (const d of defs) {
      if (d.kind === 'handle') ipcMain.removeHandler(d.channel);
      else ipcMain.removeListener(d.channel, d.fn);
    }
  };
}

module.exports = { registerDoubaoCliIPC };
