'use strict';

/**
 * 对话欢迎态：按模式渲染最近执行任务。
 */

window.PanelChatWelcome = (function () {
  const { el, avatarEl } = window.PanelChatDom;

  function render(opts) {
    const def = opts.mode;
    const wrap = el('div', def.recent ? 'welcome compact' : 'welcome');
    const halo = el('div', 'halo');
    halo.appendChild(avatarEl('ava'));
    wrap.appendChild(halo);
    wrap.appendChild(el('h3', '', '你好，我是小忆'));

    if (def.recent) {
      const recentBox = el('div', 'chat-recent');
      wrap.appendChild(recentBox);
      if (opts.recent) opts.recent.render(recentBox, def.id);
      return wrap;
    }

    return wrap;
  }

  /** 接入一条历史 DSH 会话时的说明块 */
  function renderSession(title) {
    const wrap = el('div', 'welcome compact');
    const halo = el('div', 'halo');
    halo.appendChild(avatarEl('ava'));
    wrap.appendChild(halo);
    wrap.appendChild(el('h3', '', title || '深度执行'));
    wrap.appendChild(el('p', 'sub', '已接入这条 DSH 会话。继续描述下一步，小忆会接着这里执行。'));
    return wrap;
  }

  return { render, renderSession };
})();
