/**
 * 忆境 Memora - 本地业务网关（v4.0）
 *
 * 设计定位：
 *  - 嵌入 Electron 主进程，作为业务数据的唯一属主对外提供 REST API
 *  - CLI（bin/memora.js）与 MCP（src/mcp/memora-server.js）均为网关的薄客户端，
 *    任何外部写入都经主进程内存态落盘，避免"第二进程直写 JSON 覆盖丢数据"
 *  - 仅监听 127.0.0.1，Bearer Token 鉴权，token 持久化在 {userData}/gateway.json
 *
 * 路由前缀：/api/*
 * 覆盖业务域：任务 / 笔记 / 记忆 / 知识库 / 画像 / 公开配置 / 文件库 / 日程 / 全局搜索 / 统计
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { registerConfigRoutes } = require('./config-routes');
const { registerEngineeringRoutes } = require('./engineering-routes');

const DEFAULT_PORT = 3747;

let httpServer = null;
let gwConfig = null; // { port, token }
let cfgPath = null;

// ========== 路由表 ==========
const routes = [];

function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(
    '^' + pattern.replace(/:[^/]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$'
  );
  routes.push({ method, regex, keys, handler });
}

// ========== 对外启动/停止 ==========

function startGateway({ db, notebook, memoryStore, knowledgeStore, userDataPath, getMainWindow,
                        getProfile, getDoclib, getPublicConfig, configService,
                        projectStore, docs, projectSecrets, getVaultLockState, scanner }) {
  if (httpServer) return;

  cfgPath = path.join(userDataPath, 'gateway.json');
  try {
    gwConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch { gwConfig = null; }
  if (!gwConfig || !gwConfig.token) {
    gwConfig = { port: DEFAULT_PORT, token: crypto.randomBytes(24).toString('hex') };
  }
  gwConfig.port = gwConfig.port || DEFAULT_PORT;
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({ port: gwConfig.port, token: gwConfig.token }, null, 2));
  } catch (e) {
    console.error('[Gateway] Failed to persist config:', e.message);
  }

  const notify = (domain, action, id) => {
    try {
      const win = getMainWindow && getMainWindow();
      if (win && !win.isDestroyed() && win.webContents) {
        win.webContents.send('gateway:data-changed', { domain, action, id, at: new Date().toISOString() });
      }
    } catch { /* 通知失败不影响业务 */ }
  };

  const ctx = { db, notebook, memoryStore, knowledgeStore, notify, getProfile, getDoclib, getPublicConfig, configService,
                projectStore, docs, projectSecrets, getVaultLockState, scanner };
  registerRoutes(ctx);

  httpServer = http.createServer((req, res) => handleRequest(req, res, ctx));
  httpServer.on('error', (e) => {
    // 端口被占用（如旧版 Memora 正在运行）：退避到系统分配的临时端口并写回 gateway.json
    if (e.code === 'EADDRINUSE' && gwConfig.port !== 0) {
      console.warn(`[Gateway] Port ${gwConfig.port} in use, falling back to an ephemeral port`);
      gwConfig.port = 0;
      httpServer.listen(0, '127.0.0.1');
      return;
    }
    console.error('[Gateway] Server error:', e.message);
  });
  httpServer.listen(gwConfig.port, '127.0.0.1', () => {
    const actualPort = httpServer.address().port;
    if (actualPort !== gwConfig.port) {
      gwConfig.port = actualPort;
      try {
        fs.writeFileSync(cfgPath, JSON.stringify({ port: actualPort, token: gwConfig.token }, null, 2));
      } catch (_) {}
    }
    console.log(`[Gateway] Memora gateway listening on http://127.0.0.1:${actualPort}`);
  });
}

function stopGateway() {
  if (httpServer) {
    httpServer.close();
    httpServer = null;
    console.log('[Gateway] Stopped');
  }
}

function getGatewayInfo() {
  return gwConfig ? { ...gwConfig } : null;
}

// ========== HTTP 处理 ==========

function sendJSON(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 10 * 1024 * 1024) { req.destroy(); resolve({}); }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({ __parseError: true }); }
    });
    req.on('error', () => resolve({}));
  });
}

