// ============================================================
// notebook.js - 记事本 IPC 收敛层（主进程）
//
// 所有 notebook* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：
//   { getNotebook, getVectorQueue, petHappy, getFeedbackLogger, getAuthState,
//     isServerImagePath, serverPathToLocalFilename, getAuthServer,
//     syncApiRequest, deleteNoteImage }
// 注意：
//   1. notebook / vectorQueue / feedbackLogger 在 main.js whenReady 内晚于
//      本模块注册初始化，各 handler 运行时经 getter 取实时实例，禁止快照。
//   2. authState 在登录/注销时会被整体重新赋值，用 getter 代理桥接。
//   3. 图片同步相关 5 个 helper 属于 sync 域（main.js 保留定义），本模块仅调用。
//   4. 通用通道 get-user-data-path 与本域无关，保留在 main.js。
// ============================================================
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

let ctx = {};

// 实时登录态桥（authState 在 main.js 中会被登录/注销重新赋值）
const authState = {
  get isLoggedIn() {
    const s = ctx.getAuthState && ctx.getAuthState();
    return !!(s && s.isLoggedIn);
  },
  get token() {
    const s = ctx.getAuthState && ctx.getAuthState();
    return s ? s.token : null;
  }
};

// 桌宠反馈桥（与 petThinking 同类，异常静默）
function petHappy(kind, bubble) {
  try { ctx.petHappy && ctx.petHappy(kind, bubble); } catch (_) {}
}

// sync 域图片 helper 桥（定义保留在 main.js，供 sync 主流程共用）
function isServerImagePath(imagePath) { return ctx.isServerImagePath(imagePath); }
function serverPathToLocalFilename(serverPath) { return ctx.serverPathToLocalFilename(serverPath); }
function getAuthServer() { return ctx.getAuthServer(); }
function syncApiRequest(reqPath, options) { return ctx.syncApiRequest(reqPath, options); }
function deleteNoteImage(imageId) { return ctx.deleteNoteImage(imageId); }

// 判断富文本是否含可见正文（纯标签/空段落/换行都算空）
function htmlHasVisibleContent(html) {
  const raw = String(html || '');
  if (!raw.trim()) return false;
  const text = raw
    .replace(/<img\b[^>]*>/gi, 'IMG')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
  return text.trim().length > 0;
}

