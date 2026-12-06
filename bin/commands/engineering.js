/**
 * bin/commands/engineering.js
 * memora project / release / doc 命令实现（工程中心 CLI）
 *
 * 约定：
 *  - 写操作统一走本地网关；网关不可达时只落元数据草稿到 engineering/inbox（绝不含密钥值）；
 *  - 查询类命令可离线直读 engineering/*.json，并在结果中标记 readOnly:true；
 *  - --json 时 stdout 只输出一个 JSON 对象，诊断信息写 stderr。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createReleaseCommands } = require('./engineering-release');

const MAX_DOC_BYTES = 5 * 1024 * 1024;
const SECRET_PATTERNS = [
  /PRIVATE KEY/i,
  /SECRET\s*=/i,
  /TOKEN\s*=/i,
  /password\s*=/i,
  /passwd\s*=/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
];

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function isGatewayDown(e) {
  return !!e && (e.message === 'ERR_GATEWAY_DOWN' || e.message === '请求超时');
}

function userDataDir(helpers) {
  return process.env.MEMORA_USER_DATA || helpers.defaultUserDataDir();
}

function queueWrite(helpers, payload) {
  const dir = path.join(userDataDir(helpers), 'engineering', 'inbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.json');
  fs.writeFileSync(file, JSON.stringify(Object.assign({ at: new Date().toISOString() }, payload), null, 2), { mode: 0o600 });
  return file;
}

function readRel(helpers, rel) {
  return helpers.readDataFile(rel);
}

function strFlag(flags, ...names) {
  for (const name of names) {
    if (flags[name] !== undefined && flags[name] !== true && flags[name] !== '') return String(flags[name]);
  }
  return '';
}

function listFromFile(file, key) {
  if (!file) return [];
  if (Array.isArray(file)) return file;
  return Array.isArray(file[key]) ? file[key] : [];
}

async function resolveByPath(helpers, absPath) {
  const data = await helpers.apiWithFallback(
    'GET',
    '/api/engineering/projects?path=' + encodeURIComponent(absPath),
    () => {
      const index = readRel(helpers, path.join('engineering', 'index.json'));
      if (!index) return null;
      let best = null;
      let bestLen = -1;
      let realAbs = absPath;
      try { realAbs = fs.realpathSync(absPath); } catch (_) { /* ignore */ }
      for (const project of index.projects || []) {
        if (!project.rootPath) continue;
        const root = path.resolve(project.rootPath);
        let realRoot = root;
        try { realRoot = fs.realpathSync(root); } catch (_) { /* ignore */ }
        if (root === absPath || realRoot === realAbs) return project;
        if ((absPath.startsWith(root + path.sep) || realAbs.startsWith(realRoot + path.sep)) && root.length > bestLen) {
          best = project;
          bestLen = root.length;
        }
      }
      return best ? Object.assign({}, best, { readOnly: true }) : null;
    },
    'PROJECT_NOT_FOUND'
  );
  if (!data) throw fail('PROJECT_NOT_FOUND');
  return data;
}

async function resolveProject(helpers, flags) {
  const ref = strFlag(flags, 'project');
  if (ref) {
    if (path.isAbsolute(ref) || ref.startsWith('.')) {
      return resolveByPath(helpers, path.resolve(ref));
    }
    const project = await helpers.apiWithFallback(
      'GET',
      '/api/engineering/projects/' + encodeURIComponent(ref),
      () => {
        const index = readRel(helpers, path.join('engineering', 'index.json'));
        return (index && (index.projects || []).find(p => p.id === ref)) || null;
      },
      'PROJECT_NOT_FOUND'
    );
    if (!project) throw fail('PROJECT_NOT_FOUND');
    return project;
  }
  return resolveByPath(helpers, path.resolve(process.cwd()));
}

const releaseCommands = createReleaseCommands({
  fail,
  isGatewayDown,
  queueWrite,
  readRel,
  strFlag,
  resolveProject,
  listFromFile,
});

/* ---------- project ---------- */

function asList(data) {
  return Array.isArray(data) ? { total: data.length, items: data } : data;
}

async function projectList(helpers) {
  return asList(await helpers.apiWithFallback('GET', '/api/engineering/projects', () => {
    const index = readRel(helpers, path.join('engineering', 'index.json'));
    const items = (index && index.projects) || [];
    return { total: items.length, items, readOnly: true };
  }));
}

async function projectAdd(helpers, flags) {
  const rootPath = path.resolve(strFlag(flags, 'path') || process.cwd());
  const payload = {
    name: strFlag(flags, 'name') || path.basename(rootPath),
    rootPath,
    gitRemote: strFlag(flags, 'remote', 'git-remote'),
    defaultBranch: strFlag(flags, 'branch'),
    tags: strFlag(flags, 'tags') ? strFlag(flags, 'tags').split(',').map(s => s.trim()).filter(Boolean) : [],
    source: strFlag(flags, 'source') || 'cli',
  };
  try {
    return await helpers.request('POST', '/api/engineering/projects', payload);
  } catch (e) {
    if (!isGatewayDown(e)) throw e;
    return { queued: true, file: queueWrite(helpers, { action: 'project-add', project: payload }) };
  }
}