async function handleRequest(req, res, ctx) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(u.pathname);

  // 健康检查（免鉴权，供 CLI/豆包探测）
  if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
    return sendJSON(res, 200, { ok: true, service: 'memora-gateway', version: '4.0.0', time: new Date().toISOString() });
  }

  // Bearer Token 鉴权（支持 Header 或 query 两种方式）
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.replace(/^Bearer\s+/i, '') || u.searchParams.get('token');
  if (!gwConfig || token !== gwConfig.token) {
    return sendJSON(res, 401, { ok: false, error: '未授权：缺少或无效的 gateway token' });
  }

  // 路由匹配
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = pathname.match(r.regex);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = m[i + 1]; });
    const query = Object.fromEntries(u.searchParams.entries());
    const body = (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') ? await readBody(req) : {};
    if (body.__parseError) return sendJSON(res, 400, { ok: false, error: '请求体不是合法 JSON' });
    try {
      const data = await r.handler({ params, query, body, ctx });
      return sendJSON(res, 200, { ok: true, data });
    } catch (e) {
      console.error(`[Gateway] ${req.method} ${pathname} failed:`, e.message);
      return sendJSON(res, 500, { ok: false, error: e.message });
    }
  }
  return sendJSON(res, 404, { ok: false, error: `Not found: ${req.method} ${pathname}` });
}

// ========== 业务路由注册 ==========

