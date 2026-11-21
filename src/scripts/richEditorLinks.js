// ============================================================
// RichEditorLinks — 富文本编辑器内链接 / 本地文件路径点击增强
//   · 单击 <a href> 或纯文本 http(s) 链接 → 系统浏览器打开
//   · 单击本地绝对路径（/Users/…、~/…、file://…）→ Finder 中显示
//   · ⌥ / Alt + 单击不拦截，保留光标定位与正常编辑
// 独立模块，不改动 richEditor.js；挂 window.RichEditorLinks，注册到 ModuleRegistry
// ============================================================
(function () {
  'use strict';

  // 行内候选：http(s) 链接 / file URI / 本地绝对路径（正文里可能被反引号包裹）
  const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
  const FILE_URL_RE = /file:\/\/[^\s<>"'`]+/gi;
  const PATH_RE = /(?:~\/|\/(?:Users|Volumes|Applications|private|opt|tmp|var|etc|usr|System)\/)[^\s<>"'`]*/g;
  // 结尾中英文标点不属于链接/路径本体
  const TRIM_RE = /[.,;:!?'"”’)\]}，。；：、！？）》」』】]+$/;

  const RichEditorLinks = {
    _bound: false,

    init() {
      if (this._bound) return;
      this._bound = true;
      document.addEventListener('mousedown', (e) => this._onMouseDown(e), true);
      document.addEventListener('click', (e) => this._onClick(e), true);
      // 纯文本链接 / 本地路径的视觉高亮（Custom Highlight，不改动 DOM）
      document.addEventListener('input', (e) => {
        if (this._zoneOf(e.target)) this._scheduleHighlight();
      }, true);
      this._observeHighlight();
      this._refreshHighlights();
    },

    _onMouseDown(e) {
      if (e.button !== 0 || e.altKey) return; // ⌥ 点击保留原生编辑行为
      const area = this._zoneOf(e.target);
      if (!area) return;

      // 1) 真正的超链接
      const anchor = e.target.closest?.('a[href]');
      if (anchor && area.contains(anchor)) {
        const href = String(anchor.getAttribute('href') || '').trim();
        if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
          e.preventDefault();
          this._openUrl(href);
        } else if (/^file:\/\//i.test(href)) {
          e.preventDefault();
          this._revealPath(href);
        }
        return;
      }

      // 2) 纯文本里的链接 / 本地路径
      const hit = this._tokenAtPoint(area, e.clientX, e.clientY);
      if (!hit) return;
      e.preventDefault();
      if (hit.type === 'url') this._openUrl(hit.value);
      else this._revealPath(hit.value);
    },

    /** 命中富文本编辑区（可编辑态）或 Markdown / HTML 预览区 */
    _zoneOf(target) {
      const area = target.closest?.('.rich-editor-area');
      if (area) return area.getAttribute('contenteditable') === 'true' ? area : null;
      return target.closest?.('.rich-editor-render-view') || null;
    },

    // 编辑区 / 预览区内的链接不允许在应用窗口内导航；兜底阻止
    _onClick(e) {
      if (e.altKey) return;
      const zone = this._zoneOf(e.target);
      const anchor = e.target.closest?.('a[href]');
      if (zone && anchor && zone.contains(anchor)) e.preventDefault();
    },

    _tokenAtPoint(area, x, y) {
      const pos = this._caretFromPoint(x, y);
      if (!pos || !area.contains(pos.node)) return null;
      const text = pos.node.nodeValue || '';
      if (!text) return null;

      const candidates = [];
      const collect = (re, type) => {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text))) {
          const raw = String(m[0]).replace(TRIM_RE, '');
          if (!raw) continue;
          candidates.push({ type, value: raw, start: m.index, end: m.index + raw.length });
        }
      };
      collect(URL_RE, 'url');
      collect(FILE_URL_RE, 'path');
      collect(PATH_RE, 'path');
      if (!candidates.length) return null;

      candidates.sort((a, b) => a.start - b.start || b.end - a.end);
      return candidates.find(c => pos.offset >= c.start && pos.offset <= c.end) || null;
    },

    _caretFromPoint(x, y) {
      let range = null;
      if (typeof document.caretRangeFromPoint === 'function') {
        range = document.caretRangeFromPoint(x, y);
      } else if (typeof document.caretPositionFromPoint === 'function') {
        const p = document.caretPositionFromPoint(x, y);
        if (p) range = { startContainer: p.offsetNode, startOffset: p.offset };
      }
      const node = range?.startContainer;
      if (!node || node.nodeType !== Node.TEXT_NODE) return null;
      return { node, offset: range.startOffset };
    },

    // ---- 视觉高亮：URL / 本地路径在编辑区与预览区显示为链接样式 ----

    _observeHighlight() {
      if (typeof MutationObserver !== 'function') return;
      this._hlObserver = new MutationObserver(() => this._scheduleHighlight());
      this._hlObserver.observe(document.body, { childList: true, subtree: true });
    },

    _scheduleHighlight() {
      clearTimeout(this._hlTimer);
      this._hlTimer = setTimeout(() => this._refreshHighlights(), 180);
    },

    _refreshHighlights() {
      const registry = window.CSS?.highlights;
      if (!registry || typeof window.Highlight !== 'function') return;

      const urlRanges = [];
      const pathRanges = [];
      const zones = document.querySelectorAll(
        '.rich-editor-area[contenteditable="true"], .rich-editor-render-view'
      );

      zones.forEach(zone => {
        const walker = document.createTreeWalker(zone, NodeFilter.SHOW_TEXT, {
          acceptNode: (node) => {
            const text = node.nodeValue;
            if (!text || !text.trim()) return NodeFilter.FILTER_REJECT;
            // 真正的 <a> 已有链接样式，不再重复标注
            if (node.parentElement?.closest('a[href]')) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
          }
        });
        let node;
        while ((node = walker.nextNode())) {
          this._tokenRanges(node).forEach(t => {
            const range = document.createRange();
            range.setStart(node, t.start);
            range.setEnd(node, t.end);
            (t.type === 'url' ? urlRanges : pathRanges).push(range);
          });
        }
      });

      registry.delete('rich-link-token');
      registry.delete('rich-path-token');
      if (urlRanges.length) registry.set('rich-link-token', new window.Highlight(...urlRanges));
      if (pathRanges.length) registry.set('rich-path-token', new window.Highlight(...pathRanges));
    },

    /** 单个文本节点内命中的链接 / 路径（重叠片段只保留一个） */
    _tokenRanges(node) {
      const text = node.nodeValue || '';
      const found = [];
      const collect = (re, type) => {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text))) {
          const raw = String(m[0]).replace(TRIM_RE, '');
          if (!raw) continue;
          found.push({ type, start: m.index, end: m.index + raw.length });
        }
      };
      collect(URL_RE, 'url');
      collect(FILE_URL_RE, 'path');
      collect(PATH_RE, 'path');

      found.sort((a, b) => a.start - b.start || b.end - a.end);
      const out = [];
      for (const t of found) {
        const last = out[out.length - 1];
        if (last && t.start < last.end) continue;
        out.push(t);
      }
      return out;
    },

    _openUrl(url) {
      const u = String(url || '').trim();
      if (!u) return;
      if (!window.electronAPI?.openExternal) { this._toast('无法打开链接'); return; }
      try {
        const r = window.electronAPI.openExternal(u);
        if (r?.catch) r.catch(() => this._toast('链接打开失败'));
      } catch (_) { this._toast('链接打开失败'); }
    },

    async _revealPath(raw) {
      const p = String(raw || '').trim();
      if (!p) return;
      if (!window.electronAPI?.openInFinder) { this._toast('无法在 Finder 中显示'); return; }
      try {
        const res = await window.electronAPI.openInFinder(p);
        if (!res || res.success === false) {
          this._toast(res?.error === 'NOT_FOUND' ? '文件不存在，无法在 Finder 中显示' : '无法在 Finder 中显示该文件');
        }
      } catch (_) {
        this._toast('无法在 Finder 中显示该文件');
      }
    },

    _toast(msg) {
      try { window.App?.showToast?.(msg, 'error'); } catch (_) {}
    }
  };

  window.RichEditorLinks = RichEditorLinks;

  // 自注册并初始化（幂等）
  if (window.ModuleRegistry) {
    window.ModuleRegistry.register('richEditorLinks', RichEditorLinks, { order: 125 });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.ModuleRegistry.init('richEditorLinks'));
    } else {
      window.ModuleRegistry.init('richEditorLinks');
    }
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => RichEditorLinks.init());
  } else {
    RichEditorLinks.init();
  }
})();
