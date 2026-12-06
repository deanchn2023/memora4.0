'use strict';

/**
 * 火山方舟知识视频会话客户端
 *
 * - 配置在每次请求时解析，不做加载期快照；
 * - Key 顺序：环境变量 → 内置方舟大模型 Key（与 AI 功能共用）→ 设置（volcano_agent.authToken）→ ~/.agentkit/volc-aksk.env；
 * - 只向调用方返回错误码与可展示消息，绝不返回或记录 Key；
 * - 创建会话是非幂等请求，超时不自动重试（由上层决定）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractVideoUrl } = require('./videoUrl');

const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const DEFAULT_TIMEOUT = 60000;
const MAX_TEXT_CHARS = 32000;
const MAX_BLOCKS = 20;
const MAX_TITLE_BYTES = 255;
const AGENTKIT_ENV = path.join('.agentkit', 'volc-aksk.env');

function fail(code, message, extra = {}) {
  return {
    ok: false,
    status: Number(extra.status) || 0,
    data: null,
    requestId: String(extra.requestId || ''),
    error: { code, message, retryAfter: Number(extra.retryAfter) || 0 }
  };
}

/** 按 Unicode 字符数计数（emoji 等按 1 个字符） */
function charLength(text) {
  return Array.from(String(text == null ? '' : text)).length;
}

function trimQuotes(value) {
  const text = String(value == null ? '' : value).trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return text.slice(1, -1).trim();
    }
  }
  return text;
}

/** 解析 agentkit env 文件内容，支持 export、单双引号与等号两侧空格 */
function parseEnvValue(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?ARK_API_KEY\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const raw = match[1];
    const quoted = /^\s*["']/.test(raw);
    let value = trimQuotes(raw);
    if (!quoted) value = value.replace(/\s+#.*$/, '').trim();
    if (value) return value;
  }
  return '';
}

function readAgentkitKey() {
  try {
    return parseEnvValue(fs.readFileSync(path.join(os.homedir(), AGENTKIT_ENV), 'utf8'));
  } catch (_) {
    return '';
  }
}

function truncateUtf8(text, maxBytes) {
  const value = String(text == null ? '' : text);
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const ch of value) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

function headerOf(response, name) {
  try {
    if (response && response.headers && typeof response.headers.get === 'function') {
      return String(response.headers.get(name) || '');
    }
  } catch (_) { /* ignore */ }
  return '';
}

function retryAfterOf(response, data) {
  const candidates = [
    headerOf(response, 'retry-after'),
    data && data.retry_after,
    data && data.retryAfter,
    data && data.error && data.error.retry_after
  ];
  for (const item of candidates) {
    if (item === null || item === undefined || item === '') continue;
    const n = Number(item);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

function messageOf(data, fallback) {
  const direct = data && typeof data.message === 'string' ? data.message.trim() : '';
  if (direct) return direct.slice(0, 300);
  const nested = data && data.error && typeof data.error.message === 'string' ? data.error.message.trim() : '';
  return nested ? nested.slice(0, 300) : fallback;
}

function buildUrl(baseUrl, pathname, query) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const rel = String(pathname || '').startsWith('/') ? pathname : `/${pathname}`;
  const url = new URL(`${base}${rel}`);
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, String(item));
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

function validateContentBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > MAX_BLOCKS) {
    return `内容块数量必须为 1-${MAX_BLOCKS}`;
  }
  let hasText = false;
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') {
      return '内容块格式不正确';
    }
    if (charLength(block.text) > MAX_TEXT_CHARS) {
      return `单个文本块不能超过 ${MAX_TEXT_CHARS} 字符`;
    }
    if (block.text.trim()) hasText = true;
  }
  return hasText ? '' : '至少需要一个非空文本块';
}

