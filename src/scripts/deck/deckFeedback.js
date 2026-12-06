/**
 * DeckCraft 结果反馈
 *
 * 支持「只提交反馈」与「提交反馈并重新生成」；默认携带本次使用的技能名，
 * 可选是否把生成的 PPTX 一并交给豆包学习。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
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

  function stars(value) {
    let html = '';
    for (let i = 1; i <= 5; i += 1) {
      html += '<button type="button" class="deck-star' + (i <= value ? ' is-on' : '') +
        '" data-deck-star="' + i + '" aria-label="' + i + '">★</button>';
    }
    return html;
  }

  function render(job, state) {
    if (!job) return '';
    const learning = job.learning;
    const showFeedback = job.status === 'done' &&
      (!learning || ['unified', 'failed', 'stopped'].includes(learning.status));
    const learnHtml = window.DeckLearn ? window.DeckLearn.render(job) : '';
    if (!showFeedback && !learnHtml) return '';
    if (!showFeedback) return learnHtml;
    const saved = job.feedback || null;
    const rating = Number(state.feedbackRating) || (saved && Number(saved.rating)) || 0;
    const text = state.feedbackText !== undefined && state.feedbackText !== null && state.feedbackText !== ''
      ? state.feedbackText
      : ((saved && saved.text) || '');
    const include = !!state.feedbackIncludeDeck;
    const skillNote = job.skill
      ? t('deck.feedback.skillNote', { name: `/${job.skill}` })
      : t('deck.feedback.skillNone');
    return (
      '<div class="deck-feedback">' +
        '<div class="deck-feedback-head">' +
          '<span class="deck-feedback-title">' + esc(t('deck.feedback.title')) + '</span>' +
          (saved ? '<span class="deck-feedback-saved">' + esc(t('deck.feedback.saved')) + '</span>' : '') +
        '</div>' +
        '<div class="deck-feedback-stars">' + stars(rating) + '</div>' +
        '<textarea class="deck-textarea deck-feedback-text" data-deck-field="feedback" rows="3" placeholder="' +
          esc(t('deck.feedback.ph')) + '">' + esc(text) + '</textarea>' +
        '<label class="deck-feedback-check">' +
          '<input type="checkbox" data-deck-field="feedbackIncludeDeck"' + (include ? ' checked' : '') + '>' +
          '<span>' + esc(t('deck.feedback.includeDeck')) + '</span>' +
        '</label>' +
        '<div class="deck-feedback-skill">' + esc(skillNote) + '</div>' +
        '<div class="deck-feedback-actions">' +
          '<button type="button" class="deck-btn ghost" data-deck-save-feedback="' + esc(job.id) + '">' +
            esc(t('deck.feedback.only')) + '</button>' +
          '<button type="button" class="deck-btn primary" data-deck-save-feedback-regen="' + esc(job.id) + '">' +
            esc(t('deck.feedback.regen')) + '</button>' +
        '</div>' +
      '</div>' +
      learnHtml
    );
  }

  async function submit(regenerate) {
    const state = getStateRef && getStateRef();
    const job = state && state.currentJob;
    if (!job) return;
    const text = String(state.feedbackText || '').trim();
    const rating = Number(state.feedbackRating) || 0;
    if (!text && !rating) {
      toast(t('deck.msg.feedbackEmpty'), 'error');
      return;
    }
    const r = await window.DeckApi.saveFeedback(job.id, text, rating, !!state.feedbackIncludeDeck);
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      return;
    }
    state.feedbackText = '';
    state.feedbackRating = (r.feedback && Number(r.feedback.rating)) || 0;
    state.feedbackIncludeDeck = false;
    if (r.job) {
      state.currentJob = r.job;
      if (ctxRef && ctxRef.applyJob) ctxRef.applyJob(r.job);
    }
    toast(regenerate ? t('deck.msg.feedbackRegen') : t('deck.msg.feedbackSaved'), 'success');
    if (regenerate && ctxRef && ctxRef.regenerate) {
      await ctxRef.regenerate();
      return;
    }
    if (ctxRef && ctxRef.rerenderResult) ctxRef.rerenderResult();
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (window.DeckLearn) window.DeckLearn.bind(container, getState, ctxRef);
    if (bound) return;
    bound = true;

    container.addEventListener('input', (e) => {
      const state = getStateRef && getStateRef();
      if (!state) return;
      const field = e.target.closest('[data-deck-field="feedback"],[data-deck-field="feedbackIncludeDeck"]');
      if (!field) return;
      if (field.getAttribute('data-deck-field') === 'feedback') state.feedbackText = field.value;
    });

    container.addEventListener('change', (e) => {
      const box = e.target.closest('[data-deck-field="feedbackIncludeDeck"]');
      if (!box || !getStateRef) return;
      getStateRef().feedbackIncludeDeck = !!box.checked;
    });

    container.addEventListener('click', (e) => {
      const star = e.target.closest('[data-deck-star]');
      if (star) {
        const state = getStateRef && getStateRef();
        if (!state) return;
        const value = Number(star.getAttribute('data-deck-star')) || 0;
        state.feedbackRating = value;
        const group = star.closest('.deck-feedback-stars');
        if (group) {
          [...group.querySelectorAll('[data-deck-star]')].forEach((b, i) => {
            b.classList.toggle('is-on', i < value);
          });
        }
        return;
      }
      if (e.target.closest('[data-deck-save-feedback-regen]')) {
        submit(true);
        return;
      }
      if (e.target.closest('[data-deck-save-feedback]')) submit(false);
    });
  }

  window.DeckFeedback = { render, bind };
})();
