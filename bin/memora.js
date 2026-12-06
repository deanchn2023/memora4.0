#!/usr/bin/env node
/**
 * 忆境 Memora CLI（v4.0）
 *
 * 用法：
 *   memora status                                  检查网关连接状态
 *   memora tasks ls [过滤项]                        任务列表
 *   memora tasks add "标题" [--due ISO] [--priority high] [--desc "描述"] [--est 分钟]
 *   memora tasks show <id> / done <id> / rm <id> / stats
 *   memora notes ls [--category c] / add "内容" [--title t] [--tags a,b] / search <q> / rm <id> / stats
 *   memora memories ls [--type t] [--category c] [--limit n] / add "内容" [--type t] / rm <id> / stats
 *   memora knowledge atoms ls [--domain d] [--type t] / atoms add "内容" / atoms rm <id>
 *   memora knowledge clusters ls / articles ls
 *   memora search "关键词" [--types tasks,notes]    跨域全局搜索
 *   memora stats                                   全域统计
 *   memora mcp                                     以 MCP stdio server 启动（供豆包等 Agent 接入）
 *
 * 通用项：--json 输出原始 JSON
 * 鉴权：读取 {userData}/gateway.json（可用环境变量 MEMORA_USER_DATA 覆盖）
 * 降级：App 未运行时，查询类命令直读本地 JSON 文件（只读模式）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const REPO_ROOT = path.join(__dirname, '..');
const engineeringCommands = require('./commands/engineering');
const secretCommands = require('./commands/secret');
const skillCommands = require('./commands/skill');

// ========== 参数解析 ==========
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const alias = { d: 'due', p: 'priority', t: 'type', c: 'category', n: 'limit', o: 'output' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) { flags[key] = next; i++; }
      else flags[key] = true;
    } else if (a.startsWith('-') && a.length === 2 && alias[a[1]]) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) { flags[alias[a[1]]] = next; i++; }
      else flags[alias[a[1]]] = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

// ========== 网关定位与请求 ==========
function defaultUserDataDir() {
  switch (process.platform) {
    case 'darwin': return path.join(os.homedir(), 'Library', 'Application Support', 'memoravault');
    case 'win32': return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'memoravault');
    default: return path.join(os.homedir(), '.config', 'memoravault');
  }
}

function loadGatewayConfig() {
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

function request(method, urlPath, body, options = {}) {
  return new Promise((resolve, reject) => {
    const { baseUrl, token } = loadGatewayConfig();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      },
      timeout: options.timeout || 8000
    }, (res) => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          if (res.statusCode === 401) return reject(new Error('网关鉴权失败（token 不匹配）'));
          if (!parsed.ok) return reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
          resolve(parsed.data);
        } catch { reject(new Error(`网关响应异常 (HTTP ${res.statusCode})`)); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('请求超时')); });
    req.on('error', () => reject(new Error('ERR_GATEWAY_DOWN')));
    if (payload) req.write(payload);
    req.end();
  });
}

// ========== 只读降级（App 未运行时直读文件） ==========
function readDataFile(rel) {
  const userData = process.env.MEMORA_USER_DATA || defaultUserDataDir();
  try { return JSON.parse(fs.readFileSync(path.join(userData, rel), 'utf8')); }
  catch { return null; }
}

function apiWithFallback(method, urlPath, fallbackFn, needAppMsg) {
  return request(method, urlPath).catch((e) => {
    if (e.message === 'ERR_GATEWAY_DOWN' || e.message === '请求超时') {
      const fb = fallbackFn && fallbackFn();
      if (fb !== null && fb !== undefined) {
        console.error('⚠ Memora 应用未运行，降级为只读模式（直读本地数据文件）');
        return fb;
      }
      throw new Error(needAppMsg || 'Memora 网关未启动。请先启动 Memora 桌面应用后再执行写操作');
    }
    throw e;
  });
}

// ========== 输出格式化 ==========
const out = {
  json(v) { console.log(JSON.stringify(v, null, 2)); },
  line(...a) { console.log(...a); },
  table(items, columns) {
    if (!items.length) { console.log('（无数据）'); return; }
    const widths = columns.map(c => Math.max(c.label.length, ...items.map(i => String(i[c.key] ?? '').length)));
    console.log(columns.map((c, i) => c.label.padEnd(widths[i] + 2)).join(''));
    items.forEach(item => {
      console.log(columns.map((c, i) => String(item[c.key] ?? '').slice(0, 60).padEnd(widths[i] + 2)).join(''));
    });
  }
};

function maybeJson(flags, value) {
  if (flags.json) { out.json(value); return true; }
  return false;
}

function truncate(s, n) { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; }

function requireValue(flags, ...names) {
  for (const n of names) if (flags[n] && flags[n] !== true) return flags[n];
  return null;
}

// ========== 命令实现 ==========
const commands = {
  async status() {
    try {
      await request('GET', '/health');
      out.line('● Memora 网关在线', loadGatewayConfig().baseUrl);
    } catch (e) {
      if (e.message === 'ERR_GATEWAY_DOWN' || e.message === '请求超时') {
        out.line('○ Memora 网关离线（应用未运行）。查询类命令将降级为只读模式');
        process.exitCode = 1;
      } else { throw e; }
    }
  },

  tasks: {
    async ls(flags) {
      const qs = new URLSearchParams();
      if (flags.status) qs.set('status', flags.status);
      if (flags.priority) qs.set('priority', flags.priority);
      if (flags.q) qs.set('q', flags.q);
      if (flags.limit) qs.set('limit', flags.limit);
      const query = qs.toString();
      const data = await apiWithFallback('GET', `/api/tasks${query ? '?' + query : ''}`, () => {
        const file = readDataFile('memora-data.json');
        if (!file) return null;
        let items = file.tasks || [];
        if (flags.status === 'completed') items = items.filter(t => t.status === 'completed');
        else if (flags.status) items = items.filter(t => t.status !== 'completed');
        if (flags.priority) items = items.filter(t => t.priority === flags.priority);
        if (flags.q) { const q = flags.q.toLowerCase(); items = items.filter(t => (t.title || '').toLowerCase().includes(q)); }
        return { total: items.length, items };
      });
      if (maybeJson(flags, data)) return;
      out.line(`任务共 ${data.total} 条`);
      out.table(data.items, [
        { key: 'id', label: 'ID' },
        { key: 'title', label: '标题' },
        { key: 'status', label: '状态' },
        { key: 'priority', label: '优先级' },
        { key: 'dueDate', label: '截止时间' }
      ]);
    },
    async show(flags, id) {
      const task = await apiWithFallback('GET', `/api/tasks/${encodeURIComponent(id)}`, () => {
        const file = readDataFile('memora-data.json');
        const t = file && (file.tasks || []).find(t => t.id === id);
        return t || null;
      });
      maybeJson(flags, task) || out.json(task);
    },
    async add(flags, title) {
      const body = { title, source: 'cli' };
      const due = requireValue(flags, 'due');
      if (due) body.dueDate = due;
      const desc = requireValue(flags, 'desc', 'description');
      if (desc) body.description = desc;
      if (flags.priority && flags.priority !== true) body.priority = flags.priority;
      const est = requireValue(flags, 'est');
      if (est) body.estimatedDuration = parseInt(est, 10);
      const task = await request('POST', '/api/tasks', body);
      maybeJson(flags, task) || out.line(`✓ 已创建任务 ${task.id}: ${task.title}`);
    },
    async done(_flags, id) {
      const task = await request('POST', `/api/tasks/${encodeURIComponent(id)}/complete`);
      out.line(`✓ 已完成: ${task.title}`);
    },
    async rm(_flags, id) {
      await request('DELETE', `/api/tasks/${encodeURIComponent(id)}`);
      out.line(`✓ 已删除任务: ${id}`);
    },
    async stats(flags) {
      const data = await apiWithFallback('GET', '/api/tasks/stats', () => {
        const file = readDataFile('memora-data.json');
        if (!file) return null;
        const tasks = file.tasks || [];
        return { totalTasks: tasks.length, completedTasks: tasks.filter(t => t.status === 'completed').length, pendingTasks: tasks.filter(t => t.status !== 'completed').length };
      });
      maybeJson(flags, data) || out.json(data);
    }
  },

  notes: {
    async ls(flags) {
      const qs = new URLSearchParams();
      if (flags.category) qs.set('category', flags.category);
      if (flags.q) qs.set('q', flags.q);
      if (flags.limit) qs.set('limit', flags.limit);
      const query = qs.toString();
      const data = await apiWithFallback('GET', `/api/notes${query ? '?' + query : ''}`, () => {
        const file = readDataFile(path.join('notebook', 'notes.json'));
        if (!file) return null;
        let items = Array.isArray(file) ? file : (file.notes || []);
        if (flags.category) items = items.filter(n => n.category === flags.category);
        return { total: items.length, items };
      });
      if (maybeJson(flags, data)) return;
      out.line(`笔记共 ${data.total} 条`);
      out.table(data.items, [
        { key: 'id', label: 'ID' },
        { key: 'title', label: '标题' },
        { key: 'category', label: '分类' },
        { key: 'createdAt', label: '创建时间' }
      ]);
    },
    async add(flags, content) {
      const body = { content };
      const title = requireValue(flags, 'title');
      if (title) body.title = title;
      if (flags.category && flags.category !== true) body.category = flags.category;
      if (typeof flags.tags === 'string') body.tags = flags.tags.split(',').map(s => s.trim()).filter(Boolean);
      const note = await request('POST', '/api/notes', body);
      if (note.duplicate) { out.line(`⚠ ${note.message}`); return; }
      maybeJson(flags, note) || out.line(`✓ 已创建笔记 ${note.id}: ${truncate(note.title, 40)}`);
    },
    async search(flags, q) {
      const data = await apiWithFallback('GET', `/api/notes/search?q=${encodeURIComponent(q)}&limit=${flags.limit || 20}`, () => {
        const file = readDataFile(path.join('notebook', 'notes.json'));
        if (!file) return null;
        const items = (Array.isArray(file) ? file : (file.notes || [])).filter(n =>
          (n.title || '').includes(q) || (n.content || '').includes(q));
        return { total: items.length, items };
      });
      if (maybeJson(flags, data)) return;
      out.line(`搜索到 ${data.total} 条`);
      out.table(data.items, [
        { key: 'id', label: 'ID' }, { key: 'title', label: '标题' }, { key: 'category', label: '分类' }
      ]);
    },
    async rm(_flags, id) {
      await request('DELETE', `/api/notes/${encodeURIComponent(id)}`);
      out.line(`✓ 已删除笔记: ${id}`);
    },
    async stats(flags) {
      const data = await apiWithFallback('GET', '/api/notes/stats', () => {
        const file = readDataFile(path.join('notebook', 'notes.json'));
        return file ? { total: (Array.isArray(file) ? file : (file.notes || [])).length } : null;
      });
      maybeJson(flags, data) || out.json(data);
    }
  },

  memories: {
    async ls(flags) {
      const qs = new URLSearchParams();
      if (flags.type) qs.set('type', flags.type);
      if (flags.category) qs.set('category', flags.category);
      if (flags['business-category']) qs.set('business_category', flags['business-category']);
      if (flags.limit) qs.set('limit', flags.limit);
      const query = qs.toString();
      const data = await apiWithFallback('GET', `/api/memories${query ? '?' + query : ''}`, () => {
        const file = readDataFile(path.join('memory', 'memories.json'));
        if (!file) return null;
        let items = Array.isArray(file) ? file : (file.memories || file);
        if (flags.type) items = items.filter(m => m.type === flags.type);
        if (flags.category) items = items.filter(m => m.category === flags.category);
        if (flags.limit) items = items.slice(0, parseInt(flags.limit, 10));
        return { total: items.length, items };
      });
      if (maybeJson(flags, data)) return;
      out.line(`记忆共 ${data.total} 条`);
      out.table(data.items, [
        { key: 'id', label: 'ID' },
        { key: 'type', label: '类型' },
        { key: 'category', label: '分类' },
        { key: 'content', label: '内容' }
      ]);
    },
    async add(flags, content) {
      const body = { content };
      if (flags.type && flags.type !== true) body.type = flags.type;
      if (flags.category && flags.category !== true) body.category = flags.category;
      if (flags['business-category']) body.business_category = flags['business-category'];
      const memory = await request('POST', '/api/memories', body);
      maybeJson(flags, memory) || out.line(`✓ 已写入记忆 ${memory.id}: ${truncate(content, 40)}`);
    },
    async rm(_flags, id) {
      await request('DELETE', `/api/memories/${encodeURIComponent(id)}`);
      out.line(`✓ 已删除记忆: ${id}`);
    },
    async stats(flags) {
      const data = await apiWithFallback('GET', '/api/memories/stats', () => {
        const file = readDataFile(path.join('memory', 'memories.json'));
        return file ? { total: (Array.isArray(file) ? file : (file.memories || file)).length } : null;
      });
      maybeJson(flags, data) || out.json(data);
    }
  },

  knowledge: {
    atoms: {
      async ls(flags) {
        const qs = new URLSearchParams();
        if (flags.domain) qs.set('domain', flags.domain);
        if (flags.type) qs.set('type', flags.type);
        if (flags.limit) qs.set('limit', flags.limit);
        const query = qs.toString();
        const data = await apiWithFallback('GET', `/api/knowledge/atoms${query ? '?' + query : ''}`, () => {
          const file = readDataFile(path.join('knowledge', 'atoms.json'));
          if (!file) return null;
          let items = Array.isArray(file) ? file : (file.atoms || file);
          if (flags.domain) items = items.filter(a => a.domain === flags.domain);
          if (flags.type) items = items.filter(a => a.type === flags.type);
          if (flags.limit) items = items.slice(0, parseInt(flags.limit, 10));
          return { total: items.length, items };
        });
        if (maybeJson(flags, data)) return;
        out.line(`知识原子共 ${data.total} 条`);
        out.table(data.items, [
          { key: 'id', label: 'ID' },
          { key: 'domain', label: '领域' },
          { key: 'type', label: '类型' },
          { key: 'content', label: '内容' }
        ]);
      },
      async add(flags, content) {
        const body = { content };
        if (flags.domain && flags.domain !== true) body.domain = flags.domain;
        if (flags.type && flags.type !== true) body.type = flags.type;
        const atom = await request('POST', '/api/knowledge/atoms', body);
        if (atom.duplicate) { out.line(`⚠ ${atom.message}`); return; }
        maybeJson(flags, atom) || out.line(`✓ 已添加知识原子 ${atom.id}: ${truncate(content, 40)}`);
      },
      async rm(_flags, id) {
        await request('DELETE', `/api/knowledge/atoms/${encodeURIComponent(id)}`);
        out.line(`✓ 已删除知识原子: ${id}`);
      }
    },
    async clusters(flags) {
      const data = await apiWithFallback('GET', '/api/knowledge/clusters', () => {
        const file = readDataFile(path.join('knowledge', 'clusters.json'));
        if (!file) return null;
        const items = Array.isArray(file) ? file : (file.clusters || file);
        return { total: items.length, items };
      });
      if (maybeJson(flags, data)) return;
      out.line(`知识簇共 ${data.total} 个`);
      out.table(data.items, [
        { key: 'id', label: 'ID' },
        { key: 'name', label: '名称' },
        { key: 'domain', label: '领域' },
        { key: 'status', label: '状态' }
      ]);
    },
    async articles(flags) {
      const data = await apiWithFallback('GET', '/api/knowledge/articles', () => {
        const file = readDataFile(path.join('knowledge', 'articles', 'articles.json'));
        if (!file) return null;
        const items = Array.isArray(file) ? file : (file.articles || file);
        return { total: items.length, items };
      });
      if (maybeJson(flags, data)) return;
      out.line(`知识文章共 ${data.total} 篇`);
      out.table(data.items, [
        { key: 'id', label: 'ID' },
        { key: 'title', label: '标题' },
        { key: 'domain', label: '领域' }
      ]);
    }
  },

  async search(flags, q) {
    const types = typeof flags.types === 'string' ? flags.types : 'tasks,notes,memories,knowledge';
    const data = await apiWithFallback('GET', `/api/search?q=${encodeURIComponent(q)}&types=${encodeURIComponent(types)}&limit=${flags.limit || 10}`, () => {
      const tasksFile = readDataFile('memora-data.json');
      if (!tasksFile) return null;
      const lowerQ = q.toLowerCase();
      const tasks = (tasksFile.tasks || []).filter(t => (t.title || '').toLowerCase().includes(lowerQ));
      return { query: q, tasks: { total: tasks.length, items: tasks } };
    });
    maybeJson(flags, data) || out.json(data);
  },

  async stats(flags) {
    const data = await apiWithFallback('GET', '/api/stats', () => null);
    maybeJson(flags, data) || out.json(data);
  },

  mcp() {
    // 供豆包等支持 MCP 的 Agent 接入：stdio JSON-RPC
    const userData = process.env.MEMORA_USER_DATA || defaultUserDataDir();
    process.env.MEMORA_USER_DATA = userData;
    process.argv = [process.argv[0], path.join(REPO_ROOT, 'src', 'mcp', 'memora-server.js')];
    require(path.join(REPO_ROOT, 'src', 'mcp', 'memora-server.js'));
  }
};

// ========== 帮助 ==========
function help() {
  out.line(`忆境 Memora CLI v4.0

用法: memora <命令> [参数] [--json]

  status                                    网关连接状态
  tasks ls [--status pending|completed] [--priority low|medium|high] [--q 关键词]
  tasks add "标题" [--due ISO时间] [--priority high] [--desc "描述"] [--est 分钟]
  tasks show|done|rm <id> · tasks stats
  notes ls [--category c] · notes add "内容" [--title t] [--tags a,b] · notes search <q> · notes rm <id>
  memories ls [--type instant|short|long] · memories add "内容" · memories rm <id> · memories stats
  knowledge atoms ls [--domain d] [--type fact|rule|insight|procedure|question]
  knowledge atoms add "内容" · atoms rm <id> · knowledge clusters · knowledge articles
  search "关键词" [--types tasks,notes,memories,knowledge]
  project list|add|show|resolve|scan|remove · doc import|list
  release context [--env production] [--no-out] [--out .memora/release.env]
  release record [--version v] [--status succeeded] [--platform vefaas|agentkit|other]
                 [--login-required true|false] [--operator 名称] [--login-account 账号]
                 [--agentkit true|false] [--agentkit-app 应用] [--resources-json '[{...}]']
  release list|show <id>
  secret search --query asr|tts|vlm [--from-project id|路径] [--from-env 环境] [--reveal]
  secret copy --query asr [--keys a,b] [--to-project id|路径] [--env production]
              [--from-project id|路径] [--overwrite] [--out 绝对路径]
  skill install [--name memora-engineering|memora-release] [--force] [--json]
  stats                                     全域统计
  mcp                                       以 MCP server 启动（供豆包等 Agent 接入）

环境变量: MEMORA_USER_DATA（userData 目录）· MEMORA_GATEWAY_URL + MEMORA_TOKEN`);
}

// ========== 入口 ==========
async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') { help(); return; }

  // memora mcp 是独立进程模式，不走参数解析
  if (argv[0] === 'mcp') { commands.mcp(); return; }

  const { positional, flags } = parseArgs(argv);
  const [group, sub, ...rest] = positional;

  try {
    if (group === 'status' || group === 'search' || group === 'stats') {
      if (group === 'search') return await commands.search(flags, sub);
      return await commands[group](flags);
    }
    if (group === 'tasks' || group === 'notes' || group === 'memories') {
      const action = sub || 'ls';
      const fn = commands[group][action];
      if (!fn) throw new Error(`未知操作: memora ${group} ${action}`);
      const first = rest[0];
      if (action === 'add') return await fn(flags, first);
      if (['show', 'done', 'rm'].includes(action)) {
        if (!first) throw new Error(`缺少 <id>: memora ${group} ${action} <id>`);
        return await fn(flags, first);
      }
      if (group === 'notes' && action === 'search') {
        if (!first) throw new Error('缺少关键词: memora notes search <q>');
        return await fn(flags, first);
      }
      return await fn(flags);
    }
    if (group === 'project' || group === 'release' || group === 'doc') {
      return await engineeringCommands.run(group, sub || 'list', flags, rest, {
        request, apiWithFallback, readDataFile, loadGatewayConfig, defaultUserDataDir, out, maybeJson
      });
    }
    if (group === 'secret') {
      return await secretCommands.run(sub || 'search', flags, rest, {
        request, apiWithFallback, readDataFile, loadGatewayConfig, defaultUserDataDir, out, maybeJson
      });
    }
    if (group === 'skill') {
      return skillCommands.run(sub || 'install', flags);
    }
    if (group === 'knowledge') {
      if (sub === 'atoms') {
        const action = rest[0] || 'ls';
        const fn = commands.knowledge.atoms[action];
        if (!fn) throw new Error(`未知操作: memora knowledge atoms ${action}`);
        const first = rest[1];
        if (action === 'add') return await fn(flags, first);
        if (action === 'rm') {
          if (!first) throw new Error('缺少 <id>');
          return await fn(flags, first);
        }
        return await fn(flags);
      }
      if (sub === 'clusters' || sub === 'articles') return await commands.knowledge[sub](flags);
      // memora knowledge atoms add ... → 子命令缺省也允许
      throw new Error(`未知子域: memora knowledge ${sub || ''}（支持 atoms / clusters / articles）`);
    }
    help();
  } catch (e) {
    if (e.message === 'ERR_GATEWAY_DOWN') {
      console.error('✗ Memora 网关未启动。请先启动 Memora 桌面应用（写入操作需要应用在线）');
    } else {
      console.error(`✗ ${e.message}`);
    }
    process.exitCode = 1;
  }
}

main().catch(e => { console.error(`✗ ${e.message}`); process.exitCode = 1; });
