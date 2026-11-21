// ============================================================
// doclib-ipc.js - 文档库（普通文档库）IPC 收敛层（主进程）
//
// 所有 doclib:* IPC 统一在此注册；main.js 仅 require + register。
// 与保密区解耦；加入保密库时复用 vault-ipc 导出的同一 VaultStore。
// ============================================================
const { ipcMain, app, dialog, shell, BrowserWindow, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { DoclibStore } = require('./doclibStore');
const { resolveUrlTitle } = require('./urlTitle');
const vaultIPC = require('../vault/vault-ipc');
const { createSearchIndex } = require('./searchIndex');
const { createTextExtractor } = require('./textExtract');
const { createDedupe } = require('./dedupe');
const { registerSearch } = require('./doclib-ipc-search');
const { registerOrganize } = require('./doclib-ipc-organize');

let store = null;
let getNotebook = () => null;
let callAIFn = null;
let searchIndexer = null;
let searchExtractor = null;
let deduper = null;

function getStore() {
  if (!store) {
    const baseDir = path.join(app.getPath('userData'), 'doclib');
    const attachmentsDir = path.join(app.getPath('userData'), 'notebook', 'attachments');
    store = new DoclibStore(baseDir, attachmentsDir);
    store.ensure();
  }
  return store;
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e.code || e.message || 'ERROR', waitMs: e.waitMs || undefined };
    }
  });
}

/* ---- 系统剪贴板中的文件 / 文件夹绝对路径（粘贴本地项用） ---- */

