/**
 * src/engineering/store.js
 * 研发库·工程台账存储（明文，仅非敏感数据）
 *
 * 目录布局：<userData>/engineering/
 *   index.json                 { schemaVersion: 1, projects: [] }
 *   audit.jsonl                审计（只记动作/键名，绝不记值）
 *   projects/<id>/releases.json
 *   projects/<id>/docs.json
 *
 * 约定：
 *  - 全部 JSON 原子写（同目录 tmp + rename），写前自动建目录；
 *  - 读取损坏时回退空结构，不阻断启动；
 *  - 发布落盘前强制清洗 secret 变量值，只保留 key/classification。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 1;
const SOURCES = ['manual', 'cli', 'trae-skill'];
const AUDIT_FIELDS = ['action', 'projectId', 'environment', 'entryId', 'key'];

function nowIso() { return new Date().toISOString(); }

function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function normalizeSource(src) {
  const s = String(src || '').toLowerCase();
  return SOURCES.includes(s) ? s : 'manual';
}

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}

/** 版本不一致时先备份原文件（迁移前备份），备份失败不阻断读取 */
function readVersioned(file) {
  const data = readJson(file, null);
  if (!data || typeof data !== 'object') return null;
  if (Number(data.schemaVersion) !== SCHEMA_VERSION) {
    try {
      const bak = file + '.bak-v' + (data.schemaVersion == null ? 'unknown' : data.schemaVersion);
      if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
    } catch (_) { /* ignore */ }
  }
  return data;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function cleanTags(tags) {
  return Array.isArray(tags) ? tags.map(t => String(t).trim()).filter(Boolean) : [];
}

function pickStr(input, key, existing, def) {
  if (input[key] !== undefined && input[key] !== null) return String(input[key]);
  if (existing && existing[key] !== undefined && existing[key] !== null) return String(existing[key]);
  return def;
}

/** 环境变量清洗：secret 只留 key/classification，任何值不得落盘 */
function sanitizeEnvVars(vars) {
  return (Array.isArray(vars) ? vars : []).map((v) => {
    const item = v && typeof v === 'object' ? v : {};
    const out = {
      key: String(item.key || '').trim(),
      classification: item.classification === 'secret' ? 'secret' : 'plain',
    };
    if (out.classification === 'plain' && item.value !== undefined && item.value !== null) {
      out.value = String(item.value);
    }
    return out;
  }).filter(v => v.key);
}

function pickObjectList(list, allowed) {
  return (Array.isArray(list) ? list : []).map((item) => {
    const src = item && typeof item === 'object' ? item : {};
    const out = {};
    for (const key of allowed) {
      if (src[key] !== undefined && src[key] !== null) out[key] = src[key];
    }
    return out;
  });
}

/** 代码清单只保留统计与相对路径，禁止写入源码内容 */
function sanitizeCodeIndex(input) {
  if (!input || typeof input !== 'object') return null;
  return {
    files: Number(input.files) || 0,
    bytes: Number(input.bytes) || 0,
    languages: Array.isArray(input.languages)
      ? input.languages.slice(0, 12).map((item) => ({
        name: String((item && item.name) || ''),
        files: Number(item && item.files) || 0,
      })).filter(item => item.name)
      : [],
    samples: Array.isArray(input.samples) ? input.samples.slice(0, 12).map(String) : [],
    generatedAt: input.generatedAt ? String(input.generatedAt) : '',
  };
}

function buildProject(input, existing) {
  const now = nowIso();
  return {
    id: existing ? existing.id : (input.id || newId('eng')),
    name: pickStr(input, 'name', existing, '').trim(),
    rootPath: pickStr(input, 'rootPath', existing, ''),
    gitRemote: pickStr(input, 'gitRemote', existing, ''),
    defaultBranch: pickStr(input, 'defaultBranch', existing, ''),
    notebookFolderId: input.notebookFolderId !== undefined
      ? (input.notebookFolderId || null)
      : (existing ? existing.notebookFolderId || null : null),
    tags: input.tags !== undefined ? cleanTags(input.tags) : (existing && Array.isArray(existing.tags) ? existing.tags : []),
    archived: input.archived !== undefined ? !!input.archived : !!(existing && existing.archived),
    source: input.source !== undefined ? normalizeSource(input.source) : (existing ? existing.source : 'manual'),
    codeIndex: input.codeIndex !== undefined
      ? sanitizeCodeIndex(input.codeIndex)
      : (existing ? existing.codeIndex || null : null),
    lastScanAt: input.lastScanAt !== undefined
      ? String(input.lastScanAt || '')
      : (existing ? existing.lastScanAt || '' : ''),
    createdAt: existing ? existing.createdAt : (input.createdAt || now),
    updatedAt: now,
  };
}

function normalizePlatform(value) {
  const v = String(value || '').toLowerCase();
  return ['vefaas', 'agentkit', 'other'].includes(v) ? v : '';
}

function buildRelease(input, existing) {
  const now = nowIso();
  const secretProfile = input.secretProfile && typeof input.secretProfile === 'object'
    ? { id: input.secretProfile.id || null, version: Number(input.secretProfile.version) || 0 }
    : (existing && existing.secretProfile) || { id: null, version: 0 };
  return {
    id: existing ? existing.id : (input.id || newId('rel')),
    projectId: existing ? existing.projectId : String(input.projectId || ''),
    version: pickStr(input, 'version', existing, ''),
    gitCommit: pickStr(input, 'gitCommit', existing, ''),
    branch: pickStr(input, 'branch', existing, ''),
    environment: pickStr(input, 'environment', existing, 'production'),
    status: pickStr(input, 'status', existing, 'draft'),
    summary: pickStr(input, 'summary', existing, ''),
    platform: input.platform !== undefined ? normalizePlatform(input.platform) : (existing ? existing.platform || '' : ''),
    loginRequired: input.loginRequired !== undefined
      ? !!input.loginRequired
      : (existing ? !!existing.loginRequired : false),
    operator: pickStr(input, 'operator', existing, ''),
    loginAccount: pickStr(input, 'loginAccount', existing, ''),
    agentkitUsed: input.agentkitUsed !== undefined
      ? !!input.agentkitUsed
      : (existing ? !!existing.agentkitUsed : false),
    agentkitApp: pickStr(input, 'agentkitApp', existing, ''),
    resources: input.resources !== undefined
      ? pickObjectList(input.resources, ['type', 'id', 'name', 'region', 'url', 'credentialRef'])
      : (existing && Array.isArray(existing.resources) ? existing.resources : []),
    envVars: input.envVars !== undefined
      ? sanitizeEnvVars(input.envVars)
      : (existing && Array.isArray(existing.envVars) ? existing.envVars : []),
    servers: input.servers !== undefined
      ? pickObjectList(input.servers, ['name', 'host', 'port', 'role', 'region', 'credentialRef'])
      : (existing && Array.isArray(existing.servers) ? existing.servers : []),
    databases: input.databases !== undefined
      ? pickObjectList(input.databases, ['name', 'engine', 'host', 'port', 'database', 'username', 'credentialRef'])
      : (existing && Array.isArray(existing.databases) ? existing.databases : []),
    docRefs: input.docRefs !== undefined
      ? (Array.isArray(input.docRefs) ? input.docRefs : [])
      : (existing && Array.isArray(existing.docRefs) ? existing.docRefs : []),
    configHash: pickStr(input, 'configHash', existing, ''),
    secretProfile,
    resultUrl: pickStr(input, 'resultUrl', existing, ''),
    source: input.source !== undefined ? normalizeSource(input.source) : (existing ? existing.source : 'manual'),
    createdAt: existing ? existing.createdAt : (input.createdAt || now),
    updatedAt: now,
  };
}

function buildDocRef(input, existing) {
  const now = nowIso();
  return {
    id: existing ? existing.id : (input.id || newId('doc')),
    projectId: existing ? existing.projectId : String(input.projectId || ''),
    noteId: pickStr(input, 'noteId', existing, ''),
    docType: pickStr(input, 'docType', existing, 'other'),
    sourcePath: pickStr(input, 'sourcePath', existing, ''),
    sourceHash: pickStr(input, 'sourceHash', existing, ''),
    title: pickStr(input, 'title', existing, ''),
    relPath: pickStr(input, 'relPath', existing, ''),
    fileSize: input.fileSize !== undefined ? (Number(input.fileSize) || 0) : (existing && Number(existing.fileSize) || 0),
    fileMtime: pickStr(input, 'fileMtime', existing, ''),
    source: input.source !== undefined ? normalizeSource(input.source) : (existing ? existing.source : 'manual'),
    updatedAt: now,
  };
}

/** 审计日志（JSONL）：只保留动作与定位字段，永不写入任何值 */
function createAuditLog({ userDataPath }) {
  const dir = path.join(userDataPath, 'engineering');
  const file = path.join(dir, 'audit.jsonl');

  function write(entry) {
    const src = entry && typeof entry === 'object' ? entry : {};
    const record = { at: nowIso() };
    for (const key of AUDIT_FIELDS) {
      if (src[key] !== undefined && src[key] !== null && src[key] !== '') {
        record[key] = String(src[key]);
      }
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, JSON.stringify(record) + '\n', { mode: 0o600 });
    } catch (_) { /* 审计失败不阻断业务 */ }
  }

  function read(limit) {
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
    const lines = raw.split('\n').filter(Boolean);
    const n = Math.max(1, Math.min(parseInt(limit, 10) || 100, 500));
    const items = [];
    for (const line of lines.slice(-n)) {
      try { items.push(JSON.parse(line)); } catch (_) { /* 跳过坏行 */ }
    }
    return items.reverse();
  }

  return { write, read, file };
}

