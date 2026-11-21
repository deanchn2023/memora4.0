'use strict';

/**
 * URL 标题解析（记事本粘贴链接时自动带入文件名）
 *
 * 解析顺序：
 *   1. 飞书文档本地缓存（userData/feishu-docs.json，按 token / URL 匹配）
 *   2. lark-cli 元数据（docx / wiki，需本机已安装并授权 lark-cli）
 *   3. 网页 og:title / <title>（普通网页）
 *   4. URL 回退名（如「飞书文档 FyOWd75Q」）
 *
 * 约束：所有外部调用都有超时；任何失败都静默降级，不阻断粘贴。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { app } = require('electron');

const LARK_DOC_RE = /^https?:\/\/([a-z0-9.-]*(?:larkoffice\.com|feishu\.cn|larksuite\.com))\/(docx|wiki|sheets|base|minutes)\/([A-Za-z0-9]+)/i;
// 进程内标题缓存：同一链接重复粘贴不重复起子进程
const titleCache = new Map();
let larkBinCache;

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

/* 飞书搜索结果是高亮富文本，缓存标题可能带 <em> 标记 */
function stripTags(s) {
  return decodeHtmlEntities(String(s || '').replace(/<[^>]+>/g, '')).trim();
}

/* 从 HTML 中提取最可能的文档标题：og:title 优先，其次 <title> */
function extractPageTitle(html) {
  const patterns = [
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i,
    /<title[^>]*>([\s\S]*?)<\/title>/i,
  ];
  for (const re of patterns) {
    const m = String(html).match(re);
    const v = m ? decodeHtmlEntities(m[1]).trim() : '';
    if (v) return v;
  }
  return '';
}

/* 网络不可达 / 无标题时，按 URL 生成一个可用的回退名 */
function fallbackNameFromUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch (e) { return rawUrl; }
  const seg = u.pathname.split('/').filter(Boolean);
  const kind = seg[0] ? seg[0].toLowerCase() : '';
  const token = seg[1] ? String(seg[1]).slice(0, 8) : '';
  const larkKindMap = {
    docx: '飞书文档', minutes: '飞书妙记', wiki: '飞书知识库',
    sheets: '飞书表格', base: '飞书多维表',
  };
  if (larkKindMap[kind]) return larkKindMap[kind] + (token ? ' ' + token : '');
  const base = (u.hostname.replace(/^www\./, '') + (seg.length ? ' ' + seg[seg.length - 1] : '')).slice(0, 40);
  return base;
}

function readFeishuDocs() {
  try {
    const file = path.join(app.getPath('userData'), 'feishu-docs.json');
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function cachedLarkTitle(token, url) {
  const hit = readFeishuDocs().find((d) => d
    && (String(d.token || '') === token || String(d.url || '') === url));
  return hit ? stripTags(hit.title || '') : '';
}

/* 查找本机 lark-cli：PATH → ~/.local/bin → Homebrew 常见目录（Finder 启动时 PATH 很短） */
function findLarkCli() {
  if (larkBinCache !== undefined) return larkBinCache;
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = dirs.map((d) => path.join(d, 'lark-cli'));
  candidates.push(
    path.join(os.homedir(), '.local', 'bin', 'lark-cli'),
    '/opt/homebrew/bin/lark-cli',
    '/usr/local/bin/lark-cli'
  );
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) { larkBinCache = c; return c; }
    } catch (_) { /* 继续找下一个 */ }
  }
  larkBinCache = null;
  return null;
}

function runLarkApi(args, timeoutMs) {
  return new Promise((resolve) => {
    const bin = findLarkCli();
    if (!bin) return resolve(null);
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch (_) { resolve(null); }
    });
  });
}

async function larkTitle(kind, token) {
  const key = kind + ':' + token;
  if (titleCache.has(key)) return titleCache.get(key);
  let title = '';
  if (kind === 'docx') {
    const j = await runLarkApi(['api', 'GET', `/open-apis/docx/v1/documents/${token}`, '--as', 'user'], 8000);
    title = stripTags(j && j.ok && j.data && j.data.document ? j.data.document.title : '');
  } else if (kind === 'wiki') {
    const j = await runLarkApi(['api', 'GET', '/open-apis/wiki/v2/spaces/get_node',
      '--params', JSON.stringify({ token }), '--as', 'user'], 8000);
    title = stripTags(j && j.ok && j.data && j.data.node ? j.data.node.title : '');
  }
  if (title) titleCache.set(key, title);
  return title;
}

async function webTitle(url) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4000),
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 Memora' },
    });
    if (!res.ok) return '';
    return extractPageTitle(await res.text());
  } catch (_) {
    return '';
  }
}

/**
 * 解析链接显示名
 * @returns {Promise<{url:string,name:string,source:'cache'|'lark'|'page'|'fallback'}>}
 */
async function resolveUrlTitle(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return { url: u, name: u, source: 'fallback' };

  const m = u.match(LARK_DOC_RE);
  if (m) {
    const kind = m[2].toLowerCase();
    const token = m[3];
    const cached = cachedLarkTitle(token, u);
    if (cached) return { url: u, name: cached, source: 'cache' };
    const fromCli = await larkTitle(kind, token);
    if (fromCli) return { url: u, name: fromCli, source: 'lark' };
  }

  const page = await webTitle(u);
  if (page) return { url: u, name: page, source: 'page' };
  return { url: u, name: fallbackNameFromUrl(u), source: 'fallback' };
}

module.exports = { resolveUrlTitle };
