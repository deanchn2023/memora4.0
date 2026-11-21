/**
 * RichEditor - 轻量级富文本编辑器（v3.3 增强版）
 * 基于 contentEditable，Apple Design Language 风格
 * 功能：加粗/斜体/下划线/删除线 | 标题H1-H4 | 文字颜色/高亮 | 代码/引用/分割线
 *       | 有序/无序列表 | 链接/图片 | 撤销 | 清除格式
 * Markdown 快捷输入： # ## ### > - 1. `code` ---
 * 斜杠命令菜单： / 唤出
 * 状态栏：字数统计
 */
class RichEditor {
  constructor(container, options = {}) {
    this.container = typeof container === 'string' ? document.querySelector(container) : container;
    this.options = {
      placeholder: options.placeholder || '',
      minHeight: options.minHeight || 120,
      maxHeight: options.maxHeight || 400,
      toolbar: options.toolbar !== false,
      compact: options.compact || false,
      aiContinue: options.aiContinue !== false,
      onChange: options.onChange || null,
      onAutoSave: options.onAutoSave || null,
      onPasteFile: options.onPasteFile || null,
      onBlur: options.onBlur || null,
      showStatusBar: options.showStatusBar !== false,
      // 初始渲染模式：richtext | markdown | code | html | text
      mode: options.mode || 'richtext',
      onModeChange: options.onModeChange || null,
      // 工具栏项目
      toolbarItems: options.toolbarItems || ['undo', '|', 'bold', 'italic', 'underline', 'strike', '|',
        'heading', 'color', 'highlight', '|', 'code', 'blockquote', 'hr', 'table', '|',
        'orderedList', 'unorderedList', '|', 'link', 'image', 'clearFormat'
      ],
    };

    this.editorId = 'rich-editor-' + Math.random().toString(36).substr(2, 9);
    this._isContinuing = false;
    this._continuationHint = null;
    this._autoSaveTimer = null;
    this._AUTO_SAVE_DELAY = 800; // 自动保存防抖延迟
    this._formatPainterActive = false;
    this._savedFormatRange = null;
    this._currentMode = this.options.mode;
    this._renderView = null;       // 非富文本模式的渲染视图容器
    this._prevContent = '';        // 用于检测内容变化触发自动保存

    // 颜色预设
    this.TEXT_COLORS = [
      '#1d1d1f', '#8e8e93', '#ff3b30', '#ff9500', '#ffcc00',
      '#34c759', '#5ac8fa', '#007aff', '#5856d6', '#af52de'
    ];
    this.HIGHLIGHT_COLORS = [
      null, '#ffeb3b', '#ffcdd2', '#c8e6c9', '#bbdefb',
      '#fff9c4', '#f8bbd0', '#d7ccc8', '#d1c4e9', '#b2dfdb'
    ];

    this._createDOM();
    this._bindEvents();
    this._updateToolbarState();
  }

  _createDOM() {
    this.container.classList.add('rich-editor-wrapper');
    if (this.options.compact) this.container.classList.add('rich-editor-compact');

    // 工具栏
    if (this.options.toolbar) {
      this.toolbar = document.createElement('div');
      this.toolbar.className = 'rich-editor-toolbar';
      this.toolbar.setAttribute('role', 'toolbar');
      this.toolbar.setAttribute('aria-label', '格式化工具栏');

      // 工具栏项目展开/折叠按钮（紧凑模式下可选）
      if (this.options.toolbarItems.length > 12) {
        this.toolbar.classList.add('rich-editor-toolbar-wrapped');
      }

      this.options.toolbarItems.forEach(item => {
        this._addToolbarItem(item);
      });

      // 渲染模式选择器（工具栏右侧）
      this._addModeSelector();

      this.container.appendChild(this.toolbar);
    }

    // 编辑区域
    this.editArea = document.createElement('div');
    this.editArea.className = 'rich-editor-area';
    this.editArea.contentEditable = true;
    this.editArea.id = this.editorId;
    this.editArea.setAttribute('role', 'textbox');
    this.editArea.setAttribute('aria-multiline', 'true');
    this.editArea.setAttribute('aria-placeholder', this.options.placeholder);
    this.editArea.style.minHeight = this.options.minHeight + 'px';
    this.editArea.style.maxHeight = this.options.maxHeight === 'none' ? 'none' : this.options.maxHeight + 'px';
    this.editArea.dataset.placeholder = this.options.placeholder;

    this.container.appendChild(this.editArea);

    // 渲染视图（非富文本模式使用）
    this._renderView = document.createElement('div');
    this._renderView.className = 'rich-editor-render-view';
    this._renderView.style.cssText = `min-height:${this.options.minHeight}px;max-height:${this.options.maxHeight === 'none' ? 'none' : this.options.maxHeight + 'px'};overflow-y:auto;`;
    this._renderView.style.display = 'none';
    this.container.appendChild(this._renderView);

    // 状态栏
    if (this.options.showStatusBar) {
      this.statusBar = document.createElement('div');
      this.statusBar.className = 'rich-editor-statusbar';
      this.statusBar.innerHTML = '<span class="rich-editor-word-count">0 字</span>';
      this.container.appendChild(this.statusBar);
    }

    // 斜杠命令菜单容器
    this._slashMenu = null;

    // 应用初始渲染模式
    this._applyMode(this._currentMode);
  }

