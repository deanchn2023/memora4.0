'use strict';

/**
 * 全局轮次串行队列
 *
 * DshRuntime 是全局单实例，同一时刻只能跑一轮 prompt；
 * 主窗口对话 / 小忆面板对话 / 待办执行必须共享同一个 FIFO 队列。
 * 只做排队与取消，不关心业务；依赖由调用方以 run 回调传入。
 */

function createSessionQueue() {
  let tail = Promise.resolve();
  let seq = 0;
  const entries = [];

  function pendingCount() {
    return entries.filter((e) => !e.started && !e.cancelled).length;
  }

  /**
   * @param {(entry:object)=>Promise<any>} run
   * @param {object} [meta]
   * @returns {{id:number, promise:Promise<any>, cancel:Function, ahead:Function}}
   */
  function enqueue(run, meta) {
    const id = ++seq;
    const entry = {
      id,
      meta: meta || {},
      started: false,
      cancelled: false,
      ahead: () => entries.filter((e) => e.id < id && !e.started && !e.cancelled).length,
      cancel: () => {
        if (entry.started) return false;
        entry.cancelled = true;
        return true;
      },
    };
    entries.push(entry);

    const prev = tail;
    const promise = new Promise((resolve) => {
      tail = prev.then(async () => {
        if (entry.cancelled) {
          resolve({ cancelled: true });
          return;
        }
        entry.started = true;
        try {
          resolve(await run(entry));
        } catch (e) {
          resolve({ error: (e && e.message) || String(e) });
        } finally {
          entry.started = false;
          const i = entries.indexOf(entry);
          if (i >= 0) entries.splice(i, 1);
        }
      });
    });

    entry.promise = promise;
    // 队列上限保护：超过 3 个排队项时，调用方应提示「前面还有 N 个」
    return entry;
  }

  function clear() {
    for (const e of entries) {
      if (!e.started) e.cancelled = true;
    }
    entries.length = 0;
  }

  return { enqueue, pendingCount, clear };
}

module.exports = { createSessionQueue };
