'use strict';

/**
 * DshConfigSync —— Memora 设置变更后，把最新解析配置同步到 dsh 运行态。
 *
 * 背景：dsh 的 key/model/baseURL 解析在主进程 getDSHConfig()（回退链：
 * dsh 专属配置 → Memora LLM 配置）。无论用户保存的是 dsh 面板还是 LLM 面板，
 * 都需要让已运行的 dsh SDK 运行时与 Web 工作台重新读取配置：
 *   1. SDK 运行时（dsh:invoke 懒启动的 DshRuntime 单例）：关闭并置空，
 *      下次 invoke 时按新配置启动；
 *   2. Web 工作台（独立 node 子进程，env 在 spawn 时固化）：运行中则 stop 后
 *      以新 env/settings.yaml 重新拉起；未运行则不动（下次打开自然用新配置）。
 *
 * 防抖：设置弹窗「保存」会在同一轮内连续写 LLM 配置和 dsh 配置（两次触发），
 * 合并为延迟窗口后的一次重启，避免工作台短时间内反复重载。
 *
 * 纯依赖注入：不 require 主入口，所有运行态单例经 deps getter 实时获取。
 */

const DEFAULT_DEBOUNCE_MS = 1200;

function createDshConfigSync(deps) {
  const {
    getRuntime, // () => DshRuntime | null
    setRuntime, // (rt|null) => void
    getWebServer, // () => DshWebServer | null
    restartWeb, // async () => 重新拉起 Web 工作台
    onWarn, // (msg: string) => void，可选
    debounceMs = DEFAULT_DEBOUNCE_MS,
  } = deps || {};

  let timer = null;

  function warn(msg) {
    try { (onWarn || console.warn)(msg); } catch (_) {}
  }

  /** 立即执行一次同步（关闭 SDK 运行时；Web 运行中则重启） */
  async function flush() {
    // SDK 运行时：env 在进程启动时固化，只能整体关闭，下轮 invoke 懒启动
    try {
      const rt = getRuntime ? getRuntime() : null;
      if (rt) {
        try { await rt.shutdown(); } catch (e) { warn(`[DSH-SYNC] 运行时关闭失败: ${e.message}`); }
        setRuntime(null);
      }
    } catch (e) { warn(`[DSH-SYNC] 运行时同步异常: ${e.message}`); }

    // Web 工作台：仅在 running/starting 时重启，避免无谓拉起
    try {
      const ws = getWebServer ? getWebServer() : null;
      if (ws && (ws.state === 'running' || ws.state === 'starting')) {
        await restartWeb();
      }
    } catch (e) { warn(`[DSH-SYNC] Web 工作台重启失败: ${e.message}`); }
  }

  /** 配置变更入口（可 await；防抖窗口结束后执行实际同步） */
  function applyConfigChange() {
    if (timer) clearTimeout(timer);
    return new Promise((resolve) => {
      timer = setTimeout(() => {
        timer = null;
        flush().then(resolve, () => resolve());
      }, debounceMs);
    });
  }

  /** 应用退出前可调用：取消挂起的防抖任务 */
  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { applyConfigChange, flush, cancel };
}

module.exports = { createDshConfigSync, DEFAULT_DEBOUNCE_MS };