async function projectShow(helpers, flags, positional) {
  const ref = positional[0] || strFlag(flags, 'project', 'id');
  if (!ref) throw fail('PROJECT_ID_REQUIRED');
  if (path.isAbsolute(ref) || ref.startsWith('.')) return resolveByPath(helpers, path.resolve(ref));
  const project = await helpers.apiWithFallback(
    'GET',
    '/api/engineering/projects/' + encodeURIComponent(ref),
    () => {
      const index = readRel(helpers, path.join('engineering', 'index.json'));
      return (index && (index.projects || []).find(p => p.id === ref)) || null;
    },
    'PROJECT_NOT_FOUND'
  );
  if (!project) throw fail('PROJECT_NOT_FOUND');
  return project;
}

async function projectResolve(helpers, flags, positional) {
  const target = strFlag(flags, 'path') || positional[0] || process.cwd();
  return resolveByPath(helpers, path.resolve(target));
}

async function projectScan(helpers, flags) {
  const rootPath = path.resolve(strFlag(flags, 'path') || process.cwd());
  return helpers.request('POST', '/api/engineering/projects/scan', {
    rootPath,
    name: strFlag(flags, 'name'),
    mode: strFlag(flags, 'mode') || 'auto',
    importEnv: !flags['no-env'],
    source: strFlag(flags, 'source') || 'cli',
  }, { timeout: 15 * 60 * 1000 });
}

async function projectRemove(helpers, flags, positional) {
  const ref = positional[0] || strFlag(flags, 'id') || strFlag(flags, 'path');
  if (!ref) throw new Error('PROJECT_REQUIRED');
  if (!flags.yes) throw new Error('CONFIRM_REQUIRED');
  let project = null;
  if (/^eng_/.test(ref)) {
    project = await helpers.request('GET', '/api/engineering/projects/' + encodeURIComponent(ref), null, { timeout: 15000 });
  } else {
    const abs = path.resolve(ref);
    project = await helpers.request('GET', '/api/engineering/projects?path=' + encodeURIComponent(abs), null, { timeout: 15000 });
  }
  return helpers.request('DELETE', '/api/engineering/projects/' + encodeURIComponent(project.id), null, { timeout: 15000 });
}

/* ---------- doc ---------- */

async function docImport(helpers, flags, positional) {
  const project = await resolveProject(helpers, flags);
  const target = positional[0] || strFlag(flags, 'file');
  if (!target) throw fail('FILE_REQUIRED');
  const absPath = path.resolve(process.cwd(), target);
  let stat;
  try { stat = fs.statSync(absPath); } catch (_) { throw fail('FILE_NOT_FOUND'); }
  if (!stat.isFile()) throw fail('FILE_NOT_FOUND');
  if (stat.size > MAX_DOC_BYTES) throw fail('FILE_TOO_LARGE');
  const content = fs.readFileSync(absPath, 'utf8');
  if (SECRET_PATTERNS.some(re => re.test(content))) throw fail('SECRET_DETECTED');

  const payload = {
    type: strFlag(flags, 'type') || 'other',
    title: strFlag(flags, 'title') || path.basename(absPath),
    content,
    sourcePath: absPath,
    source: strFlag(flags, 'source') || 'cli',
  };
  try {
    return await helpers.request(
      'POST',
      '/api/engineering/projects/' + encodeURIComponent(project.id) + '/docs',
      payload
    );
  } catch (e) {
    if (!isGatewayDown(e)) throw e;
    // 离线只落元数据，绝不把正文（可能含敏感信息）写入队列
    const meta = {
      action: 'doc-import',
      projectId: project.id,
      type: payload.type,
      title: payload.title,
      sourcePath: payload.sourcePath,
      source: payload.source,
    };
    return { queued: true, file: queueWrite(helpers, meta) };
  }
}

async function docList(helpers, flags) {
  const project = await resolveProject(helpers, flags);
  return asList(await helpers.apiWithFallback(
    'GET',
    '/api/engineering/projects/' + encodeURIComponent(project.id) + '/docs',
    () => {
      const file = readRel(helpers, path.join('engineering', 'projects', project.id, 'docs.json'));
      const items = listFromFile(file, 'docs');
      return { total: items.length, items, readOnly: true };
    }
  ));
}

/* ---------- 分发与渲染 ---------- */

