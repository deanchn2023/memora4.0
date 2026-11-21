// ============================================================
// doclibStore.js - 文档库存储层（主进程，普通文档库）
//
// 与保密区（VaultStore）区分：
//  - 普通文档库「不复制文件本体」，只记录路径 + sha256 + 元数据
//  - 来源：① 指定本地文件夹扫描  ② 记事本笔记内附件
//  - 以 sha256 归一文档；同哈希多路径合并为一条，记录主路径
//  - 维护关联边：note→doc（attaches）、同笔记（same_note）、
//    紧密同目录（same_folder）；供 BFS 变更影响分析使用
//
// 不直接依赖 Electron：构造时传入 baseDir 与 attachmentsDir。
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEFAULT_CONFIG, buildPlan } = require('./classifier');
const linkHelper = require('./linkHelper');
const pathGuard = require('./pathGuard');

const TYPE_MAP = {
  document: ['pdf', 'doc', 'docx', 'txt', 'rtf', 'odt', 'pages', 'md'],
  spreadsheet: ['xls', 'xlsx', 'csv', 'numbers'],
  presentation: ['ppt', 'pptx', 'key'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'heic', 'bmp', 'tiff'],
  video: ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v', 'wmv', 'flv'],
  code: ['js', 'ts', 'py', 'java', 'go', 'html', 'css', 'json', 'xml', 'yaml', 'yml', 'sh', 'rb', 'c', 'cpp', 'h', 'rs', 'swift', 'kt'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'dmg'],
  audio: ['mp3', 'wav', 'aac', 'flac', 'm4a', 'ogg', 'opus'],
};

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', '__pycache__', '.Trash', 'Library',
  '.cache', '.vscode', 'dist', 'build', '.next', '.DS_Store', 'target',
]);

const MAX_DEPTH = 8;
const MAX_FILES_PER_ROOT = 20000;
const SAME_FOLDER_CLIQUE_MAX = 6; // 仅对成员 ≤6 的目录建同目录边

function classify(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  for (const [type, arr] of Object.entries(TYPE_MAP)) {
    if (arr.includes(e)) return type;
  }
  return 'other';
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', d => h.update(d));
    stream.on('end', () => resolve(h.digest('hex')));
  });
}

/** 归类路径段清洗：去分隔符/空白，禁止“..”，避免越出目标库根 */
function safeSegment(seg) {
  let s = String(seg == null ? '' : seg)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/g, '').trim();
  if (!s || s === '..') s = '_';
  return s;
}

/** 该名字是否已被占用（含符号链接本身，即使其指向已失效） */
function nameTaken(target) {
  try { fs.lstatSync(target); return true; } catch (e) { return false; }
}

/** 移动文件；跨卷（EXDEV）时退回复制 + 删除源 */
function moveFile(src, dst) {
  try {
    fs.renameSync(src, dst);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(src, dst);
    fs.unlinkSync(src);
  }
}

class DoclibStore {
  constructor(baseDir, attachmentsDir) {
    this.root = baseDir;
    this.attachmentsDir = attachmentsDir;
    this.indexPath = path.join(baseDir, 'index.json');
    this.data = this._empty();
  }

  _empty() {
    return {
      version: 1, lastScanned: null, roots: [], docs: [], edges: [],
      config: null, placements: [], auditBatches: [],
    };
  }

  /* ---------------- 加载 / 保存 ---------------- */

  ensure() {
    if (!fs.existsSync(this.root)) fs.mkdirSync(this.root, { recursive: true });
    try {
      if (fs.existsSync(this.indexPath)) {
        this.data = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
        this.data.roots ||= []; this.data.docs ||= []; this.data.edges ||= [];
        this.data.placements ||= [];
        this.data.auditBatches ||= [];
      } else {
        this.data = this._empty();
      }
    } catch (e) {
      console.error('[Doclib] load error:', e);
      this.data = this._empty();
    }
    if (!this.data.config) this.data.config = this._defaultConfig();
    return this;
  }

  _save() {
    fs.writeFileSync(this.indexPath, JSON.stringify(this.data, null, 2));
  }

  /* ---------------- 归档配置 ---------------- */

  _defaultConfig() {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }

  getConfig() { return this.data.config; }

  updateConfig(patch = {}) {
    this.data.config = Object.assign({}, this.data.config, patch);
    this._save();
    return this.data.config;
  }

  resetConfig() {
    this.data.config = this._defaultConfig();
    this._save();
    return this.data.config;
  }

  /* ---------------- NP2: 授权根 / 越权防护 ---------------- */

  /** 归一化路径：存在取 realpath，否则取 resolve（统一斜杠/大小写比较基础） */
  _normalizeAbs(p) {
    const r = path.resolve(String(p || ''));
    try { return fs.realpathSync(r); } catch (e) { return r; }
  }

  /** 当前生效的授权根（realpath 去重；libraryRoot 始终自动纳入） */
  getAuthorizedRoots() {
    const cfg = this.data.config || {};
    const raw = Array.isArray(cfg.authorizedRoots) ? cfg.authorizedRoots.slice() : [];
    if (cfg.libraryRoot) raw.push(cfg.libraryRoot);
    const out = [];
    const seen = new Set();
    for (const r of raw) {
      if (!r) continue;
      const n = this._normalizeAbs(r);
      if (seen.has(n)) continue;
      seen.add(n); out.push(n);
    }
    return out;
  }

  /** 新增授权根（返回 {added}；重复返回 false） */
  addAuthorizedRoot(dir) {
    const n = this._normalizeAbs(dir);
    const list = Array.isArray(this.data.config.authorizedRoots)
      ? this.data.config.authorizedRoots : [];
    const all = new Set(this.getAuthorizedRoots());
    if (all.has(n)) return { added: false, reason: 'DUP_ROOT', roots: this.getAuthorizedRoots() };
    list.push(n);
    this.updateConfig({ authorizedRoots: list });
    return { added: true, roots: this.getAuthorizedRoots() };
  }

  /** 移除一条“显式”授权根（libraryRoot 派生项不可移除，始终自动纳入） */
  removeAuthorizedRoot(dir) {
    const n = this._normalizeAbs(dir);
    let list = Array.isArray(this.data.config.authorizedRoots)
      ? this.data.config.authorizedRoots : [];
    list = list.filter(r => this._normalizeAbs(r) !== n);
    this.updateConfig({ authorizedRoots: list });
    return { removed: true, roots: this.getAuthorizedRoots() };
  }

  /** 判定 absPath 是否位于任一授权根内（相等或为其子路径） */
  withinAuthorized(absPath) {
    const roots = this.getAuthorizedRoots();
    if (!roots.length) {
      // 未配置任何根（libraryRoot 也为空）时不做拦截，避免锁死功能
      return true;
    }
    const t = this._normalizeAbs(absPath);
    return roots.some(r => t === r || t.startsWith(r + path.sep));
  }

  /** 越权守卫：不在授权根内即抛 OUTSIDE_AUTHORIZED */
  assertWithinAuthorized(absPath) {
    if (this.withinAuthorized(absPath)) return true;
    const e = new Error('OUTSIDE_AUTHORIZED: ' + absPath);
    e.code = 'OUTSIDE_AUTHORIZED';
    console.warn('[Doclib]', e.message);
    throw e;
  }

