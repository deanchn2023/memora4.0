// ============================================================
// doclibView.js - 普通文档库渲染层模块（v4.0）
//
// 参考「Zero-Copy File Reorganization」组织为四个工作区：
//   ① 归档引擎 Reorganization Engine：设置目标库 → 选散乱源 → 生成“可评审计划”
//      （移动一次 / 仅链接 / 待分类，置信度 + 命中依据）→ 用户勾选后执行
//   ② 多视角矩阵 Multi-Perspective Matrix：客户/产品/方案/物理 四个视角，
//      主文件与 symlink 虚拟路径（virtual）同一文件多视角呈现
//   ③ 笔记工作区：跳转新建笔记（实时录音/转写 + 零拷贝引用本库文件）
//   ④ 变更同步：检测 hash 变化、反向定位引用笔记；查重（完全/近似）
//
// 通过 ModuleRegistry 接入；业务经 doclib:* IPC，不内联到 app.js。
// ============================================================
(function () {
  'use strict';

  function t(key) { return (window.i18n && window.i18n.t) ? window.i18n.t(key) : key; }
  const api = () => window.electronAPI.doclib;

  async function call(promise) {
    const r = await promise;
    if (!r || r.ok === false) {
      const e = new Error(r ? r.error : 'ERROR');
      e.code = r ? r.error : 'ERROR';
      throw e;
    }
    return r.data;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  const TYPE_ICON = {
    document: '📄', spreadsheet: '📊', presentation: '📑', image: '🖼️',
    video: '🎬', code: '💻', archive: '🗜️', audio: '🎵', other: '📎'
  };

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  const DoclibView = {
    name: 'doclibView',
    panel: null,
    roots: [], docs: [], stats: null, config: null,
    tab: 'archive',
    persp: 'customer',
    planItems: [],
    _mode: 'local', // local=本地引擎；skill=dsh TidyMyDesktop
    _skillBusy: false,

    init() {
      this.panel = document.getElementById('doclibPanel');
      this._mountSkeleton();
      this._bind();
    },

    /* ================= 骨架 ================= */

    _mountSkeleton() {
      this.panel.innerHTML =
        '<div class="dlw-tabs" id="dlwTabs">' +
          this._tabBtn('archive', t('doclib.tabArchive')) +
          this._tabBtn('matrix', t('doclib.tabMatrix')) +
          this._tabBtn('changes', t('doclib.tabChanges')) +
        '</div>' +

        // ① 归档引擎
        '<section class="dlw-pane" data-pane="archive">' +
          '<div class="dla-card">' +
            '<div class="dla-modes" id="dlaModes">' +
              '<button type="button" class="dla-mode active" data-mode="local">🗂 ' + esc(t('doclib.modeLocal')) + '</button>' +
              '<button type="button" class="dla-mode" data-mode="skill">🤖 Agent归档</button>' +
            '</div>' +
            '<div class="dla-fieldrow" id="dlaLibRow">' +
              '<span class="dla-label">' + esc(t('doclib.libraryRoot')) + '</span>' +
              '<button type="button" class="dla-addr" id="dlaLibPath" data-clickable="1"></button>' +
            '</div>' +
            '<div class="dla-fieldrow">' +
              '<span class="dla-label" id="dlaSourceLabel">' + esc(t('doclib.pendingFiles')) + '</span>' +
              '<button type="button" class="dla-addr empty" id="dlaSourcePath" data-clickable="1"></button>' +
            '</div>' +
            '<div class="dla-skill-hint hidden" id="dlaSkillHint">🚫 ' + esc(t('doclib.skillHint')) + '</div>' +
            '<div class="dla-actions">' +
              '<button type="button" class="dl-btn primary" id="dlaBuild"><span id="dlaBuildLabel">' + esc(t('doclib.organize')) + '</span></button>' +
              '<span class="dla-summary" id="dlaSummary"></span>' +
            '</div>' +
          '</div>' +
          '<div class="dla-plan" id="dlaPlan"></div>' +
        '</section>' +

        // ② 多视角矩阵
        '<section class="dlw-pane hidden" data-pane="matrix">' +
          '<div class="dl-meta-row">' +
            '<div class="dlm-persp" id="dlmPersp">' +
              this._perspBtn('customer', t('doclib.perspCustomer')) +
              this._perspBtn('product', t('doclib.perspProduct')) +
              this._perspBtn('solution', t('doclib.perspSolution')) +
              this._perspBtn('physical', t('doclib.perspPhysical')) +
            '</div>' +
            '<div class="dl-search">' +
              '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
              '<input type="text" id="dlmSearch" placeholder="' + esc(t('doclib.searchPlaceholder')) + '">' +
            '</div>' +
          '</div>' +
          '<div class="dlm-area" id="dlmArea">' +
            '<div class="dlm-scroll" id="dlmScroll"></div>' +
            '<div class="dlm-phys hidden" id="dlmPhys"><div class="dl-tree" id="dlTree"></div></div>' +
          '</div>' +
        '</section>' +

        // ③ 变更同步
        '<section class="dlw-pane hidden" data-pane="changes">' +
          '<div class="dlc-scroll">' +
            '<div class="dlc-section">' +
              '<div class="dlc-section-head">' +
                '<span class="dlc-section-title">' + esc(t('doclib.tabChanges')) + '</span>' +
                '<button type="button" class="dl-btn primary" id="dlcDetect">' + esc(t('doclib.detectNow')) + '</button>' +
              '</div>' +
              '<span class="dlc-meta" id="dlcMeta"></span>' +
              '<div class="dlc-list" id="dlcList"></div>' +
            '</div>' +

            '<div class="dlc-section">' +
              '<div class="dlc-section-head">' +
                '<span class="dlc-section-title">' + esc(t('doclib.dedupTitle')) + '</span>' +
                '<button type="button" class="dl-btn" id="dlcDedupBtn">' + esc(t('doclib.dedupExact')) + ' / ' + esc(t('doclib.dedupNear')) + '</button>' +
              '</div>' +
              '<div class="dlc-list" id="dlcDedup"></div>' +
            '</div>' +

            // 审计 / 撤销 / 还原
            '<div class="dlc-section">' +
              '<div class="dlc-section-head">' +
                '<span class="dlc-section-title">' + esc(t('doclib.auditTitle')) + '</span>' +
                '<button type="button" class="dl-btn" id="dlcAuditRefresh">' + esc(t('doclib.auditRefresh')) + '</button>' +
              '</div>' +
              '<div class="dlc-list" id="dlcAudit"></div>' +
            '</div>' +
          '</div>' +
        '</section>';
      // 注：v3.6.1 起隐藏「文档关联图谱」Tab 与面板（底层关联/边数据照常自动构建，window.DoclibGraph 保留加载）
    },

    _tabBtn(tab, label) {
      return '<button type="button" class="dlw-tab' + (tab === this.tab ? ' active' : '') + '" data-tab="' + tab + '">' + esc(label) + '</button>';
    },
    _perspBtn(p, label) {
      return '<button type="button" class="dlm-pbtn' + (p === this.persp ? ' active' : '') + '" data-persp="' + p + '">' + esc(label) + '</button>';
    },

    /* ================= 事件绑定 ================= */

    _bind() {
      this.panel.querySelector('#dlwTabs').addEventListener('click', (e) => {
        const b = e.target.closest('.dlw-tab');
        if (b) this._switchTab(b.dataset.tab);
      });
      this.panel.querySelector('#dlmPersp').addEventListener('click', (e) => {
        const b = e.target.closest('.dlm-pbtn');
        if (b) this._switchPersp(b.dataset.persp);
      });

      this.panel.querySelector('#dlaModes').addEventListener('click', (e) => {
        const b = e.target.closest('.dla-mode');
        if (b) this._switchMode(b.dataset.mode);
      });
      this.panel.querySelector('#dlaLibPath').addEventListener('click', () => this._chooseLibrary());
      this.panel.querySelector('#dlaSourcePath').addEventListener('click', () => this._chooseSource());
      this.panel.querySelector('#dlaBuild').addEventListener('click', () => {
        if (this._mode === 'skill') this._runSkillTidy('plan');
        else this._buildPlan();
      });
      this.panel.querySelector('#dlcDetect').addEventListener('click', () => this._detectChanges());
      this.panel.querySelector('#dlcDedupBtn').addEventListener('click', () => this._runDedup());
      this.panel.querySelector('#dlcAuditRefresh').addEventListener('click', () => this._loadAudit());

      let deb = null;
      this.panel.querySelector('#dlmSearch').addEventListener('input', (e) => {
        clearTimeout(deb);
        deb = setTimeout(() => this._matrixFilter(e.target.value), 140);
      });
    },

    /* ================= 显示 / 数据 ================= */

    async show() {
      document.getElementById('doclibView')?.classList.remove('hidden');
      await this.reload();
    },

    async reload() {
      this.config = await call(api().getConfig());
      const status = await call(api().status());
      this.stats = status.stats || null;
      this.docs = await call(api().list(''));
      this._renderLibraryPath();
      this._renderSourcePath();
      this._renderMatrix();
    },

    _switchTab(tab) {
      // 图谱 Tab 已下线（底层关联数据仍自动构建），仅保留归档/矩阵/变更
      if (!['archive', 'matrix', 'changes'].includes(tab)) return;
      this.tab = tab;
      this.panel.querySelectorAll('.dlw-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
      this.panel.querySelectorAll('.dlw-pane').forEach(p =>
        p.classList.toggle('hidden', p.dataset.pane !== tab));
      if (tab === 'matrix') this._renderMatrix();
      if (tab === 'changes') this._loadAudit();
    },

    _switchPersp(p) {
      this.persp = ['customer', 'product', 'solution', 'physical'].includes(p) ? p : 'customer';
      this.panel.querySelectorAll('.dlm-pbtn').forEach(b => b.classList.toggle('active', b.dataset.persp === this.persp));
      this._renderMatrix();
      this._matrixFilter(this.panel.querySelector('#dlmSearch').value);
    },

    _renderLibraryPath() {
      const el = this.panel.querySelector('#dlaLibPath');
      const root = this.config?.libraryRoot;
      el.textContent = root || t('doclib.libraryEmpty');
      el.classList.toggle('empty', !root);
    },

    _renderSourcePath() {
      const el = this.panel.querySelector('#dlaSourcePath');
      const root = this.config?.sourceRoot;
      el.textContent = root || t('doclib.sourceEmpty');
      el.classList.toggle('empty', !root);
    },

    async _chooseLibrary() {
      const r = await call(api().chooseDir());
      if (r?.path) {
        this.config = await call(api().setConfig({ libraryRoot: r.path.trim() }));
        this._renderLibraryPath();
      }
    },

    async _chooseSource() {
      const r = await call(api().chooseDir());
      if (r?.path) {
        this.config = await call(api().setConfig({ sourceRoot: r.path.trim() }));
        this._renderSourcePath();
      }
    },

    /* ================= ① 归档计划 ================= */

    async _buildPlan() {
      if (!this.config?.libraryRoot) { window.App?.showToast?.(t('doclib.libraryEmpty'), 'error'); return; }
      const srcPath = this.config?.sourceRoot;
      if (!srcPath) { window.App?.showToast?.(t('doclib.sourceEmpty'), 'error'); return; }
      const planEl = this.panel.querySelector('#dlaPlan');
      const sumEl = this.panel.querySelector('#dlaSummary');
      planEl.innerHTML = '<div class="dla-loading">' + esc(t('doclib.generating')) + '</div>';
      try {
        const res = await call(api().plan({ srcPath }));
        if (res.canceled) { planEl.innerHTML = '<div class="dla-empty">' + esc(t('doclib.planEmpty')) + '</div>'; return; }
        this.lastPlan = res.plan;
        this.planItems = res.plan.items;
        this._renderPlanSummary(res.plan.summary);
        this._renderPlan();
      } catch (e) {
        const blocked = (e.code || '').indexOf('BLOCKED_SOURCE') === 0;
        planEl.innerHTML = '<div class="dla-empty ' + (blocked ? 'danger' : '') + '">' +
          esc(blocked ? t('doclib.blockedSource') + (e.code ? '' : '') : (e.code || 'ERROR')) + '</div>';
      }
    },

    /* ================= dsh · TidyMyDesktop skill 模式 ================= */

    _switchMode(mode) {
      if (!['local', 'skill'].includes(mode) || mode === this._mode) return;
      this._mode = mode;
      this.panel.querySelectorAll('#dlaModes .dla-mode').forEach(b =>
        b.classList.toggle('active', b.dataset.mode === mode));
      const skillOn = mode === 'skill';
      this.panel.querySelector('#dlaLibRow').classList.toggle('hidden', skillOn);
      this.panel.querySelector('#dlaSkillHint').classList.toggle('hidden', !skillOn);
      this.panel.querySelector('#dlaSummary').classList.toggle('hidden', skillOn);
      const label = this.panel.querySelector('#dlaBuildLabel');
      if (label) label.textContent = skillOn ? t('doclib.skillPlanBtn') : t('doclib.organize');
      const srcLabel = this.panel.querySelector('#dlaSourceLabel');
      if (srcLabel) srcLabel.textContent = skillOn ? t('doclib.skillTargetLabel') : t('doclib.pendingFiles');
      this.panel.querySelector('#dlaPlan').innerHTML = '';
    },

    _tidyPrompt(phase, srcPath) {
      const skipDirs = ['.git', 'node_modules', 'dist', 'build', 'out', '.next', 'target', 'venv', '.venv',
        '__pycache__', '.idea', '.vscode', 'coverage', 'Pods', '.gradle', '.dart_tool', 'bin', 'obj'].join('、');
      const markers = ['package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'pom.xml',
        'build.gradle', 'settings.gradle', 'CMakeLists.txt', '*.xcodeproj', '*.xcworkspace', '.sln'].join('、');
      const constraints =
        '硬性约束：\n' +
        '1. 严禁联网：不得使用 WebSearch、网页访问或任何网络请求，不得在线查询软件用途；无法判断的条目一律放入「未分类」。\n' +
        '2. 严禁进入或处理代码/工程目录：名为 ' + skipDirs + ' 的目录直接跳过；凡包含工程标志文件（' + markers + '）的目录，整棵跳过。\n' +
        '3. 只处理目标目录本身，禁止访问其父目录或其它任何路径，不触碰隐藏配置目录。';
      if (phase === 'plan') {
        return [
          '请调用 TidyMyDesktop skill（dsh 中注册的 skill 名称为 tidymydesktop，目录 skills/tidymydesktop，脚本为 scripts/scan.js、scripts/classify.js、scripts/organize.js，用 Node 直接运行；npm 依赖已预装，严禁执行 npm install / npx / 任何安装命令）。',
          '',
          '任务：仅对目录 ' + srcPath + ' 执行【只读扫描 + 整理预演（dry-run）】。本轮严禁创建、移动、删除、重命名任何文件或文件夹。',
          '',
          constraints,
          '4. 调用 organize 时必须带 --dry-run（或等价的只演练参数），禁止真实改动。',
          '5. 把完整方案写入报告文件 ' + srcPath + '/.tidy-plan-report.md（若目标目录不可写则写入当前工作目录），报告包含：分类映射、移动/链接清单、未确定项、重复文件候选（只列出，禁止删除）。',
          '',
          '最终用中文输出：分类与数量、将移动/生成链接的条目数、未分类数量、重复候选数量、报告文件绝对路径；并明确说明「方案仅为预演，等待用户确认后才会执行」。',
        ].join('\n');
      }
      return [
        '用户已明确【确认】上面的 dry-run 整理方案。请调用 TidyMyDesktop skill 正式执行（organize 非 dry-run），目标目录：' + srcPath + '。',
        '',
        constraints,
        '4. 特别强调：本轮【严禁删除任何文件】；重复文件只在报告中列出，由用户后续自行决定。',
        '5. 执行后更新报告文件 ' + srcPath + '/.tidy-plan-report.md，并输出：实际移动/链接数量、未分类数量、跳过的代码目录、遇到的问题、报告绝对路径。',
      ].join('\n');
    },

    async _runSkillTidy(phase) {
      if (this._skillBusy) return;
      const srcPath = this.config?.sourceRoot;
      if (!srcPath) { window.App?.showToast?.(t('doclib.sourceEmpty'), 'error'); return; }

      let cfg = null;
      try { cfg = await window.electronAPI.dshGetConfig(); } catch (_) {}
      if (!cfg || !cfg.apiKey) {
        window.App?.showToast?.(t('doclib.skillNoKey'), 'error');
        return;
      }

      this._skillBusy = true;
      try {
        this._renderSkillCard('preparing', { log: t('doclib.skillPreparing') });
        const offLog = window.electronAPI.onDshSkillLog
          ? window.electronAPI.onDshSkillLog((p) => { if (p.skill === 'tidymydesktop') this._appendSkillLog(p.line); })
          : null;
        let prep = null;
        try {
          prep = await window.electronAPI.dshPrepareSkill({ skill: 'tidymydesktop' });
        } finally {
          if (offLog) { try { offLog(); } catch (_) {} }
        }
        if (!prep || prep.ok === false) {
          this._renderSkillCard('error', { message: (prep && prep.error) || 'skill prepare failed' });
          return;
        }

        const sid = 'memora-tidy-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
        let resultText = '';
        let toolCount = 0;
        let lastError = '';
        const offStream = window.electronAPI.onDSHStream((evt) => {
          if (!evt || evt.sessionId !== sid) return;
          if (evt.event === 'tool_use') {
            toolCount += 1;
            this._setSkillStatus(t('doclib.skillRunning') + ' · ' + toolCount + ' ' + t('doclib.skillSteps') +
              (evt.name ? ' · ' + String(evt.name).replace(/^mcp__/, '') : ''));
          } else if (evt.event === 'delta' && evt.content) {
            resultText += evt.content;
          } else if (evt.event === 'info' && evt.content) {
            this._appendSkillLog(evt.content);
          } else if (evt.event === 'error') {
            lastError = evt.error || 'dsh error';
            this._appendSkillLog('⚠️ ' + lastError);
          } else if (evt.event === 'done') {
            if (evt.aborted) { this._renderSkillCard('error', { message: '已中止' }); return; }
            const text = evt.result || resultText || '';
            if (phase === 'plan') this._renderSkillCard(lastError ? 'error' : 'planned', { result: text, message: lastError });
            else this._renderSkillCard(lastError ? 'error' : 'done', { result: text, message: lastError });
          }
        });

        this._renderSkillCard('running');
        let r = null;
        try {
          r = await window.electronAPI.dshInvoke({ message: this._tidyPrompt(phase, srcPath), sessionId: sid });
        } catch (e) {
          this._renderSkillCard('error', { message: e.message });
          return;
        } finally {
          if (offStream) { try { offStream(); } catch (_) {} }
        }
        if (r && r.success === false) this._renderSkillCard('error', { message: r.error || 'invoke failed' });
      } finally {
        this._skillBusy = false;
      }
    },

    _renderSkillCard(state, ctx) {
      const planEl = this.panel.querySelector('#dlaPlan');
      if (!planEl) return;
      ctx = ctx || {};
      const card = document.createElement('div');
      card.className = 'dla-skill-card dlsk-' + state;
      let html = '';
      if (state === 'preparing' || state === 'running') {
        const statusText = state === 'preparing' ? t('doclib.skillPreparing') : t('doclib.skillRunning');
        html =
          '<div class="dlsk-head"><span class="dlsk-spin">◌</span><span class="dlsk-title" data-role="status">' +
            esc(statusText) + '</span></div>' +
          '<div class="dlsk-log" data-role="log"></div>';
      } else if (state === 'planned' || state === 'done') {
        const title = state === 'planned' ? t('doclib.skillPlannedTitle') : t('doclib.skillDoneTitle');
        const icon = state === 'planned' ? '✅' : '🎉';
        html =
          '<div class="dlsk-head"><span>' + icon + '</span><span class="dlsk-title">' + esc(title) + '</span></div>' +
          (ctx.message ? '<div class="dlsk-warn">⚠️ ' + esc(ctx.message) + '</div>' : '') +
          '<pre class="dlsk-result" data-role="result"></pre>' +
          '<div class="dlsk-actions">' +
            (state === 'planned'
              ? '<button type="button" class="dl-btn primary" data-act="apply">✅ ' + esc(t('doclib.skillConfirmApply')) + '</button>'
              : '') +
            '<button type="button" class="dl-btn" data-act="rerun">↻ ' + esc(t('doclib.skillRerun')) + '</button>' +
          '</div>';
      } else {
        html =
          '<div class="dlsk-head"><span>⚠️</span><span class="dlsk-title">' + esc(t('doclib.skillErrorTitle')) + '</span></div>' +
          (ctx.result ? '<pre class="dlsk-result" data-role="result"></pre>' : '') +
          '<div class="dlsk-msg">' + esc(ctx.message || '') + '</div>' +
          '<div class="dlsk-actions"><button type="button" class="dl-btn" data-act="rerun">↻ ' + esc(t('doclib.skillRetry')) + '</button></div>';
      }
      card.innerHTML = html;
      const resultEl = card.querySelector('[data-role="result"]');
      if (resultEl) resultEl.textContent = ctx.result || '';
      if (state === 'preparing' && ctx.log) card.querySelector('[data-role="log"]').textContent = '· ' + ctx.log;
      card.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this._runSkillTidy(btn.dataset.act === 'apply' ? 'apply' : 'plan');
        });
      });
      this._skillCard = card;
      planEl.innerHTML = '';
      planEl.appendChild(card);
    },

    _appendSkillLog(line) {
      const log = this._skillCard && this._skillCard.querySelector('[data-role="log"]');
      if (!log || !line) return;
      const div = document.createElement('div');
      div.textContent = '· ' + line;
      log.appendChild(div);
      while (log.childNodes.length > 200) log.removeChild(log.firstChild);
      log.scrollTop = log.scrollHeight;
    },

    _setSkillStatus(text) {
      const el = this._skillCard && this._skillCard.querySelector('[data-role="status"]');
      if (el) el.textContent = text;
    },

    _renderPlanSummary(s) {
      this.panel.querySelector('#dlaSummary').innerHTML =
        '<span class="ps-chip move">' + esc(t('doclib.colMove')) + ' ' + s.move + '</span>' +
        '<span class="ps-chip link">' + esc(t('doclib.colLinkOnly')) + ' ' + s.linkOnly + '</span>' +
        '<span class="ps-chip unmatched">' + esc(t('doclib.colUnmatched')) + ' ' + s.unmatched + '</span>';
    },

    _statusLabel(st) {
      return st === 'link-only' ? t('doclib.colLinkOnly')
        : st === 'unmatched' ? t('doclib.colUnmatched') : t('doclib.colMove');
    },
    _confLabel(c) {
      return c === 'high' ? t('doclib.confHigh') : c === 'medium' ? t('doclib.confMedium') : t('doclib.confLow');
    },

    _renderPlan() {
      const wrap = this.panel.querySelector('#dlaPlan');
      if (!this.planItems.length) {
        wrap.innerHTML = '<div class="dla-empty">' + esc(t('doclib.planEmpty')) + '</div>'; return;
      }
      wrap.innerHTML = '';
      const banner = this._guardBanner();
      if (banner) wrap.appendChild(banner);
      wrap.appendChild(this._planToolbar());
      this.planItems.forEach((item, idx) => wrap.appendChild(this._planRow(item, idx)));

      const apply = document.createElement('div');
      apply.className = 'dla-applyrow';
      apply.innerHTML = '<button type="button" class="dl-btn primary big" id="dlaApply">' + esc(t('doclib.apply')) + '</button>';
      apply.querySelector('#dlaApply').addEventListener('click', () => this._applyPlan());
      wrap.appendChild(apply);
    },

    _planToolbar() {
      const bar = document.createElement('div');
      bar.className = 'dla-planbar';
      // 归类一级标签（primary.segments[0]）
      const cats = [];
      this.planItems.forEach(it => {
        const c = it.primary.segments[0] || 'misc';
        if (!cats.includes(c)) cats.push(c);
      });
      const chips = cats.map(c =>
        '<button type="button" class="dl-catpick" data-cat="' + esc(c) + '">' + esc(c) + '</button>').join('');
      bar.innerHTML =
        '<label class="dl-selectall"><input type="checkbox" id="dlaSelAll"> ' +
        esc(t('doclib.selectAll')) + '</label>' +
        '<span class="dl-planbar-sep"></span>' +
        '<span class="dl-catpick-label">' + esc(t('doclib.pickByCategory')) + '</span>' +
        '<span class="dl-catpicks">' + chips + '</span>';

      // 行复选框集合（与 planItems 顺序一致）
      const rowChecks = () => this.panel.querySelectorAll('#dlaPlan .pr-check');
      const syncAll = () => {
        const sel = bar.querySelector('#dlaSelAll');
        const n = this.planItems.filter(i => i.selected).length;
        const total = this.planItems.length;
        sel.checked = n === total;
        sel.indeterminate = n > 0 && n < total;
      };

      bar.querySelector('#dlaSelAll').addEventListener('change', e => {
        const on = e.target.checked;
        this.planItems.forEach((it, idx) => {
          it.selected = on;
          const c = rowChecks()[idx];
          if (c) c.checked = on;
        });
        bar.querySelectorAll('.dl-catpick').forEach(b => b.classList.toggle('on', on));
      });

      bar.querySelectorAll('.dl-catpick').forEach(b => b.addEventListener('click', () => {
        const cat = b.dataset.cat;
        this.planItems.forEach((it, idx) => {
          if ((it.primary.segments[0] || 'misc') === cat) {
            it.selected = true;
            const c = rowChecks()[idx];
            if (c) c.checked = true;
          }
        });
        b.classList.add('on');
        syncAll();
      }));

      this._planBarSync = syncAll;
      return bar;
    },

    _guardBanner() {
      const g = this.lastPlan?.guard;
      const llm = this.lastPlan?.llm;
      const folderGroups = this.lastPlan?.folderGroups || [];
      if (!g && !folderGroups.length) return null;
      const box = document.createElement('div');
      box.className = 'dla-guardbar';
      let html = '';
      if (g?.prunedCount) {
        const names = g.pruned.slice(0, 6).map(p => esc(p.name)).join('、');
        html += '<div class="dla-gline pruned"><span class="dla-gico">🛡️</span>' +
          esc(t('doclib.prunedInfo').replace('{n}', g.prunedCount)) +
          ' <span class="dla-gnames">' + names + (g.pruned.length > 6 ? ' …' : '') + '</span></div>';
      }
      if (g?.skippedDirsCount) {
        html += '<div class="dla-gline pruned"><span class="dla-gico">📁</span>' +
          esc(t('doclib.subdirSkipped').replace('{n}', g.skippedDirsCount)) + '</div>';
      }
      if (folderGroups.length) {
        html += '<div class="dla-gline folder"><span class="dla-gico">🗂️</span>' +
          esc(t('doclib.folderGroupInfo').replace('{n}', folderGroups.length)) + '</div>';
      }
      if (llm?.analyzed) {
        html += '<div class="dla-gline llm"><span class="dla-gico">✨</span>' +
          esc(t('doclib.llmAnalyzed').replace('{n}', llm.analyzed)) +
          (llm.newProposals?.length ? ' · ' + esc(t('doclib.llmNewCats').replace('{n}', llm.newProposals.length)) : '') +
          '</div>';
      }
      if (!html) return null;
      box.innerHTML = html;
      return box;
    },

    _planRow(item, idx) {
      const row = document.createElement('label');
      row.className = 'plan-row st-' + item.status + ' conf-' + item.primary.confidence;
      const libRoot = this.config.libraryRoot;
      const targetRel = '/' + item.primary.segments.join('/');
      const links = item.links.map(l => '/' + l.segments.join('/')).join('　');
      row.innerHTML =
        '<input type="checkbox" class="pr-check"' + (item.selected ? ' checked' : '') + '>' +
        '<span class="pr-icon">' + (TYPE_ICON[item.type] || '📎') + '</span>' +
        '<span class="pr-main">' +
          '<span class="pr-name">' + esc(item.name) + '</span>' +
          '<span class="pr-badges">' +
            '<span class="pr-status">' + esc(this._statusLabel(item.status)) + '</span>' +
            '<span class="pr-conf">' + esc(this._confLabel(item.primary.confidence)) + '</span>' +
          '</span>' +
          '<span class="pr-target" title="' + esc(libRoot) + '">→ ' + esc(targetRel) + '</span>' +
          (links ? '<span class="pr-links">⇢ ' + esc(links) + '</span>' : '') +
          (item.reasons.length ? '<span class="pr-reasons">' + esc(item.reasons.join(' · ')) + '</span>' : '') +
          (item.llm ? '<span class="pr-llm' + (item.llm.newCategory ? ' newcat' : '') + '">✨ /' +
            esc(item.llm.segments.join('/')) +
            (item.llm.newCategory ? ' (' + esc(t('doclib.llmNewTag')) + ')' : '') +
            '<button type="button" class="pr-llm-accept">' + esc(t('doclib.llmAccept')) + '</button></span>' : '') +
        '</span>' +
        '<button type="button" class="dl-act pr-open" title="' + esc(t('doclib.open')) + '">↗</button>';

      row.querySelector('.pr-check').addEventListener('change', e => {
        item.selected = e.target.checked;
        this._planBarSync?.();
      });
      row.querySelector('.pr-llm-accept')?.addEventListener('click', async (e) => {
        e.preventDefault(); e.stopPropagation();
        const s = item.llm;
        item.primary = {
          axis: s.axis, segments: s.segments,
          confidence: s.confident ? 'high' : 'medium', reasons: ['llm'],
        };
        item.selected = true;
        this._renderPlan();
      });
      row.querySelector('.pr-open').addEventListener('click', async (e) => {
        e.preventDefault();
        if (item.source) { try { await call(api().openPath({ path: item.source })); } catch (err) {} }
      });
      return row;
    },

    async _applyPlan() {
      const selected = this.planItems.filter(i => i.selected);
      if (!selected.length) { window.App?.showToast?.(t('doclib.noneSelected'), 'error'); return; }
      const newCatCount = selected.filter(i => i.llm?.newCategory).length;
      const msg = t('doclib.applyConfirm').replace('{n}', selected.length) +
        (newCatCount ? '\n' + t('doclib.applyNewCatWarn').replace('{n}', newCatCount) : '');
      if (!confirm(msg)) return;
      const btn = this.panel.querySelector('#dlaApply');
      btn.disabled = true;
      const original = btn.textContent;
      btn.textContent = t('doclib.applying');
      try {
        const res = await call(api().applyPlan(this.planItems, this.lastPlan?.guard?.source));
        window.App?.showToast?.(
          t('doclib.applyDone').replace('{moved}', res.moved).replace('{links}', res.linksCreated), 'success');
        await this.reload();
        this.planItems = [];
        this.panel.querySelector('#dlaPlan').innerHTML =
          '<div class="dla-empty">' + esc(t('doclib.planEmpty')) + '</div>';
        this.panel.querySelector('#dlaSummary').innerHTML = '';
      } finally {
        btn.disabled = false;
        btn.textContent = original;
      }
    },

    /* ================= ② 多视角矩阵 ================= */

    _renderMatrix() {
      const scroll = this.panel.querySelector('#dlmScroll');
      const phys = this.panel.querySelector('#dlmPhys');
      const tree = this.panel.querySelector('#dlTree');
      if (this.persp === 'physical') {
        scroll.classList.add('hidden');
        phys.classList.remove('hidden');
        if (!this.docs.length) {
          tree.innerHTML = '<div class="dl-empty"><div class="dl-empty-icon">📂</div><div>' + esc(t('doclib.empty')) + '</div></div>';
          return;
        }
        this._renderPhysicalTree();
        return;
      }
      phys.classList.add('hidden');
      scroll.classList.remove('hidden');

      const rows = [];
      for (const doc of this.docs) {
        for (const p of doc.paths) {
          if (p.source?.kind !== 'taxonomy') continue;
          if ((p.source.axis || '') !== this.persp) continue;
          rows.push({ doc, p });
        }
      }
      rows.sort((a, b) => a.p.path.localeCompare(b.p.path));

      scroll.innerHTML =
        '<div class="dlm-head"><span>' + esc(t('doclib.tabMatrix')) + '</span><span class="dlm-head-r">Virtual Mapping Matrix</span></div>';
      if (!rows.length) {
        scroll.innerHTML += '<div class="dl-empty"><div class="dl-empty-icon">🗂️</div><div>' + esc(t('doclib.empty')) + '</div></div>';
        return;
      }
      const libRoot = this.config?.libraryRoot || '';
      rows.forEach(({ doc, p }) => {
        let rel = p.path;
        if (libRoot && p.path.startsWith(libRoot)) rel = p.path.slice(libRoot.length);
        const isVirtual = p.source.via === 'symlink';
        const lost = p.present === false;
        const r = document.createElement('div');
        r.className = 'dlm-row' + (lost ? ' lost' : '');
        r.innerHTML =
          '<span class="dlm-icon">' + (TYPE_ICON[doc.type] || '📎') + '</span>' +
          '<span class="dlm-path">' + esc(rel) + '</span>' +
          '<span class="dlm-badge ' + (isVirtual ? 'virt' : 'prim') + '">' +
            esc(isVirtual ? t('doclib.virtual') : t('doclib.primary')) + '</span>' +
          '<button type="button" class="dl-act dlm-open" title="' + esc(t('doclib.open')) + '">↗</button>';
        r.querySelector('.dlm-open').addEventListener('click', async () => {
          try { await call(api().openPath({ path: p.path })); } catch (e) { window.App?.showToast?.(t('doclib.missing'), 'error'); }
        });
        scroll.appendChild(r);
      });
    },

    _matrixFilter(keyword) {
      const q = String(keyword || '').trim().toLowerCase();
      this.panel.querySelectorAll('.dlm-row').forEach(r => {
        const path = r.querySelector('.dlm-path')?.textContent.toLowerCase() || '';
        r.style.display = (!q || path.includes(q)) ? '' : 'none';
      });
    },

    _renderPhysicalTree() {
      const kinds = new Set(['scan', 'note', 'taxonomy', 'other']);
      const treeEl = this.panel.querySelector('#dlTree');
      const groups = new Map();
      const ensureGroup = (key, label, noteId) => {
        if (!groups.has(key)) groups.set(key, { label, noteId, root: { children: new Map(), docs: [] } });
        return groups.get(key);
      };

      for (const doc of this.docs) {
        for (const p of doc.paths) {
          const src = p.source || {};
          if (!kinds.has(src.kind || 'other')) continue;
          let gkey, glabel, noteId = null, dirParts = [];
          if (src.kind === 'note') {
            gkey = 'note:' + src.noteId; glabel = '📎 ' + (src.noteTitle || src.noteId); noteId = src.noteId;
          } else if (src.kind === 'taxonomy') {
            gkey = 'tax:' + (src.axis || 'x'); glabel = '🏷️ ' + (src.axis || '');
            dirParts = (this._relToLib(p.path) || p.path).split('/').filter(Boolean).slice(0, -1);
          } else {
            gkey = src.kind === 'scan' ? 'scan:' + src.rootKey : 'other';
            glabel = src.rootName || '📁';
            dirParts = (src.rel || '').split('/').slice(0, -1).filter(Boolean);
          }
          const g = ensureGroup(gkey, glabel, noteId);
          let cur = g.root;
          for (const part of dirParts) {
            if (!cur.children.has(part)) cur.children.set(part, { children: new Map(), docs: [] });
            cur = cur.children.get(part);
          }
          cur.docs.push({ doc, path: p.path, present: p.present });
        }
      }

      treeEl.innerHTML = '';
      [...groups.values()].forEach(g => treeEl.appendChild(this._groupEl(g)));
    },

    _relToLib(abs) {
      const lib = this.config?.libraryRoot;
      if (lib && abs.startsWith(lib)) return abs.slice(lib.length);
      return abs.split('/').slice(-3).join('/');
    },

    _nodeLeafCount(node) {
      let n = node.docs.length;
      for (const c of node.children.values()) n += this._nodeLeafCount(c);
      return n;
    },

    _groupEl(g) {
      const el = document.createElement('div');
      el.className = 'dl-group';
      const head = document.createElement('div');
      head.className = 'dl-group-head';
      head.innerHTML = '<span class="dl-caret">▾</span><span class="dl-group-label">' + esc(g.label) + '</span>' +
        '<span class="dl-group-count"></span>' +
        (g.noteId ? '<button type="button" class="dl-open-note">' + esc(t('doclib.openNote')) + '</button>' : '');
      const body = document.createElement('div');
      body.className = 'dl-group-body';
      this._renderNodeInto(g.root, body, 1);
      head.querySelector('.dl-group-count').textContent = body.querySelectorAll('.dl-doc').length;
      if (g.noteId) head.querySelector('.dl-open-note').addEventListener('click', e => {
        e.stopPropagation(); window.App?.editNote?.(g.noteId);
      });
      head.addEventListener('click', () => {
        const collapsed = el.classList.toggle('collapsed');
        head.querySelector('.dl-caret').textContent = collapsed ? '▸' : '▾';
      });
      el.append(head, body);
      return el;
    },

    _renderNodeInto(node, container, depth) {
      for (const [name, child] of node.children) {
        const folder = document.createElement('div');
        folder.className = 'dl-folder';
        const head = document.createElement('div');
        head.className = 'dl-folder-head';
        head.style.paddingLeft = (6 + depth * 14) + 'px';
        const count = this._nodeLeafCount(child);
        head.innerHTML = '<span class="dl-caret">▾</span><span class="dl-folder-icon">📁</span>' +
          '<span class="dl-folder-name">' + esc(name) + '</span><span class="dl-folder-count">' + count + '</span>';
        const body = document.createElement('div');
        body.className = 'dl-folder-body';
        this._renderNodeInto(child, body, depth + 1);
        head.addEventListener('click', () => {
          const collapsed = folder.classList.toggle('collapsed');
          head.querySelector('.dl-caret').textContent = collapsed ? '▸' : '▾';
        });
        folder.append(head, body);
        container.appendChild(folder);
      }
      for (const leaf of node.docs) container.appendChild(this._docEl(leaf.doc, leaf.path, depth, leaf.present));
    },

    _docEl(doc, leafPath, depth, present) {
      const row = document.createElement('div');
      row.className = 'dl-doc dl-row';
      row.style.paddingLeft = (6 + depth * 14) + 'px';
      const lost = present === false;
      if (lost) row.classList.add('path-lost');
      const badges = (lost ? '<span class="dl-badge missing">' + esc(t('doclib.missing')) + '</span>' : '') +
        (doc.secured ? '<span class="dl-badge secured">🔒</span>' : '');
      row.innerHTML =
        '<span class="dl-row-icon">' + (TYPE_ICON[doc.type] || '📎') + '</span>' +
        '<span class="dl-row-main"><span class="dl-row-name">' + esc(doc.name) + '</span>' +
        '<span class="dl-row-path" title="' + esc(leafPath) + '">' + esc(leafPath) + '</span></span>' +
        '<span class="dl-row-meta">' + badges + '</span>' +
        '<span class="dl-row-hash" title="' + esc(t('doclib.copyHash')) + '">' + esc(doc.hash.slice(0, 10)) + '</span>' +
        '<span class="dl-row-size">' + fmtSize(doc.size) + '</span>' +
        '<span class="dl-row-actions">' +
          '<button type="button" class="dl-act" data-act="open" title="' + esc(t('doclib.open')) + '">↗</button>' +
          '<button type="button" class="dl-act" data-act="secure" title="' + esc(t('doclib.toSecure')) + '">🔒</button>' +
          '<button type="button" class="dl-act" data-act="remove" title="' + esc(t('doclib.removePath')) + '">✕</button>' +
        '</span>';
      row.querySelector('.dl-row-hash').addEventListener('click', async () => {
        await window.electronAPI.writeClipboardText(doc.hash);
        window.App?.showToast?.(t('doclib.hashCopied'), 'success');
      });
      row.querySelectorAll('.dl-act').forEach(b => b.addEventListener('click', async e => {
        e.stopPropagation();
        const act = b.dataset.act;
        if (act === 'open') {
          try { await call(api().openPath({ path: leafPath })); } catch (err) { window.App?.showToast?.(t('doclib.missing'), 'error'); }
        } else if (act === 'secure') {
          await this._toSecure(doc, leafPath);
        } else if (act === 'remove') {
          if (!confirm(t('doclib.removePathConfirm'))) return;
          await call(api().removePath({ docId: doc.id, path: leafPath }));
          await this.reload();
        }
      }));
      return row;
    },

    async _toSecure(doc, leafPath) {
      try {
        await call(api().toSecure({ docId: doc.id, path: leafPath }));
        window.App?.showToast?.(t('doclib.secureDone'), 'success');
        await this.reload();
      } catch (e) {
        if (e.code === 'LOCKED') {
          window.App?.showToast?.(t('doclib.setupSecureFirst'), 'error');
          window.VaultView?.setScope?.('secure');
        } else { window.App?.showToast?.(e.code || 'ERROR', 'error'); }
      }
    },

    /* ================= ④ 变更 / 查重 ================= */

    async _detectChanges() {
      const list = this.panel.querySelector('#dlcList');
      const meta = this.panel.querySelector('#dlcMeta');
      list.innerHTML = '<div class="dla-loading">' + esc(t('doclib.generating')) + '</div>';
      const res = await call(api().changes());
      meta.textContent = res.changedCount;
      if (!res.changedCount) { list.innerHTML = '<div class="dlm-empty">' + esc(t('doclib.noChanges')) + '</div>'; return; }
      list.innerHTML = '';
      res.changed.forEach(c => list.appendChild(this._changeRow(c)));
    },

    _changeRow(c) {
      const row = document.createElement('div');
      row.className = 'dlc-row';
      const notes = (c.noteRefs || []).map(n =>
        '<button type="button" class="dlc-note" data-note="' + esc(n.noteId) + '">📎 ' + esc(n.noteTitle || n.noteId) + '</button>').join('');
      row.innerHTML =
        '<span class="dlc-icon">' + '📄' + '</span>' +
        '<span class="dlc-main">' +
          '<span class="dlc-name">' + esc(c.name) + '</span>' +
          '<span class="dlc-hash">' + esc(String(c.oldHash).slice(0, 10)) + ' → ' + esc(String(c.newHash).slice(0, 10)) + '</span>' +
          (notes ? '<span class="dlc-notes"><span class="dlc-notes-lbl">' + esc(t('doclib.affectedNotes')) + ':</span> ' + notes + '</span>' : '') +
        '</span>' +
        '<button type="button" class="dl-act dlc-open" title="' + esc(t('doclib.open')) + '">↗</button>';
      row.querySelector('.dlc-open').addEventListener('click', async () => {
        try { await call(api().openPath({ path: c.path })); } catch (e) {}
      });
      row.querySelectorAll('.dlc-note').forEach(b => b.addEventListener('click', () => {
        window.App?.editNote?.(b.dataset.note);
      }));
      return row;
    },

    async _runDedup() {
      // 文档库 2.0：交由去重面板处理（保留下列只读展示作为降级路径）
      if (window.DoclibDedupePanel) { window.DoclibDedupePanel.open(); return; }
      const wrap = this.panel.querySelector('#dlcDedup');
      wrap.innerHTML = '<div class="dla-loading">…</div>';
      const res = await call(api().dedup());
      wrap.innerHTML = '';
      if (!res.exactCount && !res.nearCount) {
        wrap.innerHTML = '<div class="dlm-empty">' + esc(t('doclib.noDups')) + '</div>';
        return;
      }
      res.exact.forEach(g => wrap.appendChild(this._dupGroup('exact', g)));
      res.near.forEach(g => wrap.appendChild(this._dupGroup('near', g)));
    },

    _dupGroup(kind, g) {
      const box = document.createElement('div');
      box.className = 'dlc-dedup ' + kind;
      const copies = kind === 'exact' ? g.copies : g.items.map(i => i.path);
      box.innerHTML =
        '<div class="dlc-dedup-head"><span class="dlc-dedup-tag">' +
          esc(kind === 'exact' ? t('doclib.dedupExact') : t('doclib.dedupNear')) + '</span>' +
          esc(g.name) + ' <span class="dlc-dedup-size">' + fmtSize(g.size) + '</span></div>';
      copies.forEach(cp => {
        if (!cp) return;
        const line = document.createElement('div');
        line.className = 'dlc-copy';
        line.innerHTML = '<span class="dlc-copy-path">' + esc(cp) + '</span>' +
          '<button type="button" class="dl-act">↗</button>';
        line.querySelector('button').addEventListener('click', async () => {
          try { await call(api().openPath({ path: cp })); } catch (e) {}
        });
        box.appendChild(line);
      });
      return box;
    },

    /* ================= 审计 / 撤销 / 还原 ================= */

    async _loadAudit() {
      const wrap = this.panel.querySelector('#dlcAudit');
      if (!wrap) return;
      wrap.innerHTML = '<div class="dla-loading">…</div>';
      let list = [];
      try { list = await call(api().auditList()); } catch (e) { list = []; }
      wrap.innerHTML = '';
      if (!list.length) { wrap.innerHTML = '<div class="dlm-empty">' + esc(t('doclib.auditEmpty')) + '</div>'; return; }
      // 最新在前
      list.slice().reverse().forEach(b => wrap.appendChild(this._auditRow(b)));
    },

    _auditRow(b) {
      const row = document.createElement('div');
      row.className = 'dlc-audit' + (b.undone ? ' undone' : '');
      const when = String(b.at || '').replace('T', ' ').slice(0, 16);
      row.innerHTML =
        '<span class="dlc-audit-main">' +
          '<span class="dlc-audit-at">' + esc(when) + '</span>' +
          '<span class="dlc-audit-stat">' +
            esc(t('doclib.colMove')) + ' ' + b.moved + ' · ' +
            esc(t('doclib.auditLinks')) + ' ' + b.linksCreated +
          '</span>' +
          (b.undone ? '<span class="dlc-audit-flag">' + esc(t('doclib.auditUndone')) + '</span>' : '') +
        '</span>' +
        '<span class="dlc-audit-actions">' +
          '<button type="button" class="dl-btn sm" data-act="undo"' + (b.undone ? ' disabled' : '') + '>' +
            esc(t('doclib.auditUndo')) + '</button>' +
          '<button type="button" class="dl-btn sm" data-act="restore">' +
            esc(t('doclib.auditRestore')) + '</button>' +
        '</span>';

      row.querySelector('[data-act="undo"]')?.addEventListener('click', async () => {
        if (!confirm(t('doclib.auditUndoConfirm'))) return;
        try {
          const r = await call(api().undoBatch(b.batchId));
          if (r.alreadyUndone) { window.App?.showToast?.(t('doclib.auditUndone'), 'info'); }
          else {
            window.App?.showToast?.(
              t('doclib.auditUndoDone')
                .replace('{e}', r.entitiesRestored).replace('{l}', r.linksRemoved), 'success');
          }
          await this.reload();
          this._loadAudit();
        } catch (e) { window.App?.showToast?.(e.code || 'ERROR', 'error'); }
      });

      row.querySelector('[data-act="restore"]')?.addEventListener('click', async () => {
        if (!confirm(t('doclib.auditRestoreConfirm'))) return;
        try {
          const r = await call(api().restoreBatch({ batchId: b.batchId }));
          if (r.canceled) return;
          window.App?.showToast?.(
            t('doclib.auditRestoreDone').replace('{n}', r.copied), 'success');
        } catch (e) { window.App?.showToast?.(e.code || 'ERROR', 'error'); }
      });

      return row;
    },
  };

  window.DoclibView = DoclibView;

  if (window.ModuleRegistry) {
    window.ModuleRegistry.register('doclibView', DoclibView, { order: 118 });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.ModuleRegistry.init('doclibView'));
    } else {
      window.ModuleRegistry.init('doclibView');
    }
  }
})();
