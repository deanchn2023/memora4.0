'use strict';

/**
 * 对话相关模块共享的 DOM 工具：元素、图标、头像与时间格式。
 */

window.PanelChatDom = (function () {
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    if (cls) svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  }

  // 助手头像统一走桌宠形象；模块缺失时退回内置 SVG
  function avatarEl(cls) {
    if (window.PanelAvatar) return window.PanelAvatar.el(cls);
    return icon('ava', cls);
  }

  function hhmm(at) {
    const d = at ? new Date(at) : new Date();
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  // 消息气泡「复制」按钮：copy(text) 由调用方注入
  function copyButton(col, text, copy) {
    const raw = String(text || '').trim();
    if (!raw || !col || col.querySelector('.copy-row')) return;
    const row = el('div', 'copy-row');
    const btn = el('button', 'mini-copy', '复制');
    btn.type = 'button';
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await copy(raw);
        btn.textContent = '已复制';
      } catch (_) {
        btn.textContent = '复制失败';
      }
      setTimeout(() => { btn.textContent = '复制'; }, 1500);
    });
    row.appendChild(btn);
    col.appendChild(row);
  }

  return { el, icon, avatarEl, hhmm, copyButton };
})();
