// ============================================================
// NotePasteLinks — 记事本粘贴链接的纯逻辑（渲染层，无业务状态）
//   · extractUrls：从纯文本提取 http(s) 链接
//   · anchorTitles：从剪贴板 HTML 提取「URL → 锚文本」
//   · makeUrlRef：创建引用项（先落锚文本/URL，正式标题后台回填）
//   · shouldApplyResolvedName：仅正式标题覆盖，回退名保留锚文本
// 纯 <script> 加载，挂 window.NotePasteLinks
// ============================================================
(function () {
  'use strict';

  function extractUrls(str) {
    const out = [];
    const seen = new Set();
    String(str || '').replace(/https?:\/\/[^\s<>"']+/gi, (m) => {
      // 去掉 URL 尾部常见标点
      const u = m.replace(/[.,;:!?)\]}>'"]+$/, '');
      if (u && !seen.has(u)) { seen.add(u); out.push(u); }
      return m;
    });
    return out;
  }

  /** 剪贴板 HTML → Map<url, 锚文本>（飞书等来源复制链接时自带标题） */
  function anchorTitles(html) {
    const map = new Map();
    if (!html) return map;
    try {
      const box = document.createElement('div');
      box.innerHTML = html;
      box.querySelectorAll('a[href]').forEach((a) => {
        const href = String(a.getAttribute('href') || '').trim();
        const text = String(a.textContent || '').replace(/\s+/g, ' ').trim();
        if (!/^https?:\/\//i.test(href) || !text) return;
        // 过长文本大概率是整段正文，不作为标题
        if (text.length > 120 || map.has(href)) return;
        map.set(href, text);
      });
    } catch (e) { /* 解析失败按无锚文本处理 */ }
    return map;
  }

  /** HTML-only 剪贴板（纯文本无 URL）且仅有一个锚链接时，用锚链接补齐待处理列表 */
  function mergeAnchorUrls(urls, titles) {
    const list = Array.isArray(urls) ? urls.slice() : [];
    if (list.length) return list;
    if (!titles || typeof titles.forEach !== 'function' || titles.size !== 1) return list;
    titles.forEach((_name, href) => list.push(href));
    return list;
  }

  function makeUrlRef(url, preferredName) {
    const clean = String(preferredName || '').replace(/\s+/g, ' ').trim();
    return { url, name: clean || url, addedAt: new Date().toISOString() };
  }

  /** 主进程解析结果是否应覆盖当前显示名 */
  function shouldApplyResolvedName(ref, data, url) {
    if (!ref || !data) return false;
    const name = String(data.name || '').trim();
    if (!name || name === url || name === ref.name) return false;
    // 仅拿到 URL 回退名时，保留剪贴板锚文本
    const real = !data.source || data.source !== 'fallback';
    if (!real && ref.name && ref.name !== url) return false;
    return true;
  }

  window.NotePasteLinks = { extractUrls, anchorTitles, mergeAnchorUrls, makeUrlRef, shouldApplyResolvedName };
})();
