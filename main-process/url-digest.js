'use strict';

/**
 * 今日浏览器网址整理（桌宠右键触发）
 *
 * 职责：
 * 1. 读取当天浏览器历史（Chromium 系：Chrome / Edge / Brave / Arc / Chromium / Vivaldi / Opera；Safari）
 * 2. 按 URL 合并去重，按「当天打开次数降序 → 最近访问时间降序」排序，最多 20 条
 * 3. 生成一条「今日常用网址」笔记写入记事本，并通知渲染层刷新
 *
 * 约束：
 * - 不 require 主入口，依赖全部经 init(deps) 注入
 * - macOS 未授权「完全磁盘访问权限」时历史库读取会被 EPERM/EACCES 拦截，
 *   此时降级为系统通知引导用户授权，不抛出异常
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_ITEMS = 20;
// Chromium：微秒 since 1601-01-01；Safari：秒 since 2001-01-01
const CHROME_EPOCH_OFFSET_MS = 11644473600000;
const SAFARI_EPOCH_OFFSET_MS = 978307200000;

// Chromium 系浏览器的历史库根目录（相对 ~/Library/Application Support）
const CHROMIUM_ROOTS = [
  ['Google/Chrome', 'Google Chrome'],
  ['Microsoft Edge', 'Microsoft Edge'],
  ['BraveSoftware/Brave-Browser', 'Brave'],
  ['Arc/User Data', 'Arc'],
  ['Chromium', 'Chromium'],
  ['Vivaldi', 'Vivaldi'],
  ['com.operasoftware.Opera', 'Opera'],
];

let deps = {
  getNotebook: null,
  notifyNoteAdded: null,
  notifyPet: null,
  log: console,
};
let sqlPromise = null;
let running = null;

function init(injected) {
  deps = { ...deps, ...(injected || {}) };
  return deps;
}

function _log(...args) {
  try { (deps.log || console).log(...args); } catch (_) {}
}

function _warn(...args) {
  try { (deps.log || console).warn(...args); } catch (_) {}
}

function _sqlJsDistDir() {
  return path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist');
}

function _getSQL() {
  if (!sqlPromise) {
    sqlPromise = Promise.resolve().then(() => {
      const initSqlJs = require('sql.js');
      return initSqlJs({ locateFile: (file) => path.join(_sqlJsDistDir(), file) });
    });
  }
  return sqlPromise;
}

function _localMidnightMs() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 把历史库连同 wal/shm 一起复制到临时目录（原库通常被浏览器进程占用且受 TCC 保护） */
function _copyDbToTemp(srcFile, tmpDir, prefix) {
  const dst = path.join(tmpDir, `${prefix}-${path.basename(srcFile)}`);
  fs.copyFileSync(srcFile, dst);
  for (const suffix of ['-wal', '-shm']) {
    const extra = srcFile + suffix;
    if (fs.existsSync(extra)) {
      try { fs.copyFileSync(extra, dst + suffix); } catch (_) {}
    }
  }
  return dst;
}

/** 执行单条带参数查询并返回对象数组 */
function _query(db, sql, params) {
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    stmt.bind(params || []);
    while (stmt.step()) {
      const obj = stmt.getAsObject();
      const row = {};
      for (const col of Object.keys(obj)) row[col] = obj[col];
      rows.push(row);
    }
  } finally {
    try { stmt.free(); } catch (_) {}
  }
  return rows;
}

/** 列出某个 Chromium 根目录下所有含 History 的 profile */
function _listChromiumProfiles(rootDir) {
  const profiles = [];
  let entries = [];
  try {
    // statSync 可区分「不存在」与「无权限」，readdir 在 TCC 未授权时抛 EPERM
    const st = fs.statSync(rootDir);
    if (!st.isDirectory()) return profiles;
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return profiles;
    throw e;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const name = ent.name;
    if (name !== 'Default' && !/^Profile \d+$/.test(name) && name !== 'Guest Profile') continue;
    const historyFile = path.join(rootDir, name, 'History');
    try {
      if (fs.existsSync(historyFile)) profiles.push(historyFile);
    } catch (_) {}
  }
  return profiles;
}

