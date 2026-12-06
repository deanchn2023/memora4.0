'use strict';

/**
 * 知识视频制作 IPC（video:* 生产相关通道）
 *
 * 所有 handler 捕获异常，只向渲染层返回 { ok, ... } 或 { ok:false, error }。
 * 重试创建必须显式 confirm === true，避免误触发非幂等创建。
 */

const path = require('path');
const fs = require('fs');
const { isConfirmed } = require('./options');

const CHANNELS = [
  'video:start-production',
  'video:stop-tracking',
  'video:resume-tracking',
  'video:retry-create',
  'video:reply-remote',
  'video:download-output',
  'video:export-output',
  'video:open-output',
  'video:run-qa',
  'video:new-version'
];

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readPayload(payload) {
  if (payload === undefined || payload === null) return {};
  return isPlainObject(payload) ? payload : null;
}

function registerProduction(ctx = {}) {
  const { ipcMain, store, production, shell, qa, dialog, getMainWindow, log } = ctx;
  const logger = log && typeof log.error === 'function' ? log : console;

  function handle(channel, fn) {
    ipcMain.handle(channel, async (_event, payload) => {
      try {
        return await fn(payload);
      } catch (e) {
        if (e && e.code === 'INVALID_ID') return fail('INVALID_ID', '项目 ID 非法');
        logger.error(`[Video] ${channel} 失败:`, e && e.message ? e.message : e);
        return fail((e && e.code) || 'INTERNAL', '视频操作失败，请稍后重试');
      }
    });
  }

  handle('video:start-production', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    if (!isConfirmed(project)) return fail('CONFIRM_REQUIRED', '请先确认视频参数');
    return production.start(p.id);
  });

  handle('video:stop-tracking', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    return production.stop(p.id);
  });

  handle('video:resume-tracking', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    return production.resume(p.id);
  });

  handle('video:retry-create', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (p.confirm !== true) return fail('CONFIRM_REQUIRED', '请确认后重试创建会话');
    return production.retryCreate(p.id);
  });

  handle('video:reply-remote', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (typeof p.text !== 'string') return fail('INVALID_PAYLOAD', '回复内容格式不正确');
    return production.reply(p.id, p.text);
  });

  handle('video:download-output', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (p.url !== undefined && typeof p.url !== 'string') {
      return fail('INVALID_PAYLOAD', '下载链接格式不正确');
    }
    return production.downloadOutput(p.id, p.url || '');
  });

  handle('video:export-output', async (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const outputs = Array.isArray(project.outputs) ? project.outputs : [];
    const target = p.version == null
      ? outputs[outputs.length - 1]
      : outputs.find((item) => Number(item && item.version) === Number(p.version));
    if (!target || typeof target.file !== 'string' || !target.file.trim()) {
      return fail('NO_OUTPUT', '暂无可下载的视频');
    }
    let outputsDir;
    let file;
    try {
      outputsDir = path.resolve(store.getProjectDir(project.id), 'outputs');
      file = path.resolve(target.file);
    } catch (_) {
      return fail('INVALID_PATH', '视频路径非法');
    }
    if (file !== outputsDir && !file.startsWith(`${outputsDir}${path.sep}`)) {
      return fail('INVALID_PATH', '视频路径非法');
    }
    if (!fs.existsSync(file)) return fail('NO_OUTPUT', '本地成片文件不存在');
    if (!dialog || typeof dialog.showSaveDialog !== 'function') {
      return fail('DIALOG_UNAVAILABLE', '无法打开文件保存对话框');
    }
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    const parent = win && !win.isDestroyed() ? win : undefined;
    const picked = await dialog.showSaveDialog(parent, {
      title: '保存视频',
      defaultPath: path.basename(file),
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }]
    });
    if (!picked || picked.canceled || !picked.filePath) return { ok: true, canceled: true };
    fs.copyFileSync(file, picked.filePath);
    return { ok: true, path: picked.filePath };
  });

  handle('video:open-output', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const outputs = Array.isArray(project.outputs) ? project.outputs : [];
    const latest = outputs.length ? outputs[outputs.length - 1] : null;
    if (!latest || typeof latest.file !== 'string' || !latest.file.trim()) {
      return fail('NO_OUTPUT', '暂无可打开的视频');
    }

    let outputsDir;
    let file;
    try {
      outputsDir = path.resolve(store.getProjectDir(project.id), 'outputs');
      file = path.resolve(latest.file);
    } catch (_) {
      return fail('INVALID_PATH', '视频路径非法');
    }
    if (file !== outputsDir && !file.startsWith(`${outputsDir}${path.sep}`)) {
      return fail('INVALID_PATH', '视频路径非法');
    }
    if (!shell) return fail('SHELL_UNAVAILABLE', '系统文件操作不可用');

    if (p.reveal === true) {
      if (typeof shell.showItemInFolder !== 'function') {
        return fail('SHELL_UNAVAILABLE', '系统文件操作不可用');
      }
      shell.showItemInFolder(file);
      return { ok: true, file };
    }
    if (typeof shell.openPath !== 'function') return fail('SHELL_UNAVAILABLE', '系统文件操作不可用');
    return Promise.resolve(shell.openPath(file)).then((error) => (
      error ? fail('OPEN_FAILED', String(error)) : { ok: true, file }
    ));
  });

  handle('video:run-qa', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (!qa || typeof qa.run !== 'function') return fail('QA_UNAVAILABLE', '质检服务不可用');
    return qa.run(p.id);
  });

  handle('video:new-version', (payload) => {
    const p = readPayload(payload);
    if (!p) return fail('INVALID_PAYLOAD', '参数格式不正确');
    const project = store.get(p.id);
    if (!project) return fail('NOT_FOUND', '项目不存在');
    const outputs = Array.isArray(project.outputs) ? project.outputs.slice() : [];
    if (project.status !== 'completed' || !outputs.length) {
      return fail('NOT_READY', '仅已完成的成片可以生成新一版');
    }
    const note = typeof p.note === 'string' ? p.note.trim().slice(0, 2000) : '';
    if (!note) return fail('NOTE_REQUIRED', '请填写本版修改要求');

    const versions = Array.isArray(project.versions) ? project.versions.slice() : [];
    const version = versions.reduce((max, item) => Math.max(max, Number(item && item.version) || 0), 0) + 1;
    const session = project.session && typeof project.session === 'object' ? project.session : {};
    versions.push({
      version,
      outputs,
      createdAt: new Date().toISOString(),
      sessionId: String(session.id || '')
    });

    const brief = Object.assign({}, project.brief || {}, {
      revisionNote: note,
      revisionAt: new Date().toISOString()
    });
    // 只重置项目状态；磁盘上的旧成片文件必须保留，供版本列表回看
    const updated = store.update({
      id: project.id,
      patch: {
        versions,
        brief,
        status: 'draft',
        step: 5,
        session: null,
        receipt: null,
        messages: [],
        activities: [],
        artifacts: [],
        qa: null,
        outputs: [],
        result: null
      }
    });
    if (!updated) return fail('NOT_FOUND', '项目不存在');
    const detail = `归档第 ${version} 版（${outputs.length} 个成片），旧文件保留`;
    const finalProject = store.appendDecision(project.id, { action: 'new-version', detail }) || updated;
    return { ok: true, project: finalProject };
  });

  return function dispose() {
    for (const channel of CHANNELS) {
      try { ipcMain.removeHandler(channel); } catch (_) { /* ignore */ }
    }
  };
}

module.exports = { registerProduction, CHANNELS };