/** file:// URL → 绝对路径（兼容 file:/// 与 file://localhost/） */
function fileUrlToPath(s) {
  let u = String(s || '').trim();
  if (!/^file:/i.test(u)) return u;
  u = u.replace(/^file:\/\//i, '');
  if (/^localhost\//i.test(u)) u = u.slice('localhost'.length);
  try { u = decodeURIComponent(u); } catch (e) {}
  return u;
}

/** 读取系统剪贴板里复制的文件/文件夹路径（macOS Finder / Windows Explorer） */
function readClipboardPaths() {
  const paths = [];
  const push = (p) => {
    const v = String(p || '').trim();
    if (v && !paths.includes(v)) paths.push(v);
  };

  if (process.platform === 'darwin') {
    let raw = '';
    try { raw = clipboard.readBuffer('NSFilenumsPboardType').toString('utf8'); } catch (e) {}
    if (!raw) { try { raw = clipboard.readBuffer('public.file-url').toString('utf8'); } catch (e) {} }
    raw.split(/\r?\n/).filter(s => /^file:/i.test(s.trim()))
      .forEach(s => push(fileUrlToPath(s)));
  } else if (process.platform === 'win32') {
    let raw = '';
    try { raw = clipboard.readBuffer('FileNameW').toString('utf16le'); } catch (e) {}
    raw.split(/\u0000+/).map(s => s.trim()).filter(Boolean).forEach(push);
  }
  return paths.filter(p => { try { return fs.existsSync(p); } catch (e) { return false; } });
}

/* 扩展名 → 播放 MIME（本地媒体读取用） */
const LOCAL_MEDIA_MIME = {
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
  aiff: 'audio/aiff', aif: 'audio/aiff', wma: 'audio/x-ms-wma'
};
function mimeOfPath(p) {
  const ext = (String(p || '').split('.').pop() || '').toLowerCase();
  return LOCAL_MEDIA_MIME[ext] || 'application/octet-stream';
}

function register(deps = {}) {
  getNotebook = deps.getNotebook || getNotebook;
  callAIFn = deps.callAI || null;

  /* ---- 状态 / 根 ---- */
  handle('doclib:status', () => ({
    stats: getStore().stats(), roots: getStore().listRoots()
  }));

  handle('doclib:add-root', async (payload = {}) => {
    let dirPath = payload.dirPath;
    if (!dirPath) {
      const result = await dialog.showOpenDialog({
        title: 'Choose folder to index',
        properties: ['openDirectory', 'createDirectories']
      });
      if (result.canceled || !result.filePaths.length) {
        return { added: false, reason: 'CANCELED' };
      }
      dirPath = result.filePaths[0];
    }
    return getStore().addRoot(dirPath);
  });

  handle('doclib:remove-root', ({ key } = {}) => getStore().removeRoot(key));

  /* ---- 归档配置 / 客户 ---- */
  handle('doclib:get-config', () => getStore().getConfig());

  handle('doclib:set-config', (patch = {}) => getStore().updateConfig(patch));

  handle('doclib:reset-config', () => getStore().resetConfig());

  handle('doclib:customers', () => getStore().discoverCustomers());

  // 通用原生目录选择（替代渲染层 prompt()）
  handle('doclib:choose-dir', async () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose a folder',
      properties: ['openDirectory', 'createDirectories'],
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true, path: '' };
    return { canceled: false, path: result.filePaths[0] };
  });

  /* ---- NP2: 授权根管理（增 / 删 / 列；libraryRoot 自动纳入） ---- */
  handle('doclib:authorized-roots', async (payload = {}) => {
    const action = payload.action || 'list';
    if (action === 'list') return { roots: getStore().getAuthorizedRoots() };
    if (action === 'add') {
      let dirPath = payload.dirPath;
      if (!dirPath) {
        const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
        const r = await dialog.showOpenDialog(win, {
          title: 'Choose authorized folder',
          properties: ['openDirectory', 'createDirectories'],
        });
        if (r.canceled || !r.filePaths.length)
          return { canceled: true, roots: getStore().getAuthorizedRoots() };
        dirPath = r.filePaths[0];
      }
      return getStore().addAuthorizedRoot(dirPath);
    }
    if (action === 'remove') return getStore().removeAuthorizedRoot(payload.dirPath);
    return { roots: getStore().getAuthorizedRoots() };
  });

  /* ---- 笔记元数据 AI 自动识别（客户 / 阶段 / 分类） ---- */
  handle('doclib:classify-note', async (payload = {}) => {
    if (!callAIFn) return { unavailable: true, reason: 'NO_LLM' };
    const title = String(payload.title || '').slice(0, 200);
    const text = String(payload.text || '').slice(0, 6000);
    if (!title && !text) return { unavailable: false, empty: true };

    // 已知客户 / 阶段（文档库动态挖掘），作为候选约束，允许模型自由补全
    let customers = [];
    try { customers = (getStore().discoverCustomers() || []).map(c => c.name || c); } catch (e) {}
    let stages = [];
    try {
      const tax = getStore().getConfig().taxonomy || {};
      stages = [...new Set([...(tax.projectStages || []), ...(tax.productStages || [])])];
    } catch (e) {}

    const customerList = customers.length ? customers.join('、') : '（暂无，需自行判断）';
    const stageList = stages.length ? stages.join('、') : '售前、售中、售后';

    const systemContent =
`你是一名严谨的 B2B 客户业务分类助手。根据用户提供的笔记标题与正文，判断其所属客户、项目阶段与笔记分类。
只输出一个 JSON 对象，不要任何解释，不要用 markdown 代码块。结构：
{"customer":"客户名称，没有把握则空字符串","stage":"阶段","category":"分类英文 key","title":"不超过20字的简短标题，概括笔记核心，不要书名号","tags":["3到6个简短中文标签或关键词"],"confident":true或false,"reason":"不超过30字的判断依据"}
要求：
1. customer 优先从下列已知客户中选择（必须完全一致）：${customerList}；若都不符合但正文明确出现客户/公司名，可填写该名称；无法判断时为空。
2. stage 从下列阶段中选择一个：${stageList}；无法判断时为空。
3. category 取下列之一：general、meeting、customer、product、solution、requirement、quote；无法判断取 general。
4. title 根据标题与正文凝练一个简短标题；用户已给出明确标题时沿用其标题。
5. tags 提取 3-6 个能概括主题的简短中文标签或关键词（每个不超过 6 字），从正文关键实体/主题中提炼，不要标点。
6. 严禁编造；customer/stage 无依据时必须为空，confident 置为 false。
7. 必须是合法 JSON。`;

    const { response } = await callAIFn({
      module: 'note_classify',
      category: 'highvol',
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: '标题：' + title + '\n\n正文：\n' + text },
      ],
    });

    if (!response || !response.ok) {
      const detail = response?._errorDetail || 'AI 服务暂不可用';
      // 未配置模型等情况：标记为不可用，前端回退手工填写
      return { unavailable: true, reason: detail };
    }

    let out = response._fullContent;
    if (!out) {
      try {
        const data = await response.json();
        out = data.choices?.[0]?.message?.content || '';
      } catch (e) { out = ''; }
    }
    let parsed = null;
    try { parsed = JSON.parse(out.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')); } catch (e) {}
    if (!parsed) return { unavailable: false, parseFailed: true };
    return {
      unavailable: false,
      customer: String(parsed.customer || '').trim(),
      stage: String(parsed.stage || '').trim(),
      category: String(parsed.category || 'general').trim(),
      title: String(parsed.title || '').trim(),
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.map(x => String(x || '').trim()).filter(Boolean).slice(0, 8)
        : [],
      confident: !!parsed.confident,
      reason: String(parsed.reason || '').trim(),
    };
  });

  /* ---- URL 名称解析（粘贴 URL 时自动带入文件名） ---- */
  handle('doclib:resolve-url', async ({ url } = {}) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) {
      const e = new Error('BAD_URL'); e.code = 'BAD_URL'; throw e;
    }
    // 飞书缓存 / lark-cli 元数据 / 网页标题依次降级，见 urlTitle.js
    return resolveUrlTitle(u);
  });

  /* ---- 主动归档：构建计划（可传 srcPath，否则弹目录选择） ---- */
  handle('doclib:plan', async (payload = {}) => {
    let srcPath = payload.srcPath;
    if (!srcPath) {
      const result = await dialog.showOpenDialog({
        title: 'Choose messy folder to organize',
        properties: ['openDirectory']
      });
      if (result.canceled || !result.filePaths.length) return { canceled: true };
      srcPath = result.filePaths[0];
    }
    const plan = await getStore().buildPlanForSource(srcPath, judgeCodeByLLM);
    // 已连接 LLM 时：对低置信度/未匹配条目做智能分析（仅建议，不物理操作）
    plan.llm = await enrichPlanWithLLM(plan);
    return { source: srcPath, plan };
  });

  handle('doclib:apply-plan', ({ items, sourceRoot } = {}) => getStore().applyPlan(items || [], { sourceRoot }));

  handle('doclib:placements', () => getStore().listPlacements());

  handle('doclib:changes', async () => getStore().detectChanges());

  handle('doclib:dedup', () => getStore().findDuplicates());

  /* ---- NP3/NP4/NP5: 主路径切换 / 冗余清理 / 断链检测自愈 ---- */
  handle('doclib:set-primary', ({ docId, path: p } = {}) => getStore().setPrimary(docId, p));

  handle('doclib:cleanup-duplicates', (payload = {}) => getStore().cleanupDuplicates(payload || {}));

  handle('doclib:broken-links', () => getStore().detectBrokenLinks());

  handle('doclib:heal-broken', () => getStore().healBroken());

  /* ---- 审计日志 / 一键撤销 / 还原导出 ---- */
  handle('doclib:audit-list', () => getStore().listAuditBatches());

  handle('doclib:undo-batch', ({ batchId } = {}) => getStore().undoBatch(batchId));

  handle('doclib:restore-batch', async ({ batchId, toDir } = {}) => {
    let dir = toDir;
    if (!dir) {
      const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
      const r = await dialog.showOpenDialog(win, {
        title: 'Choose folder to restore into',
        properties: ['openDirectory', 'createDirectories'],
      });
      if (r.canceled || !r.filePaths.length) return { canceled: true };
      dir = r.filePaths[0];
    }
    return getStore().restoreBatch(batchId, dir);
  });

  /* ---- 笔记 ↔ 零拷贝本地原文件 ---- */
  handle('doclib:sync-refs', ({ noteId, noteTitle, fileRefs } = {}) =>
    getStore().syncNoteFileRefs(noteId, noteTitle, fileRefs || []));

  const describeFile = (file) => {
    const st = fs.statSync(file);
    const buf = fs.readFileSync(file);
    // 与 doclibStore.hashFile 一致：sha256 hex
    const crypto = require('crypto');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    return { path: file, name: path.basename(file), size: st.size, hash, isDir: false };
  };

  // 文件返回 hash；文件夹只记录路径（引用区可展示，建链时忽略目录）
  const describeEntry = (fp) => {
    const st = fs.statSync(fp);
    if (st.isDirectory()) {
      return { path: fp, name: path.basename(fp), size: 0, hash: '', isDir: true };
    }
    return describeFile(fp);
  };

  // 弹原生多选文件框并返回带 hash 的引用信息（不复制文件）
  handle('doclib:pick-files', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Link local files (zero-copy)',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true, refs: [] };
    const refs = result.filePaths
      .filter(f => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } })
      .map(describeFile);
    return { canceled: false, refs };
  });

  // 拖拽 / 粘贴场景：渲染进程给出绝对路径，返回带 hash 的引用信息（含文件夹）
  handle('doclib:hash-files', ({ paths: pathsIn } = {}) => {
    const list = Array.isArray(pathsIn) ? pathsIn : [];
    const refs = [];
    for (const fp of list) {
      try {
        const st = fs.statSync(fp);
        if (st.isFile() || st.isDirectory()) refs.push(describeEntry(fp));
      } catch (e) { /* skip missing */ }
    }
    return { refs };
  });

  // 粘贴本地项：直接读取系统剪贴板中复制的文件/文件夹路径
  handle('doclib:clipboard-paths', () => ({ paths: readClipboardPaths() }));

  // 本地媒体（零拷贝引用）读取原始字节供播放器使用；经 pathGuard 安全校验。
  // 返回字节而非 data URL（data:URL 超过约 2MB 会因 URL 长度上限 fetch 失败）。
  handle('doclib:media-bytes', ({ filePath } = {}) => {
    if (!filePath) throw new Error('MISSING_PATH');
    const guard = require('./pathGuard');
    const verdict = guard.isSafeCandidateFile
      ? guard.isSafeCandidateFile(filePath)
      : { safe: guard.isSafe(filePath) };
    if (!verdict.safe) throw new Error('BLOCKED_SOURCE');
    if (!fs.existsSync(filePath)) throw new Error('FILE_MISSING');
    const st = fs.statSync(filePath);
    if (!st.isFile()) throw new Error('NOT_FILE');
    return { bytes: new Uint8Array(fs.readFileSync(filePath)), mime: mimeOfPath(filePath) };
  });

  /* ---- 扫描（本地根 + 笔记附件） ---- */
  handle('doclib:scan', async () => {
    const notes = getNotebook() ? getNotebook().notes : [];
    return getStore().scan(notes || []);
  });

  /* ---- 查询 ---- */
  handle('doclib:list', ({ search } = {}) => getStore().listDocs(search));
  handle('doclib:edges', () => getStore().getEdges());
  handle('doclib:impact', ({ id, depth } = {}) => getStore().bfsImpact(id, depth || 3));

  /* ---- 路径引用管理 ---- */
  handle('doclib:remove-path', ({ docId, path: p } = {}) => getStore().removePath(docId, p));

  handle('doclib:open-path', async ({ path: p } = {}) => {
    if (!p || !fs.existsSync(p)) {
      const e = new Error('FILE_MISSING'); e.code = 'FILE_MISSING'; throw e;
    }
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
    return true;
  });

  /* ---- 加入保密文档库（读取字节 → VaultStore 加密落盘） ---- */
  handle('doclib:to-secure', async ({ docId, path: p } = {}) => {
    if (!p || !fs.existsSync(p)) {
      const e = new Error('FILE_MISSING'); e.code = 'FILE_MISSING'; throw e;
    }
    const vault = vaultIPC.getStore();          // 同一保密库实例
    const buffer = fs.readFileSync(p);
    const name = path.basename(p);
    const entry = vault.addFile({
      name, buffer, encrypt: true,
      source: { type: 'doclib', docId, path: p }
    });
    getStore().markSecured(docId, true);
    return { id: entry.id, name };
  });

  /* ---- 文档库 2.0：统一检索 / 受管整理 / 版本族 / 去重（域文件转调） ---- */
  const baseDir = () => path.join(app.getPath('userData'), 'doclib');
  if (!searchExtractor) searchExtractor = createTextExtractor({ getBaseDir: baseDir });
  if (!searchIndexer) {
    searchIndexer = createSearchIndex({ getStore, getExtractor: () => searchExtractor });
    searchExtractor.setOnReady((docId) => searchIndexer.onExtractReady(docId));
  }
  if (!deduper) deduper = createDedupe({ getStore, getBaseDir: baseDir });
  registerSearch({
    handle,
    getSearchIndex: () => searchIndexer,
    getLocalIndexPath: () => path.join(app.getPath('userData'), 'local-file-index.json'),
    log: console.warn,
  });
  registerOrganize({
    handle,
    getStore,
    getDedupe: () => deduper,
    getSearchIndex: () => searchIndexer,
    getNotebook,
    log: console.warn,
  });
}

