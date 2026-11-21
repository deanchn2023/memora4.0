// ============================================================
// vector.js - v3.1 向量数据库 IPC 收敛层（主进程）
//
// 所有 vector:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入（均为运行态单例的 getter，严禁快照）：
//   { getVectorIndex, getUnifiedContextLayer, getVectorQueue,
//     getNotebook, getMemoryStore, getDb, getEmbeddingService }
// 另导出 checkVectorConsistency()，供 main.js 在向量库 init 成功后做启动一致性检查。
// ============================================================
const { ipcMain } = require('electron');

let ctx = {};

/**
 * 启动时一致性检查：检测向量索引与原始数据的差异
 */
async function checkVectorConsistency() {
  const vectorIndex = ctx.getVectorIndex && ctx.getVectorIndex();
  const notebook = ctx.getNotebook && ctx.getNotebook();
  const memoryStore = ctx.getMemoryStore && ctx.getMemoryStore();
  const db = ctx.getDb && ctx.getDb();
  if (!vectorIndex || !vectorIndex.initialized) return;
  try {
    const status = vectorIndex.getStatus();
    const noteCount = notebook ? notebook.getAllNotes().length : 0;
    const memoryCount = memoryStore ? (memoryStore.memories?.length || 0) : 0;
    const taskCount = db?.data?.tasks?.length || 0;
    const indexedNoteCount = status.collections.notes?.docCount || 0;
    const indexedMemoryCount = status.collections.memories?.docCount || 0;
    const indexedTaskCount = status.collections.tasks?.docCount || 0;

    const totalDataCount = noteCount + memoryCount + taskCount;
    const totalIndexedCount = indexedNoteCount + indexedMemoryCount + indexedTaskCount;

    // 如果索引为0但有数据，或索引量与数据量差异超过20%，全量重建
    if (totalDataCount > 0 && (totalIndexedCount === 0 || totalIndexedCount < totalDataCount * 0.8)) {
      console.log(`[Vector] Consistency check: data=${totalDataCount} vs indexed=${totalIndexedCount}, auto-rebuilding...`);
      const notes = notebook ? notebook.getAllNotes() : [];
      const memories = memoryStore ? (memoryStore.memories || []) : [];
      const tasks = db?.data?.tasks || [];
      const result = await vectorIndex.rebuildAll(notes, memories, tasks, []);
      console.log('[Vector] Auto-rebuild complete:', result);
    } else {
      console.log(`[Vector] Consistency check passed: notes=${noteCount}/${indexedNoteCount}, memories=${memoryCount}/${indexedMemoryCount}, tasks=${taskCount}/${indexedTaskCount}`);
    }
  } catch (e) {
    console.error('[Vector] Consistency check failed:', e.message);
  }
}

