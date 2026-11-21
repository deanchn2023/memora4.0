'use strict';

/**
 * 对话页「豆包工作」：提交任务与结果卡片。
 * 提交走 doubao-cli:run，产物自动归档；详情仍在「豆包任务列表」页管理。
 */

window.PanelChatDoubao = (function () {
  const { el, icon } = window.PanelChatDom;

  function create(opts) {
    const api = (opts && opts.api) || null;

    async function submit(text, attachments) {
      try {
        const r = await api.doubaoRun({
          prompt: text,
          permissionMode: 'always_allow',
          attachments: Array.isArray(attachments) ? attachments : [],
          confirmed: true,
        });
        if (!r || !r.ok) {
          return { ok: false, error: (r && (r.hint || r.error)) || '豆包任务启动失败' };
        }
        return { ok: true, task: r.task || {} };
      } catch (e) {
        return { ok: false, error: (e && e.message) || '豆包任务启动失败' };
      }
    }

    function card(task) {
      const box = el('div', 'files');
      const row = el('div', 'file');
      const fi = el('span', 'fi doubao');
      fi.appendChild(icon('bolt'));
      row.appendChild(fi);

      const meta = el('div', 'fmeta');
      meta.appendChild(el('div', 'fn', task.title || '豆包任务'));
      meta.appendChild(el('div', 'fp', '豆包工作 · 产物自动归档'));
      row.appendChild(meta);

      if (task.id && api && api.doubaoOpen) {
        const open = el('button', 'fact', '打开');
        open.type = 'button';
        open.addEventListener('click', () => {
          api.doubaoOpen({ taskId: task.id, action: 'workspace' });
        });
        row.appendChild(open);
      }
      box.appendChild(row);
      return box;
    }

    return { submit, card };
  }

  return { create };
})();
