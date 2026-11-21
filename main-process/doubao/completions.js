'use strict';

/**
 * 豆包任务完成处理
 *
 * 从 service.js 抽出的业务编排：去重落库 → 产物归档 → 写记事本 → 持久化 → 提醒。
 * 依赖全部通过 createCompletions(deps) 注入，不读写主入口作用域。
 */
function createCompletions(options = {}) {
  const getStore = options.getStore;
  const getSink = options.getSink;
  const archive = options.archive || null;
  const dayLabel = options.dayLabel || (() => '');
  const log = options.log || console;
  const persistSessions = options.persistSessions || function () {};
  const remind = options.remind || function () {};
  const onNoteId = options.onNoteId || function () {};

  async function handle(events) {
    const store = getStore && getStore();
    const sink = getSink && getSink();
    if (!store || !sink) return;

    const day = dayLabel();
    if (store.get().date !== day) store.resetDay(day);

    const fresh = [];
    for (const ev of events || []) {
      const stoppedAt = ev.stoppedAt || Date.now();
      const key = `${ev.sessionId}|${Math.floor(stoppedAt / 2000)}`;
      if (store.hasReported(key)) continue;
      store.markReported(key, stoppedAt);
      const entry = {
        sessionId: ev.sessionId,
        title: ev.title || ev.sessionId,
        stoppedAt,
        elapsedMs: ev.elapsed != null ? ev.elapsed : null,
        turns: ev.turns != null ? ev.turns : null,
        artifacts: Array.isArray(ev.artifacts) ? ev.artifacts.slice(0, 12) : [],
        recordedAt: Date.now(),
      };
      store.addEntry(entry);
      fresh.push(entry);
    }
    if (!fresh.length) return;

    // 产物归档：默认到飞书云盘「Agent归档」，失败不阻断后续记事本写入
    if (archive) {
      let changed = false;
      for (const entry of fresh) {
        try {
          const result = await archive(entry);
          if (result && result.changed) changed = true;
        } catch (e) {
          try { log.warn('[DoubaoPet] archive failed:', e.message); } catch (_) {}
        }
      }
      if (changed) store.update({ entries: store.get().entries });
    }

    // 记事本写入异常不能吞掉提醒：已完成事件在状态机里不会重复产出，必须在任何情况下都提醒
    let upsert = { ok: false, reason: 'exception' };
    try {
      upsert = sink.upsert({
        day,
        entries: store.get().entries,
        noteId: store.get().noteId,
      });
    } catch (e) {
      upsert = { ok: false, reason: (e && e.message) || 'exception' };
    }
    if (upsert.ok && upsert.noteId) {
      store.setNoteId(upsert.noteId);
      onNoteId(upsert.noteId);
      try { log.log('[DoubaoPet] note updated:', upsert.noteId, '| new:', fresh.length); } catch (_) {}
    } else {
      try { log.warn('[DoubaoPet] note upsert failed:', upsert.reason); } catch (_) {}
    }
    try { persistSessions(); } catch (_) {}
    remind(fresh);
  }

  return { handle };
}

module.exports = { createCompletions };
