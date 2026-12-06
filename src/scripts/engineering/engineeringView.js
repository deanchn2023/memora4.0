// ============================================================
// engineeringView.js — 研发库模块壳：工程侧栏 + 四个一级标签路由
// 业务分别委托 overview / releaseView / docsView / secretsView 等模块。
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function initial(name) { return String(name || '?').trim().charAt(0).toUpperCase() || '?'; }

  var TOPS = ['project', 'secrets', 'releaseConfig', 'archive'];
  var SUBS = ['overview', 'release', 'docs', 'spec', 'tasks', 'code'];

  var EngineeringView = {
    name: 'engineeringView',
    root: null,
    mounted: false,
    _busy: false,
    _search: '',
    _resetScroll: false,
    _loadedOnce: false,
    async show() {
      this.root = document.getElementById('vaultView');
      if (!this.root) return;
      if (!this.mounted || !this.root.querySelector('.rdv-root')) this._mount();
      this.root.classList.remove('hidden');
      if (!this._loadedOnce) { var c0 = document.getElementById('rdvContent'); if (c0) c0.innerHTML = ui().loading(); this._loadedOnce = true; }
      await this.refresh();
    },
    _mount() {
      st().load();
      this.root.innerHTML =
        '<div class="rdv-root">' +
          '<aside class="rdv-side">' +
            '<div class="rdv-side-head">' +
              '<div class="rdv-brand"><span class="rdv-brand-name">' + ui().esc(t('rdv.title')) + '</span>' +
                '<span class="rdv-brand-sub">' + ui().esc(t('rdv.subtitle')) + '</span></div>' +
              '<button type="button" class="rdv-btn primary rdv-add-btn" data-act="add-project" title="' + ui().esc(t('rdv.addProject')) + '">＋</button>' +
            '</div>' +
            '<div class="rdv-search"><input type="search" id="rdvProjectSearch" placeholder="' + ui().esc(t('rdv.searchProject')) + '"></div>' +
            '<button type="button" class="rdv-global-sec" data-act="global-secrets">🔑 ' + ui().esc(t('rdv.sec.allTitle')) + '</button>' +
            '<button type="button" class="rdv-global-sec" data-act="global-passwords">🔐 ' + ui().esc(t('rdv.pwd.allTitle')) + '</button>' +
            '<div class="rdv-projects" id="rdvProjectList"></div>' +
            '<button type="button" class="rdv-btn danger rdv-clear-all" data-act="clear-projects">' + ui().esc(t('rdv.project.clearAll')) + '</button>' +
            '<div class="rdv-skill-card">' +
              '<span class="rdv-skill-dot"></span>' +
              '<div class="rdv-skill-text">' + ui().esc(t('rdv.skill.card')) + '</div>' +
              '<button type="button" class="rdv-link" data-act="skill-help">' + ui().esc(t('rdv.skill.btn')) + '</button>' +
            '</div>' +
          '</aside>' +
          '<main class="rdv-main">' +
            '<header class="rdv-head" id="rdvHead"></header>' +
            '<nav class="rdv-top-tabs" id="rdvTopTabs"></nav>' +
            '<div class="rdv-content" id="rdvContent"></div>' +
          '</main>' +
        '</div>';
      this.mounted = true;
      this._bind();
    },
    _bind() {
      var self = this;
      this.root.addEventListener('click', function (e) {
        var b = e.target.closest('[data-act]');
        if (!b || !self.root.contains(b)) return;
        var act = b.dataset.act;
        if (act === 'add-project') self.openProjectModal();
        else if (act === 'skill-help') self.openSkillHelp();
        else if (act === 'select-project') self.selectProject(b.dataset.id);
        else if (act === 'global-secrets') self.openGlobalSecrets();
        else if (act === 'global-passwords') self.openGlobalPasswords();
        else if (act === 'top') self.switchTop(b.dataset.top);
        else if (act === 'sub') self.switchSub(b.dataset.sub);
        else if (act === 'toggle-lock') self.toggleLock();
        else if (act === 'delete-project') self.deleteProject();
        else if (act === 'rescan-project') self.rescanProject();
        else if (act === 'clear-projects') self.clearProjects();
        else if (act === 'record-release') {
          if (st().project() && window.ReleaseForm) window.ReleaseForm.open({ mode: 'create' });
        }
      });
      var search = document.getElementById('rdvProjectSearch');
      if (search) {
        search.addEventListener('input', function () {
          self._search = this.value;
          self._renderSidebar();
        });
      }
      if (window.i18n && typeof window.i18n.onChange === 'function') {
        window.i18n.onChange(function () {
          if (!self.mounted) return;
          var s = document.getElementById('rdvProjectSearch');
          if (s) s.placeholder = t('rdv.searchProject');
          var card = self.root.querySelector('.rdv-skill-text');
          if (card) card.textContent = t('rdv.skill.card');
          self._renderAll();
        });
      }
    },
    async refresh() {
      this._busy = true;
      try {
        var list = await api().projects.list();
        st().setProjects((Array.isArray(list) ? list : []).filter(function (p) { return p && !p.archived; }));
        var p = st().project();
        if (!p) {
          st().clearData();
        } else if (!st().globalSecrets && !st().globalPasswords) {
          var safe = function (promise, fallback) { return promise.catch(function () { return fallback; }); };
          var res = await Promise.all([
            safe(api().releases.list({ projectId: p.id }), []),
            safe(api().docs.list({ projectId: p.id }), []),
            safe(api().secrets.status(), null)
          ]);
          st().releases = res[0] || [];
          st().docs = res[1] || [];
          st().secretsStatus = res[2];
          if (st().secretsStatus && st().secretsStatus.unlocked) {
            var extra = await Promise.all([
              safe(api().secrets.list({ projectId: p.id }), []),
              safe(api().audit.list({ limit: 20 }), [])
            ]);
            st().secretList = extra[0] || [];
            st().audit = extra[1] || [];
          } else {
            st().secretList = [];
            st().audit = [];
          }
        }
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
      this._busy = false;
      this._renderAll();
    },
    selectProject(id) {
      if (!id) return;
      st().setActive(id);
      this._resetScroll = true;
      this._renderSidebar();
      this._renderHead();
      this._renderTabs();
      var content = document.getElementById('rdvContent'); if (content) content.innerHTML = ui().loading();
      this.refresh();
    },
    openGlobalSecrets() {
      st().globalSecrets = true;
      st().globalPasswords = false;
      this._resetScroll = true;
      this._renderSidebar();
      this._renderHead();
      this._renderTabs();
      this._renderContent();
    },
    openGlobalPasswords() {
      st().globalSecrets = false;
      st().globalPasswords = true;
      this._resetScroll = true;
      this._renderSidebar();
      this._renderHead();
      this._renderTabs();
      this._renderContent();
    },
    switchTop(top) {
      if (TOPS.indexOf(top) < 0 || st().top === top) return;
      st().top = top;
      this._renderTabs();
      this._renderContent();
    },
    switchSub(sub) {
      if (SUBS.indexOf(sub) < 0 || st().sub === sub) return;
      st().sub = sub;
      this._renderContent();
    },
    async toggleLock() {
      var status = st().secretsStatus || {};
      if (!status.unlocked) {
        this.switchTop('secrets');
        return;
      }
      try {
        await api().secrets.lock();
        ui().toast(t('rdv.lockedToast'));
        await this.refresh();
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
    },
    async deleteProject() {
      var p = st().project();
      if (!p) return;
      var ok = await ui().confirm(t('rdv.action.deleteProject'), t('rdv.project.deleteConfirm', { name: p.name }));
      if (!ok) return;
      try {
        await api().projects.remove({ id: p.id });
        ui().toast(t('rdv.project.deleted'));
        await this.refresh();
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
    },
    async rescanProject() {
      var p = st().project();
      if (!p || !p.rootPath || this._busy) return;
      ui().toast(t('rdv.project.rescanning'));
      try {
        var res = await api().projects.scan({
          rootPath: p.rootPath,
          name: p.name,
          mode: 'single',
          importEnv: true,
          source: 'manual',
        });
        ui().toast(t('rdv.project.scanDone', {
          name: (res.project && res.project.name) || p.name,
          docs: (res.docs && res.docs.imported) || 0,
          files: (res.code && res.code.files) || 0,
          envs: (res.env && res.env.profiles && res.env.profiles.length) || 0,
        }));
        if (res.env && res.env.locked) ui().toast(t('rdv.project.scanLocked', { n: res.env.skippedFiles }), 'error');
        if (res.env && res.env.failed) ui().toast(t('rdv.project.scanEnvFailed', { n: res.env.failed }), 'error');
        await this.refresh();
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
    },
    async clearProjects() {
      if (this._busy) return;
      var total = st().projects.length;
      if (!total) { ui().toast(t('rdv.project.clearEmpty')); return; }
      var ok = await ui().confirm(t('rdv.project.clearAll'), t('rdv.project.clearConfirm', { n: total }));
      if (!ok) return;
      try {
        await api().projects.clear();
        st().projectId = null;
        st().clearData();
        ui().toast(t('rdv.project.cleared'));
        await this.refresh();
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
    },
    _renderAll() {
      this._renderSidebar();
      this._renderHead();
      this._renderTabs();
      this._renderContent();
    },
    _renderSidebar() {
      var list = document.getElementById('rdvProjectList');
      if (!list) return;
      var globalBtn = this.root.querySelector('[data-act="global-secrets"]');
      if (globalBtn) globalBtn.classList.toggle('active', !!st().globalSecrets);
      var pwdBtn = this.root.querySelector('[data-act="global-passwords"]');
      if (pwdBtn) pwdBtn.classList.toggle('active', !!st().globalPasswords);
      var q = (this._search || '').toLowerCase();
      var projects = st().projects.filter(function (p) {
        if (!q) return true;
        return String(p.name || '').toLowerCase().indexOf(q) >= 0 || String(p.rootPath || '').toLowerCase().indexOf(q) >= 0;
      });
      if (!projects.length) {
        list.innerHTML = '<div class="rdv-side-empty">' + ui().esc(t('rdv.emptyProjects')) + '</div>';
        return;
      }
      var status = st().secretsStatus || {};
      list.innerHTML = projects.map(function (p) {
        var active = p.id === st().projectId && !st().globalSecrets && !st().globalPasswords ? ' active' : '';
        var lock = !status.unlocked ? '🔒' : '';
        return '<button type="button" class="rdv-project' + active + '" data-act="select-project" data-id="' + ui().esc(p.id) + '">' +
          '<span class="rdv-pavatar">' + ui().esc(initial(p.name)) + '</span>' +
          '<span class="rdv-pinfo"><span class="rdv-pname">' + ui().esc(p.name || '') + '</span>' +
            '<span class="rdv-ppath">' + ui().esc(p.rootPath || '') + '</span></span>' +
          '<span class="rdv-plock">' + lock + '</span>' +
        '</button>';
      }).join('');
    },
    _renderHead() {
      var head = document.getElementById('rdvHead');
      if (!head) return;
      if (st().globalPasswords) {
        head.innerHTML = '<div class="rdv-head-main">' +
            '<div class="rdv-avatar">🔐</div>' +
            '<div class="rdv-head-info"><div class="rdv-head-name">' + ui().esc(t('rdv.pwd.allTitle')) + '</div>' +
              '<div class="rdv-head-meta"><span>' + ui().esc(t('rdv.pwd.allDesc')) + '</span></div></div>' +
          '</div>';
        return;
      }
      if (st().globalSecrets) {
        head.innerHTML = '<div class="rdv-head-main">' +
            '<div class="rdv-avatar">🔑</div>' +
            '<div class="rdv-head-info"><div class="rdv-head-name">' + ui().esc(t('rdv.sec.allTitle')) + '</div>' +
              '<div class="rdv-head-meta"><span>' + ui().esc(t('rdv.sec.allDesc')) + '</span></div></div>' +
          '</div>';
        return;
      }
      var p = st().project();
      if (!p) { head.innerHTML = ''; return; }
      var status = st().secretsStatus || {};
      var lockText = !status.initialized ? t('rdv.badge.uninit') : (status.unlocked ? t('rdv.badge.unlocked') : t('rdv.badge.locked'));
      var lockTone = !status.initialized ? 'warn' : (status.unlocked ? 'ok' : 'lock');
      head.innerHTML =
        '<div class="rdv-head-main">' +
          '<div class="rdv-avatar">' + ui().esc(initial(p.name)) + '</div>' +
          '<div class="rdv-head-info">' +
            '<div class="rdv-head-name">' + ui().esc(p.name || '') + ui().badge(lockText, lockTone) + '</div>' +
            '<div class="rdv-head-meta">' +
              '<span>' + ui().esc(p.rootPath || '—') + '</span>' +
              '<span>Git · ' + ui().esc(p.gitRemote || '—') + '</span>' +
              '<span>' + ui().esc(t('rdv.head.releases')) + ' ' + st().releases.length + '</span>' +
              '<span>' + ui().esc(t('rdv.head.skill')) + ' · ' + ui().esc(t('rdv.head.skillOn')) + '</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="rdv-head-actions">' +
          '<button type="button" class="rdv-btn" data-act="rescan-project">' + ui().esc(t('rdv.action.rescan')) + '</button>' +
          '<button type="button" class="rdv-btn danger" data-act="delete-project">' + ui().esc(t('rdv.action.deleteProject')) + '</button>' +
          '<button type="button" class="rdv-btn" data-act="toggle-lock">' + ui().esc(status.unlocked ? t('rdv.action.lock') : t('rdv.action.unlock')) + '</button>' +
          '<button type="button" class="rdv-btn primary" data-act="record-release">' + ui().esc(t('rdv.action.recordRelease')) + '</button>' +
        '</div>';
    },
    _renderTabs() {
      var nav = document.getElementById('rdvTopTabs');
      if (!nav) return;
      if (st().globalSecrets || st().globalPasswords || !st().project()) { nav.innerHTML = ''; nav.style.display = 'none'; return; }
      nav.style.display = '';
      var labels = { project: 'rdv.tab.project', secrets: 'rdv.tab.secrets', releaseConfig: 'rdv.tab.releaseConfig', archive: 'rdv.tab.archive' };
      nav.innerHTML = TOPS.map(function (top) {
        return '<button type="button" class="rdv-top-tab' + (st().top === top ? ' active' : '') + '" data-act="top" data-top="' + top + '">' + ui().esc(t(labels[top])) + '</button>';
      }).join('');
    },
    _renderContent() {
      var el = document.getElementById('rdvContent');
      if (!el) return;
      var prev = el.scrollTop;
      var p = st().project();
      if (st().globalPasswords) {
        el.innerHTML = '<div id="rdvGlobalPasswords"></div>';
        var pwdHost = document.getElementById('rdvGlobalPasswords');
        if (pwdHost && window.GlobalPasswordsView) window.GlobalPasswordsView.render(pwdHost);
        el.scrollTop = this._resetScroll ? 0 : prev;
        this._resetScroll = false;
        return;
      }
      if (st().globalSecrets) {
        el.innerHTML = '<div id="rdvGlobalSecrets"></div>';
        var host = document.getElementById('rdvGlobalSecrets');
        if (host && window.GlobalSecretsView) window.GlobalSecretsView.render(host);
        el.scrollTop = this._resetScroll ? 0 : prev;
        this._resetScroll = false;
        return;
      }
      if (!p) {
        el.innerHTML = '<div class="rdv-hero"><div class="rdv-hero-icon">⌂</div><h3>' + ui().esc(t('rdv.emptyProjects')) + '</h3>' +
          '<p>' + ui().esc(t('rdv.emptyProjectsHint')) + '</p>' +
          '<button type="button" class="rdv-btn primary" data-act="add-project">' + ui().esc(t('rdv.addProject')) + '</button></div>';
        el.scrollTop = 0;
        return;
      }
      if (st().top === 'project') {
        var labels = { overview: 'rdv.sub.overview', release: 'rdv.sub.release', docs: 'rdv.sub.docs', spec: 'rdv.sub.spec', tasks: 'rdv.sub.tasks', code: 'rdv.sub.code' };
        el.innerHTML = '<div class="rdv-sub-tabs">' + SUBS.map(function (sub) {
          return '<button type="button" class="rdv-sub-tab' + (st().sub === sub ? ' active' : '') + '" data-act="sub" data-sub="' + sub + '">' + ui().esc(t(labels[sub])) + '</button>';
        }).join('') + '</div><div id="rdvSub"></div>';
        var sub = document.getElementById('rdvSub');
        var map = {
          overview: window.Overview, release: window.ReleaseView, docs: window.DocsView,
          spec: window.SpecTaskView, tasks: window.SpecTaskView, code: window.CodeSearchView
        };
        var mod = map[st().sub] || window.Overview;
        try { if (mod) mod.render(sub); } catch (e) { sub.innerHTML = ui().empty(ui().errorText(e)); }
      } else {
        var topMap = { secrets: window.SecretsView, releaseConfig: window.ReleaseConfigView, archive: window.ProjectArchiveView };
        var view = topMap[st().top];
        if (view) view.render(el); else el.innerHTML = '';
      }
      el.scrollTop = this._resetScroll ? 0 : prev;
      this._resetScroll = false;
    },
    openProjectModal() {
      if (window.EngineeringModals) window.EngineeringModals.openProjectModal(this);
    },
    openSkillHelp() {
      if (window.EngineeringModals) window.EngineeringModals.openSkillHelp();
    }
  };

  window.EngineeringView = EngineeringView;
})();
