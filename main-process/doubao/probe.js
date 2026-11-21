'use strict';

/**
 * 豆包工作只读 DOM 探针
 *
 * 只读取：会话 ID、标题、运行/选中/未读、已用时、轮次、可见的导出/下载入口链接。
 * 绝不读取：消息正文、cookie、localStorage、账号数据。
 *
 * 探针以源码字符串注入页面执行（Runtime.evaluate），保持单文件便于审计。
 */

const PROBE_VERSION = '1.1.0';

function probeSource() {
  var MAX_TASKS = 80;
  var MAX_ARTIFACTS = 12;
  var MAX_TITLE = 120;
  var FILE_EXT = /(docx|doc|pdf|xlsx|xls|pptx|ppt|md|markdown|txt|html?|json|zip|csv|png|jpg|jpeg|gif|webp|svg|mp3|wav|m4a|aac|flac|ogg|mp4|mov|mkv|webm|avi)/i;
  var DOC_PATH = /\/(docx|docs|sheets|base|wiki|mindnotes|file|drive)\//i;
  var DOC_HOST = /(^|\.)(feishu\.cn|feishu-pre\.cn|larksuite\.com|larkoffice\.com)$/i;

  function norm(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }
  function className(el) {
    return el && typeof el.className === 'string' ? el.className : '';
  }
  function textOf(el) {
    return norm(el && (el.innerText || el.textContent));
  }
  function isVisible(el) {
    if (!el || el.hidden) return false;
    try {
      var st = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
      return true;
    } catch (e) {
      return true;
    }
  }
  function idOf(href) {
    var m = String(href == null ? '' : href).match(/\/chat\/([0-9]{6,25})/);
    return m ? m[1] : null;
  }
  function parseElapsed(text) {
    if (!text) return null;
    var m = /(\d+)\s*小时\s*(\d+)\s*分\s*(\d+)\s*秒/.exec(text);
    if (m) return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000;
    m = /(\d+)\s*小时\s*(\d+)\s*分/.exec(text);
    if (m) return ((+m[1]) * 3600 + (+m[2]) * 60) * 1000;
    m = /(\d+)\s*分\s*(\d+)\s*秒/.exec(text);
    if (m) return ((+m[1]) * 60 + (+m[2])) * 1000;
    m = /(\d+)\s*分/.exec(text);
    if (m) return (+m[1]) * 60 * 1000;
    m = /(\d+)\s*秒/.exec(text);
    if (m) return (+m[1]) * 1000;
    return null;
  }
  function parseTurns(text) {
    var m = /(\d+)\s*轮/.exec(text || '');
    return m ? Number(m[1]) : null;
  }
  function looksRunning(node) {
    if (!node) return false;
    if (node.getAttribute && node.getAttribute('aria-busy') === 'true') return true;
    if (/loading|generating|streaming|spinning|is-running|processing|typing/i.test(className(node))) return true;
    if (node.querySelector && node.querySelector('[class*="loading"], [class*="generating"], [class*="spin"], [aria-busy="true"]')) {
      return true;
    }
    return /生成中|停止生成|正在生成|思考中|处理中|等待回复|正在执行/.test(textOf(node));
  }
  function hasUnread(node) {
    if (!node) return false;
    if (/unread|badge-dot|red-dot/i.test(className(node))) return true;
    return !!(node.querySelector && node.querySelector('[class*="unread"], [class*="badge"], [aria-label*="未读"]'));
  }
  function smallWrap(a) {
    var node = a;
    var best = a;
    for (var i = 0; i < 4 && node && node.parentElement; i++) {
      node = node.parentElement;
      if (!node || node === document.body) break;
      if (textOf(node).length > 160) break;
      best = node;
    }
    return best;
  }
  function linkUrl(el) {
    var raw = el.getAttribute('data-download-url') ||
      el.getAttribute('data-file-url') ||
      el.getAttribute('data-url') ||
      el.getAttribute('href') || '';
    if (!raw) return '';
    if (/^(\/|~\/)/.test(raw)) return raw;            // 本地绝对路径
    if (/^[a-zA-Z]:[\\/]/.test(raw)) return raw;      // Windows 路径
    try { return new URL(raw, location.href).href; } catch (e) { return ''; }
  }
  /** 飞书/Lark 文档链接（无扩展名也算产物） */
  function isDocUrl(url) {
    if (!url) return false;
    try {
      var u = new URL(url, location.href);
      return DOC_HOST.test(u.hostname) && DOC_PATH.test(u.pathname);
    } catch (e) {
      return false;
    }
  }
  function isLocalPath(url) {
    return !!url && (/^(file:\/\/|\/|~\/)/.test(url) || /^[a-zA-Z]:[\\/]/.test(url));
  }
  function artifactName(el, url) {
    var hint = norm(
      el.getAttribute('download') ||
      el.getAttribute('data-filename') ||
      el.getAttribute('data-file-name') ||
      el.getAttribute('title') ||
      textOf(el)
    );
    // 通用动作词（打开/下载/查看…）不能作为产物名称
    if (hint && hint.length <= 8 && /^(打开|下载|查看|预览|复制|导出|播放|链接|原文|autolink|open|download|view|preview|copy|export|play|link)$/i.test(hint)) hint = '';
    if (hint) return hint.slice(0, 160);
    if (isLocalPath(url)) {
      var local = String(url).replace(/^file:\/\//, '').split(/[\\/]/).filter(Boolean).pop() || '';
      try { local = decodeURIComponent(local); } catch (e) {}
      if (local) return local.slice(0, 160);
    }
    if (isDocUrl(url)) return '飞书文档';
    if (url) {
      try {
        var name = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || '');
        if (name && FILE_EXT.test(name)) return name.slice(0, 160);
      } catch (e) {}
    }
    return '输出物';
  }
  function isArtifactLink(el, url) {
    var hasDownload = !!el.getAttribute('download') || /\/download(?:[/?]|$)|download=|\?download|blob:|attachment|export|preview/i.test(url);
    var name = artifactName(el, url);
    return hasDownload || FILE_EXT.test(url) || FILE_EXT.test(name) || isDocUrl(url) || isLocalPath(url);
  }
  function inSidebar(el) {
    if (!el || !el.closest) return false;
    return !!el.closest(
      'aside, [class*="sidebar"], [class*="side-bar"], [class*="session-list"],' +
      '[class*="conversation-list"], [class*="history-list"], [class*="sidepanel"]'
    );
  }
  /** 画布里的飞书文档 / 本地文件预览：这是桌面端最原始的产出物 */
  function frameArtifact(el) {
    var src = String(el && el.getAttribute ? el.getAttribute('src') || '' : '');
    if (!src || /preheat/i.test(src)) return null;
    var m = /ccm-office\/(docx|sheet|base)\/([A-Za-z0-9]+)/.exec(src);
    if (m) {
      var label = m[1] === 'sheet' ? '飞书表格' : (m[1] === 'base' ? '飞书多维表格' : '飞书文档');
      return {
        name: label + ' ' + m[2].slice(0, 8),
        url: 'https://www.doubao.com/partner/ccm-office/' + m[1] + '/' + m[2],
        kind: 'doc',
      };
    }
    if (/^file:\/\//i.test(src)) {
      var name = '';
      try { name = decodeURIComponent(src.split('/').pop() || ''); } catch (e) {}
      return { name: name || '本地输出', url: src, kind: 'file' };
    }
    return null;
  }

  var locationId = idOf(location.pathname) || idOf(location.href);
  var docTitle = norm(document.title).replace(/^\s*豆包工作\s*[-|·]\s*/, '').slice(0, MAX_TITLE);
  var tasks = [];
  var seen = {};

  var anchors = Array.prototype.slice.call(document.querySelectorAll('a[href*="/chat/"]'));
  for (var i = 0; i < anchors.length; i++) {
    var a = anchors[i];
    var id = idOf(a.getAttribute('href') || a.getAttribute('data-href') || '');
    if (!id || seen[id]) continue;
    seen[id] = true;
    var wrap = smallWrap(a);
    var wrapText = textOf(wrap);
    var title = textOf(a) || (id === locationId ? docTitle : '') || id;
    if (title.length > MAX_TITLE) title = title.slice(0, MAX_TITLE);
    tasks.push({
      id: id,
      title: title,
      running: looksRunning(a) || looksRunning(wrap),
      active: a.getAttribute('aria-selected') === 'true'
        || a.getAttribute('aria-current') === 'true'
        || /active|selected|current/.test(className(a))
        || /active|selected|current/.test(className(wrap))
        || id === locationId,
      unread: hasUnread(wrap),
      elapsed: parseElapsed(wrapText),
      turns: parseTurns(wrapText),
      artifacts: [],
    });
  }

  var stop = Array.prototype.slice.call(document.querySelectorAll('button, [role="button"]'));
  var globalRunning = false;
  for (var s = 0; s < stop.length; s++) {
    if (isVisible(stop[s]) && /停止生成|停止回答|停止任务/.test(textOf(stop[s]))) {
      globalRunning = true;
      break;
    }
  }
  if (locationId && !seen[locationId]) {
    seen[locationId] = true;
    tasks.push({
      id: locationId,
      title: docTitle || locationId,
      running: globalRunning,
      active: true,
      unread: false,
      elapsed: null,
      turns: null,
      artifacts: [],
    });
  }

  var artifacts = [];
  if (locationId) {
    var keys = {};
    var frames = Array.prototype.slice.call(document.querySelectorAll('iframe[src], webview[src]'));
    for (var fr = 0; fr < frames.length && artifacts.length < MAX_ARTIFACTS; fr++) {
      if (!isVisible(frames[fr])) continue;
      var frameArt = frameArtifact(frames[fr]);
      if (!frameArt) continue;
      var frameKey = frameArt.url + '|' + frameArt.name;
      if (keys[frameKey]) continue;
      keys[frameKey] = true;
      artifacts.push(frameArt);
    }
    var nodes = Array.prototype.slice.call(document.querySelectorAll('a[href], [data-download-url], [data-file-url], [data-url], [data-file-id]'));
    for (var n = 0; n < nodes.length && artifacts.length < MAX_ARTIFACTS; n++) {
      var el = nodes[n];
      if (!isVisible(el) || inSidebar(el)) continue;
      if (el.closest && el.closest('a[href*="/chat/"]')) continue;
      var url = linkUrl(el);
      if (url && /\/chat\//.test(url)) continue;
      if (!isArtifactLink(el, url)) continue;
      var name = artifactName(el, url);
      var dedupe = url + '|' + name;
      if (keys[dedupe]) continue;
      keys[dedupe] = true;
      artifacts.push({
        name: name,
        url: url || null,
        kind: FILE_EXT.test(name) || FILE_EXT.test(url) ? 'file' : (url ? 'link' : 'unknown'),
      });
    }
  }
  // 产物来自当前页面，优先挂到 locationId 对应会话；没有则回退到 active 会话
  var artifactTarget = null;
  for (var t = 0; t < tasks.length; t++) {
    if (tasks[t].id === locationId) { artifactTarget = tasks[t]; break; }
  }
  if (!artifactTarget) {
    for (var t2 = 0; t2 < tasks.length; t2++) {
      if (tasks[t2].active) { artifactTarget = tasks[t2]; break; }
    }
  }
  if (artifactTarget) artifactTarget.artifacts = artifacts;

  // 当前会话可能排在侧栏 80 条之后，必须保留，否则它的产物会被截断丢掉
  var result = tasks.slice(0, MAX_TASKS);
  if (artifactTarget && result.indexOf(artifactTarget) < 0) {
    result = [artifactTarget].concat(result.slice(0, MAX_TASKS - 1));
  }

  return {
    url: location.href,
    version: '1.1.0',
    tasks: result,
  };
}

const probeExpression = `(${probeSource.toString()})()`;

module.exports = { PROBE_VERSION, probeExpression };
