/**
 * src/engineering/ipc.js
 * 研发库·工程台账 IPC（engineering:*）
 *
 * 所有通道统一返回 { ok: true, data } / { ok: false, error }。
 * 依赖全部经 getter 延迟获取，禁止模块加载时快照运行态实例。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell } = require('electron');

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: (e && (e.code || e.message)) || 'ERROR', waitMs: e && e.waitMs };
    }
  });
}

function idOf(payload, key) {
  if (payload && typeof payload === 'object') return payload[key] !== undefined ? payload[key] : payload.id;
  return payload;
}

function register({ getStore, docs, getProjectSecrets, getVaultLockState, scanner } = {}) {
  function store() {
    const s = getStore ? getStore() : null;
    if (!s) {
      const e = new Error('ENGINEERING_UNAVAILABLE');
      e.code = 'ENGINEERING_UNAVAILABLE';
      throw e;
    }
    return s;
  }

  function docBridge() {
    if (!docs) {
      const e = new Error('DOCS_UNAVAILABLE');
      e.code = 'DOCS_UNAVAILABLE';
      throw e;
    }
    return docs;
  }

  function secretsStore() {
    const s = getProjectSecrets ? getProjectSecrets() : null;
    if (!s) {
      const e = new Error('SECRETS_UNAVAILABLE');
      e.code = 'SECRETS_UNAVAILABLE';
      throw e;
    }
    return s;
  }

  function fail(code) {
    const e = new Error(code);
    e.code = code;
    return e;
  }

  function docRecord(payload = {}) {
    const projectId = payload.projectId;
    const docId = payload.docId || payload.id;
    if (!projectId || !docId) throw fail('PROJECT_AND_DOC_REQUIRED');
    const project = store().getProject(projectId);
    if (!project) throw fail('PROJECT_NOT_FOUND');
    const doc = (store().listDocs(projectId) || []).find(d => d.id === docId);
    if (!doc) throw fail('DOC_NOT_FOUND');
    return { project, doc };
  }

  /** 文档路径边界：只允许工程根目录或研发库托管目录内的文件 */
  function docFilePath(project, doc) {
    const raw = String((doc && doc.sourcePath) || '');
    if (!raw) throw fail('DOC_NOT_LINKED');
    const abs = path.resolve(raw);
    const roots = [project.rootPath, path.join(store().rootDir, 'projects', project.id, 'files')]
      .filter(Boolean).map(root => path.resolve(String(root)));
    const inside = roots.some(root => abs === root || abs.startsWith(root + path.sep));
    if (!inside) throw fail('INVALID_SOURCE_PATH');
    return abs;
  }

  /* ---- 工程 ---- */
  handle('engineering:projects:list', () => store().listProjects());

  handle('engineering:projects:add', (payload) => store().addProject(payload || {}));

  handle('engineering:projects:remove', (payload = {}) => {
    const id = payload.id || payload.projectId;
    if (!id) throw fail('PROJECT_REQUIRED');
    return store().removeProject(id);
  });

  handle('engineering:projects:clear', () => store().clearProjects());

  handle('engineering:projects:scan-env', () => {
    if (!scanner) throw fail('SCANNER_UNAVAILABLE');
    return scanner.scanEnvAll();
  });

  handle('engineering:projects:pick-folder', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory', 'multiSelections'],
    });
    const paths = result && !result.canceled && Array.isArray(result.filePaths) ? result.filePaths : [];
    return { path: paths[0] || '', paths };
  });

  handle('engineering:projects:scan', (payload = {}) => {
    if (!scanner) throw fail('SCANNER_UNAVAILABLE');
    return scanner.scanWorkspace(payload);
  });

  handle('engineering:projects:resolve', (payload) => {
    const target = payload && typeof payload === 'object' ? payload.path : payload;
    return store().resolveProjectByPath(target || '');
  });

  handle('engineering:projects:update', (payload = {}) => {
    const { id, ...patch } = payload;
    if (!id) throw new Error('PROJECT_ID_REQUIRED');
    return store().updateProject(id, patch);
  });

  /* ---- 发布 ---- */
  handle('engineering:releases:list', (payload) => {
    const projectId = idOf(payload, 'projectId');
    return store().listReleases(projectId || '');
  });

  handle('engineering:releases:get', (payload) => {
    const id = idOf(payload, 'releaseId') || idOf(payload, 'id');
    return store().getRelease(id || '');
  });

  handle('engineering:releases:save', (payload = {}) => {
    const vars = Array.isArray(payload.envVars) ? payload.envVars
      : (Array.isArray(payload.vars) ? payload.vars : null);
    const next = Object.assign({}, payload);
    if (vars) next.envVars = vars;
    delete next.vars;

    // 含 secret 值的发布：值只进研发库，台账仍由 store 清洗为仅键名
    const secrets = (vars || []).filter(v => v && v.classification === 'secret'
      && String(v.value == null ? '' : v.value).trim());
    if (secrets.length) {
      if (getVaultLockState && !getVaultLockState()) throw fail('VAULT_LOCKED');
      const project = store().getProject(next.projectId) || {};
      const summary = secretsStore().saveProfile({
        projectId: next.projectId,
        projectName: project.name || '',
        environment: next.environment || 'production',
        vars: (vars || []).map(v => ({
          key: String(v.key || '').trim(),
          value: v.value == null ? '' : String(v.value),
          classification: v.classification === 'secret' ? 'secret' : 'plain',
        })).filter(v => v.key),
        credentials: [],
        source: next.source || 'manual',
      });
      next.secretProfile = { id: summary.entryId, version: summary.version };
    }

    if (next.id) {
      const { id, ...patch } = next;
      return store().updateRelease(id, patch);
    }
    return store().addRelease(next);
  });

  /* ---- 文档 ---- */
  handle('engineering:docs:list', (payload) => {
    const projectId = idOf(payload, 'projectId');
    return store().listDocs(projectId || '');
  });

  handle('engineering:docs:read', (payload = {}) => {
    const { project, doc } = docRecord(payload);
    if (doc.noteId) return { noteId: doc.noteId, title: doc.title || '' };
    const abs = docFilePath(project, doc);
    const ext = path.extname(abs).toLowerCase();
    if (!['.md', '.markdown', '.mdx', '.txt'].includes(ext)) throw fail('UNSUPPORTED_DOC');
    let stat = null;
    try { stat = fs.statSync(abs); } catch (_) { throw fail('FILE_NOT_FOUND'); }
    if (stat.size > 2 * 1024 * 1024) throw fail('FILE_TOO_LARGE');
    return {
      title: doc.title || path.basename(abs),
      sourcePath: abs,
      content: fs.readFileSync(abs, 'utf8'),
      size: stat.size,
    };
  });

  handle('engineering:docs:open', async (payload = {}) => {
    const { project, doc } = docRecord(payload);
    const abs = docFilePath(project, doc);
    const err = await shell.openPath(abs);
    if (err) throw fail('OPEN_FAILED');
    return { opened: true };
  });

  handle('engineering:docs:reveal', (payload = {}) => {
    const { project, doc } = docRecord(payload);
    shell.showItemInFolder(docFilePath(project, doc));
    return { revealed: true };
  });

  handle('engineering:docs:import', (payload = {}) => docBridge().importDoc(payload));

  handle('engineering:docs:remove', (payload = {}) => {
    const docId = payload.docId || payload.docRefId || payload.id;
    if (!payload.projectId || !docId) throw new Error('PROJECT_AND_DOC_REQUIRED');
    const removed = store().removeDoc(payload.projectId, docId);
    if (removed) {
      try { store().audit.write({ action: 'doc-delete', projectId: payload.projectId, entryId: docId }); } catch (_) { /* 审计失败不阻断 */ }
    }
    return { removed };
  });

  /* ---- 审计（不含值） ---- */
  handle('engineering:audit:list', (payload) => {
    const limit = payload && typeof payload === 'object' ? payload.limit : payload;
    return store().readAudit(limit);
  });
}

module.exports = { register };
