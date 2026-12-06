/**
 * src/engineering/scanner.js
 * 研发库·工程文件夹扫描：选择文件夹后自动注册工程，并整理文档索引、代码清单与 .env 变量。
 *
 * 支持两种模式：
 *  - single：整个文件夹作为一个工程；
 *  - workspace：每个直接子文件夹作为一个独立工程（父目录工程自动归档）。
 * auto 模式按子文件夹中的工程标记数量自动判断。
 *
 * 文档策略：
 *  - Markdown 只登记文件引用（路径/标题/大小/时间），正文留在原文件，不写入记事本；
 *  - 预览与打开由工程库按需读取。
 *
 * 安全约定：
 *  - .env 仅在研发库解锁时读取；值只写入加密密钥档案；
 *  - 返回值、审计、日志只含数量与相对路径，绝不含变量值。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MAX_FILES = 8000;
const MAX_DEPTH = 12;
const MAX_DOCS = 150;
const MAX_DOC_BYTES = 512 * 1024;
const MAX_ENV_BYTES = 256 * 1024;
const WORKSPACE_MAX_PROJECTS = 100;

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__', '.idea',
  '.vscode', 'vendor', 'Pods', 'DerivedData', 'target', '.gradle', '.m2', 'tmp',
]);

const PROJECT_MARKERS = [
  '.git', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml',
  'build.gradle', 'requirements.txt', 'composer.json', 'Gemfile', 'Dockerfile',
];

const DOC_EXTS = new Set(['.md', '.markdown', '.mdx']);

const CODE_LANGS = {
  '.js': 'JavaScript', '.jsx': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript', '.py': 'Python', '.go': 'Go', '.java': 'Java',
  '.rs': 'Rust', '.c': 'C', '.h': 'C/C++', '.cc': 'C++', '.cpp': 'C++', '.hpp': 'C++',
  '.cs': 'C#', '.rb': 'Ruby', '.php': 'PHP', '.swift': 'Swift', '.kt': 'Kotlin',
  '.m': 'Objective-C', '.mm': 'Objective-C', '.sh': 'Shell', '.bash': 'Shell', '.zsh': 'Shell',
  '.css': 'CSS', '.scss': 'SCSS', '.less': 'Less', '.html': 'HTML', '.vue': 'Vue',
  '.svelte': 'Svelte', '.sql': 'SQL', '.proto': 'Proto', '.yaml': 'YAML', '.yml': 'YAML',
  '.json': 'JSON', '.toml': 'TOML',
};

const SECRET_KEY_RE = /(SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|AUTH)/i;
// 仅识别标准 dotenv 命名：.env / .env.<名称> / <名称>.env；
// 旧规则会把 migrations/env.py、env.json 等源码/配置当成 env 文件解析，必须排除。
const ENV_FILE_RE = /^(?:\.env(?:\.[A-Za-z0-9_-]+)*|[A-Za-z0-9_-]+\.env)$/i;
const ENV_TEMPLATE_RE = /\.(example|sample|template|dist|md)$/i;
const ENV_CODE_EXT_RE = /\.(py|pyc|pyi|js|jsx|ts|tsx|json|ya?ml|toml|ini|cfg|conf|md|html?|css|scss|sh|bash|zsh|rb|go|java|rs|php|cs|c|h|cc|cpp|hpp|swift|kt|sql|proto|lock)$/i;

function isEnvFile(name) {
  const n = String(name || '');
  if (!ENV_FILE_RE.test(n)) return false;
  if (ENV_TEMPLATE_RE.test(n)) return false;
  if (ENV_CODE_EXT_RE.test(n)) return false;
  return true;
}

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function nowIso() { return new Date().toISOString(); }

function walk(root) {
  const out = [];
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && out.length < MAX_FILES) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur.dir, { withFileTypes: true }); } catch (_) { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_FILES) break;
      const abs = path.join(cur.dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name.toLowerCase())) continue;
        if (cur.depth + 1 > MAX_DEPTH) continue;
        stack.push({ dir: abs, depth: cur.depth + 1 });
      } else if (entry.isFile()) {
        let size = 0;
        try { size = fs.statSync(abs).size; } catch (_) { continue; }
        out.push({ abs, name: entry.name, size, rel: path.relative(root, abs) });
      }
    }
  }
  return out;
}

function childDirs(root) {
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return []; }
  return entries
    .filter(e => e.isDirectory() && !e.isSymbolicLink())
    .filter(e => !e.name.startsWith('.'))
    .filter(e => !IGNORE_DIRS.has(e.name.toLowerCase()))
    .map(e => ({ name: e.name, abs: path.join(root, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function looksLikeProject(dir) {
  return PROJECT_MARKERS.some(marker => {
    try { return fs.existsSync(path.join(dir, marker)); } catch (_) { return false; }
  });
}

function resolveMode(root, mode) {
  const wanted = String(mode || 'auto').toLowerCase();
  if (wanted === 'workspace' || wanted === 'single') return wanted;
  const children = childDirs(root);
  const marked = children.filter(child => looksLikeProject(child.abs)).length;
  if (marked >= 3) return 'workspace';
  if (!looksLikeProject(root) && children.length >= 2) return 'workspace';
  return 'single';
}

function docTypeOf(rel) {
  const p = String(rel).toLowerCase();
  if (/(^|\/)(design|designs|architecture|arch|方案|设计)/.test(p)) return 'design';
  if (/(^|\/)(spec|specs|规格)/.test(p)) return 'spec';
  if (/(release|changelog|releasenotes|发布|变更)/.test(p)) return 'release-notes';
  if (/(requirement|requirements|prd|需求)/.test(p)) return 'requirement';
  return 'other';
}

function envNameOf(fileName) {
  const base = String(fileName).toLowerCase();
  const idx = base.lastIndexOf('env');
  let suffix = idx >= 0 ? base.slice(idx + 3) : '';
  suffix = suffix.replace(/^\./, '');
  if (suffix.endsWith('.local')) suffix = suffix.slice(0, -6);
  if (['prod', 'production'].includes(suffix)) return 'prod';
  if (['dev', 'development', 'local'].includes(suffix)) return 'dev';
  if (['stg', 'staging', 'stage'].includes(suffix)) return 'stg';
  return suffix || 'production';
}

function parseEnv(text) {
  const vars = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const idx = value.search(/\s#/);
      if (idx >= 0) value = value.slice(0, idx);
      value = value.trim();
    }
    if (!value) continue;
    vars.push({
      key: m[1],
      value,
      classification: SECRET_KEY_RE.test(m[1]) ? 'secret' : 'plain',
    });
  }
  return vars;
}

function gitInfo(root) {
  const out = { gitRemote: '', defaultBranch: '' };
  try {
    out.gitRemote = execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) { /* 非 git 工程 */ }
  try {
    out.defaultBranch = execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (_) { /* ignore */ }
  return out;
}

