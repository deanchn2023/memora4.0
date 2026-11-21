/**
 * 飞书云文档 / 豆包输出物 —— 知识资产管理模块
 * 飞书：lark-cli 拉取豆包会话中引用的云文档（授权 → 同步 → 列表）
 * 豆包：扫描 ~/Doubao/chats 会话产物，按会话归组
 */

const FeishuDocs = {
  authorized: null,
  deviceCode: null,
  keyword: '',
  docs: [],
  _page: 0,
  _pageSize: 24,

  _esc(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  async onShow() {
    console.log('[Feishu] onShow: binding events + checking auth + loading');
    this._bind();
    await this._checkAuth();
    await this._load();
  },

  _bound: false,
  _bind() {
    if (this._bound) return;
    this._bound = true;
    console.log('[Feishu] _bind: registering event listeners');
    const syncBtn = document.getElementById('feishuSyncBtn');
    if (syncBtn) {
      syncBtn.addEventListener('click', () => this._sync());
      console.log('[Feishu] _bind: syncBtn listener registered');
    } else {
      console.warn('[Feishu] _bind: feishuSyncBtn not found in DOM');
    }
    document.getElementById('feishuAuthStartBtn')?.addEventListener('click', () => this._authStart());
    document.getElementById('feishuAuthFinishBtn')?.addEventListener('click', () => this._authFinish());
    // 加载更多按钮
    document.getElementById('feishuLoadMoreBtn')?.addEventListener('click', () => this._loadMore());
    document.getElementById('feishuDocsGrid')?.addEventListener('click', (e) => {
      const card = e.target.closest('.connector-card[data-url]');
      if (card && window.electronAPI?.feishuOpen) {
        window.electronAPI.feishuOpen({ url: card.dataset.url });
      }
    });
  },

  async _checkAuth() {
    const guide = document.getElementById('feishuAuthGuide');
    if (!window.electronAPI?.feishuAuthStatus) {
      console.warn('[Feishu] _checkAuth: electronAPI.feishuAuthStatus not available');
      return;
    }
    try {
      const r = await window.electronAPI.feishuAuthStatus();
      this.authorized = !!r?.authorized;
      if (guide) {
        guide.style.display = this.authorized ? 'none' : '';
        if (!this.authorized && r?.error) {
          const hint = document.getElementById('feishuAuthHint');
          if (hint) hint.textContent = `lark-cli 状态异常：${r.error.slice(0, 120)}`;
        }
      }
      console.log('[Feishu] auth status:', this.authorized ? '已授权' : '未授权');
    } catch (err) {
      console.error('[Feishu] _checkAuth error:', err);
    }
  },

  async _authStart() {
    const urlEl = document.getElementById('feishuAuthUrl');
    const finishBtn = document.getElementById('feishuAuthFinishBtn');
    const hint = document.getElementById('feishuAuthHint');
    if (!window.electronAPI?.feishuAuthStart) return;
    hint.textContent = '正在发起授权...';
    const r = await window.electronAPI.feishuAuthStart();
    if (!r?.ok) {
      hint.textContent = `发起授权失败：${(r?.error || '').slice(0, 150)}`;
      return;
    }
    this.deviceCode = r.deviceCode;
    urlEl.textContent = r.verificationUrl;
    urlEl.style.cursor = 'pointer';
    urlEl.onclick = () => window.open(r.verificationUrl, '_blank');
    finishBtn.style.display = '';
    hint.textContent = '在浏览器打开上方链接完成授权，然后回到这里点击「我已完成授权」';
  },

  async _authFinish() {
    const hint = document.getElementById('feishuAuthHint');
    if (!this.deviceCode || !window.electronAPI?.feishuAuthFinish) return;
    hint.textContent = '正在确认授权...';
    const r = await window.electronAPI.feishuAuthFinish({ deviceCode: this.deviceCode });
    if (!r?.ok) {
      hint.textContent = `授权未完成：${(r?.error || '').slice(0, 150)}，请重试`;
      return;
    }
    hint.textContent = '授权成功';
    await this._checkAuth();
    await this._sync();
  },

  async _sync() {
    const btn = document.getElementById('feishuSyncBtn');
    const hint = document.getElementById('feishuSyncHint');
    if (!btn) { console.error('[Feishu] _sync: feishuSyncBtn not found'); return; }
    btn.disabled = true;
    btn.textContent = '⏳ 同步中...';
    console.log('[Feishu] _sync: starting sync');
    try {
      if (!window.electronAPI?.feishuSync) {
        hint.textContent = '同步失败：electronAPI 不可用，请重启应用';
        console.error('[Feishu] _sync: electronAPI.feishuSync not available');
        return;
      }
      const r = await window.electronAPI.feishuSync({});
      if (!r?.ok) {
        hint.textContent = `同步失败：${(r?.error || '未知错误').slice(0, 150)}`;
        console.error('[Feishu] _sync failed:', r?.error);
        return;
      }
      hint.textContent = `同步完成（共 ${r.total || r.added || 0} 个文档，${r.pages} 页）`;
      console.log('[Feishu] _sync done:', r);
      await this._load();
    } catch (err) {
      hint.textContent = `同步异常：${(err?.message || err || '').slice(0, 150)}`;
      console.error('[Feishu] _sync error:', err);
    } finally {
      btn.disabled = false;
      btn.textContent = '🔄 同步飞书文档';
    }
  },

  async _load() {
    this._page = 0;
    const r = await window.electronAPI?.feishuList?.({ keyword: this.keyword });
    this.docs = r?.docs || [];
    this._render();
  },

  _loadMore() {
    this._page++;
    this._render();
  },

  searchFromExternal(keyword) {
    this.keyword = keyword || '';
    this._load();
  },

  _render() {
    const grid = document.getElementById('feishuDocsGrid');
    const empty = document.getElementById('feishuDocsEmpty');
    const footer = document.getElementById('feishuDocsFooter');
    const countEl = document.getElementById('feishuDocsCount');
    const loadMoreBtn = document.getElementById('feishuLoadMoreBtn');
    if (!grid || !empty) return;

    if (this.docs.length === 0) {
      grid.innerHTML = '';
      empty.style.display = '';
      if (footer) footer.style.display = 'none';
      if (countEl) countEl.textContent = '';
      if (loadMoreBtn) loadMoreBtn.style.display = 'none';
      return;
    }
    empty.style.display = 'none';

    const total = this.docs.length;
    const start = this._page * this._pageSize;
    const end = Math.min(start + this._pageSize, total);
    const pageDocs = this.docs.slice(start, end);
    const hasMore = end < total;

    // 翻页时追加，否则替换
    const typeIcons = { doc: '📄', docx: '📄', sheet: '📊', bitable: '📋', slides: '📑', wiki: '📚', mindnote: '🧠', file: '📎' };
    const html = pageDocs.map((d) => `
      <div class="connector-card" data-url="${this._esc(d.url)}" style="cursor: pointer;" title="点击在浏览器打开">
        <div class="connector-card-header">
          <span class="connector-card-icon">${typeIcons[d.doc_type] || '📘'}</span>
          <span class="connector-card-name">${this._esc(d.title)}</span>
        </div>
        <div class="connector-card-config" title="${this._esc(d.url)}">${this._esc((d.doc_type || 'doc').toUpperCase())} · ${this._esc(d.url.slice(0, 60))}...</div>
        <div class="connector-card-footer">
          <span class="connector-card-time">${this._esc((d.update_time || '').slice(0, 10) || '—')}</span>
          <div class="connector-card-actions"><span style="font-size: 12px; color: var(--text-secondary);">🔗 打开</span></div>
        </div>
      </div>
    `).join('');

    if (this._page === 0) {
      grid.innerHTML = html;
    } else {
      grid.innerHTML += html;
    }

    if (footer) footer.style.display = 'flex';
    if (countEl) countEl.textContent = `共 ${total} 个文档`;
    if (loadMoreBtn) {
      loadMoreBtn.style.display = hasMore ? '' : 'none';
      loadMoreBtn.textContent = `加载更多 (${end}/${total})`;
    }
  },
};

const DoubaoOutputs = {
  keyword: '',
  outputs: [],
  _dirPath: '',
  _page: 0,
  _pageSize: 24,

  _esc(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  async onShow() {
    console.log('[Doubao] onShow: binding events + loading dir + loading outputs');
    this._bind();
    await this._loadDir();
    await this._load();
  },

  _bound: false,
  _bind() {
    if (this._bound) return;
    this._bound = true;
    console.log('[Doubao] _bind: registering event listeners');
    document.getElementById('doubaoScanBtn')?.addEventListener('click', () => this._scan());
    document.getElementById('doubaoDirInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this._setDir();
    });
    document.getElementById('doubaoDirSetBtn')?.addEventListener('click', () => this._setDir());
    document.getElementById('doubaoDirBrowseBtn')?.addEventListener('click', () => this._pickDir());
    document.getElementById('doubaoDirResetBtn')?.addEventListener('click', () => this._resetDir());
    document.getElementById('doubaoLoadMoreBtn')?.addEventListener('click', () => this._loadMore());
    const grid = document.getElementById('doubaoOutputsGrid');
    grid?.addEventListener('click', (e) => {
      const revealBtn = e.target.closest('[data-reveal-dir]');
      if (revealBtn && window.electronAPI?.doubaoReveal) {
        window.electronAPI.doubaoReveal({ dirPath: revealBtn.dataset.revealDir });
        return;
      }
      const card = e.target.closest('.connector-card[data-dir]');
      if (card && !e.target.closest('[data-reveal-dir]') && !e.target.closest('[data-file]')) {
        this._toggleFiles(card);
      }
      const fileEl = e.target.closest('[data-file]');
      if (fileEl && window.electronAPI?.doubaoOpen) {
        window.electronAPI.doubaoOpen({ filePath: fileEl.dataset.file });
      }
    });
  },

  async _loadDir() {
    try {
      if (!window.electronAPI?.doubaoGetDir) return;
      const r = await window.electronAPI.doubaoGetDir();
      if (r?.ok) {
        this._dirPath = r.path || '';
        const input = document.getElementById('doubaoDirInput');
        if (input) { input.value = this._dirPath; input.title = this._dirPath; }
      }
    } catch (err) {
      console.error('[Doubao] _loadDir error:', err);
    }
  },

  async _setDir() {
    const input = document.getElementById('doubaoDirInput');
    const hint = document.querySelector('#doubaoOutputsContainer .connector-hint');
    const dirPath = input?.value?.trim();
    if (!dirPath) return;
    console.log('[Doubao] _setDir:', dirPath);
    try {
      if (!window.electronAPI?.doubaoSetDir) return;
      const r = await window.electronAPI.doubaoSetDir({ dirPath });
      if (!r?.ok) {
        if (hint) hint.textContent = `目录设置失败：${(r?.error || '').slice(0, 100)}`;
        return;
      }
      this._dirPath = r.path;
      if (hint) {
        const defaultPath = r.defaultPath || '';
        hint.textContent = `工作目录：${r.path}（默认 ${defaultPath}）`;
      }
      // 自动扫描新目录
      await this._scan();
    } catch (err) {
      console.error('[Doubao] _setDir error:', err);
    }
  },

  async _pickDir() {
    const hint = document.querySelector('#doubaoOutputsContainer .connector-hint');
    try {
      if (!window.electronAPI?.doubaoPickDir) return;
      const r = await window.electronAPI.doubaoPickDir();
      if (!r?.ok) return; // 用户取消
      this._dirPath = r.path;
      const input = document.getElementById('doubaoDirInput');
      if (input) { input.value = r.path; input.title = r.path; }
      if (hint) hint.textContent = `工作目录已设置为：${r.path}`;
      await this._scan();
    } catch (err) {
      console.error('[Doubao] _pickDir error:', err);
    }
  },

  async _resetDir() {
    const hint = document.querySelector('#doubaoOutputsContainer .connector-hint');
    try {
      if (!window.electronAPI?.doubaoGetDir) return;
      const r = await window.electronAPI.doubaoGetDir();
      const defaultPath = r?.defaultPath || '';
      if (!defaultPath) return;
      if (window.electronAPI?.doubaoSetDir) {
        await window.electronAPI.doubaoSetDir({ dirPath: defaultPath });
      }
      this._dirPath = defaultPath;
      const input = document.getElementById('doubaoDirInput');
      if (input) { input.value = defaultPath; input.title = defaultPath; }
      if (hint) hint.textContent = `已重置为默认目录：${defaultPath}`;
      await this._scan();
    } catch (err) {
      console.error('[Doubao] _resetDir error:', err);
    }
  },

  _toggleFiles(card) {
    const list = card.querySelector('.doubao-file-list');
    if (list) {
      list.style.display = list.style.display === 'none' ? '' : 'none';
      return;
    }
    const output = this.outputs.find((o) => o.id === card.dataset.dir);
    if (!output) return;
    const div = document.createElement('div');
    div.className = 'doubao-file-list';
    div.style.cssText = 'border-top: 1px solid var(--border-color, #e5e5e5); margin-top: 8px; padding-top: 8px; max-height: 180px; overflow-y: auto;';
    div.innerHTML = output.files.slice(0, 50).map((f) => `
      <div data-file="${this._esc(f.path)}" style="display: flex; justify-content: space-between; padding: 4px 6px; border-radius: 6px; cursor: pointer; font-size: 12px;" onmouseover="this.style.background='var(--bg-secondary, rgba(0,0,0,0.04))'" onmouseout="this.style.background=''">
        <span>📄 ${this._esc(f.name)}</span>
        <span style="color: var(--text-secondary);">${(f.size / 1024).toFixed(0)} KB</span>
      </div>
    `).join('') + (output.files.length > 50 ? `<div style="padding: 4px 6px; font-size: 11px; color: var(--text-secondary);">...共 ${output.file_count} 个文件</div>` : '');
    card.appendChild(div);
  },

  async _scan() {
    const btn = document.getElementById('doubaoScanBtn');
    const hint = document.querySelector('#doubaoOutputsContainer .connector-hint');
    if (!btn) { console.error('[Doubao] _scan: doubaoScanBtn not found'); return; }
    btn.disabled = true;
    btn.textContent = '⏳ 扫描中...';
    console.log('[Doubao] _scan: starting scan');
    try {
      if (!window.electronAPI?.doubaoScan) {
        hint.textContent = '扫描失败：electronAPI 不可用，请重启应用';
        return;
      }
      const r = await window.electronAPI.doubaoScan();
      if (!r?.ok) {
        hint.textContent = `扫描失败：${(r?.error || '未知错误').slice(0, 150)}`;
        console.error('[Doubao] _scan failed:', r?.error);
        return;
      }
      hint.textContent = `扫描完成：共 ${r.count} 个会话产物（每页 ${this._pageSize} 个）`;
      console.log('[Doubao] _scan done:', r.count);
      await this._load();
    } catch (err) {
      hint.textContent = `扫描异常：${(err?.message || err || '').slice(0, 150)}`;
      console.error('[Doubao] _scan error:', err);
    } finally {
      btn.disabled = false;
      btn.textContent = '🔄 扫描豆包输出物';
    }
  },

  async _load() {
    this._page = 0;
    const r = await window.electronAPI?.doubaoList?.({ keyword: this.keyword });
    this.outputs = r?.outputs || [];
    this._render();
  },

  _loadMore() {
    this._page++;
    this._render();
  },

  searchFromExternal(keyword) {
    this.keyword = keyword || '';
    this._load();
  },

  _render() {
    const grid = document.getElementById('doubaoOutputsGrid');
    const empty = document.getElementById('doubaoOutputsEmpty');
    const footer = document.getElementById('doubaoOutputsFooter');
    const countEl = document.getElementById('doubaoOutputsCount');
    const loadMoreBtn = document.getElementById('doubaoLoadMoreBtn');
    if (!grid || !empty) return;

    if (this.outputs.length === 0) {
      grid.innerHTML = '';
      empty.style.display = '';
      if (footer) footer.style.display = 'none';
      if (countEl) countEl.textContent = '';
      if (loadMoreBtn) loadMoreBtn.style.display = 'none';
      return;
    }
    empty.style.display = 'none';

    const total = this.outputs.length;
    const start = this._page * this._pageSize;
    const end = Math.min(start + this._pageSize, total);
    const pageOutputs = this.outputs.slice(start, end);
    const hasMore = end < total;

    const html = pageOutputs.map((o) => `
      <div class="connector-card" data-dir="${this._esc(o.id)}" style="cursor: pointer;" title="点击展开文件列表">
        <div class="connector-card-header">
          <span class="connector-card-icon">🫘</span>
          <span class="connector-card-name">${this._esc(o.session)}</span>
          <span class="connector-card-type">${this._esc(o.date)}</span>
        </div>
        <div class="connector-card-desc">
          ${o.types.slice(0, 6).map((t) => `<span style="display: inline-block; padding: 1px 6px; margin-right: 4px; border-radius: 4px; background: var(--bg-secondary, rgba(0,0,0,0.05)); font-size: 11px; color: var(--text-secondary);">${this._esc(t)}</span>`).join('')}
        </div>
        <div class="connector-card-footer">
          <span class="connector-card-time">${o.file_count} 个文件</span>
          <div class="connector-card-actions">
            <button class="connector-edit-btn" data-reveal-dir="${this._esc(o.id)}" title="在 Finder 中显示">📁</button>
          </div>
        </div>
      </div>
    `).join('');

    if (this._page === 0) {
      grid.innerHTML = html;
    } else {
      grid.innerHTML += html;
    }

    if (footer) footer.style.display = 'flex';
    if (countEl) countEl.textContent = `共 ${total} 个会话`;
    if (loadMoreBtn) {
      loadMoreBtn.style.display = hasMore ? '' : 'none';
      loadMoreBtn.textContent = `加载更多 (${end}/${total})`;
    }
  },
};

window.FeishuDocs = FeishuDocs;
window.DoubaoOutputs = DoubaoOutputs;
