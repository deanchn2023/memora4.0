// ============================================================
// dedupe.js — 完全重复检测 / 执行 / 回收区（主进程）
//
// 与 doclibStore.cleanupDuplicates 的关系：
//   - link 模式直接复用 store.cleanupDuplicates（删冗余 + 原位软链，机械复用）；
//   - trash 模式在本模块实现（移入 <doclib>/trash/<batchId>/，原位补软链）；
//   - 每次执行写 dedupe-batches.json，支持整体撤销 / 回收区恢复 / 过期清理。
// 仅处理同 hash 的完整重复；近似重复只提示（由 store.findDuplicates 提供）。
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const linkHelper = require('./linkHelper');

const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BATCHES = 60;

function createDedupe({ getStore, getBaseDir, log = console.warn }) {
  const batchesPath = () => path.join(getBaseDir(), 'dedupe-batches.json');
  const trashRoot = () => path.join(getBaseDir(), 'trash');

  function loadBatches() {
    try {
      const raw = fs.readFileSync(batchesPath(), 'utf8');
      const data = JSON.parse(raw);
      return Array.isArray(data) ? data : [];
    } catch (e) { return []; }
  }

  function saveBatches(list) {
    try {
      const dir = getBaseDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(batchesPath(), JSON.stringify(list.slice(-MAX_BATCHES), null, 2));
    } catch (e) { log('[Doclib] save dedupe batches failed:', e.message); }
  }

  function lstat(p) { try { return fs.lstatSync(p); } catch (e) { return null; } }

  function isPhysicalFile(p) {
    const st = lstat(p);
    return !!st && st.isFile();
  }

  function isLink(p) {
    const st = lstat(p);
    return !!st && st.isSymbolicLink();
  }

  function withinRoots(p) {
    const roots = (getStore().listRoots() || []).map(r => r.path);
    return roots.some(r => p === r || p.startsWith(r + path.sep));
  }

  function depthOf(p) { return String(p).split(path.sep).filter(Boolean).length; }

  function moveFile(src, dst) {
    try { fs.renameSync(src, dst); }
    catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.copyFileSync(src, dst);
      fs.unlinkSync(src);
    }
  }

  function pickKeep(files) {
    return files.slice().sort((a, b) => {
      if (a.managed !== b.managed) return a.managed ? -1 : 1;
      const d = depthOf(a.path) - depthOf(b.path);
      if (d) return d;
      const m = String(b.mtime || '').localeCompare(String(a.mtime || ''));
      if (m) return m;
      return a.path.localeCompare(b.path);
    })[0];
  }

  /* ---------------- 扫描 ---------------- */

  function scan(payload = {}) {
    const store = getStore();
    const res = store.findDuplicates();
    const docByHash = new Map();
    for (const d of (store.data?.docs || [])) docByHash.set(d.hash, d);

    const groups = (res.exact || []).map(g => {
      const doc = docByHash.get(g.hash);
      const files = (g.copies || []).filter(isPhysicalFile).map(p => {
        let st = null;
        try { st = fs.statSync(p); } catch (e) {}
        return {
          path: p,
          size: st ? st.size : g.size,
          mtime: st ? st.mtime.toISOString() : '',
          managed: withinRoots(p),
          isPrimary: doc ? doc.primaryPath === p : false,
        };
      });
      if (files.length < 2) return null;
      const keep = pickKeep(files);
      return {
        hash: g.hash,
        name: g.name,
        size: Number(g.size) || 0,
        files: files.map(f => ({ ...f, isKeep: f.path === keep.path })),
        keep: keep.path,
        wastedBytes: Math.max(0, (Number(g.size) || 0) * (files.length - 1)),
      };
    }).filter(Boolean);

    groups.sort((a, b) => b.wastedBytes - a.wastedBytes);
    return {
      groups,
      total: groups.length,
      wastedBytes: groups.reduce((n, g) => n + g.wastedBytes, 0),
      near: payload.includeNear ? (res.near || []) : [],
      nearCount: payload.includeNear ? (res.nearCount || 0) : 0,
    };
  }

  /* ---------------- 执行 ---------------- */

  function apply(payload = {}) {
    const mode = payload.mode === 'link' || payload.mode === 'trash' ? payload.mode : 'flag';
    const store = getStore();
    const input = Array.isArray(payload.groups) ? payload.groups : [];
    if (!input.length) throw Object.assign(new Error('NO_GROUPS'), { code: 'NO_GROUPS' });
    if (mode !== 'flag' && !payload.confirm) {
      throw Object.assign(new Error('CONFIRM_REQUIRED'), { code: 'CONFIRM_REQUIRED' });
    }

    const batchId = 'db_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    const batch = {
      batchId, at: new Date().toISOString(), mode,
      ops: [], counts: { kept: 0, linked: 0, trashed: 0, broken: 0, freedBytes: 0 },
    };

    for (const g of input) {
      const keep = String(g.keep || '').trim();
      const files = Array.isArray(g.files) ? g.files.map(f => String(f.path || f)) : [];
      const removes = files.filter(p => p && p !== keep);
      if (!g.hash || !keep || !removes.length) continue;
      store.assertWithinAuthorized(keep);
      if (!isPhysicalFile(keep)) continue;

      if (mode === 'flag') {
        if (files.length >= 2) {
          batch.counts.kept++;
          batch.ops.push({ hash: g.hash, name: g.name, keep, path: '', action: 'flag' });
        }
        continue;
      }

      if (mode === 'link') {
        for (const rp of removes) {
          store.assertWithinAuthorized(rp);
          if (!isPhysicalFile(rp)) continue;
          let size = 0;
          try { size = fs.statSync(rp).size; } catch (e) {}
          try {
            fs.unlinkSync(rp);
            const r = linkHelper.makeLink(keep, rp);
            if (r && r.linkPath) {
              batch.counts.linked++;
              batch.counts.freedBytes += size;
              batch.ops.push({ hash: g.hash, name: g.name, keep, path: rp, action: 'link' });
            } else {
              batch.counts.broken++;
            }
          } catch (e) {
            batch.counts.broken++;
          }
        }
        batch.counts.kept++;
        continue;
      }

      // trash：移入回收区 + 原位软链（保证旧路径仍可打开）
      const dir = path.join(trashRoot(), batchId);
      fs.mkdirSync(dir, { recursive: true });
      let i = 0;
      for (const rp of removes) {
        store.assertWithinAuthorized(rp);
        if (!isPhysicalFile(rp)) continue;
        const dest = path.join(dir, String(++i) + '_' + path.basename(rp));
        let size = 0;
        try { size = fs.statSync(rp).size; } catch (e) {}
        try {
          moveFile(rp, dest);
          let linkOk = false;
          try {
            const r = linkHelper.makeLink(keep, rp);
            linkOk = !!(r && r.linkPath);
          } catch (e) { linkOk = false; }
          if (!linkOk) { try { moveFile(dest, rp); } catch (e) {} batch.counts.broken++; continue; }
          batch.counts.trashed++;
          batch.counts.freedBytes += size;
          batch.ops.push({ hash: g.hash, name: g.name, keep, path: rp, trashed: dest, action: 'trash' });
        } catch (e) {
          batch.counts.broken++;
        }
      }
      batch.counts.kept++;
    }

    const list = loadBatches();
    if (batch.ops.length) { list.push(batch); saveBatches(list); }
    purgeExpired();
    return {
      batchId: batch.ops.length ? batchId : '',
      mode,
      kept: batch.counts.kept,
      linked: batch.counts.linked,
      trashed: batch.counts.trashed,
      broken: batch.counts.broken,
      freedBytes: batch.counts.freedBytes,
      marked: mode === 'flag' ? batch.ops.length : 0,
    };
  }

  /* ---------------- 撤销 / 回收区 ---------------- */

  function undo(payload = {}) {
    const batchId = String(payload.batchId || '');
    const list = loadBatches();
    const batch = list.find(b => b.batchId === batchId);
    if (!batch) throw Object.assign(new Error('BATCH_NOT_FOUND'), { code: 'BATCH_NOT_FOUND' });
    if (batch.undone) return { alreadyUndone: true, restored: 0 };
    if (batch.mode === 'flag') { batch.undone = true; saveBatches(list); return { restored: 0, flagOnly: true }; }

    let restored = 0;
    for (const op of batch.ops) {
      try {
        if (batch.mode === 'link') {
          if (isLink(op.path)) fs.unlinkSync(op.path);
          if (!fs.existsSync(op.path) && fs.existsSync(op.keep)) {
            fs.mkdirSync(path.dirname(op.path), { recursive: true });
            fs.copyFileSync(op.keep, op.path);
          }
          restored++;
        } else {
          if (isLink(op.path)) fs.unlinkSync(op.path);
          if (op.trashed && fs.existsSync(op.trashed)) {
            fs.mkdirSync(path.dirname(op.path), { recursive: true });
            moveFile(op.trashed, op.path);
            restored++;
          }
        }
      } catch (e) { log('[Doclib] dedupe undo failed:', op.path, e.message); }
    }
    batch.undone = true;
    batch.undoneAt = new Date().toISOString();
    saveBatches(list);
    try { fs.rmSync(path.join(trashRoot(), batchId), { recursive: true, force: true }); } catch (e) {}
    return { restored };
  }

  function trashList(payload = {}) {
    const list = loadBatches().filter(b => b.mode === 'trash');
    const wanted = payload.batchId ? list.filter(b => b.batchId === payload.batchId) : list;
    return wanted.map(b => {
      const files = b.ops.filter(op => op.trashed).map(op => {
        let size = 0;
        try { size = fs.statSync(op.trashed).size; } catch (e) {}
        return { path: op.path, trashed: op.trashed, name: op.name, size };
      });
      return {
        batchId: b.batchId, at: b.at, undone: !!b.undone,
        files, count: files.length,
        bytes: files.reduce((n, f) => n + f.size, 0),
        ageDays: Math.floor((Date.now() - new Date(b.at).getTime()) / 86400000),
      };
    });
  }

  function trashRestore(payload = {}) {
    return undo({ batchId: payload.batchId });
  }

  function trashPurge(payload = {}) {
    const list = loadBatches();
    let purged = 0, freedBytes = 0;
    const target = String(payload.batchId || '');
    const keep = [];
    for (const b of list) {
      const expired = b.mode === 'trash' && !b.undone &&
        (Date.now() - new Date(b.at).getTime() > TRASH_TTL_MS);
      const hit = target ? b.batchId === target : expired;
      if (!hit) { keep.push(b); continue; }
      for (const op of b.ops) {
        if (!op.trashed) continue;
        try { freedBytes += fs.statSync(op.trashed).size; } catch (e) {}
      }
      try { fs.rmSync(path.join(trashRoot(), b.batchId), { recursive: true, force: true }); } catch (e) {}
      purged++;
    }
    saveBatches(keep);
    return { purged, freedBytes };
  }

  function purgeExpired() {
    try { trashPurge({}); } catch (e) {}
  }

  return { scan, apply, undo, trashList, trashRestore, trashPurge };
}

module.exports = { createDedupe };
