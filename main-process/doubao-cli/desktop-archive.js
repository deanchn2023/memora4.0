'use strict';

/**
 * 豆包工作「桌面端任务」归档（纯 Node）
 *
 * 零拷贝：只把桌面端会话的原始输出登记到任务档案，不复制文件、不生成摘要 md。
 *
 *  - 本地文件：artifacts.json 记录 origin 绝对路径，打开时直接打开原文件
 *  - 网络链接（飞书文档 / 下载链接等）：只记录 url，不下载、不携带登录态
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const workspace = require('./workspace');
const tasks = require('./tasks');
const queue = require('./queue');

function taskIdFor(sessionId) {
  return 'dbw_' + String(sessionId || '').replace(/[^\w-]/g, '').slice(0, 40);
}

/** 从 DOM 产物里解析本地绝对路径（支持 file:// / ~/ / Windows 盘符） */
function resolveLocalPath(raw) {
  let p = String(raw || '').trim();
  if (!p) return null;
  if (/^file:\/\//i.test(p)) {
    try {
      p = decodeURIComponent(new URL(p).pathname);
    } catch (_) {
      return null;
    }
  }
  if (/^~[/\\]/.test(p)) p = path.join(os.homedir(), p.slice(2));
  if (/^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/')) return p;
  return null;
}

function safeName(name, fallback) {
  const base = path.basename(String(name || '').replace(/[\\/]+/g, '_')).replace(/[\u0000-\u001f]/g, '').trim();
  return (base || fallback || 'output').slice(0, 120);
}

/** 只登记原始输出，不落副本 */
function collectArtifacts(artifacts) {
  const items = [];
  const seen = new Set();
  for (const a of artifacts || []) {
    if (!a || (!a.url && !a.name)) continue;
    const rawUrl = String(a.url || '').trim();
    const localPath = resolveLocalPath(rawUrl);
    if (localPath) {
      let st = null;
      try { st = fs.statSync(localPath); } catch (_) { /* 原文件已移动：退化为链接记录 */ }
      if (st && st.isFile()) {
        if (seen.has(`p:${localPath}`)) continue;
        seen.add(`p:${localPath}`);
        items.push({
          rel: safeName(a.name || path.basename(localPath)),
          origin: localPath,
          size: st.size,
          mtime: st.mtimeMs,
          hash: null,
          change: 'linked',
          source: 'desktop',
          external: false,
        });
        continue;
      }
    }
    const key = `u:${rawUrl || a.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      rel: safeName(a.name, '输出物'),
      external: true,
      url: rawUrl || null,
      kind: a.kind || 'link',
      source: 'desktop',
    });
  }
  return items;
}

/**
 * 归档一个桌面端任务
 * @param {{sessionId:string,title?:string,running?:boolean,elapsed?:number,turns?:number,artifacts?:Array}} input
 */
function archiveDesktopTask(input) {
  const sessionId = String((input && input.sessionId) || '').trim();
  if (!sessionId) return { ok: false, error: 'NO_SESSION' };

  const title = String((input && input.title) || sessionId).replace(/\s+/g, ' ').trim().slice(0, 120);
  const id = taskIdFor(sessionId);
  const existing = workspace.findTaskDir(id);
  const created = existing
    ? { dir: existing, workspace: path.join(existing, 'workspace'), name: path.basename(existing) }
    : workspace.createTaskDir(`桌面端-${title}`, id);
  fs.mkdirSync(created.workspace, { recursive: true });

  const items = collectArtifacts(input && input.artifacts);
  // 豆包工作只把「当前打开会话」的产物放进采样结果；
  // 对其它会话点重新归档会拿到空列表，此时保留已连接的原始输出，避免覆盖丢失
  const existingItems = existing ? tasks.readArtifacts(existing) : [];
  if (!items.length && existingItems.length) {
    return {
      ok: true,
      taskId: id,
      taskDir: existing,
      artifactsCount: existingItems.length,
      linked: existingItems.filter((x) => x.origin).length,
      links: existingItems.filter((x) => x.external).length,
      kept: true,
      indexQueued: false,
    };
  }

  const now = new Date().toISOString();
  const elapsedText = Number.isFinite(Number(input && input.elapsed))
    ? `${Math.round(Number(input.elapsed) / 1000)} 秒`
    : '-';
  const record = {
    id,
    title,
    prompt: `[豆包工作 · 桌面端] ${title}`,
    source: 'desktop',
    sessionId,
    model: null,
    permissionMode: 'desktop',
    cwd: created.workspace,
    workspaceDir: created.workspace,
    status: input && input.running ? 'running' : 'done',
    createdAt: now,
    startedAt: now,
    finishedAt: input && input.running ? null : now,
    exitCode: null,
    signal: null,
    durationMs: Number(input && input.elapsed) || null,
    timeoutMs: null,
    stdoutBytes: 0,
    stderrBytes: 0,
    artifactsCount: items.length,
    outputExcerpt: `桌面端任务 · 用时 ${elapsedText} · 轮次 ${(input && input.turns) || '-'}`,
    archived: true,
    archivedAt: now,
    error: null,
  };

  try {
    tasks.writeArtifacts(created.dir, items);
    tasks.writeRecord(created.dir, record);
  } catch (e) {
    return { ok: false, error: 'WRITE_FAILED', message: e.message };
  }

  const q = queue.enqueue(created.dir);
  return {
    ok: true,
    taskId: id,
    taskDir: created.dir,
    artifactsCount: items.length,
    linked: items.filter((x) => x.origin).length,
    links: items.filter((x) => x.external).length,
    indexQueued: q.ok,
  };
}

module.exports = { archiveDesktopTask, resolveLocalPath, taskIdFor };
