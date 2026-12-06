'use strict';

/**
 * 应用重启后的任务恢复：学习中断回到 done，可再次发起；其它任务标记 interrupted。
 */

function createRecover({ store, persist }) {
  return function recover() {
    const list = store.listJobs(100);
    let changed = false;
    for (const job of list) {
      if (!['queued', 'running', 'canceling'].includes(job.status)) continue;
      if (job.learning && job.learning.status === 'running') {
        job.learning.status = 'failed';
        job.learning.error = 'INTERRUPTED';
        job.status = 'done';
        job.phase = 'done';
        job.message = '应用已重启，学习中断，可再次发起学习';
        job.finishedAt = Date.now();
        persist(job);
        changed = true;
        continue;
      }
      job.status = 'interrupted';
      job.phase = 'interrupted';
      job.message = '应用已重启，任务中断，可重新发起';
      job.finishedAt = Date.now();
      persist(job);
      changed = true;
    }
    return changed;
  };
}

module.exports = { createRecover };
