'use strict';

/**
 * 对话消息渲染：工具步骤胶囊与产物文件卡。
 * 从 panel-chat.js 拆出，控制单文件体积。
 */

window.PanelChatRender = (function () {
  const { el, icon } = window.PanelChatDom;
  const MAX_STEPS = 12;

  const FILE_TYPES = [
    { re: /\.(docx?|md|txt|rtf|pages)$/i, cls: 'doc', ico: 'doc' },
    { re: /\.(xlsx?|csv|numbers)$/i, cls: 'sheet', ico: 'sheet' },
    { re: /\.(pptx?|key|odp)$/i, cls: 'slide', ico: 'slide' },
    { re: /\.pdf$/i, cls: 'pdf', ico: 'pdf' },
  ];

  function stepIcon(name) {
    const n = String(name || '').toLowerCase();
    if (/search|spotlight|检索|搜索/.test(n)) return 'search';
    if (/doc|read|文档|读取/.test(n)) return 'doc';
    if (/sheet|表格/.test(n)) return 'sheet';
    if (/slide|ppt|演示/.test(n)) return 'slide';
    return 'bolt';
  }

  function renderSteps(steps) {
    const box = el('div', 'steps');
    steps.slice(0, MAX_STEPS).forEach((s) => {
      const label = String((s && s.name) || s || '工具');
      const step = el('span', 'step');
      step.appendChild(icon(stepIcon(label)));
      step.appendChild(document.createTextNode(label));
      box.appendChild(step);
    });
    return box;
  }

  function fileType(name, isDir) {
    if (isDir) return { cls: 'fold', ico: 'folder' };
    const hit = FILE_TYPES.find((t) => t.re.test(name));
    return hit || { cls: 'fold', ico: 'folder' };
  }

  function renderFiles(outputs, api) {
    const box = el('div', 'files');
    outputs.forEach((raw) => {
      const o = typeof raw === 'string' ? { path: raw } : (raw || {});
      const path = String(o.path || '');
      const name = String(o.name || path.split('/').pop() || '未命名文件');
      const t = fileType(name, o.isDir);
      const row = el('div', 'file');
      const fi = el('span', `fi ${t.cls}`);
      fi.appendChild(icon(t.ico));
      row.appendChild(fi);
      const meta = el('div', 'fmeta');
      meta.appendChild(el('div', 'fn', name));
      if (path) meta.appendChild(el('div', 'fp', path));
      row.appendChild(meta);
      const btn = el('button', 'fact', '打开');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (api && api.searchOpen) api.searchOpen({ path });
      });
      row.appendChild(btn);
      box.appendChild(row);
    });
    return box;
  }

  return { renderSteps, renderFiles, stepIcon };
})();
