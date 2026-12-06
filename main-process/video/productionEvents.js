'use strict';

/**
 * 知识视频会话事件处理（纯函数 + 分页读取）
 *
 * - 事件按 id 去重、按 processed_at 升序；
 * - 兼容 agent.message 的 text/content 多种结构；
 * - 失败条件 stop_reason.type === 'retries_exhausted' 支持嵌套检查。
 */

const { extractVideoUrl } = require('./arkSessions');

function eventsOf(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.events)) return data.events;
  if (data && Array.isArray(data.items)) return data.items;
  // 方舟 sessions/{id}/events 实际返回 { data: [...] }
  if (data && Array.isArray(data.data)) return data.data;
  if (data && data.data && Array.isArray(data.data.events)) return data.data.events;
  return [];
}

function eventTime(event) {
  const raw = event && (event.processed_at || event.processedAt || event.created_at || event.createdAt);
  if (typeof raw === 'number') return raw < 1e12 ? raw * 1000 : raw;
  const parsed = Date.parse(String(raw == null ? '' : raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function eventText(event) {
  if (!event || typeof event !== 'object') return '';
  if (typeof event.text === 'string') return event.text;
  if (typeof event.message === 'string') return event.message;
  let content = event.content;
  if (!Array.isArray(content) && event.message && Array.isArray(event.message.content)) {
    content = event.message.content;
  }
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

function retriesExhausted(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 3) return false;
  const reason = value.stop_reason || value.stopReason;
  if (reason && typeof reason === 'object') {
    if (reason.type === 'retries_exhausted' || reason.reason === 'retries_exhausted') return true;
  }
  if (value.type === 'retries_exhausted') return true;
  return retriesExhausted(value.data, depth + 1) || retriesExhausted(value.status, depth + 1);
}

/** 补读 next_page 最多 maxPages 页，按 id 保留 processed_at 最新的事件 */
async function collectEvents(ark, sessionId, maxPages = 5) {
  const map = new Map();
  let page = '';
  let requestId = '';
  let exhausted = false;
  for (let index = 0; index < maxPages; index += 1) {
    const result = await ark.listEvents(sessionId, page ? { page } : {});
    if (!result || !result.ok) {
      return result || { ok: false, error: { code: 'HTTP_ERROR', message: '读取会话事件失败' } };
    }
    if (result.requestId) requestId = result.requestId;
    const data = result.data && typeof result.data === 'object' ? result.data : {};
    const items = eventsOf(data);
    for (const event of items) {
      if (!event || typeof event !== 'object') continue;
      if (String(event.type || '') === 'session.status_idle' && retriesExhausted(event)) exhausted = true;
      const eventId = String(event.id || event.event_id || '');
      if (!eventId) continue;
      const previous = map.get(eventId);
      if (!previous || eventTime(event) >= eventTime(previous)) map.set(eventId, event);
    }
    const next = data.next_page || data.nextPage || '';
    if (!next || !items.length) break;
    page = String(next);
  }
  const events = Array.from(map.values()).sort((a, b) => eventTime(a) - eventTime(b));
  return { ok: true, events, requestId, exhausted };
}

/** 合并 agent.message 到项目 messages，只保留最后 maxMessages 条 */
function mergeMessages(existingMessages, events, { clock, maxMessages, maxChars }) {
  const map = new Map();
  for (const message of Array.isArray(existingMessages) ? existingMessages : []) {
    if (message && message.id) map.set(String(message.id), message);
  }
  for (const event of events) {
    if (String(event.type || '') !== 'agent.message') continue;
    const id = String(event.id || event.event_id || '');
    if (!id) continue;
    const text = eventText(event).slice(0, maxChars);
    const entry = {
      id,
      type: 'agent.message',
      text,
      processedAt: new Date(eventTime(event) || Number(clock())).toISOString()
    };
    const previous = map.get(id);
    if (!previous || text.length >= String(previous.text || '').length) map.set(id, entry);
  }
  return Array.from(map.values())
    .sort((a, b) => String(a.processedAt || '').localeCompare(String(b.processedAt || '')))
    .slice(-maxMessages);
}

/**
 * 合并 agent.tool_use / agent.tool_result 为可展示的工具动态。
 * - 以 tool_use 事件 id 为键，tool_result 只更新对应条目；
 * - 终态（done/failed）不会被后续重读降级为 running；
 * - 只保留最近 maxActivities 条。
 */
function mergeActivities(existing, events, { maxActivities = 100 } = {}) {
  const map = new Map();
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item && item.id) map.set(String(item.id), item);
  }
  const at = (event) => {
    const time = eventTime(event);
    return new Date(time || Date.now()).toISOString();
  };
  for (const event of Array.isArray(events) ? events : []) {
    const type = String(event && event.type || '');
    if (type === 'agent.tool_use') {
      const id = String(event.id || event.event_id || '');
      if (!id) continue;
      const prev = map.get(id);
      if (prev && (prev.status === 'done' || prev.status === 'failed')) continue;
      map.set(id, {
        id,
        name: String(event.name || (prev && prev.name) || 'tool').slice(0, 40),
        status: (prev && prev.status) || 'running',
        startedAt: (prev && prev.startedAt) || at(event),
        endedAt: (prev && prev.endedAt) || ''
      });
    } else if (type === 'agent.tool_result') {
      const useId = String(event.tool_use_id || '');
      if (!useId) continue;
      const prev = map.get(useId);
      if (!prev) continue;
      map.set(useId, {
        ...prev,
        status: event.is_error ? 'failed' : 'done',
        endedAt: at(event)
      });
    }
  }
  return Array.from(map.values())
    .sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || ''))
      || String(a.id).localeCompare(String(b.id)))
    .slice(-maxActivities);
}

function findResultUrl(events, messages) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (String(events[i].type || '') !== 'agent.message') continue;
    const url = extractVideoUrl(eventText(events[i]));
    if (url) return url;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const url = extractVideoUrl(messages[i] && messages[i].text);
    if (url) return url;
  }
  return '';
}

function lastAgentText(events) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (String(events[i].type || '') === 'agent.message') return eventText(events[i]);
  }
  return '';
}

module.exports = {
  eventsOf,
  eventTime,
  eventText,
  retriesExhausted,
  collectEvents,
  mergeMessages,
  mergeActivities,
  findResultUrl,
  lastAgentText
};
