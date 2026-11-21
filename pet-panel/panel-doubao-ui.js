'use strict';

/**
 * 豆包页共享 UI 工具：常量、DOM 构造、格式化。
 * 只导出纯函数，不持有状态。
 */

(function () {
  const STATUS_LABEL = {
    starting: '启动中',
    running: '执行中',
    waiting_approval: '待授权',
    done: '已完成',
    failed: '失败',
    canceled: '已取消',
  };
  const CHIP_CLASS = {
    starting: 'running',
    running: 'running',
    waiting_approval: 'pending',
    done: 'succeeded',
    failed: 'failed',
    canceled: 'cancelled',
  };
  const PERMISSION_LABEL = {
    always_allow: '工作区自动允许',
    ask_risky: '高风险时询问',
    ask_always: '每次都询问',
  };
  const TYPE_LABEL = {
    document: '文档',
    spreadsheet: '表格',
    presentation: '演示',
    image: '图片',
    video: '视频',
    audio: '音频',
    archive: '压缩包',
    code: '代码',
    other: '其他',
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function btn(label, onClick, primary) {
    const b = el('button', primary ? 'primary' : 'ghost', label);
    b.addEventListener('click', onClick);
    return b;
  }

  function chip(status) {
    return el('span', `chip ${CHIP_CLASS[status] || ''}`, STATUS_LABEL[status] || status || '未知');
  }

  function fmtWhen(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 60000) return `${Math.max(1, Math.round(n / 1000))} 秒`;
    const m = Math.floor(n / 60000);
    const s = Math.round((n % 60000) / 1000);
    return `${m} 分 ${s} 秒`;
  }

  function fmtSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function section(title, hint) {
    const box = el('div', 'db-section');
    box.appendChild(el('div', 'db-section-title', title));
    if (hint) box.appendChild(el('span', 'db-section-hint', hint));
    return box;
  }

  function empty(text) {
    return el('div', 'db-empty', text);
  }

  window.PanelDoubaoUI = {
    STATUS_LABEL,
    CHIP_CLASS,
    PERMISSION_LABEL,
    TYPE_LABEL,
    el,
    btn,
    chip,
    fmtWhen,
    fmtDuration,
    fmtSize,
    section,
    empty,
  };
})();
