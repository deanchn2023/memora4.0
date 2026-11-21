'use strict';

/**
 * 豆包工作采样器
 *
 * - 页面白名单：https 的 doubao.com 会话页（/chat）；原生协议 doubaowork 的 chat 页；
 * - 并发 4 采样，按会话 ID 合并；
 * - 任一已识别页面读取失败 → 丢弃本轮全部结果（避免少读一页被误判成任务停止）。
 */

const { listPages, evaluate } = require('./cdp');
const { probeExpression, PROBE_VERSION } = require('./probe');

const CHAT_HOSTS = new Set(['doubao.com']);
const NATIVE_HOSTS = new Set(['doubaowork-chat', 'doubaowork-launcher']);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 是否允许采样的页面 */
function isAllowedPage(url) {
  let parsed;
  try {
    parsed = new URL(String(url || ''));
  } catch (_) {
    return false;
  }
  if (parsed.protocol === 'https:') {
    const host = parsed.hostname;
    if (host !== 'doubao.com' && !host.endsWith('.doubao.com')) return false;
    // 只采样会话页：feishu.doubao.com 文档页、云盘等同域页面不参与采样
    return /^\/chat(\/|$)/.test(parsed.pathname);
  }
  if (parsed.protocol === 'doubaowork:') {
    return NATIVE_HOSTS.has(parsed.hostname) && parsed.pathname.startsWith('/chat');
  }
  return false;
}

/** 有限并发 map */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (true) {
      const idx = next;
      next += 1;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  };
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function _dedupeArtifacts(list) {
  const out = [];
  const keys = new Set();
  for (const a of list || []) {
    if (!a) continue;
    const key = `${a.url || ''}|${a.name || ''}`;
    if (keys.has(key)) continue;
    keys.add(key);
    out.push({ name: a.name || '输出物', url: a.url || null, kind: a.kind || 'unknown' });
    if (out.length >= 12) break;
  }
  return out;
}

/** 按会话 ID 合并多页面结果 */
function mergeTasks(values) {
  const map = new Map();
  for (const value of values) {
    const tasks = value && Array.isArray(value.tasks) ? value.tasks : [];
    for (const task of tasks) {
      if (!task || !task.id) continue;
      const prev = map.get(task.id);
      if (!prev) {
        map.set(task.id, {
          id: String(task.id),
          title: task.title || String(task.id),
          running: !!task.running,
          active: !!task.active,
          unread: task.unread == null ? null : !!task.unread,
          elapsed: task.elapsed != null ? task.elapsed : null,
          turns: task.turns != null ? task.turns : null,
          artifacts: _dedupeArtifacts(task.artifacts),
        });
        continue;
      }
      prev.running = prev.running || !!task.running;
      prev.active = prev.active || !!task.active;
      if (prev.unread == null) prev.unread = task.unread == null ? null : !!task.unread;
      else if (task.unread != null) prev.unread = prev.unread || !!task.unread;
      if (prev.elapsed == null) prev.elapsed = task.elapsed != null ? task.elapsed : null;
      if (prev.turns == null) prev.turns = task.turns != null ? task.turns : null;
      if (!prev.title || prev.title === prev.id) prev.title = task.title || prev.title;
      prev.artifacts = _dedupeArtifacts(prev.artifacts.concat(task.artifacts || []));
    }
  }
  return Array.from(map.values());
}

function _clickExpression(sessionId) {
  const id = JSON.stringify(String(sessionId));
  return `(function(){var id=${id};` +
    `var as=Array.prototype.slice.call(document.querySelectorAll('a[href]'));` +
    `for(var i=0;i<as.length;i++){var h=String(as[i].getAttribute('href')||'');` +
    `if(h.indexOf('/chat/'+id)>=0){as[i].click();return true;}}` +
    `var ns=Array.prototype.slice.call(document.querySelectorAll('[data-conversation-id],[data-session-id],[data-chat-id]'));` +
    `for(var j=0;j<ns.length;j++){var v=ns[j].getAttribute('data-conversation-id')||ns[j].getAttribute('data-session-id')||ns[j].getAttribute('data-chat-id');` +
    `if(String(v)===id){ns[j].click();return true;}}return false;})()`;
}

function _verifyExpression(sessionId) {
  const id = JSON.stringify(String(sessionId));
  return `(function(){var id=${id};` +
    `if(String(location.href).indexOf('/chat/'+id)>=0)return true;` +
    `var as=Array.prototype.slice.call(document.querySelectorAll('a[href]'));` +
    `for(var i=0;i<as.length;i++){var h=String(as[i].getAttribute('href')||'');` +
    `if(h.indexOf('/chat/'+id)>=0){var w=as[i].closest('div')||as[i];` +
    `return as[i].getAttribute('aria-selected')==='true'||as[i].getAttribute('aria-current')==='true'||` +
    `/active|selected|current/.test(String(as[i].className||'')+' '+String(w.className||''));}}return false;})()`;
}

function createMonitor(options = {}) {
  const port = options.port || 9222;
  const log = options.log || console;

  async function sample() {
    const listing = await listPages(port, { timeoutMs: 5000 });
    if (!listing.ok) return { ok: false, reason: listing.reason };
    const pages = (listing.pages || []).filter(
      (p) => p && p.type === 'page' && p.webSocketDebuggerUrl && isAllowedPage(p.url)
    );
    if (!pages.length) return { ok: false, reason: 'no-chat-page' };

    const results = await mapLimit(pages, 4, (page) =>
      evaluate(page.webSocketDebuggerUrl, probeExpression, { port, timeoutMs: 5000 })
    );
    if (results.some((r) => !r || !r.ok)) {
      const failed = results.find((r) => !r || !r.ok);
      try { log.warn('[DoubaoPet] probe failed:', failed && failed.reason); } catch (_) {}
      return { ok: false, reason: 'page-failed' };
    }
    const tasks = mergeTasks(results.map((r) => r.value));
    return { ok: true, tasks, pages: pages.length, version: PROBE_VERSION };
  }

  async function openTask(sessionId) {
    const id = String(sessionId || '');
    if (!id) return { ok: false, reason: 'no-session' };
    const listing = await listPages(port, { timeoutMs: 5000 });
    if (!listing.ok) return { ok: false, reason: listing.reason };
    const pages = (listing.pages || []).filter(
      (p) => p && p.type === 'page' && p.webSocketDebuggerUrl && isAllowedPage(p.url)
    );
    if (!pages.length) return { ok: false, reason: 'no-chat-page' };

    const clickExpr = _clickExpression(id);
    let clicked = null;
    for (const page of pages) {
      const r = await evaluate(page.webSocketDebuggerUrl, clickExpr, { port, timeoutMs: 4000 });
      if (r.ok && r.value === true) {
        clicked = page;
        break;
      }
    }
    if (!clicked) return { ok: false, reason: 'session-not-found' };

    const verifyExpr = _verifyExpression(id);
    for (let i = 0; i < 8; i++) {
      await delay(250);
      const list = await listPages(port, { timeoutMs: 4000 });
      if (list.ok && (list.pages || []).some((p) => String(p.url || '').includes(`/chat/${id}`))) {
        return { ok: true, pageUrl: clicked.url };
      }
      const v = await evaluate(clicked.webSocketDebuggerUrl, verifyExpr, { port, timeoutMs: 4000 });
      if (v.ok && v.value === true) return { ok: true, pageUrl: clicked.url };
    }
    return { ok: false, reason: 'verify-timeout' };
  }

  return { sample, openTask, port };
}

module.exports = { createMonitor, isAllowedPage, mergeTasks, mapLimit };
