'use strict';

/**
 * 小忆速记 IPC（knowledge:*）
 *
 * 只做通道接线；引擎实现在 main-process/knowledge/engine.js。
 * 入口不 require 主入口，依赖经参数注入。
 */

const { ipcMain } = require('electron');
const engine = require('../knowledge/engine');

const CH_ASK_DOUBAO = 'knowledge:ask-doubao';

function registerKnowledgeIPC(deps) {
  const { log = console } = deps || {};

  ipcMain.handle(CH_ASK_DOUBAO, async (_e, p) => {
    try {
      return await engine.askDoubao(p || {});
    } catch (e) {
      log.warn('[Knowledge] ask-doubao failed:', e.message);
      return { success: false, error: 'DOUBAO_RUN_FAILED', hint: e.message };
    }
  });

  return function dispose() {
    ipcMain.removeHandler(CH_ASK_DOUBAO);
  };
}

module.exports = { registerKnowledgeIPC };