  /** 构造带 code 的错误（IPC 层会透出 e.code） */
  _err(code) {
    const e = new Error(code);
    e.code = code;
    return e;
  }

  listPlacements() { return this.data.placements.slice(); }

  /** 目标库顶层客户目录（已整理库的客户名） */
  discoverCustomers() {
    const root = this.data.config?.libraryRoot;
    if (!root || !fs.existsSync(root)) return [];
    try {
      return fs.readdirSync(root, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('.'))
        .map(d => ({ name: d.name }));
    } catch (e) { return []; }
  }

  /** 公开目录遍历（供归档计划选择任意散乱源文件夹，不必先加为索引根） */
  walkDir(srcPath) {
    const resolved = path.resolve(srcPath);
    if (!fs.existsSync(resolved)) return [];
    return this._walk(resolved).map(f => ({ ...f, fullPath: f.fullPath }));
  }

  /**
   * 归档源“受保护遍历”（仅扫描所选文件夹的直属文件）：
   *   - 源根危险（系统/程序/主目录本体等）→ 直接抛错，不产生任何候选。
   *   - 子文件夹不递归、不产生候选，仅记录到 skippedDirs（避免误整理工程代码/依赖目录）。
   *   - 直属文件中命中代码/不确定规则的仍剔除并记录到 pruned。
   * 返回 { files, pruned, skippedDirs, sourceReal }
   */
  walkSourceGuarded(srcPath) {
    const cfg = this.data.config;
    const inspection = pathGuard.inspectSource(srcPath);
    if (!inspection.ok) {
      const e = new Error('BLOCKED_SOURCE:' + inspection.reason);
      e.code = 'BLOCKED_SOURCE'; e.detail = inspection.reason;
      console.warn('[Doclib]', e.message);
      throw e;
    }
    const rootReal = inspection.root;
    const pruned = [];
    const skippedDirs = [];

    // 单层遍历：只看源根直属文件；不进入任何子文件夹
    const collectTopLevel = (dir, budget) => {
      if (budget <= 0) return { collected: [], ambiguous: [] };
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
      catch (e) { return { collected: [], ambiguous: [] }; }

      // 本层是否含代码工程根标记（含隐藏 .git；隐藏条目不输出但参与判定）
      const marked = pathGuard.dirHasCodeRootMarker(entries.map(e => e.name));

      const ownCode = [];
      const ownDoc = [];
      const ownAmbiguous = [];
      let ownCodeN = 0, ownTotal = 0;

      for (const ent of entries) {
        if (budget <= 0) break;
        if (ent.name.startsWith('..')) continue;
        const full = path.join(dir, ent.name);
        const rel = ent.name;
        const hidden = ent.name.startsWith('.') || ent.name.startsWith('~$');

        if (ent.isDirectory()) {
          // 只整理所选文件夹的直属文件：子文件夹（含其全部文件）一律不递归、不产生候选，
          // 避免把工程代码、依赖目录等当成散乱资料误整理
          skippedDirs.push({ path: full, name: ent.name, rel });
          continue;
        } else if (ent.isFile()) {
          // 隐藏文件：不产生单独条目（随文件夹一起整理，见 applyPlan）
          if (hidden) continue;
          let stat;
          try { stat = fs.statSync(full); } catch (e) { continue; }
          if (stat.size === 0) continue;
          ownTotal++;
          budget--;
          const rec = {
            fullPath: full, name: ent.name,
            ext: pathGuard.fileExt(ent.name),
            size: stat.size, mtime: stat.mtime.toISOString(), rel,
          };
          if (pathGuard.isCodeFileName(ent.name)) {
            ownCodeN++; ownCode.push(rec);
          } else if (pathGuard.isAmbiguousName(ent.name)) {
            ownAmbiguous.push(rec);
          } else {
            ownDoc.push(rec);
          }
        }
      }

      // 判定源根是否代码文件夹根：仅依据本层工程标记或本层直接文件占比
      // （≥3 个直接文件且代码占比≥0.5）
      const ratio = ownTotal ? ownCodeN / ownTotal : 0;
      const isCodeRoot = marked || (ownTotal >= 3 && ratio >= 0.5);
      if (isCodeRoot) {
        pruned.push({ path: dir, name: path.basename(dir) || dir, rel: '',
                      reason: 'CODE_PROJECT_ROOT' });
        // 整目录剪枝：丢弃本层候选及待判定项
        return { collected: [], ambiguous: [] };
      }

      // 非代码根：单个代码文件剔除（不整理）；其余（含待 LLM 判定）提交
      for (const rec of ownCode) {
        pruned.push({ path: rec.fullPath, name: rec.name, rel: rec.rel, reason: 'CODE_FILE' });
      }
      return {
        collected: [...ownDoc, ...ownAmbiguous],
        ambiguous: [...ownAmbiguous],
      };
    };

    const top = collectTopLevel(rootReal, MAX_FILES_PER_ROOT);
    return { files: top.collected, pruned, skippedDirs, ambiguous: top.ambiguous, sourceReal: rootReal };
  }

  /* ---------------- 扫描根管理 ---------------- */

  listRoots() { return this.data.roots.slice(); }

  addRoot(dirPath) {
    const resolved = path.resolve(dirPath);
    if (this.data.roots.some(r => r.path === resolved)) {
      return { added: false, reason: 'DUP_ROOT' };
    }
    const root = { key: 'root-' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
                   path: resolved, name: path.basename(resolved) || resolved };
    this.data.roots.push(root);
    this._save();
    return { added: true, root };
  }

  removeRoot(key) {
    const root = this.data.roots.find(r => r.key === key);
    if (!root) return false;
    this.data.roots = this.data.roots.filter(r => r.key !== key);
    // 移除该根的扫描路径
    for (const doc of this.data.docs) {
      doc.paths = doc.paths.filter(p => !(p.source?.kind === 'scan' && p.source.rootKey === key));
    }
    this._pruneEmptyDocs();
    this._save();
    return true;
  }

  /* ---------------- 文档查询 ---------------- */

  getDoc(id) { return this.data.docs.find(d => d.id === id) || null; }

  /** 扁平文档列表（供渲染层自行分组）；search 命中 名称/路径/哈希前缀 */
  listDocs(search = '') {
    const q = String(search || '').trim().toLowerCase();
    return this.data.docs
      .map(d => this._view(d))
      .filter(d => {
        if (!q) return true;
        if (d.hash.startsWith(q)) return true;
        if (d.name.toLowerCase().includes(q)) return true;
        return d.paths.some(p => p.path.toLowerCase().includes(q));
      })
      .sort((a, b) => {
        if (a.missing !== b.missing) return a.missing ? 1 : -1;
        return (b.mtime || '').localeCompare(a.mtime || '');
      });
  }

  _view(d) {
    const notes = d.paths
      .filter(p => p.source?.kind === 'note')
      .map(p => ({ noteId: p.source.noteId, attachmentId: p.source.attachmentId }));
    return {
      id: d.id, hash: d.hash, name: d.name, type: d.type, size: d.size,
      mtime: d.mtime, missing: d.missing, secured: !!d.secured,
      primaryPath: d.primaryPath,
      paths: d.paths.map(p => ({ path: p.path, source: p.source, present: fs.existsSync(p.path) })),
      noteRefs: notes, noteCount: notes.length, pathCount: d.paths.length,
    };
  }

