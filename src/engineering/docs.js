/**
 * src/engineering/docs.js
 * 研发库·工程文档存储（不再写入记事本）
 *
 *  - 扫描得到的本地 Markdown 只登记引用（sourcePath），正文留在原文件；
 *  - 新建文档/外部文件导入写入研发库托管目录，按 DocRef 关联；
 *  - 托管目录：<userData>/engineering/projects/<id>/files
 *  - 正文仅在预览时按需读取，不进入记事本、不写审计。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SOURCES = ['manual', 'cli', 'trae-skill'];
const SECRET_PATTERNS = [
  /PRIVATE KEY/i,
  /SECRET\s*=/i,
  /TOKEN\s*=/i,
  /password\s*=/i,
  /passwd\s*=/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
];

function fail(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function normalizeSource(src) {
  const s = String(src || '').toLowerCase();
  return SOURCES.includes(s) ? s : 'manual';
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || '').trim(), 'utf8').digest('hex');
}

function contentHasSecret(text) {
  return SECRET_PATTERNS.some(re => re.test(text));
}

function extractTitle(text) {
  const line = String(text || '').split('\n')
    .map(s => s.trim().replace(/^#{1,6}\s*/, ''))
    .find(Boolean) || '工程文档';
  return line.slice(0, 80);
}

function safeFileName(title) {
  const name = String(title || 'doc')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return name || 'doc';
}

function createEngineeringDocs({ getStore, userDataPath } = {}) {
  function store() {
    const s = getStore ? getStore() : null;
    if (!s) throw fail('ENGINEERING_UNAVAILABLE');
    return s;
  }

  function docsDir(projectId) {
    return path.join(userDataPath, 'engineering', 'projects', projectId, 'files');
  }

  function projectOf(projectId) {
    const project = store().getProject(String(projectId || ''));
    if (!project) throw fail('PROJECT_NOT_FOUND');
    return project;
  }

  function writeAudit(projectId, entryId) {
    try { store().audit.write({ action: 'doc-create', projectId, entryId }); } catch (_) { /* 审计失败不阻断 */ }
  }

  /** 关联本地文件：只登记路径与元信息，正文留在原文件 */
  function linkDoc({ projectId, type, title, sourcePath, source } = {}) {
    const project = projectOf(projectId);
    const abs = path.resolve(String(sourcePath || ''));
    const root = path.resolve(project.rootPath || '');
    if (!root || (abs !== root && !abs.startsWith(root + path.sep))) throw fail('INVALID_SOURCE_PATH');
    let stat = null;
    try { stat = fs.statSync(abs); } catch (_) { throw fail('FILE_NOT_FOUND'); }
    if (!stat.isFile()) throw fail('FILE_NOT_FOUND');
    const docTitle = String(title || '').trim() || path.basename(abs, path.extname(abs));
    const docRef = store().addDoc(project.id, {
      noteId: '',
      docType: type || 'other',
      sourcePath: abs,
      relPath: path.relative(root, abs),
      title: docTitle,
      fileSize: stat.size,
      fileMtime: new Date(stat.mtimeMs).toISOString(),
      source: normalizeSource(source),
    });
    writeAudit(project.id, docRef.id);
    return { docRef, noteId: '', linked: true };
  }

  /**
   * 导入文档：
   *  - 有可用 sourcePath → 关联原文件；
   *  - 否则把正文写入研发库托管目录并关联。
   */
  function importDoc({ projectId, type, title, content, sourcePath, source } = {}) {
    if (sourcePath) {
      try {
        return linkDoc({ projectId, type, title, sourcePath, source });
      } catch (e) {
        if (e && e.code !== 'INVALID_SOURCE_PATH' && e.code !== 'FILE_NOT_FOUND') throw e;
      }
    }
    const text = content === undefined || content === null ? '' : String(content);
    if (contentHasSecret(text)) throw fail('SECRET_DETECTED');
    if (!text.trim()) throw fail('CONTENT_REQUIRED');

    const project = projectOf(projectId);
    const docTitle = String(title || '').trim() || extractTitle(text);
    const dir = docsDir(project.id);
    fs.mkdirSync(dir, { recursive: true });
    const fileName = Date.now().toString(36) + '-' + safeFileName(docTitle) + '.md';
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, text, { mode: 0o600 });

    const docRef = store().addDoc(project.id, {
      noteId: '',
      docType: type || 'other',
      sourcePath: file,
      relPath: path.relative(path.join(userDataPath, 'engineering', 'projects', project.id), file),
      title: docTitle,
      sourceHash: sha256(text),
      fileSize: Buffer.byteLength(text, 'utf8'),
      fileMtime: new Date().toISOString(),
      source: normalizeSource(source),
    });
    writeAudit(project.id, docRef.id);
    return { docRef, noteId: '', linked: false };
  }

  return { importDoc, linkDoc, docsDir };
}

module.exports = { createEngineeringDocs };
