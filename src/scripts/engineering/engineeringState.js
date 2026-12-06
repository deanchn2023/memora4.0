// ============================================================
// engineeringState.js — 研发库渲染层状态（工程 / 标签 / 数据缓存）
// ============================================================
(function () {
  'use strict';

  var KEY = 'memora_rdv_project';

  var S = {
    projects: [],
    projectId: null,
    globalSecrets: false,
    globalPasswords: false,
    top: 'project',
    sub: 'overview',
    releases: [],
    docs: [],
    secretsStatus: null,
    secretList: [],
    audit: [],
    filters: { releaseStatus: 'all', docType: 'all' },
    _subs: [],

    load: function () {
      try { this.projectId = localStorage.getItem(KEY) || null; } catch (e) { this.projectId = null; }
    },

    persist: function () {
      try {
        if (this.projectId) localStorage.setItem(KEY, this.projectId);
      } catch (e) { /* ignore */ }
    },

    project: function () {
      if (!this.projectId) return null;
      for (var i = 0; i < this.projects.length; i++) {
        if (this.projects[i].id === this.projectId) return this.projects[i];
      }
      return null;
    },

    setProjects: function (list) {
      this.projects = Array.isArray(list) ? list : [];
      var exists = false;
      for (var i = 0; i < this.projects.length; i++) {
        if (this.projects[i].id === this.projectId) { exists = true; break; }
      }
      if (!exists) {
        this.projectId = this.projects.length ? this.projects[0].id : null;
        this.persist();
      }
    },

    setActive: function (id) {
      this.projectId = id;
      this.globalSecrets = false;
      this.globalPasswords = false;
      this.top = 'project';
      this.sub = 'overview';
      this.persist();
    },

    clearData: function () {
      this.releases = [];
      this.docs = [];
      this.secretsStatus = null;
      this.secretList = [];
      this.audit = [];
    },

    subscribe: function (fn) { if (typeof fn === 'function') this._subs.push(fn); },

    notify: function () {
      this._subs.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
    }
  };

  window.EngineeringState = S;
})();
