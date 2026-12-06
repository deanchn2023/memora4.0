/**
 * src/gateway/engineering-routes.js
 * 研发库·工程/发布/文档/密钥 网关路由（/api/engineering/*）
 *
 * 安全约定：
 *  - release-context 只在研发库解锁且存在该环境密钥档案时写入含密钥的 env 文件；
 *  - 响应只返回 env 文件路径、键名与分类，绝不返回值；
 *  - env 文件 0600、默认 5 分钟 TTL 自动删除，发布记录成功后立即删除；
 *  - 审计不记录值。
 */
'use strict';

const fs = require('fs');
const path = require('path');

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function storeOf(ctx) {
  if (!ctx || !ctx.projectStore) throw fail('ENGINEERING_UNAVAILABLE');
  return ctx.projectStore;
}

function secretsOf(ctx) {
  if (!ctx || !ctx.projectSecrets) throw fail('SECRETS_UNAVAILABLE');
  return ctx.projectSecrets;
}

function projectOrThrow(store, id) {
  const project = store.getProject(id);
  if (!project) throw fail('PROJECT_NOT_FOUND');
  return project;
}

function requireUnlocked(ctx) {
  const unlocked = typeof ctx.getVaultLockState === 'function' && ctx.getVaultLockState();
  if (!unlocked) throw fail('LOCKED');
  return true;
}

function validateOut(out) {
  if (typeof out !== 'string' || !out.trim()) throw fail('INVALID_OUT_PATH');
  if (!path.isAbsolute(out)) throw fail('INVALID_OUT_PATH');
  const normalized = path.normalize(out);
  if (normalized.split(path.sep).includes('..')) throw fail('INVALID_OUT_PATH');
  return normalized;
}

