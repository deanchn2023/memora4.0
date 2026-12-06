'use strict';

/**
 * DeckCraft 主进程入口（装配层）
 * 具体实现：store.js（存储）、jobs.js（队列/CLI/进度）、ipc.js（通道）。
 */

module.exports = require('./ipc');
