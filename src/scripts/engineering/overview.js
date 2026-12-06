// ============================================================
// overview.js — 工程概览：统计卡片 + 最近发布
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function sortedReleases() {
    return (st().releases || []).slice().sort(function (a, b) {
      return ui().timeValue(b.createdAt || b.finishedAt) - ui().timeValue(a.createdAt || a.finishedAt);
    });
  }

  function releaseRow(rel) {
    var status = ui().statusMeta(rel.status);
    var source = ui().sourceMeta(rel.source);
    return '<button type="button" class="rdv-row" data-rel-view="' + esc(rel.id) + '">' +
      '<span class="rdv-row-main"><span class="rdv-row-title">' + esc(rel.version || '—') + '</span>' +
        '<span class="rdv-row-sub">' + esc(ui().envLabel(rel.environment)) + ' · ' + esc(ui().fmtTime(rel.createdAt || rel.finishedAt)) + '</span></span>' +
      '<span class="rdv-row-side">' + ui().badge(status.label, status.tone) + ui().badge(source.label, 'muted') + '</span>' +
    '</button>';
  }

  function render(el) {
    var rels = sortedReleases();
    var envs = {};
    rels.forEach(function (r) { if (r.environment) envs[r.environment] = 1; });
    var status = st().secretsStatus || {};
    var secretLabel = !status.initialized ? t('rdv.badge.uninit') : (status.unlocked ? t('rdv.badge.unlocked') : t('rdv.badge.locked'));
    var secretTone = !status.initialized ? 'warn' : (status.unlocked ? 'ok' : 'lock');
    var latest = rels[0];

    el.innerHTML =
      '<div class="rdv-cards">' +
        '<div class="rdv-card rdv-stat"><div class="rdv-stat-label">' + esc(t('rdv.ov.recent')) + '</div>' +
          '<div class="rdv-stat-num">' + esc(latest ? (latest.version || '—') : '—') + '</div>' +
          '<div class="rdv-stat-sub">' + esc(latest ? ui().statusMeta(latest.status).label + ' · ' + ui().envLabel(latest.environment) : t('rdv.ov.noReleases')) + '</div></div>' +
        '<div class="rdv-card rdv-stat"><div class="rdv-stat-label">' + esc(t('rdv.ov.envs')) + '</div>' +
          '<div class="rdv-stat-num">' + Object.keys(envs).length + '</div>' +
          '<div class="rdv-stat-sub">' + esc(Object.keys(envs).join(' / ') || '—') + '</div></div>' +
        '<div class="rdv-card rdv-stat"><div class="rdv-stat-label">' + esc(t('rdv.ov.docs')) + '</div>' +
          '<div class="rdv-stat-num">' + (st().docs || []).length + '</div>' +
          '<div class="rdv-stat-sub">' + esc(t('rdv.sub.docs')) + '</div></div>' +
        '<div class="rdv-card rdv-stat"><div class="rdv-stat-label">' + esc(t('rdv.ov.secrets')) + '</div>' +
          '<div class="rdv-stat-num rdv-stat-small">' + ui().badge(secretLabel, secretTone) + '</div>' +
          '<div class="rdv-stat-sub">' + esc((st().secretList || [])[0] ? ui().envLabel(st().secretList[0].environment) : '—') + '</div></div>' +
      '</div>' +
      '<div class="rdv-card rdv-panel">' +
        '<div class="rdv-panel-head"><h3 class="rdv-panel-title">' + esc(t('rdv.ov.recent')) + '</h3></div>' +
        '<div class="rdv-panel-body">' + (rels.length ? rels.slice(0, 6).map(releaseRow).join('') : ui().empty(t('rdv.ov.noReleases'))) + '</div>' +
      '</div>';

    el.querySelectorAll('[data-rel-view]').forEach(function (node) {
      node.addEventListener('click', function () {
        if (window.ReleaseView) window.ReleaseView.openDetail(node.dataset.relView);
      });
    });
  }

  window.Overview = { render: render };
})();
