/**
 * 模板解析「学习方向」弹窗：版式默认必选，可加选故事线 / 知识。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function option(key, descKey, checked, locked) {
    return (
      '<label class="deck-learn-target' + (checked ? ' is-on' : '') + '">' +
        '<input type="checkbox" data-deck-learn-target="' + key + '"' +
          (checked ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
        '<span class="deck-learn-target-body">' +
          '<b>' + esc(t('deck.learnTargets.' + key)) +
            (locked ? '<i class="deck-learn-target-tag">' + esc(t('deck.learnTargets.required')) + '</i>' : '') +
          '</b>' +
          '<span>' + esc(t(descKey)) + '</span>' +
        '</span>' +
      '</label>'
    );
  }

  /** 打开弹窗，返回 Promise<string[] | null> */
  function open() {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'deck-modal-overlay deck-learn-overlay';
      overlay.innerHTML =
        '<div class="deck-modal deck-learn-targets" role="dialog" aria-modal="true">' +
          '<div class="deck-modal-head">' +
            '<div><h3>' + esc(t('deck.learnTargets.title')) + '</h3>' +
              '<p class="deck-modal-hint">' + esc(t('deck.learnTargets.hint')) + '</p></div>' +
          '</div>' +
          '<div class="deck-modal-body">' +
            option('layout', 'deck.learnTargets.layoutDesc', true, true) +
            option('storyline', 'deck.learnTargets.storylineDesc', false, false) +
            option('knowledge', 'deck.learnTargets.knowledgeDesc', false, false) +
          '</div>' +
          '<div class="deck-modal-foot">' +
            '<button type="button" class="deck-btn ghost" data-learn-targets-cancel="1">' +
              esc(t('deck.learnTargets.cancel')) + '</button>' +
            '<button type="button" class="deck-btn primary" data-learn-targets-confirm="1">' +
              esc(t('deck.learnTargets.confirm')) + '</button>' +
          '</div>' +
        '</div>';

      function close(value) {
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      }

      function onKey(e) {
        if (e.key === 'Escape') close(null);
      }

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay || e.target.closest('[data-learn-targets-cancel]')) {
          close(null);
          return;
        }
        if (e.target.closest('[data-learn-targets-confirm]')) {
          const picked = [...overlay.querySelectorAll('[data-deck-learn-target]:checked')]
            .map((el) => el.getAttribute('data-deck-learn-target'));
          close(['layout'].concat(picked.filter((x) => x !== 'layout')));
          return;
        }
        const box = e.target.closest('[data-deck-learn-target]');
        if (box) {
          const label = box.closest('.deck-learn-target');
          if (label) label.classList.toggle('is-on', box.checked);
        }
      });

      document.addEventListener('keydown', onKey);
      document.body.appendChild(overlay);
    });
  }

  async function runImport(view) {
    const targets = await open();
    if (!targets) return;
    const r = await window.DeckApi.importTemplate(targets);
    if (!r || !r.ok) {
      toast((r && (r.message || r.error)) || t('deck.err.FAILED'), 'error');
      return;
    }
    if (r.canceled) return;
    toast(t('deck.msg.analyzeStarted'), 'success');
    if (view && view.refresh) view.refresh();
  }

  async function runImportPath(view, path) {
    const targets = await open();
    if (!targets) return;
    const r = await window.DeckApi.importTemplatePath(path, targets);
    if (!r || !r.ok) {
      toast((r && (r.message || r.error)) || t('deck.err.FAILED'), 'error');
      return;
    }
    toast(t('deck.msg.analyzeStarted'), 'success');
    if (view && view.refresh) view.refresh();
  }

  async function runReanalyze(view, id) {
    const targets = await open();
    if (!targets) return;
    const r = await window.DeckApi.reanalyzeTemplate(id, targets);
    if (!r || !r.ok) {
      toast((r && (r.message || r.error)) || t('deck.err.FAILED'), 'error');
      return;
    }
    toast(t('deck.msg.analyzeStarted'), 'success');
    if (view && view.refresh) view.refresh();
  }

  window.DeckLearnTargets = { open, runImport, runImportPath, runReanalyze };
})();
