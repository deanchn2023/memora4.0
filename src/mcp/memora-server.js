#!/usr/bin/env node
/**
 * 忆境 Memora - 统一 MCP Server（v4.0）
 *
 * 设计定位：
 *  - 豆包 / Claude / 其他 Agent 的标准接入方式（MCP over stdio）
 *  - 薄壳：所有工具调用均代理到主进程内嵌网关（src/gateway/server.js），
 *    保证与运行中的 Electron App 共享同一份数据，无并发覆盖问题
 *
 * 接入方式（豆包 / Claude Code 等支持 MCP 的客户端）：
 *   command: node
 *   args:    [/path/to/memora/src/mcp/memora-server.js]
 *   env:     { MEMORA_USER_DATA: "<Electron userData 目录>" }
 * 或者直接使用 CLI：`memora mcp`（自动定位 userData 并注入环境变量）
 *
 * 网关定位（优先级从高到低）：
 *   1. 环境变量 MEMORA_GATEWAY_URL + MEMORA_TOKEN
 *   2. {MEMORA_USER_DATA || 默认 userData 目录}/gateway.json
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const MCPBaseServer = require('./mcp-base');

// ---------- 网关定位 ----------

function defaultUserDataDir() {
  // 与 Electron app.getPath('userData') 对齐（独立数据目录 memoravault）
  switch (process.platform) {
    case 'darwin': return path.join(os.homedir(), 'Library', 'Application Support', 'memoravault');
    case 'win32': return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'memoravault');
    default: return path.join(os.homedir(), '.config', 'memoravault');
  }
}

function resolveGateway() {
  if (process.env.MEMORA_GATEWAY_URL && process.env.MEMORA_TOKEN) {
    return { baseUrl: process.env.MEMORA_GATEWAY_URL, token: process.env.MEMORA_TOKEN };
  }
  const userData = process.env.MEMORA_USER_DATA || defaultUserDataDir();
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'gateway.json'), 'utf8'));
    return { baseUrl: `http://127.0.0.1:${cfg.port}`, token: cfg.token };
  } catch {
    return { baseUrl: 'http://127.0.0.1:3747', token: '' };
  }
}

// ---------- 网关 HTTP 客户端 ----------

function gatewayRequest(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const { baseUrl, token } = resolveGateway();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      `${baseUrl}${urlPath}`,
      {
        method,
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      },
      timeout: 15000
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (!parsed.ok) return reject(new Error(parsed.error || `网关返回错误 (HTTP ${res.statusCode})`));
            resolve(parsed.data);
          } catch {
            reject(new Error(`网关响应解析失败 (HTTP ${res.statusCode})`));
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); reject(new Error('网关请求超时')); });
    req.on('error', (e) => {
      reject(new Error(`无法连接 Memora 网关（${e.code || e.message}）。请先启动 Memora 桌面应用`));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function qs(params) {
  const entries = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return entries.length ? '?' + entries.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '';
}

// ---------- MCP Server 定义 ----------

class MemoraMCPServer extends MCPBaseServer {
  constructor() {
    super('memora', '4.0.0');

    // ===== 任务 =====
    this.registerTool({
      name: 'memora_list_tasks',
      description: '查询 Memora 待办任务列表，可按状态/优先级/关键词过滤',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'completed'], description: '任务状态' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'], description: '优先级' },
          q: { type: 'string', description: '标题/描述关键词' },
          limit: { type: 'number', description: '返回条数，默认全部' }
        }
      }
    }, (args) => gatewayRequest('GET', `/api/tasks${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_get_task',
      description: '按 ID 获取单个任务详情',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('GET', `/api/tasks/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_create_task',
      description: '在 Memora 中创建一条待办任务',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务标题（必填）' },
          description: { type: 'string', description: '任务描述' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'], description: '优先级，默认 medium' },
          dueDate: { type: 'string', description: '截止时间 ISO 格式，如 2026-09-13T09:00:00+08:00' },
          estimatedDuration: { type: 'number', description: '预估时长（分钟）' }
        },
        required: ['title']
      }
    }, (args) => gatewayRequest('POST', '/api/tasks', args).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_update_task',
      description: '更新任务字段（标题/描述/优先级/截止时间/状态等）',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' }, description: { type: 'string' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          dueDate: { type: 'string' },
          status: { type: 'string', enum: ['pending', 'completed'] }
        },
        required: ['id']
      }
    }, (args) => {
      const { id, ...updates } = args;
      return gatewayRequest('PUT', `/api/tasks/${encodeURIComponent(id)}`, updates).then(d => this.jsonResult(d));
    });

    this.registerTool({
      name: 'memora_complete_task',
      description: '把任务标记为已完成',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('POST', `/api/tasks/${encodeURIComponent(args.id)}/complete`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_delete_task',
      description: '删除一条任务',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('DELETE', `/api/tasks/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_task_stats',
      description: '获取任务统计（总数/已完成/待办）',
      inputSchema: { type: 'object', properties: {} }
    }, () => gatewayRequest('GET', '/api/tasks/stats').then(d => this.jsonResult(d)));

    // ===== 笔记 =====
    this.registerTool({
      name: 'memora_list_notes',
      description: '查询记事本笔记列表，可按分类/关键词过滤',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '分类，如 general' },
          q: { type: 'string', description: '关键词' },
          limit: { type: 'number' }
        }
      }
    }, (args) => gatewayRequest('GET', `/api/notes${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_get_note',
      description: '按 ID 获取单条笔记完整内容',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('GET', `/api/notes/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_create_note',
      description: '新建一条笔记（内容相同会自动去重跳过）',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '笔记正文（必填）' },
          title: { type: 'string', description: '标题，缺省自动提取' },
          category: { type: 'string', description: '分类，默认 general' },
          tags: { type: 'array', items: { type: 'string' } },
          urlRefs: { type: 'array', description: '关联链接（飞书文档 / 网页）', items: { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string' } }, required: ['url'] } },
          fileRefs: { type: 'array', description: '本地文件引用（文档/音视频，零拷贝路径）', items: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' } }, required: ['path'] } }
        },
        required: ['content']
      }
    }, (args) => gatewayRequest('POST', '/api/notes', args).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_update_note',
      description: '更新笔记（正文/标题/分类/标签）',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          content: { type: 'string' }, title: { type: 'string' },
          category: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
          urlRefs: { type: 'array', description: '关联链接（飞书文档 / 网页）', items: { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string' } }, required: ['url'] } },
          fileRefs: { type: 'array', description: '本地文件引用（文档/音视频，零拷贝路径）', items: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' } }, required: ['path'] } }
        },
        required: ['id']
      }
    }, (args) => {
      const { id, ...updates } = args;
      return gatewayRequest('PUT', `/api/notes/${encodeURIComponent(id)}`, updates).then(d => this.jsonResult(d));
    });

    this.registerTool({
      name: 'memora_delete_note',
      description: '删除一条笔记',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('DELETE', `/api/notes/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_search_notes',
      description: '关键词搜索笔记（标题/正文/标签）',
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string' }, limit: { type: 'number' } },
        required: ['q']
      }
    }, (args) => gatewayRequest('GET', `/api/notes/search${qs({ q: args.q, limit: args.limit })}`).then(d => this.jsonResult(d)));

    // ===== 记忆 =====
    this.registerTool({
      name: 'memora_list_memories',
      description: '查询记忆列表，可按类型/分类/业务分类过滤',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['instant', 'short', 'long'] },
          category: { type: 'string', description: 'task/interest/person/project/goal/knowledge/action/clipboard' },
          business_category: { type: 'string', description: 'product/project/case/work/bidding/consulting/solution/problem/badcase/requirement/customer/personal/other' },
          limit: { type: 'number' }
        }
      }
    }, (args) => gatewayRequest('GET', `/api/memories${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_add_memory',
      description: '向 Memora 写入一条记忆（用于记住用户的偏好、事实、上下文）',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '记忆内容（必填）' },
          type: { type: 'string', enum: ['instant', 'short', 'long'] },
          category: { type: 'string' },
          business_category: { type: 'string' },
          metadata: { type: 'object', description: '结构化元数据 { person, topic, project }' }
        },
        required: ['content']
      }
    }, (args) => gatewayRequest('POST', '/api/memories', args).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_update_memory',
      description: '更新一条记忆',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          content: { type: 'string' },
          type: { type: 'string', enum: ['instant', 'short', 'long'] },
          category: { type: 'string' },
          importance: { type: 'string' }
        },
        required: ['id']
      }
    }, (args) => {
      const { id, ...updates } = args;
      return gatewayRequest('PUT', `/api/memories/${encodeURIComponent(id)}`, updates).then(d => this.jsonResult(d));
    });

    this.registerTool({
      name: 'memora_delete_memory',
      description: '删除一条记忆',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('DELETE', `/api/memories/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_memory_stats',
      description: '获取记忆统计（总数/按类型/按分类/实体数）',
      inputSchema: { type: 'object', properties: {} }
    }, () => gatewayRequest('GET', '/api/memories/stats').then(d => this.jsonResult(d)));

    // ===== 知识库：原子 =====
    this.registerTool({
      name: 'memora_list_atoms',
      description: '查询知识原子列表，可按领域/类型/簇过滤',
      inputSchema: {
        type: 'object',
        properties: {
          domain: { type: 'string' },
          type: { type: 'string', enum: ['fact', 'rule', 'insight', 'procedure', 'question'] },
          cluster_id: { type: 'string' },
          unclustered: { type: 'boolean', description: '仅未归簇原子' },
          q: { type: 'string' },
          limit: { type: 'number' }
        }
      }
    }, (args) => gatewayRequest('GET', `/api/knowledge/atoms${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_add_atom',
      description: '新增一条知识原子（事实/规则/洞察/流程/问答）',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '知识内容（必填）' },
          domain: { type: 'string', description: '所属领域' },
          type: { type: 'string', enum: ['fact', 'rule', 'insight', 'procedure', 'question'] },
          importance: { type: 'number', description: '重要度 0-1' },
          answer: { type: 'string', description: 'type=question 时的答案' }
        },
        required: ['content']
      }
    }, (args) => gatewayRequest('POST', '/api/knowledge/atoms', args).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_update_atom',
      description: '更新知识原子',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          content: { type: 'string' }, domain: { type: 'string' },
          type: { type: 'string', enum: ['fact', 'rule', 'insight', 'procedure', 'question'] },
          importance: { type: 'number' }, answer: { type: 'string' }
        },
        required: ['id']
      }
    }, (args) => {
      const { id, ...updates } = args;
      return gatewayRequest('PUT', `/api/knowledge/atoms/${encodeURIComponent(id)}`, updates).then(d => this.jsonResult(d));
    });

    this.registerTool({
      name: 'memora_delete_atom',
      description: '删除一条知识原子',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('DELETE', `/api/knowledge/atoms/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    // ===== 知识库：簇 =====
    this.registerTool({
      name: 'memora_list_clusters',
      description: '查询知识簇（主题聚合）列表',
      inputSchema: {
        type: 'object',
        properties: { domain: { type: 'string' }, status: { type: 'string', enum: ['growing', 'mature', 'distilled'] } }
      }
    }, (args) => gatewayRequest('GET', `/api/knowledge/clusters${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_create_cluster',
      description: '创建知识簇',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' }, domain: { type: 'string' },
          description: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } }
        },
        required: ['name']
      }
    }, (args) => gatewayRequest('POST', '/api/knowledge/clusters', args).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_delete_cluster',
      description: '删除知识簇',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          atomAction: { type: 'string', enum: ['release', 'delete'], description: '簇内原子处理方式：release 解除关联（默认）/ delete 一并删除' }
        },
        required: ['id']
      }
    }, (args) => {
      const { id, atomAction } = args;
      return gatewayRequest('DELETE', `/api/knowledge/clusters/${encodeURIComponent(id)}${qs({ atomAction })}`).then(d => this.jsonResult(d));
    });

    // ===== 知识库：文章 =====
    this.registerTool({
      name: 'memora_list_articles',
      description: '查询知识文章（簇蒸馏产物）列表',
      inputSchema: {
        type: 'object',
        properties: { domain: { type: 'string' }, limit: { type: 'number' } }
      }
    }, (args) => gatewayRequest('GET', `/api/knowledge/articles${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_delete_article',
      description: '删除知识文章',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    }, (args) => gatewayRequest('DELETE', `/api/knowledge/articles/${encodeURIComponent(args.id)}`).then(d => this.jsonResult(d)));

    // ===== 用户画像 =====
    this.registerTool({
      name: 'memora_get_profile',
      description: '获取用户画像（个人信息、常用联系人、活跃项目、偏好信号等），用于个性化回复与上下文判断。已脱敏，不含任何密钥。',
      inputSchema: { type: 'object', properties: {} }
    }, () => gatewayRequest('GET', '/api/profile').then(d => this.jsonResult(d)));

    // ===== 公开配置 =====
    this.registerTool({
      name: 'memora_get_config',
      description: '获取 Memora 的非敏感公开配置（应用版本、语言、dsh provider/model/baseUrl、功能开关等），用于了解当前运行环境。不包含任何 API Key / Token / 密码。',
      inputSchema: { type: 'object', properties: {} }
    }, () => gatewayRequest('GET', '/api/config').then(d => this.jsonResult(d)));

    // ===== 文件库 =====
    this.registerTool({
      name: 'memora_list_docs',
      description: '查询 Memora 文件库中登记的本地文档（扫描目录与笔记附件），可按名称/路径关键词搜索，返回名称、类型、大小、路径、关联笔记',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '名称/路径/哈希前缀关键词' },
          limit: { type: 'number', description: '返回条数上限，默认全部' }
        }
      }
    }, (args) => gatewayRequest('GET', `/api/docs${qs(args)}`).then(d => this.jsonResult(d)));

    // ===== 日程 =====
    this.registerTool({
      name: 'memora_get_schedule',
      description: '查询日程视图：所有设置了截止时间的任务，按时间升序并按日分组，可按时间区间过滤，含逾期标记与提醒信息',
      inputSchema: {
        type: 'object',
        properties: {
          dueAfter: { type: 'string', description: '仅返回该时间（ISO）之后截止的任务' },
          dueBefore: { type: 'string', description: '仅返回该时间（ISO）之前截止的任务' },
          includeCompleted: { type: 'boolean', description: '是否包含已完成任务，默认 false' },
          q: { type: 'string', description: '标题/描述关键词' },
          limit: { type: 'number', description: '返回条数上限，默认全部' }
        }
      }
    }, (args) => gatewayRequest('GET', `/api/schedule${qs(args)}`).then(d => this.jsonResult(d)));

    // ===== 全局 =====
    this.registerTool({
      name: 'memora_search',
      description: '跨四域全局搜索：任务 / 笔记 / 记忆 / 知识库，一次查询全部业务数据',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '搜索关键词（必填）' },
          types: { type: 'string', description: '逗号分隔的域，默认 tasks,notes,memories,knowledge' },
          limit: { type: 'number', description: '每个域返回条数，默认 10' }
        },
        required: ['q']
      }
    }, (args) => gatewayRequest('GET', `/api/search${qs(args)}`).then(d => this.jsonResult(d)));

    this.registerTool({
      name: 'memora_stats',
      description: '获取 Memora 全域统计（任务/笔记/记忆/知识库）',
      inputSchema: { type: 'object', properties: {} }
    }, () => gatewayRequest('GET', '/api/stats').then(d => this.jsonResult(d)));

    // ===== 配置（对话读写：schema / get / set / reset） =====
    require('./memora-config-tools').register(this, gatewayRequest);
  }
}

// ---------- 启动 ----------
const mode = process.argv[2] === '--http' ? 'http' : 'stdio';
const server = new MemoraMCPServer();
if (mode === 'http') {
  const port = parseInt(process.argv[3] || '3747', 10);
  server.startHttp(port);
} else {
  server.startStdio();
}

module.exports = { MemoraMCPServer };