/**
 * LLM 归档辅助分析（仅在已配置模型时）：
 *   - 输入低置信度 / 未匹配条目 + 目标库已有分类树；
 *   - 让模型优先归入“已有分类”，确无合适处才“提议新建分类”（显式标记）；
 *   - 仅回写为建议（item.llm），绝不自动勾选“新建分类”项，绝不抛错。
 */
/**
 * 名称无法确定是否代码的文件 → 批量交给大模型判定。
 * 返回与输入等长的数组：'code' | 'doc' | 'uncertain'；
 * LLM 不可用 / 解析失败 → 返回 null（上层据此全部按“不确定→跳过”处理）。
 */
async function judgeCodeByLLM(items) {
  if (!callAIFn || !items.length) return null;
  const batch = items.slice(0, 120).map((it, i) => ({ i, rel: it.rel }));
  const systemContent =
`你是严谨的代码识别助手。判断下列每个文件是否为源代码 / 脚本 / 工程配置文件。
只输出 JSON 对象，不要解释、不要代码块：
{"items":[{"i":序号,"v":"code|doc|uncertain"}]}
规则：
1. code = 源代码、脚本、编译产物，或工程/依赖配置（如 *.js/*.py、Dockerfile、Makefile、.env、各类工程配置等）。
2. doc = 面向阅读的文档、图片、音视频、压缩包或普通办公文件。
3. 仅凭路径无法确定，或该文件既可能是代码也可能是普通资料时，必须给 uncertain。
4. 必须是合法 JSON，i 与输入一一对应。`;

  let out = '';
  try {
    const { response } = await callAIFn({
      module: 'code_detect', category: 'highvol',
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: JSON.stringify(batch) },
      ],
    });
    if (!response || !response.ok) return null;
    out = response._fullContent || '';
    if (!out) { try { out = (await response.json()).choices?.[0]?.message?.content || ''; } catch (e) {} }
  } catch (e) { return null; }

  let parsed = null;
  try { parsed = JSON.parse(out.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')); } catch (e) {}
  if (!parsed || !Array.isArray(parsed.items)) return null;

  // 与输入等长；未返回的索引保持 undefined（上层按不确定跳过）
  const res = new Array(items.length);
  for (const p of parsed.items) {
    const i = Number(p.i);
    if (Number.isInteger(i) && i >= 0 && i < items.length) {
      const v = String(p.v || '').toLowerCase();
      res[i] = v === 'code' ? 'code' : v === 'doc' ? 'doc' : 'uncertain';
    }
  }
  return res;
}

async function enrichPlanWithLLM(plan) {
  if (!callAIFn) return { used: false, reason: 'NO_LLM' };
  const items = (plan.items || []).filter(it =>
    it.primary?.axis === 'unmatched' || it.primary?.confidence === 'low');
  if (!items.length) return { used: true, analyzed: 0 };

  const batch = items.slice(0, 60).map((it, i) => ({
    i, name: it.name,
    rel: it.source ? '' : '',
  }));
  const existing = (plan.guard?.existingCategories || [])
    .map(c => c.name + (c.children && c.children.length ? '/' + c.children.join('/') : ''))
    .join('\n');

  const systemContent =
`你是严谨的本地文件归档分析助手。目标库“已有分类”如下（每行一个一级目录，斜杠后为其二级分类）：
${existing || '（目标库暂无分类）'}

为下列每个文件判断归类。只输出 JSON 对象，不要解释、不要代码块：
{"items":[{"i":序号,"axis":"customer|product|solution|folder","segments":["一级分类","二级分类"],"newCategory":true或false,"confident":true或false,"reason":"≤20字依据"}]}
规则：
1. 优先使用“已有分类”，segments 必须与上面已有的一级/二级名称完全一致，此时 newCategory=false。
2. 只有确无任何合适已有分类时，才在 segments 给出建议的新分类名，并必须 newCategory=true。
3. 严禁猜测系统/程序/代码文件；无法判断时 newCategory=false、confident=false、segments 留空数组。
4. 必须是合法 JSON，i 与输入一一对应。`;

  let out = '';
  try {
    const { response } = await callAIFn({
      module: 'archive_plan', category: 'highvol',
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: JSON.stringify(batch) },
      ],
    });
    if (!response || !response.ok) return { used: false, reason: 'LLM_UNAVAILABLE' };
    out = response._fullContent || '';
    if (!out) { try { out = (await response.json()).choices?.[0]?.message?.content || ''; } catch (e) {} }
  } catch (e) { return { used: false, reason: 'LLM_ERROR' }; }

  let parsed = null;
  try { parsed = JSON.parse(out.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')); } catch (e) {}
  if (!parsed || !Array.isArray(parsed.items)) return { used: true, analyzed: 0, parseFailed: true };

  let analyzed = 0;
  const newProposals = [];
  for (const p of parsed.items) {
    const it = items[Number(p.i)];
    if (!it || !Array.isArray(p.segments) || !p.segments.length) continue;
    const suggestion = {
      axis: String(p.axis || 'folder'),
      segments: p.segments.map(s => String(s)),
      newCategory: !!p.newCategory,
      confident: !!p.confident,
      reason: String(p.reason || '').slice(0, 30),
    };
    it.llm = suggestion;
    analyzed++;
    if (suggestion.newCategory) {
      it.selected = false; // 新建分类默认不勾选，须用户显式确认
      newProposals.push({ name: it.name, segments: suggestion.segments });
    }
  }
  return { used: true, analyzed, newProposals };
}

/** 调度器用：同一 store 实例 */
function getStoreInstance() { return getStore(); }

/** 调度器用：一次定时任务 = 全量扫描（库+笔记/附件/fileRefs）+ 变更检测 */
async function runPipeline() {
  const store = getStore();
  const notes = getNotebook() ? getNotebook().notes : [];
  await store.scan(notes || []);
  // NP5: 先做断链检测/自愈，再做内容 hash 变更检测（自愈需重哈希，仅在有断链时执行）
  let heal = null;
  try {
    const pre = store.detectBrokenLinks();
    if (pre.count > 0) heal = await store.healBroken();
  } catch (e) { heal = null; }
  const chg = await store.detectChanges();
  return {
    changed: chg.changed, changedCount: chg.changedCount,
    checkedAt: chg.checkedAt, heal,
  };
}

module.exports = { register, getStoreInstance, runPipeline };