function envLine(key, value) {
  const str = String(value);
  if (/[\s"'#]/.test(str) || str === '') {
    return key + '="' + str.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }
  return key + '=' + str;
}

function sortLatest(list) {
  return list.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

function registerEngineeringRoutes(route) {
  // env 文件登记表：projectId::environment -> Set<absPath>
  const envFiles = new Map();
  const parsedTtl = parseInt(process.env.MEMORA_RELEASE_ENV_TTL_MS, 10);
  const ttlMs = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : 5 * 60 * 1000;

  function envKey(projectId, environment) {
    return String(projectId) + '::' + String(environment);
  }

  function unlinkQuiet(file) {
    try { fs.unlinkSync(file); } catch (_) { /* 已删除/不存在 */ }
  }

  function registerEnvFile(projectId, environment, file) {
    const key = envKey(projectId, environment);
    if (!envFiles.has(key)) envFiles.set(key, new Set());
    envFiles.get(key).add(file);
    const timer = setTimeout(() => {
      unlinkQuiet(file);
      const set = envFiles.get(key);
      if (set) set.delete(file);
    }, ttlMs);
    if (timer.unref) timer.unref();
  }

  function clearEnvFiles(projectId, environment) {
    const key = envKey(projectId, environment);
    const set = envFiles.get(key);
    if (!set) return;
    for (const file of set) unlinkQuiet(file);
    set.clear();
  }

  /* ---------- 工程 ---------- */
  route('GET', '/api/engineering/projects', ({ query, ctx }) => {
    const store = storeOf(ctx);
    if (query.path) {
      const project = store.resolveProjectByPath(query.path);
      if (!project) throw fail('PROJECT_NOT_FOUND');
      return project;
    }
    const list = store.listProjects();
    return query.all ? list : list.filter(project => !project.archived);
  });

  route('POST', '/api/engineering/projects', ({ body, ctx }) => {
    return storeOf(ctx).addProject(body || {});
  });

  route('POST', '/api/engineering/projects/scan', ({ body, ctx }) => {
    if (!ctx.scanner) throw fail('SCANNER_UNAVAILABLE');
    return ctx.scanner.scanWorkspace(body || {});
  });

  route('POST', '/api/engineering/projects/scan-env', ({ ctx }) => {
    if (!ctx.scanner) throw fail('SCANNER_UNAVAILABLE');
    return ctx.scanner.scanEnvAll();
  });

  route('POST', '/api/engineering/projects/clear', ({ ctx }) => {
    const result = storeOf(ctx).clearProjects();
    for (const key of Array.from(envFiles.keys())) {
      const set = envFiles.get(key);
      if (set) for (const file of set) unlinkQuiet(file);
      envFiles.delete(key);
    }
    return result;
  });

  route('GET', '/api/engineering/projects/:id', ({ params, ctx }) => {
    return projectOrThrow(storeOf(ctx), params.id);
  });

  route('DELETE', '/api/engineering/projects/:id', ({ params, ctx }) => {
    const result = storeOf(ctx).removeProject(params.id);
    for (const key of Array.from(envFiles.keys())) {
      if (!key.startsWith(String(params.id) + '::')) continue;
      const set = envFiles.get(key);
      if (set) for (const file of set) unlinkQuiet(file);
      envFiles.delete(key);
    }
    return result;
  });

  /* ---------- 发布 ---------- */
  route('GET', '/api/engineering/projects/:id/releases', ({ params, ctx }) => {
    const store = storeOf(ctx);
    projectOrThrow(store, params.id);
    return store.listReleases(params.id);
  });

  route('POST', '/api/engineering/projects/:id/releases', ({ params, body, ctx }) => {
    const store = storeOf(ctx);
    projectOrThrow(store, params.id);
    const input = Object.assign({}, body || {}, { projectId: params.id });
    const environment = String(input.environment || 'production');
    // CLI 只回写结果时，继承该环境上次发布的配置快照，避免上下文丢失
    if (!input.envVars || !input.servers || !input.databases || !input.secretProfile) {
      const prev = sortLatest(store.listReleases(params.id)
        .filter(r => String(r.environment || 'production') === environment))[0];
      if (prev) {
        if (!input.envVars) input.envVars = prev.envVars;
        if (!input.servers) input.servers = prev.servers;
        if (!input.databases) input.databases = prev.databases;
        if (!input.secretProfile) input.secretProfile = prev.secretProfile;
      }
    }
    // 发布身份信息同样支持沿用上次，除非本次显式覆盖
    if (!input.platform || input.loginRequired === undefined || !input.operator || !input.loginAccount ||
        !input.agentkitApp || input.agentkitUsed === undefined || !input.resources) {
      const prev = sortLatest(store.listReleases(params.id)
        .filter(r => String(r.environment || 'production') === environment))[0];
      if (prev) {
        if (!input.platform) input.platform = prev.platform;
        if (input.loginRequired === undefined) input.loginRequired = prev.loginRequired;
        if (!input.operator) input.operator = prev.operator;
        if (!input.loginAccount) input.loginAccount = prev.loginAccount;
        if (input.agentkitUsed === undefined) input.agentkitUsed = prev.agentkitUsed;
        if (!input.agentkitApp) input.agentkitApp = prev.agentkitApp;
        if (!input.resources) input.resources = prev.resources;
      }
    }
    const release = store.addRelease(input);
    clearEnvFiles(params.id, release.environment);
    return release;
  });

  route('GET', '/api/engineering/releases/:id', ({ params, ctx }) => {
    const release = storeOf(ctx).getRelease(params.id);
    if (!release) throw fail('RELEASE_NOT_FOUND');
    return release;
  });

  /* ---------- 发布上下文（临时 env 文件） ---------- */
  route('POST', '/api/engineering/projects/:id/release-context', ({ params, body, ctx }) => {
    const store = storeOf(ctx);
    const project = projectOrThrow(store, params.id);
    const environment = String((body && body.environment) || 'production');

    const latest = sortLatest(store.listReleases(params.id)
      .filter(r => String(r.environment || 'production') === environment))[0] || null;
    const envVars = latest && Array.isArray(latest.envVars) ? latest.envVars : [];

    const keyInfo = new Map();
    const plainVars = {};
    const values = {};
    for (const item of envVars) {
      if (!item || !item.key) continue;
      const classification = item.classification === 'secret' ? 'secret' : 'plain';
      keyInfo.set(item.key, classification);
      if (classification === 'plain' && item.value !== undefined && item.value !== null) {
        plainVars[item.key] = String(item.value);
        values[item.key] = String(item.value);
      }
    }

    const unlocked = typeof ctx.getVaultLockState === 'function' && ctx.getVaultLockState();
    let profile = null;
    if (unlocked && ctx.projectSecrets) {
      try {
        const summaries = ctx.projectSecrets.listProfiles(params.id)
          .filter(s => s.environment === environment);
        if (summaries.length) {
          const top = summaries.sort((a, b) => (b.version || 0) - (a.version || 0))[0];
          profile = ctx.projectSecrets.getProfile(top.entryId);
        }
      } catch (_) {
        profile = null;
      }
    }

    if (profile) {
      for (const item of (profile.vars || [])) {
        if (!item || !item.key) continue;
        const classification = item.classification === 'secret' ? 'secret' : 'plain';
        keyInfo.set(item.key, classification);
        if (item.value !== undefined && item.value !== null) {
          values[item.key] = String(item.value);
          if (classification === 'plain') plainVars[item.key] = String(item.value);
        }
      }
    }

    const hasSecretKeys = Array.from(keyInfo.values()).includes('secret');
    const secretUnavailable = !unlocked || (hasSecretKeys && !profile);
    const keys = Array.from(keyInfo.entries()).map(([key, classification]) => ({ key, classification }));

    const result = { project, environment, keys, plainVars, secretUnavailable };
    // 供下次发布复用：返回该环境下最近一次发布的身份/资源快照（不含密钥值）
    result.lastRelease = latest ? {
      id: latest.id,
      version: latest.version || '',
      status: latest.status || '',
      platform: latest.platform || '',
      loginRequired: !!latest.loginRequired,
      operator: latest.operator || '',
      loginAccount: latest.loginAccount || '',
      agentkitUsed: !!latest.agentkitUsed,
      agentkitApp: latest.agentkitApp || '',
      resources: Array.isArray(latest.resources) ? latest.resources : [],
      secretProfile: latest.secretProfile || { id: null, version: 0 },
      resultUrl: latest.resultUrl || '',
      createdAt: latest.createdAt || '',
    } : null;
    if (body && body.out) {
      const outPath = validateOut(body.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const lines = [];
      for (const [key, value] of Object.entries(values)) lines.push(envLine(key, value));
      fs.writeFileSync(outPath, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
      try { fs.chmodSync(outPath, 0o600); } catch (_) { /* Windows 忽略 */ }
      registerEnvFile(params.id, environment, outPath);
      result.envFile = outPath;
    }
    return result;
  });

  /* ---------- 配置快照（非敏感） ---------- */
  route('GET', '/api/engineering/projects/:id/config', ({ params, query, ctx }) => {
    const store = storeOf(ctx);
    projectOrThrow(store, params.id);
    const environment = String(query.environment || 'production');
    const latest = sortLatest(store.listReleases(params.id)
      .filter(r => String(r.environment || 'production') === environment))[0];
    if (!latest) throw fail('RELEASE_NOT_FOUND');

    const envVars = Array.isArray(latest.envVars) ? latest.envVars : [];
    const plainVars = {};
    for (const item of envVars) {
      if (!item || !item.key) continue;
      if (item.classification !== 'secret' && item.value !== undefined && item.value !== null) {
        plainVars[item.key] = String(item.value);
      }
    }
    return {
      projectId: params.id,
      environment,
      version: latest.version || '',
      releasedAt: latest.createdAt,
      keys: envVars.filter(v => v && v.key).map(v => ({
        key: v.key,
        classification: v.classification === 'secret' ? 'secret' : 'plain',
      })),
      plainVars,
      servers: latest.servers || [],
      databases: latest.databases || [],
    };
  });

  /* ---------- 工程文档 ---------- */
  route('GET', '/api/engineering/projects/:id/docs', ({ params, ctx }) => {
    const store = storeOf(ctx);
    projectOrThrow(store, params.id);
    return store.listDocs(params.id);
  });

  route('POST', '/api/engineering/projects/:id/docs', ({ params, body, ctx }) => {
    if (!ctx.docs) throw fail('DOCS_UNAVAILABLE');
    projectOrThrow(storeOf(ctx), params.id);
    return ctx.docs.importDoc(Object.assign({}, body || {}, { projectId: params.id }));
  });

  /* ---------- 工程密钥档案 ---------- */
  route('GET', '/api/engineering/projects/:id/secrets', ({ params, ctx }) => {
    requireUnlocked(ctx);
    projectOrThrow(storeOf(ctx), params.id);
    return secretsOf(ctx).listProfiles(params.id);
  });

  route('POST', '/api/engineering/projects/:id/secrets', ({ params, body, ctx }) => {
    requireUnlocked(ctx);
    const project = projectOrThrow(storeOf(ctx), params.id);
    return secretsOf(ctx).saveProfile({
      projectId: params.id,
      projectName: project.name,
      environment: body.environment,
      vars: body.vars,
      credentials: body.credentials,
      source: body.source,
    });
  });

  /* ---------- 全局密钥总览（跨工程，仅解锁态） ---------- */
  route('GET', '/api/engineering/secrets/overview', ({ ctx }) => {
    requireUnlocked(ctx);
    const names = new Map(storeOf(ctx).listProjects().map(p => [p.id, p.name]));
    return secretsOf(ctx).listSecretItems({}).map(item => Object.assign({}, item, {
      projectName: item.projectName || names.get(item.projectId) || '',
    }));
  });

  route('POST', '/api/engineering/secrets/update', ({ body, ctx }) => {
    requireUnlocked(ctx);
    return secretsOf(ctx).propagateUpdate(body || {});
  });

  route('POST', '/api/engineering/secrets/import', ({ body, ctx }) => {
    requireUnlocked(ctx);
    const payload = body || {};
    const project = projectOrThrow(storeOf(ctx), payload.projectId);
    return secretsOf(ctx).importItems(Object.assign({}, payload, { projectName: project.name }));
  });

  route('POST', '/api/engineering/secrets/delete', ({ body, ctx }) => {
    requireUnlocked(ctx);
    return secretsOf(ctx).deleteProfiles(body || {});
  });

  /* ---------- 审计（不含值） ---------- */
  route('GET', '/api/engineering/audit', ({ query, ctx }) => {
    return storeOf(ctx).readAudit(query.limit);
  });
}

module.exports = { registerEngineeringRoutes };
