// ============================================================
// engineeringApi.js — window.electronAPI.engineering 统一解包
// 所有方法返回 data；失败抛出带 code 的 Error。禁止记录密钥值。
// ============================================================
(function () {
  'use strict';

  function root() {
    var e = typeof window !== 'undefined' && window.electronAPI && window.electronAPI.engineering;
    if (!e) {
      var err = new Error('ENGINEERING_API_MISSING');
      err.code = 'API_MISSING';
      throw err;
    }
    return e;
  }

  async function call(group, method, payload) {
    var g = root()[group];
    if (!g || typeof g[method] !== 'function') {
      var err = new Error('ENGINEERING_API_' + group + '_' + method);
      err.code = 'API_MISSING';
      throw err;
    }
    var res = await g[method](payload);
    if (!res || res.ok === false) {
      var e = new Error((res && res.error) || 'ERROR');
      e.code = res && res.error ? res.error : 'ERROR';
      throw e;
    }
    return res.data;
  }

  window.EngineeringApi = {
    projects: {
      list: function () { return call('projects', 'list'); },
      add: function (payload) { return call('projects', 'add', payload); },
      remove: function (payload) { return call('projects', 'remove', payload); },
      clear: function () { return call('projects', 'clear'); },
      pickFolder: function () { return call('projects', 'pickFolder'); },
      scan: function (payload) { return call('projects', 'scan', payload); },
      scanEnv: function () { return call('projects', 'scanEnv'); },
      resolve: function (payload) { return call('projects', 'resolve', payload); },
      update: function (payload) { return call('projects', 'update', payload); }
    },
    releases: {
      list: function (payload) { return call('releases', 'list', payload); },
      get: function (payload) { return call('releases', 'get', payload); },
      save: function (payload) { return call('releases', 'save', payload); }
    },
    docs: {
      list: function (payload) { return call('docs', 'list', payload); },
      import: function (payload) { return call('docs', 'import', payload); },
      read: function (payload) { return call('docs', 'read', payload); },
      open: function (payload) { return call('docs', 'open', payload); },
      reveal: function (payload) { return call('docs', 'reveal', payload); },
      remove: function (payload) { return call('docs', 'remove', payload); }
    },
    secrets: {
      status: function () { return call('secrets', 'status'); },
      setup: function (payload) { return call('secrets', 'setup', payload); },
      unlock: function (payload) { return call('secrets', 'unlock', payload); },
      touchid: function () { return call('secrets', 'touchid'); },
      lock: function () { return call('secrets', 'lock'); },
      list: function (payload) { return call('secrets', 'list', payload); },
      get: function (payload) { return call('secrets', 'get', payload); },
      save: function (payload) { return call('secrets', 'save', payload); },
      overview: function () { return call('secrets', 'overview'); },
      update: function (payload) { return call('secrets', 'update', payload); },
      import: function (payload) { return call('secrets', 'import', payload); },
      remove: function (payload) { return call('secrets', 'remove', payload); },
      exportJson: function (payload) { return call('secrets', 'exportJson', payload); },
      audit: function (payload) { return call('secrets', 'audit', payload); }
    },
    passwords: {
      list: function () { return call('passwords', 'list'); },
      preview: function (payload) { return call('passwords', 'preview', payload); },
      import: function (payload) { return call('passwords', 'import', payload); },
      remove: function (payload) { return call('passwords', 'remove', payload); },
      pickCsv: function () { return call('passwords', 'pickCsv'); },
      exportCsv: function () { return call('passwords', 'exportCsv'); },
      audit: function (payload) { return call('passwords', 'audit', payload); }
    },
    audit: {
      list: function (payload) { return call('audit', 'list', payload); }
    }
  };
})();