  stats() {
    const docs = this.data.docs;
    return {
      rootCount: this.data.roots.length,
      docCount: docs.length,
      pathCount: docs.reduce((n, d) => n + d.paths.length, 0),
      missingCount: docs.filter(d => d.missing).length,
      securedCount: docs.filter(d => d.secured).length,
      lastScanned: this.data.lastScanned,
      edgeCount: this.data.edges.length,
    };
  }

  getEdges() { return this.data.edges.slice(); }

  /* ============================================================
     扫描：本地根文件夹 + 笔记附件
     ============================================================ */

  async scan(notes = []) {
    // 保留既有路径引用（含已丢失路径），仅按当前磁盘实况 upsert 存在的文件；
    // 已删除文件作为「丢失」记录保留，便于排查，可由用户手动移除引用。
    let scannedFiles = 0;
    for (const root of this.data.roots) {
      if (!fs.existsSync(root.path)) continue;
      const files = this._walk(root.path);
      for (const f of files) {
        scannedFiles++;
        let hash;
        try { hash = await hashFile(f.fullPath); } catch (e) { continue; }
        this._upsertPath({
          hash, name: f.name, size: f.size, mtime: f.mtime, type: classify(f.ext),
          path: f.fullPath, source: { kind: 'scan', rootKey: root.key, rootName: root.name, rel: f.rel }
        });
      }
    }

    // 笔记附件：存在则 upsert；已删除附件引用保留为丢失
    let noteFiles = 0;
    for (const note of notes) {
      if (!note?.id || !Array.isArray(note.attachments)) continue;
      for (const att of note.attachments) {
        const found = this._attachmentDiskPath(att);
        if (!found) continue;
        let hash;
        try { hash = await hashFile(found); } catch (e) { continue; }
        noteFiles++;
        this._upsertPath({
          hash, name: att.name || path.basename(found),
          size: att.size || 0, mtime: '', type: classify(att.ext || path.extname(found)),
          path: found,
          source: { kind: 'note', noteId: note.id, noteTitle: note.title || '',
                    attachmentId: att.id, attachmentName: att.name || '' }
        });
      }
    }

    // 整理：主路径 / missing / 关联边
    for (const doc of this.data.docs) this._refreshDocState(doc);
    this._rebuildEdges();

    this.data.lastScanned = new Date().toISOString();
    this._save();
    return { scannedFiles, noteFiles, stats: this.stats() };
  }

