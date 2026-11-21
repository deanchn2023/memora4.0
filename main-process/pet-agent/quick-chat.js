'use strict';

/**
 * 面板「快速问答」：直连 LLM 的短答通道
 *
 * 只做翻译、术语解释、话术润色等短平快问答；不挂工具、不经过 DSH。
 * 读写文件、生成文档、执行多步任务等长程工作仍走 dsh/turn-service。
 * 流式解析 OpenAI 兼容的 chat/completions SSE；request 由装配层注入。
 */

const MAX_HISTORY = 12;
const MAX_HISTORY_TEXT = 4000;

const SYSTEM_PROMPT = [
  '你是「小忆」，Memora 桌面上的快速助手。',
  '默认用简体中文回答；用户指定语言时按用户语言。',
  '只做短平快的文字工作：翻译、术语解释、话术/文案润色、简短问答。',
  '回答直接给结果，不寒暄、不复述问题，默认控制在 3-6 行；需要对比或步骤时用简短列表。',
  '翻译：给出自然、地道的目标语言表达，保留原意与语气；有歧义时补一句用词说明。',
  '术语解释：一句话定义 + 一个例子 + 常见误区（适用时）。',
  '话术优化：先给改写版本，再用一行说明改动点。',
  '需要读写本地文件、生成文档或执行多步任务时，提醒用户切到「深度」（DSH）。',
].join('\n');

function buildMessages(history, message) {
  const list = [];
  (Array.isArray(history) ? history : []).slice(-MAX_HISTORY).forEach((m) => {
    const role = m && m.role === 'user' ? 'user' : 'assistant';
    const text = m && typeof m.text === 'string' ? m.text.trim() : '';
    if (text) list.push({ role, content: text.slice(0, MAX_HISTORY_TEXT) });
  });
  list.push({ role: 'user', content: message });
  return [{ role: 'system', content: SYSTEM_PROMPT }, ...list];
}

function createQuickChat(deps) {
  const { request, log = console } = deps || {};

  /** 消费流式响应，逐段回调；非流式响应也按一次 delta 处理 */
  async function consume(response, onDelta) {
    if (!response) throw new Error('模型无响应');
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.text()).slice(0, 200); } catch (_) {}
      throw new Error(`模型请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`);
    }
    // 非流式调用会把完整内容挂在 response 上（审计层已解析）
    if (response._fullContent) {
      onDelta(response._fullContent);
      return;
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      const data = await response.json();
      const choice = data && data.choices && data.choices[0];
      const text = (choice && choice.message && choice.message.content) || '';
      if (text) onDelta(text);
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf('\n');
        while (idx >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          idx = buffer.indexOf('\n');
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const data = JSON.parse(payload);
            const choice = data && data.choices && data.choices[0];
            const delta = choice && choice.delta && choice.delta.content;
            if (delta) onDelta(delta);
          } catch (_) {}
        }
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
  }

  async function run({ message, history, onDelta, signal }) {
    const emit = typeof onDelta === 'function' ? onDelta : () => {};
    if (typeof request !== 'function') return { text: '', error: '快速问答未配置模型通道' };

    let text = '';
    const push = (chunk) => {
      if (!chunk) return;
      text += chunk;
      emit(chunk);
    };

    try {
      const result = await request({ messages: buildMessages(history, message), signal });
      const response = result && result.response ? result.response : result;
      await consume(response, push);
      return { text, aborted: !!(signal && signal.aborted) };
    } catch (e) {
      if ((e && e.name === 'AbortError') || (signal && signal.aborted)) {
        return { text, aborted: true };
      }
      log.warn('[QuickChat]', e && e.message);
      return { text, error: (e && e.message) || '快速回答失败' };
    }
  }

  return { run };
}

module.exports = { createQuickChat, SYSTEM_PROMPT, buildMessages };
