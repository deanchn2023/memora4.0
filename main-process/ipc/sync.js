// ============================================================
// sync.js - 云端同步 IPC 收敛层（主进程）
//
// sync:* IPC（设备注册/列表/停用、full/push/pull/resolve/status、
// 笔记图片上传/下载/删除/拉取/批量元数据/列表/绑定、助手会话 CRUD）
// 统一在此注册；同步请求器、payload 兜底序列化、图片 http 流式上传、
// base64 内嵌图上传替换、图片路径判定等 helper 一并收敛。
// 依赖通过 register(ctx) 注入：
//   { getAuthState, getAuthServer, getDeviceFingerprint,
//     getNotebook, getDb, getMemoryStore }
// 注意：
//   1. notebook / db / memoryStore 为运行态单例，经 getter 取实时实例，
//      仅在 full/push 两个 handler 开头注入，禁止快照。
//   2. authState 经 Proxy 桥实时读取登录态；syncDeviceId 为同步引擎
//      传入的设备 ID（图片上传复用），模块内自持。
//   3. FormData 必须使用 form-data npm 包（getHeaders()），非全局 FormData。
//   4. 导出 isServerImagePath / serverPathToLocalFilename / syncApiRequest /
//      uploadNoteImage / deleteNoteImage 供 main.js 剪贴板存图与
//      notebook 域 ctx 注入跨域复用。
// ============================================================
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const FormData = require('form-data');

let ctx = {};

// 与 main.js 一致的静态常量（两级深度读 package.json）
const APP_VERSION = require('../../package.json').version;

// 实时登录态桥（authState 在 main.js 中会被登录/注销重新赋值）
const authState = new Proxy({}, {
  get: (_, prop) => {
    const s = ctx.getAuthState && ctx.getAuthState();
    return s ? s[prop] : undefined;
  }
});

// main.js 域函数桥（运行时调用，避免循环依赖）
function getAuthServer() { return ctx.getAuthServer(); }
function getDeviceFingerprint() { return ctx.getDeviceFingerprint(); }


let syncDeviceId = null; // 同步引擎的 device_id（从渲染进程传入，用于图片上传等场景）

// ===== 云端同步 IPC =====

const SYNC_API_BASE = '/memora/sync';

// 服务端 TEXT 列字段：客户端发送时若为数组/对象必须序列化为 JSON 字符串
// 否则 sqlite 写入会报错导致 HTTP 500
const SYNC_TEXT_FIELDS = new Set([
  'pomodoro_sessions', 'reminders', 'tags', 'extra',
  'attachments', 'metadata', 'context'
]);

/**
 * 兜底序列化：递归扫描 push body，将 TEXT 字段的非字符串值转为 JSON 字符串
 * 同时去除 undefined 字段（JSON.stringify 会丢但显式去掉更安全）
 */
function sanitizeSyncPayload(body) {
  if (!body || typeof body !== 'object') return body;
  // 仅处理 changes 段（push/full 的数据载荷）
  if (body.changes && typeof body.changes === 'object') {
    for (const [type, items] of Object.entries(body.changes)) {
      if (!Array.isArray(items)) continue;
      body.changes[type] = items.map(item => {
        if (!item || typeof item !== 'object') return item;
        const cleaned = {};
        for (const [k, v] of Object.entries(item)) {
          if (v === undefined) continue;
          // TEXT 字段强制字符串
          if (SYNC_TEXT_FIELDS.has(k) && v !== null && typeof v !== 'string') {
            try {
              cleaned[k] = JSON.stringify(v);
            } catch {
              cleaned[k] = String(v);
            }
          } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
            // 其他对象字段也兜底序列化（除了已知的纯标量字段）
            // 但保留 base_revision、id 等基础字段不变
            cleaned[k] = JSON.stringify(v);
          } else if (Array.isArray(v)) {
            // 任何未知的数组字段也序列化（防止服务端 TEXT 字段未列入白名单）
            cleaned[k] = JSON.stringify(v);
          } else {
            cleaned[k] = v;
          }
        }
        return cleaned;
      });
    }
  }
  return body;
}

async function syncApiRequest(path, options = {}) {
  if (!authState.isLoggedIn || !authState.token) {
    return { ok: false, error: 'Not authenticated' };
  }
  const server = getAuthServer();
  const baseUrl = server.configUrl || server.authUrl;
  const url = `${baseUrl}${SYNC_API_BASE}${path}`;

  // 兜底：对发送数据做字段安全处理，防止 TEXT 列收到数组/对象
  const safeBody = options.body ? sanitizeSyncPayload(options.body) : undefined;

  try {
    const res = await fetch(url, {
      method: options.method || 'POST',
      headers: {
        'Authorization': `Bearer ${authState.token}`,
        'Content-Type': 'application/json'
      },
      body: safeBody ? JSON.stringify(safeBody) : undefined
    });

    if (res.status === 401) {
      console.warn('[Sync] Token expired');
      return { ok: false, error: 'Token expired' };
    }

    if (res.status === 403) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, error: data.code || 'DEVICE_DEACTIVATED', status: 403 };
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.error('[Sync] API error:', res.status, text.substring(0, 500));
      // 尝试解析服务端错误消息
      let serverMsg = `HTTP ${res.status}`;
      try {
        const errJson = JSON.parse(text);
        if (errJson.error || errJson.message) serverMsg = errJson.error || errJson.message;
      } catch {}
      return { ok: false, error: serverMsg, status: res.status };
    }

    return await res.json();
  } catch (err) {
    console.error('[Sync] Network error:', err.message);
    return { ok: false, error: err.message };
  }
}

// ===== 图片同步辅助函数 =====

/**
 * 上传图片文件到服务端
 * 使用 https/http 模块替代 fetch，确保 form-data 流式上传兼容性
 * @param {string} localPath - 本地图片绝对路径
 * @returns {Object} { ok, uploaded: [{ id, server_path, image_hash, width, height, ... }] }
 */
