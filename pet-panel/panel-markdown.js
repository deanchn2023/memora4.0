'use strict';

/**
 * 面板轻量 Markdown 渲染（无外部依赖，CSP 只允许本地脚本）
 *
 * 支持：代码块、行内代码、粗体/斜体、标题、无序/有序列表、引用、分隔线、
 * http(s)/file 链接与裸链接。所有文本先做 HTML 转义，再生成白名单标签。
 */
window.PanelMarkdown = (function () {
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url) {
    const u = String(url || '').trim();
    return /^(https?:|file:)/i.test(u) ? u : '';
  }

  /** URL 在 esc() 后含实体（如 ?a=1&amp;b=2），校验/回填前先还原，避免双重转义 */
  function unescEntities(s) {
    return String(s || '')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }

  function inline(text) {
    let s = esc(text);
    s = s.replace(/`([^`\n]+)`/g, (_m, c) => `<code>${c}</code>`);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    s = s.replace(/_([^_\n]+)_/g, '<em>$1</em>');
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      const safe = safeUrl(unescEntities(url));
      if (!safe) return label;
      return `<a href="${esc(safe)}" target="_blank" rel="noreferrer">${label}</a>`;
    });
    s = s.replace(/(^|[^"'=])(https?:\/\/[^\s<]+)/g, (_m, pre, url) => {
      const safe = safeUrl(unescEntities(url));
      if (!safe) return pre + url;
      return `${pre}<a href="${esc(safe)}" target="_blank" rel="noreferrer">${url}</a>`;
    });
    return s;
  }

  function splitRow(line) {
    let s = String(line || '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
  }

  function isTableSep(line) {
    const cells = splitRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function render(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let inCode = false;
    let codeLines = [];
    let listTag = null;

    const closeList = () => {
      if (listTag) { out.push(`</${listTag}>`); listTag = null; }
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        if (inCode) {
          out.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
          inCode = false;
          codeLines = [];
        } else {
          closeList();
          inCode = true;
        }
        continue;
      }
      if (inCode) { codeLines.push(line); continue; }

      const trimmed = line.replace(/\s+/g, ' ').trim();

      // GFM 表格：表头 + 分隔行 + 数据行
      if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        closeList();
        const header = splitRow(line);
        const rows = [];
        let j = i + 2;
        for (; j < lines.length; j += 1) {
          const rowText = lines[j].trim();
          if (!rowText || !rowText.includes('|')) break;
          rows.push(splitRow(lines[j]));
        }
        out.push('<table><thead><tr>');
        header.forEach((cell) => out.push(`<th>${inline(cell)}</th>`));
        out.push('</tr></thead><tbody>');
        rows.forEach((row) => {
          out.push('<tr>');
          header.forEach((_h, idx) => out.push(`<td>${inline(row[idx] || '')}</td>`));
          out.push('</tr>');
        });
        out.push('</tbody></table>');
        i = j - 1;
        continue;
      }
      if (!trimmed) { closeList(); continue; }

      const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
      if (heading) {
        closeList();
        const level = heading[1].length;
        out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
        continue;
      }
      if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
        closeList();
        out.push('<hr>');
        continue;
      }
      if (/^&gt;\s?/.test(trimmed) || /^>\s?/.test(trimmed)) {
        closeList();
        out.push(`<blockquote>${inline(trimmed.replace(/^&gt;\s?|^>\s?/, ''))}</blockquote>`);
        continue;
      }
      const bullet = /^[-*•]\s+(.+)$/.exec(trimmed);
      if (bullet) {
        if (listTag !== 'ul') { closeList(); out.push('<ul>'); listTag = 'ul'; }
        out.push(`<li>${inline(bullet[1])}</li>`);
        continue;
      }
      const ordered = /^(\d+)[.、)]\s+(.+)$/.exec(trimmed);
      if (ordered) {
        if (listTag !== 'ol') { closeList(); out.push('<ol>'); listTag = 'ol'; }
        out.push(`<li>${inline(ordered[2])}</li>`);
        continue;
      }
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }

    if (inCode && codeLines.length) out.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
    closeList();
    return out.join('\n');
  }

  return { render, escape: esc };
})();
