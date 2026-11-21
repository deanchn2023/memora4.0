'use strict';

/**
 * 归档索引队列消费者（主进程）
 *
 * 每 5 秒检查 DoubaoWork/.archive-queue.jsonl：
 *   - 有待索引请求 → 把 DoubaoWork 作为文档库根（幂等）+ 只扫描该根
 *   - 成功后清空队列；失败保留，下轮重试
 */

const queue = require('./queue');
const workspace = require('./workspace');
const { indexRoot } = require('../../src/doclib/doclibIndexRoot');

let timer = null;
let busy = false;

async function flush(deps = {}) {
  if (busy) return null;
  const pending = queue.readAll();
  if (!pending.length) return null;

  busy = true;
  try {
    const store = deps.getStore && deps.getStore();
    if (!store) return null;
    const result = await indexRoot(store, workspace.getRoot());
    queue.clear();
    (deps.log || console).log(`[DoubaoCLI] 已索引 ${result.indexed}/${result.total} 个文件`);
    return result;
  } catch (e) {
    (deps.log || console).warn('[DoubaoCLI] 归档索引失败:', e.message);
    return null;
  } finally {
    busy = false;
  }
}

function start(deps = {}) {
  if (timer) return { started: true, already: true };
  workspace.ensureRoot();
  timer = setInterval(() => { flush(deps).catch(() => {}); }, deps.intervalMs || 5000);
  (deps.log || console).log('[DoubaoCLI] 归档索引监听已启动');
  return { started: true };
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, flush };