function registerRoutes({ db, notebook, memoryStore, knowledgeStore, notify, getProfile, getDoclib, getPublicConfig }) {

  // ---------- 配置域（对话配置 schema / 读写 / 重置 / 审计） ----------
  registerConfigRoutes(route);

  // ---------- 研发库·工程域（工程 / 发布 / 文档 / 密钥 / 审计） ----------
  registerEngineeringRoutes(route);

  // ---------- 任务 ----------
  route('GET', '/api/tasks', ({ query }) => {
    let tasks = db.getTasks();
    if (query.status) tasks = tasks.filter(t => query.status === 'completed' ? t.status === 'completed' : t.status !== 'completed');
    if (query.priority) tasks = tasks.filter(t => t.priority === query.priority);
    if (query.dueBefore) tasks = tasks.filter(t => t.dueDate && t.dueDate <= query.dueBefore);
    if (query.dueAfter) tasks = tasks.filter(t => t.dueDate && t.dueDate >= query.dueAfter);
    if (query.q) {
      const q = query.q.toLowerCase();
      tasks = tasks.filter(t => (t.title || '').toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));
    }
    const total = tasks.length;
    const offset = parseInt(query.offset || '0', 10);
    const limit = parseInt(query.limit || '0', 10);
    if (limit > 0) tasks = tasks.slice(offset, offset + limit);
    return { total, items: tasks };
  });

  route('GET', '/api/tasks/stats', () => db.getStats());

  route('GET', '/api/tasks/:id', ({ params }) => {
    const task = db.getTasks().find(t => t.id === params.id);
    if (!task) throw new Error(`任务不存在: ${params.id}`);
    return task;
  });

  route('POST', '/api/tasks', ({ body, ctx }) => {
    if (!body.title || !String(body.title).trim()) throw new Error('title 为必填');
    const task = ctx.db.addTask({ ...body, source: body.source || 'cli' });
    ctx.db.save();
    ctx.notify('tasks', 'create', task.id);
    return task;
  });

  route('PUT', '/api/tasks/:id', ({ params, body, ctx }) => {
    const { id, ...updates } = body;
    const task = ctx.db.updateTask(params.id, updates);
    if (!task) throw new Error(`任务不存在: ${params.id}`);
    ctx.db.save();
    ctx.notify('tasks', 'update', params.id);
    return task;
  });

  route('POST', '/api/tasks/:id/complete', ({ params, ctx }) => {
    const task = ctx.db.completeTask(params.id);
    if (!task) throw new Error(`任务不存在: ${params.id}`);
    ctx.db.save();
    ctx.notify('tasks', 'complete', params.id);
    return task;
  });

  route('DELETE', '/api/tasks/:id', ({ params, ctx }) => {
    const ok = ctx.db.deleteTask(params.id);
    ctx.db.save();
    if (!ok) throw new Error(`任务不存在: ${params.id}`);
    ctx.notify('tasks', 'delete', params.id);
    return { deleted: params.id };
  });

  // ---------- 笔记 ----------
  route('GET', '/api/notes', ({ query }) => {
    let notes = query.q
      ? notebook.searchNotes(query.q)
      : (query.category ? notebook.getNotesByCategory(query.category) : notebook.getAllNotes());
    const total = notes.length;
    const offset = parseInt(query.offset || '0', 10);
    const limit = parseInt(query.limit || '0', 10);
    if (limit > 0) notes = notes.slice(offset, offset + limit);
    return { total, items: notes };
  });

  route('GET', '/api/notes/stats', () => notebook.getStats());

  route('GET', '/api/notes/search', ({ query }) => {
    if (!query.q) throw new Error('q 为必填');
    const notes = notebook.searchNotes(query.q);
    const limit = parseInt(query.limit || '20', 10);
    return { total: notes.length, items: notes.slice(0, limit) };
  });

  route('GET', '/api/notes/:id', ({ params }) => {
    const note = notebook.getNoteById(params.id);
    if (!note) throw new Error(`笔记不存在: ${params.id}`);
    return note;
  });

  route('POST', '/api/notes', ({ body, ctx }) => {
    if (!body.content || !String(body.content).trim()) throw new Error('content 为必填');
    const note = ctx.notebook.addNote(body); // 内部去重，重复时返回 null
    if (!note) return { duplicate: true, message: '内容重复，已跳过' };
    ctx.notify('notes', 'create', note.id);
    return note;
  });

  route('PUT', '/api/notes/:id', ({ params, body, ctx }) => {
    const { id, ...updates } = body;
    const note = ctx.notebook.updateNote(params.id, updates);
    if (!note) throw new Error(`笔记不存在: ${params.id}`);
    ctx.notify('notes', 'update', params.id);
    return note;
  });

  route('DELETE', '/api/notes/:id', ({ params, ctx }) => {
    const note = ctx.notebook.deleteNote(params.id);
    if (!note) throw new Error(`笔记不存在: ${params.id}`);
    ctx.notify('notes', 'delete', params.id);
    return { deleted: params.id };
  });

  // ---------- 记忆 ----------
  route('GET', '/api/memories', ({ query }) => {
    const total = memoryStore.memories.length;
    const items = memoryStore.getMemories({
      type: query.type,
      category: query.category,
      business_category: query.business_category,
      limit: query.limit ? parseInt(query.limit, 10) : undefined,
      offset: query.offset ? parseInt(query.offset, 10) : undefined
    });
    return { total, items };
  });

  route('GET', '/api/memories/stats', () => memoryStore.getStats());

  route('GET', '/api/memories/search', ({ query }) => {
    if (!query.q) throw new Error('q 为必填');
    const limit = parseInt(query.limit || '5', 10);
    const items = memoryStore.searchRelated(query.q, limit);
    return { total: items.length, items };
  });

  route('POST', '/api/memories', ({ body, ctx }) => {
    if (!body.content || !String(body.content).trim()) throw new Error('content 为必填');
    const memory = ctx.memoryStore.addMemory(body); // 内部落盘 + 实体图谱更新
    ctx.notify('memories', 'create', memory.id);
    return memory;
  });

  route('PUT', '/api/memories/:id', ({ params, body, ctx }) => {
    const { id, ...updates } = body;
    const memory = ctx.memoryStore.updateMemory(params.id, updates);
    if (!memory) throw new Error(`记忆不存在: ${params.id}`);
    ctx.notify('memories', 'update', params.id);
    return memory;
  });

  route('DELETE', '/api/memories/:id', ({ params, ctx }) => {
    ctx.memoryStore.deleteMemory(params.id);
    ctx.notify('memories', 'delete', params.id);
    return { deleted: params.id };
  });

  // ---------- 知识库：原子 ----------
  route('GET', '/api/knowledge/atoms', ({ query }) => {
    let atoms = knowledgeStore.getAtoms({
      domain: query.domain,
      type: query.type,
      cluster_id: query.cluster_id,
      unclustered: query.unclustered === 'true' || query.unclustered === '1'
    });
    if (query.q) {
      const q = query.q.toLowerCase();
      atoms = atoms.filter(a => (a.content || '').toLowerCase().includes(q) || (a.answer || '').toLowerCase().includes(q));
    }
    const total = atoms.length;
    const limit = parseInt(query.limit || '0', 10);
    if (limit > 0) atoms = atoms.slice(0, limit);
    return { total, items: atoms };
  });

  route('GET', '/api/knowledge/stats', () => knowledgeStore.getStats());

  route('GET', '/api/knowledge/atoms/:id', ({ params }) => {
    const atom = knowledgeStore.getAtomById(params.id);
    if (!atom) throw new Error(`知识原子不存在: ${params.id}`);
    return atom;
  });

  route('POST', '/api/knowledge/atoms', ({ body, ctx }) => {
    if (!body.content || !String(body.content).trim()) throw new Error('content 为必填');
    const atom = ctx.knowledgeStore.addAtom(body); // 内部去重，重复时返回 null
    if (!atom) return { duplicate: true, message: '知识原子重复，已跳过' };
    ctx.notify('knowledge', 'create', atom.id);
    return atom;
  });

  route('PUT', '/api/knowledge/atoms/:id', ({ params, body, ctx }) => {
    const { id, ...updates } = body;
    const atom = ctx.knowledgeStore.updateAtom(params.id, updates);
    if (!atom) throw new Error(`知识原子不存在: ${params.id}`);
    ctx.notify('knowledge', 'update', params.id);
    return atom;
  });

  route('DELETE', '/api/knowledge/atoms/:id', ({ params, ctx }) => {
    const atom = ctx.knowledgeStore.deleteAtom(params.id);
    if (!atom) throw new Error(`知识原子不存在: ${params.id}`);
    ctx.notify('knowledge', 'delete', params.id);
    return { deleted: params.id };
  });

  // ---------- 知识库：簇 ----------
  route('GET', '/api/knowledge/clusters', ({ query }) => {
    const clusters = knowledgeStore.getClusters({ domain: query.domain, status: query.status });
    return { total: clusters.length, items: clusters };
  });

  route('POST', '/api/knowledge/clusters', ({ body, ctx }) => {
    if (!body.name || !String(body.name).trim()) throw new Error('name 为必填');
    const cluster = ctx.knowledgeStore.addCluster(body);
    ctx.notify('knowledge', 'create', cluster.id);
    return cluster;
  });

  route('PUT', '/api/knowledge/clusters/:id', ({ params, body, ctx }) => {
    const { id, ...updates } = body;
    const cluster = ctx.knowledgeStore.updateCluster(params.id, updates);
    if (!cluster) throw new Error(`知识簇不存在: ${params.id}`);
    ctx.notify('knowledge', 'update', params.id);
    return cluster;
  });

  route('DELETE', '/api/knowledge/clusters/:id', ({ params, query, ctx }) => {
    const atomAction = query.atomAction === 'delete' ? 'delete' : 'release';
    const cluster = ctx.knowledgeStore.deleteCluster(params.id, atomAction);
    if (!cluster) throw new Error(`知识簇不存在: ${params.id}`);
    ctx.notify('knowledge', 'delete', params.id);
    return { deleted: params.id, atomAction };
  });

  // ---------- 知识库：文章 ----------
  route('GET', '/api/knowledge/articles', ({ query }) => {
    let articles = knowledgeStore.getArticles({ domain: query.domain });
    const total = articles.length;
    const limit = parseInt(query.limit || '0', 10);
    if (limit > 0) articles = articles.slice(0, limit);
    return { total, items: articles };
  });

  route('GET', '/api/knowledge/articles/:id', ({ params }) => {
    const article = knowledgeStore.getArticleById(params.id);
    if (!article) throw new Error(`文章不存在: ${params.id}`);
    return article;
  });

  route('DELETE', '/api/knowledge/articles/:id', ({ params, ctx }) => {
    const ok = ctx.knowledgeStore.deleteArticle(params.id);
    if (!ok) throw new Error(`文章不存在: ${params.id}`);
    ctx.notify('knowledge', 'delete', params.id);
    return { deleted: params.id };
  });

  // ---------- 用户画像（脱敏：剔除内联头像） ----------
  route('GET', '/api/profile', () => {
    if (!getProfile) throw new Error('画像服务不可用');
    const profile = getProfile() || {};
    try {
      if (profile.user && typeof profile.user.avatar === 'string' && profile.user.avatar.startsWith('data:')) {
        profile.user.avatar = '';
      }
    } catch (_) {}
    return profile;
  });

  // ---------- 公开配置（仅非敏感项；严禁输出 key/token/密码） ----------
  route('GET', '/api/config', () => {
    if (!getPublicConfig) throw new Error('配置服务不可用');
    return getPublicConfig();
  });

  // ---------- 文件库（本地文档库 doclib） ----------
  route('GET', '/api/docs', ({ query }) => {
    const store = getDoclib && getDoclib();
    if (!store) throw new Error('文件库不可用');
    const all = store.listDocs(query.q || '');
    const total = all.length;
    const limit = parseInt(query.limit || '0', 10);
    const items = limit > 0 ? all.slice(0, limit) : all;
    return { total, items };
  });

  route('GET', '/api/docs/stats', () => {
    const store = getDoclib && getDoclib();
    if (!store) throw new Error('文件库不可用');
    return store.stats();
  });

  route('GET', '/api/docs/:id', ({ params }) => {
    const store = getDoclib && getDoclib();
    if (!store) throw new Error('文件库不可用');
    const doc = store.getDoc(params.id);
    if (!doc) throw new Error(`文档不存在: ${params.id}`);
    return doc;
  });

  // ---------- 日程（有截止时间的任务视图，按日分组） ----------
  route('GET', '/api/schedule', ({ query }) => {
    const includeCompleted = query.includeCompleted === 'true' || query.includeCompleted === '1';
    let tasks = db.getTasks().filter(t => t.dueDate);
    if (!includeCompleted) tasks = tasks.filter(t => t.status !== 'completed');
    if (query.dueBefore) tasks = tasks.filter(t => t.dueDate <= query.dueBefore);
    if (query.dueAfter) tasks = tasks.filter(t => t.dueDate >= query.dueAfter);
    if (query.q) {
      const q = query.q.toLowerCase();
      tasks = tasks.filter(t => (t.title || '').toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));
    }
    tasks.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
    const total = tasks.length;
    const limit = parseInt(query.limit || '0', 10);
    if (limit > 0) tasks = tasks.slice(0, limit);
    const nowIso = new Date().toISOString();
    const days = {};
    const items = tasks.map(t => {
      const view = {
        id: t.id,
        title: t.title,
        description: t.description || '',
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate,
        reminders: Array.isArray(t.reminders) ? t.reminders : null,
        calendarEventId: t.calendarEventId || null,
        overdue: t.status !== 'completed' && t.dueDate < nowIso,
      };
      const day = (t.dueDate || '').slice(0, 10);
      (days[day] = days[day] || []).push(t.id);
      return view;
    });
    return { total, now: nowIso, days, items };
  });

  // ---------- 全局搜索（四域统一） ----------
  route('GET', '/api/search', ({ query }) => {
    const q = (query.q || '').trim();
    if (!q) throw new Error('q 为必填');
    const types = (query.types || 'tasks,notes,memories,knowledge').split(',').map(s => s.trim()).filter(Boolean);
    const limit = parseInt(query.limit || '10', 10);
    const lowerQ = q.toLowerCase();
    const result = { query: q };

    if (types.includes('tasks')) {
      const tasks = db.getTasks().filter(t =>
        (t.title || '').toLowerCase().includes(lowerQ) || (t.description || '').toLowerCase().includes(lowerQ)
      ).slice(0, limit);
      result.tasks = { total: tasks.length, items: tasks.map(t => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate })) };
    }
    if (types.includes('notes')) {
      const notes = notebook.searchNotes(q).slice(0, limit);
      result.notes = { total: notes.length, items: notes.map(n => ({ id: n.id, title: n.title, category: n.category, createdAt: n.createdAt })) };
    }
    if (types.includes('memories')) {
      const memories = memoryStore.searchRelated(q, limit);
      result.memories = { total: memories.length, items: memories.map(m => ({ id: m.id, content: m.content, type: m.type, category: m.category, business_category: m.business_category })) };
    }
    if (types.includes('knowledge')) {
      const atoms = knowledgeStore.getAtoms({}).filter(a =>
        (a.content || '').toLowerCase().includes(lowerQ) || (a.answer || '').toLowerCase().includes(lowerQ)
      ).slice(0, limit);
      const clusters = knowledgeStore.getClusters({}).filter(c => (c.name || '').toLowerCase().includes(lowerQ)).slice(0, limit);
      result.knowledge = {
        atoms: { total: atoms.length, items: atoms.map(a => ({ id: a.id, content: a.content, domain: a.domain, type: a.type })) },
        clusters: { total: clusters.length, items: clusters.map(c => ({ id: c.id, name: c.name, domain: c.domain })) }
      };
    }
    return result;
  });

  // ---------- 总统计 ----------
  route('GET', '/api/stats', () => ({
    tasks: db.getStats(),
    notes: notebook.getStats(),
    memories: memoryStore.getStats(),
    knowledge: knowledgeStore.getStats()
  }));
}

module.exports = { startGateway, stopGateway, getGatewayInfo };