  /** 目录递归遍历 */
  _walk(rootPath) {
    const out = [];
    const recurse = (dir, depth, relPrefix, budget) => {
      if (depth > MAX_DEPTH || budget <= 0) return budget;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return budget; }
      for (const ent of entries) {
        if (budget <= 0) break;
        if (ent.name.startsWith('.') || IGNORE_DIRS.has(ent.name) || ent.name.startsWith('~$')) continue;
        const full = path.join(dir, ent.name);
        const rel = relPrefix ? relPrefix + '/' + ent.name : ent.name;
        if (ent.isDirectory()) {
          budget = recurse(full, depth + 1, rel, budget);
        } else if (ent.isFile()) {
          let stat;
          try { stat = fs.statSync(full); } catch (e) { continue; }
          if (stat.size === 0) continue;
          out.push({
            fullPath: full, name: ent.name,
            ext: path.extname(ent.name).replace(/^\./, ''),
            size: stat.size,
            mtime: stat.mtime.toISOString(), rel,
          });
          budget--;
        }
      }
      return budget;
    };
    recurse(rootPath, 0, '', MAX_FILES_PER_ROOT);
    return out;
  }

  _attachmentDiskPath(att) {
    if (!att?.id) return null;
    const dir = path.join(this.attachmentsDir, att.id);
    if (!fs.existsSync(dir)) return null;
    // 优先 meta.savedName
    try {
      const metaPath = path.join(dir, 'meta.json');
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const cand = path.join(dir, meta.savedName || meta.name || '');
        if (fs.existsSync(cand)) return cand;
      }
    } catch (e) { /* fall through */ }
    // 兜底：用附件名
    if (att.name) {
      const cand = path.join(dir, att.name);
      if (fs.existsSync(cand)) return cand;
    }
    return null;
  }

  /* ---------------- 哈希归一 + 多路径 ---------------- */

  _upsertPath(entry) {
    const id = 'd_' + entry.hash;
    let doc = this.data.docs.find(d => d.id === id);
    if (!doc) {
      doc = {
        id, hash: entry.hash, name: entry.name, type: entry.type,
        size: entry.size, mtime: entry.mtime, missing: false, secured: false,
        primaryPath: entry.path, paths: [],
      };
      this.data.docs.push(doc);
    }
    if (!doc.paths.some(p => p.path === entry.path)) {
      doc.paths.push({ path: entry.path, source: entry.source });
    }
    return doc;
  }

  _pruneEmptyDocs() {
    this.data.docs = this.data.docs.filter(d => d.paths.length > 0);
  }

  /** 刷新主路径 / missing / 名称元数据（按当前有效路径） */
  _refreshDocState(doc) {
    const valid = doc.paths.filter(p => fs.existsSync(p.path));
    doc.missing = valid.length === 0;

    // 优先保留仍有效的原主路径，否则取第一个有效，再否则保留首个路径
    if (valid.some(p => p.path === doc.primaryPath)) {
      /* keep */
    } else if (valid.length) {
      doc.primaryPath = valid[0].path;
    } else if (doc.paths.length) {
      doc.primaryPath = doc.paths[0].path;
    }

    // 以主路径对应元数据刷新展示字段
    const main = valid[0] || doc.paths[0];
    if (main) {
      const src = main.source;
      // 从扫描/笔记来源无法直接取 stat 时不强行覆盖
      if (src?.kind === 'scan') {
        doc.name = path.basename(main.path);
        try {
          const st = fs.statSync(main.path);
          doc.size = st.size; doc.mtime = st.mtime.toISOString();
          doc.type = classify(path.extname(main.path));
        } catch (e) {}
      } else if (src?.kind === 'note') {
        doc.name = src.attachmentName || path.basename(main.path);
      }
    }
  }

  /* ---------------- 删除单条路径 ---------------- */

  /** 删除一条路径引用；无剩余路径则文档移除。不删除磁盘本体。 */
  removePath(docId, filePath) {
    const doc = this.getDoc(docId);
    if (!doc) return false;
    doc.paths = doc.paths.filter(p => p.path !== filePath);
    if (!doc.paths.length) {
      this.data.docs = this.data.docs.filter(d => d.id !== docId);
    } else {
      this._refreshDocState(doc);
    }
    this._rebuildEdges();
    this._save();
    return true;
  }

  /* ---------------- 关联边 ---------------- */

  _rebuildEdges() {
    const edges = new Map();
    const put = (source, target, type, label = '') => {
      if (!source || !target || source === target) return;
      const a = source < target ? source : target;
      const b = source < target ? target : source;
      const key = type + '|' + a + '|' + b;
      edges.set(key, { id: key, source: a, target: b, type, label });
    };

    // note → doc
    for (const doc of this.data.docs) {
      const noteIds = new Set();
      for (const p of doc.paths) {
        if (p.source?.kind === 'note' && p.source.noteId) {
          noteIds.add(p.source.noteId);
          // 有向边：note → doc（用独立前缀避免被对称化）
          const key = 'attaches|' + p.source.noteId + '|' + doc.id;
          edges.set(key, { id: key, source: p.source.noteId, target: doc.id,
                           type: 'attaches', label: '' });
        }
      }
      noteIds.forEach(() => {});
    }

    // same_note：同一笔记下的多个附件互相关联
    const noteToDocs = new Map();
    for (const doc of this.data.docs) {
      for (const p of doc.paths) {
        if (p.source?.kind === 'note' && p.source.noteId) {
          if (!noteToDocs.has(p.source.noteId)) noteToDocs.set(p.source.noteId, []);
          noteToDocs.get(p.source.noteId).push(doc.id);
        }
      }
    }
    for (const ids of noteToDocs.values()) {
      const uniq = [...new Set(ids)];
      for (let i = 0; i < uniq.length; i++)
        for (let j = i + 1; j < uniq.length; j++)
          put(uniq[i], uniq[j], 'same_note');
    }

    // same_folder：紧密同目录（成员 ≤6）
    const folderToDocs = new Map();
    for (const doc of this.data.docs) {
      for (const p of doc.paths) {
        if (p.source?.kind !== 'scan') continue;
        const dir = path.dirname(p.path);
        if (!folderToDocs.has(dir)) folderToDocs.set(dir, new Set());
        folderToDocs.get(dir).add(doc.id);
      }
    }
    for (const ids of folderToDocs.values()) {
      if (ids.size > SAME_FOLDER_CLIQUE_MAX || ids.size < 2) continue;
      const arr = [...ids];
      for (let i = 0; i < arr.length; i++)
        for (let j = i + 1; j < arr.length; j++)
          put(arr[i], arr[j], 'same_folder');
    }

    this.data.edges = [...edges.values()];
  }

  /* ---------------- BFS 变更影响（Task 13 基础） ---------------- */

  /** 从某文档沿关联边 BFS，返回分级下游；levels[0] 为起点 */
  bfsImpact(docId, maxDepth = 3) {
    if (!this.getDoc(docId)) return { start: docId, levels: [] };
    const levels = [[docId]];
    const seen = new Set([docId]);
    let frontier = [docId];
    for (let d = 0; d < maxDepth; d++) {
      const next = new Set();
      for (const cur of frontier) {
        for (const e of this.data.edges) {
          let other = null;
          if (e.source === cur) other = e.target;
          else if (e.target === cur) other = e.source;
          if (other && !seen.has(other)) { seen.add(other); next.add(other); }
        }
      }
      if (!next.size) break;
      levels.push([...next]);
      frontier = [...next];
    }
    return { start: docId, levels };
  }

  /* ============================================================
     主动归档：构建计划 / 执行计划（移动一次 + symlink 多分类）
     ============================================================ */

  /** 对任意散乱源文件夹生成归档计划（计算 hash；不落盘） */
  async buildPlanForSource(srcPath, codeVerdictFn = null) {
    const cfg = this.data.config;
    if (!cfg?.libraryRoot) { const e = new Error('NO_LIBRARY_ROOT'); e.code = 'NO_LIBRARY_ROOT'; throw e; }

    // ① 安全第一：源根危险直接拒绝；遍历时剪枝系统/代码/程序/拦截目录
    const guarded = this.walkSourceGuarded(srcPath);

    // ② 名称无法确定是否代码的文件（ambiguous）→ 批量交给大模型判断；
    //    判为代码或模型不确定 / LLM 不可用 → 直接跳过（不整理）
    let files = guarded.files;
    let codeVerdict = { total: 0, judged: 0, code: 0, uncertain: 0 };
    if (guarded.ambiguous && guarded.ambiguous.length) {
      const ambs = guarded.ambiguous;
      codeVerdict.total = ambs.length;
      let verdicts = null;
      if (typeof codeVerdictFn === 'function') {
        try {
          verdicts = await codeVerdictFn(ambs.map(a => ({ rel: a.rel, name: a.name, ext: a.ext })));
        } catch (e) { verdicts = null; }
      }
      const drop = new Set();
      ambs.forEach((a, i) => {
        const v = verdicts && verdicts[i];
        if (v === 'code') { codeVerdict.code++; codeVerdict.judged++; drop.add(a.fullPath); }
        else if (v === 'doc') { codeVerdict.judged++; }
        else { codeVerdict.uncertain++; drop.add(a.fullPath); } // 不确定→跳过
      });
      if (drop.size) {
        for (const a of ambs) {
          if (drop.has(a.fullPath)) {
            guarded.pruned.push({ path: a.fullPath, name: a.name, rel: a.rel, reason: 'CODE_UNCERTAIN' });
          }
        }
        files = files.filter(f => !drop.has(f.fullPath));
      }
    }

    for (const f of files) {
      try { f.hash = await hashFile(f.fullPath); } catch (e) { f.hash = ''; }
    }

    // ③ 先扫描目标库已有分类（客户目录），作为归类与“是否新建分类”的依据
    const customers = this.discoverCustomers();
    const existingCategories = this.listExistingCategories();
    const docs = this.data.docs.map(d => this._view(d));

    const plan = buildPlan(files, customers, docs);

    // ④ 不可见名知意文件聚集的目录 → 按文件夹整体处理（folderMode）
    this._applyFolderMode(plan, guarded.sourceReal, cfg);

    // 附带给 UI 的安全/分类元信息
    plan.guard = {
      source: guarded.sourceReal,
      pruned: guarded.pruned,
      prunedCount: guarded.pruned.length,
      // 仅整理所选文件夹直属文件，子文件夹数量用于 UI 提示
      skippedDirsCount: (guarded.skippedDirs || []).length,
      existingCategories,
      codeVerdict,
    };
    return plan;
  }

  /** 目标库（libraryRoot）下已有的一二级分类目录，供判断是否需要新建分类 */
  listExistingCategories() {
    const root = this.data.config?.libraryRoot;
    if (!root || !fs.existsSync(root)) return [];
    const out = [];
    let top;
    try { top = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return []; }
    for (const a of top) {
      if (!a.isDirectory() || a.name.startsWith('.') || a.name.startsWith('~$')) continue;
      const sub = { name: a.name, children: [] };
      const subDir = path.join(root, a.name);
      try {
        for (const b of fs.readdirSync(subDir, { withFileTypes: true })) {
          if (b.isDirectory() && !b.name.startsWith('.') && !b.name.startsWith('~$')) {
            sub.children.push(b.name);
          }
        }
      } catch (e) {}
      out.push(sub);
    }
    return out;
  }

  /**
   * 文件夹模式：某目录下“不可见名知意”（分类器给 unmatched / low 置信度）
   * 文件数超过阈值时，把这些条目收拢为“按文件夹整体处理”一条建议，
   * 避免逐个乱挪。仅打标记 + 调整建议，不做任何物理操作。
   */
  _applyFolderMode(plan, sourceReal, cfg) {
    const threshold = Number(cfg.folderModeThreshold) || 12;
    const groups = new Map();
    const items = plan.items || [];
    for (const it of items) {
      const low = it.primary?.axis === 'unmatched' || it.primary?.confidence === 'low';
      if (!low || !it.source) continue;
      const rel = path.relative(sourceReal, it.source);
      const dirRel = path.dirname(rel);
      const key = dirRel === '.' ? '' : dirRel;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
    plan.folderGroups = [];
    for (const [dirRel, list] of groups) {
      if (list.length < threshold) continue;
      const folderAbs = dirRel ? path.join(sourceReal, dirRel) : sourceReal;
      const folderName = path.basename(folderAbs);
      // 统一把该组建议改为“按文件夹归入待分类/同名文件夹”，默认不勾选
      for (const it of list) {
        it.folderGroup = folderAbs;
        it.primary = {
          axis: 'folder',
          segments: [DEFAULT_CONFIG.taxonomy.solutionRoot, folderName || '待分类'],
          confidence: 'low', reasons: ['folder-mode'],
        };
        it.selected = false;
      }
      plan.folderGroups.push({ folder: folderAbs, name: folderName, count: list.length });
    }
  }


  /** 在目标库下解析一条归类为绝对文件路径，存在重名则追加序号 */
  _resolveTarget(segments, base) {
    const cfg = this.data.config;
    const parts = segments.map(safeSegment);
    const dir = path.join(cfg.libraryRoot, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    let candidate = path.join(dir, base);
    if (!nameTaken(candidate)) return candidate;
    const ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    for (let i = 1; i < 1000; i++) {
      candidate = path.join(dir, stem + '-' + i + ext);
      if (!nameTaken(candidate)) return candidate;
    }
    return candidate;
  }

  /** 执行用户已确认的计划；仅处理 selected 的条目 */
  applyPlan(items = [], opts = {}) {
    const cfg = this.data.config;
    if (!cfg?.libraryRoot) { const e = new Error('NO_LIBRARY_ROOT'); e.code = 'NO_LIBRARY_ROOT'; throw e; }
    const sourceAction = opts.sourceAction || cfg.sourceAction;

    let moved = 0, linksCreated = 0, skipped = 0;
    const done = [];
    const batchId = 'ab_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    const ops = [];
    const linkOp = (linkPath, target, hash, name) =>
      ({ type: 'link', linkPath, target, hash, name });
    // 源目录 → 目标目录（物理移动）；用于隐藏文件随文件夹镜像
    const dirMoves = new Map();
    let hiddenMoved = 0;

    for (const item of items) {
      if (!item.selected) { skipped++; continue; }
      const base = path.basename(item.source || item.name);

      if (item.status === 'link-only') {
        // 库内已有同一文件：锚定现有主文件，仅补 symlink（不动本体）
        const anchor = item.existingPrimary && fs.existsSync(item.existingPrimary)
          ? item.existingPrimary : item.source;
        const anchorBase = path.basename(anchor);
        const linkPaths = [];
        const pAbs = this._resolveTarget(item.primary.segments, anchorBase);
        if (!nameTaken(pAbs)) {
          const r = linkHelper.makeLink(anchor, pAbs);
          if (r.linkPath) { linkPaths.push(r.linkPath); linksCreated++; }
        }
        for (const l of item.links) {
          const lAbs = this._resolveTarget(l.segments, anchorBase);
          if (!nameTaken(lAbs)) {
            const r = linkHelper.makeLink(anchor, lAbs);
            if (r.linkPath) { linkPaths.push(r.linkPath); linksCreated++; }
          }
        }
        this._taxonomyUpsert(item, anchor, [{ abs: anchor, via: 'anchor' }],
          linkPaths.map(abs => ({ abs, via: 'symlink' })));
        for (const lp of linkPaths) ops.push(linkOp(lp, anchor, item.hash, item.name));
        done.push({ name: item.name, kind: 'link-only', links: linkPaths });
        continue;
      }

      // move / unmatched(被勾选则移入待分类)
      if (!item.source || !fs.existsSync(item.source)) { skipped++; continue; }
      // 防御纵深：最终确认源是安全普通文件（系统/程序目录文件绝不移动）
      const sf = pathGuard.isSafeCandidateFile(item.source);
      if (!sf.safe) {
        console.warn('[Doclib] applyPlan rejected unsafe source:', item.source, sf.reason);
        skipped++; continue;
      }
      const primaryAbs = this._resolveTarget(item.primary.segments, base);
      this.assertWithinAuthorized(primaryAbs);

      let movedEntity = false;
      if (sourceAction === 'link-keep') {
        const r = linkHelper.makeLink(item.source, primaryAbs); // 主位也只是链接，保留原件
        if (r && r.linkPath) ops.push(linkOp(r.linkPath, item.source, item.hash, item.name));
      } else {
        moveFile(item.source, primaryAbs);       // 物理移动一次
        moved++; movedEntity = true;
        // 记录 源目录 → 目标目录，供“隐藏文件随文件夹整理”镜像
        const sd = path.dirname(item.source), td = path.dirname(primaryAbs);
        if (!dirMoves.has(sd)) dirMoves.set(sd, new Set());
        dirMoves.get(sd).add(td);
      }

      // 移除源文件的旧扫描路径（移动后已不存在）
      this._removePathRefIfExists(item.hash, item.source);

      const linkPaths = [];
      for (const l of item.links) {
        const lAbs = this._resolveTarget(l.segments, base);
        if (!nameTaken(lAbs)) {
          const r = linkHelper.makeLink(primaryAbs, lAbs);
          if (r.linkPath) { linkPaths.push(r.linkPath); linksCreated++; }
        }
      }
      for (const lp of linkPaths) {
        ops.push(linkOp(lp, primaryAbs, item.hash, item.name));
      }
      if (movedEntity) {
        ops.push({ type: 'move', from: item.source, to: primaryAbs,
                   hash: item.hash, name: item.name, links: linkPaths.slice() });
      }

      this._taxonomyUpsert(item, primaryAbs, [{ abs: primaryAbs, via: 'primary' }],
        linkPaths.map(abs => ({ abs, via: 'symlink' })));

      this.data.placements.push({
        at: new Date().toISOString(),
        hash: item.hash, name: item.name,
        source: item.source,
        primary: { target: primaryAbs, action: cfg.sourceAction === 'link-keep' ? 'symlink' : 'move' },
        links: linkPaths.map(abs => ({ target: abs, kind: 'symlink' })),
      });
      done.push({ name: item.name, kind: 'move', primary: primaryAbs, links: linkPaths });
    }

    // 隐藏文件随文件夹整理：当某源目录整体（唯一地）归入一个目标目录时，
    // 把其中隐藏文件原样移动到同一目标目录，绝不单独整理隐藏文件。
    for (const [sd, tset] of dirMoves) {
      // 仅整理所选文件夹的直属文件：源根下的隐藏文件（.env/.gitignore/.DS_Store 等）保持原位，
      // 绝不随整理移动，避免破坏工程配置
      if (opts.sourceRoot && path.resolve(sd) === path.resolve(opts.sourceRoot)) continue;
      if (tset.size !== 1) continue; // 映射到多个目标：保守不动，避免重复
      const td = [...tset][0];
      let ents;
      try { ents = fs.readdirSync(sd, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of ents) {
        if (!(ent.name.startsWith('.') || ent.name.startsWith('~$'))) continue;
        const from = path.join(sd, ent.name);
        const to = path.join(td, ent.name);
        if (fs.existsSync(to)) continue;
        try {
          moveFile(from, to);
          ops.push({ type: 'hidden-move', from, to });
          hiddenMoved++;
        } catch (e) { /* 权限不足：保留原位 */ }
      }
    }

    for (const doc of this.data.docs) this._refreshDocState(doc);
    this._rebuildEdges();

    // 审计：本批操作全量留痕（可据此一键撤销 / 日后还原）
    if (ops.length) {
      const batch = {
        batchId, at: new Date().toISOString(),
        sourceAction: cfg.sourceAction, libraryRoot: cfg.libraryRoot,
        moved, linksCreated, skipped, hiddenMoved, undone: false, ops,
      };
      this.data.auditBatches.push(batch);
      if (this.data.auditBatches.length > 100) this.data.auditBatches.shift();
    }

    this._save();
    return { applied: done.length, moved, linksCreated, skipped, hiddenMoved, done, batchId };
  }

  /* ---------------- 审计查询 ---------------- */

  listAuditBatches() {
    return this.data.auditBatches.map(b => ({
      batchId: b.batchId, at: b.at, sourceAction: b.sourceAction,
      moved: b.moved, linksCreated: b.linksCreated, skipped: b.skipped,
      undone: b.undone, opCount: (b.ops || []).length,
    }));
  }

  getAuditBatch(batchId) {
    return this.data.auditBatches.find(b => b.batchId === batchId) || null;
  }

  /** 移除某 doc 中“精确路径且来源为 taxonomy”的引用（绝不误删 scan/note 引用） */
  _removeTaxonomyRef(hash, absPath) {
    const doc = this.data.docs.find(d => d.id === 'd_' + hash);
    if (!doc) return;
    doc.paths = doc.paths.filter(p =>
      !(p.path === absPath && p.source?.kind === 'taxonomy'));
  }

  /**
   * 一键撤销：逆向还原一个审计批次。
   *  - move：把实体从 to 搬回 from，并重指/重建其多视角链接；
   *  - link：删除当批创建的符号链接（绝不动真实文件）。
   * 全程安全校验：目标系统目录拒绝；from 已被占用报冲突不覆盖；
   * 非符号链接不删除。返回详细结果（无破坏即成功）。
   */
  undoBatch(batchId) {
    const batch = this.getAuditBatch(batchId);
    if (!batch) throw this._err('BATCH_NOT_FOUND');
    if (batch.undone) return { alreadyUndone: true, batchId };

    const moveOps = batch.ops.filter(o => o.type === 'move');
    const linkOps = batch.ops.filter(o => o.type === 'link');
    const linksOwnedByMoves = new Set();
    for (const m of moveOps) for (const l of (m.links || [])) linksOwnedByMoves.add(l);

    let entitiesRestored = 0;
    let linksRemoved = 0;
    const conflicts = [];
    const protectedFiles = [];
    const failed = [];

    // ① 先逆向 move（含其链接重指）
    for (const m of moveOps) {
      let toLst;
      try { toLst = fs.lstatSync(m.to); } catch (e) { failed.push({ op: 'move', to: m.to, reason: 'TO_MISSING' }); continue; }
      if (!toLst.isFile()) { failed.push({ op: 'move', to: m.to, reason: 'TO_NOT_FILE' }); continue; }

      // 目标原位置若位于危险目录 → 拒绝整批该操作
      const dgr = pathGuard.isDangerousRoot(m.from);
      if (dgr.dangerous) { failed.push({ op: 'move', from: m.from, reason: 'FROM_DANGEROUS' }); continue; }

      // from 已存在 → 绝不覆盖，报冲突
      if (fs.existsSync(m.from)) { conflicts.push({ name: m.name, from: m.from }); continue; }

      // 删除旧链接（仅符号链接）
      for (const lp of (m.links || [])) {
        try {
          if (fs.lstatSync(lp).isSymbolicLink()) { fs.unlinkSync(lp); linksRemoved++; }
        } catch (e) {}
      }

      // 实体搬回
      try {
        fs.mkdirSync(path.dirname(m.from), { recursive: true });
        moveFile(m.to, m.from);
        entitiesRestored++;
      } catch (e) { failed.push({ op: 'move', to: m.to, reason: 'MOVE_BACK_FAILED' }); continue; }

      // 在原多视角位置重建指向 from 的链接
      for (const lp of (m.links || [])) {
        try {
          if (!fs.existsSync(lp)) linkHelper.makeLink(m.from, lp);
        } catch (e) {}
      }

      // DB：删除 to / links 的 taxonomy 引用，恢复 from 的 scan 引用
      this._removeTaxonomyRef(m.hash, m.to);
      for (const lp of (m.links || [])) this._removeTaxonomyRef(m.hash, lp);
      try {
        this._upsertPath({
          hash: m.hash, name: m.name, type: classify(path.extname(m.name)),
          size: 0, mtime: '', path: m.from,
          source: { kind: 'scan', restored: true },
        });
      } catch (e) {}
    }

    // ② 再处理独立 link ops（跳过已被 move 处理的路径）
    for (const l of linkOps) {
      if (linksOwnedByMoves.has(l.linkPath)) continue;
      let lst;
      try { lst = fs.lstatSync(l.linkPath); } catch (e) { continue; }
      if (lst.isSymbolicLink()) {
        try {
          fs.unlinkSync(l.linkPath); linksRemoved++;
          this._removeTaxonomyRef(l.hash, l.linkPath);
        } catch (e) {}
      } else if (lst.isFile()) {
        // 该路径已变成真实文件（用户替换）：绝不删除
        protectedFiles.push(l.linkPath);
      }
    }

    // ③ 逆向 hidden-move：隐藏文件搬回原目录（from 缺失、to 存在时）
    for (const h of batch.ops.filter(o => o.type === 'hidden-move')) {
      try {
        if (!fs.existsSync(h.to) || fs.existsSync(h.from)) continue;
        fs.mkdirSync(path.dirname(h.from), { recursive: true });
        moveFile(h.to, h.from);
        entitiesRestored++;
      } catch (e) { failed.push({ op: 'hidden-move', to: h.to, reason: 'HIDDEN_BACK_FAILED' }); }
    }

    this._pruneEmptyDocs();
    for (const doc of this.data.docs) this._refreshDocState(doc);
    this._rebuildEdges();

    batch.undone = !(conflicts.length || failed.length) ? true : batch.undone;
    batch.undoResult = {
      entitiesRestored, linksRemoved, conflicts, protectedFiles, failed, at: new Date().toISOString(),
    };
    this._save();
    return batch.undoResult;
  }

  /**
   * 还原导出：当原始目录已不存在，或只想把本批涉及文件取出时，
   * 将每个唯一实体的“当前可读字节”复制到用户选定目录（用记录的原始文件名）。
   * 不删除、不移动任何源，纯复制；同名冲突自动加序号。
   */
  restoreBatch(batchId, toDir) {
    const batch = this.getAuditBatch(batchId);
    if (!batch) throw this._err('BATCH_NOT_FOUND');
    if (!toDir) throw this._err('NO_RESTORE_TARGET');
    fs.mkdirSync(toDir, { recursive: true });

    const seenHash = new Set();
    const items = [];
    let copied = 0;
    const missing = [];

    const locateCurrent = (m) => {
      if (m.type === 'move') {
        if (fs.existsSync(m.from) && this._isPhysicalFile(m.from)) return m.from;
        if (fs.existsSync(m.to) && this._isPhysicalFile(m.to)) return m.to;
      }
      return null;
    };

    for (const op of batch.ops) {
      if (op.type !== 'move') continue;
      if (seenHash.has(op.hash)) continue;
      seenHash.add(op.hash);
      const src = locateCurrent(op);
      if (!src) { missing.push(op.name); continue; }
      let outName = op.name;
      let outPath = path.join(toDir, outName);
      if (fs.existsSync(outPath)) {
        const ext = path.extname(outName); const stem = outName.slice(0, outName.length - ext.length);
        for (let i = 1; i < 1000 && fs.existsSync(outPath); i++) outPath = path.join(toDir, stem + '-' + i + ext);
        outName = path.basename(outPath);
      }
      fs.copyFileSync(src, outPath);
      copied++;
      items.push({ name: outName, source: src });
    }

    return { copied, missing, toDir, items };
  }

  /** 将归档产生的主路径 / symlink 路径写入归一文档 */
  _taxonomyUpsert(item, anchorAbs, primaries, links) {
    const push = (abs, via, axis) => {
      this._upsertPath({
        hash: item.hash, name: item.name, type: item.type, size: item.size, mtime: '',
        path: abs, source: { kind: 'taxonomy', axis, via, anchor: anchorAbs },
      });
    };
    primaries.forEach(p => push(p.abs, p.via, item.primary.axis));
    links.forEach((l, i) => push(l.abs, l.via, item.links[i]?.axis || 'link'));
  }

  _removePathRefIfExists(hash, fileAbs) {
    if (!hash) return;
    const doc = this.data.docs.find(d => d.id === 'd_' + hash);
    if (!doc) return;
    doc.paths = doc.paths.filter(p => p.path !== fileAbs);
  }

  /* ============================================================
     笔记 ↔ 本地原文件（零拷贝 fileRefs）
     每次保存时按 note 全量同步：先清旧引用，再按当前 refs 建链。
     ============================================================ */

  async syncNoteFileRefs(noteId, noteTitle, refs) {
    if (!noteId) return { linked: 0 };
    // 1) 清除该 note 上一次登记的零拷贝路径引用（不动复制型附件）
    for (const doc of this.data.docs) {
      doc.paths = doc.paths.filter(p =>
        !(p.source?.kind === 'note' && p.source.zeroCopy === true &&
          p.source.noteId === noteId));
    }
    this._pruneEmptyDocs();

    // 2) 按当前 refs 建链（文件仍在原位，绝不复制）
    let linked = 0;
    for (const ref of Array.isArray(refs) ? refs : []) {
      if (!ref?.path) continue;
      if (!fs.existsSync(ref.path)) continue;
      let st; try { st = fs.statSync(ref.path); } catch (e) { continue; }
      if (!st.isFile()) continue;
      let hash = ref.hash;
      if (!hash) { try { hash = await hashFile(ref.path); } catch (e) { continue; } }
      const name = ref.name || path.basename(ref.path);
      this._upsertPath({
        hash, name,
        size: ref.size || st.size, mtime: st.mtime.toISOString(),
        type: classify(path.extname(ref.path).replace(/^\./, '')),
        path: ref.path,
        source: {
          kind: 'note', noteId, noteTitle: noteTitle || '',
          zeroCopy: true, refName: name,
        },
      });
      linked++;
    }

    for (const doc of this.data.docs) this._refreshDocState(doc);
    this._rebuildEdges();
    this._save();
    return { linked };
  }

  /* ============================================================
     变更检测：hash/mtime diff + 反向定位引用笔记 / 关联
     ============================================================ */

  async detectChanges() {
    const changed = [];
    const checked = new Set();
    for (const doc of this.data.docs) {
      for (const p of doc.paths) {
        if (!fs.existsSync(p.path)) continue;
        let rp; try { rp = fs.realpathSync(p.path); } catch (e) { continue; }
        if (checked.has(rp)) continue;
        checked.add(rp);
        let st; try { st = fs.statSync(p.path); } catch (e) { continue; }
        if (st.size === doc.size && st.mtime.toISOString() === doc.mtime) continue;
        let h; try { h = await hashFile(p.path); } catch (e) { continue; }
        if (h === doc.hash) continue;
        // 同一 old→new 转换仅提醒一次（路径上记录已见 hash；再次变化才重新提醒）
        if (p.seenHash === h) continue;
        p.seenHash = h;
        changed.push({
          docId: doc.id, name: doc.name, path: p.path,
          oldHash: doc.hash, newHash: h, size: st.size,
          noteRefs: doc.paths
            .filter(q => q.source?.kind === 'note')
            .map(q => ({ noteId: q.source.noteId, noteTitle: q.source.noteTitle })),
          impact: this.bfsImpact(doc.id, 2),
        });
      }
    }
    if (changed.length) this._save();
    return { changed, changedCount: changed.length, checkedAt: new Date().toISOString() };
  }

  /* ============================================================
     查重：完全重复（同 hash 多物理副本）+ 近似重复（同名同大小）
     ============================================================ */

  findDuplicates() {
    const exact = [];
    for (const doc of this.data.docs) {
      const physical = new Map();
      for (const p of doc.paths) {
        let lst; try { lst = fs.lstatSync(p.path); } catch (e) { continue; }
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
        let rp; try { rp = fs.realpathSync(p.path); } catch (e) { continue; }
        if (!physical.has(rp)) physical.set(rp, p.path);
      }
      if (physical.size >= 2) {
        exact.push({ hash: doc.hash, name: doc.name, size: doc.size, copies: [...physical.values()] });
      }
    }

    const nearMap = new Map();
    for (const doc of this.data.docs) {
      const key = String(doc.name).toLowerCase() + '|' + doc.size;
      if (!nearMap.has(key)) nearMap.set(key, []);
      const pp = doc.primaryPath && fs.existsSync(doc.primaryPath) ? doc.primaryPath : null;
      nearMap.get(key).push({ docId: doc.id, hash: doc.hash, path: pp });
    }
    const near = [];
    for (const [key, arr] of nearMap) {
      const hashes = new Set(arr.map(a => a.hash));
      if (arr.length >= 2 && hashes.length >= 2) {
        near.push({ name: arr[0].path ? path.basename(arr[0].path) : key.split('|')[0],
                    size: Number(key.split('|')[1]) || 0, items: arr });
      }
    }
    return { exact, near, exactCount: exact.length, nearCount: near.length };
  }

  /* ============================================================
     NP3: 主路径切换（实体保持唯一，其余路径为可打开链接；可逆）
     ============================================================ */

  _isPhysicalFile(p) {
    try { const l = fs.lstatSync(p); return l.isFile(); } catch (e) { return false; }
  }

  _isLinkPath(p) {
    try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; }
  }

  setPrimary(docId, newPrimaryAbsRaw) {
    const doc = this.getDoc(docId);
    if (!doc) throw this._err('DOC_NOT_FOUND');
    const newPrimaryAbs = this._normalizeAbs(newPrimaryAbsRaw);
    this.assertWithinAuthorized(newPrimaryAbs);

    const samePath = p => this._normalizeAbs(p.path) === newPrimaryAbs;
    if (!doc.paths.some(samePath)) throw this._err('PATH_NOT_REFERENCED');
    if (doc.primaryPath && this._normalizeAbs(doc.primaryPath) === newPrimaryAbs) {
      return { docId, primaryPath: doc.primaryPath, changed: false };
    }

    let entityMovedFrom = null;

    if (!this._isPhysicalFile(newPrimaryAbs)) {
      // 目标槽位当前是链接（或缺失）：把唯一实体搬到这里
      const oldPrimary = doc.primaryPath;
      const entityPath = (oldPrimary && this._isPhysicalFile(oldPrimary))
        ? oldPrimary
        : doc.paths.map(p => p.path).find(pp => this._isPhysicalFile(pp));
      if (!entityPath) throw this._err('NO_PHYSICAL_ENTITY');
      this.assertWithinAuthorized(entityPath);
      if (this._isLinkPath(newPrimaryAbs)) fs.unlinkSync(newPrimaryAbs);
      fs.mkdirSync(path.dirname(newPrimaryAbs), { recursive: true });
      moveFile(entityPath, newPrimaryAbs);
      entityMovedFrom = entityPath;
    }

    const oldPrimary = doc.primaryPath;
    // 若实体是从旧主路径搬走，则在旧主路径补一条指向新主路径的链接
    if (entityMovedFrom && oldPrimary &&
        this._normalizeAbs(oldPrimary) !== newPrimaryAbs &&
        !fs.existsSync(oldPrimary)) {
      try { linkHelper.makeLink(newPrimaryAbs, oldPrimary); } catch (e) {}
    }

    // 其余链接路径：删除后重建，统一指向新主路径
    for (const p of doc.paths) {
      if (this._normalizeAbs(p.path) === newPrimaryAbs) continue;
      if (entityMovedFrom && oldPrimary &&
          this._normalizeAbs(p.path) === this._normalizeAbs(oldPrimary)) continue;
      if (this._isLinkPath(p.path)) {
        try { fs.unlinkSync(p.path); } catch (e) { continue; }
        try { linkHelper.makeLink(newPrimaryAbs, p.path); } catch (e) {}
      }
    }

    // 更新元数据：primaryPath 与各 taxonomy 路径 via
    doc.primaryPath = newPrimaryAbs;
    for (const p of doc.paths) {
      if (p.source && p.source.kind === 'taxonomy') {
        p.source.via = this._normalizeAbs(p.path) === newPrimaryAbs ? 'primary' : 'symlink';
        p.source.anchor = newPrimaryAbs;
      }
    }
    this._refreshDocState(doc);
    this._rebuildEdges();
    this._save();
    return { docId, primaryPath: newPrimaryAbs, changed: true };
  }

  /* ============================================================
     NP4: 冗余清理（仅同 hash；全部位于授权根；至少保留一个实体）
     ============================================================ */

  cleanupDuplicates(payload = {}) {
    const { hash } = payload;
    const keep = this._normalizeAbs(payload.keep);
    const removes = (Array.isArray(payload.remove) ? payload.remove : []).map(r => this._normalizeAbs(r));
    if (!removes.length) return { freedBytes: 0, replaced: 0, broken: [] };

    const doc = hash ? this.data.docs.find(d => d.hash === hash) : null;
    if (!doc) throw this._err('DOC_NOT_FOUND');

    [keep, ...removes].forEach(pp => this.assertWithinAuthorized(pp));
    if (!doc.paths.some(p => this._normalizeAbs(p.path) === keep)) throw this._err('KEEP_NOT_REFERENCED');
    if (!this._isPhysicalFile(keep)) throw this._err('KEEP_NOT_ENTITY');

    let freedBytes = 0;
    let replaced = 0;
    const broken = [];

    for (const rp of removes) {
      if (rp === keep) continue;
      if (!this._isPhysicalFile(rp)) continue;
      let size = 0;
      try { size = fs.statSync(rp).size; } catch (e) {}
      try { fs.unlinkSync(rp); } catch (e) { broken.push(rp); continue; }
      try {
        const r = linkHelper.makeLink(keep, rp);
        if (r && r.linkPath) replaced++; else broken.push(rp);
      } catch (e) { broken.push(rp); }
      freedBytes += size;
      const ref = doc.paths.find(p => this._normalizeAbs(p.path) === rp);
      if (ref && ref.source && ref.source.kind === 'taxonomy') {
        ref.source.via = 'symlink';
        ref.source.anchor = keep;
      }
    }

    this._refreshDocState(doc);
    this._rebuildEdges();
    this._save();
    return { freedBytes, replaced, broken };
  }

  /* ============================================================
     NP5: 断链检测 / 自愈（按 SHA-256 在授权根内重搜索）
     ============================================================ */

  /** 遍历授权根，建立 hash -> [physical paths] 索引（重操作，仅自愈时调用） */
  async buildHashIndex() {
    const index = new Map();
    const roots = this.getAuthorizedRoots();
    for (const root of roots) {
      if (!root || !fs.existsSync(root)) continue;
      let files = [];
      try { files = this._walk(root); } catch (e) { continue; }
      for (const f of files) {
        let h; try { h = await hashFile(f.fullPath); } catch (e) { continue; }
        if (!index.has(h)) index.set(h, []);
        index.get(h).push(f.fullPath);
      }
    }
    return index;
  }

  detectBrokenLinks() {
    const broken = [];
    for (const doc of this.data.docs) {
      for (const p of doc.paths) {
        if (!this._isLinkPath(p.path)) continue;
        if (!linkHelper.isBroken(p.path)) continue;
        broken.push({
          docId: doc.id, hash: doc.hash, name: doc.name, path: p.path,
        });
      }
    }
    return { broken, count: broken.length };
  }

  async healBroken() {
    const { broken } = this.detectBrokenLinks();
    if (!broken.length) return { healed: [], unresolved: [], healedCount: 0 };

    let index;
    try { index = await this.buildHashIndex(); } catch (e) { index = new Map(); }

    const healed = [];
    const unresolved = [];
    const byDoc = new Map();

    for (const b of broken) {
      const candidates = (index.get(b.hash) || []).filter(cp => {
        if (this._normalizeAbs(cp) === this._normalizeAbs(b.path)) return false;
        return this._isPhysicalFile(cp);
      });
      const candidate = candidates[0];
      if (!candidate) {
        const ref = this.data.docs.find(d => d.id === b.docId)?.paths
          .find(p => this._normalizeAbs(p.path) === this._normalizeAbs(b.path));
        if (ref && ref.source) ref.source.broken = 'unresolved';
        unresolved.push(b);
        continue;
      }
      try { fs.unlinkSync(b.path); } catch (e) { unresolved.push(b); continue; }
      try {
        const r = linkHelper.makeLink(candidate, b.path);
        if (!r || !r.linkPath) { unresolved.push(b); continue; }
      } catch (e) { unresolved.push(b); continue; }
      const doc = this.data.docs.find(d => d.id === b.docId);
      const ref = doc?.paths.find(p => this._normalizeAbs(p.path) === this._normalizeAbs(b.path));
      if (ref && ref.source) {
        ref.source.anchor = candidate;
        ref.source.via = ref.source.kind === 'taxonomy' ? 'symlink' : (ref.source.via || 'symlink');
        delete ref.source.broken;
      }
      healed.push({ ...b, target: candidate });
      if (doc && !byDoc.has(doc.id)) byDoc.set(doc.id, doc);
    }

    for (const doc of byDoc.values()) { this._refreshDocState(doc); }
    this._rebuildEdges();
    this._save();
    return { healed, unresolved, healedCount: healed.length };
  }

  markSecured(docId, flag = true) {
    const doc = this.getDoc(docId);
    if (!doc) return false;
    doc.secured = !!flag;
    this._save();
    return true;
  }
}

module.exports = { DoclibStore, classify };
