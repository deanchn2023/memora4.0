/**
 * DeckCraft 渲染层 API 封装与通用工具
 */
(function () {
  'use strict';

  function api() {
    return (window.electronAPI && window.electronAPI.deck) || null;
  }

  async function invoke(fn, ...args) {
    const d = api();
    if (!d || typeof d[fn] !== 'function') return { ok: false, error: 'NO_API' };
    try {
      return await d[fn](...args);
    } catch (e) {
      return { ok: false, error: 'IPC_FAILED', message: e && e.message };
    }
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function timeAgo(ts) {
    const t = window.DeckI18n ? window.DeckI18n.t : (k) => k;
    const diff = Math.max(0, Date.now() - (Number(ts) || 0));
    const min = Math.floor(diff / 60000);
    if (min < 1) return t('deck.time.justNow');
    if (min < 60) return t('deck.time.minutes', { n: min });
    const hours = Math.floor(min / 60);
    if (hours < 24) return t('deck.time.hours', { n: hours });
    return t('deck.time.days', { n: Math.floor(hours / 24) });
  }

  function statusLabel(status) {
    const t = window.DeckI18n ? window.DeckI18n.t : (k) => k;
    const map = {
      queued: 'deck.work.queued',
      running: 'deck.work.running',
      done: 'deck.work.done',
      failed: 'deck.work.failed',
      canceled: 'deck.work.canceled',
      interrupted: 'deck.work.interrupted'
    };
    return t(map[status] || 'deck.work.ready');
  }

  window.DeckUtil = { esc, fmtSize, timeAgo, statusLabel };

  window.DeckApi = {
    status: () => invoke('status'),
    listTemplates: () => invoke('listTemplates'),
    getTemplate: (id) => invoke('getTemplate', id),
    updateTemplate: (payload) => invoke('updateTemplate', payload),
    adaptQuery: (query, templateId) => invoke('adaptQuery', query, templateId),
    importTemplate: (learnTargets) => invoke('importTemplate', learnTargets || []),
    importTemplatePath: (path, learnTargets) => invoke('importTemplatePath', path, learnTargets || []),
    deleteTemplate: (id) => invoke('deleteTemplate', id),
    reanalyzeTemplate: (id, learnTargets) => invoke('reanalyzeTemplate', id, learnTargets || []),
    pickMaterials: () => invoke('pickMaterials'),
    addMaterials: (paths) => invoke('addMaterials', paths),
    listSkills: (refresh) => invoke('listSkills', !!refresh),
    saveFeedback: (jobId, text, rating, includeDeck) => invoke('saveFeedback', jobId, text, rating, !!includeDeck),
    pickLearningTarget: () => invoke('pickLearningTarget'),
    startLearning: (payload) => invoke('startLearning', payload || {}),
    continueLearning: (payload) => invoke('continueLearning', payload || {}),
    stopLearning: (jobId) => invoke('stopLearning', jobId),
    openLearningLog: (jobId) => invoke('openLearningLog', jobId),
    setFinalVersion: (id) => invoke('setFinalVersion', id),
    generate: (payload) => invoke('generate', payload),
    createOutline: (payload) => invoke('createOutline', payload),
    confirmOutline: (id, outline, illustration) => invoke('confirmOutline', id, outline, illustration),
    optimizeQuery: (query, templateId, illustration) => invoke('optimizeQuery', query, templateId, illustration),
    suggestThemes: (payload) => invoke('suggestThemes', payload),
    listJobs: (params) => invoke('listJobs', params),
    getJob: (id) => invoke('getJob', id),
    cancelJob: (id) => invoke('cancelJob', id),
    openOutput: (id, reveal, version) => invoke('openOutput', id, reveal, version),
    openInDoubao: (id) => invoke('openInDoubao', id),
    regeneratePages: (payload) => invoke('regeneratePages', payload),
    listSnippets: () => invoke('listSnippets'),
    seedSnippets: (entries) => invoke('seedSnippets', entries),
    saveSnippet: (payload) => invoke('saveSnippet', payload),
    deleteSnippet: (id) => invoke('deleteSnippet', id),
    getBrand: () => invoke('getBrand'),
    saveBrand: (payload) => invoke('saveBrand', payload),
    templatePreview: (id, index) => invoke('templatePreview', id, index || 0),
    openTemplateDir: (id) => invoke('openTemplateDir', id),
    onJobProgress: (cb) => {
      const d = api();
      if (!d || typeof d.onJobProgress !== 'function') return () => {};
      return d.onJobProgress(cb);
    }
  };
})();
