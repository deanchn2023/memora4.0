'use strict';

/**
 * 豆包任务状态机（纯逻辑，无 IO）
 *
 * baseline → tracking：新会话首次出现且 running，或基线会话由空闲转为运行
 * tracking → done：连续 2 次采样 running === false（触发一次完成事件）
 * done → tracking：该会话再次运行（清除旧完成标记）
 * 采集失败：不推断完成（由上层保持原状态）
 *
 * 同一次完成的上报去重由 store（sessionId + stoppedAt 2s 窗口）负责。
 */

const DONE_EXPIRE_MS = 2 * 60 * 60 * 1000;
const MISSING_PRUNE = 300;

function _newRecord(task, at, phase) {
  return {
    id: String(task.id),
    title: task.title || String(task.id),
    phase,
    stoppedCount: 0,
    stoppedAt: null,
    doneAt: null,
    elapsed: task.elapsed != null ? task.elapsed : null,
    turns: task.turns != null ? task.turns : null,
    artifacts: Array.isArray(task.artifacts) ? task.artifacts.slice(0, 12) : [],
    lastSeenAt: at,
    missing: 0,
  };
}

function createState(options = {}) {
  const stopConfirm = options.stopConfirm || 2;
  const doneExpireMs = options.doneExpireMs || DONE_EXPIRE_MS;
  let sessions = new Map();
  let initialized = false;

  /**
   * 观察一轮任务列表
   * @param {Array|null} tasks null 表示本轮采集无效
   * @param {number} at 采样时间
   */
  function observe(tasks, at) {
    const nowAt = at || Date.now();
    const events = [];
    if (!Array.isArray(tasks)) return { events, unknown: true };

    const seen = new Set();
    if (!initialized) {
      for (const task of tasks) {
        if (!task || !task.id) continue;
        sessions.set(String(task.id), _newRecord(task, nowAt, 'baseline'));
        seen.add(String(task.id));
      }
      initialized = true;
      return { events, unknown: false, baseline: true };
    }

    for (const task of tasks) {
      if (!task || !task.id) continue;
      const id = String(task.id);
      seen.add(id);
      let rec = sessions.get(id);

      if (!rec) {
        // 新会话本轮只建立记录，不判定完成
        sessions.set(id, _newRecord(task, nowAt, task.running ? 'tracking' : 'baseline'));
        continue;
      }

      rec.lastSeenAt = nowAt;
      rec.missing = 0;
      if (task.title) rec.title = task.title;
      if (task.elapsed != null) rec.elapsed = task.elapsed;
      if (task.turns != null) rec.turns = task.turns;
      if (Array.isArray(task.artifacts) && task.artifacts.length) rec.artifacts = task.artifacts.slice(0, 12);

      if (rec.phase === 'done') {
        if (task.running) {
          rec.phase = 'tracking';
          rec.stoppedCount = 0;
          rec.stoppedAt = null;
          rec.doneAt = null;
        } else if (rec.doneAt && nowAt - rec.doneAt > doneExpireMs) {
          rec.phase = 'baseline';
          rec.doneAt = null;
        }
        continue;
      }

      if (task.running) {
        rec.phase = 'tracking';
        rec.stoppedCount = 0;
        rec.stoppedAt = null;
        continue;
      }

      if (rec.phase === 'baseline') continue;

      if (rec.phase === 'tracking') {
        rec.stoppedCount += 1;
        if (rec.stoppedCount >= stopConfirm) {
          rec.phase = 'done';
          rec.doneAt = nowAt;
          rec.stoppedAt = nowAt;
          events.push({
            sessionId: rec.id,
            title: rec.title || rec.id,
            stoppedAt: nowAt,
            elapsed: rec.elapsed,
            turns: rec.turns,
            artifacts: rec.artifacts || [],
          });
        }
      }
    }

    for (const [id, rec] of sessions) {
      if (seen.has(id)) continue;
      rec.missing += 1;
      // 长期消失的已完成/基线会话清理；tracking 保留，避免侧栏分页被误判为停止
      if (rec.missing > MISSING_PRUNE && rec.phase !== 'tracking') sessions.delete(id);
    }

    return { events, unknown: false };
  }

  /** 当前被跟踪（运行中）的会话数 */
  function pending() {
    let count = 0;
    for (const rec of sessions.values()) {
      if (rec.phase === 'tracking') count += 1;
    }
    return count;
  }

  function snapshot() {
    const out = {};
    for (const [id, rec] of sessions) out[id] = { ...rec };
    return { initialized, sessions: out };
  }

  function hydrate(snap) {
    if (!snap || typeof snap !== 'object' || !snap.sessions) return;
    sessions = new Map();
    const staleMs = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    for (const [id, rec] of Object.entries(snap.sessions)) {
      if (!rec || !rec.phase) continue;
      if (rec.lastSeenAt && nowMs - rec.lastSeenAt > staleMs) continue;
      sessions.set(id, { ...rec, id: rec.id || id });
    }
    initialized = !!snap.initialized && sessions.size > 0;
  }

  function reset() {
    sessions = new Map();
    initialized = false;
  }

  return { observe, pending, snapshot, hydrate, reset };
}

module.exports = { createState };
