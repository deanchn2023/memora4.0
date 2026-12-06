/**
 * DeckCraft 大纲编辑与确认
 *
 * 大纲生成完成后先展示可编辑页列表；用户确认后再按大纲生成 PPT。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);
  let bound = false;
  let getStateRef = null;
  let ctxRef = null;
  let draftJobId = '';
  let draft = { title: '', pages: [] };

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function errText(code) {
    if (!code) return t('deck.err.FAILED');
    const key = 'deck.err.' + code;
    const text = t(key);
    return text === key ? String(code) : text;
  }

  function draftOf(job) {
    if (job.id !== draftJobId) {
      const src = job.outline || {};
      draft = {
        title: String(src.title || job.title || ''),
        pages: (Array.isArray(src.pages) ? src.pages : []).map((p) => ({
          title: String(p.title || ''),
          archetype: String(p.archetype || ''),
          bullets: (Array.isArray(p.bullets) ? p.bullets : []).map((b) => String(b || ''))
        }))
      };
      draftJobId = job.id;
    }
    return draft;
  }

  function pageHtml(page, index) {
    return (
      '<div class="deck-outline-page" data-deck-outline-page="' + index + '">' +
        '<div class="deck-outline-page-head">' +
          '<span class="deck-outline-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          '<input type="text" data-deck-field="outlinePageTitle" data-deck-outline-index="' + index + '" value="' +
            esc(page.title) + '" aria-label="' + esc(t('deck.outline.pageTitle')) + '">' +
          (page.archetype ? '<span class="deck-outline-type">' + esc(page.archetype) + '</span>' : '') +
          '<button type="button" class="deck-outline-remove" data-deck-outline-remove="' + index + '"' +
            (draft.pages.length <= 3 ? ' disabled' : '') + '>×</button>' +
        '</div>' +
        '<textarea class="deck-textarea" data-deck-field="outlineBullets" data-deck-outline-index="' + index + '" rows="3" ' +
          'placeholder="' + esc(t('deck.outline.bulletsPh')) + '">' + esc((page.bullets || []).join('\n')) + '</textarea>' +
      '</div>'
    );
  }

  function render(job) {
    if (!job || job.type !== 'outline' || job.status !== 'done' || !job.outline) return '';
    const d = draftOf(job);
    return (
      '<div class="deck-outline">' +
        '<div class="deck-outline-head">' +
          '<div><span class="deck-outline-title">' + esc(t('deck.outline.title')) + '</span>' +
            '<span class="deck-outline-hint">' + esc(t('deck.outline.hint')) + '</span></div>' +
          '<span class="deck-outline-count">' + esc(t('deck.outline.pages', { n: d.pages.length })) + '</span>' +
        '</div>' +
        '<label class="deck-field deck-outline-name"><span>' + esc(t('deck.outline.deckTitle')) + '</span>' +
          '<input type="text" data-deck-field="outlineTitle" value="' + esc(d.title) + '"></label>' +
        '<div class="deck-outline-pages">' + d.pages.map(pageHtml).join('') + '</div>' +
        '<div class="deck-outline-actions">' +
          '<button type="button" class="deck-btn ghost" data-deck-outline-add="1"' +
            (d.pages.length >= 30 ? ' disabled' : '') + '>' + esc(t('deck.outline.addPage')) + '</button>' +
          '<button type="button" class="deck-btn primary" data-deck-outline-confirm="1">' +
            esc(t('deck.outline.confirm')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  async function confirm(job) {
    const d = draftOf(job);
    const pages = d.pages.map((p, i) => ({
      title: String(p.title || '').trim() || `${t('deck.outline.pageTitle')} ${i + 1}`,
      archetype: p.archetype,
      bullets: (p.bullets || []).map((b) => String(b || '').trim()).filter(Boolean).slice(0, 8)
    }));
    const state = getStateRef && getStateRef();
    const r = await window.DeckApi.confirmOutline(job.id, { title: String(d.title || '').trim(), pages }, !!(state && state.illustration));
    if (!r || !r.ok) {
      toast(errText(r && r.error), 'error');
      return;
    }
    if (ctxRef && ctxRef.applyJob && r.job) ctxRef.applyJob(r.job);
    toast(t('deck.msg.outlineConfirmed'), 'success');
    if (ctxRef && ctxRef.rerender) ctxRef.rerender();
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;

    container.addEventListener('input', (e) => {
      const state = getStateRef && getStateRef();
      const job = state && state.currentJob;
      if (!job || job.type !== 'outline') return;
      const field = e.target.closest('[data-deck-field]');
      if (!field) return;
      const d = draftOf(job);
      const key = field.getAttribute('data-deck-field');
      if (key === 'outlineTitle') {
        d.title = field.value;
        return;
      }
      const index = Number(field.getAttribute('data-deck-outline-index'));
      const page = d.pages[index];
      if (!page) return;
      if (key === 'outlinePageTitle') page.title = field.value;
      else if (key === 'outlineBullets') page.bullets = field.value.split('\n');
    });

    container.addEventListener('click', (e) => {
      const state = getStateRef && getStateRef();
      const job = state && state.currentJob;
      if (!job || job.type !== 'outline') return;
      const d = draftOf(job);
      if (e.target.closest('[data-deck-outline-add]')) {
        if (d.pages.length >= 30) return;
        d.pages.push({ title: '', archetype: '', bullets: [] });
        if (ctxRef && ctxRef.rerender) ctxRef.rerender();
        return;
      }
      const remove = e.target.closest('[data-deck-outline-remove]');
      if (remove) {
        if (d.pages.length <= 3) return;
        d.pages.splice(Number(remove.getAttribute('data-deck-outline-remove')), 1);
        if (ctxRef && ctxRef.rerender) ctxRef.rerender();
        return;
      }
      if (e.target.closest('[data-deck-outline-confirm]')) confirm(job);
    });
  }

  window.DeckOutline = { render, bind };
})();
