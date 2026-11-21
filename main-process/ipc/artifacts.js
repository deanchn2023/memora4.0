// ============================================================
// artifacts-ipc.js - Agent 产物系统 IPC 收敛层（主进程）
//
// 所有 artifacts:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：{ getSetting, setSetting, getMainWindow }
// 注意：app.getPath('userData') 仅在 handler 运行时（app ready 后）才会执行，
//       本文件可在 ready 前被安全 require。
// ============================================================
const { app, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const ARTIFACTS_CONFIG_KEY = 'agentArtifactsBasePath';

let ctx = {};

function getArtifactsBasePath() {
  const customPath = ctx.getSetting(ARTIFACTS_CONFIG_KEY);
  if (customPath && fs.existsSync(customPath)) return customPath;
  // 默认：userData/agent-artifacts/
  const defaultPath = path.join(app.getPath('userData'), 'agent-artifacts');
  if (!fs.existsSync(defaultPath)) fs.mkdirSync(defaultPath, { recursive: true });
  return defaultPath;
}

function register(deps) {
  ctx = deps || {};

  // 获取保存目录
  ipcMain.handle('artifacts:get-base-path', async () => {
    return { path: getArtifactsBasePath() };
  });

  // 更改保存目录
  ipcMain.handle('artifacts:change-dir', async () => {
    const result = await dialog.showOpenDialog(ctx.getMainWindow(), {
      title: '选择 Agent 产物保存目录',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths?.[0]) return { path: null };
    const chosenPath = result.filePaths[0];
    ctx.setSetting(ARTIFACTS_CONFIG_KEY, chosenPath);
    return { path: chosenPath };
  });

  // 在 Finder 中打开保存目录
  ipcMain.handle('artifacts:open-dir', async () => {
    const dirPath = getArtifactsBasePath();
    shell.openPath(dirPath);
  });

  // 列出所有产物（按日期子目录扫描）
  ipcMain.handle('artifacts:list', async () => {
    const basePath = getArtifactsBasePath();
    const artifacts = [];

    try {
      const entries = fs.readdirSync(basePath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(basePath, entry.name);
        if (entry.isDirectory()) {
          // 日期子目录，如 2026-06-12
          const dateFolder = entry.name;
          try {
            const files = fs.readdirSync(fullPath);
            for (const file of files) {
              // 过滤隐藏文件（以 . 开头）
              if (file.startsWith('.')) continue;
              const filePath = path.join(fullPath, file);
              try {
                const stat = fs.statSync(filePath);
                if (stat.isFile()) {
                  const ext = file.split('.').pop()?.toLowerCase() || '';
                  artifacts.push({
                    name: file,
                    ext,
                    path: filePath,
                    size: stat.size,
                    created_at: stat.birthtime?.toISOString() || stat.mtime?.toISOString() || '',
                    dateFolder
                  });
                }
              } catch {}
            }
          } catch {}
        } else if (entry.isFile()) {
          // 过滤隐藏文件
          if (entry.name.startsWith('.')) continue;
          // 根目录下的文件（兼容旧数据）
          const ext = entry.name.split('.').pop()?.toLowerCase() || '';
          try {
            const stat = fs.statSync(fullPath);
            artifacts.push({
              name: entry.name,
              ext,
              path: fullPath,
              size: stat.size,
              created_at: stat.birthtime.toISOString() || stat.mtime?.toISOString() || '',
              dateFolder: '未分类'
            });
          } catch {}
        }
      }
    } catch (err) {
      console.error('[Artifacts] List error:', err);
    }

    // 按 created_at 倒序排序，同一任务的文件（时间相近）自然临近
    artifacts.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));

    return { artifacts };
  });

  // 读取产物文件内容
  ipcMain.handle('artifacts:read', async (event, { filePath }) => {
    try {
      // 安全检查：文件路径必须在 basePath 下
      const basePath = getArtifactsBasePath();
      const resolved = path.resolve(filePath);
      if (!resolved.startsWith(path.resolve(basePath))) {
        return { success: false, error: '非法路径' };
      }
      const content = fs.readFileSync(resolved, 'utf-8');
      return { success: true, content };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 删除产物文件
  ipcMain.handle('artifacts:delete', async (event, { filePath }) => {
    try {
      const basePath = getArtifactsBasePath();
      const resolved = path.resolve(filePath);
      if (!resolved.startsWith(path.resolve(basePath))) {
        return { success: false, error: '非法路径' };
      }
      fs.unlinkSync(resolved);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 在 Finder 中显示文件
  ipcMain.handle('artifacts:show-in-folder', async (event, { filePath }) => {
    try {
      const basePath = getArtifactsBasePath();
      const resolved = path.resolve(filePath);
      if (!resolved.startsWith(path.resolve(basePath))) return;
      shell.showItemInFolder(resolved);
    } catch {}
  });

  // 保存产物（从 AI 对话中调用）
  ipcMain.handle('artifacts:save', async (event, { content, fileName, source }) => {
    try {
      const basePath = getArtifactsBasePath();
      // 按日期创建子目录
      const now = new Date();
      const dateFolder = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const dateDir = path.join(basePath, dateFolder);
      if (!fs.existsSync(dateDir)) fs.mkdirSync(dateDir, { recursive: true });

      // 确保文件名安全
      let safeName = (fileName || 'artifact').replace(/[<>:"/\\|?*]/g, '_');
      // 如果文件名没有扩展名，根据内容推断
      if (!path.extname(safeName)) {
        if (content?.trim()?.startsWith('<!DOCTYPE') || content?.trim()?.startsWith('<html')) {
          safeName += '.html';
        } else if (content?.trim()?.startsWith('{') || content?.trim()?.startsWith('[')) {
          safeName += '.json';
        } else {
          safeName += '.txt';
        }
      }

      const filePath = path.join(dateDir, safeName);
      fs.writeFileSync(filePath, content, 'utf-8');

      console.log(`[Artifacts] Saved: ${filePath}`);
      return { success: true, path: filePath, dateFolder, name: safeName };
    } catch (err) {
      console.error('[Artifacts] Save error:', err);
      return { success: false, error: err.message };
    }
  });

  // 从 URL 下载文件并保存到 Agent 产物目录
  ipcMain.handle('artifacts:download-and-save', async (event, { url, fileName }) => {
    try {
      const basePath = getArtifactsBasePath();
      const now = new Date();
      const dateFolder = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const dateDir = path.join(basePath, dateFolder);
      if (!fs.existsSync(dateDir)) fs.mkdirSync(dateDir, { recursive: true });

      // 从 URL 或 fileName 推断文件名
      let safeName = fileName || url.split('/').pop()?.split('?')[0] || 'download';
      // URL decode
      try { safeName = decodeURIComponent(safeName); } catch {}
      safeName = safeName.replace(/[<>:"/\\|?*]/g, '_');

      const filePath = path.join(dateDir, safeName);

      const downloadFile = () => new Promise((resolve, reject) => {
        const protocol = url.startsWith('https') ? https : http;
        const request = protocol.get(url, { timeout: 30000 }, (res) => {
          // 处理重定向
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            return downloadFileAtUrl(res.headers.location, dateDir, safeName).then(resolve).catch(reject);
          }
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode}`));
          }
          const stream = fs.createWriteStream(filePath);
          res.pipe(stream);
          stream.on('finish', () => {
            stream.close();
            resolve(filePath);
          });
          stream.on('error', reject);
        });
        request.on('error', reject);
        request.on('timeout', () => { request.destroy(); reject(new Error('下载超时')); });
      });

      // 递归处理重定向
      const downloadFileAtUrl = (targetUrl, dir, name) => new Promise((resolve, reject) => {
        const p = targetUrl.startsWith('https') ? https : http;
        const req = p.get(targetUrl, { timeout: 30000 }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            return downloadFileAtUrl(res.headers.location, dir, name).then(resolve).catch(reject);
          }
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode}`));
          }
          const fp = path.join(dir, name);
          const stream = fs.createWriteStream(fp);
          res.pipe(stream);
          stream.on('finish', () => {
            stream.close(); resolve(fp);
          });
          stream.on('error', reject);
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('下载超时')); });
      });

      const savedPath = await downloadFile();
      console.log(`[Artifacts] Downloaded & saved: ${savedPath}`);
      return { success: true, path: savedPath, dateFolder, name: safeName };
    } catch (err) {
      console.error('[Artifacts] Download error:', err);
      return { success: false, error: err.message };
    }
  });
}

module.exports = { register, getArtifactsBasePath };