function createEngineeringStore({ userDataPath }) {
  if (!userDataPath) throw new Error('userDataPath is required');

  const rootDir = path.join(userDataPath, 'engineering');
  const indexFile = path.join(rootDir, 'index.json');
  const audit = createAuditLog({ userDataPath });

  const releasesFile = (projectId) => path.join(rootDir, 'projects', projectId, 'releases.json');
  const docsFile = (projectId) => path.join(rootDir, 'projects', projectId, 'docs.json');

  function readIndex() {
    const data = readVersioned(indexFile);
    if (data && Array.isArray(data.projects)) {
      return { schemaVersion: SCHEMA_VERSION, projects: data.projects };
    }
    return { schemaVersion: SCHEMA_VERSION, projects: [] };
  }

  function writeIndex(index) {
    writeJson(indexFile, { schemaVersion: SCHEMA_VERSION, projects: index.projects });
  }

  function listProjects() {
    return readIndex().projects;
  }

  function getProject(id) {
    return listProjects().find(p => p.id === id) || null;
  }

  function addProject(input) {
    const project = buildProject(input || {}, null);
    if (!project.name) throw fail('PROJECT_NAME_REQUIRED');
    if (!project.rootPath) throw fail('PROJECT_ROOT_REQUIRED');
    const index = readIndex();
    index.projects.push(project);
    writeIndex(index);
    return project;
  }

  function updateProject(id, patch) {
    const index = readIndex();
    const idx = index.projects.findIndex(p => p.id === id);
    if (idx < 0) throw fail('PROJECT_NOT_FOUND');
    const next = buildProject(Object.assign({}, patch || {}, { id }), index.projects[idx]);
    index.projects[idx] = next;
    writeIndex(index);
    return next;
  }

  /** 删除工程：移除登记与发布/文档引用；记事本原文与加密密钥档案保留 */
  function removeProject(id) {
    const index = readIndex();
    const idx = index.projects.findIndex(p => p.id === id);
    if (idx < 0) throw fail('PROJECT_NOT_FOUND');
    const project = index.projects[idx];
    index.projects.splice(idx, 1);
    writeIndex(index);
    try { fs.rmSync(path.join(rootDir, 'projects', id), { recursive: true, force: true }); } catch (_) { /* ignore */ }
    try { audit.write({ action: 'project-delete', projectId: id }); } catch (_) { /* ignore */ }
    return { removed: true, project };
  }

  /** 清空全部工程登记：只清研发库记录与托管副本，不触碰任何本地源码文件/密钥档案 */
  function clearProjects() {
    const index = readIndex();
    const removed = index.projects.length;
    index.projects = [];
    writeIndex(index);
    try { fs.rmSync(path.join(rootDir, 'projects'), { recursive: true, force: true }); } catch (_) { /* ignore */ }
    try { audit.write({ action: 'projects-clear' }); } catch (_) { /* ignore */ }
    return { removed };
  }

  /** 绝对路径规范化匹配：优先精确，其次最长 rootPath 前缀 */
  function resolveProjectByPath(absPath) {
    const target = path.resolve(String(absPath || ''));
    let realTarget = target;
    try { realTarget = fs.realpathSync(target); } catch (_) { /* 路径不存在时保持原值 */ }
    let best = null;
    let bestLen = -1;
    for (const project of listProjects()) {
      if (!project.rootPath) continue;
      const root = path.resolve(project.rootPath);
      let realRoot = root;
      try { realRoot = fs.realpathSync(root); } catch (_) { /* ignore */ }
      if (target === root || realTarget === realRoot) return project;
      if ((target.startsWith(root + path.sep) || realTarget.startsWith(realRoot + path.sep)) && root.length > bestLen) {
        best = project;
        bestLen = root.length;
      }
    }
    return best;
  }

  function readReleases(projectId) {
    const data = readVersioned(releasesFile(projectId));
    return data && Array.isArray(data.releases) ? data.releases : [];
  }

  function writeReleases(projectId, releases) {
    writeJson(releasesFile(projectId), { schemaVersion: SCHEMA_VERSION, releases });
  }

  function listReleases(projectId) {
    return readReleases(projectId);
  }

  function locateRelease(id) {
    for (const project of listProjects()) {
      const release = readReleases(project.id).find(r => r.id === id);
      if (release) return { project, release };
    }
    return null;
  }

  function getRelease(id) {
    const found = locateRelease(id);
    return found ? found.release : null;
  }

  function addRelease(input) {
    const projectId = String((input && input.projectId) || '');
    if (!getProject(projectId)) throw fail('PROJECT_NOT_FOUND');
    const release = buildRelease(Object.assign({}, input || {}, { projectId }), null);
    const releases = readReleases(projectId);
    releases.unshift(release);
    writeReleases(projectId, releases);
    return release;
  }

  function updateRelease(id, patch) {
    const found = locateRelease(id);
    if (!found) throw fail('RELEASE_NOT_FOUND');
    const next = buildRelease(Object.assign({}, patch || {}, { id }), found.release);
    const releases = readReleases(found.project.id);
    const idx = releases.findIndex(r => r.id === id);
    releases[idx] = next;
    writeReleases(found.project.id, releases);
    return next;
  }

  function readDocs(projectId) {
    const data = readVersioned(docsFile(projectId));
    return data && Array.isArray(data.docs) ? data.docs : [];
  }

  function writeDocs(projectId, docs) {
    writeJson(docsFile(projectId), { schemaVersion: SCHEMA_VERSION, docs });
  }

  function listDocs(projectId) {
    return readDocs(projectId);
  }

  function addDoc(projectId, input) {
    if (!getProject(projectId)) throw fail('PROJECT_NOT_FOUND');
    const docRef = buildDocRef(Object.assign({}, input || {}, { projectId }), null);
    const docs = readDocs(projectId);
    docs.unshift(docRef);
    writeDocs(projectId, docs);
    return docRef;
  }

  function removeDoc(projectId, docId) {
    const docs = readDocs(projectId);
    const next = docs.filter(d => d.id !== docId);
    if (next.length === docs.length) return false;
    writeDocs(projectId, next);
    return true;
  }

  return {
    rootDir,
    audit,
    readAudit: audit.read,
    listProjects,
    getProject,
    addProject,
    updateProject,
    removeProject,
    clearProjects,
    resolveProjectByPath,
    listReleases,
    getRelease,
    addRelease,
    updateRelease,
    listDocs,
    addDoc,
    removeDoc,
  };
}

module.exports = { createEngineeringStore, createAuditLog, normalizeSource };
