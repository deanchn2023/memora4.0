/**
 * DeckCraft 视图控制器
 *
 * 任务在主进程常驻，本视图只负责展示与交互；切换页面不会中断生成。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  const DeckView = {
    name: 'deckView',
    container: null,
    screen: 'library',
    state: {
      loaded: false,
      templates: [],
      jobs: [],
      jobsTotal: 0,
      jobsPage: 0,
      jobsPages: 1,
      jobsPageSize: 8,
      jobsKeyword: '',
      status: null,
      search: '',
      template: null,
      currentJobId: null,
      currentJob: null,
      materials: [],
      query: '',
      pageCount: 12,
      outlineFirst: false,
      illustration: false,
      theme: null, themeOptions: [], themeLoading: false, themeMenuOpen: false,
      optimizeLoading: false, switchOpen: false, advancedOpen: false,
      queryBeforeOptimize: '', diffOpen: false,
      links: [], linkFormOpen: false, linkUrl: '', linkName: '',
      skills: [], skillsLoaded: false, defaultSkill: '', skill: '',
      snippets: [], brand: null, adapting: false,
      homeModal: null, homeBrand: null, homeSnippetEditId: null,
      selectedPages: [], regenNote: '',
      feedbackText: '', feedbackRating: 0, feedbackIncludeDeck: false
    },
    _offProgress: null,
    _ticker: null,
    _notified: new Set(),

    init() {
      this.container = document.getElementById('mmDeckHost');
      if (!this.container) return;
      this.container.innerHTML =
        '<div class="deck-topbar" id="deckTopbar"></div>' +
        '<div class="deck-body" id="deckBody"><div class="deck-loading">' + esc(t('deck.subtitle')) + '</div></div>' +
        '<div class="deck-modal-root hidden" id="deckModalRoot"></div>';
      this._bind();
      this._offProgress = window.DeckApi.onJobProgress((job) => this._onJobProgress(job));
      window.DeckI18n.onChange(() => this.renderAll());
      this.refresh();
    },

    async show() {
      this.container = this.container || document.getElementById('mmDeckHost');
      if (!this.container) return;
      this.container.classList.remove('hidden');
      window.app?._setCurrentViewName?.('deck');
      await this.refresh();
    },

    async refresh() {
      const [tplRes, jobRes, statusRes, skillRes, snippetRes, brandRes] = await Promise.all([
        window.DeckApi.listTemplates(),
        window.DeckApi.listJobs({
          keyword: this.state.jobsKeyword || '',
          page: this.state.jobsPage || 0,
          pageSize: this.state.jobsPageSize || 8
        }),
        window.DeckApi.status(),
        window.DeckApi.listSkills(false),
        window.DeckApi.listSnippets(),
        window.DeckApi.getBrand()
      ]);
      this.state.templates = (tplRes && tplRes.templates) || [];
      this.state.jobs = (jobRes && jobRes.jobs) || [];
      this._applyJobPage(jobRes);
      this.state.status = statusRes && statusRes.ok ? statusRes : null;
      this.state.skills = (skillRes && skillRes.skills) || [];
      this.state.skillsLoaded = true;
      this.state.defaultSkill = (skillRes && skillRes.defaultSkill) || '';
      this.state.snippets = window.DeckSnippets
        ? await window.DeckSnippets.ensureSeeded(snippetRes)
        : ((snippetRes && snippetRes.snippets) || []);
      this.state.brand = (brandRes && brandRes.brand) || null;
      this.state.loaded = true;
      if (this.state.currentJobId) {
        const live = this.state.jobs.find((j) => j.id === this.state.currentJobId);
        if (live) this.state.currentJob = live;
        else {
          const r = await window.DeckApi.getJob(this.state.currentJobId);
          if (r && r.ok) this.state.currentJob = r.job;
        }
      }
      this.renderAll();
    },

    _applyJobPage(res) {
      if (!res || !res.ok) return;
      this.state.jobsTotal = Number(res.total) || 0;
      this.state.jobsPage = Number(res.page) || 0;
      this.state.jobsPages = Number(res.pages) || 1;
    },

    async loadJobs(keyword, page) {
      this.state.jobsKeyword = String(keyword || '');
      this.state.jobsPage = Math.max(0, Number(page) || 0);
      const res = await window.DeckApi.listJobs({
        keyword: this.state.jobsKeyword,
        page: this.state.jobsPage,
        pageSize: this.state.jobsPageSize || 8
      });
      if (!res || !res.ok) return;
      this.state.jobs = res.jobs || [];
      this._applyJobPage(res);
      if (this.screen === 'library') window.DeckJobs.keepScroll(this.container, () => this.renderAll());
    },

    renderAll() {
      if (!this.container) return;
      this._renderTopbar();
      this._renderBody();
      if (this.screen === 'detail' && this.state.template) {
        window.DeckPreview.setup(this.container, this.state.template);
      }
      if (this.screen === 'library') window.DeckPreview.hydrateCovers(this.container);
      if (window.DeckHome) window.DeckHome.renderModal(this);
    },

    _renderTopbar() {
      const bar = this.container.querySelector('#deckTopbar');
      if (!bar) return;
      bar.innerHTML = window.DeckChrome.topbar(this.state, this.screen);
    },

    _renderBody() {
      const body = this.container.querySelector('#deckBody');
      if (!body) return;
      if (!this.state.loaded) {
        body.innerHTML = '<div class="deck-loading">…</div>';
        return;
      }
      if (this.screen === 'detail' && this.state.template) {
        body.innerHTML = window.DeckDetail.render(this.state.template);
        return;
      }
      if (this.screen === 'workbench' && this.state.template) {
        body.innerHTML = window.DeckWorkbench.render(this.state);
        if (window.DeckWorkbench.isActive(this.state.currentJob)) this._startTicker();
        else this._stopTicker();
        return;
      }
      this._stopTicker();
      body.innerHTML = this._statusBanner() + window.DeckLibrary.render(this.state);
    },

    _statusBanner() {
      const status = this.state.status;
      if (!status || !status.cli || status.cli.installed) return '';
      return '<div class="deck-banner warn">' + esc(t('deck.status.cliMissing')) + '</div>';
    },

    _bind() {
      if (window.DeckBind) window.DeckBind.bind(this);
    },

    async openDetail(id) {
      if (window.DeckVoice) window.DeckVoice.stop();
      const r = await window.DeckApi.getTemplate(id);
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      this.state.template = r.template;
      this.screen = 'detail';
      this.renderAll();
    },

    async openWorkbench(templateId, jobId) {
      if (window.DeckVoice) window.DeckVoice.stop();
      const r = await window.DeckApi.getTemplate(templateId);
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      this.state.template = r.template;
      this.state.materials = [];
      this.state.links = [];
      this.state.linkFormOpen = false;
      this.state.linkUrl = '';
      this.state.linkName = '';
      this.state.query = '';
      this.state.adapting = false;
      this.state.skill = this.state.defaultSkill || '';
      this.state.feedbackText = '';
      this.state.feedbackRating = 0;
      this.state.feedbackIncludeDeck = false;
      this.state.pageCount = 12;
      this.state.outlineFirst = false;
      this.state.illustration = false;
      this.state.theme = null;
      this.state.themeOptions = [];
      this.state.themeLoading = false;
      this.state.themeMenuOpen = false;
      this.state.optimizeLoading = false;
      this.state.switchOpen = false;
      this.state.advancedOpen = false;
      this.state.queryBeforeOptimize = '';
      this.state.diffOpen = false;
      this.state.selectedPages = [];
      this.state.regenNote = '';
      this.state.currentJob = null;
      this.state.currentJobId = jobId || null;
      if (jobId) {
        const j = await window.DeckApi.getJob(jobId);
        if (j && j.ok && j.job) {
          const job = j.job;
          this.state.currentJob = job;
          this.state.query = job.query || '';
          this.state.pageCount = job.pageCount || 12;
          this.state.skill = job.skill || this.state.defaultSkill || '';
          this.state.links = Array.isArray(job.links) ? job.links.map((l) => ({ ...l })) : [];
          this.state.materials = Array.isArray(job.materials)
            ? job.materials.map((m) => ({ ...m, role: m.role || 'auto' }))
            : [];
          this.state.theme = Array.isArray(job.theme) && job.theme.length ? job.theme.slice() : null;
          this.state.illustration = !!job.illustration;
          if (job.brand) this.state.brand = job.brand;
        }
      }
      try { localStorage.setItem('memora-deck-last-template', templateId); } catch (_) {}
      this.screen = 'workbench';
      this.renderAll();
    },
    goLibrary() {
      if (window.DeckVoice) window.DeckVoice.stop();
      this._stopTicker();
      this.screen = 'library';
      this.state.template = null;
      this.renderAll();
    },

    async newDeck() {
      let id = '';
      try { id = localStorage.getItem('memora-deck-last-template') || ''; } catch (_) {}
      const templates = this.state.templates || [];
      if (!templates.find((x) => x.id === id)) id = (templates[0] && templates[0].id) || '';
      if (!id) {
        this.toast(t('deck.msg.noTemplates'), 'error');
        return;
      }
      this.openWorkbench(id);
    },

    newTask() {
      const id = this.state.template && this.state.template.id;
      if (id) this.openWorkbench(id);
    },

    /** P2-2：以当前结果为模板复制出一份新的任务表单 */
    async duplicateJob(jobId) {
      const job = (this.state.currentJob && this.state.currentJob.id === jobId)
        ? this.state.currentJob
        : (this.state.jobs || []).find((j) => j.id === jobId);
      if (!job) return;
      const templateId = job.templateId || (this.state.template && this.state.template.id);
      if (!templateId) return;
      await this.openWorkbench(templateId);
      this.state.query = job.query || '';
      this.state.pageCount = job.pageCount || 12;
      this.state.skill = job.skill || this.state.defaultSkill || '';
      this.state.links = Array.isArray(job.links) ? job.links.map((l) => ({ ...l })) : [];
      this.state.materials = Array.isArray(job.materials) ? job.materials.map((m) => ({ ...m })) : [];
      this.state.theme = Array.isArray(job.theme) && job.theme.length ? job.theme.slice() : null;
      this.state.illustration = !!job.illustration;
      if (job.brand) this.state.brand = { ...job.brand };
      this.state.currentJob = null;
      this.state.currentJobId = null;
      this.renderAll();
      this.toast(t('deck.msg.duplicated'), 'success');
    },

    _startTicker() {
      if (this._ticker) return;
      this._ticker = setInterval(() => {
        const job = this.state.currentJob;
        if (!job || !this.container) {
          this._stopTicker();
          return;
        }
        const el = this.container.querySelector('[data-deck-elapsed]');
        if (el) el.textContent = t('deck.work.elapsed', { t: window.DeckWorkbench.elapsed(job) });
        if (!window.DeckWorkbench.isActive(job)) this._stopTicker();
      }, 1000);
    },

    _stopTicker() {
      if (!this._ticker) return;
      clearInterval(this._ticker);
      this._ticker = null;
    },

    async switchTemplate(id) {
      if (!id || window.DeckWorkbench.isActive(this.state.currentJob)) return;
      const r = await window.DeckApi.getTemplate(id);
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      this.state.template = r.template;
      this.state.theme = null;
      this.state.themeOptions = [];
      this.state.themeMenuOpen = false;
      this.state.switchOpen = false;
      try { localStorage.setItem('memora-deck-last-template', id); } catch (_) { /* ignore */ }
      this.renderAll();
    },

    async importTemplate() {
      const r = await window.DeckApi.importTemplate();
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      if (r.canceled) return;
      if (r.job) this._upsertJob(r.job);
      this.toast(t('deck.msg.uploadStarted'), 'success');
      this.screen = 'library';
      this.renderAll();
    },

    async reanalyze(id) {
      const r = await window.DeckApi.reanalyzeTemplate(id);
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      if (r.job) this._upsertJob(r.job);
      this.toast(t('deck.msg.uploadStarted'), 'success');
      this.screen = 'library';
      this.renderAll();
    },

    async deleteTemplate(id) {
      if (!window.confirm(t('deck.msg.confirmDelete'))) return;
      const r = await window.DeckApi.deleteTemplate(id);
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      await this.refresh();
      this.toast(t('deck.msg.deleted'), 'success');
      this.goLibrary();
    },

    async addMaterials() {
      if (window.DeckWorkbench.isActive(this.state.currentJob)) return;
      const r = await window.DeckApi.pickMaterials();
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      if (r.canceled) return;
      const existing = new Set((this.state.materials || []).map((m) => m.path));
      for (const f of (r.files || [])) {
        if (!existing.has(f.path)) this.state.materials.push(f);
      }
      this._renderBody();
    },

    removeMaterial(index) {
      this.state.materials.splice(index, 1);
      this._renderBody();
    },

    async generate(outlineFirst) {
      return window.DeckActions.generate(this, outlineFirst);
    },

    async regenerate(pages, note) {
      return window.DeckActions.regenerate(this, pages, note);
    },

    async openInDoubao(id) {
      return window.DeckActions.openInDoubao(this, id);
    },

    async importTemplatePath(file) {
      return window.DeckActions.importTemplatePath(this, file);
    },

    async cancel(id) {
      const r = await window.DeckApi.cancelJob(id);
      if (!r || !r.ok) {
        this.toast(this._err(r && r.error), 'error');
        return;
      }
      this.toast(t('deck.msg.canceled'), 'success');
    },

    async openJob(id) {
      const job = this.state.jobs.find((j) => j.id === id) || this.state.currentJob;
      if (!job) return;
      if (job.type === 'analyze') {
        this.screen = 'library';
        this.renderAll();
        return;
      }
      const templateId = job.templateId || (this.state.template && this.state.template.id);
      if (!templateId) return;
      this.openWorkbench(templateId, id);
    },

    _applyJob(job) {
      if (!job || !job.id) return;
      this.state.currentJob = job;
      this.state.currentJobId = job.id;
      this._upsertJob(job);
    },

    _refreshResult() {
      const result = this.container.querySelector('#deckResultBody');
      if (!result || !this.state.currentJob) return;
      result.innerHTML = (window.DeckVersion ? window.DeckVersion.render(this.state) : '') + window.DeckWorkbench.resultStep(this.state.currentJob, this.state);
    },

    _upsertJob(job) {
      if (!job || !job.id) return;
      const list = this.state.jobs || [];
      const idx = list.findIndex((j) => j.id === job.id);
      if (idx >= 0) list[idx] = { ...list[idx], ...job };
      else list.unshift(job);
      this.state.jobs = list.slice(0, 30);
      if (this.state.currentJobId === job.id) this.state.currentJob = { ...(this.state.currentJob || {}), ...job };
    },

    _onJobProgress(job) {
      if (!job || !job.id) return;
      const prevStatus = this.state.currentJob && this.state.currentJob.id === job.id
        ? this.state.currentJob.status : '';
      if (window.DeckWorkbench.isActive(job)) this._notified.delete(job.id);
      this._upsertJob(job);

      if (this.screen === 'library') {
        const active = this.container.querySelector('#deckActiveJob');
        if (active) active.innerHTML = window.DeckLibrary.renderActiveJob(this.state.jobs);
      }
      if (this.screen === 'workbench' && this.state.currentJobId === job.id) {
        const card = this.container.querySelector('#deckRunCard');
        if (card) card.innerHTML = window.DeckWorkbench.runCard(job, this.state);
        this._refreshResult();
        if (window.DeckWorkbench.isActive(job)) this._startTicker();
        else this._stopTicker();
        if (prevStatus !== job.status) this._renderTopbar();
      }

      if (!this._notified.has(job.id) && (job.status === 'done' || job.status === 'failed' || job.status === 'interrupted')) {
        this._notified.add(job.id);
        if (job.status === 'done') {
          const key = job.type === 'analyze' ? 'deck.msg.analyzeDone' : (job.type === 'outline' ? 'deck.msg.outlineDone' : 'deck.msg.genDone');
          this.toast(t(key), 'success');
          if (job.type === 'analyze') this.refresh();
        } else if (job.status === 'failed') {
          this.toast(this._err(job.error && job.error.code), 'error');
        }
      }
    },

    _err(code) {
      if (!code) return t('deck.err.FAILED');
      const key = 'deck.err.' + code;
      const msg = t(key);
      return msg === key ? String(code) : msg;
    },

    toast(message, type) {
      try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
    }
  };

  window.DeckView = DeckView;

  if (window.ModuleRegistry) {
    window.ModuleRegistry.register('deckView', DeckView, { order: 119 });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.ModuleRegistry.init('deckView'));
    } else {
      window.ModuleRegistry.init('deckView');
    }
  }
})();