async function _collectChromium(tmpDir, sinceMs, errors) {
  const SQL = await _getSQL();
  const supportDir = path.join(os.homedir(), 'Library', 'Application Support');
  const sinceVisitTime = (sinceMs + CHROME_EPOCH_OFFSET_MS) * 1000;
  const rows = [];

  for (const [rel, label] of CHROMIUM_ROOTS) {
    const rootDir = path.join(supportDir, rel);
    let profiles = [];
    try {
      profiles = _listChromiumProfiles(rootDir);
    } catch (e) {
      errors.push({ source: label, code: e.code || 'ERR' });
      continue;
    }
    for (const historyFile of profiles) {
      let db = null;
      try {
        const copy = _copyDbToTemp(historyFile, tmpDir, label.replace(/\s+/g, '_'));
        db = new SQL.Database(fs.readFileSync(copy));
        const sql = `
          SELECT u.url AS url, u.title AS title,
                 COUNT(v.id) AS visits, MAX(v.visit_time) AS lastVisit
          FROM urls u JOIN visits v ON v.url = u.id
          WHERE v.visit_time >= ?
          GROUP BY u.url
        `;
        for (const r of _query(db, sql, [sinceVisitTime])) {
          rows.push({
            url: r.url,
            title: r.title,
            visits: Number(r.visits) || 0,
            lastVisitMs: (Number(r.lastVisit) / 1000) - CHROME_EPOCH_OFFSET_MS,
            browser: label,
          });
        }
      } catch (e) {
        errors.push({ source: label, code: e.code || 'ERR' });
      } finally {
        try { db && db.close(); } catch (_) {}
      }
    }
  }
  return rows;
}

async function _collectSafari(tmpDir, sinceMs, errors) {
  const SQL = await _getSQL();
  const dbFile = path.join(os.homedir(), 'Library', 'Safari', 'History.db');
  if (!fs.existsSync(dbFile)) return [];
  const sinceVisitTime = (sinceMs - SAFARI_EPOCH_OFFSET_MS) / 1000;
  const rows = [];
  let db = null;
  try {
    const copy = _copyDbToTemp(dbFile, tmpDir, 'Safari');
    db = new SQL.Database(fs.readFileSync(copy));
    // 部分老版本 Safari 的 history_visits 没有 title 列，降级为无标题查询
    let rows2 = [];
    try {
      const sql = `
        SELECT hi.url AS url, hv.title AS title,
               COUNT(hv.id) AS visits, MAX(hv.visit_time) AS lastVisit
        FROM history_items hi JOIN history_visits hv ON hv.history_item = hi.id
        WHERE hv.visit_time >= ?
        GROUP BY hi.url
      `;
      rows2 = _query(db, sql, [sinceVisitTime]);
    } catch (_) {
      const sql = `
        SELECT hi.url AS url, NULL AS title,
               COUNT(hv.id) AS visits, MAX(hv.visit_time) AS lastVisit
        FROM history_items hi JOIN history_visits hv ON hv.history_item = hi.id
        WHERE hv.visit_time >= ?
        GROUP BY hi.url
      `;
      rows2 = _query(db, sql, [sinceVisitTime]);
    }
    for (const r of rows2) {
      rows.push({
        url: r.url,
        title: r.title,
        visits: Number(r.visits) || 0,
        lastVisitMs: (Number(r.lastVisit) * 1000) + SAFARI_EPOCH_OFFSET_MS,
        browser: 'Safari',
      });
    }
  } catch (e) {
    errors.push({ source: 'Safari', code: e.code || 'ERR' });
  } finally {
    try { db && db.close(); } catch (_) {}
  }
  return rows;
}

function _isWebUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

/** URL 归并键：忽略末尾斜杠与 hash，便于同一页面的不同链接合并 */
function _urlKey(url) {
  return url.split('#')[0].replace(/\/+$/, '');
}

function _merge(rows) {
  const byKey = new Map();
  for (const row of rows) {
    if (!_isWebUrl(row.url)) continue;
    const key = _urlKey(row.url);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        url: row.url,
        title: (row.title || '').trim(),
        visits: row.visits,
        lastVisitMs: row.lastVisitMs,
        browsers: new Set([row.browser]),
      });
      continue;
    }
    prev.visits += row.visits;
    if (row.lastVisitMs > prev.lastVisitMs) prev.lastVisitMs = row.lastVisitMs;
    if (!prev.title && row.title) prev.title = row.title.trim();
    prev.browsers.add(row.browser);
  }
  const list = Array.from(byKey.values());
  list.sort((a, b) => (b.visits - a.visits) || (b.lastVisitMs - a.lastVisitMs));
  return list.slice(0, MAX_ITEMS);
}

