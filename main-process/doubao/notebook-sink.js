'use strict';

/**
 * 每日笔记写入器
 *
 * 标题固定为「豆包工作任务 YYYY-MM-DD」：
 *  - 首次 addNote；之后 updateNote 原地更新，不新建；
 *  - 最新完成的条目在最上面；
 *  - 输出物链接写入 urlRefs（笔记引用区可点击），不下载附件。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

const TAGS = ['豆包工作', '任务记录'];
const MAX_URL_REFS = 200;
const MAX_ARTIFACTS = 12;

function _pad(n) {
  return String(n).padStart(2, '0');
}

function _hhmm(ms) {
  if (!Number.isFinite(ms)) return '--:--';
  const d = new Date(ms);
  return `${_pad(d.getHours())}:${_pad(d.getMinutes())}`;
}

function _oneLine(text, max = 120) {
  const out = String(text || '').replace(/\s+/g, ' ').trim() || '未命名任务';
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

function _fmtDuration(ms) {
  const total = Number(ms);
  if (!Number.isFinite(total) || total <= 0) return '';
  const sec = Math.round(total / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  if (min < 60) return rest ? `${min} 分 ${rest} 秒` : `${min} 分`;
  const hour = Math.floor(min / 60);
  return `${hour} 时 ${min % 60} 分`;
}

function _dedupeArtifacts(list) {
  const out = [];
  const keys = new Set();
  for (const a of list || []) {
    if (!a || (!a.name && !a.url)) continue;
    const key = `${a.url || ''}|${a.name || ''}`;
    if (keys.has(key)) continue;
    keys.add(key);
    out.push({
      name: a.name || '',
      url: a.url || null,
      remoteUrl: a.remoteUrl || null,
      remoteName: a.remoteName || null,
      archiveCategory: a.archiveCategory || null,
    });
    if (out.length >= MAX_ARTIFACTS) break;
  }
  return out;
}

/** 通用动作词 / 类型名不作为展示名称，避免「打开」「本地文件」这类无效标签 */
const GENERIC_NAME_RE = /^(打开|下载|查看|预览|复制|导出|播放|链接|原文|输出物|飞书文档|本地文件|open|download|view|preview|copy|export|play|link|autolink)$/i;

/** 百分号编码的路径还原成真实文件名（无编码或解码失败时原样返回） */
function _decodePath(p) {
  if (!/%[0-9A-Fa-f]{2}/.test(p)) return p;
  try { return decodeURIComponent(p); } catch (_) { return p; }
}

/** 产物地址 → 本地绝对路径（file://、~/、POSIX、Windows 盘符） */
function _localPath(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (/^file:\/\//i.test(url)) {
    try { return fileURLToPath(url); } catch (_) { return ''; }
  }
  if (url.startsWith('~/')) return _decodePath(path.join(os.homedir(), url.slice(2)));
  if (url.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(url)) return _decodePath(url);
  return '';
}

/** 产物展示名称：优先真实名称，退化为文件名/「飞书文档」等短标签 */
function _shortName(name, url) {
  let label = String(name || '').replace(/\s+/g, ' ').trim();
  if (/^https?:/i.test(label)) label = '';
  if (label && GENERIC_NAME_RE.test(label)) label = '';
  if (!label) {
    const local = _localPath(url);
    if (local) label = path.basename(local);
  }
  if (!label && /(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)/i.test(String(url || ''))) label = '飞书文档';
  if (!label && /^https?:/i.test(String(url || ''))) {
    try { label = new URL(url).hostname; } catch (_) {}
  }
  if (!label) label = '输出物';
  return label.length > 60 ? `${label.slice(0, 59)}…` : label;
}

function _esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 产物地址 → 可点击引用：http(s)/file 原样保留，本地绝对路径转 file:// */
function _refUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (/^(https?:|file:)/i.test(url)) return url;
  const local = _localPath(url);
  if (!local) return '';
  try { return pathToFileURL(local).href; } catch (_) { return ''; }
}

function buildContent(day, entries) {
  const list = (entries || []).slice().sort((a, b) => (b.stoppedAt || 0) - (a.stoppedAt || 0));
  const latest = list[0] && list[0].stoppedAt;
  const lines = [
    `豆包工作任务（${day}）`,
    `共完成 ${list.length} 项 · 最近更新 ${_hhmm(latest)}`,
    '',
  ];
  for (const entry of list) {
    const duration = _fmtDuration(entry.elapsedMs);
    const turns = entry.turns != null ? ` · 轮次 ${entry.turns}` : '';
    lines.push(`- ${_hhmm(entry.stoppedAt)} 「${_oneLine(entry.title)}」✅${duration ? ` 用时 ${duration}` : ''}${turns}`);
    const artifacts = _dedupeArtifacts(entry.artifacts);
    artifacts.forEach((a, idx) => {
      const prefix = idx === 0 ? '  输出物：' : '        ';
      const missing = a.url ? '' : '（未获取到链接）';
      lines.push(`${prefix}《${_oneLine(_shortName(a.name, a.url), 60)}》${missing}`);
    });
  }
  return lines.join('\n').trim();
}

