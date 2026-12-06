'use strict';

/**
 * 视频素材解析执行器：默认豆包工作，失败时回退 dsh。
 *
 * 两个执行器入参一致：{ message, systemRole, attachments }。
 * 任一方成功即返回其文本，并标注 provider；都失败时合并错误原因。
 */

const { createVideoDoubaoRunner } = require('../doubao-cli/video-bridge');
const { createVideoDshRunner } = require('../dsh/video-bridge');

async function attempt(run, payload) {
  try {
    const res = await run(payload);
    if (res && typeof res === 'object') return res;
    return { success: false, error: '执行器没有返回结果' };
  } catch (e) {
    return { success: false, error: (e && e.message) || '执行器异常' };
  }
}

function createVideoMaterialRunner({ getTurnService, log } = {}) {
  const doubao = createVideoDoubaoRunner({ log });
  const dsh = createVideoDshRunner({ getTurnService, log });

  return async function runMaterial(payload) {
    const first = await attempt(doubao, payload);
    if (first.success) return Object.assign({}, first, { provider: 'doubao' });

    const second = await attempt(dsh, payload);
    if (second.success) return Object.assign({}, second, { provider: 'dsh' });

    const reason = [first.error, second.error].filter(Boolean).join('；') || '素材解析不可用';
    return { success: false, code: 'MATERIAL_FAILED', error: reason };
  };
}

module.exports = { createVideoMaterialRunner };
