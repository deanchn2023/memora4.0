/* 轻量状态层：一级/二级标签、筛选、向导、抽屉、滚动记忆 */
(function () {
  'use strict';

  const state = {
    primaryTab: 'engineering',
    subTab: 'overview',
    projectId: 'prj_memora',
    projectQuery: '',
    releaseFilter: 'all',
    docsFilter: 'all',
    vaultUnlocked: false,
    vaultError: '',
    revealConfirm: '',
    scrollMem: {},
    wizard: null,
    drawer: null,
    revealed: {},
    busy: ''
  };

  const listeners = [];

  function get() { return state; }

  function set(patch, silent) {
    Object.assign(state, patch || {});
    if (!silent) listeners.forEach((fn) => fn(state));
  }

  function subscribe(fn) { listeners.push(fn); }

  function project() {
    return window.Mock.projects.find((p) => p.id === state.projectId) || window.Mock.projects[0];
  }

  function releases() {
    const list = window.Mock.releases.filter((r) => r.projectId === state.projectId);
    if (state.releaseFilter === 'all') return list;
    return list.filter((r) => r.env === state.releaseFilter || r.status === state.releaseFilter);
  }

  function docs() {
    const list = window.Mock.docs.filter((d) => d.projectId === state.projectId);
    if (state.docsFilter === 'all') return list;
    return list.filter((d) => d.type === state.docsFilter);
  }

  function resetWizard() {
    state.wizard = null;
    state.revealed = {};
  }

  window.EngineeringState = { get, set, subscribe, project, releases, docs, resetWizard };
})();
