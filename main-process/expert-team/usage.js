'use strict';

/**
 * 豆姐使用记录
 *
 * 记录「每天用了哪些豆姐」并提供近 7 / 14 天聚合，供助理生成每日 8 人计划。
 * 只保留最近 60 天，避免文件无限增长。
 */

const { FILES } = require('./store');

const KEEP_DAYS = 60;

function dateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function shiftKey(baseKey, offset) {
  const [y, m, d] = String(baseKey).split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + offset);
  return dateKey(dt);
}

function emptyState() {
  return { version: 1, days: {}, roles: {}, updatedAt: null };
}

function createUsage({ store, now = () => new Date() } = {}) {
  let cache = null;

  function load() {
    if (cache) return cache;
    const data = store.readJson(FILES.usage, null);
    cache = data && typeof data === 'object' ? data : emptyState();
    if (!cache.days || typeof cache.days !== 'object') cache.days = {};
    if (!cache.roles || typeof cache.roles !== 'object') cache.roles = {};
    return cache;
  }

  function persist() {
    const data = load();
    data.updatedAt = now().toISOString();
    store.writeJson(FILES.usage, data);
  }

  /** 记录一次使用：trigger（真正派单）/ summon（点名） */
  function record(roleId, meta = {}) {
    const id = String(roleId || '');
    if (!id) return null;
    const at = now();
    const key = dateKey(at);
    const data = load();
    const day = data.days[key] || (data.days[key] = {});
    const item = day[id] || (day[id] = { count: 0, lastAt: null, taskIds: [] });
    item.count += 1;
    item.lastAt = at.toISOString();
    item.source = meta.source || item.source || 'trigger';
    if (meta.taskId) {
      item.taskIds.push(String(meta.taskId));
      if (item.taskIds.length > 20) item.taskIds = item.taskIds.slice(-20);
    }
    const role = data.roles[id] || (data.roles[id] = { total: 0, lastUsedAt: null });
    role.total += 1;
    role.lastUsedAt = item.lastAt;
    if (meta.ok === false) role.fail = (role.fail || 0) + 1;
    else if (meta.ok === true) role.success = (role.success || 0) + 1;
    prune(data, at);
    persist();
    return { date: key, count: item.count };
  }

  function prune(data, at) {
    const oldest = shiftKey(dateKey(at), -KEEP_DAYS);
    for (const key of Object.keys(data.days)) {
      if (key < oldest) delete data.days[key];
    }
  }

  function getDay(key) {
    return load().days[key] || {};
  }

  function getToday() {
    return getDay(dateKey(now()));
  }

  /** 近 N 天每个角色的累计次数 */
  function countRange(roleId, days, todayKey) {
    const data = load();
    let sum = 0;
    for (let i = 0; i < days; i += 1) {
      const day = data.days[shiftKey(todayKey, -i)];
      if (day && day[roleId]) sum += Number(day[roleId].count) || 0;
    }
    return sum;
  }

  /**
   * @returns {{todayKey:string, today:object, days:Array, roles:Array, totalToday:number}}
   */
  function getStats() {
    const data = load();
    const todayKey = dateKey(now());
    const roleIds = new Set(Object.keys(data.roles));
    Object.keys(getDay(todayKey)).forEach((id) => roleIds.add(id));
    const roles = [];
    for (const id of roleIds) {
      const meta = data.roles[id] || {};
      roles.push({
        roleId: id,
        countToday: Number((getDay(todayKey)[id] || {}).count) || 0,
        count7: countRange(id, 7, todayKey),
        count14: countRange(id, 14, todayKey),
        total: Number(meta.total) || 0,
        lastUsedAt: meta.lastUsedAt || null,
        lastAtToday: (getDay(todayKey)[id] || {}).lastAt || null,
      });
    }
    const days = [];
    for (let i = 0; i < 14; i += 1) {
      const key = shiftKey(todayKey, -i);
      const day = data.days[key] || {};
      days.push({
        date: key,
        total: Object.values(day).reduce((sum, v) => sum + (Number(v.count) || 0), 0),
        counts: Object.fromEntries(Object.entries(day).map(([id, v]) => [id, Number(v.count) || 0])),
      });
    }
    return {
      todayKey,
      today: getDay(todayKey),
      days,
      roles,
      totalToday: Object.values(getDay(todayKey)).reduce((sum, v) => sum + (Number(v.count) || 0), 0),
    };
  }

  function reset() {
    cache = emptyState();
    persist();
    return cache;
  }

  return { dateKey, record, getDay, getToday, getStats, reset };
}

module.exports = { createUsage, dateKey, shiftKey };
