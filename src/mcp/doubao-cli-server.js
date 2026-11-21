#!/usr/bin/env node
'use strict';

/**
 * 豆包 CLI MCP Server（stdio）
 *
 * 把小忆的编排意图翻译成豆包 CLI 非交互调用：
 *   status / sessions / list / run / resume / wait / cancel / artifacts / archive
 *
 * 运行在独立 Node 子进程（DSH 通过 cordis.patch.yml 挂接），
 * 不依赖 electron，也不直接改文档库索引——归档只写队列，由主进程索引。
 */

const MCPBaseServer = require('./mcp-base');
const locate = require('../../main-process/doubao-cli/locate');
const workspace = require('../../main-process/doubao-cli/workspace');
const tasks = require('../../main-process/doubao-cli/tasks');
const runner = require('../../main-process/doubao-cli/runner');
const archive = require('../../main-process/doubao-cli/archive');

const TASK_ID_SCHEMA = {
  type: 'object',
  properties: {
    taskId: { type: 'string', description: '任务 ID（doubao_cli_run 返回值中的 task.id）' },
  },
  required: ['taskId'],
};

class DoubaoCliServer extends MCPBaseServer {
  constructor() {
    super('memora-doubao-cli', '1.0.0');
  }

  registerTools() {
    this.registerTool(
      {
        name: 'doubao_cli_status',
        description: '检查豆包 CLI 是否安装/已登录，返回版本、可执行文件路径、工作区、当前并发任务数。只读。',
        inputSchema: { type: 'object', properties: {}, required: [] },
      },
      async () => {
        const st = locate.getStatus();
        return this.jsonResult({
          installed: st.installed,
          version: st.version,
          bin: st.bin,
          loggedIn: st.loggedIn,
          loginDirExists: st.loginDirExists,
          error: st.error,
          authError: st.authError,
          workRoot: workspace.getRoot(),
          running: runner.runningIds(),
          maxConcurrent: runner.MAX_CONCURRENT,
          taskCount: workspace.listTaskDirs(1000).length,
        });
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_sessions',
        description: '运行 doubao --list，返回豆包 CLI 的会话列表原始文本（sessionId + 标题）。注意：CLI 不提供历史对话正文。',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: '仅作提示，CLI 输出后由调用方截取，默认 50' },
          },
          required: [],
        },
      },
      async (args) => {
        const r = locate.listSessions(args || {});
        return this.jsonResult({
          ok: r.ok,
          raw: r.raw,
          note: '若需旧会话的具体产出，用 doubao_cli_resume 让豆包复述；CLI 未暴露结构化历史导出。',
        });
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_list',
        description: '列出 Memora 记录的豆包 CLI 任务（新→旧），含状态、耗时、产物数量、任务目录。',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: '返回条数，默认 20，最大 100' },
          },
          required: [],
        },
      },
      async (args) => {
        return this.jsonResult({ tasks: runner.listTasks((args && args.limit) || 20) });
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_run',
        description:
          '在隔离工作区执行一次豆包 CLI 非交互任务（doubao -p）。默认立即返回 taskId，' +
          '用 doubao_cli_wait 等待结果；也可传 wait=true 一次等完。cwd 必须位于豆包工作区内。',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: '任务提示词（必填）' },
            title: { type: 'string', description: '任务标题，用于目录名与检索' },
            cwd: { type: 'string', description: '工作目录；缺省为任务自己的 workspace/。必须在豆包工作区内' },
            model: { type: 'string', description: '模型 ID 或名称；缺省用豆包 CLI 默认模型' },
            permissionMode: {
              type: 'string',
              description: '权限模式；非交互默认 always_allow（仅限专用工作区）',
              enum: ['ask_always', 'ask_risky', 'always_allow'],
            },
            timeoutMs: { type: 'number', description: '任务超时毫秒，默认 600000，最大 1800000' },
            wait: { type: 'boolean', description: '是否同步等待任务结束，默认 false' },
            waitTimeoutMs: { type: 'number', description: 'wait=true 时的等待上限，默认 600000' },
          },
          required: ['prompt'],
        },
      },
      async (args) => {
        const res = await runner.run(args || {});
        if (!res.ok) return this.errorResult(`${res.error}${res.hint ? ': ' + res.hint : ''}`);
        if (args.wait === true) {
          const w = await runner.wait(res.task.id, args.waitTimeoutMs);
          return this.jsonResult(w);
        }
        return this.jsonResult(res);
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_resume',
        description: '在指定豆包会话上续跑（doubao --resume <sessionId> -p）。用于追问或让豆包复述旧任务产出。',
        inputSchema: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: 'doubao --list 返回的会话 ID' },
            prompt: { type: 'string', description: '续跑提示词' },
            title: { type: 'string', description: '任务标题' },
            cwd: { type: 'string', description: '工作目录；必须在豆包工作区内' },
            permissionMode: {
              type: 'string',
              enum: ['ask_always', 'ask_risky', 'always_allow'],
            },
            wait: { type: 'boolean', description: '是否同步等待，默认 false' },
            timeoutMs: { type: 'number', description: '超时毫秒' },
          },
          required: ['sessionId', 'prompt'],
        },
      },
      async (args) => {
        const res = await runner.run({
          ...(args || {}),
          sessionId: args.sessionId,
        });
        if (!res.ok) return this.errorResult(`${res.error}${res.hint ? ': ' + res.hint : ''}`);
        if (args.wait === true) {
          return this.jsonResult(await runner.wait(res.task.id, args.waitTimeoutMs));
        }
        return this.jsonResult(res);
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_wait',
        description: '等待任务结束，返回最终状态、退出码、耗时与产物清单。超时只返回当前状态，不取消任务。',
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string', description: '任务 ID' },
            timeoutMs: { type: 'number', description: '等待上限，默认 600000，最大 1800000' },
          },
          required: ['taskId'],
        },
      },
      async (args) => this.jsonResult(await runner.wait(args.taskId, args.timeoutMs))
    );

    this.registerTool(
      {
        name: 'doubao_cli_cancel',
        description: '取消正在运行的豆包 CLI 任务（先 SIGTERM，3 秒后 SIGKILL 进程组）。',
        inputSchema: TASK_ID_SCHEMA,
      },
      async (args) => {
        const r = runner.cancel(args.taskId);
        return r.ok ? this.jsonResult(r) : this.errorResult(r.error || 'cancel failed');
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_artifacts',
        description: '读取任务产物清单（相对路径、大小、sha256）与任务状态，并返回档案文件路径。',
        inputSchema: TASK_ID_SCHEMA,
      },
      async (args) => {
        const found = runner.getTask(args.taskId);
        if (!found) return this.errorResult('任务不存在: ' + args.taskId);
        const items = found.taskDir ? tasks.readArtifacts(found.taskDir) : [];
        return this.jsonResult({
          task: found.task,
          running: found.running,
          taskDir: found.taskDir,
          artifacts: items,
          files: found.taskDir
            ? {
                task: `${found.taskDir}/task.json`,
                prompt: `${found.taskDir}/prompt.md`,
                output: `${found.taskDir}/output.md`,
                stderr: `${found.taskDir}/stderr.log`,
                summary: `${found.taskDir}/summary.md`,
                artifacts: `${found.taskDir}/artifacts.json`,
              }
            : null,
        });
      }
    );

    this.registerTool(
      {
        name: 'doubao_cli_archive',
        description:
          '归档任务：补齐 summary.md 并加入文档库索引队列（主进程 5 秒内把 DoubaoWork 加入文档库并索引）。任务运行中不可归档。',
        inputSchema: TASK_ID_SCHEMA,
      },
      async (args) => {
        const r = archive.archiveTask(args.taskId);
        if (!r.ok) {
          if (r.error === 'RUNNING') return this.errorResult('任务仍在运行，请先 doubao_cli_wait 或 doubao_cli_cancel');
          if (r.error === 'NOT_FOUND') return this.errorResult('任务不存在: ' + args.taskId);
          return this.errorResult(r.error + (r.message ? ': ' + r.message : ''));
        }
        return this.jsonResult({
          ...r,
          note: '文档库索引由 Memora 主进程异步完成；未启动主进程时会在下次启动后补索引。',
        });
      }
    );
  }
}

const server = new DoubaoCliServer();
server.registerTools();
server.start('stdio');
