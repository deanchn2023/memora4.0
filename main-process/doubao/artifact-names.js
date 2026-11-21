'use strict';

/**
 * 画布产物补真实文件名
 *
 * 豆包工作把云文档放在跨域 iframe（ccm-office/docx|sheet|base/<token>），
 * 页面探针读不到标题；这里经 CDP 进入对应 iframe target 只读 document.title。
 * 只取标题，不读取正文。
 */

const { listPages, evaluate } = require('./cdp');

const OFFICE_RE = /\/partner\/ccm-office\/(docx|sheet|base)\/([A-Za-z0-9]+)/;
const MAX_LOOKUPS = 12;
const TTL_MS = 10 * 60 * 1000;
/** token -> { title, at } */
const cache = new Map();

function tokenOf(url) {
  const m = OFFICE_RE.exec(String(url || ''));
  return m ? m[2] : null;
}

function cleanTitle(raw) {
  const text = String(raw == null ? '' : raw)
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[-–—]\s*豆包文档\s*$/, '')
    .trim();
  return text && text.length <= 160 ? text : '';
}

/**
 * 就地补名：names 来自 iframe 文档标题；查不到时保留原名称
 * @param {Array} artifacts
 * @returns {Promise<Array>}
 */
async function enrichArtifactNames(artifacts, options = {}) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  const port = options.port || 9222;
  const needed = new Set();
  let pending = false;

  for (const a of list) {
    const token = tokenOf(a && a.url);
    if (!token) continue;
    const hit = cache.get(token);
    if (hit && Date.now() - hit.at < TTL_MS) {
      if (hit.title) a.name = hit.title;
      continue;
    }
    needed.add(token);
    pending = true;
  }
  if (!pending || !needed.size) return list;

  const listing = await listPages(port, { timeoutMs: 4000 });
  if (!listing.ok) return list;

  const frames = new Map();
  for (const page of listing.pages || []) {
    if (!page || page.type !== 'iframe' || !page.webSocketDebuggerUrl) continue;
    const token = tokenOf(page.url);
    if (!token || !needed.has(token) || frames.has(token)) continue;
    frames.set(token, page);
  }

  await Promise.all(Array.from(frames.entries()).slice(0, MAX_LOOKUPS).map(async ([token, frame]) => {
    const r = await evaluate(frame.webSocketDebuggerUrl, 'document.title', { port, timeoutMs: 4000 });
    const title = r && r.ok ? cleanTitle(r.value) : '';
    cache.set(token, { title, at: Date.now() });
    if (!title) return;
    for (const a of list) {
      if (tokenOf(a && a.url) === token) a.name = title;
    }
  }));
  return list;
}

module.exports = { enrichArtifactNames, cleanTitle, tokenOf };
