// ============================================================
// specTaskView.js — 规格 / 任务 Phase 2 占位
// ============================================================
(function () {
  'use strict';

  function t(key) { return window.EngineeringI18n.t(key); }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function render(el) {
    el.innerHTML = '<div class="rdv-card rdv-phase-card">' +
      '<div class="rdv-phase-icon">◫</div>' +
      '<h3 class="rdv-panel-title">' + esc(t('rdv.phase2.title')) + '</h3>' +
      '<p class="rdv-phase-desc">' + esc(t('rdv.phase2.desc')) + '</p>' +
      '<pre class="rdv-code">memora spec list --project .\nmemora task list --project . --status doing</pre>' +
    '</div>';
  }

  window.SpecTaskView = { render: render };
})();
