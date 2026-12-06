// ============================================================
// codeSearchView.js — 代码检索 P1 占位
// ============================================================
(function () {
  'use strict';

  function t(key) { return window.EngineeringI18n.t(key); }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function render(el) {
    el.innerHTML = '<div class="rdv-card rdv-phase-card">' +
      '<div class="rdv-phase-icon">⌘</div>' +
      '<h3 class="rdv-panel-title">' + esc(t('rdv.p1.title')) + '</h3>' +
      '<p class="rdv-phase-desc">' + esc(t('rdv.p1.desc')) + '</p>' +
      '<pre class="rdv-code">memora code search --project . "releaseContext" --json</pre>' +
    '</div>';
  }

  window.CodeSearchView = { render: render };
})();
