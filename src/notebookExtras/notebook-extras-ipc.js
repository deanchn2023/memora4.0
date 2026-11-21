'use strict';

/**
 * 记事本扩展 IPC：附件（粘贴任意文件）+ 文件夹（iPhone 式分组）
 *
 * 约定：所有通道统一返回 { success:boolean, ... }，失败带 error。
 * 与保险库解耦：附件仅落盘到 userData/notebook/attachments，不加密。
 */

const { app, ipcMain, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

function attachmentsRoot() {
  const root = path.join(app.getPath('userData'), 'notebook', 'attachments');
  if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  return root;
}

function attachmentDir(id) {
  return path.join(attachmentsRoot(), id);
}

function readMeta(id) {
  const file = path.join(attachmentDir(id), 'meta.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function findAttachmentFile(id) {
  const meta = readMeta(id);
  if (!meta) return null;
  const file = path.join(attachmentDir(id), meta.savedName || meta.name);
  return fs.existsSync(file) ? { file, meta } : null;
}

function ok(payload) {
  return { success: true, ...payload };
}
function fail(error) {
  return { success: false, error: String(error && error.message || error) };
}

/** 规整文件名，去除路径分隔，避免越权写入 */
function safeName(name) {
  const base = String(name || 'file').split(/[\\/]/).pop() || 'file';
  return base.replace(/[\x00-\x1f]/g, '_').slice(0, 180);
}

function register(deps = {}) {
  const getNotebook = deps.getNotebook || (() => null);

  // ---------- 导出笔记（Markdown） ----------

  ipcMain.handle('notebook:export-note', async (event, payload = {}) => {
    try {
      const defaultName = safeName(payload.defaultName || 'note').replace(/\.[^.]*$/, '') + '.md';
      const result = await dialog.showSaveDialog({
        title: 'Export note',
        defaultPath: defaultName,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (result.canceled || !result.filePath) return ok({ exported: false, canceled: true });
      fs.writeFileSync(result.filePath, String(payload.markdown || ''), 'utf8');
      return ok({ exported: true, path: result.filePath });
    } catch (e) {
      return fail(e);
    }
  });

  // ---------- 附件 ----------

  ipcMain.handle('notebook:save-attachment', (event, payload = {}) => {
    try {
      const id = 'att-' + Date.now() + '-' + Math.random().toString(36).substr(2, 8);
      const dir = path.join(attachmentsRoot(), id);
      fs.mkdirSync(dir, { recursive: true });

      const name = safeName(payload.name);
      const ext = (payload.ext || path.extname(name).replace(/^\./, '') || '').toLowerCase();
      const bytes = payload.bytes instanceof Uint8Array
        ? payload.bytes
        : new Uint8Array(payload.bytes || []);

      fs.writeFileSync(path.join(dir, name), Buffer.from(bytes));

      const attachment = {
        id,
        name,
        ext,
        size: bytes.length
      };
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ ...attachment, savedName: name }, null, 2));
      return ok({ attachment });
    } catch (e) {
      console.error('[Notebook] save-attachment error:', e);
      return fail(e);
    }
  });

  ipcMain.handle('notebook:open-attachment', (event, payload) => {
    try {
      const id = typeof payload === 'string' ? payload : payload && payload.id;
      const found = findAttachmentFile(id);
      if (!found) return fail('attachment not found');
      const errMsg = shell.openPath(found.file);
      if (errMsg) return fail(errMsg);
      return ok();
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:attachment-dataurl', (event, payload) => {
    try {
      const id = typeof payload === 'string' ? payload : payload && payload.id;
      const found = findAttachmentFile(id);
      if (!found) return fail('attachment not found');
      const buf = fs.readFileSync(found.file);
      const mime = (found.meta && found.meta.mime) || guessMime(found.meta && found.meta.ext);
      return ok({ id, dataUrl: `data:${mime};base64,${buf.toString('base64')}` });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:attachment-bytes', (event, payload) => {
    try {
      const id = typeof payload === 'string' ? payload : payload && payload.id;
      const found = findAttachmentFile(id);
      if (!found) return fail('attachment not found');
      const buf = fs.readFileSync(found.file);
      const mime = (found.meta && found.meta.mime) || guessMime(found.meta && found.meta.ext);
      return ok({ id, bytes: new Uint8Array(buf), mime, size: buf.length });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:delete-attachment', (event, payload) => {
    try {
      const id = typeof payload === 'string' ? payload : payload && payload.id;
      const dir = attachmentDir(id);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      return ok();
    } catch (e) {
      return fail(e);
    }
  });

  // ---------- 文件夹 ----------

  ipcMain.handle('notebook:folders-list', () => {
    try {
      return ok({ folders: getNotebook() ? getNotebook().listFolders() : [] });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:folder-create', (event, payload = {}) => {
    try {
      const nb = getNotebook();
      if (!nb) return fail('notebook unavailable');
      const folder = nb.createFolder(payload.noteIds || [], payload.name || '');
      return ok({ folder });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:folder-add-notes', (event, payload = {}) => {
    try {
      const nb = getNotebook();
      const folder = nb.addNotesToFolder(payload.folderId, payload.noteIds || []);
      if (!folder) return fail('folder not found');
      return ok({ folder });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:folder-remove-note', (event, payload = {}) => {
    try {
      const nb = getNotebook();
      const folder = nb.removeNoteFromFolder(payload.folderId, payload.noteId);
      return ok({ folder });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:folder-rename', (event, payload = {}) => {
    try {
      const nb = getNotebook();
      const folder = nb.renameFolder(payload.folderId, payload.name);
      if (!folder) return fail('folder not found');
      return ok({ folder });
    } catch (e) {
      return fail(e);
    }
  });

  ipcMain.handle('notebook:folder-delete', (event, payload = {}) => {
    try {
      const nb = getNotebook();
      const done = nb.deleteFolder(payload.folderId);
      if (!done) return fail('folder not found');
      return ok();
    } catch (e) {
      return fail(e);
    }
  });
}

function guessMime(ext) {
  const map = {
    // images
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
    heic: 'image/heic', heif: 'image/heif',
    // video
    mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime',
    webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
    wmv: 'video/x-ms-wmv', flv: 'video/x-flv', '3gp': 'video/3gpp',
    // audio
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
    aiff: 'audio/aiff', aif: 'audio/aiff', wma: 'audio/x-ms-wma'
  };
  return map[(ext || '').toLowerCase()] || 'application/octet-stream';
}

module.exports = { register };
