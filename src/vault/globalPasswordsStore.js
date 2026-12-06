/**
 * src/vault/globalPasswordsStore.js
 * 全部密码·全局加密存储（复用 secure store 的富笔记 payload，加密机制与工程密钥一致）
 *
 * 设计：
 *  - 只用 addRichNote 的加密 meta 承载数据，payload.memoraType = 'global-passwords'；
 *  - 每次导入/删除生成一个新 version，读取时取最大 version；
 *  - 未初始化/未解锁统一抛 LOCKED；明文只在解锁态返回给本地界面；
 *  - 审计只记动作，绝不记录网址、用户名或密码值。
 */
'use strict';

const crypto = require('crypto');

const MEMORA_TYPE = 'global-passwords';
const MAX_ITEMS = 20000;

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function newId() {
  return 'pw_' + crypto.randomBytes(8).toString('hex');
}

function hostOf(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw;
  try {
    const u = new URL(withScheme);
    return String(u.host || '').toLowerCase();
  } catch (_) {
    return raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0].toLowerCase();
  }
}

/** 去重键：站点 host + 用户名（同名同站点不同账号视为不同密码） */
function keyOf(item) {
  const host = hostOf(item && item.url) || String((item && item.name) || '').trim().toLowerCase();
  if (!host) return '';
  return host + '\u0000' + String((item && item.username) || '').trim().toLowerCase();
}

function cleanStr(v) {
  return String(v == null ? '' : v).trim();
}

function sortItems(items) {
  return items.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) ||
    String(a.username || '').localeCompare(String(b.username || '')));
}