/** 富文本版本：输出物只显示名称，链接挂在名称上（不暴露超长 URL） */
function buildHtml(day, entries) {
  const list = (entries || []).slice().sort((a, b) => (b.stoppedAt || 0) - (a.stoppedAt || 0));
  const latest = list[0] && list[0].stoppedAt;
  const out = [
    `<h3>豆包工作任务（${_esc(day)}）</h3>`,
    `<p>共完成 ${list.length} 项 · 最近更新 ${_hhmm(latest)}</p>`,
  ];
  for (const entry of list) {
    const duration = _fmtDuration(entry.elapsedMs);
    const turns = entry.turns != null ? ` · 轮次 ${entry.turns}` : '';
    out.push(`<p><strong>${_hhmm(entry.stoppedAt)}</strong> 「${_esc(_oneLine(entry.title))}」✅${duration ? ` 用时 ${_esc(duration)}` : ''}${turns}</p>`);
    _dedupeArtifacts(entry.artifacts).forEach((a, idx) => {
      const label = _esc(_shortName(a.remoteName || a.name, a.remoteUrl || a.url));
      const link = a.remoteUrl ? _refUrl(a.remoteUrl) : (a.url ? _refUrl(a.url) : '');
      const text = link ? `<a href="${_esc(link)}">${label}</a>` : `${label}（未获取到链接）`;
      out.push(`<p>${idx === 0 ? '输出物：' : '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;'}${text}</p>`);
    });
  }
  return out.join('');
}

/** 本地文档 / 音视频 → fileRefs（编辑器「文件与链接」区展示名称，可打开原文件） */
function buildFileRefs(entries) {
  const refs = [];
  const seen = new Set();
  const list = (entries || []).slice().sort((a, b) => (b.stoppedAt || 0) - (a.stoppedAt || 0));
  for (const entry of list) {
    for (const a of entry.artifacts || []) {
      const local = _localPath(a && a.url);
      if (!local || seen.has(local)) continue;
      seen.add(local);
      const ref = { name: _shortName(a.name, a.url), path: local };
      try { const st = fs.statSync(local); if (st.isFile()) ref.size = st.size; } catch (_) {}
      refs.push(ref);
      if (refs.length >= MAX_URL_REFS) return refs;
    }
  }
  return refs;
}

function buildUrlRefs(entries) {
  const refs = [];
  const seen = new Set();
  const list = (entries || []).slice().sort((a, b) => (b.stoppedAt || 0) - (a.stoppedAt || 0));
  for (const entry of list) {
    for (const a of entry.artifacts || []) {
      if (!a) continue;
      // 已归档到飞书云盘的产物优先记录新地址
      const remote = a.remoteUrl ? _refUrl(a.remoteUrl) : '';
      if (remote) {
        if (!seen.has(remote)) {
          seen.add(remote);
          refs.push({ url: remote, name: _shortName(a.remoteName || a.name, remote) });
          if (refs.length >= MAX_URL_REFS) return refs;
        }
        continue;
      }
      if (!a.url) continue;
      if (_localPath(a.url)) continue; // 本地文档/音视频走 fileRefs，避免重复
      const url = _refUrl(a.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      refs.push({ url, name: _shortName(a.name, url) });
      if (refs.length >= MAX_URL_REFS) return refs;
    }
  }
  return refs;
}

function createSink(options = {}) {
  const getNotebook = options.getNotebook;
  const notifyRefresh = options.notifyRefresh || function () {};
  const log = options.log || console;

  function _title(day) {
    return `豆包工作任务 ${day}`;
  }

  function _findByTitle(nb, title) {
    if (!nb || typeof nb.getAllNotes !== 'function') return null;
    const notes = nb.getAllNotes() || [];
    return notes.find((n) => n && n.title === title) || null;
  }

  function _refresh(noteId, title, created) {
    try {
      notifyRefresh({ source: 'doubao', noteId, title, created });
    } catch (e) {
      try { log.warn('[DoubaoPet] refresh notify failed:', e.message); } catch (_) {}
    }
  }

  /**
   * 写入/更新当天笔记
   * @returns {{ok:boolean, noteId?:string, title?:string, created?:boolean, reason?:string}}
   */
  function upsert({ day, entries, noteId }) {
    const nb = getNotebook && getNotebook();
    if (!nb) return { ok: false, reason: 'no-notebook' };
    if (!day || !entries || !entries.length) return { ok: false, reason: 'empty' };

    const title = _title(day);
    const content = buildContent(day, entries);
    const htmlContent = buildHtml(day, entries);
    const urlRefs = buildUrlRefs(entries);
    const fileRefs = buildFileRefs(entries);

    let note = noteId ? nb.getNoteById(noteId) : null;
    if (note && note.title && note.title !== title) note = null;
    if (!note) note = _findByTitle(nb, title);

    if (note) {
      // content 与 htmlContent 同源生成：列表/编辑器始终一致，输出物以名称+超链接显示
      const updated = nb.updateNote(note.id, { content, htmlContent, urlRefs, fileRefs, category: 'agent' });
      const id = (updated && updated.id) || note.id;
      _refresh(id, title, false);
      return { ok: true, noteId: id, title, created: false };
    }

    const created = nb.addNote({
      content,
      htmlContent,
      title,
      category: 'agent',
      tags: TAGS.slice(),
      pinned: true,
      urlRefs,
      fileRefs,
    });
    if (created && created.id) {
      _refresh(created.id, title, true);
      return { ok: true, noteId: created.id, title, created: true };
    }

    // addNote 内容哈希去重命中：按标题找回并更新，避免丢记录
    const fallback = _findByTitle(nb, title);
    if (fallback) {
      nb.updateNote(fallback.id, { content, htmlContent, urlRefs, fileRefs });
      _refresh(fallback.id, title, false);
      return { ok: true, noteId: fallback.id, title, created: false };
    }
    return { ok: false, reason: 'create-failed' };
  }

  return { upsert, buildContent, buildHtml, buildUrlRefs, buildFileRefs, titleFor: _title };
}

module.exports = { createSink, buildContent, buildHtml, buildUrlRefs, buildFileRefs };
