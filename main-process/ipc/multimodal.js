// ============================================================
// multimodal.js - v2.3 多模态知识库 IPC 收敛层（主进程）
//
// 所有 multimodal:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：
//   { getAuthState, getKnowledgeStore, getMemoryStore }
// 注意：
//   1. app.getPath('userData') 仅在 handler 运行时（app ready 后）执行，
//      本文件可在 ready 前被安全 require。
//   2. AI 处理/书本生成复用 insight.js 的 getInsightADPConfig /
//      callADPForInsight 共享 helper。
// ============================================================
const { app, ipcMain, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const insight = require('./insight');

let ctx = {};

// 实时登录态桥（authState 在 main.js 中会被登录/注销重新赋值）
const authState = {
  get isLoggedIn() {
    const s = ctx.getAuthState && ctx.getAuthState();
    return !!(s && s.isLoggedIn);
  }
};

// 多模态存储路径
function getMultimodalPath() {
  const userDataPath = app.getPath('userData');
  const mmPath = path.join(userDataPath, 'multimodal');
  if (!fs.existsSync(mmPath)) fs.mkdirSync(mmPath, { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'assets'))) fs.mkdirSync(path.join(mmPath, 'assets'), { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'assets', 'images'))) fs.mkdirSync(path.join(mmPath, 'assets', 'images'), { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'assets', 'audio'))) fs.mkdirSync(path.join(mmPath, 'assets', 'audio'), { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'assets', 'video'))) fs.mkdirSync(path.join(mmPath, 'assets', 'video'), { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'assets', 'documents'))) fs.mkdirSync(path.join(mmPath, 'assets', 'documents'), { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'transcripts'))) fs.mkdirSync(path.join(mmPath, 'transcripts'), { recursive: true });
  if (!fs.existsSync(path.join(mmPath, 'books'))) fs.mkdirSync(path.join(mmPath, 'books'), { recursive: true });
  return mmPath;
}

