// ============================================================
// vaultView.js - 保险库渲染层模块（v3.4）
//
// 通过 ModuleRegistry / EventBus 接入，不向 app.js 内联。
// 职责：混合视图（普通直显 / 加密锁定占位）、免密进入、
//       首次加密设置主密码与恢复码、解锁（密码 / Touch ID / 恢复码）、
//       笔记编辑、文件导入、锁定、检索。
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return (window.i18n && window.i18n.t) ? window.i18n.t(key, params) : key; }
  const api = () => window.electronAPI.vault;

  /** 统一调用：解包 {ok,data} / {ok,error} */
  async function call(promise) {
    const r = await promise;
    if (!r || r.ok === false) {
      const e = new Error(r ? r.error : 'ERROR');
      e.code = r ? r.error : 'ERROR';
      e.waitMs = r ? r.waitMs : undefined;
      throw e;
    }
    return r.data;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  const VaultView = {
    name: 'vaultView',
    status: null,
    search: '',
    _idleTimer: null,
    _activityBound: false,

    /* ---------- 生命周期 ---------- */
    init() {
      this.root = document.getElementById('vaultView');
      this.listEl = document.getElementById('vaultList');
      this.searchInput = document.getElementById('vaultSearchInput');
      this.selected = new Set();
      this._applyLabels();
      this._bindStaticEvents();
      this._bindVisibilityObserver();
      this._injectBulkBar();
      this._bindSettingsPanel();
    },

    _applyLabels() {
      document.getElementById('vaultTitle').textContent = t('vault.title');
      document.getElementById('vaultSubtitle').textContent = t('vault.subtitle');
      this.searchInput.placeholder = t('vault.search');
      document.getElementById('vaultImportBtn').textContent = t('vault.import');
      document.getElementById('vaultLockBtn').textContent = t('vault.lock');
      const lb = document.getElementById('vaultLogsBtn');
      if (lb) lb.textContent = t('vault.logs');
      const nmb = document.getElementById('notebookMoveBtn');
      if (nmb) nmb.textContent = t('vault.moveIn');
      const eb = document.getElementById('vaultEngineBtn');
      if (eb) eb.textContent = t('vault.engineBtn');
    },

    _bindStaticEvents() {
      document.getElementById('vaultImportBtn').addEventListener('click', () => this.directImport());
      document.getElementById('vaultLockBtn').addEventListener('click', async () => {
        await call(api().lock());
        await this.refresh();
      });
      document.getElementById('vaultLogsBtn')?.addEventListener('click', () => this.openLogs());
      document.getElementById('vaultEngineBtn')?.addEventListener('click', () => this.openEngineModal());

      let debounce = null;
      this.searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => { this.search = this.searchInput.value; this.renderList(); }, 180);
      });
    },

    /* 视图被隐藏（任意路径）→ 收敛：恢复标签 / 离开锁定 / 清理闲置计时 */
    _bindVisibilityObserver() {
      const observer = new MutationObserver(() => {
        if (this.root.classList.contains('hidden')) this._onHidden();
      });
      observer.observe(this.root, { attributes: true, attributeFilter: ['class'] });
    },

    /* ---------- 显示 / 隐藏 ---------- */
    async show() {
      this._applyLabels();
      this.root.classList.remove('hidden');
      this.listEl.classList.remove('hidden');
      document.body.classList.add('vault-mode');
      await this.refresh();
      this._startIdleWatch();
    },

    _onHidden() {
      document.body.classList.remove('vault-mode');
      this._stopIdleWatch();
      const cfg = window.Store?.getSettings?.().vault;
      if (cfg?.lockOnLeave && this.status?.encryptionEnabled && this.status?.unlocked) {
        call(api().lock()).catch(() => {});
      }
    },

    async refresh() {
      this.status = await call(api().status());
      try { this.eng = await call(api().engine()); } catch (e) { this.eng = null; }
      const lockBtn = document.getElementById('vaultLockBtn');
      lockBtn.classList.toggle('hidden', !(this.status.encryptionEnabled && this.status.unlocked));
      await this.renderList();
    },

    /* ---------- 列表渲染（混合视图） ---------- */
    async renderList() {
      const items = await call(api().list(this.search));
      // 清理已不存在的选择项
      const ids = new Set(items.map(i => i.id));
      [...this.selected].forEach(id => { if (!ids.has(id)) this.selected.delete(id); });
      if (!items.length) {
        this.listEl.innerHTML =
          '<div class="vault-empty"><div class="vault-empty-icon">' +
          '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>' +
          '</div><div class="vault-empty-text">' + escapeHtml(t('vault.empty')) + '</div></div>';
        this._updateBulkBar();
        return;
      }
      this.listEl.innerHTML = items.map(e => this._cardHtml(e)).join('');
      this._bindCardEvents(items);
      this._updateBulkBar();
    },

    _cardHtml(e) {
      const selectBox = '<input type="checkbox" class="vault-select" data-act="select" ' +
        (this.selected.has(e.id) ? 'checked' : '') + '>';
      const actions =
        '<div class="vault-card-actions">' +
        '<button class="vault-icon-btn" data-act="export" title="⬇">' +
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><polyline points="7 10 12 15 17 10"/><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/></svg>' +
        '</button>' +
        '<button class="vault-icon-btn" data-act="delete" title="🗑">' +
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>' +
        '</button></div>';

      if (e.locked) {
        return '<div class="vault-card locked interactive" data-id="' + e.id + '" data-act="unlock">' +
          '<div class="vault-card-top"><div style="display:flex;gap:8px;align-items:center">' + selectBox +
          '<div class="vault-lock-icon">' +
          '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>' +
          '</div></div>' + actions + '</div>' +
          '<div class="vault-card-title">' + escapeHtml(t('vault.locked')) + '</div>' +
          '</div>';
      }

      const badge = e.encrypted
        ? '<span class="vault-badge sensitive">🔒 ' + escapeHtml(t('vault.encryptedBadge')) + '</span>'
        : (e.kind === 'file' ? '<span class="vault-badge file">📄</span>' : '');

      const title = escapeHtml(e.title || e.name || '');
      const preview = e.kind === 'note'
        ? '<div class="vault-card-preview">' + escapeHtml(e.content || '') + '</div>'
        : '<div class="vault-card-preview">' + escapeHtml(e.name || '') + ' · ' + fmtSize(e.size) + '</div>';

      const sourceLine = e.source
        ? '<div class="vault-card-source">' + escapeHtml(t('vault.movedFrom') + ' ' + this._sourceLabel(e.source)) + '</div>'
        : '';

      const act = e.kind === 'file' ? 'open' : 'edit';

      return '<div class="vault-card interactive" data-id="' + e.id + '" data-act="' + act + '">' +
        '<div class="vault-card-top"><div style="display:flex;gap:8px;align-items:flex-start">' + selectBox +
        '<div class="vault-card-title">' + title + '</div></div>' + actions + '</div>' +
        preview +
        '<div class="vault-card-meta">' + badge + '</div>' +
        sourceLine +
        '</div>';
    },

    _sourceLabel(source) {
      if (!source) return '';
      if (source.type === 'notebook') return t('nav.notebook');
      if (source.type === 'import') return '📄 ' + (source.path ? this._baseName(source.path) : t('vault.import'));
      return source.type;
    },

    _baseName(p) { try { return String(p).split(/[\\/]/).pop(); } catch (e) { return p; } },

    _bindCardEvents(items) {
      this.listEl.querySelectorAll('.vault-card').forEach(card => {
        card.addEventListener('click', async (ev) => {
          const id = card.dataset.id;
          const item = items.find(x => x.id === id);
          const actBtn = ev.target.closest('[data-act]');
          const action = actBtn ? actBtn.dataset.act : card.dataset.act;

          if (action === 'select') {
            if (actBtn.checked) this.selected.add(id); else this.selected.delete(id);
            this._updateBulkBar();
            return;
          }
          if (action === 'export') { this.openExport(id); return; }
          if (action === 'delete') { this._deleteEntry(id); return; }
          if (action === 'unlock') {
            await this.unlockFlow();
            await this.refresh();
            return;
          }
          if (action === 'edit') {
            if (item.kind === 'note') await this._openNoteRich(id, item);
            else this.openEditor(id);
            return;
          }
          if (action === 'open') {
            if (item.kind === 'note') { await this._openNoteRich(id, item); return; }
            if (item.encrypted && !this.status.unlocked) {
              await this.unlockFlow();
              await this.refresh();
            }
            try { await call(api().openFile(id)); }
            catch (e2) { /* ignore open cancel */ }
          }
        });
      });
    },

    async _deleteEntry(id) {
      const ok = await this.confirm(t('vault.unmarkConfirm'));
      if (!ok) return;
      await call(api().delete(id));
      await this.refresh();
    },

    /* 用与笔记本完全相同的富文本视图打开保险箱笔记（解密内容，文件为路径链接） */
    async _openNoteRich(id, item) {
      if (item && item.encrypted && !this.status.unlocked) {
        await this.unlockFlow();
        await this.refresh();
      }
      if (window.NoteCompose && typeof window.NoteCompose.openVaultEntry === 'function') {
        window.NoteCompose.openVaultEntry(id);
      }
    },

    /* ---------- 笔记编辑器（新建 / 编辑；可选加密） ---------- */
    async openEditor(id) {
      let data = { title: '', content: '', encrypted: false };
      if (id) {
        const detail = await call(api().get(id));
        if (detail.locked) { await this.unlockFlow(); return this.openEditor(id); }
        data = { title: detail.title || '', content: detail.content || '', encrypted: detail.encrypted };
      }

      // secure 引擎：任何写入前必须先建库/解锁；首次进入引导设置主密码
      const isSecure = this.eng && this.eng.mode === 'secure';
      if (isSecure && !this.eng.secureInitialized) {
        await this.setupFlow();
        this.status = await call(api().status());
        this.eng = await call(api().engine());
      }

      const canEncrypt = this.status.encryptionEnabled;
      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.new')) + '</div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.fieldTitle')) + '</label>' +
        '<input type="text" class="f-title" value="' + escapeHtml(data.title) + '"></div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.fieldContent')) + '</label>' +
        '<input type="text" class="f-content" value="' + escapeHtml(data.content) + '"></div>' +
        '<label class="vault-check-row"><input type="checkbox" class="f-encrypt" ' +
        (data.encrypted ? 'checked' : '') + (canEncrypt ? '' : '') + '> ' +
        escapeHtml(t('vault.saveEncrypted')) + '</label>' +
        '<div class="vault-modal-error"></div>' +
        '<div class="vault-modal-actions">' +
        '<button class="vault-btn ghost" data-a="cancel">' + escapeHtml(t('common.cancel')) + '</button>' +
        '<button class="vault-btn primary" data-a="save">' + escapeHtml(t('common.save')) + '</button>' +
        '</div>'
      );

      m.el.querySelector('[data-a="cancel"]').addEventListener('click', m.close);
      if (isSecure) m.el.querySelector('.vault-check-row')?.classList.add('hidden');
      m.el.querySelector('[data-a="save"]').addEventListener('click', async () => {
        const title = m.el.querySelector('.f-title').value.trim();
        const content = m.el.querySelector('.f-content').value;
        const encrypt = m.el.querySelector('.f-encrypt').checked;
        const errEl = m.el.querySelector('.vault-modal-error');
        try {
          await this.ensureEncryptedReady(encrypt);
          await call(api().saveNote({ id, title, content, encrypt }));
          m.close();
          await this.refresh();
        } catch (err) {
          errEl.textContent = this._errText(err);
          errEl.classList.add('show');
        }
      });
    },

    /* 确保加密已启用且会话已解锁（首次设置 / 解锁 / 恢复后重置） */
    async ensureEncryptedReady(encrypt) {
      if (!encrypt) return;
      if (!this.status.encryptionEnabled) {
        await this.setupFlow();
        this.status = await call(api().status());
        return;
      }
      if (!this.status.unlocked) {
        const resetNeeded = await this.unlockFlow();
        this.status = await call(api().status());
        if (resetNeeded) await this.resetFlow();
      }
    },

    /* ---------- 首次设置主密码 + 恢复码 ---------- */
    setupFlow() { return new Promise((resolve, reject) => {
      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.setup.title')) + '</div>' +
        '<div class="vault-modal-desc">' + escapeHtml(t('vault.setup.desc')) + '</div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.setup.password')) + '</label><input type="password" class="f-pw" autofocus></div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.setup.confirm')) + '</label><input type="password" class="f-pw2"></div>' +
        '<div class="vault-modal-error"></div>' +
        '<div class="vault-modal-actions"><button class="vault-btn primary" data-a="ok">' + escapeHtml(t('vault.unlock')) + '</button></div>'
      );
      const errEl = m.el.querySelector('.vault-modal-error');
      const submit = async () => {
        const pw = m.el.querySelector('.f-pw').value;
        const pw2 = m.el.querySelector('.f-pw2').value;
        if (pw !== pw2) { errEl.textContent = t('vault.setup.mismatch'); errEl.classList.add('show'); return; }
        try {
          const { recoveryCode } = await call(api().setup(pw));
          m.close();
          await this._showRecoveryCode(recoveryCode);
          resolve();
        } catch (e) { errEl.textContent = this._errText(e); errEl.classList.add('show'); }
      };
      m.el.querySelector('[data-a="ok"]').addEventListener('click', submit);
      m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
      m.el.querySelector('.f-pw2') && m.el.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); }));
    }); },

    _showRecoveryCode(code) { return new Promise((resolve) => {
      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.setup.recoveryTitle')) + '</div>' +
        '<div class="vault-modal-desc">' + escapeHtml(t('vault.setup.recoveryDesc')) + '</div>' +
        '<div class="vault-recovery-code">' + escapeHtml(code) + '</div>' +
        '<label class="vault-check-row"><input type="checkbox" class="f-saved"> ' + escapeHtml(t('vault.setup.saved')) + '</label>' +
        '<div class="vault-modal-actions"><button class="vault-btn primary" data-a="ok" disabled>' + escapeHtml(t('common.confirm')) + '</button></div>'
      );
      const btn = m.el.querySelector('[data-a="ok"]');
      m.el.querySelector('.f-saved').addEventListener('change', (e) => { btn.disabled = !e.target.checked; });
      btn.addEventListener('click', () => { m.close(); resolve(); });
    }); },

    /* ---------- 解锁（自动 Touch ID / 下方密码 / 二者皆败才用恢复码） ---------- */
    unlockFlow() { return this.refresh().then(() => new Promise((resolve) => {
      const m = this._mountModal(this._unlockHtml());
      const errEl = m.el.querySelector('.vault-modal-error');
      const zone = m.el.querySelector('[data-touch]');
      const divider = m.el.querySelector('.vault-or-divider');
      const touchStatus = m.el.querySelector('.vault-touch-status');
      const pwInput = m.el.querySelector('.f-pw');
      const recoveryZone = m.el.querySelector('.vault-recovery-zone');
      const rcInput = m.el.querySelector('.f-rc');

      let touchAvailable = !!this.status.touchIDAvailable;
      let touchExhausted = !touchAvailable; // 无 Touch 能力时视为已穷尽
      let pwFailed = false;
      let settled = false;

      const showError = (msg) => { errEl.textContent = msg; errEl.classList.add('show'); };
      const clearError = () => { errEl.textContent = ''; errEl.classList.remove('show'); };
      const finish = (resetNeeded) => {
        if (settled) return;
        settled = true; m.close(); resolve(resetNeeded);
      };
      const revealRecovery = () => {
        recoveryZone.classList.remove('hidden');
        setTimeout(() => rcInput.focus(), 40);
      };
      // 指纹与密码均失败后才出现恢复码
      const maybeRevealRecovery = () => { if (touchExhausted && pwFailed) revealRecovery(); };

      const tryTouch = async () => {
        if (!touchAvailable || zone.classList.contains('verifying')) return;
        clearError();
        zone.classList.remove('failed');
        zone.classList.add('verifying');
        touchStatus.textContent = t('vault.unlock.touchVerifying');
        try {
          await call(api().unlock({ method: 'touchid' }));
          finish(false); // 识别通过，自动解锁
        } catch (e) {
          if (e.code === 'TOUCH_UNAVAILABLE') {
            // 设备实际不支持 → 移除指纹区，仅保留密码
            touchAvailable = false;
            touchExhausted = true;
            zone.remove();
            divider?.remove();
            pwInput.focus();
            maybeRevealRecovery();
            return;
          }
          // 用户取消 / 指纹不匹配
          touchExhausted = true;
          zone.classList.remove('verifying');
          zone.classList.add('failed');
          touchStatus.textContent = t('vault.unlock.touchFailed');
          pwInput.focus();
          maybeRevealRecovery();
        }
      };

      const tryPassword = async () => {
        clearError();
        const password = pwInput.value;
        try {
          await call(api().unlock({ method: 'password', password }));
          finish(false);
        } catch (e) {
          pwFailed = true;
          showError(this._errText(e));
          pwInput.select();
          maybeRevealRecovery();
        }
      };

      const tryRecovery = async () => {
        clearError();
        const code = rcInput.value.trim();
        try {
          const r = await call(api().unlock({ method: 'recovery', code }));
          finish(!!(r && r.requiresReset));
        } catch (e) {
          showError(this._errText(e));
        }
      };

      zone?.addEventListener('click', tryTouch);
      pwInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryPassword(); });
      rcInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryRecovery(); });
      m.el.querySelector('[data-a="cancel"]').addEventListener('click', () => finish(false));

      // 打开弹窗即自动发起指纹；用户取消后可在下方输入密码
      if (touchAvailable) setTimeout(tryTouch, 350);
      else setTimeout(() => pwInput.focus(), 60);
    })); },

    _unlockHtml() {
      const fingerprintSvg =
        '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" ' +
        'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M12 11a3 3 0 0 0-3 3"/>' +
        '<path d="M5.6 10.2a8 8 0 0 1 12.8 2.6"/>' +
        '<path d="M8 20c.6-1.8 1-3.6 1-6"/>' +
        '<path d="M12 7.6a6.8 6.8 0 0 0-6.8 6.8"/>' +
        '<path d="M18.8 14c0 2-.3 4-1 6"/>' +
        '<path d="M12 11.4v3.2"/>' +
        '<path d="M15 13.6c0 2-.3 4-1 6"/></svg>';

      const touchZone = this.status.touchIDAvailable
        ? '<button type="button" class="vault-touch-zone" data-touch>' +
          '<span class="vault-touch-glyph">' + fingerprintSvg + '</span>' +
          '<span class="vault-touch-label">' + escapeHtml(t('vault.unlockTouchID')) + '</span>' +
          '<span class="vault-touch-status">' + escapeHtml(t('vault.unlock.touchRetry')) + '</span>' +
          '</button>'
        : '';

      return '<div class="vault-modal-title">' + escapeHtml(t('vault.locked')) + '</div>' +
        '<div class="vault-modal-desc">' + escapeHtml(t('vault.lockedHint')) + '</div>' +
        touchZone +
        '<div class="vault-or-divider">' + escapeHtml(t('vault.unlock.or')) + '</div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.password')) + '</label>' +
        '<input type="password" class="f-pw" placeholder="' + escapeHtml(t('vault.enterPassword')) + '"></div>' +
        '<div class="vault-field vault-recovery-zone hidden"><label>' + escapeHtml(t('vault.recoveryCode')) + '</label>' +
        '<input type="text" class="f-rc">' +
        '<div class="vault-recovery-hint">' + escapeHtml(t('vault.unlock.recoveryHint')) + '</div></div>' +
        '<div class="vault-modal-error"></div>' +
        '<div class="vault-modal-actions">' +
        '<button class="vault-btn ghost" data-a="cancel">' + escapeHtml(t('common.cancel')) + '</button></div>';
    },

    /* 通用改密弹窗（要求会话已解锁）；返回 Promise */
    changePasswordModal() { return new Promise((resolve, reject) => {
      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.setting.changePassword')) + '</div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.setup.password')) + '</label><input type="password" class="f-pw"></div>' +
        '<div class="vault-field"><label>' + escapeHtml(t('vault.setup.confirm')) + '</label><input type="password" class="f-pw2"></div>' +
        '<div class="vault-modal-error"></div>' +
        '<div class="vault-modal-actions">' +
        '<button class="vault-btn ghost" data-a="cancel">' + escapeHtml(t('common.cancel')) + '</button>' +
        '<button class="vault-btn primary" data-a="ok">' + escapeHtml(t('common.confirm')) + '</button></div>'
      );
      const errEl = m.el.querySelector('.vault-modal-error');
      m.el.querySelector('[data-a="cancel"]').addEventListener('click', () => { m.close(); resolve(false); });
      m.el.querySelector('[data-a="ok"]').addEventListener('click', async () => {
        const pw = m.el.querySelector('.f-pw').value;
        if (pw !== m.el.querySelector('.f-pw2').value) { errEl.textContent = t('vault.setup.mismatch'); errEl.classList.add('show'); return; }
        try {
          const { recoveryCode } = await call(api().changePassword(pw));
          m.close();
          await this._showRecoveryCode(recoveryCode);
          resolve(true);
        } catch (e) { errEl.textContent = this._errText(e); errEl.classList.add('show'); }
      });
    }); },

    /* 恢复码用后强制改密 + 新恢复码 */
    resetFlow() { return this.changePasswordModal(); },

    /* ---------- 文件导入：后台加密 + 非阻塞浮动进度面板 ---------- */
    async directImport() {
      // 已在导入中：不重复发起，仅高亮现有进度面板
      const exist = document.getElementById('vipCard');
      if (exist) { exist.classList.remove('vip-pop'); void exist.offsetWidth;
        exist.classList.add('vip-pop'); return; }

      // 先拿到最新状态：加密保险箱锁定时必须先解锁，否则每个文件都会因 LOCKED 失败
      await this.refresh().catch(() => {});
      const isSecure = this.eng && this.eng.mode === 'secure';
      const mustUnlock = (isSecure || this.status.encryptionEnabled) && !this.status.unlocked;
      if (mustUnlock) {
        await this.unlockFlow();
        await this.refresh().catch(() => {});
        if (!this.status.unlocked) return; // 用户取消解锁：放弃导入
      }

      // secure 引擎一律加密；legacy 在已建立加密且解锁时默认加密导入，否则明文
      const encrypt = isSecure ||
        !!(this.status.encryptionEnabled && this.status.unlocked);

      // 浮动进度面板（无遮罩，不阻断软件操作）
      const panel = this._mountImportPanel();
      const fileEl = panel.querySelector('#vipFile');
      const countEl = panel.querySelector('#vipCount');
      const fillEl = panel.querySelector('#vipFill');
      const bytesEl = panel.querySelector('#vipBytes');

      const off = api().onImportProgress((p) => {
        const total = p.overallTotal || 0;
        const pct = total ? Math.min(100, (p.overallBytes / total) * 100) : 0;
        fillEl.style.width = pct.toFixed(1) + '%';
        fileEl.textContent = p.name || '';
        if (p.count > 1) countEl.textContent = p.index + ' / ' + p.count;
        else countEl.textContent = '';
        bytesEl.textContent = fmtSize(p.overallBytes) +
          (total ? ' / ' + fmtSize(total) : '');
      });

      let data = null, fatal = null;
      try {
        data = await call(api().importFiles({ encrypt }));
      } catch (e) { fatal = e; }
      off();

      // 结果态：明确成功 / 部分失败 / 失败 / 取消
      const added = (data && data.added) || [];
      const failed = (data && data.failed) || [];
      let html = '';
      if (data && data.canceled && !added.length && !failed.length) {
        html = '<div class="vip-title">' + escapeHtml(t('vault.importCanceled')) + '</div>';
      } else if (fatal) {
        html = '<div class="vip-title vip-error-title">' + escapeHtml(t('vault.importFailed')) + '</div>' +
          '<div class="vip-reason">' + escapeHtml(fatal.code || fatal.message || '') + '</div>';
      } else if (failed.length) {
        html = '<div class="vip-title">' +
          escapeHtml(t('vault.importDoneN', { n: added.length })) + '</div>' +
          '<div class="vip-sub vip-error-sub">' +
          escapeHtml(t('vault.importFailedN', { n: failed.length })) + '</div>' +
          '<div class="vip-faillist">' + failed.map(f =>
            '<div class="vip-failitem">🔒 ' + escapeHtml(f.name) +
            '<span class="vip-failreason">' + escapeHtml(f.reason || '') + '</span></div>').join('') +
          '</div>';
      } else {
        html = '<div class="vip-title vip-ok-title">✓ ' +
          escapeHtml(t('vault.importDoneN', { n: added.length })) + '</div>';
      }
      panel.querySelector('#vipBody').innerHTML = html;
      panel.finish();

      await this.refresh();
    },

    /* 挂载非阻塞导入进度面板（挂在 body 上，切换视图也不消失） */
    _mountImportPanel() {
      const card = document.createElement('div');
      card.className = 'vip-card';
      card.id = 'vipCard';
      card.innerHTML =
        '<div class="vip-head">' +
          '<span class="vip-title" id="vipTitle">' + escapeHtml(t('vault.importing')) + '</span>' +
          '<button type="button" class="vip-x" id="vipClose" title="' +
            escapeHtml(t('common.close')) + '" aria-label="' +
            escapeHtml(t('common.close')) + '">✕</button>' +
        '</div>' +
        '<div class="vip-body" id="vipBody">' +
          '<div class="vip-count" id="vipCount"></div>' +
          '<div class="vip-file" id="vipFile"></div>' +
          '<div class="vip-track"><div class="vip-fill" id="vipFill" style="width:0%"></div></div>' +
          '<div class="vip-bytes" id="vipBytes"></div>' +
        '</div>';
      document.body.appendChild(card);
      const closeBtn = card.querySelector('#vipClose');
      closeBtn.style.visibility = 'hidden';
      closeBtn.addEventListener('click', () => {
        if (card.parentNode) card.parentNode.removeChild(card);
      });
      card.finish = () => {
        closeBtn.style.visibility = 'visible';
        card.classList.add('vip-done');
      };
      return card;
    },


    /* ---------- 闲置自动锁定 ---------- */
    _startIdleWatch() {
      this._stopIdleWatch();
      const cfg = window.Store?.getSettings?.().vault;
      if (!cfg?.autoLockEnabled || !this.status?.encryptionEnabled) return;
      const timeout = (cfg.idleTimeout || 300) * 1000;
      if (!this._activityBound) {
        this._activityBound = true;
        const reset = () => { if (this._idleTimer) this._armIdle(timeout); };
        ['mousemove', 'keydown', 'click'].forEach(ev => document.addEventListener(ev, reset, true));
      }
      this._armIdle(timeout);
    },

    _armIdle(timeout) {
      clearTimeout(this._idleTimer);
      this._idleTimer = setTimeout(async () => {
        if (this.status?.unlocked) { await call(api().lock()).catch(() => {}); await this.refresh(); }
      }, timeout);
    },

    _stopIdleWatch() { clearTimeout(this._idleTimer); this._idleTimer = null; },

    /* ============================================================
       记事本移入保险库（独立注入入口；默认明文 / 可选加密 + 建议）
       ============================================================ */
    _injectNotebookMoveEntry() {
      const header = document.querySelector('.notebook-header');
      if (!header || document.getElementById('notebookMoveBtn')) return;
      const btn = document.createElement('button');
      btn.id = 'notebookMoveBtn';
      btn.className = 'vault-btn primary';
      btn.style.marginLeft = 'auto';
      header.appendChild(btn);
      btn.addEventListener('click', () => this.openNotebookMove());
    },

    async openNotebookMove(presetIds) {
      let notes = [];
      try { const r = await window.electronAPI.notebookGetNotes(); notes = (r && r.notes) || r || []; } catch (e) { notes = []; }
      if (!notes.length) { this.confirm(t('vault.logs.empty')); return; }

      const rows = notes.map((n, i) => {
        const title = n.title || this._plainText(n.htmlContent || n.content).slice(0, 30) || ('#' + (i + 1));
        return '<label class="vault-move-row"><input type="checkbox" class="mv-note" data-id="' + n.id + '"> ' +
          '<span>' + escapeHtml(title) + '</span></label>';
      }).join('');

      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.moveIn')) + '</div>' +
        '<div class="vault-modal-desc">' + escapeHtml(t('vault.moveAutoEncryptedHint')) + '</div>' +
        '<div class="vault-move-list">' + rows + '</div>' +
        '<div class="vault-modal-error"></div>' +
        '<div class="vault-modal-actions">' +
        '<button class="vault-btn ghost" data-a="cancel">' + escapeHtml(t('common.cancel')) + '</button>' +
        '<button class="vault-btn primary" data-a="ok">' + escapeHtml(t('vault.moveIn')) + '</button></div>'
      );

      const allNotes = notes;

      // 批量栏入口：预选来自记事本勾选的笔记
      const preset = Array.isArray(presetIds) ? presetIds.filter(Boolean) : [];
      if (preset.length) {
        m.el.querySelectorAll('.mv-note').forEach(c => {
          if (preset.includes(c.dataset.id)) c.checked = true;
        });
      }

      m.el.querySelector('[data-a="cancel"]').addEventListener('click', m.close);
      m.el.querySelector('[data-a="ok"]').addEventListener('click', async () => {
        const ids = [...m.el.querySelectorAll('.mv-note:checked')].map(c => c.dataset.id);
        const errEl = m.el.querySelector('.vault-modal-error');
        if (!ids.length) { errEl.textContent = t('vault.logs.empty'); errEl.classList.add('show'); return; }
        try {
          // 保险箱强制加密：首次使用先引导设置主密码，之后确保会话已解锁
          await this.ensureSecureReady();
          const moved = [];
          for (const id of ids) {
            const nr = await window.electronAPI.notebookGetNote(id);
            const full = nr?.note || nr;
            if (!full) continue;
            // 仅加密笔记内容/元数据；附件文件保持原位、以路径链接引用
            await call(api().importNote({ note: full }));
            moved.push(id);
          }
          // 移入成功后删除普通区域笔记（附件文件保留，保险箱以链接引用）
          for (const id of moved) {
            try { await window.electronAPI.notebookDeleteNote(id, 'moved-to-vault'); } catch (e) {}
          }
          m.close();
          await this.refresh();
        } catch (err) {
          errEl.textContent = this._errText(err);
          errEl.classList.add('show');
        }
      });
    },

    /** 确保保险箱为 secure 引擎、已初始化且已解锁（首次进入引导设置主密码） */
    async ensureSecureReady() {
      const isSecure = this.eng && this.eng.mode === 'secure';
      if (isSecure && !this.eng.secureInitialized) {
        await this.setupFlow();
        this.status = await call(api().status());
        this.eng = await call(api().engine());
      }
      if (!this.status.unlocked) {
        await this.unlockFlow();
        this.status = await call(api().status());
      }
    },

    _plainText(html) {
      const tmp = document.createElement('div');
      tmp.innerHTML = String(html || '');
      return (tmp.textContent || tmp.innerText || '').replace(/\s+\n/g, '\n').trim();
    },

    /* ============================================================
       批量标记加密 / 取消加密（浮动批量栏）
       ============================================================ */
    _injectBulkBar() {
      const bar = document.createElement('div');
      bar.className = 'vault-bulkbar hidden';
      bar.innerHTML =
        '<span class="vault-bulk-count"></span>' +
        '<button class="vault-btn primary" data-a="enc">' + escapeHtml(t('vault.markEncrypt')) + '</button>' +
        '<button class="vault-btn danger" data-a="dec">' + escapeHtml(t('vault.unmarkEncrypt')) + '</button>' +
        '<button class="vault-btn ghost" data-a="clear">' + escapeHtml(t('common.cancel')) + '</button>';
      this.root.querySelector('.vault-body').appendChild(bar);
      this.bulkBar = bar;

      bar.querySelector('[data-a="clear"]').addEventListener('click', () => {
        this.selected.clear(); this.renderList();
      });
      bar.querySelector('[data-a="enc"]').addEventListener('click', () => this._bulkConvert(true));
      bar.querySelector('[data-a="dec"]').addEventListener('click', () => this._bulkConvert(false));
    },

    _updateBulkBar() {
      if (!this.bulkBar) return;
      const n = this.selected.size;
      this.bulkBar.classList.toggle('hidden', n === 0);
      this.bulkBar.querySelector('.vault-bulk-count').textContent = n;
    },

    async _bulkConvert(encrypt) {
      if (encrypt) {
        await this.ensureEncryptedReady(true);
        this.status = await call(api().status());
        // 用户在设置/解锁弹窗点了取消 → 加密未就绪，中止，不再弹后续对话框
        if (!this.status.encryptionEnabled || !this.status.unlocked) return;
      }
      if (!encrypt) {
        // 取消加密需身份确认（会话需已解锁）
        if (!this.status.unlocked) {
          await this.unlockFlow();
          this.status = await call(api().status());
          // 用户在解锁弹窗点了取消 → 仍锁定，直接中止，不再弹确认框
          if (!this.status.unlocked) return;
        }
      }
      const ok = await this.confirm(encrypt ? t('vault.markConfirm') : t('vault.unmarkConfirm'));
      if (!ok) return;
      const ids = [...this.selected];
      await call(api().setEncrypted(ids, encrypt));
      this.selected.clear();
      await this.refresh();
    },

    /* ============================================================
       单条目导出（加密导出 / 解密导出，解密二次确认）
       ============================================================ */
    async openExport(id) {
      const canEncrypt = this.status.encryptionEnabled;
      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.exportEncrypted')) + '</div>' +
        '<div class="vault-modal-desc"></div>' +
        '<div class="vault-modal-actions">' +
        (canEncrypt ? '<button class="vault-btn ghost" data-a="enc">' + escapeHtml(t('vault.exportEncrypted')) + '</button>' : '') +
        '<button class="vault-btn primary" data-a="dec">' + escapeHtml(t('vault.exportDecrypted')) + '</button>' +
        '</div>'
      );
      m.el.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', async () => {
        const decrypt = b.dataset.a === 'dec';
        if (decrypt) {
          const yes = await this.confirm(t('vault.exportDecryptConfirm'));
          if (!yes) return;
        }
        m.close();
        try { await call(api().exportEntry(id, decrypt)); }
        catch (e) { /* canceled */ }
      }));
    },

    /* ============================================================
       访问日志查看器
       ============================================================ */
    async openLogs() {
      const logs = await call(api().logs(200));
      const body = logs.length
        ? logs.map(l => '<tr><td>' + escapeHtml((l.t || '').replace('T', ' ').slice(0, 19)) +
          '</td><td>' + escapeHtml(l.action) + '</td></tr>').join('')
        : '<tr><td colspan="2" style="text-align:center;color:#86868b">' + escapeHtml(t('vault.logs.empty')) + '</td></tr>';
      const m = this._mountModal(
        '<div class="vault-modal-title">' + escapeHtml(t('vault.logs')) + '</div>' +
        '<table class="vault-log-table"><thead><tr><th>time</th><th>event</th></tr></thead><tbody>' +
        body + '</tbody></table>' +
        '<div class="vault-modal-actions" style="margin-top:14px">' +
        '<button class="vault-btn ghost" data-a="close">' + escapeHtml(t('common.confirm')) + '</button></div>'
      );
      m.el.querySelector('[data-a="close"]').addEventListener('click', m.close);
    },

    /* ============================================================
       保险库设置面板：回填 / 保存（四入口一致，持久化到 Store）
       ============================================================ */
    _bindSettingsPanel() {
      this._vaultCtrls = {
        autoLockEnabled: document.getElementById('vaultAutoLock'),
        idleTimeout: document.getElementById('vaultIdleTimeout'),
        lockOnLeave: document.getElementById('vaultLockOnLeave'),
        enableTouchID: document.getElementById('vaultEnableTouchID'),
        sensitiveSuggestion: document.getElementById('vaultSensitiveSuggestion')
      };
      Object.values(this._vaultCtrls).forEach(el => {
        if (!el) return;
        el.addEventListener('change', () => this._saveVaultSetting());
      });
      document.getElementById('vaultChangePwBtn')?.addEventListener('click', async () => {
        const s = await call(api().status());
        if (!s.encryptionEnabled) { await this.confirm(t('vault.subtitle')); return; }
        if (!s.unlocked) {
          const resetNeeded = await this.unlockFlow();
          if (resetNeeded) { await this.resetFlow(); await this.refresh(); return; }
        }
        await this.changePasswordModal();
        await this.refresh();
      });

      // 设置弹窗打开时若在 vault 页签则回填
      const settingsModal = document.getElementById('settingsModal');
      if (settingsModal) {
        new MutationObserver(() => {
          if (!settingsModal.classList.contains('hidden')) this._backfillSettings();
        }).observe(settingsModal, { attributes: true, attributeFilter: ['class'] });
      }
    },

    _backfillSettings() {
      const cfg = window.Store?.getSettings?.().vault;
      if (!cfg || !this._vaultCtrls) return;
      this._vaultCtrls.autoLockEnabled.checked = !!cfg.autoLockEnabled;
      this._vaultCtrls.idleTimeout.value = String(cfg.idleTimeout);
      this._vaultCtrls.lockOnLeave.checked = !!cfg.lockOnLeave;
      this._vaultCtrls.enableTouchID.checked = !!cfg.enableTouchID;
      this._vaultCtrls.sensitiveSuggestion.checked = !!cfg.sensitiveSuggestion;
    },

    _saveVaultSetting() {
      const c = this._vaultCtrls;
      const current = window.Store?.getSettings?.() || {};
      const vault = {
        autoLockEnabled: c.autoLockEnabled.checked,
        idleTimeout: Number(c.idleTimeout.value) || 300,
        lockOnLeave: c.lockOnLeave.checked,
        enableTouchID: c.enableTouchID.checked,
        sensitiveSuggestion: c.sensitiveSuggestion.checked
      };
      window.Store?.saveSettings?.({ ...current, vault });
      // 立即让闲置锁定配置生效
      if (!this.root.classList.contains('hidden')) this._startIdleWatch();
    },

    /* ---------- 通用确认框 ---------- */
    confirm(text) { return new Promise((resolve) => {
      const m = this._mountModal(
        '<div class="vault-modal-desc" style="margin-bottom:16px">' + escapeHtml(text) + '</div>' +
        '<div class="vault-modal-actions">' +
        '<button class="vault-btn ghost" data-a="no">' + escapeHtml(t('common.cancel')) + '</button>' +
        '<button class="vault-btn danger" data-a="yes">' + escapeHtml(t('common.confirm')) + '</button></div>'
      );
      m.el.querySelector('[data-a="no"]').addEventListener('click', () => { m.close(); resolve(false); });
      m.el.querySelector('[data-a="yes"]').addEventListener('click', () => { m.close(); resolve(true); });
    }); },

    _errText(err) {
      if (err.code === 'INVALID_CREDENTIAL') return t('vault.wrongPassword');
      if (err.code === 'WEAK_PASSWORD') return t('vault.setup.weak');
      if (err.code === 'RATE_LIMITED' && err.waitMs) {
        return t('vault.lockedHint') + ' (' + Math.ceil(err.waitMs / 1000) + t('vault.secondsUnit') + ')';
      }
      return err.message || 'ERROR';
    },

    /* ---------- 引擎 / 迁移 / 整库导出 ---------- */
    async openEngineModal() {
      const info = await call(api().engine());
      const needNewPw = !info.secureInitialized;
      const needLegacyPw = info.legacyHasEncrypted;
      const canMigrate = info.mode === 'legacy';
      const canExport = info.mode === 'secure' && info.secureUnlocked;

      const html =
        '<div class="vault-modal-title">' + escapeHtml(t('vault.engine.title')) + '</div>' +
        '<div class="ve-row"><span class="ve-k">' + escapeHtml(t('vault.engine.mode')) + '</span>' +
        '<span class="ve-v" data-f="mode"></span></div>' +
        '<div class="ve-row"><span class="ve-k">' + escapeHtml(t('vault.engine.secureRoot')) + '</span>' +
        '<span class="ve-v ve-root" data-f="root"></span></div>' +
        '<button class="vault-btn ghost ve-changeroot">' + escapeHtml(t('vault.engine.changeRoot')) + '</button>' +

        '<div class="ve-sec ve-mig' + (canMigrate ? '' : ' hidden') + '">' +
          '<div class="ve-sec-title">' + escapeHtml(t('vault.engine.migrateTitle')) + '</div>' +
          '<div class="vault-modal-desc">' + escapeHtml(t('vault.engine.migrateDesc')) + '</div>' +
          '<div class="ve-newpw' + (needNewPw ? '' : ' hidden') + '">' +
            '<div class="vault-field"><label>' + escapeHtml(t('vault.engine.newPassword')) + '</label>' +
            '<input type="password" class="f-newpw"></div>' +
            '<div class="vault-field"><label>' + escapeHtml(t('vault.engine.confirmPassword')) + '</label>' +
            '<input type="password" class="f-newpw2"></div></div>' +
          '<div class="ve-legpw' + (needLegacyPw ? '' : ' hidden') + '">' +
            '<div class="vault-field"><label>' + escapeHtml(t('vault.engine.legacyPassword')) + '</label>' +
            '<input type="password" class="f-legpw"></div></div>' +
          '<label class="vault-check-row"><input type="checkbox" class="f-verify" checked> ' +
            escapeHtml(t('vault.engine.verify')) + '</label>' +
          '<div class="ve-prog"><div class="ve-bar"></div><span class="ve-pct">0%</span></div>' +
          '<button class="vault-btn primary ve-start">' + escapeHtml(t('vault.engine.startMigrate')) + '</button>' +
        '</div>' +

        '<div class="ve-sec ve-exp' + (canExport ? '' : ' hidden') + '">' +
          '<div class="ve-sec-title">' + escapeHtml(t('vault.engine.exportTitle')) + '</div>' +
          '<div class="ve-prog"><div class="ve-bar"></div><span class="ve-pct">0%</span></div>' +
          '<div class="ve-expbtns">' +
            '<button class="vault-btn ghost ve-exp-tree">' + escapeHtml(t('vault.engine.exportTree')) + '</button>' +
            '<button class="vault-btn ghost ve-exp-zip">' + escapeHtml(t('vault.engine.exportZip')) + '</button>' +
          '</div>' +
        '</div>' +

        '<div class="vault-modal-error"></div>' +
        '<div class="vault-modal-actions"><button class="vault-btn ghost" data-a="close">' +
          escapeHtml(t('common.close')) + '</button></div>';

      const modal = this._mountModal(html);
      const el = modal.el;
      const errEl = el.querySelector('.vault-modal-error');
      const showErr = (m) => { errEl.textContent = m; errEl.classList.add('show'); };

      el.querySelector('[data-f="mode"]').textContent =
        info.mode === 'secure' ? t('vault.engine.modeSecure') : t('vault.engine.modeLegacy');
      el.querySelector('[data-f="root"]').textContent = info.secureRoot;
      el.querySelector('.ve-changeroot').classList.toggle('hidden', info.secureInitialized);

      const offMig = api().onMigrationProgress((p) => this._veProgress(el, '.ve-mig .ve-prog', p));
      const offExp = api().onExportProgress((p) => this._veProgress(el, '.ve-exp .ve-prog', p));
      const realClose = modal.close;
      modal.close = () => { try { offMig(); offExp(); } catch (_) {} realClose(); };
      el.querySelector('[data-a="close"]').addEventListener('click', modal.close);

      el.querySelector('.ve-changeroot').addEventListener('click', async () => {
        try {
          const r = await call(api().chooseSecureRoot());
          el.querySelector('[data-f="root"]').textContent = r.root;
        } catch (e) { if (e.code !== 'CANCELED') showErr(this._errText(e)); }
      });

      el.querySelector('.ve-start').addEventListener('click', async () => {
        let password = '';
        if (needNewPw) {
          password = el.querySelector('.f-newpw').value;
          const pw2 = el.querySelector('.f-newpw2').value;
          if (password.length < 8) { showErr(t('vault.engine.pwWeak')); return; }
          if (password !== pw2) { showErr(t('vault.engine.pwMismatch')); return; }
        }
        const legacyPassword = el.querySelector('.f-legpw') ? el.querySelector('.f-legpw').value : '';
        const verify = el.querySelector('.f-verify').checked;
        const btn = el.querySelector('.ve-start'); btn.disabled = true;
        try {
          const r = await api().migrate({ password, legacyPassword, verify });
          if (r && r.ok && r.data.status === 'done') {
            modal.close();
            await this.refresh();
            this._veToast(t('vault.engine.migrateDone'));
            return;
          }
          if (r && r.ok) showErr(t('vault.engine.migrateIncomplete'));
          else showErr((r && r.error) || 'ERROR');
        } catch (e) { showErr(this._errText(e)); }
        btn.disabled = false;
      });

      el.querySelector('.ve-exp-tree').addEventListener('click', () => this._runExport(el, 'tree'));
      el.querySelector('.ve-exp-zip').addEventListener('click', () => this._runExport(el, 'zip'));
    },

    async _runExport(el, fmt) {
      const btn = fmt === 'tree' ? el.querySelector('.ve-exp-tree') : el.querySelector('.ve-exp-zip');
      btn.disabled = true;
      const errEl = el.querySelector('.vault-modal-error');
      try {
        const r = await api().exportAll({ format: fmt });
        if (r && r.ok) this._veToast(t('vault.engine.exportDone'));
        else if (r && r.error !== 'CANCELED') { errEl.textContent = r.error; errEl.classList.add('show'); }
      } finally { btn.disabled = false; }
    },

    _veProgress(el, selector, p) {
      const box = el.querySelector(selector);
      if (!box || !p || !p.total) return;
      const pct = Math.round((p.done / p.total) * 100);
      box.querySelector('.ve-bar').style.width = pct + '%';
      box.querySelector('.ve-pct').textContent = pct + '%';
    },

    _veToast(msg) {
      let t1 = document.getElementById('veToast');
      if (!t1) {
        t1 = document.createElement('div');
        t1.id = 'veToast';
        t1.className = 've-toast';
        document.body.appendChild(t1);
      }
      t1.textContent = msg;
      t1.classList.add('show');
      clearTimeout(t1._timer);
      t1._timer = setTimeout(() => t1.classList.remove('show'), 2600);
    },

    /* ---------- 模态底层 ---------- */
    _mountModal(innerHtml, opts = {}) {
      const overlay = document.createElement('div');
      overlay.className = 'vault-overlay';
      overlay.innerHTML = '<div class="vault-modal">' + innerHtml + '</div>';
      document.body.appendChild(overlay);
      const close = () => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); };
      overlay.addEventListener('click', (e) => {
        if (opts.dismissable === false) return;
        if (e.target === overlay) close();
      });
      const autof = overlay.querySelector('input[autofocus], input[type="password"], input[type="text"]');
      if (autof) setTimeout(() => autof.focus(), 30);
      return { el: overlay, close };
    }
  };

  window.VaultView = VaultView;

  // 注册到模块注册器并立即初始化（幂等）
  if (window.ModuleRegistry) {
    window.ModuleRegistry.register('vaultView', VaultView, { order: 120 });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.ModuleRegistry.init('vaultView'));
    } else {
      window.ModuleRegistry.init('vaultView');
    }
  }
})();
