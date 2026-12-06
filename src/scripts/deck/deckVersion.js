/**
 * DeckCraft 历史版本与最终版本
 */
(function () {
  'use strict';

  const { esc, timeAgo } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);
  let bound = false;
  let getStateRef = null;
  let ctxRef = null;

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function errText(code) {
    if (!code) return t('deck.err.FAILED');
    const key = 'deck.err.' + code;
    const text = t(key);
    return text === key ? String(code) : text;
  }

  function versionsOf(job) {
    if (!job || job.type !== 'generate') return [];
    return (Array.isArray(job.versions) ? job.versions : [])
      .filter((v) => v && v.rev)
      .slice()
      .sort((a, b) => a.rev - b.rev);
  }

  function render(state) {
    const job = state.currentJob;
    const list = versionsOf(job);
    if (list.length < 2) return '';
    return (
      '<div class="deck-versions">' +
        '<span class="deck-versions-label">' + esc(t('deck.version.label')) + '</span>' +
        '<div class="deck-versions-list">' +
          list.map((v) => (
            '<button type="button" class="deck-version' + (Number(job.rev) === Number(v.rev) ? ' is-current' : '') + '"' +
              ' data-deck-version="' + esc(String(v.rev)) + '" data-deck-version-job="' + esc(job.id) + '"' +
              (v.note ? ' title="' + esc(v.note) + '"' : '') + '>' +
              '<span>v' + esc(String(v.rev)) + '</span>' +
              '<em>' + esc(timeAgo(v.createdAt)) + '</em>' +
            '</button>'
          )).join('') +
        '</div>' +
      '</div>'
    );
  }

  function finalButton(job) {
    if (!job || job.status !== 'done') return '';
    if (job.isFinal) {
      return '<span class="deck-final-badge">' + esc(t('deck.version.final')) + '</span>';
    }
    return '<button type="button" class="deck-btn ghost" data-deck-set-final="' + esc(job.id) + '">' +
      esc(t('deck.version.setFinal')) + '</button>';
  }

  async function openOutput(id, reveal, version) {
    const r = await window.DeckApi.openOutput(id, reveal, version);
    if (!r || !r.ok) toast(errText(r && r.error), 'error');
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;
    container.addEventListener('click', async (e) => {
      const verBtn = e.target.closest('[data-deck-version]');
      if (verBtn) {
        openOutput(verBtn.getAttribute('data-deck-version-job'), false, 'v' + verBtn.getAttribute('data-deck-version'));
        return;
      }
      const btn = e.target.closest('[data-deck-set-final]');
      if (!btn) return;
      const id = btn.getAttribute('data-deck-set-final');
      const r = await window.DeckApi.setFinalVersion(id);
      if (!r || !r.ok) {
        toast(errText(r && r.error), 'error');
        return;
      }
      const state = getStateRef && getStateRef();
      if (state && r.job) {
        state.currentJob = { ...(state.currentJob || {}), ...r.job };
        state.jobs = (state.jobs || []).map((j) => (
          j.templateId === r.job.templateId ? { ...j, isFinal: j.id === r.job.id } : j
        ));
      }
      toast(t('deck.msg.finalSet'), 'success');
      if (ctxRef.rerender) ctxRef.rerender();
    });
  }

  window.DeckVersion = { render, finalButton, openOutput, bind, versionsOf };
})();