function loadMultimodalIndex() {
  const mmPath = getMultimodalPath();
  const indexPath = path.join(mmPath, 'index.json');
  if (fs.existsSync(indexPath)) {
    try {
      return JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch (_) {}
  }
  return { version: 1, assets: [], books: [] };
}

function saveMultimodalIndex(data) {
  const mmPath = getMultimodalPath();
  fs.writeFileSync(path.join(mmPath, 'index.json'), JSON.stringify(data, null, 2));
}

function register(deps) {
  ctx = deps || {};

  // 导入多模态文件
  ipcMain.handle('multimodal:import', async (event, options) => {
    try {
      const mmPath = getMultimodalPath();
      const srcPath = options.filePath;
      if (!fs.existsSync(srcPath)) return { success: false, error: '文件不存在' };

      const ext = path.extname(srcPath).toLowerCase();
      const typeMap = {
        '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.gif': 'image', '.webp': 'image', '.bmp': 'image', '.svg': 'image',
        '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio', '.ogg': 'audio', '.flac': 'audio',
        '.mp4': 'video', '.mov': 'video', '.avi': 'video', '.mkv': 'video', '.webm': 'video',
        '.pdf': 'document', '.doc': 'document', '.docx': 'document', '.ppt': 'document', '.pptx': 'document', '.xls': 'document', '.xlsx': 'document', '.txt': 'document', '.md': 'document', '.csv': 'document'
      };
      const assetType = options.type || typeMap[ext] || 'document';
      const subDir = assetType === 'image' ? 'images' : assetType === 'audio' ? 'audio' : assetType === 'video' ? 'video' : 'documents';

      const fileName = `mm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}${ext}`;
      const destDir = path.join(mmPath, 'assets', subDir);
      if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
      const destPath = path.join(destDir, fileName);

      fs.copyFileSync(srcPath, destPath);
      const stats = fs.statSync(destPath);

      const index = loadMultimodalIndex();
      const asset = {
        id: `mm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        type: assetType,
        title: options.title || path.basename(srcPath, ext),
        description: '',
        filePath: `assets/${subDir}/${fileName}`,
        fileName: path.basename(srcPath),
        fileSize: stats.size,
        mimeType: options.mimeType || `application/octet-stream`,
        thumbnailPath: null,
        ocrText: null,
        transcript: null,
        transcriptPath: null,
        duration: null,
        pageCount: null,
        atomIds: [],
        clusterIds: [],
        entityNames: [],
        tags: options.tags || [],
        source: options.source || 'import',
        sourceDetail: options.sourceDetail || '',
        url: options.url || '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        processingStatus: 'pending'
      };

      index.assets.unshift(asset);
      saveMultimodalIndex(index);
      return { success: true, asset };
    } catch (err) {
      console.error('[Multimodal] Import error:', err.message);
      return { success: false, error: err.message };
    }
  });

  // 保存 URL
  ipcMain.handle('multimodal:save-url', async (event, options) => {
    try {
      const index = loadMultimodalIndex();
      const asset = {
        id: `mm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        type: 'url',
        title: options.title || options.url,
        description: options.description || '',
        filePath: '',
        fileName: '',
        fileSize: 0,
        mimeType: 'text/html',
        thumbnailPath: null,
        ocrText: null,
        transcript: null,
        transcriptPath: null,
        url: options.url,
        atomIds: [],
        clusterIds: [],
        entityNames: [],
        tags: options.tags || [],
        source: 'url',
        sourceDetail: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        processingStatus: 'completed'
      };

      index.assets.unshift(asset);
      saveMultimodalIndex(index);
      return { success: true, asset };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 保存腾讯会议转译
  ipcMain.handle('multimodal:save-meeting', async (event, options) => {
    try {
      const mmPath = getMultimodalPath();
      const index = loadMultimodalIndex();

      // 保存转写文本
      const transcriptFileName = `meeting_${Date.now()}.txt`;
      const transcriptPath = path.join(mmPath, 'transcripts', transcriptFileName);
      fs.writeFileSync(transcriptPath, options.transcript || '', 'utf8');

      const asset = {
        id: `mm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        type: 'meeting',
        title: options.title || `腾讯会议 ${new Date().toLocaleDateString('zh-CN')}`,
        description: options.description || '腾讯会议录屏及转译文本',
        filePath: '',
        fileName: '',
        fileSize: (options.transcript || '').length,
        mimeType: 'text/plain',
        thumbnailPath: null,
        ocrText: null,
        transcript: (options.transcript || '').substring(0, 5000),
        transcriptPath: `transcripts/${transcriptFileName}`,
        duration: options.duration || null,
        meetingUrl: options.meetingUrl || '',
        atomIds: [],
        clusterIds: [],
        entityNames: [],
        tags: options.tags || ['腾讯会议'],
        source: 'meeting',
        sourceDetail: options.meetingId || '',
        url: options.meetingUrl || '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        processingStatus: 'completed'
      };

      index.assets.unshift(asset);
      saveMultimodalIndex(index);
      return { success: true, asset };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 列表查询
  ipcMain.handle('multimodal:list', async (event, options) => {
    try {
      const index = loadMultimodalIndex();
      let assets = [...index.assets];

      if (options?.type && options.type !== 'all') {
        assets = assets.filter(a => a.type === options.type);
      }
      if (options?.keyword) {
        const q = options.keyword.toLowerCase();
        assets = assets.filter(a =>
          (a.title || '').toLowerCase().includes(q) ||
          (a.description || '').toLowerCase().includes(q) ||
          (a.ocrText || '').toLowerCase().includes(q) ||
          (a.transcript || '').toLowerCase().includes(q) ||
          (a.tags || []).some(t => t.toLowerCase().includes(q))
        );
      }

      const page = options?.page || 1;
      const pageSize = options?.pageSize || 20;
      const start = (page - 1) * pageSize;
      const paginated = assets.slice(start, start + pageSize);

      return { assets: paginated, total: assets.length, page, pageSize };
    } catch (err) {
      return { assets: [], total: 0, error: err.message };
    }
  });

  // 获取详情
  ipcMain.handle('multimodal:get', async (event, id) => {
    try {
      const index = loadMultimodalIndex();
      const asset = index.assets.find(a => a.id === id);
      if (!asset) return { asset: null, error: '未找到' };

      // 读取完整转写文本
      if (asset.transcriptPath) {
        const mmPath = getMultimodalPath();
        const fullPath = path.join(mmPath, asset.transcriptPath);
        if (fs.existsSync(fullPath)) {
          asset.transcript = fs.readFileSync(fullPath, 'utf8');
        }
      }

      return { asset };
    } catch (err) {
      return { asset: null, error: err.message };
    }
  });

  // 删除资产
  ipcMain.handle('multimodal:delete', async (event, id) => {
    try {
      const mmPath = getMultimodalPath();
      const index = loadMultimodalIndex();
      const asset = index.assets.find(a => a.id === id);
      if (!asset) return { success: false, error: '未找到' };

      // 删除文件
      if (asset.filePath) {
        const fullPath = path.join(mmPath, asset.filePath);
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      }
      if (asset.transcriptPath) {
        const fullPath = path.join(mmPath, asset.transcriptPath);
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      }

      index.assets = index.assets.filter(a => a.id !== id);
      saveMultimodalIndex(index);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 更新元数据
  ipcMain.handle('multimodal:update', async (event, id, updates) => {
    try {
      const index = loadMultimodalIndex();
      const asset = index.assets.find(a => a.id === id);
      if (!asset) return { success: false, error: '未找到' };

      if (updates.title !== undefined) asset.title = updates.title;
      if (updates.tags !== undefined) asset.tags = updates.tags;
      if (updates.description !== undefined) asset.description = updates.description;
      asset.updatedAt = new Date().toISOString();

      saveMultimodalIndex(index);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 统计
  ipcMain.handle('multimodal:stats', async () => {
    try {
      const index = loadMultimodalIndex();
      const assets = index.assets;
      return {
        total: assets.length,
        byType: {
          image: assets.filter(a => a.type === 'image').length,
          audio: assets.filter(a => a.type === 'audio').length,
          video: assets.filter(a => a.type === 'video').length,
          document: assets.filter(a => a.type === 'document').length,
          url: assets.filter(a => a.type === 'url').length,
          meeting: assets.filter(a => a.type === 'meeting').length
        },
        totalSize: assets.reduce((sum, a) => sum + (a.fileSize || 0), 0),
        bookCount: (index.books || []).length
      };
    } catch (err) {
      return { total: 0, byType: {}, totalSize: 0, bookCount: 0 };
    }
  });

  // AI 处理资产（OCR/转写/摘要）
  ipcMain.handle('multimodal:process', async (event, id) => {
    try {
      if (!authState.isLoggedIn) return { success: false, error: '需要登录后使用 AI 处理' };

      const mmPath = getMultimodalPath();
      const index = loadMultimodalIndex();
      const asset = index.assets.find(a => a.id === id);
      if (!asset) return { success: false, error: '未找到' };

      asset.processingStatus = 'processing';
      saveMultimodalIndex(index);

      // 准备上下文（包含更丰富的资产信息）
      const assetInfo = {
        type: asset.type,
        title: asset.title || asset.original_name || '',
        originalName: asset.original_name || '',
        description: asset.description || '',
        url: asset.url || '',
        tags: asset.tags || [],
        transcript: (asset.transcript || '').substring(0, 3000),
        ocrText: asset.ocrText || '',
        fileSize: asset.file_size || 0,
        createdAt: asset.created_at || ''
      };
      // 尽量提取更多文本内容
      let textContent = '';
      if (asset.type === 'url') {
        textContent = asset.url || asset.description || '';
      } else if (asset.type === 'meeting') {
        textContent = asset.transcript || asset.description || '';
      } else if (asset.type === 'image') {
        textContent = asset.ocrText || asset.description || '';
      } else {
        textContent = asset.transcript || asset.ocrText || asset.description || '';
      }
      assetInfo.textContent = textContent.substring(0, 3000);
      contextStr = JSON.stringify(assetInfo);

      // 调用 ADP 处理
      const config = await insight.getInsightADPConfig('activation');
      const processPrompt = `你是一个多模态知识处理助手。对以下资产进行分析，返回 JSON：
{
  "title": "更精确的标题",
  "description": "200字以内的摘要描述",
  "tags": ["标签1", "标签2"],
  "entities": ["实体1", "实体2"],
  "keyPoints": ["要点1", "要点2"]
}

资产信息：
${contextStr}`;

      const result = await insight.callADPForInsight(config, processPrompt, contextStr, 'multimodal_process');

      let updated = false;
      if (result.title && result.title !== asset.title) { asset.title = result.title; updated = true; }
      if (result.description) { asset.description = result.description; updated = true; }
      if (result.tags && Array.isArray(result.tags)) { asset.tags = result.tags; updated = true; }
      if (result.entities) asset.entityNames = result.entities;
      asset.processingStatus = 'completed';
      asset.updatedAt = new Date().toISOString();
      saveMultimodalIndex(index);

      return { success: true, asset, updated };
    } catch (err) {
      // 标记失败
      try {
        const index = loadMultimodalIndex();
        const asset = index.assets.find(a => a.id === id);
        if (asset) {
          asset.processingStatus = 'failed';
          saveMultimodalIndex(index);
        }
      } catch (_) {}
      return { success: false, error: err.message };
    }
  });

  // 生成知识书本
  ipcMain.handle('multimodal:generate-book', async (event, options) => {
    try {
      if (!authState.isLoggedIn) return { success: false, error: '需要登录后使用' };

      const knowledgeStore = ctx.getKnowledgeStore();
      const memoryStore = ctx.getMemoryStore();

      const index = loadMultimodalIndex();
      const assets = index.assets;
      const knowledgeAtoms = knowledgeStore ? knowledgeStore.atoms : [];
      const clusters = knowledgeStore ? knowledgeStore.clusters : [];

      // 构建知识概要（包含实际内容）
      const summary = {
        totalAssets: assets.length,
        assetTypes: {},
        totalAtoms: knowledgeAtoms.length,
        totalClusters: clusters.length,
        recentAssets: assets.slice(0, 15).map(a => ({
          type: a.type,
          title: a.title || a.original_name || '',
          description: a.description || '',
          tags: a.tags || []
        })),
        // 包含知识原子实际内容（最多 20 条，每条截取 200 字）
        atomContents: knowledgeAtoms.slice(0, 20).map(a => ({
          content: (a.content || '').substring(0, 200),
          domain: a.domain || '未分类',
          type: a.type || 'fact'
        })),
        // 包含知识簇信息
        clusterInfo: clusters.slice(0, 10).map(c => ({
          name: c.name,
          atomCount: (c.atom_ids || []).length,
          status: c.status
        })),
        topDomains: {},
        topEntities: []
      };

      assets.forEach(a => { summary.assetTypes[a.type] = (summary.assetTypes[a.type] || 0) + 1; });
      knowledgeAtoms.forEach(a => { const d = a.domain || '未分类'; summary.topDomains[d] = (summary.topDomains[d] || 0) + 1; });

      if (memoryStore?.entityGraph) {
        summary.topEntities = Object.entries(memoryStore.entityGraph)
          .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
          .slice(0, 20)
          .map(([name, info]) => ({ name, type: info.type, count: info.count }));
      }

      // 调用 LLM 生成知识书本大纲（v2.4: 统一走 callAI，保证 JSON 格式）
      const bookPrompt = `你是一个知识体系整理专家。根据用户的知识库数据，生成一本结构化的知识书本。

⚠️ **title 命名规则（非常重要）**：
- 标题必须反映知识库的实际内容领域，不要用泛泛的"我的知识体系"
- 格式示例："AI与云计算知识体系"、"产品设计与用户体验知识库"、"金融科技与合规知识体系"
- 根据知识库中占比最高的领域来命名
- 如果知识库覆盖多个领域，取 TOP 2-3 个领域组合命名

返回 JSON：
{
  "title": "根据内容生成的具体标题（不要用'我的知识体系'这种泛泛名称）",
  "chapters": [
    {
      "title": "第一章：领域名",
      "summary": "本章概要（50-100字）",
      "sections": [
        { "title": "1.1 小节名", "content": "该小节的核心知识点描述（100-200字，要有实质内容）" }
      ]
    }
  ],
  "generatedAt": "生成时间"
}

知识库数据：
${JSON.stringify(summary)}`;

      const config = insight.getInsightADPConfig('activation');
      const result = await insight.callADPForInsight(config, bookPrompt, JSON.stringify(summary), 'book_generation');

      console.log('[Multimodal] Generate book AI raw result:', JSON.stringify(result).substring(0, 500));

      console.log('[Multimodal] Generate book AI result:', {
        hasTitle: !!result.title,
        hasChapters: !!(result.chapters && result.chapters.length),
        chaptersCount: result.chapters?.length || 0,
        resultKeys: Object.keys(result || {})
      });

      // 智能默认标题：如果 AI 没有返回好标题，基于知识库内容生成
      let bookTitle = result.title;
      if (!bookTitle || bookTitle === '我的知识体系' || bookTitle === '未命名') {
        // 根据知识库域名生成默认标题
        const topDomains = Object.entries(summary.topDomains || {}).sort((a, b) => b[1] - a[1]);
        const topDomainNames = topDomains.slice(0, 2).map(d => d[0]).filter(d => d !== '未分类');
        if (topDomainNames.length > 0) {
          bookTitle = `${topDomainNames.join('与')}知识体系`;
        } else {
          const date = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
          bookTitle = `知识体系 ${date}`;
        }
      }

      const book = {
        id: `book_${Date.now()}`,
        title: bookTitle || '我的知识体系',
        chapters: result.chapters || [],
        generatedAt: new Date().toISOString(),
        assetCount: assets.length,
        atomCount: knowledgeAtoms.length,
        clusterCount: clusters.length
      };

      // 保存书本
      const mmPath = getMultimodalPath();
      const bookFileName = `book_${Date.now()}.json`;
      fs.writeFileSync(path.join(mmPath, 'books', bookFileName), JSON.stringify(book, null, 2));

      if (!index.books) index.books = [];
      index.books.unshift({ id: book.id, title: book.title, generatedAt: book.generatedAt, fileName: bookFileName });
      saveMultimodalIndex(index);

      return { success: true, book };
    } catch (err) {
      console.error('[Multimodal] Generate book error:', err.message);
      return { success: false, error: err.message };
    }
  });

  // 获取知识书本列表
  ipcMain.handle('multimodal:get-books', async () => {
    try {
      const index = loadMultimodalIndex();
      const mmPath = getMultimodalPath();
      const books = (index.books || []).map(b => {
        try {
          const fullPath = path.join(mmPath, 'books', b.fileName);
          if (fs.existsSync(fullPath)) {
            const bookData = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
            console.log('[Multimodal] get-books: loaded', b.id, 'chapters:', bookData.chapters?.length || 0);
            return bookData;
          } else {
            console.warn('[Multimodal] get-books: file not found:', fullPath);
          }
        } catch (e) {
          console.warn('[Multimodal] get-books: parse error for', b.id, e.message);
        }
        return b;
      });
      return { books };
    } catch (err) {
      return { books: [], error: err.message };
    }
  });

  // 打开文件
  ipcMain.handle('multimodal:open-file', async (event, id) => {
    try {
      const mmPath = getMultimodalPath();
      const index = loadMultimodalIndex();
      const asset = index.assets.find(a => a.id === id);
      if (!asset || !asset.filePath) return { success: false, error: '无文件路径' };

      const fullPath = path.join(mmPath, asset.filePath);
      if (!fs.existsSync(fullPath)) return { success: false, error: '文件不存在' };

      shell.openPath(fullPath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 选择文件对话框
  ipcMain.handle('multimodal:pick-files', async () => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '支持的文件', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp3', 'wav', 'm4a', 'mp4', 'mov', 'pdf', 'docx', 'doc', 'pptx', 'ppt', 'xlsx', 'xls', 'txt', 'md', 'csv'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (result.canceled) return { files: [] };
      return { files: result.filePaths };
    } catch (err) {
      return { files: [], error: err.message };
    }
  });

  // 拖拽导入：从 Buffer 导入文件
  ipcMain.handle('multimodal:import-buffer', async (event, options) => {
    try {
      const mmPath = getMultimodalPath();
      const fileName = options.name || `file_${Date.now()}`;
      const ext = path.extname(fileName).toLowerCase();
      const baseName = path.basename(fileName, ext);

      // 确定资产类型
      let assetType = 'document';
      if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg'].includes(ext)) assetType = 'image';
      else if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'].includes(ext)) assetType = 'audio';
      else if (['.mp4', '.mov', '.avi', '.mkv', '.webm'].includes(ext)) assetType = 'video';

      // 保存文件到对应目录
      const subDir = assetType === 'image' ? 'images' : assetType === 'audio' ? 'audio' : assetType === 'video' ? 'video' : 'documents';
      const destDir = path.join(mmPath, 'assets', subDir);
      if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

      const destFileName = `${Date.now()}_${fileName}`;
      const destPath = path.join(destDir, destFileName);

      // 写入 buffer（支持 ArrayBuffer / Uint8Array / 普通数组）
      let buffer;
      if (options.buffer instanceof ArrayBuffer) {
        buffer = Buffer.from(options.buffer);
      } else if (ArrayBuffer.isView(options.buffer)) {
        buffer = Buffer.from(options.buffer.buffer, options.buffer.byteOffset, options.buffer.byteLength);
      } else if (Array.isArray(options.buffer)) {
        buffer = Buffer.from(options.buffer);
      } else {
        buffer = Buffer.from(options.buffer);
      }
      fs.writeFileSync(destPath, buffer);

      const stats = fs.statSync(destPath);
      const relativePath = path.relative(mmPath, destPath);

      // 更新索引
      const index = loadMultimodalIndex();
      const asset = {
        id: `mm_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
        type: assetType,
        title: baseName,
        filePath: relativePath,
        fileSize: stats.size,
        mimeType: options.type || '',
        tags: [],
        entities: [],
        processingStatus: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      if (!index.assets) index.assets = [];
      index.assets.unshift(asset);
      saveMultimodalIndex(index);

      return { success: true, asset };
    } catch (err) {
      console.error('[Multimodal] Import buffer error:', err.message);
      return { success: false, error: err.message };
    }
  });
}

module.exports = { register };