function createEngineeringScanner({ getStore, getProjectSecrets, getVaultLockState } = {}) {
  function store() {
    const s = getStore ? getStore() : null;
    if (!s) throw fail('ENGINEERING_UNAVAILABLE');
    return s;
  }

  /** 读取文件头部提取首个 Markdown 标题，失败时回退文件名 */
  function docTitleOf(file) {
    const fallback = path.basename(file.name, path.extname(file.name));
    let head = '';
    let fd = null;
    try {
      fd = fs.openSync(file.abs, 'r');
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, 4096, 0);
      head = buf.slice(0, n).toString('utf8');
    } catch (_) { head = ''; }
    finally { if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } } }
    const line = head.split(/\r?\n/)
      .map(s => s.trim())
      .filter(s => s && s !== '---' && !s.startsWith('```'))
      .find(s => s.startsWith('#'));
    if (!line) return fallback;
    return line.replace(/^#{1,6}\s*/, '').trim().slice(0, 120) || fallback;
  }

  /** 文档只登记引用：路径/标题/大小/时间，正文不落研发库、不写记事本 */
  function indexDocs(project, files, limit) {
    const result = { total: 0, imported: 0, duplicate: 0, secretBlocked: 0, failed: 0 };
    const existing = new Set((store().listDocs(project.id) || [])
      .map(d => String(d.sourcePath || '')).filter(Boolean));
    const targets = files
      .filter(f => DOC_EXTS.has(path.extname(f.name).toLowerCase()) && f.size <= MAX_DOC_BYTES)
      .slice(0, limit || MAX_DOCS);
    result.total = targets.length;
    for (const file of targets) {
      if (existing.has(file.abs)) { result.duplicate += 1; continue; }
      try {
        store().addDoc(project.id, {
          noteId: '',
          docType: docTypeOf(file.rel),
          sourcePath: file.abs,
          relPath: file.rel,
          title: docTitleOf(file),
          fileSize: file.size,
          fileMtime: new Date(fs.statSync(file.abs).mtimeMs).toISOString(),
          source: 'manual',
        });
        result.imported += 1;
      } catch (_) {
        result.failed += 1;
      }
    }
    return result;
  }

  function scanCode(files) {
    const languages = new Map();
    let count = 0;
    let bytes = 0;
    const codeFiles = [];
    for (const file of files) {
      const language = CODE_LANGS[path.extname(file.name).toLowerCase()];
      if (!language) continue;
      count += 1;
      bytes += file.size;
      languages.set(language, (languages.get(language) || 0) + 1);
      codeFiles.push(file);
    }
    const langList = Array.from(languages.entries())
      .map(([name, n]) => ({ name, files: n }))
      .sort((a, b) => b.files - a.files)
      .slice(0, 12);
    const samples = codeFiles
      .sort((a, b) => {
        const da = a.rel.split(path.sep).length;
        const db = b.rel.split(path.sep).length;
        return da === db ? a.rel.localeCompare(b.rel) : da - db;
      })
      .slice(0, 8)
      .map(f => f.rel);
    return { files: count, bytes, languages: langList, samples, generatedAt: nowIso() };
  }

  function scanEnv(project, files, importEnv) {
    const result = { files: 0, environments: [], profiles: [], locked: false, skippedFiles: 0, failed: 0 };
    const envFiles = files.filter(f => isEnvFile(f.name));
    result.files = envFiles.length;
    if (!envFiles.length || !importEnv) return result;

    const unlocked = typeof getVaultLockState === 'function' && getVaultLockState();
    if (!unlocked) {
      result.locked = true;
      result.skippedFiles = envFiles.length;
      return result;
    }
    if (!getProjectSecrets) return result;
    const secrets = getProjectSecrets();
    if (!secrets) return result;

    const groups = new Map();
    for (const file of envFiles.slice().sort((a, b) => a.rel.localeCompare(b.rel))) {
      const environment = envNameOf(file.name);
      if (!groups.has(environment)) groups.set(environment, { files: [], vars: new Map() });
      const group = groups.get(environment);
      group.files.push(file.rel);
      let text = '';
      try { text = fs.readFileSync(file.abs, 'utf8'); } catch (_) { continue; }
      if (text.length > MAX_ENV_BYTES) text = text.slice(0, MAX_ENV_BYTES);
      for (const v of parseEnv(text)) group.vars.set(v.key, v);
    }

    for (const [environment, group] of groups) {
      if (!group.vars.size) continue;
      const vars = Array.from(group.vars.values());
      try {
        const summary = secrets.saveProfile({
          projectId: project.id,
          projectName: project.name,
          environment,
          vars,
          credentials: [],
          source: 'manual',
        });
        result.environments.push(environment);
        result.profiles.push({
          environment,
          version: summary.version,
          varCount: summary.varCount,
          secretCount: summary.secretCount,
          files: group.files,
        });
      } catch (_) { result.failed += 1; /* 单个环境失败不影响整体扫描 */ }
    }
    return result;
  }

  async function scanSingle(input = {}) {
    const rootPath = path.resolve(String(input.rootPath || '').trim());
    if (!rootPath || rootPath === path.parse(rootPath).root) throw fail('INVALID_FOLDER');
    let stat = null;
    try { stat = fs.statSync(rootPath); } catch (_) { throw fail('INVALID_FOLDER'); }
    if (!stat.isDirectory()) throw fail('INVALID_FOLDER');

    const notes = store();
    const name = String(input.name || '').trim() || path.basename(rootPath) || 'Project';
    const existing = notes.listProjects().find(p => path.resolve(p.rootPath || '') === rootPath) || null;
    const detected = gitInfo(rootPath);

    let project;
    let existingFlag = false;
    if (existing) {
      existingFlag = true;
      project = notes.updateProject(existing.id, {
        name,
        archived: false,
        gitRemote: String(input.gitRemote || '').trim() || existing.gitRemote || detected.gitRemote,
        defaultBranch: String(input.defaultBranch || '').trim() || existing.defaultBranch || detected.defaultBranch || 'main',
      });
    } else {
      project = notes.addProject({
        name,
        rootPath,
        gitRemote: String(input.gitRemote || '').trim() || detected.gitRemote,
        defaultBranch: String(input.defaultBranch || '').trim() || detected.defaultBranch || 'main',
        tags: [],
        source: input.source || 'manual',
      });
    }

    const files = walk(rootPath);
    const docsResult = indexDocs(project, files, input.docLimit);
    const code = scanCode(files);
    const env = scanEnv(project, files, input.importEnv !== false);

    project = notes.updateProject(project.id, {
      codeIndex: code,
      lastScanAt: nowIso(),
    });
    try { notes.audit.write({ action: 'scan', projectId: project.id }); } catch (_) { /* ignore */ }

    return { workspace: false, mode: 'single', project, existing: existingFlag, docs: docsResult, code, env };
  }

  async function scanWorkspace(input = {}) {
    const rootPath = path.resolve(String(input.rootPath || '').trim());
    if (!rootPath || rootPath === path.parse(rootPath).root) throw fail('INVALID_FOLDER');
    let stat = null;
    try { stat = fs.statSync(rootPath); } catch (_) { throw fail('INVALID_FOLDER'); }
    if (!stat.isDirectory()) throw fail('INVALID_FOLDER');

    const mode = resolveMode(rootPath, input.mode);
    if (mode === 'single') {
      const single = await scanSingle(input);
      return Object.assign(single, { mode: 'single' });
    }

    const children = childDirs(rootPath);
    if (!children.length) throw fail('WORKSPACE_EMPTY');
    const notes = store();

    // 工作区父目录不再作为工程展示：已有父工程自动归档（数据保留）
    let archivedParent = false;
    const parent = notes.listProjects().find(p => path.resolve(p.rootPath || '') === rootPath) || null;
    if (parent && !parent.archived) {
      try { notes.updateProject(parent.id, { archived: true }); archivedParent = true; } catch (_) { /* ignore */ }
    }

    const totals = { docs: 0, codeFiles: 0, codeBytes: 0, envProfiles: 0, lockedFiles: 0, secretBlocked: 0, duplicates: 0, envFailed: 0, docsFailed: 0 };
    const projects = [];
    const targets = children.slice(0, WORKSPACE_MAX_PROJECTS);
    for (let i = 0; i < targets.length; i += 1) {
      const child = targets[i];
      if (i > 0) await new Promise(resolve => setImmediate(resolve));
      try {
        const res = await scanSingle({
          rootPath: child.abs,
          name: child.name,
          mode: 'single',
          importEnv: input.importEnv,
          docLimit: input.docLimit,
          source: input.source || 'manual',
        });
        projects.push({ project: res.project, docs: res.docs, code: res.code, env: res.env });
        totals.docs += res.docs.imported;
        totals.codeFiles += res.code.files;
        totals.codeBytes += res.code.bytes;
        totals.envProfiles += res.env.profiles.length;
        totals.lockedFiles += res.env.locked ? res.env.skippedFiles : 0;
        totals.secretBlocked += res.docs.secretBlocked;
        totals.duplicates += res.docs.duplicate;
        totals.envFailed += res.env.failed || 0;
        totals.docsFailed += res.docs.failed || 0;
      } catch (e) {
        projects.push({ project: null, name: child.name, error: (e && e.code) || 'ERROR' });
      }
    }
    try { notes.audit.write({ action: 'scan-workspace' }); } catch (_) { /* ignore */ }

    return {
      workspace: true,
      mode: 'workspace',
      rootPath,
      archivedParent,
      projects,
      totals,
    };
  }

  /** 解锁后补扫全部已登记工程的环境变量（只读源码目录，值写入加密档案） */
  async function scanEnvAll() {
    const unlocked = typeof getVaultLockState === 'function' && getVaultLockState();
    if (!unlocked) throw fail('LOCKED');
    const projects = store().listProjects().filter(p => p && !p.archived && p.rootPath);
    const totals = { projects: projects.length, files: 0, environments: 0, profiles: 0, failed: 0 };
    for (let i = 0; i < projects.length; i += 1) {
      if (i > 0) await new Promise(resolve => setImmediate(resolve));
      const project = projects[i];
      let stat = null;
      try { stat = fs.statSync(project.rootPath); } catch (_) { continue; }
      if (!stat.isDirectory()) continue;
      const env = scanEnv(project, walk(project.rootPath), true);
      totals.files += env.files;
      totals.environments += env.environments.length;
      totals.profiles += env.profiles.length;
      totals.failed += env.failed;
    }
    try { store().audit.write({ action: 'scan-env' }); } catch (_) { /* ignore */ }
    return totals;
  }

  return { scanWorkspace, scanEnvAll };
}

module.exports = { createEngineeringScanner };