function _fmtTime(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function _dayLabel() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function _esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 展示标题：优先页面标题；无标题时用域名，避免直接暴露长 URL */
function _displayTitle(it) {
  const title = String((it && it.title) || '').replace(/\s+/g, ' ').trim();
  if (title) return title;
  try {
    const u = new URL(it.url);
    return u.hostname || it.url;
  } catch (_) {
    return '未命名网页';
  }
}

function _buildContent(items, day) {
  const lines = [`今日常用网址（${day}）`, `按当天打开次数从多到少整理，共 ${items.length} 条。`, ''];
  items.forEach((it, idx) => {
    const title = _displayTitle(it);
    const browsers = Array.from(it.browsers).join('/');
    lines.push(`${idx + 1}. ${title} — ${it.visits} 次 · 最近 ${_fmtTime(it.lastVisitMs)} · ${browsers}`);
  });
  return lines.join('\n').trim();
}

/** 富文本版本：标题作为超链接，正文不再出现长串 URL */
function _buildHtml(items, day) {
  const out = [
    `<h3>今日常用网址（${_esc(day)}）</h3>`,
    `<p>按当天打开次数从多到少整理，共 ${items.length} 条。</p>`,
  ];
  items.forEach((it, idx) => {
    const title = _esc(_displayTitle(it));
    const browsers = _esc(Array.from(it.browsers).join('/'));
    const meta = `${it.visits} 次 · 最近 ${_fmtTime(it.lastVisitMs)} · ${browsers}`;
    const link = _isWebUrl(it.url) ? `<a href="${_esc(it.url)}">${title}</a>` : title;
    out.push(`<p>${idx + 1}. ${link} — ${meta}</p>`);
  });
  return out.join('');
}

function _notify(title, body) {
  try {
    const { Notification } = require('electron');
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (_) {}
}

/** 小忆气泡反馈：系统通知在未授权/免打扰时可能不可见，气泡始终可见 */
function _pet(text) {
  try { deps.notifyPet && deps.notifyPet(text); } catch (_) {}
}

/** 直达系统设置对应面板（AllFiles = 完全磁盘访问权限） */
function _openSettings(pane) {
  try {
    const { shell } = require('electron');
    shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${pane}`);
  } catch (_) {}
}

async function _run() {
  if (!deps.getNotebook) {
    _warn('[UrlDigest] notebook dependency missing');
    return { ok: false, reason: 'not-ready' };
  }
  const day = _dayLabel();
  const tmpDir = path.join(os.tmpdir(), `memora-url-digest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const errors = [];
  let items = [];
  let allRows = [];
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    const sinceMs = _localMidnightMs();
    const results = await Promise.all([
      _collectChromium(tmpDir, sinceMs, errors).catch((e) => {
        errors.push({ source: 'Chromium', code: e.code || 'ERR' });
        return [];
      }),
      _collectSafari(tmpDir, sinceMs, errors).catch((e) => {
        errors.push({ source: 'Safari', code: e.code || 'ERR' });
        return [];
      }),
    ]);
    allRows = results[0].concat(results[1]);
    items = _merge(allRows);
  } catch (e) {
    _warn('[UrlDigest] collect failed:', e.message);
    return { ok: false, reason: 'error', message: e.message };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }

  if (!items.length) {
    const denied = errors.some((e) => e.code === 'EPERM' || e.code === 'EACCES');
    if (denied) {
      _pet('需要磁盘访问权限');
      _notify('需要「完全磁盘访问权限」', '无法读取浏览器历史。请到 系统设置 → 隐私与安全性 → 完全磁盘访问权限，勾选 Memora Vault（开发模式为 Electron）后重试。');
      _openSettings('AllFiles');
      return { ok: false, reason: 'permission' };
    }
    _pet('今天没有浏览记录');
    _notify('今天还没有浏览记录', '未在当天的浏览器历史里找到网址访问记录。');
    return { ok: false, reason: 'empty' };
  }

  const content = _buildContent(items, day);
  const note = deps.getNotebook().addNote({
    content,
    htmlContent: _buildHtml(items, day),
    title: `今日常用网址 ${day}`,
    category: 'agent',
    tags: ['今日网址', '浏览器历史'],
  });

  if (!note) {
    // Notebook.addNote 内容哈希去重：当天同样的统计结果重复触发时会走到这里
    _pet('今日网址已整理过');
    _notify('今日网址已整理过', '本次统计内容与已有笔记完全一致，未重复写入。');
    return { ok: false, reason: 'duplicate' };
  }

  _log('[UrlDigest] note created:', note.id, '| items:', items.length);
  try {
    deps.notifyNoteAdded && deps.notifyNoteAdded(note, items);
  } catch (e) {
    _warn('[UrlDigest] notify failed:', e.message);
  }
  _notify('已整理今日常用网址', `已写入 ${items.length} 条到记事本。`);
  _pet(`已整理 ${items.length} 条网址`);
  return { ok: true, reason: 'created', count: items.length, noteId: note.id, items };
}

/** 桌宠右键入口：并发触发时复用同一次执行 */
function digestToday() {
  if (!running) {
    running = _run().finally(() => { running = null; });
  }
  return running;
}

module.exports = { init, digestToday, MAX_ITEMS };