function register(deps) {
  ctx = deps || {};

  // 混合语义搜索
  ipcMain.handle('vector:search', async (event, { query, sources, category, timeRange, limit, topK }) => {
    const vectorIndex = ctx.getVectorIndex();
    if (!vectorIndex || !vectorIndex.initialized) {
      return { success: false, error: 'Vector index not initialized', results: [] };
    }
    try {
      const results = await vectorIndex.hybridSearch(query, { sources, category, timeRange, limit, topK });
      return { success: true, results };
    } catch (e) {
      console.error('[Vector] search failed:', e.message);
      return { success: false, error: e.message, results: [] };
    }
  });

  // 笔记语义搜索
  ipcMain.handle('vector:search-notes', async (event, { query, category, limit }) => {
    const vectorIndex = ctx.getVectorIndex();
    if (!vectorIndex || !vectorIndex.initialized) {
      return { success: false, error: 'Vector index not initialized', results: [] };
    }
    try {
      const results = await vectorIndex.hybridSearch(query, { sources: ['notes'], category, limit: limit || 20, topK: limit || 20 });
      return { success: true, results };
    } catch (e) {
      return { success: false, error: e.message, results: [] };
    }
  });

  // RAG 上下文检索
  ipcMain.handle('vector:retrieve-rag', async (event, { query, intent, mode }) => {
    const unifiedContextLayer = ctx.getUnifiedContextLayer();
    if (!unifiedContextLayer) {
      return { success: false, error: 'Context layer not initialized', context: '', sources: [] };
    }
    try {
      const result = await unifiedContextLayer.retrieve(query, { intent, mode: mode || 'adp' });
      return { success: true, ...result };
    } catch (e) {
      console.error('[Vector] RAG retrieve failed:', e.message);
      return { success: false, error: e.message, context: '', sources: [] };
    }
  });

  // CC 模式上下文检索
  ipcMain.handle('vector:retrieve-cc', async (event, { query, workdir }) => {
    const unifiedContextLayer = ctx.getUnifiedContextLayer();
    if (!unifiedContextLayer) {
      return { success: false, error: 'Context layer not initialized', context: '', sources: [] };
    }
    try {
      const result = await unifiedContextLayer.retrieve(query, {
        mode: 'cc',
        topK: 5,
        tokenBudget: 1000,
        sources: ['memories', 'notes'],
      });
      return { success: true, ...result };
    } catch (e) {
      return { success: false, error: e.message, context: '', sources: [] };
    }
  });

  // 全量重建索引
  ipcMain.handle('vector:rebuild', async () => {
    const vectorIndex = ctx.getVectorIndex();
    const notebook = ctx.getNotebook();
    const memoryStore = ctx.getMemoryStore();
    const db = ctx.getDb();
    if (!vectorIndex || !vectorIndex.initialized) {
      return { success: false, error: 'Vector index not initialized' };
    }
    try {
      const notes = notebook ? notebook.getAllNotes() : [];
      const memories = memoryStore ? (memoryStore.memories || []) : [];
      const tasks = db?.data?.tasks || [];
      const result = await vectorIndex.rebuildAll(notes, memories, tasks, []);
      return { success: true, ...result };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 索引状态
  ipcMain.handle('vector:status', async () => {
    const vectorIndex = ctx.getVectorIndex();
    const vectorQueue = ctx.getVectorQueue && ctx.getVectorQueue();
    const embeddingService = ctx.getEmbeddingService && ctx.getEmbeddingService();
    const unifiedContextLayer = ctx.getUnifiedContextLayer();
    if (!vectorIndex) return { success: false, initialized: false };
    return {
      success: true,
      ...vectorIndex.getStatus(),
      queue: vectorQueue?.getStats(),
      // v3.1.2: 诊断信息
      embeddingProvider: embeddingService?.getProvider?.() || 'unknown',
      embeddingDim: embeddingService?.getDimension?.() || 0,
      contextLayerReady: !!unifiedContextLayer,
      contextLayerSkipped: unifiedContextLayer ? null : 'unifiedContextLayer is null (vectorIndex init may have failed)',
    };
  });

  // 浏览向量库内容（分页查看）
  ipcMain.handle('vector:browse', async (event, { collection, limit, offset }) => {
    const vectorIndex = ctx.getVectorIndex();
    if (!vectorIndex || !vectorIndex.initialized) {
      return { success: false, error: 'Vector index not initialized', docs: [] };
    }
    const col = vectorIndex.collections[collection];
    if (!col) return { success: false, error: 'Collection not found: ' + collection, docs: [] };

    try {
      const stats = col.stats;
      const topk = Math.min(limit || 50, 200);
      // 用空 filter 查询所有，利用 topk 限制
      const results = col.querySync({ topk, filter: '' });
      const start = offset || 0;
      const paged = results.slice(start, start + topk);

      return {
        success: true,
        collection,
        total: stats.docCount,
        docs: paged.map(doc => {
          const f = doc.fields || {};
          return {
            id: doc.id,
            score: doc.score,
            title: f.title || f.content?.substring(0, 60) || f.note_id || f.memory_id || f.task_id || f.atom_id || doc.id,
            content: f.content?.substring(0, 200) || '',
            category: f.category || '',
            type: f.type || '',
            status: f.status || '',
            created_at: f.created_at ? new Date(f.created_at).toLocaleString('zh-CN') : '',
            source_id: f.note_id || f.memory_id || f.task_id || f.atom_id || '',
          };
        }),
      };
    } catch (e) {
      return { success: false, error: e.message, docs: [] };
    }
  });

  // 向量库搜索测试
  ipcMain.handle('vector:debug-search', async (event, { query, collection, topK }) => {
    const vectorIndex = ctx.getVectorIndex();
    if (!vectorIndex || !vectorIndex.initialized) {
      return { success: false, error: 'Vector index not initialized', results: [] };
    }
    try {
      const sources = collection ? [collection] : ['notes', 'memories', 'tasks', 'knowledge'];
      const results = await vectorIndex.hybridSearch(query, { sources, topK: topK || 10, limit: topK || 10 });
      return { success: true, query, results };
    } catch (e) {
      return { success: false, error: e.message, results: [] };
    }
  });

  // 队列状态
  ipcMain.handle('vector:queue-status', async () => {
    const vectorQueue = ctx.getVectorQueue && ctx.getVectorQueue();
    if (!vectorQueue) return { success: false };
    return { success: true, ...vectorQueue.getStats() };
  });

  // v3.1.2: 诊断 — 测试统一上下文层检索（从 DevTools 调用）
  ipcMain.handle('vector:diagnose-context', async (event, { query }) => {
    const embeddingService = ctx.getEmbeddingService && ctx.getEmbeddingService();
    const vectorIndex = ctx.getVectorIndex();
    const unifiedContextLayer = ctx.getUnifiedContextLayer();
    const result = {
      embeddingProvider: embeddingService?.getProvider?.() || 'unknown',
      embeddingDim: embeddingService?.getDimension?.() || 0,
      vectorIndexInitialized: !!vectorIndex?.initialized,
      contextLayerReady: !!unifiedContextLayer,
    };

    if (!unifiedContextLayer) {
      result.error = 'unifiedContextLayer is null — vectorIndex.init() may have failed. Check main process logs for [Vector] errors.';
      return result;
    }

    try {
      const retrieveResult = await unifiedContextLayer.retrieve(query || '测试查询', {
        mode: 'cc',
        topK: 5,
        sources: ['notes', 'memories', 'tasks'],
      });
      result.retrieve = {
        context_length: retrieveResult.context?.length || 0,
        sources_count: retrieveResult.sources?.length || 0,
        sources: retrieveResult.sources?.map(s => ({ type: s.source_type, title: (s.title || '').substring(0, 30), score: s.score?.toFixed(4) })),
        meta: retrieveResult.retrieval_meta,
      };
      if (retrieveResult.context) {
        result.context_preview = retrieveResult.context.substring(0, 200);
      }
    } catch (e) {
      result.error = 'Retrieve failed: ' + e.message;
    }

    return result;
  });
}

module.exports = { register, checkVectorConsistency };