async function uploadNoteImage(localPath) {
  if (!authState.isLoggedIn || !authState.token) {
    return { ok: false, error: 'Not authenticated' };
  }
  if (!fs.existsSync(localPath)) {
    return { ok: false, error: 'File not found: ' + localPath };
  }

  const server = getAuthServer();
  const baseUrl = server.configUrl || server.authUrl;
  const url = `${baseUrl}${SYNC_API_BASE}/notes/images/upload`;

  try {
    // 直接使用 http 模块上传（Node.js fetch 不兼容 form-data npm 包的 stream body，
    // 导致 "Unexpected end of form" 500 错误，所以不走 fetch）
    const result = await _uploadNoteImageViaHttp(url, localPath, authState.token);

    if (result && result.ok && result.uploaded?.length > 0) {
      console.log('[Sync] Image uploaded:', result.uploaded.map(i => i.server_path));
    } else {
      console.warn('[Sync] Image upload response unexpected:', JSON.stringify(result)?.substring(0, 200));
    }
    return result;
  } catch (err) {
    console.error('[Sync] Image upload error:', err.message, err.stack?.split('\n')[1]);
    return { ok: false, error: err.message };
  }
}

/**
 * 使用 http/https 模块上传图片（fetch 降级方案）
 */
function _uploadNoteImageViaHttp(url, localPath, token) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const httpModule = parsedUrl.protocol === 'https:' ? require('https') : require('http');

    const form = new FormData();
    form.append('images', fs.createReadStream(localPath));
    // 🔧 修复：使用同步引擎注册的 device_id，而非 getDeviceFingerprint()
    // getDeviceFingerprint() 生成 mac_xxx_ip_xxx 格式，与注册的 pc_xxx 格式不匹配
    // 导致 requireActiveDevice 中间件返回 404（设备未注册）
    const deviceIdForUpload = syncDeviceId || getDeviceFingerprint();
    form.append('device_id', deviceIdForUpload);

    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        ...form.getHeaders()
      }
    };

    const req = httpModule.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          if (res.statusCode >= 400) {
            console.error('[Sync] Image upload HTTP fallback error:', res.statusCode, data.substring(0, 300));
            resolve({ ok: false, error: `HTTP ${res.statusCode}` });
            return;
          }
          const result = JSON.parse(data);
          resolve(result);
        } catch (e) {
          reject(new Error('Parse response failed: ' + e.message));
        }
      });
    });

    req.on('error', (e) => {
      reject(new Error('HTTP request failed: ' + e.message));
    });

    // 设置超时 30 秒
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error('Upload timeout (30s)'));
    });

    form.pipe(req);
  });
}

/**
 * 上传 base64 data URL 图片到服务器
 * @param {string} dataUrl - base64 data URL (data:image/png;base64,...)
 * @returns {Promise<{ok:boolean, server_url?:string, error?:string}>}
 */
