/**
 * vaultMigrator.js
 * 旧版明文/混合保险箱 -> 新版全量加密保险箱 迁移状态机（主进程、P6）
 *
 * 状态：planned -> running -> verifying -> done（任何阶段可 failed）
 *  - migration.json 持久化游标与逐条结果，崩溃后重跑自动跳过已完成项（幂等可续跑）
 *  - 单遍封容器（importFile 内部 tee SHA-256），随后解封复核（verify）
 *  - 「先封后毁」：本模块只读旧库、绝不删除/移动旧文件；旧根保留供回滚
 *
 * 仅依赖旧库公开 API（getDetail / resolveOpenablePath / entries），不触其私有字段。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { writeAtomic, readJsonOrBak } = require('./atomicFs');
const { createTempSession } = require('./tempSession');

function createVaultMigrator({ legacyStore, secureStore, migrationPath, verify = true }) {
  const session = createTempSession();

  function defaultState() {
    return {
      schemaVersion: 1,
      status: 'planned',
      sourceRoot: legacyStore.root || '',
      targetRoot: secureStore.rootDir || '',
      startedAt: null,
      updatedAt: null,
      finishedAt: null,
      total: 0,
      sealed: 0,
      verified: 0,
      failed: 0,
      items: {},          // legacyId -> {newId, kind, status, sha, size}
      errors: [],
    };
  }

  function load() {
    try {
      const s = readJsonOrBak(migrationPath);
      if (s && s.items) return s;
    } catch (_) {}
    return defaultState();
  }

  function save(state) {
    state.updatedAt = new Date().toISOString();
    writeAtomic(migrationPath, JSON.stringify(state, null, 0), { keepBak: true, mode: 0o600 });
  }

  /** 规划：清点待迁移条目（已在 items 内且已完成的，续跑时不再计入待办） */
  function plan() {
    const state = load();
    const legacy = legacyStore.listEntries('');
    state.total = legacy.length;
    state.status = state.status === 'done' ? 'done' : 'planned';
    save(state);
    return getInfo(state);
  }

  function getInfo(state) {
    const pending = state.total - countDone(state);
    return {
      status: state.status,
      total: state.total,
      sealed: state.sealed,
      verified: state.verified,
      failed: state.failed,
      pending,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      errors: state.errors.slice(-10),
    };
  }

  function countDone(state) {
    return Object.values(state.items).filter(i => i.status === 'verified' || (i.status === 'sealed' && !verify)).length;
  }

  function getState() { return getInfo(load()); }

  async function run({ onProgress } = {}) {
    if (!secureStore.isUnlocked()) throw Object.assign(new Error('TARGET_LOCKED'), { code: 'TARGET_LOCKED' });
    const state = load();
    if (state.status === 'done') return getInfo(state);

    const legacy = legacyStore.listEntries('');
    state.total = legacy.length;
    if (!state.startedAt) state.startedAt = new Date().toISOString();
    state.status = 'running';
    save(state);

    let index = 0;
    for (const le of legacy) {
      index++;
      const existing = state.items[le.id];
      const itemDone = existing && (existing.status === 'verified' || (existing.status === 'sealed' && !verify));
      if (itemDone) {
        if (onProgress) onProgress({ done: index, total: legacy.length, current: le.id, skipped: true });
        continue;
      }

      try {
        const detail = legacyStore.getDetail(le.id);
        if (!detail || detail.locked) {
          throw Object.assign(new Error('SOURCE_LOCKED'), { code: 'SOURCE_LOCKED' });
        }

        let newId; let sha; let size;
        if (detail.kind === 'note') {
          newId = secureStore.addNote({
            title: detail.title || '',
            content: detail.content || '',
            extra: { migratedFrom: le.id },
          });
          size = Buffer.byteLength(detail.content || '', 'utf8');
        } else {
          const srcPath = legacyStore.resolveOpenablePath(le.id);
          const imported = await secureStore.importFile(srcPath, {
            name: detail.name || '',
          });
          newId = imported.id;
          sha = imported.meta.plainSha256;
          size = imported.meta.size;
          // 旧库加密条目时，resolveOpenablePath 会在系统临时区落明文，迁移完立即清理
          if (detail.encrypted) { try { fs.unlinkSync(srcPath); } catch (_) {} }
        }

        state.items[le.id] = { newId, kind: detail.kind, status: 'sealed', sha, size };
        state.sealed = countByStatus(state, 'sealed') + countByStatus(state, 'verified');
        save(state);

        if (verify) {
          state.status = 'verifying';
          await verifyItem(state, le.id);
          state.status = 'running';
          state.verified = countByStatus(state, 'verified');
          save(state);
        }
      } catch (err) {
        state.failed++;
        state.errors.push({ id: le.id, error: err.code || err.message, at: new Date().toISOString() });
        save(state);
      }

      if (onProgress) onProgress({ done: index, total: legacy.length, current: le.id });
    }

    // 终态
    state.finishedAt = new Date().toISOString();
    if (state.failed === 0) {
      state.status = 'done';
    } else {
      state.status = Object.values(state.items).some(i => i.status !== 'verified' && verify) ||
                     countDone(state) < state.total ? 'failed' : 'done';
      if (countDone(state) >= state.total) state.status = 'done';
    }
    save(state);

    try { session.cleanup(); } catch (_) {}
    return getInfo(state);
  }

  /** 解封复核：重新导出到隔离临时区，比对 SHA-256 与大小，完成后立即删除明文 */
  async function verifyItem(state, legacyId) {
    const rec = state.items[legacyId];
    if (rec.kind === 'note') {
      const meta = secureStore.getEntry(rec.newId);
      const ok = meta && meta.migratedFrom === legacyId;
      if (!ok) throw Object.assign(new Error('VERIFY_FAILED'), { code: 'VERIFY_FAILED' });
      rec.status = 'verified';
      return;
    }
    const ext = '';
    const tmp = session.tempFile(ext);
    session.register(tmp, rec.newId, 'verify');
    try {
      const res = await secureStore.exportFile(rec.newId, tmp);
      if (rec.sha && res.plainSha256 !== rec.sha) {
        throw Object.assign(new Error('VERIFY_HASH_MISMATCH'), { code: 'VERIFY_HASH_MISMATCH' });
      }
      if (rec.size && res.size !== rec.size) {
        throw Object.assign(new Error('VERIFY_SIZE_MISMATCH'), { code: 'VERIFY_SIZE_MISMATCH' });
      }
      rec.status = 'verified';
    } finally {
      session.release(tmp);
    }
  }

  function countByStatus(state, status) {
    return Object.values(state.items).filter(i => i.status === status).length;
  }

  /** 迁移完成后的处理报告（不触碰旧库） */
  function report() {
    const state = load();
    return {
      status: state.status,
      sourceRoot: state.sourceRoot,
      targetRoot: state.targetRoot,
      total: state.total,
      migrated: countDone(state),
      verified: state.verified,
      failed: state.failed,
      mapping: Object.entries(state.items).map(([legacyId, v]) => ({
        legacyId, newId: v.newId, kind: v.kind, status: v.status,
      })),
      errors: state.errors,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      note: '旧库未被修改或删除，可在确认无误后手动处置。',
    };
  }

  return { plan, run, getState, report };
}

module.exports = { createVaultMigrator };
