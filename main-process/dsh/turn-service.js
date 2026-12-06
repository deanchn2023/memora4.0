'use strict';

/**
 * DSH 轮次服务（从 main.js 的 dsh:invoke 机械搬迁而来）
 *
 * 目标：主窗口对话 / 小忆面板对话 / 待办执行三个入口共用同一套
 * 启动配置、流式事件与超时处理，避免复制第二套 DSH 代码。
 *
 * 纯依赖注入：不 require 主入口；运行态单例（DshRuntime）经 getter 实时获取。
 * 事件出口统一为 sink(event) 与 onState(kind, active)，由装配层决定发往哪个窗口。
 */

const path = require('path');
const fs = require('fs');
const { app } = require('electron');
const { DshRuntime } = require('../../dsh/dshClient');
const { prepare } = require('../attachments/prepare');

const DSH_TIMEOUT_MS = 20 * 60 * 1000;

function createTurnService(deps) {
  const {
    getConfig,
    getSetting,
    setSetting,
    getRuntime,
    setRuntime,
    ensureProviderRoute,
    ensureHarness,
    ensureMemoraMcp,
    ensureDoubaoMcp,
    ensureMcpClientPlugin,
    ensureSkills,
    searchUsage, // { incr():number, key():string, limit():number }
    getProviderEnv = () => ({}), // 自定义 provider 的 key 兜底（VOCL_API_KEY 等）
    log = console,
  } = deps || {};

  let stopRequested = false;
  let currentSessionId = null;
  let activeSink = null;
  let activeFinish = null;

  function isBusy() {
    return !!(activeFinish || (getRuntime() && getRuntime().running));
  }

  function getSessionId() {
    return currentSessionId;
  }

  function resetSession() {
    currentSessionId = null;
  }

  function buildPrompt(message, attachments, systemRole) {
    let prompt = message;
    if (attachments && attachments.length > 0) {
      const parts = attachments.filter((a) => a && a.textContent)
        .map((a) => `[文件: ${a.name}]\n${a.textContent}`);
      if (parts.length > 0) prompt = parts.join('\n\n') + '\n\n' + prompt;
    }
    // dsh SDK 协议不支持独立 system prompt，拼入消息前部
    if (systemRole) prompt = `${systemRole}\n\n---\n\n${prompt}`;
    return prompt;
  }

  /** 每次 invoke 前幂等确保 dshHome 的路由 / harness / MCP / skills */
  function prepareHome(dshHome, config) {
    try {
      ensureProviderRoute(dshHome, config);
    } catch (e) {
      log.warn('[DSH] 写入 settings.yaml 路由失败:', e.message);
    }
    try {
      // 月度额度已重置（跨月）→ 自动恢复上月因额度用尽而关闭的搜索
      const disabledMonth = getSetting('dsh_search_disabled_month');
      const curMonth = searchUsage.key().replace('dsh_search_usage_', '');
      if (disabledMonth && disabledMonth !== curMonth && getSetting('dsh_search_harness') === false) {
        setSetting('dsh_search_harness', true);
        setSetting('dsh_search_disabled_month', '');
        config.searchHarness = true;
        log.log('[DSH] 豆包搜索月度额度已重置，自动恢复联网搜索');
      }
      ensureHarness(dshHome, config);
    } catch (e) {
      log.warn('[DSH] 配置豆包搜索 Harness 失败:', e.message);
    }
    try {
      ensureMemoraMcp(dshHome);
      if (ensureDoubaoMcp) ensureDoubaoMcp(dshHome);
      ensureMcpClientPlugin(dshHome, 'sdk');
      // 必须在 DshRuntime.start 之前完成：dsh 仅启动时扫描一次 skill 目录
      ensureSkills(dshHome);
    } catch (e) {
      log.warn('[DSH] 挂接 Memora MCP / skills 失败:', e.message);
    }
  }

  /**
   * 执行一轮 DSH 对话。
   * @param {object} p
   * @param {string} p.message
   * @param {Array} [p.attachments]
   * @param {string} [p.sessionId]
   * @param {string} [p.systemRole]
   * @param {string} [p.workdir]
   * @param {(event:object)=>void} [p.sink] 流式事件出口（已注入 sessionId）
   * @param {(kind:string, active:boolean)=>void} [p.onState] 宠物状态映射
   */
  async function runTurn(p) {
    const { message, attachments, sessionId, systemRole, workdir } = p || {};
    const sink = typeof p?.sink === 'function' ? p.sink : () => {};
    const onState = typeof p?.onState === 'function' ? p.onState : () => {};
    const emitState = (kind, active) => {
      try { onState(kind, active); } catch (_) {}
    };

    const config = getConfig();
    if (!message || !message.trim()) return { success: false, error: '消息不能为空' };
    if (!config.apiKey) return { success: false, error: 'API Key 未配置，请先在 DSH 设置中填写' };
    if (config.nodeInfo && config.nodeInfo.warning) return { success: false, error: config.nodeInfo.warning };

    const dshWorkdir = workdir || config.defaultWorkdir;
    try { fs.mkdirSync(dshWorkdir, { recursive: true }); } catch (_) {}
    const dshHome = path.join(app.getPath('userData'), 'dsh-home');
    prepareHome(dshHome, config);

    // 文件 / 文件夹附件复制进工作区，相对路径追加到提示词，DSH 按需读取
    const prepared = prepare(dshWorkdir, attachments, buildPrompt(message, attachments, systemRole));
    if (!prepared.ok) return { success: false, error: prepared.hint || prepared.error };
    const prompt = prepared.prompt;

    let runtime = getRuntime();
    if (!runtime) {
      runtime = new DshRuntime();
      setRuntime(runtime);
    }
    emitState('connecting', true);
    try {
      await runtime.start({
        nodeEnv: {
          DEEPSEEK_API_KEY: config.apiKey,
          MEMORA_DSH_ROUTE_KEY: config.apiKey,
          ...getProviderEnv(),
        },
        dshHome,
        cwd: dshWorkdir,
        provider: config.provider,
        model: config.model,
      });
      emitState('connecting', false);
    } catch (e) {
      emitState('connecting', false);
      emitState('error', true);
      return { success: false, error: `DSH 运行时启动失败: ${e.message}` };
    }

    const rt = runtime;
    stopRequested = false;
    const sid = sessionId || rt.newSessionId();
    currentSessionId = sid;

    const send = (data) => {
      // 整轮（含中止）正常结束 → 退出各工作态（error 不在此清，持续到下一轮）
      if (data && data.event === 'done') {
        emitState('thinking', false);
        emitState('working', false);
        emitState('speaking', false);
        emitState('subagent', false);
      }
      try { sink({ ...data, sessionId: sid }); } catch (_) {}
    };

    log.log(`[DSH] Invoke | prompt: "${prompt.substring(0, 50)}..." | session: ${sid} | workdir: ${dshWorkdir} | model: ${config.model}`);
    send({ event: 'session', sessionId: sid });
    // 新一轮开始，清掉上一轮残留（含 error / working / speaking / subagent），进入推理态
    emitState('reset', true);
    emitState('thinking', true);

    return new Promise((resolve) => {
      let finalText = '';
      let currentText = '';
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutHandle);
        offNotification();
        activeSink = null;
        activeFinish = null;
        resolve(result);
      };
      const timeoutHandle = setTimeout(() => {
        log.warn('[DSH] Query timeout, shutting down runtime...');
        send({ event: 'error', error: 'DSH 查询超时（20 分钟），运行时已重启' });
        emitState('connecting', false);
        emitState('working', false);
        emitState('speaking', false);
        emitState('subagent', false);
        emitState('thinking', false);
        emitState('error', true);
        finish({ success: true, streaming: true });
        rt.shutdown().catch(() => {});
        if (getRuntime() === rt) setRuntime(null);
      }, DSH_TIMEOUT_MS);
      activeFinish = finish;
      activeSink = send;

      const offNotification = rt.onNotification((n) => {
        if (stopRequested) return;

        if (n.method === 'session.event' && n.params.sessionId === sid) {
          const ev = n.params.event;
          const type = ev.type;

          if (type === 'assistant/live-chunk') {
            const chunk = ev.data?.chunk;
            if (chunk?.type === 'text-delta' && chunk.text) {
              currentText += chunk.text;
              emitState('speaking', true);
              send({ event: 'delta', content: chunk.text });
            } else if (chunk?.type === 'reasoning-delta' && chunk.text) {
              emitState('speaking', false);
              send({ event: 'thinking', content: chunk.text });
            }
          } else if (type === 'assistant/message') {
            const content = ev.data?.message?.content || [];
            finalText = content.filter((b) => b.type === 'text').map((b) => b.text).join('');
          } else if (type === 'tool/call') {
            const toolName = ev.data?.name || 'tool';
            send({ event: 'tool_use', name: toolName, id: ev.data?.callId });
            emitState('speaking', false);
            emitState('working', true);

            // 豆包搜索额度计数：达到月度上限自动停用并终止本轮，避免按量付费
            if (toolName.startsWith('mcp__byted-search__')) {
              const limit = searchUsage.limit();
              const used = searchUsage.incr();
              if (used >= limit) {
                setSetting('dsh_search_harness', false);
                setSetting('dsh_search_disabled_month', searchUsage.key().replace('dsh_search_usage_', ''));
                emitState('working', false);
                emitState('speaking', false);
                emitState('subagent', false);
                emitState('error', true);
                send({ event: 'error', error: `豆包搜索本月免费额度已用尽（${limit} 次/月，下月 1 日自动恢复），已自动停用联网搜索并终止本轮对话。` });
                finish({ success: true, streaming: true });
                rt.shutdown().catch(() => {});
                if (getRuntime() === rt) setRuntime(null);
              } else if (used >= limit - 50) {
                send({ event: 'info', level: 'warn', content: `⚠️ 豆包搜索本月免费额度即将用尽（已用 ${used}/${limit}，超出将按量付费）` });
              }
            }
          } else if (type === 'tool/result') {
            const blocks = ev.data?.message?.content || [];
            for (const block of blocks) {
              if (block.type === 'tool-result') {
                const rc = Array.isArray(block.content)
                  ? block.content.map((c) => c.text || '').join('')
                  : (typeof block.content === 'string' ? block.content : '');
                const summary = rc.length > 300 ? rc.substring(0, 300) + '...' : rc;
                if (summary) send({ event: 'info', level: 'info', content: `📋 工具结果: ${summary}` });
              }
            }
            send({ event: 'tool_result', name: '', content: '' });
            emitState('working', false);
          } else if (type === 'turn/end') {
            const reason = ev.data?.reason;
            if (reason?.kind === 'error') {
              const errMsg = reason.error?.message || 'DSH 执行出错';
              log.error('[DSH] turn error:', errMsg);
              emitState('working', false);
              emitState('speaking', false);
              emitState('subagent', false);
              emitState('error', true);
              send({ event: 'error', error: errMsg });
            } else if (reason?.kind === 'aborted') {
              send({ event: 'done', sessionId: sid, result: finalText || currentText, aborted: true });
              finish({ success: true, streaming: true });
            }
          } else if (type === 'session/title' && ev.data?.title) {
            send({ event: 'info', level: 'info', content: `📝 会话标题: ${ev.data.title}` });
          }
        } else if (n.method === 'subagent.started' || n.method === 'subagent.finished') {
          const pSid = n.params?.sessionId;
          if (pSid && pSid !== sid) return;
          emitState('subagent', n.method === 'subagent.started');
        } else if (n.method === 'session.status' && n.params.sessionId === sid && n.params.status === 'idle') {
          emitState('working', false);
          emitState('speaking', false);
          emitState('subagent', false);
          emitState('thinking', false);
          if (!settled) {
            send({ event: 'done', sessionId: sid, result: finalText || currentText, usage: null });
            finish({ success: true, streaming: true });
          }
        }
      });

      const sendPrompt = () => rt.prompt(sid, [{ type: 'text', text: prompt }]);
      const failPrompt = (e) => {
        emitState('connecting', false);
        emitState('working', false);
        emitState('speaking', false);
        emitState('subagent', false);
        emitState('thinking', false);
        emitState('error', true);
        send({ event: 'error', error: `DSH 消息发送失败: ${e.message}` });
        finish({ success: true, streaming: true });
      };
      // 会话可能已持久化在 dsh-home（重启应用/换实例后继续历史会话）：prompt 只在会话
      // 不存在时懒创建，已存在会报 "session ... already exists"，此时先 resume 再重发一次。
      sendPrompt().catch((e) => {
        if (!/already exists/i.test((e && e.message) || '')) return failPrompt(e);
        return rt.request('session/resume', { sessionId: sid }).then(sendPrompt).catch(failPrompt);
      });
    });
  }

  /** 中止当前轮次（仅本轮；dsh 协议无 mid-turn cancel，停掉整个运行时） */
  async function abortTurn() {
    stopRequested = true;
    const hadActive = !!activeFinish;
    if (activeSink) {
      try { activeSink({ event: 'done', aborted: true, result: '' }); } catch (_) {}
    }
    if (activeFinish) {
      try { activeFinish({ success: true, streaming: true }); } catch (_) {}
    }
    activeSink = null;
    activeFinish = null;
    const rt = getRuntime();
    if (rt) {
      try { await rt.shutdown(); } catch (_) {}
      setRuntime(null);
    }
    return { active: hadActive };
  }

  function isTurnActive() {
    return !!activeFinish;
  }

  return { runTurn, abortTurn, getRuntime, isBusy, isTurnActive, getSessionId, resetSession };
}

module.exports = { createTurnService, DSH_TIMEOUT_MS };
