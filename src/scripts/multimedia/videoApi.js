/**
 * 视频 IPC 渲染层封装
 * 所有调用统一返回 { ok, ... }；桥接缺失或调用异常时返回错误对象，不抛出。
 */
(function () {
  'use strict';

  function bridge() {
    return (window.electronAPI && window.electronAPI.video) || null;
  }

  function tr(key, fallback) {
    try {
      const value = window.VideoI18n?.t?.(key);
      return value && value !== key ? value : fallback;
    } catch (_) { return fallback; }
  }

  function fail(code, message) {
    return { ok: false, error: { code, message } };
  }

  function noBridge() {
    return fail('NO_BRIDGE', tr('video.err.NO_BRIDGE', '桌面桥接不可用，请重启应用'));
  }

  async function invoke(name, args) {
    const api = bridge();
    if (!api || typeof api[name] !== 'function') return noBridge();
    try {
      const res = await api[name].apply(api, args);
      if (res && typeof res === 'object') return res;
      return fail('IPC_FAILED', tr('video.err.FAILED', '操作失败，请重试'));
    } catch (e) {
      return fail('IPC_FAILED', tr('video.err.FAILED', '操作失败，请重试'));
    }
  }

  function isAvailable() {
    const api = bridge();
    return !!(api && typeof api.listProjects === 'function');
  }

  function onJobProgress(cb) {
    if (typeof cb !== 'function') return function () {};
    const api = bridge();
    if (!api || typeof api.onJobProgress !== 'function') return function () {};
    try {
      const off = api.onJobProgress(cb);
      return typeof off === 'function' ? off : function () {};
    } catch (_) {
      return function () {};
    }
  }

  window.VideoApi = {
    status: () => invoke('status', []),
    listProjects: (params) => invoke('listProjects', [params || {}]),
    getProject: (id) => invoke('getProject', [id]),
    createProject: (title) => invoke('createProject', [title]),
    updateProject: (id, patch) => invoke('updateProject', [id, patch || {}]),
    deleteProject: (id) => invoke('deleteProject', [id]),
    pickCode: (mode) => invoke('pickCode', [mode === 'files' ? 'files' : 'dir']),
    scanCode: (paths) => invoke('scanCode', [Array.isArray(paths) ? paths : []]),
    pickMaterials: (id) => invoke('pickMaterials', [id]),
    pickRevisionDocs: () => invoke('pickRevisionDocs', []),
    addMaterialPaths: (id, paths) => invoke('addMaterialPaths', [id, Array.isArray(paths) ? paths : []]),
    parseMaterials: (id) => invoke('parseMaterials', [id]),
    generateConcepts: (id) => invoke('generateConcepts', [id]),
    generateRequirement: (id, payload) => invoke('generateRequirement', [id, payload]),
    generateSample: (id, conceptId) => invoke('generateSample', [id, conceptId]),
    confirmSample: (id) => invoke('confirmSample', [id]),
    generateStoryboard: (id) => invoke('generateStoryboard', [id]),
    regenerateScene: (id, sceneId, note) => invoke('regenerateScene', [id, sceneId, note || '']),
    confirmStoryboard: (id) => invoke('confirmStoryboard', [id]),
    startProduction: (id) => invoke('startProduction', [id]),
    stopTracking: (id) => invoke('stopTracking', [id]),
    resumeTracking: (id) => invoke('resumeTracking', [id]),
    retryCreate: (id, confirm) => invoke('retryCreate', [id, confirm === true]),
    replyRemote: (id, text) => invoke('replyRemote', [id, text == null ? '' : String(text)]),
    downloadOutput: (id, url) => invoke('downloadOutput', [id, url || '']),
    exportOutput: (id, version) => invoke('exportOutput', [id, version]),
    openOutput: (id, reveal) => invoke('openOutput', [id, reveal === true]),
    runQa: (id) => invoke('runQa', [id]),
    newVersion: (id, note) => invoke('newVersion', [id, note || '']),
    onJobProgress,
    isAvailable
  };
})();
