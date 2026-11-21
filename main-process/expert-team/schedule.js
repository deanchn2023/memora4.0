'use strict';

/**
 * 今日日程（轻量派生）
 *
 * 数据源：Memora tasks 的 dueDate / priority / status。
 * 飞书日历尚未接入，先以任务截止时间作为日程；后续可在此追加日历源。
 */

function startOfDay(d = new Date()) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function parseDate(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t) : null;
}

function hhmm(d) {
  if (!d) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * @param {object} deps
 * @param {()=>Array} deps.getTasks
 * @param {()=>Date} [deps.now]
 */
function createSchedule({ getTasks, now = () => new Date() }) {
  function safeTasks() {
    try {
      const list = typeof getTasks === 'function' ? getTasks() : [];
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function getToday() {
    const today = startOfDay(now());
    const tomorrow = new Date(today.getTime() + 24 * 3600 * 1000);
    const items = [];
    let overdue = 0;
    for (const task of safeTasks()) {
      if (!task || task.status === 'completed') continue;
      const due = parseDate(task.dueDate);
      if (!due) continue;
      const isToday = due >= today && due < tomorrow;
      const isOverdue = due < today;
      if (isOverdue) overdue += 1;
      if (!isToday && !isOverdue) continue;
      items.push({
        id: task.id,
        title: String(task.title || '未命名任务'),
        time: isToday ? hhmm(due) : '已逾期',
        dueDate: due.toISOString(),
        priority: task.priority || 'medium',
        status: task.status || 'pending',
        overdue: isOverdue,
        source: 'task-due',
      });
    }
    items.sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      return String(a.time).localeCompare(String(b.time));
    });
    const pendingToday = items.filter((i) => !i.overdue).length;
    return {
      date: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
      items: items.slice(0, 12),
      total: items.length,
      pendingToday,
      overdue,
      source: 'tasks.dueDate',
    };
  }

  /** 给 LLM 的紧凑文本 */
  function summarize() {
    const day = getToday();
    if (!day.items.length) return '今日没有到期任务。';
    return day.items
      .slice(0, 10)
      .map((i) => `- ${i.time} ${i.title}${i.overdue ? '（逾期）' : ''} [${i.priority}]`)
      .join('\n');
  }

  return { getToday, summarize };
}

module.exports = { createSchedule, startOfDay, parseDate };