function register(deps) {
  ctx = deps || {};

  ipcMain.handle('notebook-add-note', async (event, note) => {
    const notebook = ctx.getNotebook();
    const vectorQueue = ctx.getVectorQueue && ctx.getVectorQueue();
    if (!notebook) return { success: false };
    const result = notebook.addNote(note);
    // addNote 返回 null 表示当天重复内容
    if (!result) return { success: true, duplicate: true, note: null };
    // v3.1: 异步向量化
    vectorQueue?.enqueue('upsert', 'notes', result);
    petHappy('note-save', '已记下 ✓'); // 桌面宠物：手动保存记事本 → 开心（核心反馈恒开）
    return { success: true, note: result };
  });

  // 保存语音录音到记事本持久目录（userData/notebook/audio），返回绝对路径
  ipcMain.handle('notebook:save-audio', async (event, payload) => {
    try {
      const bytes = payload?.bytes;
      if (!bytes || !bytes.length) return { success: false, error: 'empty audio' };
      const ext = payload.ext === 'mp4' || payload.ext === 'm4a' ? payload.ext : 'webm';
      const audioDir = path.join(app.getPath('userData'), 'notebook', 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      const fileName = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const fullPath = path.join(audioDir, fileName);
      fs.writeFileSync(fullPath, Buffer.from(bytes));
      console.log('[Notebook] Audio saved:', fullPath, `(${(bytes.length / 1024).toFixed(1)}KB)`);
      petHappy('voice-save', '语音已记下 ✓'); // 桌面宠物：语音记事落盘 → 开心（核心反馈恒开）
      return { success: true, path: fullPath, size: bytes.length };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('notebook-search', async (event, query) => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { notes: [] };
    return { notes: notebook.searchNotes(query) };
  });

  ipcMain.handle('notebook-get-notes', async (event, category) => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { notes: [] };
    return { notes: notebook.getNotesByCategory(category) };
  });

  // 读取记事本图片（返回 base64 data URL，前端直接用 <img src=...>）
  ipcMain.handle('notebook:get-image', async (event, imagePath) => {
    try {
      if (!imagePath || imagePath.includes('..')) return { success: false, error: 'Invalid path' };

      // 服务端路径格式: "user_xxx/filename.png" → 尝试读取本地缓存 images/sync_filename.png
      let localImagePath = imagePath;
      if (isServerImagePath(imagePath)) {
        const localFilename = serverPathToLocalFilename(imagePath);
        localImagePath = `images/${localFilename}`;

        // 如果本地缓存不存在，尝试从服务端下载
        const fullLocalPath = path.join(app.getPath('userData'), 'notebook', localImagePath);
        if (!fs.existsSync(fullLocalPath)) {
          if (authState.isLoggedIn) {
            let downloaded = false;
            const server = getAuthServer();
            const baseUrl = server.configUrl || server.authUrl;

            // 方式1：通过静态 URL 直接下载（无需认证，express.static 公开访问）
            try {
              const staticUrl = `${baseUrl}/memora/uploads/note-images/${imagePath}`;
              console.log('[Notebook] Downloading image from server (static):', staticUrl.substring(0, 80) + '...');
              const res = await fetch(staticUrl, { signal: AbortSignal.timeout(15000) });
              if (res.ok) {
                const buffer = Buffer.from(await res.arrayBuffer());
                if (buffer.length > 100) {  // 忽略损坏的小文件
                  fs.mkdirSync(path.dirname(fullLocalPath), { recursive: true });
                  fs.writeFileSync(fullLocalPath, buffer);
                  console.log('[Notebook] ✅ Image downloaded (static):', imagePath, `(${(buffer.length / 1024).toFixed(1)}KB)`);
                  downloaded = true;
                } else {
                  console.warn('[Notebook] Downloaded image too small (likely corrupted):', buffer.length, 'bytes');
                }
              } else {
                console.warn('[Notebook] Static download failed:', res.status, '- trying authenticated API...');
              }
            } catch (downloadErr) {
              console.warn('[Notebook] Static download error:', downloadErr.message, '- trying authenticated API...');
            }

            // 方式2：静态 URL 404 时，fallback 到带认证的 download API
            // 通过 server_path 查询图片 ID，再通过 /notes/images/:id/download 下载
            if (!downloaded) {
              try {
                console.log('[Notebook] Trying authenticated API for image:', imagePath);
                // 先通过 server_path 查找图片元数据（必须用 GET，syncApiRequest 默认是 POST）
                const listResult = await syncApiRequest(`/notes/images?limit=50`, { method: 'GET' });
                if (listResult.ok && listResult.images) {
                  const imgMeta = listResult.images.find(img => img.server_path === imagePath);
                  if (imgMeta) {
                    // 通过 image_id + JWT 认证下载
                    const downloadUrl = `${baseUrl}/memora/sync/notes/images/${imgMeta.id}/download`;
                    const downloadRes = await fetch(downloadUrl, {
                      headers: { 'Authorization': `Bearer ${authState.token}` },
                      signal: AbortSignal.timeout(15000)
                    });
                    if (downloadRes.ok) {
                      const buffer = Buffer.from(await downloadRes.arrayBuffer());
                      if (buffer.length > 100) {
                        fs.mkdirSync(path.dirname(fullLocalPath), { recursive: true });
                        fs.writeFileSync(fullLocalPath, buffer);
                        console.log('[Notebook] ✅ Image downloaded (authenticated API):', imagePath, `(${(buffer.length / 1024).toFixed(1)}KB)`);
                        downloaded = true;
                      }
                    } else {
                      console.warn('[Notebook] Authenticated API download failed:', downloadRes.status);
                    }
                  } else {
                    console.warn('[Notebook] Image metadata not found on server:', imagePath);
                  }
                }
              } catch (apiErr) {
                console.warn('[Notebook] Authenticated API download error:', apiErr.message);
              }
            }

            if (!downloaded) {
              return { success: false, error: 'Image download failed (static + API)', isServerPath: true };
            }
          } else {
            console.warn('[Notebook] Image not cached and not logged in:', imagePath);
            return { success: false, error: 'Image not cached, sync first', isServerPath: true };
          }
        }
      }

      const fullPath = path.join(app.getPath('userData'), 'notebook', localImagePath);
      if (!fs.existsSync(fullPath)) return { success: false, error: 'File not found' };
      const buffer = fs.readFileSync(fullPath);
      const base64 = buffer.toString('base64');
      const dataUrl = `data:image/png;base64,${base64}`;
      return { success: true, dataUrl, size: buffer.length };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('notebook-get-note', async (event, id) => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { note: null };
    const note = notebook.getNoteById(id);
    return { note: note };
  });

  ipcMain.handle('notebook-update-note', async (event, id, updates) => {
    const notebook = ctx.getNotebook();
    const feedbackLogger = ctx.getFeedbackLogger && ctx.getFeedbackLogger();
    const vectorQueue = ctx.getVectorQueue && ctx.getVectorQueue();
    if (!notebook) return { success: false };
    // 数据保护兜底：禁止用「空正文」覆盖已有非空笔记。
    // 历史上剪贴板自动建的纯文本笔记在编辑器中 htmlContent 空挂载，失焦/返回自动保存
    // 会把 content 清空。前端已修复，这里作为所有入口的最后防线（清空正文请用删除）。
    try {
      if (updates && Object.prototype.hasOwnProperty.call(updates, 'content')) {
        const existing = notebook.getNoteById(id);
        const incomingText = String(updates.content || '').trim();
        const htmlHasText = htmlHasVisibleContent(updates.htmlContent);
        if (existing && String(existing.content || '').trim() && !incomingText && !htmlHasText) {
          // 空正文（例如编辑器空挂载后失焦自动保存）绝不覆盖已有内容
          delete updates.content;
          delete updates.htmlContent;
          console.warn('[Notebook] 拒绝空正文覆盖已有内容，已保留原正文 id=', id);
        } else if (incomingText && Object.prototype.hasOwnProperty.call(updates, 'htmlContent') && !htmlHasText) {
          // 正文有内容但富文本为空：删除空 htmlContent，避免列表预览/编辑器被空 HTML 遮蔽
          delete updates.htmlContent;
        }
      }
    } catch (e) { /* 保护逻辑异常不阻断正常更新 */ }
    const result = notebook.updateNote(id, updates);
    // 反馈闭环：分类变更记录
    if (result && feedbackLogger && updates.category) {
      const note = notebook.getNoteById(id);
      if (note && note.analysis) {
        feedbackLogger.recordFeedback({
          module: 'clipboard_analysis',
          action: 'edit',
          trace_id: note.analysis.traceId || null,
          ai_output: {
            category: note.analysis.tags ? note.analysis.tags.join(',') : '',
            is_task: note.analysis.isTask,
            needs_recommendation: note.analysis.needsRecommendation
          },
          user_final: { category: updates.category },
          context: { source_input: note.content?.substring(0, 100) },
          reason: updates.category !== (note.analysis.isTask ? 'task' : 'general') ? '用户调整了分类' : '更新笔记'
        });
      }
    }
    // v3.1: 异步向量化更新
    if (result) vectorQueue?.enqueue('upsert', 'notes', result);
    return { success: result !== null, note: result };
  });

  ipcMain.handle('notebook-get-related', async (event, noteId, limit = 3) => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { notes: [] };
    try {
      const notes = notebook.getRelatedNotes(noteId, limit);
      return { notes };
    } catch (e) {
      return { notes: [] };
    }
  });

  ipcMain.handle('notebook-delete-note', async (event, id, reason) => {
    const notebook = ctx.getNotebook();
    const feedbackLogger = ctx.getFeedbackLogger && ctx.getFeedbackLogger();
    const vectorQueue = ctx.getVectorQueue && ctx.getVectorQueue();
    if (!notebook) return { success: false };
    // 反馈闭环：删除笔记 = AI 判定有误
    const note = notebook.getNoteById(id);
    if (note && feedbackLogger && note.analysis) {
      feedbackLogger.recordFeedback({
        module: 'clipboard_analysis',
        action: 'reject',
        trace_id: note.analysis.traceId || null,
        ai_output: {
          is_valid_info: true,
          is_task: note.analysis.isTask,
          category: note.category,
          needs_recommendation: note.analysis.needsRecommendation,
          tags: note.analysis.tags
        },
        user_final: { is_valid_info: false },
        context: { source_input: note.content?.substring(0, 100) },
        reason: reason || '用户删除了该笔记（AI 不应保存此内容）'
      });
      console.log('[Feedback] Note deleted - recorded as negative example');
    }

    // 图片笔记：同时删除服务端图片
    if (note && (note.category === 'image' || note.imagePath)) {
      try {
        if (isServerImagePath(note.imagePath)) {
          // 服务端路径，需要通过 API 查找图片 ID 并删除
          const imgListResult = await syncApiRequest(`/notes/images?note_id=${id}&limit=1`, { method: 'GET' });
          if (imgListResult.ok && imgListResult.images?.length > 0) {
            const imgId = imgListResult.images[0].id;
            await deleteNoteImage(imgId);
            console.log('[Sync] Server image deleted for note', id, 'imageId:', imgId);
          }
        }
        // 删除本地图片文件
        if (note.imagePath) {
          const localAbsPath = path.join(app.getPath('userData'), 'notebook', note.imagePath);
          if (fs.existsSync(localAbsPath)) {
            fs.unlinkSync(localAbsPath);
            console.log('[Sync] Local image deleted:', note.imagePath);
          }
        }
      } catch (e) {
        console.warn('[Sync] Failed to delete image for note', id, ':', e.message);
      }
    }

    const result = notebook.deleteNote(id);
    // v3.1: 异步删除向量
    vectorQueue?.enqueue('delete', 'notes', { id });
    return { success: result !== null };
  });

  ipcMain.handle('notebook-delete-notes-by-category', async (event, category) => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { success: false };
    const deletedCount = notebook.deleteNotesByCategory(category);
    return { success: true, deletedCount };
  });

  ipcMain.handle('notebook-get-stats', async () => {
    const notebook = ctx.getNotebook();
    if (!notebook) return {};
    return notebook.getStats();
  });

  // 自定义分类配置
  ipcMain.handle('notebook-get-categories', async () => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { categories: {} };
    return { categories: notebook.getCustomCategories() };
  });

  ipcMain.handle('notebook-save-categories', async (event, categories) => {
    const notebook = ctx.getNotebook();
    if (!notebook) return { success: false };
    notebook.saveCustomCategories(categories);
    return { success: true };
  });

  // 笔记导出为 Markdown
  ipcMain.handle('notebook-export-markdown', async (event, { noteIds, defaultName }) => {
    const notebook = ctx.getNotebook();
    const mainWindow = ctx.getMainWindow();
    try {
      const { dialog } = require('electron');
      const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出笔记为 Markdown',
        defaultPath: defaultName || 'notes.md',
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      });
      if (result.canceled) return { success: false, canceled: true };

      // 收集笔记数据
      const notes = [];
      for (const id of noteIds) {
        const note = notebook.getNoteById(id);
        if (note) notes.push(note);
      }

      if (notes.length === 0) return { success: false, error: '未找到笔记' };

      // 生成 Markdown 内容
      let md = '';
      if (notes.length === 1) {
        // 单条笔记
        const n = notes[0];
        md = `# ${n.title || '无标题'}\n\n`;
        md += n.content + '\n\n';
        md += `---\n`;
        md += `- 分类：${n.category || '未分类'}\n`;
        md += `- 创建时间：${new Date(n.createdAt).toLocaleString('zh-CN')}\n`;
        if (n.tags && n.tags.length) md += `- 标签：${n.tags.join(', ')}\n`;
      } else {
        // 多条笔记合并
        md = `# 笔记合集（${notes.length} 条）\n\n`;
        md += `> 导出时间：${new Date().toLocaleString('zh-CN')}\n\n`;
        md += `---\n\n`;
        notes.forEach((n, i) => {
          md += `## ${i + 1}. ${n.title || '无标题'}\n\n`;
          md += n.content + '\n\n';
          md += `*分类：${n.category || '未分类'} | 创建：${new Date(n.createdAt).toLocaleString('zh-CN')}*\n\n`;
          if (i < notes.length - 1) md += `---\n\n`;
        });
      }

      fs.writeFileSync(result.filePath, md, 'utf-8');
      return { success: true, filePath: result.filePath, count: notes.length };
    } catch (e) {
      console.error('[Notebook] Export error:', e);
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register };
