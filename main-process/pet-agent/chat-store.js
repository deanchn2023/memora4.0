'use strict';

/**
 * 小忆面板会话持久化
 *
 * 文件：<userData>/pet-agent/chat-sessions.json
 * 上限：20 个会话 / 单会话 80 条消息 / 单条正文 20k 字符，超限从最旧裁剪。
 * 只在轮次结束与窗口关闭时落盘，避免流式期间频繁写。
 */

const fs = require('fs');
const path = require('path');

const MAX_SESSIONS = 20;
const MAX_MESSAGES = 80;
const MAX_TEXT = 20000;

function createChatStore(deps) {
  const { filePath, log = console } = deps || {};
  let data = null;

  function load() {
    if (data) return data;
    data = { version: 1, sessions: [] };
    try {
      if (filePath && fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && Array.isArray(parsed.sessions)) data = { version: 1, sessions: parsed.sessions };
      }
    } catch (e) {
      log.warn('[ChatStore] 读取失败，使用空会话:', e.message);
    }
    return data;
  }

  function save() {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data || { version: 1, sessions: [] }, null, 2), 'utf8');
    } catch (e) {
      log.warn('[ChatStore] 写入失败:', e.message);
    }
  }

  function trimSessions() {
    const list = load().sessions;
    while (list.length > MAX_SESSIONS) {
      // 最旧（updatedAt 最小）先裁剪
      let oldest = 0;
      for (let i = 1; i < list.length; i += 1) {
        if (new Date(list[i].updatedAt).getTime() < new Date(list[oldest].updatedAt).getTime()) oldest = i;
      }
      list.splice(oldest, 1);
    }
  }

  function newSession() {
    const now = Date.now();
    const session = {
      id: `pet-${now}`,
      title: '新会话',
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      messages: [],
    };
    load().sessions.push(session);
    trimSessions();
    save();
    return session;
  }

  function list() {
    return load().sessions
      .slice()
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .map((s) => ({ id: s.id, title: s.title, createdAt: s.createdAt, updatedAt: s.updatedAt, messageCount: s.messages.length }));
  }

  function getSession(sessionId) {
    const s = load().sessions.find((x) => x.id === sessionId);
    return s ? JSON.parse(JSON.stringify(s)) : null;
  }

  function append(sessionId, message) {
    const session = load().sessions.find((x) => x.id === sessionId);
    if (!session) return null;
    const msg = { ...message };
    if (typeof msg.text === 'string' && msg.text.length > MAX_TEXT) msg.text = msg.text.slice(0, MAX_TEXT);
    session.messages.push(msg);
    if (session.messages.length > MAX_MESSAGES) {
      session.messages.splice(0, session.messages.length - MAX_MESSAGES);
    }
    if (msg.role === 'user' && (!session.title || session.title === '新会话')) {
      const t = String(msg.text || '').replace(/\s+/g, ' ').trim();
      session.title = t.slice(0, 24) || '新会话';
    }
    session.updatedAt = new Date().toISOString();
    return session;
  }

  /** 按外部会话 id 建立本地记录（接续 DSH 历史会话时使用） */
  function ensureSession(sessionId) {
    const id = String(sessionId || '');
    if (!id) return null;
    const found = load().sessions.find((x) => x.id === id);
    if (found) return found;
    const now = Date.now();
    const session = {
      id,
      title: '新会话',
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      messages: [],
    };
    load().sessions.push(session);
    trimSessions();
    save();
    return session;
  }

  /** 最近一次会话（面板重开时恢复） */
  function latest() {
    const l = list();
    return l.length ? getSession(l[0].id) : null;
  }

  /** 按消息模式筛选最近会话（面板「最近执行任务」使用） */
  function recentByMode(mode, limit = 6) {
    const n = Number(limit) > 0 ? Number(limit) : 6;
    const out = [];
    for (const s of load().sessions) {
      const msgs = Array.isArray(s.messages) ? s.messages : [];
      if (!msgs.some((m) => m && m.mode === mode)) continue;
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user' && m.text);
      const title = String((lastUser && lastUser.text) || s.title || '深度执行').replace(/\s+/g, ' ').trim();
      out.push({
        id: s.id,
        title: title.slice(0, 40) || '深度执行',
        updatedAt: s.updatedAt,
        messageCount: msgs.length,
      });
    }
    out.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return out.slice(0, n);
  }

  function persist() {
    load();
    save();
  }

  return { newSession, ensureSession, list, getSession, latest, recentByMode, append, persist };
}

module.exports = { createChatStore, MAX_SESSIONS, MAX_MESSAGES, MAX_TEXT };
