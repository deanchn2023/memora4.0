/**
 * src/vault/projectSecretsStore.js
 * 研发库·工程密钥档案（加密存储，复用 secure store 的富笔记 payload）
 *
 * 设计：
 *  - 不修改 secure vault 的存储格式，只用 addRichNote 的 payload 携带结构化数据；
 *  - payload.memoraType = 'project-secrets'，按 工程 + 环境 维护不可变版本；
 *  - 列表只返回摘要（数量/版本/时间），绝不返回值；
 *  - 未初始化/未解锁时统一抛 LOCKED；
 *  - 审计只记动作与定位字段，永不记值。
 */
'use strict';

const MEMORA_TYPE = 'project-secrets';
const SOURCES = ['manual', 'cli', 'trae-skill'];

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function normalizeSource(src) {
  const s = String(src || '').toLowerCase();
  return SOURCES.includes(s) ? s : 'manual';
}

function createProjectSecretsStore({ getSecureStore, audit } = {}) {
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

  function summarize(entry, meta) {
    const payload = (meta && meta.payload) || {};
    const vars = Array.isArray(payload.vars) ? payload.vars : [];
    const credentials = Array.isArray(payload.credentials) ? payload.credentials : [];
    const source = (meta && meta.source && meta.source.type)
      || (typeof payload.source === 'string' ? payload.source : '')
      || 'manual';
    return {
      entryId: entry.id,
      projectId: payload.projectId || '',
      projectName: payload.projectName || '',
      environment: payload.environment || 'production',
      version: Number(payload.version) || 0,
      varCount: vars.length,
      secretCount: vars.filter(v => v && v.classification === 'secret').length + credentials.length,
      updatedAt: (meta && meta.updatedAt) || entry.updatedAt || '',
      source,
    };
  }

  /** 每个「工程 + 环境」取最大 version 的档案（返回值一律不含 vars/credentials 内容） */
  function collectLatest(projectId) {
    const store = assertUnlocked();
    const entries = (store.listEntries() || []).filter(e => e && e.kind === 'note' && e.hasPayload);
    const latest = new Map();
    for (const entry of entries) {
      let meta;
      try { meta = store.getEntry(entry.id); } catch (_) { continue; }
      const payload = meta && meta.payload;
      if (!payload || payload.memoraType !== MEMORA_TYPE) continue;
      if (projectId && payload.projectId !== String(projectId)) continue;
      const environment = payload.environment || 'production';
      const key = String(payload.projectId || '') + '::' + environment;
      const current = latest.get(key);
      if (!current || (Number(payload.version) || 0) > current.version) {
        latest.set(key, { entryId: entry.id, meta, payload, version: Number(payload.version) || 0 });
      }
    }
    return Array.from(latest.values());
  }

  /** 每个环境取最大 version 的摘要（返回值一律不含 vars/credentials 内容） */
  function listProfiles(projectId) {
    return collectLatest(projectId)
      .map(item => summarize({ id: item.entryId }, item.meta))
      .sort((a, b) => String(a.projectId).localeCompare(String(b.projectId)) ||
        String(a.environment).localeCompare(String(b.environment)));
  }

  function getProfile(entryId) {
    const store = assertUnlocked();
    const meta = store.getEntry(entryId);
    if (!meta || meta.kind !== 'note' || !meta.payload || meta.payload.memoraType !== MEMORA_TYPE) {
      throw fail('PROFILE_NOT_FOUND');
    }
    return meta.payload;
  }

  function saveProfile({ projectId, projectName, environment, vars, credentials, source } = {}) {
    if (!projectId) throw fail('PROJECT_ID_REQUIRED');
    const store = assertUnlocked();
    const env = String(environment || 'production');
    const current = listProfiles(projectId).filter(s => s.environment === env);
    const version = current.reduce((max, s) => Math.max(max, s.version || 0), 0) + 1;

    const payload = {
      memoraType: MEMORA_TYPE,
      projectId: String(projectId),
      projectName: String(projectName || ''),
      environment: env,
      version,
      source: normalizeSource(source),
      vars: Array.isArray(vars) ? vars : [],
      credentials: Array.isArray(credentials) ? credentials : [],
    };
    const entryId = store.addRichNote({
      title: `${projectName || projectId} · ${env} · v${version}`,
      content: '',
      payload,
      source: { type: normalizeSource(source) },
    });

    auditLog.write({ action: 'secrets-save', projectId, environment: env, entryId });
    return summarize({ id: entryId }, {
      payload,
      source: { type: normalizeSource(source) },
      updatedAt: new Date().toISOString(),
    });
  }

  /**
   * 全量密钥条目（跨工程，仅解锁后可用）：
   * 把每个「工程 + 环境」最新档案的 vars / credentials 摊平，供全局总览与泄露排查。
   * 返回内容含明文值，调用方必须保证仅在解锁态与本地界面使用。
   */
  function listSecretItems({ projectId } = {}) {
    const items = [];
    for (const item of collectLatest(projectId)) {
      const payload = item.payload;
      const summary = summarize({ id: item.entryId }, item.meta);
      const base = {
        entryId: item.entryId,
        projectId: payload.projectId || '',
        projectName: payload.projectName || '',
        environment: payload.environment || 'production',
        version: summary.version,
        updatedAt: summary.updatedAt,
        source: summary.source,
      };
      const vars = Array.isArray(payload.vars) ? payload.vars : [];
      vars.forEach((v) => {
        if (!v || !v.key) return;
        items.push(Object.assign({}, base, {
          kind: 'var',
          key: String(v.key),
          field: 'value',
          classification: v.classification === 'secret' ? 'secret' : 'plain',
          value: v.value == null ? '' : String(v.value),
        }));
      });
      const credentials = Array.isArray(payload.credentials) ? payload.credentials : [];
      credentials.forEach((c) => {
        if (!c) return;
        const field = c.password ? 'password'
          : (c.privateKey ? 'privateKey' : (c.connectionString ? 'connectionString' : 'password'));
        items.push(Object.assign({}, base, {
          kind: 'credential',
          key: String(c.name || c.username || c.type || 'credential'),
          field,
          classification: 'secret',
          value: c[field] == null ? '' : String(c[field]),
        }));
      });
    }
    return items.sort((a, b) => a.key.localeCompare(b.key) ||
      a.projectId.localeCompare(b.projectId) || a.environment.localeCompare(b.environment));
  }

  const CRED_FIELDS = ['password', 'privateKey', 'connectionString'];

  /**
   * 一键更新：把同一密钥值涉及的多个档案位置批量写成新值。
   * targets: [{ entryId, kind: 'var'|'credential', key, field }]
   */
  function propagateUpdate({ targets, value, source } = {}) {
    if (!Array.isArray(targets) || !targets.length) throw fail('TARGETS_REQUIRED');
    if (value === undefined || value === null) throw fail('VALUE_REQUIRED');
    const text = String(value);
    const updated = [];
    const skipped = [];
    const resolved = new Map();
    const seen = new Set();
    const latestCache = new Map();

    // 目标 entryId 可能是旧版本：解析到该「工程 + 环境」的最新档案，避免顺序更新互相覆盖
    function latestFor(entryId) {
      let payload;
      try { payload = getProfile(entryId); } catch (_) { return null; }
      const projectId = String(payload.projectId || '');
      const env = payload.environment || 'production';
      const cacheKey = projectId + '::' + env;
      if (!latestCache.has(cacheKey)) {
        const latest = collectLatest(projectId)
          .find(item => (item.payload.environment || 'production') === env);
        latestCache.set(cacheKey, latest || { entryId, payload });
      }
      return latestCache.get(cacheKey);
    }

    for (const target of targets) {
      const entryId = target && target.entryId;
      const kind = target && target.kind === 'credential' ? 'credential' : 'var';
      const key = String((target && target.key) || '');
      const field = target && CRED_FIELDS.includes(target.field) ? target.field : 'password';
      if (!entryId || !key) {
        skipped.push({ entryId: entryId || '', key, reason: 'INVALID_TARGET' });
        continue;
      }
      const latest = latestFor(entryId);
      if (!latest) {
        skipped.push({ entryId, key, reason: 'PROFILE_NOT_FOUND' });
        continue;
      }
      const canonicalId = latest.entryId;
      const dedupe = canonicalId + '::' + kind + '::' + key + '::' + field;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      if (!resolved.has(canonicalId)) resolved.set(canonicalId, { payload: latest.payload, items: [] });
      resolved.get(canonicalId).items.push({ kind, key, field });
    }

    // 同一档案里的多个键必须聚合后只落一个新版本，避免用旧快照互相覆盖
    for (const [entryId, group] of resolved) {
      const payload = group.payload;
      let vars = Array.isArray(payload.vars) ? payload.vars.slice() : [];
      let credentials = Array.isArray(payload.credentials) ? payload.credentials.slice() : [];
      const changedKeys = [];
      for (const item of group.items) {
        let hit = false;
        if (item.kind === 'credential') {
          credentials = credentials.map((c) => {
            if (!c) return c;
            const name = String(c.name || c.username || c.type || 'credential');
            if (name !== item.key) return c;
            hit = true;
            return Object.assign({}, c, { [item.field]: text });
          });
        } else {
          vars = vars.map((v) => {
            if (!v || String(v.key) !== item.key) return v;
            hit = true;
            return Object.assign({}, v, { value: text, classification: v.classification === 'plain' ? 'plain' : 'secret' });
          });
        }
        if (hit) changedKeys.push(item.key);
        else skipped.push({ entryId, key: item.key, reason: 'KEY_NOT_FOUND' });
      }
      if (!changedKeys.length) continue;

      const summary = saveProfile({
        projectId: payload.projectId,
        projectName: payload.projectName || '',
        environment: payload.environment,
        vars,
        credentials,
        source: source || 'manual',
      });
      changedKeys.forEach((key) => auditLog.write({
        action: 'secrets-update-all',
        projectId: payload.projectId,
        environment: payload.environment,
        entryId: summary.entryId,
        key,
      }));
      updated.push(summary);
    }
    return { updated, skipped };
  }

  /**
   * 把已有密钥导入目标工程 + 环境：与最新档案合并后生成新版本。
   * items: [{ kind: 'var'|'credential', key, field?, value, classification?, type? }]
   */
  function importItems({ projectId, projectName, environment, items, overwrite, source } = {}) {
    if (!projectId) throw fail('PROJECT_ID_REQUIRED');
    if (!Array.isArray(items) || !items.length) throw fail('ITEMS_REQUIRED');
    assertUnlocked();
    const env = String(environment || 'production');
    const latest = collectLatest(projectId)
      .find(item => (item.payload.environment || 'production') === env);
    const payload = latest ? latest.payload : { vars: [], credentials: [] };
    let vars = Array.isArray(payload.vars) ? payload.vars.slice() : [];
    let credentials = Array.isArray(payload.credentials) ? payload.credentials.slice() : [];
    const imported = [];
    const skipped = [];

    for (const item of items) {
      const key = String((item && item.key) || '').trim();
      const value = item && item.value !== undefined && item.value !== null ? String(item.value) : null;
      if (!key || value === null) { skipped.push({ key, reason: 'INVALID_ITEM' }); continue; }
      if (item.kind === 'credential') {
        const field = CRED_FIELDS.includes(item.field) ? item.field : 'password';
        const idx = credentials.findIndex(c => c &&
          String(c.name || c.username || c.type || 'credential') === key);
        if (idx >= 0) {
          if (!overwrite) { skipped.push({ key, reason: 'EXISTS' }); continue; }
          credentials[idx] = Object.assign({}, credentials[idx], { [field]: value });
        } else {
          credentials.push({ name: key, type: String(item.type || 'custom'), [field]: value });
        }
      } else {
        const idx = vars.findIndex(v => v && String(v.key) === key);
        if (idx >= 0) {
          if (!overwrite) { skipped.push({ key, reason: 'EXISTS' }); continue; }
          vars[idx] = Object.assign({}, vars[idx], {
            value,
            classification: vars[idx].classification === 'plain' ? 'plain' : 'secret',
          });
        } else {
          vars.push({ key, value, classification: item.classification === 'plain' ? 'plain' : 'secret' });
        }
      }
      imported.push(key);
    }
    if (!imported.length) return { imported, skipped, profile: null };

    const summary = saveProfile({
      projectId,
      projectName: projectName || payload.projectName || '',
      environment: env,
      vars,
      credentials,
      source: source || 'cli',
    });
    imported.forEach((key) => auditLog.write({
      action: 'secrets-import',
      projectId,
      environment: env,
      entryId: summary.entryId,
      key,
    }));
    return { imported, skipped, profile: summary };
  }

  /** 独立动作审计：只接收定位字段，不接受值 */
  function recordAudit(entry = {}) {
    auditLog.write({
      action: entry.action || 'manual',
      projectId: entry.projectId,
      environment: entry.environment,
      entryId: entry.entryId,
      key: entry.key,
    });
    return { recorded: true };
  }

  /**
   * 删除某工程若干环境的全部历史版本档案（用于清理误识别的环境）。
   * 只处理 memoraType = project-secrets 的条目，且必须精确匹配 projectId + environment。
   */
  function deleteProfiles({ projectId, environments } = {}) {
    if (!projectId) throw fail('PROJECT_ID_REQUIRED');
    const envs = (Array.isArray(environments) ? environments : []).map(String).filter(Boolean);
    if (!envs.length) throw fail('ENVIRONMENTS_REQUIRED');
    const store = assertUnlocked();
    const entries = (store.listEntries() || []).filter(e => e && e.kind === 'note' && e.hasPayload);
    const counts = {};
    for (const entry of entries) {
      let meta;
      try { meta = store.getEntry(entry.id); } catch (_) { continue; }
      const payload = meta && meta.payload;
      if (!payload || payload.memoraType !== MEMORA_TYPE) continue;
      if (String(payload.projectId || '') !== String(projectId)) continue;
      const env = payload.environment || 'production';
      if (!envs.includes(env)) continue;
      try {
        store.deleteEntry(entry.id);
        counts[env] = (counts[env] || 0) + 1;
      } catch (_) { /* 单条失败不阻断其他环境 */ }
    }
    let deleted = 0;
    Object.keys(counts).forEach((env) => {
      deleted += counts[env];
      auditLog.write({ action: 'secrets-delete', projectId, environment: env });
    });
    return { deleted, environments: envs, counts };
  }

  function readAudit(limit) {
    return auditLog.read(limit);
  }

  return { listProfiles, listSecretItems, getProfile, saveProfile, importItems, propagateUpdate, deleteProfiles, recordAudit, readAudit };
}

module.exports = { createProjectSecretsStore };