  _addToolbarItem(item) {
    if (item === '|') {
      const sep = document.createElement('div');
      sep.className = 'rich-editor-toolbar-sep';
      this.toolbar.appendChild(sep);
      return;
    }

    if (item === 'heading') {
      this._addHeadingDropdown();
      return;
    }
    if (item === 'color') {
      this._addColorButton();
      return;
    }
    if (item === 'highlight') {
      this._addHighlightButton();
      return;
    }
    if (item === 'table') {
      this._addTableButton();
      return;
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rich-editor-toolbar-btn';
    btn.dataset.command = item;
    btn.title = this._getCommandTitle(item);
    btn.innerHTML = this._getCommandIcon(item);
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this._execCommand(item);
    });
    this.toolbar.appendChild(btn);
  }

  _addHeadingDropdown() {
    const wrapper = document.createElement('div');
    wrapper.className = 'rich-editor-dropdown-wrapper';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rich-editor-toolbar-btn rich-editor-dropdown-trigger';
    btn.title = '标题';
    btn.innerHTML = '<span style="font-size:12px;font-weight:600">H</span><span style="font-size:9px;margin-left:1px">▼</span>';

    const menu = document.createElement('div');
    menu.className = 'rich-editor-dropdown-menu';
    menu.innerHTML = `
      <div class="rich-editor-dropdown-item" data-heading="p">正文</div>
      <div class="rich-editor-dropdown-item" data-heading="h1"><span style="font-size:18px;font-weight:700">标题 1</span></div>
      <div class="rich-editor-dropdown-item" data-heading="h2"><span style="font-size:16px;font-weight:600">标题 2</span></div>
      <div class="rich-editor-dropdown-item" data-heading="h3"><span style="font-size:15px;font-weight:600">标题 3</span></div>
      <div class="rich-editor-dropdown-item" data-heading="h4"><span style="font-size:14px;font-weight:500">标题 4</span></div>
    `;

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      menu.classList.toggle('visible');
    });

    menu.querySelectorAll('.rich-editor-dropdown-item').forEach(el => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const heading = el.dataset.heading;
        this._execCommand('heading', heading);
        menu.classList.remove('visible');
      });
    });

    wrapper.appendChild(btn);
    wrapper.appendChild(menu);
    this.toolbar.appendChild(wrapper);

    // 点击外部关闭
    document.addEventListener('mousedown', (e) => {
      if (!wrapper.contains(e.target)) menu.classList.remove('visible');
    });
  }

  _addColorButton() {
    const wrapper = document.createElement('div');
    wrapper.className = 'rich-editor-dropdown-wrapper rich-editor-color-wrapper';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rich-editor-toolbar-btn rich-editor-dropdown-trigger';
    btn.title = '文字颜色';
    btn.innerHTML = '<span style="font-size:12px">A</span><span style="display:block;width:10px;height:2px;background:var(--text-primary);margin:0 auto"></span>';

    const popover = document.createElement('div');
    popover.className = 'rich-editor-color-popover';
    popover.innerHTML = this.TEXT_COLORS.map(c =>
      `<div class="rich-editor-color-swatch" data-color="${c}" style="background:${c};${c === '#1d1d1f' ? 'border:1px solid rgba(255,255,255,0.15)' : ''}"></div>`
    ).join('') + `<div class="rich-editor-color-swatch rich-editor-color-none" data-color="" title="清除颜色">✕</div>`;
    popover.style.display = 'none';

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      popover.style.display = popover.style.display === 'none' ? 'flex' : 'none';
    });

    popover.querySelectorAll('.rich-editor-color-swatch').forEach(el => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this._execCommand('color', el.dataset.color);
        popover.style.display = 'none';
      });
    });

    wrapper.appendChild(btn);
    wrapper.appendChild(popover);
    this.toolbar.appendChild(wrapper);

    document.addEventListener('mousedown', (e) => {
      if (!wrapper.contains(e.target)) popover.style.display = 'none';
    });
  }

  _addHighlightButton() {
    const wrapper = document.createElement('div');
    wrapper.className = 'rich-editor-dropdown-wrapper rich-editor-color-wrapper';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rich-editor-toolbar-btn rich-editor-dropdown-trigger';
    btn.title = '背景高亮';
    btn.innerHTML = '<span style="font-size:12px;background:#ffeb3b;border-radius:2px;padding:0 2px">A</span>';

    const popover = document.createElement('div');
    popover.className = 'rich-editor-color-popover';
    popover.innerHTML = this.HIGHLIGHT_COLORS.map(c =>
      `<div class="rich-editor-color-swatch rich-editor-hl-swatch" data-color="${c || ''}" style="background:${c || 'transparent'};${!c ? 'border:1px dashed var(--border-color)' : ''}" title="${c || '清除'}"></div>`
    ).join('');

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      popover.style.display = popover.style.display === 'none' ? 'flex' : 'none';
    });

    popover.querySelectorAll('.rich-editor-color-swatch').forEach(el => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this._execCommand('highlight', el.dataset.color || null);
        popover.style.display = 'none';
      });
    });

    wrapper.appendChild(btn);
    wrapper.appendChild(popover);
    this.toolbar.appendChild(wrapper);

    document.addEventListener('mousedown', (e) => {
      if (!wrapper.contains(e.target)) popover.style.display = 'none';
    });
  }

  _addTableButton() {
    const wrapper = document.createElement('div');
    wrapper.className = 'rich-editor-dropdown-wrapper';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rich-editor-toolbar-btn rich-editor-dropdown-trigger';
    btn.title = '插入表格';
    btn.innerHTML = '⊞';

    const popover = document.createElement('div');
    popover.className = 'rich-editor-table-popover';
    const GRID_SIZE = 8;
    const grid = document.createElement('div');
    grid.className = 'rich-editor-table-grid';
    grid.style.gridTemplateColumns = `repeat(${GRID_SIZE}, 18px)`;

    let activeRows = 0, activeCols = 0;
    const label = document.createElement('div');
    label.className = 'rich-editor-table-label';
    label.textContent = `${activeRows} × ${activeCols}`;

    const cells = [];
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const cell = document.createElement('div');
        cell.className = 'rich-editor-table-cell';
        cell.dataset.row = r;
        cell.dataset.col = c;
        cell.addEventListener('mouseenter', () => {
          activeRows = r + 1;
          activeCols = c + 1;
          cells.forEach((cl, i) => {
            const rr = Math.floor(i / GRID_SIZE);
            const cc = i % GRID_SIZE;
            cl.classList.toggle('active', rr <= r && cc <= c);
          });
          label.textContent = `${activeRows} × ${activeCols}`;
        });
        cell.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (activeRows > 0 && activeCols > 0) {
            this._insertTable(activeRows, activeCols);
          }
          popover.classList.remove('visible');
        });
        cells.push(cell);
        grid.appendChild(cell);
      }
    }

    popover.appendChild(grid);
    popover.appendChild(label);
    wrapper.appendChild(btn);
    wrapper.appendChild(popover);

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      popover.classList.toggle('visible');
      if (popover.classList.contains('visible')) {
        activeRows = 0; activeCols = 0;
        cells.forEach(cl => cl.classList.remove('active'));
        label.textContent = '0 × 0';
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (!wrapper.contains(e.target)) popover.classList.remove('visible');
    });

    this.toolbar.appendChild(wrapper);
  }

  _insertTable(rows, cols) {
    const table = document.createElement('table');
    table.style.cssText = 'width:100%;border-collapse:collapse;margin:8px 0;';
    
    for (let r = 0; r < rows; r++) {
      const tr = document.createElement('tr');
      for (let c = 0; c < cols; c++) {
        const cell = document.createElement(r === 0 ? 'th' : 'td');
        cell.style.cssText = 'border:1px solid var(--border-color,#d1d1d6);padding:6px 10px;text-align:left;font-size:13px;';
        if (r === 0) cell.style.cssText += 'font-weight:600;background:var(--bg-secondary,#f5f5f7);';
        cell.innerHTML = r === 0 ? `标题 ${c + 1}` : `&nbsp;`;
        // 使单元格可编辑
        cell.contentEditable = true;
        tr.appendChild(cell);
      }
      table.appendChild(tr);
    }

    // 插入到编辑器
    this.editArea.focus();
    document.execCommand('insertHTML', false, table.outerHTML);

    this._updateToolbarState();
    this._updateWordCount();
    this._triggerAutoSave();
    if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
  }

  // ========== 渲染模式系统 ==========

  /** 添加渲染模式选择器到工具栏 */
  _addModeSelector() {
    const wrapper = document.createElement('div');
    wrapper.className = 'rich-editor-mode-wrapper';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rich-editor-mode-btn';
    btn.title = '切换渲染模式';
    btn.innerHTML = `<span class="rich-editor-mode-icon">${this._modeLabel(this._currentMode)}</span>`;

    const dropdown = document.createElement('div');
    dropdown.className = 'rich-editor-mode-dropdown';
    const modes = [
      { id: 'richtext', label: '📝 富文本' },
      { id: 'markdown', label: '⬇️ Markdown' },
      { id: 'code', label: '&lt;/&gt; 代码' },
      { id: 'html', label: '🌐 HTML' },
      { id: 'text', label: 'T 文本' },
    ];
    dropdown.innerHTML = modes.map(m =>
      `<div class="rich-editor-mode-option ${m.id === this._currentMode ? 'active' : ''}" data-mode="${m.id}">${m.label}</div>`
    ).join('');

    wrapper.appendChild(btn);
    wrapper.appendChild(dropdown);

    // 点击按钮切换展开/收起
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isVisible = dropdown.classList.contains('visible');
      document.querySelectorAll('.rich-editor-mode-dropdown.visible').forEach(d => d.classList.remove('visible'));
      if (!isVisible) dropdown.classList.add('visible');
    });

    // 选择模式
    dropdown.addEventListener('mousedown', (e) => {
      const opt = e.target.closest('.rich-editor-mode-option');
      if (!opt) return;
      e.preventDefault();
      e.stopPropagation();
      const mode = opt.dataset.mode;
      dropdown.querySelectorAll('.rich-editor-mode-option').forEach(o => o.classList.remove('active'));
      opt.classList.add('active');
      dropdown.classList.remove('visible');
      this._switchMode(mode);
      btn.querySelector('.rich-editor-mode-icon').textContent = this._modeLabel(mode);
    });

    // 点击外部关闭
    document.addEventListener('mousedown', (e) => {
      if (!wrapper.contains(e.target)) dropdown.classList.remove('visible');
    });

    // 插入到工具栏右侧
    this.toolbar.appendChild(wrapper);
  }

  /** 模式显示标签 */
  _modeLabel(mode) {
    const labels = { richtext: '📝', markdown: '⬇️', code: '&lt;/&gt;', html: '🌐', text: 'T' };
    return labels[mode] || '📝';
  }

  /** 切换渲染模式 */
  _switchMode(mode) {
    if (mode === this._currentMode) return;
    // 离开富文本模式时同步内容到 _prevContent
    if (this._currentMode === 'richtext') {
      this._prevContent = this.editArea.innerHTML;
    }
    this._currentMode = mode;
    this._applyMode(mode);
    if (this.options.onModeChange) this.options.onModeChange(mode);
    this._triggerAutoSave();
  }

  /** 应用渲染模式 */
  _applyMode(mode) {
    // 隐藏/显示富文本编辑区
    if (mode === 'richtext') {
      this.editArea.style.display = '';
      this.editArea.contentEditable = true;
      this._renderView.style.display = 'none';
      // 恢复之前的内容
      if (this._prevContent) {
        this.editArea.innerHTML = this._prevContent;
        this._prevContent = '';
      }
      // 更新工具栏可用状态
      this.toolbar.querySelectorAll('.rich-editor-toolbar-btn, .rich-editor-dropdown-wrapper').forEach(el => {
        el.style.display = '';
      });
    } else {
      this.editArea.style.display = 'none';
      this.editArea.contentEditable = false;
      this._renderView.style.display = '';
      // 非富文本模式隐藏部分工具栏按钮
      this.toolbar.querySelectorAll('.rich-editor-toolbar-btn, .rich-editor-dropdown-wrapper').forEach(el => {
        if (!el.closest('.rich-editor-mode-wrapper')) el.style.display = 'none';
      });
      this._renderViewMode(mode);
    }
    this._updateWordCount();
  }

  /** 根据模式渲染内容 */
  _renderViewMode(mode) {
    const text = this.getText();
    if (!text.trim()) {
      this._renderView.innerHTML = `<div class="rich-editor-render-empty">${this._escapeHtml(this.options.placeholder || '暂无内容')}</div>`;
      return;
    }

    switch (mode) {
      case 'markdown':
        this._renderMarkdown(text);
        break;
      case 'code':
        this._renderCode(text);
        break;
      case 'html':
        this._renderHtml(text);
        break;
      case 'text':
        this._renderText(text);
        break;
      default:
        this._renderView.innerHTML = '';
    }
  }

  /** 渲染 Markdown 预览 */
  _renderMarkdown(text) {
    try {
      if (typeof marked !== 'undefined') {
        const html = marked.parse(text, { breaks: true, gfm: true });
        this._renderView.innerHTML = `<div class="rich-editor-md-body">${html}</div>`;
      } else {
        // fallback: 简单渲染
        this._renderView.innerHTML = `<pre class="rich-editor-plain-view">${this._escapeHtml(text)}</pre>`;
      }
    } catch (e) {
      this._renderView.innerHTML = `<pre class="rich-editor-plain-view">${this._escapeHtml(text)}</pre>`;
    }
  }

  /** 渲染代码高亮 */
  _renderCode(text) {
    try {
      if (typeof hljs !== 'undefined') {
        const result = hljs.highlightAuto(text);
        this._renderView.innerHTML = `<div class="rich-editor-code-header">${result.language || 'auto'}</div><pre><code class="hljs">${result.value}</code></pre>`;
      } else {
        this._renderView.innerHTML = `<pre class="rich-editor-plain-view">${this._escapeHtml(text)}</pre>`;
      }
    } catch (e) {
      this._renderView.innerHTML = `<pre class="rich-editor-plain-view">${this._escapeHtml(text)}</pre>`;
    }
  }

  /** 渲染 HTML 预览 */
  _renderHtml(text) {
    // 如果内容本身不是完整 HTML，包在基本结构中
    const htmlContent = text.trim().toLowerCase().startsWith('<!doctype') || text.trim().toLowerCase().startsWith('<html')
      ? text
      : `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:16px;line-height:1.6;color:#1d1d1f;margin:0}img{max-width:100%}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d1d1d6;padding:6px 10px}</style></head><body>${text}</body></html>`;
    this._renderView.innerHTML = `<div class="rich-editor-html-container"><iframe class="rich-editor-html-iframe" sandbox="allow-scripts" srcdoc="${this._escapeHtml(htmlContent)}"></iframe></div>`;
    // iframe 加载后自适应高度
    setTimeout(() => {
      const iframe = this._renderView.querySelector('.rich-editor-html-iframe');
      if (iframe) {
        try {
          const doc = iframe.contentDocument || iframe.contentWindow.document;
          if (doc && doc.body) {
            iframe.style.height = Math.min(doc.body.scrollHeight + 20, this.options.maxHeight) + 'px';
          }
        } catch(e) {}
      }
    }, 50);
  }

  /** 渲染纯文本 */
  _renderText(text) {
    this._renderView.innerHTML = `<pre class="rich-editor-plain-view rich-editor-text-view">${this._escapeHtml(text)}</pre>`;
  }

  /** 检测内容最适合的渲染模式 */
  static detectContentMode(content) {
    if (!content || !content.trim()) return null;
    const text = content.trim();

    // HTML 检测：包含完整的 HTML 标签结构
    if (/<html[\s>]|<\!DOCTYPE|<div[\s>]|<p[\s>]|<h[1-6][\s>]|<table[\s>]|<form[\s>]/i.test(text)) {
      return 'html';
    }

    // Markdown 检测：包含 Markdown 语法标记
    const mdPatterns = [/^#{1,6}\s/m, /^>\s/m, /^-{3,}$/m, /```[\s\S]*```/, /^\*\*.*\*\*$/m, /\[.+\]\(.+\)/];
    let mdScore = 0;
    mdPatterns.forEach(p => { if (p.test(text)) mdScore++; });
    if (mdScore >= 2) return 'markdown';

    // 代码检测：包含编程语言关键字或结构
    const codePatterns = [/^(import|from|def |class |function|const |let |var |fn |pub |use )/m,
      /^#include|^package |^using System/m, /^\/\/.*$/m, /^\/\*[\s\S]*\*\//m,
      /<script[\s>]/i, /<\?php/i, /^```/m];
    let codeScore = 0;
    codePatterns.forEach(p => { if (p.test(text)) codeScore++; });
    if (codeScore >= 2) return 'code';

    // 纯代码（没有自然语言比例）
    const words = text.split(/\s+/).filter(w => w.length > 0);
    if (words.length > 10) {
      const punctuationRatio = (text.match(/[{}();,=+\-*/<>!&|\[\]]/g) || []).length / words.length;
      if (punctuationRatio > 0.5) return 'code';
    }

    return null; // 无法确定，保持当前模式
  }

  /** 获取当前渲染模式 */
  getMode() { return this._currentMode; }

  /** 获取 HTML 内容 */
  getHTML() {
    if (this._currentMode === 'richtext') {
      return this.isEmpty() ? '' : this.editArea.innerHTML;
    }
    return this._prevContent || this.editArea.innerHTML || '';
  }

  /** 获取纯文本内容 */
  getText() {
    if (this._currentMode === 'richtext') {
      return this.editArea.textContent || '';
    }
    const html = this._prevContent || this.editArea.innerHTML || '';
    const div = document.createElement('div');
    div.innerHTML = html;
    return div.textContent || div.innerText || '';
  }

  /** 设置 HTML 内容 */
  setHTML(html) {
    this.editArea.innerHTML = html || '';
    this._prevContent = html || '';
    if (this._currentMode !== 'richtext') {
      this._renderViewMode(this._currentMode);
    }
    this._updateWordCount();
  }

  /** 设置文本内容 */
  setText(text) {
    this.editArea.textContent = text || '';
    this._prevContent = text || '';
    if (this._currentMode !== 'richtext') {
      this._renderViewMode(this._currentMode);
    }
    this._updateWordCount();
  }

  /** 是否为空 */
  isEmpty() {
    const text = this.editArea.textContent?.trim() || '';
    const html = this.editArea.innerHTML?.trim() || '';
    return text === '' && (!html || html === '<br>');
  }

  /** 转义 HTML */
  _escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  _bindEvents() {
    // 占位符
    this.editArea.addEventListener('focus', () => {
      if (this.isEmpty()) this.editArea.innerHTML = '';
      this.container.classList.add('rich-editor-focused');
    });
    this.editArea.addEventListener('blur', () => {
      this.container.classList.remove('rich-editor-focused');
      if (this.isEmpty()) this.editArea.innerHTML = '';
      if (typeof this.options.onBlur === 'function') {
        try { this.options.onBlur(this.getHTML(), this.getText()); } catch (e) { console.error('[RichEditor] onBlur error:', e); }
      }
    });

    // 输入监听 + 自动保存 + Markdown 快捷输入
    this.editArea.addEventListener('input', () => {
      this._updateToolbarState();
      this._updateWordCount();
      this._triggerAutoSave();
      this._checkSlashCommand();
      this._checkInlineCode();
    });

    // 键盘快捷键 + Markdown 快捷输入触发
    this.editArea.addEventListener('keydown', (e) => {
      const meta = e.ctrlKey || e.metaKey;
      if (meta && e.key === 'b') { e.preventDefault(); this._execCommand('bold'); return; }
      if (meta && e.key === 'i') { e.preventDefault(); this._execCommand('italic'); return; }
      if (meta && e.key === 'u') { e.preventDefault(); this._execCommand('underline'); return; }
      if (meta && e.shiftKey && e.key === 'S') { e.preventDefault(); this._execCommand('strike'); return; }
      if (meta && e.shiftKey && e.key === 'K') { e.preventDefault(); this._execCommand('code'); return; }
      if (meta && e.shiftKey && e.key === 'M') { e.preventDefault(); this._execCommand('blockquote'); return; }
      if (meta && e.shiftKey && e.key === '7') { e.preventDefault(); this._execCommand('orderedList'); return; }
      if (meta && e.shiftKey && e.key === '8') { e.preventDefault(); this._execCommand('unorderedList'); return; }
      if (meta && e.key === 'z') { e.preventDefault(); this._execCommand('undo'); return; }

      if (e.key === 'Enter') this._applyMarkdownShortcuts();
      if (e.key === 'Tab' && this.options.aiContinue) {
        e.preventDefault();
        this._aiContinueWrite();
      }
      if (e.key === 'Escape') {
        // 关闭斜杠菜单
        if (this._slashMenu) {
          e.preventDefault();
          this._hideSlashMenu();
        }
      }
      if (e.key === ' ' || e.key === 'Enter') {
        // 空格后触发 Markdown 检测
        setTimeout(() => this._applyMarkdownShortcuts(), 0);
      }
    });

    // 粘贴
    this.editArea.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          if (it.kind === 'file') {
            const file = it.getAsFile();
            // 注入式文件处理：由宿主决定如何落盘/插入（默认用于笔记附件）
            if (file && typeof this.options.onPasteFile === 'function') {
              e.preventDefault();
              try { this.options.onPasteFile(file); } catch (err) { console.error('[RichEditor] onPasteFile error:', err); }
              return;
            }
            if (file && it.type.startsWith('image/')) {
              e.preventDefault();
              this._insertImage(file);
              return;
            }
          }
        }
      }
      const html = e.clipboardData?.getData('text/html');
      if (html) {
        e.preventDefault();
        const plain = e.clipboardData?.getData('text/plain') || '';
        // 清洗来源标记（类名 / 主题色等），只保留语义格式；见 paste-utils.js
        const clean = window.PasteUtils?.normalizeHTML(html) || '';
        let inserted = false;
        if (window.PasteUtils?.hasVisibleContent(clean)) {
          try { inserted = document.execCommand('insertHTML', false, clean); } catch (_) { inserted = false; }
        }
        // 清洗后无可显示内容或富文本插入失败：回退纯文本，保证粘贴一定有结果
        if (!inserted && plain) document.execCommand('insertText', false, plain);
        return;
      }
    });

    // 工具栏状态更新
    this.editArea.addEventListener('mouseup', () => this._updateToolbarState());
    this.editArea.addEventListener('keyup', () => {
      this._updateToolbarState();
      this._checkSlashCommand();
    });

    // 右键表格上下文菜单
    this.editArea.addEventListener('contextmenu', (e) => {
      const cell = e.target.closest('th, td');
      if (cell && cell.closest('table')) {
        e.preventDefault();
        this._showTableContextMenu(e, cell);
      }
    });
  }

  _updateWordCount() {
    if (!this.statusBar) return;
    const count = this.getText().length;
    this.statusBar.querySelector('.rich-editor-word-count').textContent =
      count + (this.options.compact ? '' : ' 字');
  }

  _triggerAutoSave() {
    if (!this.options.onAutoSave) return;
    clearTimeout(this._autoSaveTimer);
    this._autoSaveTimer = setTimeout(() => {
      if (this.options.onAutoSave) {
        this.options.onAutoSave(this.getHTML(), this.getText());
      }
    }, this._AUTO_SAVE_DELAY);
  }

  _applyMarkdownShortcuts() {
    const text = this.editArea.textContent || '';
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const lineStart = this._getLineStartText();

    // 仅在行首匹配
    if (!lineStart) return;

    // # → H1, ## → H2, ### → H3, #### → H4
    const headingMatch = lineStart.match(/^(#{1,4})\s$/);
    if (headingMatch) {
      this._replaceLineText(headingMatch[0], '');
      this._execCommand('heading', 'h' + headingMatch[1].length);
      return;
    }

    // > → blockquote
    if (lineStart === '> ') {
      this._replaceLineText('> ', '');
      this._execCommand('blockquote');
      return;
    }

    // - 或 * → unorderedList
    if (/^[-*]\s$/.test(lineStart)) {
      this._replaceLineText(lineStart, '');
      this._execCommand('unorderedList');
      return;
    }

    // 1. → orderedList
    if (/^\d+\.\s$/.test(lineStart)) {
      this._replaceLineText(lineStart, '');
      this._execCommand('orderedList');
      return;
    }

    // --- → hr
    if (lineStart === '---\n' || lineStart === '---') {
      const isNewline = lineStart.endsWith('\n');
      this._replaceLineText(lineStart, isNewline ? '' : '');
      this._execCommand('hr');
      return;
    }
  }

  _getLineStartText() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return '';
    const node = sel.anchorNode;
    if (!node) return '';
    const text = node.textContent || '';
    const offset = sel.anchorOffset;
    // 获取光标到行首的文本
    const beforeCursor = text.substring(0, offset);
    const lastNewline = beforeCursor.lastIndexOf('\n');
    return lastNewline >= 0 ? beforeCursor.substring(lastNewline + 1) : beforeCursor;
  }

  _replaceLineText(oldText, newText) {
    try {
      document.execCommand('insertText', false, newText);
    } catch (e) { /* ignore */ }
  }

  // === 斜杠命令菜单 ===
  _checkSlashCommand() {
    const sel = window.getSelection();
    if (!sel.rangeCount) { this._hideSlashMenu(); return; }
    const text = this._getLineStartText();

    if (text === '/') {
      this._showSlashMenu();
    } else if (text && text.startsWith('/')) {
      // 已经显示菜单时，可以支持过滤，暂不过滤
    } else {
      this._hideSlashMenu();
    }
  }

  _showSlashMenu() {
    if (this._slashMenu) return;

    const menu = document.createElement('div');
    menu.className = 'rich-editor-slash-menu';
    menu.innerHTML = `
      <div class="rich-editor-slash-header">快速插入</div>
      <div class="rich-editor-slash-item" data-cmd="heading,h1"><span class="slash-icon">🔤</span>标题 1</div>
      <div class="rich-editor-slash-item" data-cmd="heading,h2"><span class="slash-icon">🔤</span>标题 2</div>
      <div class="rich-editor-slash-item" data-cmd="heading,h3"><span class="slash-icon">🔤</span>标题 3</div>
      <div class="rich-editor-slash-item" data-cmd="code"><span class="slash-icon">💻</span>代码块</div>
      <div class="rich-editor-slash-item" data-cmd="blockquote"><span class="slash-icon">💬</span>引用</div>
      <div class="rich-editor-slash-item" data-cmd="hr"><span class="slash-icon">─</span>分割线</div>
      <div class="rich-editor-slash-item" data-cmd="unorderedList"><span class="slash-icon">•</span>无序列表</div>
      <div class="rich-editor-slash-item" data-cmd="orderedList"><span class="slash-icon">1.</span>有序列表</div>
    `;

    menu.querySelectorAll('.rich-editor-slash-item').forEach(el => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const [cmd, arg] = el.dataset.cmd.split(',');
        // 先删除斜杠
        this._replaceLineText('/', '');
        this._execCommand(cmd, arg || undefined);
        this._hideSlashMenu();
      });
    });

    // 定位到光标附近
    this.editArea.parentNode.appendChild(menu);
    this._slashMenu = menu;

    // 点击外部关闭
    setTimeout(() => {
      document.addEventListener('mousedown', this._slashMenuOutsideHandler = (e) => {
        if (this._slashMenu && !this._slashMenu.contains(e.target) && e.target !== this.editArea) {
          this._hideSlashMenu();
        }
      });
    }, 0);
  }

  _hideSlashMenu() {
    if (this._slashMenu) {
      this._slashMenu.remove();
      this._slashMenu = null;
    }
    if (this._slashMenuOutsideHandler) {
      document.removeEventListener('mousedown', this._slashMenuOutsideHandler);
      this._slashMenuOutsideHandler = null;
    }
  }

  // === 行内代码快捷输入 `code` ===
  _checkInlineCode() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const text = node.textContent || '';
    const offset = sel.anchorOffset;

    // 检查刚输入的是否为闭合反引号
    if (offset < 2) return;
    if (text[offset - 1] !== '`') return;

    // 向前查找开头反引号
    const beforeCursor = text.substring(0, offset - 1);
    const openIdx = beforeCursor.lastIndexOf('`');
    if (openIdx === -1) return;

    const codeContent = beforeCursor.substring(openIdx + 1);
    if (!codeContent) return;

    // 替换 `code` 为 <code>code</code>
    const beforeText = text.substring(0, openIdx);
    const afterText = text.substring(offset);

    // 拆分文本节点
    node.textContent = beforeText;

    const codeEl = document.createElement('code');
    codeEl.textContent = codeContent;

    const afterNode = document.createTextNode(afterText);
    node.parentNode.insertBefore(codeEl, node.nextSibling);
    node.parentNode.insertBefore(afterNode, codeEl.nextSibling);

    // 将光标移到 <code> 之后
    const newRange = document.createRange();
    newRange.setStart(afterNode, afterNode.textContent.length);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);

    this._updateToolbarState();
    this._updateWordCount();
    this._triggerAutoSave();
    if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
  }

  // === 表格右键上下文菜单 ===
  _showTableContextMenu(e, cell) {
    // 移除已有菜单
    this._hideTableContextMenu();

    const menu = document.createElement('div');
    menu.className = 'rich-editor-table-contextmenu';
    menu.innerHTML = `
      <div class="rich-editor-contextmenu-item" data-action="insert-row-above">⬆ 在上方插入行</div>
      <div class="rich-editor-contextmenu-item" data-action="insert-row-below">⬇ 在下方插入行</div>
      <div class="rich-editor-contextmenu-separator"></div>
      <div class="rich-editor-contextmenu-item" data-action="insert-col-left">⬅ 在左侧插入列</div>
      <div class="rich-editor-contextmenu-item" data-action="insert-col-right">➡ 在右侧插入列</div>
      <div class="rich-editor-contextmenu-separator"></div>
      <div class="rich-editor-contextmenu-item" data-action="delete-row">✕ 删除行</div>
      <div class="rich-editor-contextmenu-item" data-action="delete-col">✕ 删除列</div>
    `;

    // 定位菜单
    const rect = this.editArea.getBoundingClientRect();
    menu.style.left = Math.min(e.clientX - rect.left, rect.width - 200) + 'px';
    menu.style.top = Math.min(e.clientY - rect.top, rect.height - 300) + 'px';

    this.editArea.parentNode.appendChild(menu);
    this._tableContextMenu = menu;
    this._tableContextCell = cell;

    // 绑定操作
    menu.querySelectorAll('.rich-editor-contextmenu-item').forEach(el => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const action = el.dataset.action;
        this._executeTableAction(action, cell);
        this._hideTableContextMenu();
      });
    });

    // 点击外部关闭
    setTimeout(() => {
      document.addEventListener('mousedown', this._contextMenuOutsideHandler = (e) => {
        if (this._tableContextMenu && !this._tableContextMenu.contains(e.target)) {
          this._hideTableContextMenu();
        }
      });
    }, 0);
  }

  _hideTableContextMenu() {
    if (this._tableContextMenu) {
      this._tableContextMenu.remove();
      this._tableContextMenu = null;
      this._tableContextCell = null;
    }
    if (this._contextMenuOutsideHandler) {
      document.removeEventListener('mousedown', this._contextMenuOutsideHandler);
      this._contextMenuOutsideHandler = null;
    }
  }

  _executeTableAction(action, cell) {
    const table = cell.closest('table');
    if (!table) return;
    const rows = Array.from(table.rows);
    const cellIdx = cell.cellIndex;
    const rowIdx = cell.parentElement.rowIndex;

    switch (action) {
      case 'insert-row-above': {
        const newRow = table.insertRow(rowIdx);
        const cols = table.rows[0].cells.length;
        const isHeader = rowIdx === 0;
        for (let c = 0; c < cols; c++) {
          const newCell = newRow.insertCell(c);
          newCell.style.cssText = cell.style.cssText;
          newCell.contentEditable = true;
          newCell.innerHTML = isHeader ? `标题 ${c + 1}` : '&nbsp;';
          if (isHeader) {
            newCell.outerHTML = newCell.outerHTML.replace(/td/i, 'th');
          }
        }
        break;
      }
      case 'insert-row-below': {
        const newRow = table.insertRow(rowIdx + 1);
        const cols = table.rows[0].cells.length;
        for (let c = 0; c < cols; c++) {
          const newCell = newRow.insertCell(c);
          newCell.style.cssText = cell.style.cssText;
          newCell.contentEditable = true;
          newCell.innerHTML = '&nbsp;';
        }
        break;
      }
      case 'insert-col-left': {
        for (let r = 0; r < rows.length; r++) {
          const idx = r === 0 ? cellIdx : Math.min(cellIdx, rows[r].cells.length);
          const newCell = rows[r].insertCell(idx);
          newCell.style.cssText = cell.style.cssText;
          newCell.contentEditable = true;
          if (r === 0) {
            newCell.outerHTML = newCell.outerHTML.replace(/td/i, 'th');
            newCell.innerHTML = `标题`;
          } else {
            newCell.innerHTML = '&nbsp;';
          }
        }
        break;
      }
      case 'insert-col-right': {
        const insertIdx = cellIdx + 1;
        for (let r = 0; r < rows.length; r++) {
          const idx = Math.min(insertIdx, rows[r].cells.length);
          const newCell = rows[r].insertCell(idx);
          newCell.style.cssText = cell.style.cssText;
          newCell.contentEditable = true;
          if (r === 0) {
            newCell.outerHTML = newCell.outerHTML.replace(/td/i, 'th');
            newCell.innerHTML = `标题`;
          } else {
            newCell.innerHTML = '&nbsp;';
          }
        }
        break;
      }
      case 'delete-row': {
        if (rows.length <= 1) break;
        table.deleteRow(rowIdx);
        break;
      }
      case 'delete-col': {
        if (rows[0].cells.length <= 1) break;
        for (let r = 0; r < rows.length; r++) {
          rows[r].deleteCell(cellIdx);
        }
        break;
      }
    }

    this._updateToolbarState();
    this._updateWordCount();
    this._triggerAutoSave();
    if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
  }

  // === 格式刷 ===
  _toggleFormatPainter() {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return;
    this._formatPainterActive = true;
    this._savedFormatRange = sel.getRangeAt(0).cloneRange();
    // 视觉提示
    const btn = this.toolbar?.querySelector('[data-command="formatPainter"]');
    if (btn) btn.classList.add('active');
  }

  _applyFormatPainter() {
    if (!this._formatPainterActive || !this._savedFormatRange) return;

    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return;

    // 从保存的范围提取样式
    const savedRange = this._savedFormatRange;
    const savedEl = savedRange.startContainer.parentElement || savedRange.startContainer;
    const computed = window.getComputedStyle(savedEl);

    const targetRange = sel.getRangeAt(0);

    // 应用样式到目标选区
    const span = document.createElement('span');
    span.style.fontWeight = computed.fontWeight >= 600 ? 'bold' : span.style.fontWeight;
    span.style.fontStyle = computed.fontStyle;
    span.style.textDecoration = computed.textDecoration;
    span.style.color = computed.color;

    try {
      targetRange.surroundContents(span);
    } catch (e) {
      // 复杂选区时 fallback：用更保守的方式
      const fragment = targetRange.extractContents();
      span.appendChild(fragment);
      targetRange.insertNode(span);
    }

    this._formatPainterActive = false;
    const btn = this.toolbar?.querySelector('[data-command="formatPainter"]');
    if (btn) btn.classList.remove('active');
    this._savedFormatRange = null;
  }

  // === AI 续写 ===
  async _aiContinueWrite() {
    if (this._isContinuing) return;
    const text = this.getText().trim();
    if (!text) return;

    this._isContinuing = true;
    this._showContinuationHint('✨ 续写中...');

    try {
      const sentences = text.split(/[。！？\n.!?]+/).filter(s => s.trim());
      const contextSentences = sentences.slice(-5);
      const context = contextSentences.join('。');

      if (window.electronAPI?.aiContinueWrite) {
        const result = await window.electronAPI.aiContinueWrite(context);
        if (result.success && result.continuation) {
          const continuation = result.continuation.trim();
          if (continuation) {
            this.editArea.focus();
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(this.editArea);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
            const currentHTML = this.editArea.innerHTML;
            const endsWithNewline = currentHTML.endsWith('<br>') || currentHTML.endsWith('</div>');
            document.execCommand('insertHTML', false, (endsWithNewline ? '' : ' ') + continuation);
            if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
            this._triggerAutoSave();
          }
          this._showContinuationHint('✅ 已续写');
        } else {
          this._showContinuationHint('❌ ' + (result.error || '续写失败'));
        }
      } else {
        this._showContinuationHint('❌ 续写功能不可用');
      }
    } catch (err) {
      console.error('[RichEditor] AI continue error:', err);
      this._showContinuationHint('❌ 续写出错');
    } finally {
      this._isContinuing = false;
      setTimeout(() => this._hideContinuationHint(), 2000);
    }
  }

  _showContinuationHint(text) {
    this._hideContinuationHint();
    const hint = document.createElement('div');
    hint.className = 'rich-editor-continue-hint';
    hint.textContent = text;
    hint.style.cssText = `
      position: absolute; bottom: 8px; right: 12px;
      font-size: 12px; color: var(--primary-color);
      background: var(--bg-glass); backdrop-filter: blur(8px);
      padding: 4px 10px; border-radius: 6px;
      pointer-events: none; z-index: 10;
      animation: fadeIn 0.2s ease;
    `;
    this.container.style.position = 'relative';
    this.container.appendChild(hint);
    this._continuationHint = hint;
  }

  _hideContinuationHint() {
    if (this._continuationHint) {
      this._continuationHint.remove();
      this._continuationHint = null;
    }
  }

  // === 命令执行 ===
  _execCommand(command, arg) {
    this.editArea.focus();

    // 格式刷特殊处理
    if (command === 'formatPainter') {
      this._toggleFormatPainter();
      return;
    }

    // 如果格式刷激活，先应用格式
    if (this._formatPainterActive && command !== 'formatPainter') {
      this._applyFormatPainter();
    }

    switch (command) {
      case 'bold':
        document.execCommand('bold', false, null);
        break;
      case 'italic':
        document.execCommand('italic', false, null);
        break;
      case 'underline':
        document.execCommand('underline', false, null);
        break;
      case 'strike':
        document.execCommand('strikeThrough', false, null);
        break;
      case 'undo':
        document.execCommand('undo', false, null);
        break;
      case 'clearFormat':
        document.execCommand('removeFormat', false, null);
        break;
      case 'heading':
        if (arg && arg !== 'p') {
          document.execCommand('formatBlock', false, '<' + arg + '>');
        } else {
          document.execCommand('formatBlock', false, '<p>');
        }
        break;
      case 'color':
        if (arg) {
          document.execCommand('foreColor', false, arg);
        } else {
          document.execCommand('removeFormat', false, null);
        }
        break;
      case 'highlight':
        if (arg) {
          document.execCommand('hiliteColor', false, arg);
        } else {
          document.execCommand('hiliteColor', false, 'transparent');
        }
        break;
      case 'code':
        this._toggleCode();
        break;
      case 'blockquote':
        document.execCommand('formatBlock', false, '<blockquote>');
        break;
      case 'hr':
        document.execCommand('insertHorizontalRule', false, null);
        break;
      case 'unorderedList':
        document.execCommand('insertUnorderedList', false, null);
        break;
      case 'orderedList':
        document.execCommand('insertOrderedList', false, null);
        break;
      case 'link':
        this._showLinkDialog();
        return;
      case 'image': {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.onchange = () => { if (input.files[0]) this._insertImage(input.files[0]); };
        input.click();
        break;
      }
      default:
        console.warn('[RichEditor] Unknown command:', command);
    }

    this._updateToolbarState();
    this._updateWordCount();
    this._triggerAutoSave();
    if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
  }

  _toggleCode() {
    // 行内代码 vs 代码块
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const text = sel.toString();

    if (!text) {
      // 无选区：插入代码块
      document.execCommand('insertHTML', false, '<pre><code>代码</code></pre>');
      return;
    }

    if (text.length < 50) {
      // 短文本：行内代码
      document.execCommand('insertHTML', false, '<code>' + this._escapeHtml(text) + '</code>');
    } else {
      // 长文本：代码块
      document.execCommand('insertHTML', false, '<pre><code>' + this._escapeHtml(text) + '</code></pre>');
    }
  }

  _escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  _insertImage(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      document.execCommand('insertHTML', false,
        `<img src="${dataUrl}" style="max-width:100%;border-radius:6px;margin:4px 0;" alt="图片">`);
      if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
      this._triggerAutoSave();
    };
    reader.readAsDataURL(file);
  }

  _showLinkDialog() {
    const selection = window.getSelection();
    let savedRange = null;
    if (selection.rangeCount > 0) {
      savedRange = selection.getRangeAt(0).cloneRange();
    }
    const selectedText = selection.toString();

    const overlay = document.createElement('div');
    overlay.className = 'rich-editor-modal-overlay';

    const modal = document.createElement('div');
    modal.className = 'rich-editor-modal';

    modal.innerHTML = `
      <div class="rich-editor-modal-title">插入链接</div>
      <input type="url" class="rich-editor-modal-input" id="re-link-url" placeholder="输入链接地址" value="https://">
      <input type="text" class="rich-editor-modal-input" id="re-link-text" placeholder="链接文字（可选）" value="${this._escapeHtml(selectedText)}">
      <div class="rich-editor-modal-btns">
        <button type="button" class="rich-editor-modal-btn rich-editor-modal-btn-cancel" id="re-link-cancel">取消</button>
        <button type="button" class="rich-editor-modal-btn rich-editor-modal-btn-confirm" id="re-link-confirm">确定</button>
      </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const urlInput = modal.querySelector('#re-link-url');
    const textInput = modal.querySelector('#re-link-text');

    requestAnimationFrame(() => {
      urlInput.focus();
      urlInput.setSelectionRange(0, urlInput.value.length);
    });

    const closeModal = () => overlay.remove();
    const insertLink = () => {
      const url = urlInput.value.trim();
      const text = textInput.value.trim();
      if (!url || url === 'https://') { closeModal(); return; }

      this.editArea.focus();
      if (savedRange) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(savedRange);
      }

      if (text && text !== selectedText) {
        document.execCommand('insertHTML', false, `<a href="${url}">${this._escapeHtml(text)}</a>`);
      } else {
        document.execCommand('createLink', false, url);
      }

      this._updateToolbarState();
      if (this.options.onChange) this.options.onChange(this.getHTML(), this.getText());
      this._triggerAutoSave();
      closeModal();
    };

    modal.querySelector('#re-link-cancel').addEventListener('click', closeModal);
    modal.querySelector('#re-link-confirm').addEventListener('click', insertLink);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

    const handleKey = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); insertLink(); }
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    };
    urlInput.addEventListener('keydown', handleKey);
    textInput.addEventListener('keydown', handleKey);
  }

  _updateToolbarState() {
    if (!this.toolbar) return;
    const queryCmds = ['bold', 'italic', 'underline', 'strike', 'unorderedList', 'orderedList'];
    const cmdMap = { unorderedList: 'insertUnorderedList', orderedList: 'insertOrderedList' };

    this.toolbar.querySelectorAll('.rich-editor-toolbar-btn').forEach(btn => {
      const cmd = btn.dataset.command;
      if (cmd && queryCmds.includes(cmd)) {
        const execCmd = cmdMap[cmd] || cmd;
        try {
          btn.classList.toggle('active', document.queryCommandState(execCmd));
        } catch (e) { /* ignore */ }
      }
    });

    // 检测当前标题级别
    this._updateHeadingState();
  }

  _updateHeadingState() {
    const headingDropdown = this.toolbar?.querySelector('.rich-editor-dropdown-trigger');
    if (!headingDropdown) return;

    try {
      const sel = window.getSelection();
      if (!sel.rangeCount) return;
      let node = sel.anchorNode;
      while (node && node !== this.editArea) {
        if (node.nodeName && /^H[1-6]$/.test(node.nodeName)) {
          headingDropdown.innerHTML = `<span style="font-size:12px;font-weight:600">${node.nodeName}</span><span style="font-size:9px;margin-left:1px">▼</span>`;
          return;
        }
        node = node.parentNode;
      }
      headingDropdown.innerHTML = '<span style="font-size:12px;font-weight:600">H</span><span style="font-size:9px;margin-left:1px">▼</span>';
    } catch (e) { /* ignore */ }
  }

  _getCommandTitle(cmd) {
    const titles = {
      undo: '撤销 (Ctrl+Z)',
      bold: '加粗 (⌘B)',
      italic: '斜体 (⌘I)',
      underline: '下划线 (⌘U)',
      strike: '删除线 (⌘⇧S)',
      heading: '标题',
      color: '文字颜色',
      highlight: '背景高亮',
      code: '代码 (⌘⇧K)',
      blockquote: '引用 (⌘⇧M)',
      hr: '分割线',
      table: '插入表格',
      unorderedList: '无序列表 (⌘⇧8)',
      orderedList: '有序列表 (⌘⇧7)',
      link: '插入链接',
      image: '插入图片',
      clearFormat: '清除格式',
      formatPainter: '格式刷',
    };
    return titles[cmd] || cmd;
  }

  _getCommandIcon(cmd) {
    const icons = {
      undo: '↩',
      bold: '<b>B</b>',
      italic: '<i>I</i>',
      underline: '<u>U</u>',
      strike: '<s>S</s>',
      heading: '<span style="font-size:12px;font-weight:600">H</span>',
      color: '<span style="font-size:12px">A</span>',
      highlight: '<span style="font-size:10px;background:#ffeb3b;border-radius:2px;padding:0 2px">A</span>',
      code: '<code>&lt;/&gt;</code>',
      blockquote: '❝',
      hr: '—',
      table: '⊞',
      unorderedList: '•≡',
      orderedList: '1.',
      link: '🔗',
      image: '🖼️',
      clearFormat: '✕',
      formatPainter: '🎨',
    };
    return icons[cmd] || cmd;
  }

  // ===== Public API (defined above with mode support) =====
  clear() {
    this.editArea.innerHTML = '';
    this._updateWordCount();
  }

  focus() {
    this.editArea.focus();
  }

  destroy() {
    // 清理弹窗/菜单残留
    this._hideSlashMenu();
    this._hideTableContextMenu();
    this._hideContinuationHint();
    clearTimeout(this._autoSaveTimer);
    this.container.innerHTML = '';
    this.container.classList.remove('rich-editor-wrapper', 'rich-editor-compact');
  }
}

window.RichEditor = RichEditor;