async function dispatch(group, action, flags, positional, helpers) {
  if (group === 'project') {
    if (action === 'list') return projectList(helpers);
    if (action === 'add') return projectAdd(helpers, flags);
    if (action === 'show') return projectShow(helpers, flags, positional);
    if (action === 'resolve') return projectResolve(helpers, flags, positional);
    if (action === 'scan') return projectScan(helpers, flags);
    if (action === 'remove') return projectRemove(helpers, flags, positional);
  }
  if (group === 'release') {
    if (action === 'context') return releaseCommands.releaseContext(helpers, flags);
    if (action === 'record') return releaseCommands.releaseRecord(helpers, flags);
    if (action === 'list') return releaseCommands.releaseList(helpers, flags);
    if (action === 'show') return releaseCommands.releaseShow(helpers, flags, positional);
  }
  if (group === 'doc') {
    if (action === 'import') return docImport(helpers, flags, positional);
    if (action === 'list') return docList(helpers, flags);
  }
  throw fail('UNKNOWN_COMMAND', '未知操作: memora ' + group + ' ' + action);
}

function render(group, action, data, helpers) {
  const out = helpers.out;
  if (data && data.queued) {
    out.line('⚠ Memora 网关未运行，已写入待同步草稿（仅元数据）: ' + data.file);
    return;
  }
  if (group === 'release') {
    releaseCommands.renderRelease(action, data, helpers);
    return;
  }
  if (group === 'project' && action === 'list') {
    out.line('工程共 ' + data.total + ' 个' + (data.readOnly ? '（只读）' : ''));
    out.table(data.items, [
      { key: 'id', label: 'ID' },
      { key: 'name', label: '名称' },
      { key: 'rootPath', label: '路径' },
      { key: 'defaultBranch', label: '分支' },
    ]);
    return;
  }
  if (group === 'project' && action === 'resolve') {
    out.line('工程: ' + data.name + ' (' + data.id + ')');
    out.line('路径: ' + data.rootPath + (data.readOnly ? '  [只读]' : ''));
    return;
  }
  if (group === 'project' && action === 'remove') {
    out.line('✓ 已删除工程 ' + data.project.name + '（发布/文档引用已移除，记事本原文与密钥档案保留）');
    return;
  }
  if (group === 'project' && action === 'scan') {
    if (data.workspace) {
      out.line('✓ 工作区已整理：工程 ' + data.projects.length + ' 个 · 文档 ' + data.totals.docs +
        ' 篇 · 代码 ' + data.totals.codeFiles + ' 个文件 · 密钥档案 ' + data.totals.envProfiles + ' 个');
      if (data.archivedParent) out.line('· 已将工作区父目录工程归档');
      if (data.totals.lockedFiles) out.line('⚠ 研发库锁定，跳过 ' + data.totals.lockedFiles + ' 个 .env 文件');
      out.table(data.projects.filter(p => p.project).map(p => ({
        name: p.project.name, docs: p.docs.imported, code: p.code.files, envs: p.env.profiles.length,
      })), [
        { key: 'name', label: '工程' },
        { key: 'docs', label: '文档' },
        { key: 'code', label: '代码文件' },
        { key: 'envs', label: '密钥档案' },
      ]);
      return;
    }
    out.line('✓ 已整理工程 ' + data.project.id + ': ' + data.project.name +
      '（文档 ' + data.docs.imported + ' 篇 · 代码 ' + data.code.files + ' 个文件）');
    if (data.env && data.env.locked) out.line('⚠ 研发库锁定，跳过 ' + data.env.skippedFiles + ' 个 .env 文件');
    return;
  }
  if (group === 'project' && action === 'add') {
    out.line('✓ 已注册工程 ' + data.id + ': ' + data.name);
    return;
  }
  if (group === 'project' && action === 'show') {
    out.json(data);
    return;
  }
  if (group === 'doc' && action === 'import') {
    const ref = data.docRef || {};
    out.line('✓ 已导入工程文档 ' + ref.id + ' -> 笔记 ' + data.noteId + (data.duplicate ? '（复用重复笔记）' : ''));
    return;
  }
  if (group === 'doc' && action === 'list') {
    out.line('工程文档共 ' + data.total + ' 篇' + (data.readOnly ? '（只读）' : ''));
    out.table(data.items, [
      { key: 'id', label: 'ID' },
      { key: 'title', label: '标题' },
      { key: 'docType', label: '类型' },
      { key: 'noteId', label: '笔记 ID' },
    ]);
    return;
  }
  out.json(data);
}

async function run(group, action, flags, positional, helpers) {
  try {
    const data = await dispatch(group, action || 'list', flags || {}, positional || [], helpers);
    if (flags && flags.json) {
      console.log(JSON.stringify({ ok: true, data }));
    } else {
      render(group, action || 'list', data, helpers);
    }
    return data;
  } catch (e) {
    const error = (e && (e.code || e.message)) || 'ERROR';
    if (flags && flags.json) console.log(JSON.stringify({ ok: false, error }));
    console.error('✗ ' + error);
    process.exitCode = 1;
    return null;
  }
}

module.exports = { run };
