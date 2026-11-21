'use strict';

/**
 * 本机 CDP 客户端（回环只读）
 *
 * 职责：
 *  - GET /json/list 枚举页面；
 *  - 通过 WebSocket 执行一次 Runtime.evaluate（不修改页面状态）。
 *
 * 安全约束：
 *  - 只允许 127.0.0.1 / localhost / ::1，且端口必须等于调试端口；
 *  - 拒绝带用户名密码的地址；
 *  - 单次求值 5s 超时、单条消息 2MiB 上限。
 */

const http = require('http');
const WebSocket = require('ws');

const MAX_PAYLOAD = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5000;
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function _assertLoopback(wsUrl, port) {
  let parsed;
  try {
    parsed = new URL(wsUrl);
  } catch (_) {
    return { ok: false, reason: 'bad-url' };
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) return { ok: false, reason: 'non-loopback' };
  if (Number(parsed.port || 80) !== Number(port)) return { ok: false, reason: 'bad-port' };
  if (parsed.username || parsed.password) return { ok: false, reason: 'auth-not-allowed' };
  return { ok: true };
}

/**
 * 枚举调试端口下的页面
 * @returns {Promise<{ok:true, pages:Array}|{ok:false, reason:string}>}
 */
function listPages(port, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const req = http.get(
      { host: '127.0.0.1', port, path: '/json/list', timeout: timeoutMs },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          done({ ok: false, reason: `http-${res.statusCode}` });
          return;
        }
        let raw = '';
        let size = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_PAYLOAD) {
            try { req.destroy(); } catch (_) {}
            done({ ok: false, reason: 'too-large' });
            return;
          }
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const pages = JSON.parse(raw);
            done({ ok: true, pages: Array.isArray(pages) ? pages : [] });
          } catch (_) {
            done({ ok: false, reason: 'bad-json' });
          }
        });
      }
    );
    req.on('timeout', () => {
      try { req.destroy(); } catch (_) {}
      done({ ok: false, reason: 'timeout' });
    });
    req.on('error', (e) => done({ ok: false, reason: e.code || 'error' }));
  });
}

/**
 * 在指定页面执行一条表达式（returnByValue）
 * @returns {Promise<{ok:true, value:any}|{ok:false, reason:string, message?:string}>}
 */
function evaluate(wsUrl, expression, options = {}) {
  const port = options.port || 9222;
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const guard = _assertLoopback(wsUrl, port);
  if (!guard.ok) return Promise.resolve(guard);

  return new Promise((resolve) => {
    let settled = false;
    let ws = null;
    let timer = null;
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { ws && ws.close(); } catch (_) {}
      resolve(r);
    };
    timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), timeoutMs);

    try {
      ws = new WebSocket(wsUrl, { handshakeTimeout: timeoutMs, maxPayload: MAX_PAYLOAD });
    } catch (_) {
      done({ ok: false, reason: 'open-failed' });
      return;
    }

    ws.on('open', () => {
      try {
        ws.send(JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression,
            returnByValue: true,
            awaitPromise: false,
            timeout: Math.max(1000, timeoutMs - 500),
          },
        }));
      } catch (_) {
        done({ ok: false, reason: 'send-failed' });
      }
    });

    ws.on('message', (data) => {
      let msg = null;
      try { msg = JSON.parse(String(data)); } catch (_) { return; }
      if (!msg || msg.id !== 1) return;
      if (msg.error) {
        done({ ok: false, reason: 'cdp-error', message: msg.error.message });
        return;
      }
      if (msg.result && msg.result.exceptionDetails) {
        const detail = msg.result.exceptionDetails;
        done({ ok: false, reason: 'exception', message: detail.text || '' });
        return;
      }
      const value = msg.result && msg.result.result ? msg.result.result.value : undefined;
      done({ ok: true, value });
    });

    ws.on('error', (e) => done({ ok: false, reason: 'ws-error', message: e && e.message }));
    ws.on('close', () => done({ ok: false, reason: 'closed' }));
  });
}

module.exports = { listPages, evaluate, MAX_PAYLOAD };
