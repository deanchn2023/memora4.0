// ============================================================
// doclib-ipc-organize.js — 受管目录 / 归类 / 版本族 / 去重 IPC（主进程域文件）
//
// 通道：
//   doclib:managed-roots       受管根列表 / 添加 / 移除 / 模式 / 扫描
//   doclib:organize-rules-*    用户归类规则读写
//   doclib:organize-preview    生成整理计划（不落盘）
//   doclib:organize-apply      执行计划（link 默认 / move 需确认）
//   doclib:versions            版本族列表
//   doclib:version-set-primary 设为主路径
//   doclib:dup-scan / dup-apply / dup-undo
//   doclib:trash-list / trash-restore / trash-purge
// ============================================================

const { app, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const {
  normalizeRule, validateRule, applyRulesToPlan, groupItems, summarize,
} = require('./organizeRules');
const { groupVersions } = require('./versionGroups');

function registerOrganize(ctx) {
  const { handle, getStore, getDedupe, getSearchIndex, getNotebook, log = console.warn } = ctx;

  function cfg() { return getStore().getConfig() || {}; }

  function rootModes() {
    const m = cfg().rootModes;
    return m && typeof m === 'object' ? { ...m } : {};
  }

  function saveRootModes(map) {
    getStore().updateConfig({ rootModes: map });
  }

  function rootsWithMode() {
    const modes = rootModes();
    const store = getStore();
    const docs = (store.data && store.data.docs) || [];
    const counts = new Map();
    for (const d of docs) {
      for (const p of (d.paths || [])) {
        const key = p.source && p.source.kind === 'scan' ? p.source.rootKey : null;
        if (key) counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return (store.listRoots() || []).map(r => ({
      ...r,
      mode: modes[r.key] === 'index' ? 'index' : 'manage',
      present: fs.existsSync(r.path),
      docCount: counts.get(r.key) || 0,
    }));
  }

  async function chooseDir(title) {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, {
      title: title || 'Choose a folder',
      properties: ['openDirectory', 'createDirectories'],
    });
    if (r.canceled || !r.filePaths.length) return '';
    return r.filePaths[0];
  }

  /* ---------------- 受管目录 ---------------- */

  handle('doclib:desktop-path', () => {
    const desk = path.join(app.getPath('home'), 'Desktop');
    return { path: desk, exists: fs.existsSync(desk) };
  });

  handle('doclib:managed-roots', async (payload = {}) => {
    const store = getStore();
    const action = String(payload.action || 'list');

    if (action === 'list') return { roots: rootsWithMode() };

    if (action === 'add') {
      let dirPath = String(payload.dirPath || '').trim();
      if (!dirPath) dirPath = await chooseDir('Choose a folder to manage');
      if (!dirPath) return { canceled: true, roots: rootsWithMode() };
      const added = store.addRoot(dirPath);
      const modes = rootModes();
      const key = added.root ? added.root.key : null;
      if (key) modes[key] = payload.mode === 'index' ? 'index' : 'manage';
      saveRootModes(modes);
      // 受管根自动纳入授权根，保证后续整理可执行
      try { store.addAuthorizedRoot(dirPath); } catch (e) {}
      return { ...added, roots: rootsWithMode() };
    }

    if (action === 'remove') {
      const key = String(payload.key || '');
      const ok = store.removeRoot(key);
      const modes = rootModes();
      delete modes[key];
      saveRootModes(modes);
      if (getSearchIndex) getSearchIndex().invalidate();
      return { removed: ok, roots: rootsWithMode() };
    }

    if (action === 'set-mode') {
      const key = String(payload.key || '');
      if (!key) throw Object.assign(new Error('KEY_REQUIRED'), { code: 'KEY_REQUIRED' });
      const modes = rootModes();
      modes[key] = payload.mode === 'index' ? 'index' : 'manage';
      saveRootModes(modes);
      return { ok: true, roots: rootsWithMode() };
    }

    if (action === 'scan') {
      const notes = getNotebook ? (getNotebook() ? getNotebook().notes : []) : [];
      const result = await store.scan(notes || []);
      if (getSearchIndex) getSearchIndex().invalidate();
      return { ...result, roots: rootsWithMode() };
    }

    return { roots: rootsWithMode() };
  });

  /* ---------------- 归类规则 ---------------- */

  handle('doclib:organize-rules-get', () => {
    const rules = cfg().organize && Array.isArray(cfg().organize.rules) ? cfg().organize.rules : [];
    return { rules };
  });

  handle('doclib:organize-rules-set', (payload = {}) => {
    const rules = (Array.isArray(payload.rules) ? payload.rules : [])
      .map(normalizeRule)
      .filter(r => validateRule(r).ok)
      .slice(0, 100);
    const organize = Object.assign({}, cfg().organize || {}, { rules });
    getStore().updateConfig({ organize });
    return { rules };
  });

  /* ---------------- 整理计划 ---------------- */

  handle('doclib:organize-preview', async (payload = {}) => {
    const store = getStore();
    if (!cfg().libraryRoot) throw Object.assign(new Error('LIBRARY_REQUIRED'), { code: 'LIBRARY_REQUIRED' });
    let sourceRoot = String(payload.sourceRoot || '').trim();
    if (!sourceRoot) sourceRoot = await chooseDir('Choose a messy folder to organize');
    if (!sourceRoot) return { canceled: true };

    const plan = await store.buildPlanForSource(sourceRoot, null);
    const rules = cfg().organize && Array.isArray(cfg().organize.rules) ? cfg().organize.rules : [];
    const applied = applyRulesToPlan(plan, rules);
    const groups = groupItems(plan.items);
    return {
      source: sourceRoot,
      mode: payload.mode === 'move' ? 'move' : 'link',
      plan,
      groups,
      rulesMatched: applied.matched,
      summary: summarize(plan.items),
      guard: plan.guard || null,
    };
  });

  handle('doclib:organize-apply', (payload = {}) => {
    const mode = payload.mode === 'move' ? 'move' : 'link';
    if (mode === 'move' && !payload.confirm) {
      throw Object.assign(new Error('CONFIRM_REQUIRED'), { code: 'CONFIRM_REQUIRED' });
    }
    const items = Array.isArray(payload.items) ? payload.items : [];
    const store = getStore();
    const result = store.applyPlan(items, {
      sourceRoot: payload.sourceRoot || '',
      sourceAction: mode === 'move' ? 'move' : 'link-keep',
    });
    if (getSearchIndex) getSearchIndex().invalidate();
    return { ...result, mode };
  });

  /* ---------------- 版本族 ---------------- */

  handle('doclib:versions', (payload = {}) => {
    const store = getStore();
    const docs = (store.data && store.data.docs) || [];
    const vcfg = cfg().versions || {};
    const pins = cfg().versionPins && typeof cfg().versionPins === 'object' ? cfg().versionPins : {};
    const limit = Math.min(Math.max(parseInt(payload.limit, 10) || 200, 1), 2000);
    const groups = groupVersions(docs, {
      fuzzyThreshold: vcfg.fuzzyThreshold,
      maxEditDistance: vcfg.maxEditDistance,
    }).map(g => {
      const pin = pins[g.groupId];
      if (!pin) return g;
      const idx = g.versions.findIndex(v => v.path === pin);
      if (idx <= 0) return g;
      const versions = g.versions.slice();
      const [hit] = versions.splice(idx, 1);
      versions.unshift({ ...hit, pinned: true });
      return {
        ...g,
        latest: versions[0],
        versions: versions.map((v, i) => ({ ...v, isLatest: i === 0 })),
      };
    }).slice(0, limit);
    return {
      groups,
      total: groups.length,
      versionCount: groups.reduce((n, g) => n + g.versions.length, 0),
    };
  });

  // 版本族成员是不同 hash 的独立文档，setPrimary 不适用；这里记录「最新版本」标记
  handle('doclib:version-set-primary', (payload = {}) => {
    const groupId = String(payload.groupId || '');
    const p = String(payload.path || '');
    if (!groupId || !p) throw Object.assign(new Error('BAD_ARGS'), { code: 'BAD_ARGS' });
    const pins = { ...(cfg().versionPins || {}) };
    pins[groupId] = p;
    getStore().updateConfig({ versionPins: pins });
    return { ok: true, groupId, path: p };
  });

  /* ---------------- 重复文件 ---------------- */

  handle('doclib:dup-scan', (payload = {}) => getDedupe().scan({ includeNear: !!payload.includeNear }));

  handle('doclib:dup-apply', (payload = {}) => {
    const result = getDedupe().apply(payload || {});
    if (getSearchIndex) getSearchIndex().invalidate();
    return result;
  });

  handle('doclib:dup-undo', (payload = {}) => {
    const result = getDedupe().undo(payload || {});
    if (getSearchIndex) getSearchIndex().invalidate();
    return result;
  });

  handle('doclib:trash-list', (payload = {}) => ({ items: getDedupe().trashList(payload || {}) }));

  handle('doclib:trash-restore', (payload = {}) => {
    const r = getDedupe().trashRestore(payload || {});
    if (getSearchIndex) getSearchIndex().invalidate();
    return r;
  });

  handle('doclib:trash-purge', (payload = {}) => getDedupe().trashPurge(payload || {}));
}

module.exports = { registerOrganize };