async function uploadBase64Image(dataUrl) {
  try {
    // 解析 data URL
    const match = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
    if (!match) return { ok: false, error: 'Invalid data URL' };

    const ext = match[1] === 'jpeg' ? 'jpg' : (match[1] || 'png');
    const base64Data = match[2];
    const buffer = Buffer.from(base64Data, 'base64');

    // 写入临时文件
    const tmpDir = app.getPath('temp');
    const tmpFile = path.join(tmpDir, `memora_html_img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`);
    fs.writeFileSync(tmpFile, buffer);

    try {
      // 上传到服务器
      const result = await uploadNoteImage(tmpFile);
      if (result.ok && result.uploaded?.length > 0) {
        const server = getAuthServer();
        const baseUrl = server.configUrl || server.authUrl;
        const serverPath = result.uploaded[0].server_path;
        const fullUrl = `${baseUrl}/memora/uploads/note-images/${serverPath}`;
        return { ok: true, server_url: fullUrl };
      }
      return { ok: false, error: result.error || 'Upload failed' };
    } finally {
      // 清理临时文件
      try { fs.unlinkSync(tmpFile); } catch (e) { /* ignore */ }
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * 处理 htmlContent 中的 base64 图片：提取 → 上传 → 替换为服务端 URL
 * @param {string} htmlContent - 原始 HTML 内容
 * @returns {Promise<string>} 处理后的 HTML（base64 图片替换为服务端 URL）
 */
async function processHtmlContentForSync(htmlContent) {
  if (!htmlContent || !htmlContent.includes('data:image')) return htmlContent;

  // 提取所有 base64 图片
  const imgRegex = /<img([^>]*?)src=["'](data:image\/[^"']+)["']([^>]*?)>/gi;
  const matches = [];
  let m;
  while ((m = imgRegex.exec(htmlContent)) !== null) {
    matches.push({ full: m[0], pre: m[1], dataUrl: m[2], post: m[3] });
  }

  if (matches.length === 0) return htmlContent;

  console.log(`[Sync] Processing ${matches.length} base64 images in htmlContent...`);

  // 并行上传（限制并发数）
  const CONCURRENCY = 3;
  for (let i = 0; i < matches.length; i += CONCURRENCY) {
    const batch = matches.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (match) => {
        const uploadResult = await uploadBase64Image(match.dataUrl);
        return { match, uploadResult };
      })
    );

    for (const { match, uploadResult } of results) {
      if (uploadResult.ok && uploadResult.server_url) {
        // 替换为服务端 URL
        const newImg = `<img${match.pre}src="${uploadResult.server_url}"${match.post}>`;
        htmlContent = htmlContent.replace(match.full, newImg);
        console.log('[Sync] ✅ Base64 image uploaded →', uploadResult.server_url.substring(0, 80) + '...');
      } else {
        // 上传失败：保留图片标签但用占位符标记（比直接删除好，至少用户知道这里原本有图）
        const newImg = `<img${match.pre}src="" data-upload-failed="true" alt="图片上传失败"${match.post}>`;
        htmlContent = htmlContent.replace(match.full, newImg);
        console.warn('[Sync] ⚠️ Base64 image upload failed:', uploadResult.error);
      }
    }
  }

  return htmlContent;
}

/**
 * 从服务端下载图片文件
 * @param {string} imageId - 图片 ID（img_xxx）
 * @param {string} savePath - 本地保存绝对路径
 * @returns {Object} { ok, size, path }
 */
async function downloadNoteImage(imageId, savePath) {
  if (!authState.isLoggedIn || !authState.token) {
    return { ok: false, error: 'Not authenticated' };
  }

  const server = getAuthServer();
  const baseUrl = server.configUrl || server.authUrl;
  const url = `${baseUrl}${SYNC_API_BASE}/notes/images/${imageId}/download`;

  try {
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${authState.token}` }
    });

    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    // 确保目录存在
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, buffer);
    console.log('[Sync] Image downloaded:', imageId, `(${(buffer.length / 1024).toFixed(1)}KB)`);
    return { ok: true, size: buffer.length, path: savePath };
  } catch (err) {
    console.error('[Sync] Image download error:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * 删除服务端图片
 * @param {string} imageId - 图片 ID
 */
async function deleteNoteImage(imageId) {
  if (!authState.isLoggedIn || !authState.token) {
    return { ok: false, error: 'Not authenticated' };
  }

  try {
    return await syncApiRequest(`/notes/images/${imageId}`, { method: 'DELETE' });
  } catch (err) {
    console.error('[Sync] Image delete error:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * 拉取图片元数据（增量）
 * @param {string} deviceId
 * @param {number} sinceRevision
 */
async function pullNoteImageMeta(deviceId, sinceRevision = 0) {
  return await syncApiRequest('/notes/images/sync-pull', {
    body: { device_id: deviceId, since_revision: sinceRevision }
  });
}

/**
 * 批量获取图片元数据
 * @param {string[]} imageIds
 */
async function batchGetNoteImageMeta(imageIds) {
  if (!imageIds || imageIds.length === 0) return { ok: true, images: [] };
  return await syncApiRequest('/notes/images/batch-download', {
    body: { image_ids: imageIds.slice(0, 50) }
  });
}

/**
 * 判断 image_path 是否为服务端路径（非本地路径）
 * 服务端路径格式：{userId}/{filename}，不以 images/ 开头
 * 本地路径格式：images/{filename}
 */
function isServerImagePath(imagePath) {
  return imagePath && !imagePath.startsWith('images/') && !imagePath.startsWith('/');
}

/**
 * 获取本地图片存储目录
 */
function getNotebookImagesDir() {
  return path.join(app.getPath('userData'), 'notebook', 'images');
}

/**
 * 从服务端 image_path 解析出本地应保存的文件名
 * server_path: "user_001/1718012345678_a1b2c3d4.png" → local filename
 */
function serverPathToLocalFilename(serverPath) {
  if (!serverPath) return null;
  // 用服务端路径的文件名部分，加前缀区分来源
  const parts = serverPath.split('/');
  const filename = parts[parts.length - 1];
  return `sync_${filename}`;
}


function register(ctx_) {
  ctx = ctx_;

  // 注册设备
  ipcMain.handle('sync:register-device', async (event, data) => {
    console.log('[Sync] Register device:', data.device_id);
    if (data.device_id) syncDeviceId = data.device_id;
    return await syncApiRequest('/device/register', { body: data });
  });

  // 获取设备列表
  ipcMain.handle('sync:get-device-list', async () => {
    return await syncApiRequest('/device/list', { method: 'GET' });
  });

  // 停用设备
  ipcMain.handle('sync:deactivate-device', async (event, data) => {
    return await syncApiRequest('/device/deactivate', { body: data });
  });

  // 全量同步
  ipcMain.handle('sync:full', async (event, data) => {
    const notebook = ctx.getNotebook();
    const db = ctx.getDb();
    const memoryStore = ctx.getMemoryStore();
    console.log('[Sync] Full sync, device:', data.device_id, ', since:', data.since);
    // 保存同步 device_id（图片上传等场景需要）
    if (data.device_id) syncDeviceId = data.device_id;

    // 增量过滤辅助：根据 since 时间过滤本地变更
    // - since 为 epoch（首次同步）→ 返回全部
    // - 有 since → 只返回 updated_at > since 或 revision=0（新建未推送）的记录
    // - 没有 updated_at 的记录默认包含（避免漏传）
    const FIRST_SYNC_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000; // since 距今超过 1 年视为首次
    const sinceMs = data.since ? new Date(data.since).getTime() : 0;
    const isFirstSync = !sinceMs || (Date.now() - sinceMs > FIRST_SYNC_THRESHOLD_MS);
    function filterIncremental(items, getUpdatedAt, getRevision) {
      if (isFirstSync) return items;
      return items.filter(item => {
        const rev = getRevision ? getRevision(item) : (item.revision || 0);
        if (rev === 0) return true; // 新建未推送过的必须传
        const ua = getUpdatedAt ? getUpdatedAt(item) : (item.updated_at || item.updatedAt);
        if (!ua) return true; // 无时间戳的保险起见传
        return new Date(ua).getTime() > sinceMs;
      });
    }
    console.log('[Sync] Incremental mode:', !isFirstSync, '(since:', data.since, ')');

    // 🔧 图片上传重试：在收集笔记前，先尝试上传所有未上传的图片笔记
    // 这些图片在 saveClipboardImage 时可能上传失败（网络断开等），现在重试
    try {
      if (notebook && authState.isLoggedIn && authState.token) {
        const imagesDir = path.join(app.getPath('userData'), 'notebook', 'images');
        const pendingNotes = (Array.isArray(notebook.notes) ? notebook.notes : [])
          .filter(n => n.category === 'image' && n.imagePath && n.imagePath.startsWith('images/') && !n.serverImagePath);
        if (pendingNotes.length > 0) {
          console.log('[Sync] Retrying upload for', pendingNotes.length, 'pending image notes...');
          for (const n of pendingNotes) {
            try {
              const absPath = path.join(imagesDir, n.imagePath.replace('images/', ''));
              if (fs.existsSync(absPath)) {
                const uploadResult = await uploadNoteImage(absPath);
                if (uploadResult.ok && uploadResult.uploaded?.length > 0) {
                  n.serverImagePath = uploadResult.uploaded[0].server_path;
                  console.log('[Sync] ✅ Retried upload for note', n.id, '→', n.serverImagePath);
                } else {
                  console.warn('[Sync] ⚠️ Retry upload failed for note', n.id, ':', uploadResult.error);
                }
              }
            } catch (e) {
              console.warn('[Sync] ⚠️ Retry upload error for note', n.id, ':', e.message);
            }
          }
          notebook.saveNotes();
        }
      }
    } catch (e) {
      console.warn('[Sync] Image retry batch failed:', e.message);
    }

    // 补充渲染进程无法直接获取的数据（notes/knowledge/tasks 从数据库补充）
    console.log('[Sync] Data source check: db exists=', !!db, 'db.data=', !!db?.data, 'tasks count=', db?.data?.tasks?.length || 0, 'changes keys=', Object.keys(data.changes || {}));

    // Tasks（独立 try-catch）
    try {
      if (data.changes && !data.changes.tasks && db && db.data && Array.isArray(db.data.tasks) && db.data.tasks.length > 0) {
        const dbTasks = db.data.tasks;
        // 增量过滤：仅上传 updated_at > since 或 revision=0 的 tasks
        const changedTasks = filterIncremental(dbTasks, t => t.updatedAt || t.createdAt, t => t.revision);
        console.log('[Sync] Tasks total:', dbTasks.length, '→ changed:', changedTasks.length);
        if (changedTasks.length > 0) {
          data.changes.tasks = changedTasks.map(t => ({
            id: t.id,
            base_revision: t.revision || 0,
            title: t.title || '',
            description: t.description || '',
            status: t.status || 'pending',
            priority: t.priority || 'medium',
            due_date: t.dueDate || null,
            estimated_duration: t.estimatedDuration || null,
            actual_duration: t.actualDuration || null,
            pomodoro_sessions: t.pomodoroSessions ? (typeof t.pomodoroSessions === 'string' ? t.pomodoroSessions : JSON.stringify(t.pomodoroSessions)) : null,
            reminders: t.reminders ? (typeof t.reminders === 'string' ? t.reminders : JSON.stringify(t.reminders)) : null,
            completed_at: t.completedAt || null,
            extra: JSON.stringify({
              category: t.category || '',
              tags: t.tags || [],
              source: t.source || '',
              rawText: t.rawText || '',
              calendarEventId: t.calendarEventId || ''
            }),
            created_at: t.createdAt || null,
            updated_at: t.updatedAt || t.createdAt || null
          }));
          console.log('[Sync] Supplemented', changedTasks.length, 'tasks from local DB');
        }
      }
    } catch (e) {
      console.warn('[Sync] Failed to collect tasks from local DB:', e.message);
    }

    // Notes（独立 try-catch，使用 notebook.notes 而非不存在的 search 方法）
    try {
      if (notebook && data.changes && !data.changes.notes) {
        const allNotes = Array.isArray(notebook.notes) ? notebook.notes : [];
        // 增量过滤
        const changedNotes = filterIncremental(allNotes, n => n.updatedAt || n.createdAt, n => n.revision);
        console.log('[Sync] Notes total:', allNotes.length, '→ changed:', changedNotes.length);
        if (changedNotes.length > 0) {
          data.changes.notes = await Promise.all(changedNotes
            .filter(n => {
              // 过滤无效图片笔记：category=image 但无 imagePath → 降级为 general 或跳过
              if (n.category === 'image' && !n.imagePath) {
                console.warn('[Sync] Skipping invalid image note (no imagePath):', n.id, n.title);
                return false;
              }
              return true;
            })
            .map(async n => {
              // 🔧 html_content 同步时：提取 base64 内嵌图片 → 上传到服务器 → 替换为服务端 URL
              // 之前直接剥离 base64 导致富文本图片丢失，现在上传后保留图片可跨设备访问
              let htmlContentForSync = n.htmlContent || '';
              if (htmlContentForSync && htmlContentForSync.includes('data:image')) {
                htmlContentForSync = await processHtmlContentForSync(htmlContentForSync);
                // 上传成功后写回本地笔记，让本地也用 URL 版本（跨设备可访问）
                if (htmlContentForSync !== n.htmlContent && notebook) {
                  notebook.updateNote(n.id, { htmlContent: htmlContentForSync });
                }
              }
              // 🔧 修复：image_path 用服务端路径（用于远程访问），非本地路径
              // 本地路径 images/xxx.png 在服务端无法解析，导致图片 404
              // serverImagePath 在 saveClipboardImage 时设置（上传成功才有值）
              // 如果 serverImagePath 为空但 imagePath 是本地路径，则留空等后续上传重试
              const isLocalPath = n.imagePath && n.imagePath.startsWith('images/');
              const imagePathForSync = n.serverImagePath || (isLocalPath ? '' : (n.imagePath || ''));
              return {
                id: n.id,
                base_revision: n.revision || 0,
                title: n.title || '',
                content: n.content || '',
                html_content: htmlContentForSync,
                category: n.category || 'default',
                tags: JSON.stringify(n.tags || []),
                image_path: imagePathForSync,
                image_hash: n.imageHash || '',
                image_width: n.imageWidth || 0,
                image_height: n.imageHeight || 0,
                created_at: n.createdAt,
                updated_at: n.updatedAt || n.createdAt
              };
            })
          );
          console.log('[Sync] Supplemented', changedNotes.length, 'notes (incremental)');
        }
      }
    } catch (e) {
      console.warn('[Sync] Failed to collect notes:', e.message);
    }

    // Knowledge nodes（独立 try-catch，兼容不同 API）
    try {
      if (db && data.changes && !data.changes.knowledge_nodes) {
        let nodes = [];
        // 兼容不同的 DB API
        if (typeof db.graphGetNodes === 'function') {
          nodes = db.graphGetNodes({});
        } else if (db.data && Array.isArray(db.data.knowledge_nodes)) {
          nodes = db.data.knowledge_nodes;
        }
        // 增量过滤
        const changedNodes = filterIncremental(nodes, n => n.updated_at || n.created_at, n => n.revision);
        console.log('[Sync] Knowledge nodes total:', nodes.length, '→ changed:', changedNodes.length);
        if (changedNodes.length > 0) {
          data.changes.knowledge_nodes = changedNodes.map(n => ({
            id: n.id,
            base_revision: n.revision || 0,
            name: n.name,
            type: n.type,
            domain: n.domain,
            health: n.health,
            extra: typeof n.extra === 'string' ? n.extra : JSON.stringify(n.extra || {}),
            created_at: n.created_at,
            updated_at: n.updated_at
          }));
          console.log('[Sync] Supplemented', changedNodes.length, 'knowledge_nodes (incremental)');
        }
      }
    } catch (e) {
      console.warn('[Sync] Failed to collect knowledge_nodes:', e.message);
    }

    // Knowledge edges（独立 try-catch，兼容不同 API）
    try {
      if (db && data.changes && !data.changes.knowledge_edges) {
        let edges = [];
        if (typeof db.graphGetEdges === 'function') {
          edges = db.graphGetEdges({});
        } else if (db.data && Array.isArray(db.data.knowledge_edges)) {
          edges = db.data.knowledge_edges;
        }
        // 增量过滤
        const changedEdges = filterIncremental(edges, e => e.updated_at || e.created_at, e => e.revision);
        console.log('[Sync] Knowledge edges total:', edges.length, '→ changed:', changedEdges.length);
        if (changedEdges.length > 0) {
          data.changes.knowledge_edges = changedEdges.map(e => ({
            id: e.id,
            base_revision: e.revision || 0,
            source_id: e.source_id,
            target_id: e.target_id,
            type: e.type,
            created_at: e.created_at,
            updated_at: e.updated_at
          }));
          console.log('[Sync] Supplemented', changedEdges.length, 'knowledge_edges (incremental)');
        }
      }
    } catch (e) {
      console.warn('[Sync] Failed to collect knowledge_edges:', e.message);
    }

    // Clipboard memories（独立 try-catch，兼容不同 API）
    try {
      if (memoryStore && data.changes && !data.changes.clipboard_memories) {
        let memories = [];
        if (typeof memoryStore.search === 'function') {
          memories = memoryStore.search({ type: 'instant', limit: 1000 });
        } else if (Array.isArray(memoryStore.memories)) {
          memories = memoryStore.memories;
        } else if (memoryStore.data && Array.isArray(memoryStore.data.memories)) {
          memories = memoryStore.data.memories;
        }
        // 增量过滤（剪贴板用 created_at 时间戳）
        const changedMemories = filterIncremental(memories, m => m.updated_at || m.created_at, m => m.revision);
        console.log('[Sync] Clipboard memories total:', memories.length, '→ changed:', changedMemories.length);
        if (changedMemories.length > 0) {
          data.changes.clipboard_memories = changedMemories.map(m => ({
            id: m.id,
            base_revision: m.revision || 0,
            content: m.content,
            memory_type: m.type,
            business_category: m.business_category,
            confidence: m.confidence,
            source: m.source || 'clipboard',
            created_at: m.created_at
          }));
          console.log('[Sync] Supplemented', changedMemories.length, 'clipboard_memories (incremental)');
        }
      }
    } catch (e) {
      console.warn('[Sync] Failed to collect clipboard_memories:', e.message);
    }

    const changesSummary = Object.entries(data.changes || {}).map(([k, v]) => `${k}:${v?.length || 0}`).join(', ');
    console.log('[Sync] Sending full sync request, changes:', changesSummary || 'empty');

    // ===== 图片上传：扫描所有未上传的本地图片笔记 =====
    // 不仅仅是 changes 中的笔记，还要扫描 notebook 中所有 imagePath 仍为本地路径的笔记
    // 因为图片上传可能之前失败了（如服务端 note_images 表不存在时），需要重试
    if (notebook) {
      const allNotes = Array.isArray(notebook.notes) ? notebook.notes : [];
      const imageNotesToUpload = allNotes.filter(n =>
        (n.category === 'image' || n.imagePath) &&
        n.imagePath &&
        !isServerImagePath(n.imagePath)
      );

      if (imageNotesToUpload.length > 0) {
        console.log('[Sync] Found', imageNotesToUpload.length, 'notes with local images to upload...');
        console.log('[Sync] Image notes:', imageNotesToUpload.map(n => ({ id: n.id, path: n.imagePath, size: n.imageWidth + 'x' + n.imageHeight })));

        for (const note of imageNotesToUpload) {
          try {
            const localAbsPath = path.join(app.getPath('userData'), 'notebook', note.imagePath);
            if (!fs.existsSync(localAbsPath)) {
              console.warn('[Sync] Image file not found locally, skip upload:', note.imagePath, '→ expected at:', localAbsPath);
              // 本地文件丢失时，仍然推送笔记元数据（不含图片，但笔记本身是有价值的）
              continue;
            }

            const fileStat = fs.statSync(localAbsPath);
            console.log('[Sync] Uploading image for note', note.id, '| file:', note.imagePath, '| size:', (fileStat.size / 1024).toFixed(1), 'KB');

            const uploadResult = await uploadNoteImage(localAbsPath);
            if (uploadResult.ok && uploadResult.uploaded?.length > 0) {
              const imgInfo = uploadResult.uploaded[0];
              // 注意：不更新本地笔记的 imagePath！本地笔记始终用本地路径（images/xxx.png）
              // 仅更新宽高等元数据
              notebook.updateNote(note.id, {
                imageHash: imgInfo.image_hash || note.imageHash,
                imageWidth: imgInfo.width || note.imageWidth,
                imageHeight: imgInfo.height || note.imageHeight,
              });
              console.log('[Sync] ✅ Image uploaded for note', note.id, '→', imgInfo.server_path, '(local note keeps local path)');

              // 同时确保这条笔记的变更被推送到服务端（更新 image_path 字段）
              if (data.changes.notes) {
                const existingIdx = data.changes.notes.findIndex(n => n.id === note.id);
                if (existingIdx >= 0) {
                  data.changes.notes[existingIdx].image_path = imgInfo.server_path;
                  data.changes.notes[existingIdx].image_hash = imgInfo.image_hash || '';
                  data.changes.notes[existingIdx].image_width = imgInfo.width || 0;
                  data.changes.notes[existingIdx].image_height = imgInfo.height || 0;
                }
              } else {
                // 没有在 changes 中：强制添加这条笔记的变更
                if (!data.changes.notes) data.changes.notes = [];
                // 🔧 提取 base64 内嵌图片 → 上传到服务器 → 替换为服务端 URL
                let pushHtmlContent = note.htmlContent || '';
                if (pushHtmlContent && pushHtmlContent.includes('data:image')) {
                  pushHtmlContent = await processHtmlContentForSync(pushHtmlContent);
                }
                data.changes.notes.push({
                  id: note.id,
                  base_revision: note.revision || 0,
                  title: note.title || '',
                  content: note.content || '',
                  html_content: pushHtmlContent,
                  category: note.category || 'default',
                  tags: JSON.stringify(note.tags || []),
                  image_path: imgInfo.server_path,
                  image_hash: imgInfo.image_hash || '',
                  image_width: imgInfo.width || 0,
                  image_height: imgInfo.height || 0,
                  created_at: note.createdAt,
                  updated_at: new Date().toISOString()
                });
              }
            } else {
              console.warn('[Sync] ⚠️ Image upload failed for note', note.id, ':', uploadResult.error);
              // 图片上传失败时：仍然推送笔记元数据（带本地 image_path），下次 fullSync 会重试上传并更新
            }
          } catch (e) {
            console.warn('[Sync] ⚠️ Image upload error for note', note.id, ':', e.message);
            // 异常时也推送笔记元数据
          }
        }
      }
    }

    // 如果设备未注册，先自动注册
    if (data.device_id) {
      try {
        const regResult = await syncApiRequest('/device/register', {
          body: {
            device_id: data.device_id,
            platform: data.platform || 'electron',
            device_name: `PC (${process.platform})`,
            app_version: APP_VERSION
          }
        });
        if (regResult && (regResult.registered || regResult.ok)) {
          console.log('[Sync] Auto-registered device:', data.device_id);
        }
      } catch (e) {
        console.warn('[Sync] Auto-register device failed (may already exist):', e.message);
      }
    }

    let result = await syncApiRequest('/full', { body: data });

    // 如果因设备未注册失败，注册后重试
    if (result && result.error && (result.error.includes('设备未注册') || result.error.includes('not registered') || result.status === 403)) {
      console.log('[Sync] Device not registered, registering and retrying...');
      try {
        await syncApiRequest('/device/register', {
          body: {
            device_id: data.device_id,
            platform: data.platform || 'electron',
            device_name: `PC (${process.platform})`,
            app_version: APP_VERSION
          }
        });
        result = await syncApiRequest('/full', { body: data });
      } catch (e) {
        console.warn('[Sync] Retry after register failed:', e.message);
      }
    }

    // 适配服务端响应格式：result.pull.results.notes.records 而非 result.pulled.notes
    const pulledResults = result?.pull?.results || result?.pulled || {};

    // 同步成功后，将 pull 下来的 notes/knowledge 写入本地
    if (result && result.ok && pulledResults) {
      try {
        // Notes
        const pulledNotes = pulledResults.notes?.records || pulledResults.notes || [];
        if (pulledNotes.length > 0 && notebook) {
          // ===== 图片下载：收集需要下载的服务端图片 =====
          const imageNotesToDownload = pulledNotes.filter(n =>
            n.image_path && isServerImagePath(n.image_path)
          );

          if (imageNotesToDownload.length > 0) {
            console.log('[Sync] Downloading', imageNotesToDownload.length, 'remote images...');
            const imagesDir = getNotebookImagesDir();

            // 先批量获取图片元数据，拿到 imageId → download_url 映射
            // 从 image_path 无法直接得到 imageId，需要通过 sync-pull 或 batch-download
            // 更简单的方案：直接用 image_path 中的文件名在服务端查找
            // 但最可靠的是通过 note_images 表的 sync-pull 获取元数据

            // 方案：逐个通过 image_path 构造下载 URL
            // 服务端 image_path 格式: {userId}/{filename}
            // 可以通过 GET /notes/images?note_id=xxx 获取图片 ID

            for (const note of imageNotesToDownload) {
              try {
                // 检查本地是否已有该图片（通过 hash 判断）
                const localFilename = serverPathToLocalFilename(note.image_path);
                const localAbsPath = path.join(imagesDir, localFilename);

                if (fs.existsSync(localAbsPath)) {
                  // 本地已有，跳过下载
                  // 更新笔记的 imagePath 指向本地路径
                  note.image_path = `images/${localFilename}`;
                  continue;
                }

                // 需要通过服务端 API 获取图片 ID 才能下载
                // 方案1: 通过图片列表 API 按 note_id 查找
                const imgListResult = await syncApiRequest(`/notes/images?note_id=${note.id}&limit=1`, { method: 'GET' });

                if (imgListResult.ok && imgListResult.images?.length > 0) {
                  const imgMeta = imgListResult.images[0];
                  const downloadResult = await downloadNoteImage(imgMeta.id, localAbsPath);

                  if (downloadResult.ok) {
                    // 下载成功，将笔记的 image_path 更新为本地路径
                    note.image_path = `images/${localFilename}`;
                    console.log('[Sync] Image downloaded for note', note.id);
                  } else {
                    console.warn('[Sync] Image download failed for note', note.id, ':', downloadResult.error);
                  }
                } else {
                  console.warn('[Sync] No image metadata found for note', note.id);
                }
              } catch (e) {
                console.warn('[Sync] Image download error for note', note.id, ':', e.message);
              }
            }
          }

          // 写入笔记到本地
          for (const note of pulledNotes) {
            if (note.origin_device_id === data.device_id) continue;  // 防回声
            if (note.deleted_at) continue;  // 已删除
            try {
              const existing = notebook.getNoteById(note.id);
              if (!existing) {
                // 解析 imagePath：如果服务端路径已下载到本地缓存，用本地路径
                let addImagePath = note.image_path || '';
                if (addImagePath && isServerImagePath(addImagePath)) {
                  const localFilename = serverPathToLocalFilename(addImagePath);
                  const localCachePath = path.join(app.getPath('userData'), 'notebook', 'images', localFilename);
                  if (fs.existsSync(localCachePath)) {
                    addImagePath = `images/${localFilename}`;
                  }
                }
                notebook.addNote({
                  id: note.id,
                  title: note.title,
                  content: note.content,
                  htmlContent: note.html_content || '',
                  category: note.category,
                  tags: typeof note.tags === 'string' ? JSON.parse(note.tags) : (note.tags || []),
                  imagePath: addImagePath,
                  imageHash: note.image_hash || '',
                  imageWidth: note.image_width || 0,
                  imageHeight: note.image_height || 0,
                  revision: note.revision,
                  createdAt: note.created_at,
                  updatedAt: note.updated_at
                });
              } else if ((note.revision || 0) > (existing.revision || 0)) {
                // imagePath 优先级：1.本地已有且文件存在的本地路径 2.已下载到本地的服务端路径 3.服务端路径
                let resolvedImagePath = note.image_path || existing.imagePath || '';
                if (existing.imagePath && !isServerImagePath(existing.imagePath)) {
                  // 本地已有有效的本地路径，保留它（确保本地显示正常）
                  const existingLocalAbs = path.join(app.getPath('userData'), 'notebook', existing.imagePath);
                  if (fs.existsSync(existingLocalAbs)) {
                    resolvedImagePath = existing.imagePath;
                  }
                } else if (note.image_path && isServerImagePath(note.image_path)) {
                  // 服务端路径 → 检查是否已下载到本地缓存
                  const localFilename = serverPathToLocalFilename(note.image_path);
                  const localCachePath = path.join(app.getPath('userData'), 'notebook', 'images', localFilename);
                  if (fs.existsSync(localCachePath)) {
                    resolvedImagePath = `images/${localFilename}`;
                  }
                }
                // htmlContent 策略：本地 base64 版本优先保留（file:// 页面无法可靠加载 http:// 图片）
                // 仅在本地没有 htmlContent 时才用服务端版本
                const serverHtml = note.html_content || '';
                const localHtml = existing.htmlContent || '';
                const resolvedHtmlContent = localHtml || serverHtml;
                notebook.updateNote(note.id, {
                  title: note.title,
                  content: note.content,
                  htmlContent: resolvedHtmlContent,
                  category: note.category,
                  tags: typeof note.tags === 'string' ? JSON.parse(note.tags) : (note.tags || []),
                  imagePath: resolvedImagePath,
                  imageHash: note.image_hash || existing.imageHash || '',
                  imageWidth: note.image_width || existing.imageWidth || 0,
                  imageHeight: note.image_height || existing.imageHeight || 0,
                  revision: note.revision,
                  updatedAt: note.updated_at
                });
              }
            } catch (e) {
              console.warn('[Sync] Failed to apply note:', note.id, e.message);
            }
          }
        }

        // Knowledge nodes
        const pulledNodes = pulledResults.knowledge_nodes?.records || pulledResults.nodes || pulledResults.knowledge_nodes || [];
        if (pulledNodes.length > 0 && db) {
          for (const node of pulledNodes) {
            if (node.origin_device_id === data.device_id) continue;
            if (node.deleted_at) continue;
            try {
              db.upsertKnowledgeNode(node);
            } catch (e) {
              console.warn('[Sync] Failed to apply knowledge node:', node.id, e.message);
            }
          }
        }
      } catch (e) {
        console.warn('[Sync] Failed to apply pulled data:', e.message);
      }
    }

    return result;
  });

  // 推送（含图片上传：先尝试上传本地图片，成功则更新 image_path；失败也推送元数据，等 fullSync 重试）
  ipcMain.handle('sync:push', async (event, data) => {
    const notebook = ctx.getNotebook();
    // 保存同步 device_id
    if (data.device_id) syncDeviceId = data.device_id;

    // ===== 图片上传：扫描 changes.notes 中的图片笔记，上传本地图片 =====
    if (data.changes?.notes?.length > 0 && notebook) {
      const imageNotes = data.changes.notes.filter(n =>
        (n.category === 'image' || n.image_path) && n.image_path && !isServerImagePath(n.image_path)
      );

      if (imageNotes.length > 0) {
        console.log('[Sync:push] Found', imageNotes.length, 'notes with local images to upload before push...');

        for (const note of imageNotes) {
          try {
            // image_path 是本地相对路径如 images/xxx.png → 拼接绝对路径
            const localAbsPath = path.join(app.getPath('userData'), 'notebook', note.image_path);
            if (!fs.existsSync(localAbsPath)) {
              console.warn('[Sync:push] Local image file missing, still pushing note metadata:', note.id, note.image_path);
              continue;
            }

            console.log('[Sync:push] Uploading image for note', note.id, '|', note.image_path);
            const uploadResult = await uploadNoteImage(localAbsPath);

            if (uploadResult.ok && uploadResult.uploaded?.length > 0) {
              const imgInfo = uploadResult.uploaded[0];
              // 更新 changes 中的 image_path 为服务端路径（推送到服务端用）
              note.image_path = imgInfo.server_path;
              note.image_hash = imgInfo.image_hash || note.image_hash || '';
              note.image_width = imgInfo.width || note.image_width || 0;
              note.image_height = imgInfo.height || note.image_height || 0;
              // 更新本地笔记的 serverImagePath（用于后续 fullSync 推送）
              notebook.updateNote(note.id, {
                serverImagePath: imgInfo.server_path,
                imageHash: imgInfo.image_hash || note.image_hash,
                imageWidth: imgInfo.width || note.image_width,
                imageHeight: imgInfo.height || note.image_height,
              });
              console.log('[Sync:push] ✅ Image uploaded →', imgInfo.server_path, '(local note keeps local path, serverImagePath saved)');
            } else {
              // 🔧 修复：上传失败时，将 image_path 设为空字符串，不让本地格式路径推送到服务器
              // 服务器端用本地路径无法加载图片，空路径好过错误路径
              note.image_path = '';
              console.warn('[Sync:push] ⚠️ Image upload failed, clearing image_path to avoid server 404. Will retry on fullSync:', note.id, uploadResult.error);
            }
          } catch (e) {
            // 异常：同样清空 image_path
            note.image_path = '';
            console.warn('[Sync:push] ⚠️ Image upload error, clearing image_path:', note.id, e.message);
          }
        }
      }
    }

    return await syncApiRequest('/push', { body: data });
  });

  // 拉取
  ipcMain.handle('sync:pull', async (event, data) => {
    return await syncApiRequest('/pull', { body: data });
  });

  // 解决冲突
  ipcMain.handle('sync:resolve', async (event, data) => {
    return await syncApiRequest('/resolve', { body: data });
  });

  // 获取同步状态
  ipcMain.handle('sync:get-status', async () => {
    return await syncApiRequest('/status', { method: 'GET' });
  });

  // ===== 图片同步专属 API =====

  // 上传图片文件
  ipcMain.handle('sync:upload-note-image', async (event, localPath) => {
    return await uploadNoteImage(localPath);
  });

  // 下载图片文件
  ipcMain.handle('sync:download-note-image', async (event, imageId, savePath) => {
    return await downloadNoteImage(imageId, savePath);
  });

  // 删除服务端图片
  ipcMain.handle('sync:delete-note-image', async (event, imageId) => {
    return await deleteNoteImage(imageId);
  });

  // 拉取图片元数据
  ipcMain.handle('sync:pull-note-images', async (event, deviceId, sinceRevision) => {
    return await pullNoteImageMeta(deviceId, sinceRevision || 0);
  });

  // 批量获取图片元数据
  ipcMain.handle('sync:batch-note-image-meta', async (event, imageIds) => {
    return await batchGetNoteImageMeta(imageIds);
  });

  // 获取图片列表
  ipcMain.handle('sync:list-note-images', async (event, options = {}) => {
    const params = new URLSearchParams();
    if (options.page) params.set('page', options.page);
    if (options.limit) params.set('limit', options.limit);
    if (options.note_id) params.set('note_id', options.note_id);
    const qs = params.toString();
    return await syncApiRequest(`/notes/images${qs ? '?' + qs : ''}`, { method: 'GET' });
  });

  // 绑定图片到笔记
  ipcMain.handle('sync:bind-note-image', async (event, imageId, noteId) => {
    return await syncApiRequest(`/notes/images/${imageId}/bind`, {
      method: 'PUT',
      body: { note_id: noteId }
    });
  });

  // ===== 助手会话专属 API =====

  // GET /memora/sync/conversations — 会话列表
  ipcMain.handle('sync:conversations', async (event, options = {}) => {
    const params = new URLSearchParams();
    if (options.page) params.set('page', options.page);
    if (options.limit) params.set('limit', options.limit);
    if (options.search) params.set('search', options.search);
    const qs = params.toString();
    return await syncApiRequest(`/conversations${qs ? '?' + qs : ''}`, { method: 'GET' });
  });

  // GET /memora/sync/conversations/:id — 会话详情
  ipcMain.handle('sync:conversation-detail', async (event, convId) => {
    if (!convId) return { ok: false, error: 'convId required' };
    return await syncApiRequest(`/conversations/${encodeURIComponent(convId)}`, { method: 'GET' });
  });

  // GET /memora/sync/conversations/:id/messages — 消息列表
  ipcMain.handle('sync:conversation-messages', async (event, convId, options = {}) => {
    if (!convId) return { ok: false, error: 'convId required' };
    const params = new URLSearchParams();
    if (options.page) params.set('page', options.page);
    if (options.limit) params.set('limit', options.limit);
    const qs = params.toString();
    return await syncApiRequest(`/conversations/${encodeURIComponent(convId)}/messages${qs ? '?' + qs : ''}`, { method: 'GET' });
  });

  // POST /memora/sync/conversations/:id/messages — 追加消息
  ipcMain.handle('sync:conversation-append-message', async (event, convId, message) => {
    if (!convId || !message) return { ok: false, error: 'convId and message required' };
    const deviceId = getDeviceFingerprint();
    return await syncApiRequest(`/conversations/${encodeURIComponent(convId)}/messages`, {
      method: 'POST',
      body: {
        device_id: deviceId,
        ...message
      }
    });
  });

  // PUT /memora/sync/conversations/:id — 更新会话元数据
  ipcMain.handle('sync:conversation-update', async (event, convId, updates) => {
    if (!convId) return { ok: false, error: 'convId required' };
    const deviceId = getDeviceFingerprint();
    return await syncApiRequest(`/conversations/${encodeURIComponent(convId)}`, {
      method: 'PUT',
      body: {
        device_id: deviceId,
        ...updates
      }
    });
  });

  // DELETE /memora/sync/conversations/:id — 删除会话
  ipcMain.handle('sync:conversation-delete', async (event, convId) => {
    if (!convId) return { ok: false, error: 'convId required' };
    const deviceId = getDeviceFingerprint();
    return await syncApiRequest(`/conversations/${encodeURIComponent(convId)}?device_id=${encodeURIComponent(deviceId)}`, {
      method: 'DELETE'
    });
  });
}


module.exports = {
  register,
  // 跨域复用：main.js 剪贴板存图 / notebook 域 ctx 注入
  isServerImagePath,
  serverPathToLocalFilename,
  syncApiRequest,
  uploadNoteImage,
  deleteNoteImage
};
