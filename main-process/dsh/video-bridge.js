'use strict';

/**
 * 视频素材解析 → dsh 轮次适配器
 *
 * 与主对话共用同一个 DSH 运行时，因此：
 * - 有进行中的对话轮次时直接返回 DSH_BUSY，不抢占用户会话；
 * - 结果从 sink 的 done.result 收集，不向主窗口广播；
 * - 失败只返回结构化错误，不抛出到 IPC 层。
 */

function createVideoDshRunner({ getTurnService, log } = {}) {
  const logger = log && typeof log.error === 'function' ? log : console;

  return async function runVideoDsh(payload) {
    let service;
    try {
      service = typeof getTurnService === 'function' ? getTurnService() : null;
    } catch (e) {
      logger.error('[VideoDsh] 获取 dsh 服务失败:', e && e.message);
      return { success: false, code: 'DSH_UNAVAILABLE', error: '豆包工作（dsh）服务不可用' };
    }
    if (!service) return { success: false, code: 'DSH_UNAVAILABLE', error: '豆包工作（dsh）服务不可用' };
    if (typeof service.isTurnActive === 'function' && service.isTurnActive()) {
      return { success: false, code: 'DSH_BUSY', error: '豆包工作正在处理其他任务，请稍后再试' };
    }

    let text = '';
    let failure = '';
    let result;
    try {
      result = await service.runTurn({
        message: payload && payload.message,
        attachments: (payload && payload.attachments) || [],
        systemRole: (payload && payload.systemRole) || '',
        workdir: (payload && payload.workdir) || undefined,
        sink: (ev) => {
          if (!ev) return;
          if (ev.event === 'delta' && ev.content) text += ev.content;
          if (ev.event === 'done') {
            if (typeof ev.result === 'string' && ev.result.trim()) text = ev.result;
          }
          if (ev.event === 'error') failure = String(ev.error || 'DSH 执行失败');
        },
        onState: () => {}
      });
    } catch (e) {
      return { success: false, code: 'DSH_FAILED', error: (e && e.message) || '豆包工作执行失败' };
    }

    if (!result || !result.success) {
      return { success: false, code: 'DSH_FAILED', error: (result && result.error) || '豆包工作执行失败' };
    }
    if (failure) return { success: false, code: 'DSH_FAILED', error: failure };
    const output = String(text || '').trim();
    if (!output) return { success: false, code: 'DSH_EMPTY', error: '豆包工作没有返回可用内容' };
    return { success: true, text: output };
  };
}

module.exports = { createVideoDshRunner };
