'use strict';

/**
 * 把“豆包 CLI 执行”MCP 写入 {dshHome}/cordis.patch.yml 的独立受管块。
 *
 * 与 memora-mcp 块互不影响：小忆通过 memora-doubao 工具直接编排豆包任务，
 * 任务产物统一落在 MEMORA_DOUBAO_WORK_ROOT 下，再由主进程索引进文档库。
 */

const fs = require('fs');
const path = require('path');
const { resolveNodeCommand } = require('../../dsh/dshClient');
const workspace = require('../doubao-cli/workspace');
const { findBinarySync } = require('../doubao-cli/locate');

const BEGIN_MARK = '# >>> memora-doubao-mcp (managed-by-memora)';
const END_MARK = '# <<< memora-doubao-mcp';

/** 打包态 entry 位于 app.asar.unpacked/src/mcp；开发态用源码路径 */
function resolveEntry() {
  const root = path.resolve(__dirname, '..', '..');
  if (/app\.asar/.test(root)) {
    const unpacked = root.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1');
    const candidate = path.join(unpacked, 'src', 'mcp', 'doubao-cli-server.js');
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(root, 'src', 'mcp', 'doubao-cli-server.js');
}

function quote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function ensureDshDoubaoMcp(dshHome) {
  const patchPath = path.join(dshHome, 'cordis.patch.yml');
  const { command, extraEnv } = resolveNodeCommand();
  const entry = resolveEntry();
  const bin = findBinarySync();

  const envLines = [
    `          MEMORA_DOUBAO_WORK_ROOT: ${quote(workspace.getRoot())}`,
  ];
  if (bin) {
    envLines.push(`          MEMORA_DOUBAO_CLI_BIN: ${quote(bin)}`);
  }
  if (extraEnv && extraEnv.ELECTRON_RUN_AS_NODE) {
    envLines.push("          ELECTRON_RUN_AS_NODE: '1'");
  }

  const block = [
    BEGIN_MARK,
    '# 豆包 CLI 执行 MCP —— 任务运行 / 输出捕获 / 产物归档（工作区隔离，默认 always_allow）',
    '- insert:',
    '    - id: mcp-memora-doubao',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: memora-doubao',
    '        transport: stdio',
    `        command: ${quote(command)}`,
    '        args:',
    `          - ${quote(entry)}`,
    '        env:',
    ...envLines,
    '        failOnStartupError: false',
    END_MARK,
    '',
  ].join('\n');

  fs.mkdirSync(dshHome, { recursive: true });
  let existing = '';
  try { existing = fs.readFileSync(patchPath, 'utf8'); } catch (_) {}

  const beginIdx = existing.indexOf(BEGIN_MARK);
  let next = '';
  if (beginIdx >= 0) {
    const endIdx = existing.indexOf(END_MARK, beginIdx);
    if (endIdx >= 0) {
      next = existing.slice(0, beginIdx) + block + existing.slice(endIdx + END_MARK.length + 1);
    } else {
      next = existing + '\n' + block;
    }
  } else {
    next = existing + (existing && !existing.endsWith('\n') ? '\n' : '') + block;
  }

  if (next !== existing) {
    fs.writeFileSync(patchPath, next);
    console.log('[DSH] 豆包 CLI MCP 已挂接（cordis.patch.yml → memora-doubao）');
  }
}

module.exports = { ensureDshDoubaoMcp };