function createArkClient({ getProviderConfig, getBuiltinApiConfig, log } = {}) {
  const logger = log && typeof log.error === 'function' ? log : console;

  /**
   * 内置方舟大模型 Key：与 AI 功能共用同一套 Key。
   * 仅在确认配置指向火山方舟时借用，避免把其他平台的 Key 发到方舟。
   */
  function builtinKey() {
    let config = null;
    try {
      config = typeof getBuiltinApiConfig === 'function' ? getBuiltinApiConfig() : null;
    } catch (_) {
      return '';
    }
    const key = config && typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    if (!key) return '';
    const baseUrl = String(config.baseUrl || '').trim();
    if (!baseUrl) return key;
    try {
      const host = new URL(baseUrl).hostname.toLowerCase();
      if (host === 'ark.cn-beijing.volces.com' || /(^|\.)volces\.com$/.test(host)) return key;
    } catch (_) { /* 非法地址不借用 */ }
    return '';
  }

  /** 每次请求时解析，禁止缓存 Key / 配置 */
  function resolveConfig() {
    const baseUrl = String(process.env.ARK_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
    const envKey = String(process.env.ARK_API_KEY || '').trim();
    if (envKey) return { apiKey: envKey, source: 'env', baseUrl };

    const sharedKey = builtinKey();
    if (sharedKey) return { apiKey: sharedKey, source: 'builtin', baseUrl };

    let settingsKey = '';
    try {
      const config = typeof getProviderConfig === 'function' ? getProviderConfig('volcano_agent') : null;
      settingsKey = config && typeof config.authToken === 'string' ? config.authToken.trim() : '';
    } catch (_) {
      settingsKey = '';
    }
    if (settingsKey) return { apiKey: settingsKey, source: 'settings', baseUrl };

    const agentkitKey = readAgentkitKey();
    if (agentkitKey) return { apiKey: agentkitKey, source: 'agentkit', baseUrl };
    return { apiKey: '', source: '', baseUrl };
  }

  /** 只返回是否配置与来源，绝不返回 Key */
  function describe() {
    const config = resolveConfig();
    return { configured: !!config.apiKey, source: config.source, baseUrl: config.baseUrl };
  }

  async function request(pathname, options = {}) {
    const config = resolveConfig();
    const method = String(options.method || 'GET').toUpperCase();
    if (!config.apiKey) return fail('NO_KEY', '未配置火山方舟 API Key');

    let url;
    try {
      url = buildUrl(config.baseUrl, pathname, options.query);
    } catch (_) {
      return fail('INVALID_REQUEST', '请求地址不合法');
    }

    const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort(); } catch (_) { /* ignore */ }
    }, timeoutMs);

    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal
      });
    } catch (e) {
      const timedOut = controller.signal.aborted || (e && e.name === 'AbortError');
      logger.error(`[VideoArk] ${method} 请求失败: ${timedOut ? 'TIMEOUT' : 'NETWORK'}`);
      return timedOut
        ? fail('TIMEOUT', '请求超时，请稍后重试')
        : fail('NETWORK', '网络请求失败，请检查网络连接');
    } finally {
      clearTimeout(timer);
    }

    const status = Number(response && response.status) || 0;
    const requestId = headerOf(response, 'x-request-id');
    let data = null;
    try {
      const text = response && typeof response.text === 'function' ? await response.text() : '';
      if (text) {
        try { data = JSON.parse(text); } catch (_) { data = null; }
      }
    } catch (_) {
      data = null;
    }

    if (status === 401 || status === 403) {
      logger.error(`[VideoArk] ${method} 鉴权失败: ${status}`);
      return fail('AUTH', '火山方舟鉴权失败，请检查 API Key', { status, requestId });
    }
    if (status === 404) {
      return fail('NOT_FOUND', '火山方舟接口或会话不存在', { status, requestId });
    }
    if (status === 429) {
      const retryAfter = retryAfterOf(response, data);
      logger.error(`[VideoArk] ${method} 触发限流: ${status}`);
      return fail('RATE_LIMIT', '请求过于频繁，请稍后重试', { status, requestId, retryAfter });
    }
    if (!response || !response.ok) {
      logger.error(`[VideoArk] ${method} HTTP 失败: ${status}`);
      return fail('HTTP_ERROR', messageOf(data, `火山方舟请求失败（HTTP ${status}）`), { status, requestId });
    }
    return { ok: true, status, data, requestId, error: null };
  }

  async function createSession({ title, clientJobId, resources } = {}) {
    const cleanTitle = String(title == null ? '' : title).trim();
    if (!cleanTitle) return fail('INVALID_REQUEST', '标题不能为空');
    if (Buffer.byteLength(cleanTitle, 'utf8') > MAX_TITLE_BYTES) {
      return fail('INVALID_REQUEST', `标题不能超过 ${MAX_TITLE_BYTES} 字节`);
    }
    const jobId = String(clientJobId == null ? '' : clientJobId).trim();
    if (!jobId) return fail('INVALID_REQUEST', 'client_job_id 不能为空');
    const body = {
      scene: 'knowledge-video',
      title: cleanTitle,
      tags: [{ key: 'client_job_id', value: jobId }]
    };
    const mounts = (Array.isArray(resources) ? resources : [])
      .filter((item) => item && item.type === 'file' && String(item.file_id || '').trim())
      .slice(0, 100)
      .map((item) => ({
        type: 'file',
        file_id: String(item.file_id),
        ...(item.mount_path ? { mount_path: String(item.mount_path) } : {})
      }));
    if (mounts.length) body.resources = mounts;
    return request('/sessions', { method: 'POST', body });
  }

  /**
   * 上传本地文件到方舟 Files API（multipart），purpose=agent 供会话挂载。
   * 只返回 file_id，不记录文件内容与签名地址。
   */
  async function uploadFile(filePath, { filename } = {}) {
    const file = String(filePath == null ? '' : filePath).trim();
    if (!file) return fail('INVALID_REQUEST', '文件路径不能为空');
    const config = resolveConfig();
    if (!config.apiKey) return fail('NO_KEY', '未配置火山方舟 API Key');
    if (typeof FormData !== 'function' || typeof Blob !== 'function') {
      return fail('UPLOAD_UNAVAILABLE', '当前运行环境不支持文件上传');
    }
    let buffer;
    try {
      buffer = fs.readFileSync(file);
    } catch (_) {
      return fail('FILE_ERROR', '读取参考文件失败');
    }
    if (!buffer.length) return fail('FILE_ERROR', '参考文件为空');

    let url;
    try {
      url = buildUrl(config.baseUrl, '/files');
    } catch (_) {
      return fail('INVALID_REQUEST', '请求地址不合法');
    }
    const form = new FormData();
    form.append('purpose', 'agent');
    form.append('file', new Blob([buffer]), String(filename || path.basename(file) || 'file').slice(0, 200));

    const timeoutMs = Math.min(600000, Math.max(120000, Math.round(buffer.length / 1024 / 1024) * 5000));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try { controller.abort(); } catch (_) { /* ignore */ }
    }, timeoutMs);

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}` },
        body: form,
        signal: controller.signal
      });
    } catch (e) {
      const timedOut = controller.signal.aborted || (e && e.name === 'AbortError');
      logger.error(`[VideoArk] 上传文件失败: ${timedOut ? 'TIMEOUT' : 'NETWORK'}`);
      return timedOut
        ? fail('TIMEOUT', '参考文件上传超时')
        : fail('NETWORK', '参考文件上传失败，请检查网络连接');
    } finally {
      clearTimeout(timer);
    }

    const status = Number(response && response.status) || 0;
    const requestId = headerOf(response, 'x-request-id');
    let data = null;
    try {
      const text = response && typeof response.text === 'function' ? await response.text() : '';
      if (text) {
        try { data = JSON.parse(text); } catch (_) { data = null; }
      }
    } catch (_) {
      data = null;
    }

    if (status === 401 || status === 403) {
      logger.error(`[VideoArk] 上传文件鉴权失败: ${status}`);
      return fail('AUTH', '火山方舟鉴权失败，请检查 API Key', { status, requestId });
    }
    if (status === 429) {
      return fail('RATE_LIMIT', '上传请求过于频繁，请稍后重试', {
        status, requestId, retryAfter: retryAfterOf(response, data)
      });
    }
    if (!response || !response.ok) {
      logger.error(`[VideoArk] 上传文件 HTTP 失败: ${status}`);
      return fail('HTTP_ERROR', messageOf(data, `参考文件上传失败（HTTP ${status}）`), { status, requestId });
    }
    const fileId = String((data && data.id) || '');
    if (!fileId) {
      return fail('INVALID_RESPONSE', '上传返回缺少文件 ID', { status, requestId });
    }
    return { ok: true, status, data, fileId, requestId, error: null };
  }

  async function submitMessage(sessionId, contentBlocks) {
    const id = String(sessionId == null ? '' : sessionId).trim();
    if (!id) return fail('INVALID_REQUEST', '会话 ID 不能为空');
    const problem = validateContentBlocks(contentBlocks);
    if (problem) return fail('INVALID_REQUEST', problem);
    return request(`/sessions/${encodeURIComponent(id)}/events`, {
      method: 'POST',
      body: {
        events: [{
          type: 'user.message',
          content: contentBlocks.map((block) => ({ type: 'text', text: block.text }))
        }]
      }
    });
  }

  async function listEvents(sessionId, { page } = {}) {
    const id = String(sessionId == null ? '' : sessionId).trim();
    if (!id) return fail('INVALID_REQUEST', '会话 ID 不能为空');
    const query = {
      types: ['agent.message', 'agent.tool_use', 'agent.tool_result', 'session.status_idle'],
      order: 'desc',
      limit: 20
    };
    if (page !== undefined && page !== null && String(page).trim()) query.page = String(page).trim();
    return request(`/sessions/${encodeURIComponent(id)}/events`, { query });
  }

  async function getSession(sessionId) {
    const id = String(sessionId == null ? '' : sessionId).trim();
    if (!id) return fail('INVALID_REQUEST', '会话 ID 不能为空');
    return request(`/sessions/${encodeURIComponent(id)}`);
  }

  /**
   * 查询会话产物（Files API）。
   * 只返回元数据；download_url 是临时签名地址，由调用方立即下载，禁止落盘。
   */
  async function listFiles(sessionId, { limit } = {}) {
    const id = String(sessionId == null ? '' : sessionId).trim();
    if (!id) return fail('INVALID_REQUEST', '会话 ID 不能为空');
    const size = Math.min(100, Math.max(1, Number(limit) || 50));
    const result = await request('/files', {
      query: { scope_id: id, purpose: 'agent', limit: size }
    });
    if (!result.ok) return result;
    const data = result.data;
    const files = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
    return { ok: true, files, requestId: result.requestId, error: null };
  }

  return { request, describe, createSession, submitMessage, listEvents, getSession, listFiles, uploadFile };
}

module.exports = {
  createArkClient,
  extractVideoUrl,
  DEFAULT_BASE_URL,
  MAX_TEXT_CHARS,
  MAX_BLOCKS,
  MAX_TITLE_BYTES
};
