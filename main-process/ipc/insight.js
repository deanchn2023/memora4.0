// ============================================================
// insight.js - v2.3 洞察模块 IPC 收敛层（主进程）
//
// 所有 insight:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：
//   { getSetting, normalizeADPUrl, getGlobalAIMode, callAI,
//     getAuthState, getRemoteConfig, getAuditLogger }
// 注意：
//   1. app.getPath('userData') 仅在 handler/task 运行时（app ready 后）执行，
//      本文件可在 ready 前被安全 require。
//   2. authState / remoteConfig / auditLogger 在 main.js 中均为会被重新赋值
//      的 let，统一经 getter 桥读取实时值，禁止快照。
//   3. getInsightADPConfig / callADPForInsight 同时被 multimodal.js 复用，
//      因此显式导出（不通过 register 暴露）。
// ============================================================
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULT_ADP_KNOWLEDGE_APP_KEY = '';

const DEFAULT_ADP_ACTIVATION_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
const DEFAULT_ADP_EVOLUTION_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
const DEFAULT_ADP_CONFLICT_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;

let ctx = {};

// 实时登录态桥（authState 在 main.js 中会被登录/注销重新赋值）
const authState = {
  get isLoggedIn() {
    const s = ctx.getAuthState && ctx.getAuthState();
    return !!(s && s.isLoggedIn);
  },
  get user() {
    const s = ctx.getAuthState && ctx.getAuthState();
    return s ? s.user : undefined;
  }
};

// auditLogger 在 whenReady 中晚于本模块注册初始化，经 getter 取实时实例
const auditLogger = {
  log(...args) {
    const l = ctx.getAuditLogger && ctx.getAuditLogger();
    if (l) l.log(...args);
  }
};

function getSetting(key) { return ctx.getSetting(key); }
function normalizeADPUrl(url) { return ctx.normalizeADPUrl(url); }
function getGlobalAIMode() { return ctx.getGlobalAIMode(); }
async function callAI(options) { return ctx.callAI(options); }

