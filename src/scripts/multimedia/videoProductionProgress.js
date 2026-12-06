/**
 * 制作进度增量合并
 *
 * 主进程广播的 messages / activities / artifacts 都带稳定 id；
 * 这里按 id 合并去重，避免每 5 秒把同一条消息追加成新条目。
 */
(function () {
  'use strict';

  const CAPS = { messages: 200, activities: 100, artifacts: 40 };

  function hasText(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function mergeList(project, key, incoming) {
    if (!Array.isArray(incoming) || !incoming.length) return;
    const list = Array.isArray(project[key]) ? project[key] : (project[key] = []);
    const index = new Map();
    list.forEach((item, position) => {
      if (item && item.id) index.set(String(item.id), position);
    });
    for (const item of incoming) {
      if (!item || typeof item !== 'object' || !hasText(item.id)) continue;
      const id = String(item.id);
      const position = index.get(id);
      if (position == null) {
        index.set(id, list.length);
        list.push(Object.assign({}, item));
        continue;
      }
      const previous = list[position] || {};
      const next = Object.assign({}, previous, item);
      // 广播里的消息正文是截断的，不能用短文本覆盖本地已有的全文
      if (key === 'messages' && String(previous.text || '').length > String(item.text || '').length) {
        next.text = previous.text;
      }
      list[position] = next;
    }
    const cap = CAPS[key] || 200;
    if (list.length > cap) list.splice(0, list.length - cap);
  }

  function merge(project, job) {
    if (!project || !job || typeof job !== 'object') return;
    if (job.status) project.status = String(job.status);
    if (job.step != null) project.step = job.step;
    if (job.session && typeof job.session === 'object') {
      project.session = Object.assign({}, project.session || {}, job.session);
    }
    if (job.error && typeof job.error === 'object') project.error = job.error;
    if (job.result !== undefined) project.result = job.result;
    if (job.updatedAt) project.updatedAt = job.updatedAt;
    mergeList(project, 'messages', job.messages);
    mergeList(project, 'activities', job.activities);
    mergeList(project, 'artifacts', job.artifacts);
  }

  window.VideoProductionProgress = { merge };
})();