function createGlobalPasswordsStore({ getSecureStore, audit } = {}) {
  const auditLog = audit && typeof audit.write === 'function'
    ? audit
    : { write() {}, read() { return []; } };

  function assertUnlocked() {
    const store = getSecureStore ? getSecureStore() : null;
    if (!store) throw fail('LOCKED');
    if (typeof store.isInitialized === 'function' && !store.isInitialized()) throw fail('LOCKED');
    if (typeof store.isUnlocked !== 'function' || !store.isUnlocked()) throw fail('LOCKED');
    return store;
  }

  /** 取全部密码档案中 version 最大的一份 */
  function latest() {
    const store = assertUnlocked();
    const entries = (store.listEntries() || []).filter(e => e && e.kind === 'note' && e.hasPayload);
    let best = null;
    for (const entry of entries) {
      let meta;
      try { meta = store.getEntry(entry.id); } catch (_) { continue; }
      const payload = meta && meta.payload;
      if (!payload || payload.memoraType !== MEMORA_TYPE) continue;
      const version = Number(payload.version) || 0;
      if (!best || version > best.version) {
        best = { entryId: entry.id, payload, version };
      }
    }
    return best;
  }

  function normalizeStored(item) {
    return {
      id: String((item && item.id) || ''),
      name: cleanStr(item && item.name),
      url: cleanStr(item && item.url),
      username: cleanStr(item && item.username),
      password: String(item && item.password != null ? item.password : ''),
      note: cleanStr(item && item.note),
      createdAt: (item && item.createdAt) || '',
      updatedAt: (item && item.updatedAt) || '',
    };
  }

  /** 解锁后返回全部密码（含明文），按名称/用户名排序 */
  function list() {
    const found = latest();
    if (!found) return { version: 0, updatedAt: '', items: [] };
    const items = (Array.isArray(found.payload.items) ? found.payload.items : [])
      .map(normalizeStored)
      .filter(item => item.password && (item.url || item.name));
    return {
      version: found.version,
      updatedAt: found.payload.updatedAt || '',
      items: sortItems(items),
    };
  }

  function prepareIncoming(items) {
    const list = [];
    let invalid = 0;
    (Array.isArray(items) ? items : []).forEach((raw) => {
      if (!raw || typeof raw !== 'object') { invalid += 1; return; }
      const item = {
        name: cleanStr(raw.name),
        url: cleanStr(raw.url),
        username: cleanStr(raw.username),
        password: raw.password == null ? '' : String(raw.password),
        note: cleanStr(raw.note),
      };
      if (!item.password || (!item.url && !item.name)) { invalid += 1; return; }
      const key = keyOf(item);
      if (!key) { invalid += 1; return; }
      list.push(Object.assign({ key }, item));
    });
    return { list, invalid };
  }

  function dedupe(list) {
    const map = new Map();
    list.forEach(item => map.set(item.key, item));
    return map;
  }

  /** 导入预览：只返回计数，不落盘 */
  function previewImport({ items } = {}) {
    const incoming = prepareIncoming(items);
    const found = latest();
    const existing = found ? (Array.isArray(found.payload.items) ? found.payload.items : []) : [];
    const existsKeys = new Set(existing.map(item => keyOf(item)).filter(Boolean));
    const unique = dedupe(incoming.list);
    let added = 0;
    let updated = 0;
    unique.forEach((item, key) => {
      if (existsKeys.has(key)) updated += 1;
      else added += 1;
    });
    return {
      added,
      updated,
      skipped: incoming.invalid,
      total: unique.size,
      existing: existing.length,
    };
  }

  /** 导入并合并：同 host + username 覆盖，其余保留；生成新版本 */
  function importItems({ items } = {}) {
    const incoming = prepareIncoming(items);
    const found = latest();
    const now = new Date().toISOString();
    const existing = found ? (Array.isArray(found.payload.items) ? found.payload.items : []) : [];
    if (existing.length + incoming.list.length > MAX_ITEMS) throw fail('PASSWORD_LIMIT');
    if (!incoming.list.length) {
      return { added: 0, updated: 0, skipped: incoming.invalid, version: found ? found.version : 0 };
    }

    const byKey = new Map();
    existing.forEach((raw) => {
      const item = normalizeStored(raw);
      if (!item.password || (!item.url && !item.name)) return;
      byKey.set(keyOf(item), item);
    });

    let added = 0;
    let updated = 0;
    dedupe(incoming.list).forEach((item, key) => {
      const prev = byKey.get(key);
      if (prev) {
        byKey.set(key, Object.assign({}, prev, {
          name: item.name || prev.name,
          url: item.url || prev.url,
          username: item.username,
          password: item.password,
          note: item.note,
          updatedAt: now,
        }));
        updated += 1;
      } else {
        byKey.set(key, {
          id: newId(),
          name: item.name || item.url,
          url: item.url,
          username: item.username,
          password: item.password,
          note: item.note,
          createdAt: now,
          updatedAt: now,
        });
        added += 1;
      }
    });

    const version = (found ? found.version : 0) + 1;
    const payload = {
      memoraType: MEMORA_TYPE,
      version,
      updatedAt: now,
      items: sortItems(Array.from(byKey.values())),
    };
    assertUnlocked().addRichNote({
      title: `全部密码 · v${version}`,
      content: '',
      payload,
      source: { type: 'manual' },
    });
    auditLog.write({ action: 'passwords-import' });
    return { added, updated, skipped: incoming.invalid, version, total: payload.items.length };
  }

  /** 删除单条密码（按 id），生成新版本 */
  function removeItem({ id } = {}) {
    const targetId = String(id || '');
    if (!targetId) throw fail('ID_REQUIRED');
    const found = latest();
    if (!found) throw fail('PASSWORD_NOT_FOUND');
    const items = (Array.isArray(found.payload.items) ? found.payload.items : [])
      .map(normalizeStored)
      .filter(item => item.password && (item.url || item.name));
    const next = items.filter(item => item.id !== targetId);
    if (next.length === items.length) throw fail('PASSWORD_NOT_FOUND');
    const now = new Date().toISOString();
    const version = found.version + 1;
    assertUnlocked().addRichNote({
      title: `全部密码 · v${version}`,
      content: '',
      payload: { memoraType: MEMORA_TYPE, version, updatedAt: now, items: sortItems(next) },
      source: { type: 'manual' },
    });
    auditLog.write({ action: 'passwords-delete', key: targetId });
    return { removed: true, version, total: next.length };
  }

  /** 独立动作审计：只接收动作名，不接受任何值 */
  function recordAudit(entry = {}) {
    auditLog.write({ action: entry.action || 'passwords-manual' });
    return { recorded: true };
  }

  return { list, previewImport, importItems, removeItem, recordAudit };
}

module.exports = { createGlobalPasswordsStore };
