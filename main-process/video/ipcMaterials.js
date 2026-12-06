'use strict';

/**
 * 需求素材选择 / 导入 IPC
 *
 * - 选择素材会立即复制到项目 assets 并返回文件元数据；
 * - 补充文档只返回路径，由「生成新一版」确认时统一导入；
 * - 所有 handler 通过注入的 fail/readPayload 返回统一错误结构。
 */

const materials = require('./materials');

function registerMaterialIpc({ handle, dialog, store, getUserData, logger, fail, readPayload }) {
  function importMaterialPaths(id, paths) {
    return materials.importFiles({ getUserData, id, paths, log: logger });
  }

  handle('video:pick-materials', async (payload) => {
    const p = readPayload(payload);
    if (!p || !p.id) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (!store.get(p.id)) return fail('NOT_FOUND', '项目不存在');
    let picked;
    try {
      picked = await dialog.showOpenDialog({
        title: '选择素材文件',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '文档', extensions: ['md', 'markdown', 'txt', 'json', 'csv', 'html', 'htm', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx'] },
          { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'heic'] },
          { name: '视频', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'] },
          { name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'] }
        ]
      });
    } catch (e) {
      logger.error('[Video] 选择素材失败:', (e && e.name) || 'Error');
      return fail('DIALOG_UNAVAILABLE', '无法打开文件选择器');
    }
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths.length) {
      return { ok: true, canceled: true, files: [] };
    }
    const result = importMaterialPaths(p.id, picked.filePaths);
    if (!result.ok) return fail(result.error.code, result.error.message);
    return { ok: true, files: result.files };
  });

  handle('video:add-material-paths', (payload) => {
    const p = readPayload(payload);
    if (!p || !p.id) return fail('INVALID_PAYLOAD', '参数格式不正确');
    if (!store.get(p.id)) return fail('NOT_FOUND', '项目不存在');
    const result = importMaterialPaths(p.id, Array.isArray(p.paths) ? p.paths : []);
    if (!result.ok) return fail(result.error.code, result.error.message);
    return { ok: true, files: result.files };
  });

  /** 仅选择补充文档路径（不立即导入），供「生成新一版」对话框在确认时统一入库 */
  handle('video:pick-revision-docs', async () => {
    let picked;
    try {
      picked = await dialog.showOpenDialog({
        title: '选择补充文档',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '文档', extensions: ['md', 'markdown', 'txt', 'json', 'csv', 'html', 'htm', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx'] }
        ]
      });
    } catch (e) {
      logger.error('[Video] 选择补充文档失败:', (e && e.name) || 'Error');
      return fail('DIALOG_UNAVAILABLE', '无法打开文件选择器');
    }
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths.length) {
      return { ok: true, canceled: true, paths: [] };
    }
    return { ok: true, paths: picked.filePaths };
  });
}

module.exports = { registerMaterialIpc };