function register(deps) {
  ctx = deps || {};

  // 获取知识活化推荐（同步接口 — 读取缓存）
  ipcMain.handle('insight:get-activations', async () => {
    try {
      if (!authState.isLoggedIn) {
        return { items: [], error: '需要登录后使用' };
      }
      // 优先返回缓存
      const cached = insightTaskManager.getCachedResult('activations');
      if (cached) return cached.result;
      return { items: [] };
    } catch (err) {
      return { items: [], error: err.message };
    }
  });

  // 发起异步任务
  ipcMain.handle('insight:start-task', async (event, { taskType }) => {
    try {
      if (!authState.isLoggedIn) {
        return { success: false, error: '需要登录后使用' };
      }

      // 如果同类型任务正在运行，返回当前状态
      if (insightTaskManager.isRunning(taskType)) {
        return { success: true, taskId: insightTaskManager.getStatus(taskType).taskId, status: 'already_running' };
      }

      const taskId = insightTaskManager.start(taskType);
      console.log(`[Insight] Task started: ${taskType} (${taskId})`);

      // 异步执行，不阻塞 IPC 返回
      setImmediate(async () => {
        try {
          let result;
          switch (taskType) {
            case 'activations': result = await _runActivationTask(); break;
            case 'gap_analysis': result = await _runGapAnalysisTask(); break;
            case 'evolutions': result = await _runEvolutionTask(); break;
            case 'conflict_detection': result = await _runConflictDetectionTask(); break;
            default: throw new Error(`Unknown task type: ${taskType}`);
          }

          insightTaskManager.complete(taskType, result);
          console.log(`[Insight] Task completed: ${taskType}`);

          // 推送结果到渲染进程
          try {
            event.sender.send('insight:task-complete', { taskType, taskId, result, completedAt: Date.now() });
          } catch (sendErr) {
            console.warn('[Insight] Failed to send task result:', sendErr.message);
          }
        } catch (err) {
          insightTaskManager.fail(taskType, err.message);
          console.error(`[Insight] Task failed: ${taskType}`, err.message);
          try {
            event.sender.send('insight:task-complete', { taskType, error: err.message, completedAt: Date.now() });
          } catch (_) {}
        }
      });

      return { success: true, taskId, status: 'started' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 获取缓存结果
  ipcMain.handle('insight:get-cached-result', async (event, { taskType }) => {
    const cached = insightTaskManager.getCachedResult(taskType);
    return cached;
  });

  // 注入测试数据到缓存（开发调试用，不调 AI 直接展示）
  ipcMain.handle('insight:inject-test-data', async (event, { taskType, result }) => {
    try {
      insightTaskManager.injectCache(taskType, result);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 获取任务状态
  ipcMain.handle('insight:get-task-status', async (event, { taskType }) => {
    return insightTaskManager.getStatus(taskType);
  });

  // 旧接口兼容：读取缓存结果
  ipcMain.handle('insight:analyze-gaps', async () => {
    const cached = insightTaskManager.getCachedResult('gap_analysis');
    if (cached) return cached.result;
    return { gaps: [], suggestions: '' };
  });

  ipcMain.handle('insight:get-evolutions', async () => {
    const cached = insightTaskManager.getCachedResult('evolutions');
    if (cached) return cached.result;
    return { items: [] };
  });

  ipcMain.handle('insight:get-conflicts', async () => {
    try {
      const userDataPath = app.getPath('userData');
      const conflictsPath = path.join(userDataPath, 'insight', 'conflicts.json');
      if (fs.existsSync(conflictsPath)) {
        const data = JSON.parse(fs.readFileSync(conflictsPath, 'utf8'));
        return { items: data.conflicts || [] };
      }
      return { items: [] };
    } catch (err) {
      return { items: [], error: err.message };
    }
  });

  ipcMain.handle('insight:detect-conflicts', async () => {
    const cached = insightTaskManager.getCachedResult('conflict_detection');
    if (cached) return cached.result;
    return { items: [] };
  });

  // 解决冲突
  ipcMain.handle('insight:resolve-conflict', async (event, data) => {
    try {
      const userDataPath = app.getPath('userData');
      const conflictsPath = path.join(userDataPath, 'insight', 'conflicts.json');
      if (fs.existsSync(conflictsPath)) {
        const file = JSON.parse(fs.readFileSync(conflictsPath, 'utf8'));
        file.conflicts = (file.conflicts || []).filter(c => c.entity !== data.entity);
        fs.writeFileSync(conflictsPath, JSON.stringify(file, null, 2));
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

// 洞察异步任务管理器
const insightTaskManager = {
  tasks: new Map(),       // taskType -> { status, taskId, startedAt, result, error }
  cache: new Map(),       // taskType -> { result, completedAt }

  start(taskType) {
    const taskId = `insight_${taskType}_${Date.now()}`;
    const task = { status: 'running', taskId, startedAt: Date.now(), result: null, error: null };
    this.tasks.set(taskType, task);
    return taskId;
  },

  complete(taskType, result) {
    const task = this.tasks.get(taskType);
    if (task) {
      task.status = 'completed';
      task.result = result;
    }
    this.cache.set(taskType, { result, completedAt: Date.now() });
  },

  fail(taskType, error) {
    const task = this.tasks.get(taskType);
    if (task) {
      task.status = 'failed';
      task.error = error;
    }
  },

  getStatus(taskType) {
    const task = this.tasks.get(taskType);
    return task ? { status: task.status, taskId: task.taskId, startedAt: task.startedAt } : { status: 'none' };
  },

  getCachedResult(taskType) {
    return this.cache.get(taskType) || null;
  },

  isRunning(taskType) {
    const task = this.tasks.get(taskType);
    return task && task.status === 'running';
  },

  // 注入缓存数据（用于测试数据或离线数据恢复）
  injectCache(taskType, result) {
    this.cache.set(taskType, { result, completedAt: Date.now() });
    console.log(`[Insight] Cache injected for: ${taskType}`);
  }
};

// 知识活化后台执行逻辑
async function _runActivationTask() {
  const userDataPath = app.getPath('userData');

  // 收集最近7天的记忆作为上下文
  const memoryDataPath = path.join(userDataPath, 'memory', 'memories.json');
  let recentMemories = [];
  if (fs.existsSync(memoryDataPath)) {
    try {
      const all = JSON.parse(fs.readFileSync(memoryDataPath, 'utf8'));
      const sevenDaysAgo = Date.now() - 7 * 86400000;
      recentMemories = (all.memories || all || []).filter(m => {
        const ts = new Date(m.created_at || m.createdAt || 0).getTime();
        return ts > sevenDaysAgo;
      }).slice(0, 20);
    } catch (_) {}
  }

  // 收集知识原子摘要
  const atomsPath = path.join(userDataPath, 'knowledge', 'atoms.json');
  let atomsSummary = [];
  if (fs.existsSync(atomsPath)) {
    try {
      const all = JSON.parse(fs.readFileSync(atomsPath, 'utf8'));
      atomsSummary = (all.atoms || all || []).slice(0, 30).map(a => ({
        id: a.id, content: (a.content || '').substring(0, 100), domain: a.domain
      }));
    } catch (_) {}
  }

  // 收集实体图谱
  const entityPath = path.join(userDataPath, 'memory', 'entity-graph.json');
  let topEntities = [];
  if (fs.existsSync(entityPath)) {
    try {
      const graph = JSON.parse(fs.readFileSync(entityPath, 'utf8'));
      const entities = graph.entities || {};
      topEntities = Object.entries(entities)
        .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
        .slice(0, 15)
        .map(([name, info]) => ({ name, type: info.type, count: info.count }));
    } catch (_) {}
  }

  // 调用 ADP
  const config = getInsightADPConfig('activation');
  const promptTemplate = loadPromptTemplate('knowledge_activation');
  const contextStr = JSON.stringify({
    recentMemories: recentMemories.map(m => ({ content: (m.content || '').substring(0, 200), category: m.category, layer: m.layer })),
    atoms: atomsSummary,
    topEntities,
    userRole: authState.user?.role || '未知'
  });
  const result = await callADPForInsight(config, promptTemplate, contextStr, 'knowledge_activation');
  return { items: result.activations || [], summary: result.summary || '' };
}

// 知识缺口分析后台执行逻辑
async function _runGapAnalysisTask() {
  const userDataPath = app.getPath('userData');

  const entityPath = path.join(userDataPath, 'memory', 'entity-graph.json');
  let topEntities = [];
  if (fs.existsSync(entityPath)) {
    try {
      const graph = JSON.parse(fs.readFileSync(entityPath, 'utf8'));
      const entities = graph.entities || {};
      topEntities = Object.entries(entities)
        .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
        .slice(0, 20)
        .map(([name, info]) => ({ name, type: info.type, count: info.count }));
    } catch (_) {}
  }

  const atomsPath = path.join(userDataPath, 'knowledge', 'atoms.json');
  let atomContents = [];
  if (fs.existsSync(atomsPath)) {
    try {
      const all = JSON.parse(fs.readFileSync(atomsPath, 'utf8'));
      atomContents = (all.atoms || all || []).map(a => (a.content || '').substring(0, 100));
    } catch (_) {}
  }

  const gaps = topEntities.filter(e => e.count >= 3 && !atomContents.some(c => c.includes(e.name))).map(e => ({
    entity: e.name,
    type: e.type,
    mentionCount: e.count,
    reason: `"${e.name}" 最近被提及 ${e.count} 次，但知识库中无相关记录`,
    suggestedActions: [`搜索关于"${e.name}"的资料`, `记录你对"${e.name}"的理解`]
  }));

  if (gaps.length > 0) {
    try {
      const config = getInsightADPConfig('activation');
      const promptTemplate = loadPromptTemplate('knowledge_activation');
      const contextStr = JSON.stringify({ gaps: gaps.slice(0, 10), atomCount: atomContents.length, entityCount: topEntities.length });
      const result = await callADPForInsight(config, promptTemplate, contextStr, 'gap_analysis');
      return { gaps, suggestions: result.summary || '' };
    } catch (_) {
      return { gaps, suggestions: '' };
    }
  }

  return { gaps: [], suggestions: '知识库状态良好，未发现明显缺口。' };
}

// 知识演化后台执行逻辑
async function _runEvolutionTask() {
  const userDataPath = app.getPath('userData');

  const articlesPath = path.join(userDataPath, 'knowledge', 'articles');
  let articles = [];
  if (fs.existsSync(articlesPath)) {
    try {
      const files = fs.readdirSync(articlesPath).filter(f => f.endsWith('.json'));
      articles = files.slice(0, 10).map(f => {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(articlesPath, f), 'utf8'));
          return { title: data.title || '', created_at: data.created_at || '', cluster_id: data.cluster_id || '' };
        } catch (_) { return null; }
      }).filter(Boolean);
    } catch (_) {}
  }

  const clustersPath = path.join(userDataPath, 'knowledge', 'clusters.json');
  let clusters = [];
  if (fs.existsSync(clustersPath)) {
    try {
      const all = JSON.parse(fs.readFileSync(clustersPath, 'utf8'));
      clusters = (all.clusters || all || []).slice(0, 15).map(c => ({
        id: c.id, name: c.name, atomCount: (c.atom_ids || []).length, status: c.status, updated_at: c.updated_at || c.created_at
      }));
    } catch (_) {}
  }

  // 记忆增长趋势
  const memoryDataPath = path.join(userDataPath, 'memory', 'memories.json');
  let memoryGrowth = [];
  if (fs.existsSync(memoryDataPath)) {
    try {
      const all = JSON.parse(fs.readFileSync(memoryDataPath, 'utf8'));
      const mems = all.memories || all || [];
      const byDate = {};
      mems.forEach(m => {
        const d = (m.created_at || m.createdAt || '').substring(0, 10);
        byDate[d] = (byDate[d] || 0) + 1;
      });
      memoryGrowth = Object.entries(byDate).sort((a, b) => a[0].localeCompare(b[0])).slice(-7).map(([d, c]) => ({ date: d, count: c }));
    } catch (_) {}
  }

  const config = getInsightADPConfig('evolution');
  const promptTemplate = loadPromptTemplate('knowledge_evolution');
  const contextStr = JSON.stringify({ articles, clusters, memoryGrowth, totalArticles: articles.length, totalClusters: clusters.length });
  const result = await callADPForInsight(config, promptTemplate, contextStr, 'knowledge_evolution');

  const localEvolutions = [];
  clusters.filter(c => c.status === 'distilled').forEach(c => {
    localEvolutions.push({
      type: 'merge',
      content: `知识簇"${c.name}"已完成蒸馏，包含 ${c.atomCount} 个知识原子`,
      detail: `自动合并为知识文章`,
      timeAgo: formatTimeAgo(c.updated_at),
      impact: 'medium'
    });
  });

  return { items: [...localEvolutions, ...(result.evolutions || [])], trends: result.trends || {} };
}

// 冲突检测后台执行逻辑
async function _runConflictDetectionTask() {
  const userDataPath = app.getPath('userData');

  const memoryDataPath = path.join(userDataPath, 'memory', 'memories.json');
  const entityPath = path.join(userDataPath, 'memory', 'entity-graph.json');

  let entities = {};
  let memoriesByEntity = {};

  if (fs.existsSync(entityPath)) {
    try { entities = JSON.parse(fs.readFileSync(entityPath, 'utf8')).entities || {}; } catch (_) {}
  }

  if (fs.existsSync(memoryDataPath)) {
    try {
      const all = JSON.parse(fs.readFileSync(memoryDataPath, 'utf8'));
      const mems = all.memories || all || [];
      Object.keys(entities).forEach(entityName => {
        memoriesByEntity[entityName] = mems.filter(m =>
          (m.content || '').includes(entityName)
        ).slice(0, 10).map(m => ({
          content: (m.content || '').substring(0, 200),
          category: m.category,
          created_at: m.created_at || m.createdAt
        }));
      });
    } catch (_) {}
  }

  const candidateEntities = Object.entries(entities)
    .filter(([_, info]) => (info.count || 0) >= 3)
    .filter(([name]) => (memoriesByEntity[name] || []).length >= 2)
    .slice(0, 5);

  const allConflicts = [];
  const config = getInsightADPConfig('conflict');

  for (const [entityName] of candidateEntities) {
    try {
      const promptTemplate = loadPromptTemplate('knowledge_conflict_detection');
      const contextStr = JSON.stringify({
        entity: entityName,
        memories: memoriesByEntity[entityName] || []
      });
      const result = await callADPForInsight(config, promptTemplate, contextStr, 'conflict_detection');
      if (result.hasConflict && result.conflicts) {
        allConflicts.push(...result.conflicts.map(c => ({ ...c, entity: c.entity || entityName })));
      }
    } catch (_) { continue; }
  }

  // 保存到本地
  const insightDir = path.join(userDataPath, 'insight');
  if (!fs.existsSync(insightDir)) fs.mkdirSync(insightDir, { recursive: true });
  fs.writeFileSync(path.join(insightDir, 'conflicts.json'), JSON.stringify({ conflicts: allConflicts, updatedAt: new Date().toISOString() }, null, 2));

  return { items: allConflicts };
}

function getInsightADPConfig(type) {
  const remoteConfig = ctx.getRemoteConfig();
  const adpUrl = normalizeADPUrl(getSetting('adp_url') || (remoteConfig?.adp?.url) || 'https://wss.lke.cloud.tencent.com/adp/v2/chat');

  let appKey;
  switch (type) {
    case 'activation':
      appKey = getSetting('adp_activation_app_key') || (remoteConfig?.adp?.activation_app_key) || DEFAULT_ADP_ACTIVATION_APP_KEY;
      break;
    case 'evolution':
      appKey = getSetting('adp_evolution_app_key') || (remoteConfig?.adp?.evolution_app_key) || DEFAULT_ADP_EVOLUTION_APP_KEY;
      break;
    case 'conflict':
      appKey = getSetting('adp_conflict_app_key') || (remoteConfig?.adp?.conflict_app_key) || DEFAULT_ADP_CONFLICT_APP_KEY;
      break;
    default:
      appKey = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
  }

  return { appKey: appKey.trim(), url: adpUrl };
}

// 加载 Prompt 模板
function loadPromptTemplate(name) {
  const promptPath = path.join(__dirname, '..', '..', 'prompts', `${name}.md`);
  if (fs.existsSync(promptPath)) {
    return fs.readFileSync(promptPath, 'utf8');
  }
  return '';
}

// 调用 ADP 进行洞察分析（非流式，同步等待结果）
// v2.3: LLM 模式下自动切换为 LLM 调用
// v2.4: Agent 模式下也走 LLM（洞察分析需要结构化 JSON，ADP 智能体无法保证 JSON 格式）
async function callADPForInsight(config, promptTemplate, contextStr, module) {
  // v2.4: LLM 和 Agent 模式都走 LLM（结构化 JSON 输出必须走 LLM）
  const mode = getGlobalAIMode();
  // cc / llm / agent 模式都走 LLM（结构化 JSON 输出必须走 LLM）
  if (mode === 'llm' || mode === 'agent' || mode === 'cc') {
    return await _callLLMForInsight(promptTemplate, contextStr, module);
  }

  const https = require('https');
  const http = require('http');

  const convId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const visitorId = `insight_${authState.user?.id || 'local'}_${Date.now()}`;

  const requestBody = {
    AppKey: config.appKey,
    ConversationId: convId,
    VisitorId: visitorId,
    Contents: [{ Type: 'text', Text: `${promptTemplate}\n\n## 当前知识库数据\n\n${contextStr}` }],
    RequestId: requestId,
    Stream: 'disable'
  };

  const urlObj = new URL(config.url);
  const isHttps = urlObj.protocol === 'https:';
  const requester = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    const req = requester.request({
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      }
    }, (res) => {
      let fullText = '';
      res.on('data', (chunk) => { fullText += chunk.toString(); });
      res.on('end', () => {
        try {
          // 尝试从 SSE 事件中提取 JSON
          let jsonStr = '';
          const lines = fullText.split('\n');
          for (const line of lines) {
            if (line.startsWith('data:')) {
              const data = line.substring(5).trim();
              if (data === '[DONE]') continue;
              try {
                const parsed = JSON.parse(data);
                if (parsed.content) jsonStr += parsed.content;
              } catch (_) {}
            }
          }
          // 如果没有从 SSE 提取到内容，尝试直接解析
          if (!jsonStr) {
            try {
              const parsed = JSON.parse(fullText);
              jsonStr = parsed.content || parsed.text || fullText;
            } catch (_) {
              jsonStr = fullText;
            }
          }

          // 从文本中提取 JSON（兼容 markdown 代码块包裹）
          let cleanJsonStr = jsonStr.trim();
          const mdMatch = cleanJsonStr.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/);
          if (mdMatch) cleanJsonStr = mdMatch[1].trim();

          // 尝试直接解析
          try {
            const result = JSON.parse(cleanJsonStr);
            auditLogger.log({
              module: `insight_${module}`,
              action: 'adp_call',
              inputTokens: contextStr.length,
              status: 'success'
            });
            resolve(result);
          } catch (_) {}

          // 回退：正则提取
          const jsonMatch = cleanJsonStr.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const result = JSON.parse(jsonMatch[0]);
            auditLogger.log({
              module: `insight_${module}`,
              action: 'adp_call',
              inputTokens: contextStr.length,
              status: 'success'
            });
            resolve(result);
          } else {
            resolve({ summary: jsonStr.substring(0, 500) });
          }
        } catch (e) {
          console.error('[Insight] Parse ADP response error:', e.message);
          resolve({ summary: '分析完成，但结果格式异常' });
        }
      });
    });

    req.on('error', (e) => reject(e));
    req.setTimeout(300000, () => { req.destroy(); reject(new Error('ADP 请求超时')); });
    req.write(JSON.stringify(requestBody));
    req.end();
  });
}

// LLM 模式下的洞察分析（替代 callADPForInsight）
async function _callLLMForInsight(promptTemplate, contextStr, module) {
  try {
    console.log('[Insight] Calling LLM for insight, module:', module);
    const isBookGen = module === 'book_generation';
    const { response } = await callAI({
      module: `insight_${module}`,
      category: isBookGen ? 'highvol' : 'lowvol',
      messages: [
        { role: 'user', content: `${promptTemplate}\n\n## 当前知识库数据\n\n${contextStr}` }
      ],
      fetchOptions: {
        temperature: 0.3,
        max_tokens: isBookGen ? 8000 : 4000,
        // 结构化输出：强制 JSON 格式（避免 LLM 包裹 markdown 代码块）
        ...(isBookGen ? { response_format: { type: 'json_object' } } : {})
      },
    });

    if (!response || !response.ok) {
      console.error('[Insight] LLM response not ok:', response?.status);
      return { summary: 'LLM 调用失败，请稍后重试' };
    }

    let fullText = '';
    // 优先使用 auditedDeepSeekCall 已解析的 _fullContent（避免重复读取 body）
    if (response._fullContent) {
      fullText = response._fullContent;
      console.log('[Insight] Using _fullContent from audit, length:', fullText.length);
    } else {
      try {
        const data = await response.json();
        fullText = data.choices?.[0]?.message?.content || '';
        console.log('[Insight] Using response.json(), length:', fullText.length);
      } catch (bodyErr) {
        console.error('[Insight] response.json() failed (body may be consumed):', bodyErr.message);
        return { summary: '分析失败: 无法读取 LLM 响应' };
      }
    }

    if (!fullText || fullText.trim().length === 0) {
      console.error('[Insight] LLM returned empty content');
      return { summary: 'LLM 返回内容为空' };
    }

    console.log('[Insight] LLM raw response length:', fullText.length, 'first 200:', fullText.substring(0, 200));

    // 提取 JSON：1) 先剥离 markdown 代码块  2) 尝试直接解析  3) 回退到正则提取
    let cleanText = fullText.trim();

    // 剥离 markdown 代码块包裹（```json ... ``` 或 ``` ... ```）
    const mdMatch = cleanText.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/);
    if (mdMatch) {
      cleanText = mdMatch[1].trim();
      console.log('[Insight] Stripped markdown code block, new length:', cleanText.length);
    }

    // 尝试直接解析
    try {
      const result = JSON.parse(cleanText);
      console.log('[Insight] Direct JSON parse success, keys:', Object.keys(result));
      if (auditLogger) {
        auditLogger.log({
          module: `insight_${module}_llm`,
          action: 'llm_call',
          inputTokens: contextStr.length,
          status: 'success'
        });
      }
      return result;
    } catch (directErr) {
      console.warn('[Insight] Direct JSON parse failed:', directErr.message);
    }

    // 回退：正则提取第一个完整的 JSON 对象
    const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const result = JSON.parse(jsonMatch[0]);
        console.log('[Insight] Regex-extracted JSON parse success, keys:', Object.keys(result));
        if (auditLogger) {
          auditLogger.log({
            module: `insight_${module}_llm`,
            action: 'llm_call',
            inputTokens: contextStr.length,
            status: 'success'
          });
        }
        return result;
      } catch (regexErr) {
        console.error('[Insight] Regex-extracted JSON parse also failed:', regexErr.message);
        // 尝试修复常见问题：截断的 JSON（找到最后一个完整的 } ）
        const lastBrace = jsonMatch[0].lastIndexOf('}');
        if (lastBrace > 0) {
          try {
            const truncatedJson = jsonMatch[0].substring(0, lastBrace + 1);
            const result = JSON.parse(truncatedJson);
            console.log('[Insight] Truncated JSON repair success, keys:', Object.keys(result));
            if (auditLogger) {
              auditLogger.log({
                module: `insight_${module}_llm`,
                action: 'llm_call',
                inputTokens: contextStr.length,
                status: 'success'
              });
            }
            return result;
          } catch (_) {}
        }
      }
    }

    console.error('[Insight] All JSON extraction methods failed. Raw text (first 500):', fullText.substring(0, 500));
    return { summary: fullText.substring(0, 500) };
  } catch (e) {
    console.error('[Insight] LLM call error:', e.message);
    return { summary: '分析失败: ' + e.message };
  }
}

// 时间格式化
function formatTimeAgo(dateStr) {
  if (!dateStr) return '';
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天前`;
  return `${Math.floor(days / 30)}个月前`;
}

module.exports = {
  register,
  // 供 multimodal.js 复用的共享 helper
  getInsightADPConfig,
  callADPForInsight
};
