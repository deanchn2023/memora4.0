// ============================================================
// releaseView.js — 发布列表：状态筛选 / 行内信息 / 详情抽屉 / 复用配置
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  var V = { el: null };

  function sorted() {
    return (st().releases || []).slice().sort(function (a, b) {
      return ui().timeValue(b.createdAt || b.finishedAt) - ui().timeValue(a.createdAt || a.finishedAt);
    });
  }

  function filtered() {
    var f = st().filters.releaseStatus || 'all';
    var rels = sorted();
    if (f === 'all') return rels;
    return rels.filter(function (r) { return ui().normStatus(r.status) === f; });
  }

  function rowHtml(rel) {
    var status = ui().statusMeta(rel.status);
    var source = ui().sourceMeta(rel.source);
    var extra = [ui().platformLabel(rel.platform), rel.operator].filter(Boolean).join(' · ');
    var sub = (rel.branch || '') + (rel.gitCommit ? ' @ ' + String(rel.gitCommit).slice(0, 8) : '');
    if (extra) sub += (sub ? ' · ' : '') + extra;
    return '<div class="rdv-row rdv-rel-row">' +
      '<span class="rdv-row-main"><span class="rdv-row-title">' + esc(rel.version || '—') + '</span>' +
        '<span class="rdv-row-sub">' + esc(sub) + '</span></span>' +
      '<span class="rdv-cell">' + ui().badge(ui().envLabel(rel.environment), 'info') + '</span>' +
      '<span class="rdv-cell rdv-muted">' + esc(ui().fmtTime(rel.createdAt || rel.finishedAt)) + '</span>' +
      '<span class="rdv-cell">' + ui().badge(status.label, status.tone) + '</span>' +
      '<span class="rdv-cell">' + ui().badge(source.label, 'muted') + '</span>' +
      '<span class="rdv-row-actions">' +
        '<button type="button" class="rdv-btn sm" data-act="rel-reuse" data-id="' + esc(rel.id) + '">' + esc(t('rdv.action.reuse')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-act="rel-view" data-id="' + esc(rel.id) + '">' + esc(t('rdv.action.view')) + '</button>' +
      '</span>' +
    '</div>';
  }

  function detailHtml(rel) {
    var status = ui().statusMeta(rel.status);
    var source = ui().sourceMeta(rel.source);
    var vars = ui().varsOf(rel);
    var servers = rel.servers || [];
    var dbs = rel.databases || [];
    var docRefs = rel.docRefs || [];
    function kv(label, value) {
      return '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(label) + '</span><span class="rdv-kv-value">' + value + '</span></div>';
    }
    var varsHtml = vars.length ? vars.map(function (v) {
      return '<div class="rdv-var-view"><span class="rdv-var-key">' + esc(v.key) + '</span>' +
        '<span class="rdv-var-val">' + (v.classification === 'secret' ? esc(t('rdv.rel.secretMask')) : esc(v.value || '—')) + '</span>' +
        ui().badge(v.classification === 'secret' ? t('rdv.wiz.secret') : t('rdv.wiz.plain'), v.classification === 'secret' ? 'lock' : 'muted') + '</div>';
    }).join('') : '<div class="rdv-muted">—</div>';
    var serversHtml = servers.length ? servers.map(function (s) {
      return '<div class="rdv-res-row"><strong>' + esc(s.name || '—') + '</strong>' +
        '<span>' + esc((s.host || '—') + (s.port ? ':' + s.port : '')) + '</span>' +
        '<span>' + esc(s.role || '—') + '</span>' +
        '<span class="rdv-muted">' + esc(s.credentialRef || s.credential || '—') + '</span></div>';
    }).join('') : '<div class="rdv-muted">—</div>';
    var dbsHtml = dbs.length ? dbs.map(function (d) {
      return '<div class="rdv-res-row"><strong>' + esc(d.name || '—') + '</strong>' +
        '<span>' + esc(d.engine || '—') + '</span>' +
        '<span>' + esc((d.host || '—') + (d.port ? ':' + d.port : '') + (d.database ? '/' + d.database : '')) + '</span>' +
        '<span class="rdv-muted">' + esc(d.username || '—') + '</span></div>';
    }).join('') : '<div class="rdv-muted">—</div>';
    var resources = Array.isArray(rel.resources) ? rel.resources : [];
    var resourcesHtml = resources.length ? resources.map(function (r) {
      var head = [ui().platformLabel(r.type) || r.type, r.name].filter(Boolean).join(' · ');
      var meta = [r.id, r.region, r.credentialRef].filter(Boolean).join(' · ');
      return '<div class="rdv-res-row"><strong>' + esc(head || '—') + '</strong>' +
        '<span>' + esc(meta || '—') + '</span>' +
        (r.url ? '<span class="rdv-muted">' + esc(r.url) + '</span>' : '') + '</div>';
    }).join('') : '<div class="rdv-muted">—</div>';
    var docsHtml = docRefs.length ? docRefs.map(function (ref) {
      var noteId = typeof ref === 'string' ? ref : (ref.noteId || ref.id);
      var found = (st().docs || []).filter(function (d) { return ui().noteIdOf(d) === noteId; })[0];
      return '<span class="rdv-chip">' + esc((found && found.title) || noteId) + '</span>';
    }).join('') : '<div class="rdv-muted">—</div>';

    return '<div class="rdv-detail-meta">' +
        kv(t('rdv.cfg.version'), esc(rel.version || '—')) +
        kv(t('rdv.cfg.env'), ui().badge(ui().envLabel(rel.environment), 'info')) +
        kv(t('rdv.rel.colStatus'), ui().badge(status.label, status.tone)) +
        kv(t('rdv.rel.colSource'), ui().badge(source.label, 'muted')) +
        kv(t('rdv.rel.branch'), esc(rel.branch || '—')) +
        kv(t('rdv.rel.commit'), esc(rel.gitCommit || '—')) +
        kv(t('rdv.rel.platform'), esc(ui().platformLabel(rel.platform) || '—')) +
        kv(t('rdv.rel.loginRequired'), ui().badge(rel.loginRequired ? t('rdv.yes') : t('rdv.no'), rel.loginRequired ? 'warn' : 'muted')) +
        kv(t('rdv.rel.operator'), esc(rel.operator || '—')) +
        kv(t('rdv.rel.loginAccount'), esc(rel.loginAccount || '—')) +
        kv(t('rdv.rel.agentkit'), rel.agentkitUsed
          ? (t('rdv.yes') + (rel.agentkitApp ? ' · ' + esc(rel.agentkitApp) : ''))
          : t('rdv.no')) +
        kv(t('rdv.cfg.time'), esc(ui().fmtTime(rel.createdAt || rel.finishedAt))) +
      '</div>' +
      (rel.summary ? '<div class="rdv-section-title">' + esc(t('rdv.rel.summary')) + '</div><p class="rdv-summary-text">' + esc(rel.summary) + '</p>' : '') +
      '<div class="rdv-section-title">' + esc(t('rdv.rel.vars')) + '</div>' + varsHtml +
      '<div class="rdv-section-title">' + esc(t('rdv.rel.resources')) + '</div>' + resourcesHtml +
      '<div class="rdv-section-title">' + esc(t('rdv.rel.servers')) + '</div>' + serversHtml +
      '<div class="rdv-section-title">' + esc(t('rdv.rel.databases')) + '</div>' + dbsHtml +
      '<div class="rdv-section-title">' + esc(t('rdv.rel.docs')) + '</div><div class="rdv-chips">' + docsHtml + '</div>';
  }

  async function openDetail(id) {
    if (!id) return;
    var d = ui().drawer({ title: t('rdv.rel.detail'), body: ui().loading(t('rdv.rel.loadingDetail')) });
    try {
      var rel = await api().releases.get({ id: id });
      if (!rel) { d.close(); ui().toast(t('rdv.rel.notFound'), 'error'); return; }
      var body = d.el.querySelector('.rdv-modal-body');
      if (body) body.innerHTML = detailHtml(rel);
    } catch (e) {
      d.close();
      ui().toast(ui().errorText(e), 'error');
    }
  }

  async function reuse(id, btn) {
    if (!id) return;
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    try {
      var rel = await api().releases.get({ id: id });
      if (window.ReleaseForm) window.ReleaseForm.open({ mode: 'reuse', release: rel });
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  function render(el) {
    V.el = el;
    var f = st().filters.releaseStatus || 'all';
    var filters = ['all', 'succeeded', 'failed', 'running'];
    var toolbar = '<div class="rdv-toolbar">' +
      '<div class="rdv-filters">' + filters.map(function (key) {
        var label = key === 'all' ? t('rdv.rel.all') : ui().statusMeta(key).label;
        return '<button type="button" class="rdv-filter' + (f === key ? ' active' : '') + '" data-filter="' + key + '">' + esc(label) + '</button>';
      }).join('') + '</div>' +
      '<div class="rdv-spacer"></div>' +
      '<button type="button" class="rdv-btn primary" data-act="rel-record">' + esc(t('rdv.action.recordRelease')) + '</button>' +
    '</div>';
    var head = '<div class="rdv-row rdv-rel-head rdv-muted">' +
      '<span class="rdv-row-main">' + esc(t('rdv.rel.colVersion')) + '</span>' +
      '<span class="rdv-cell">' + esc(t('rdv.rel.colEnv')) + '</span>' +
      '<span class="rdv-cell">' + esc(t('rdv.rel.colTime')) + '</span>' +
      '<span class="rdv-cell">' + esc(t('rdv.rel.colStatus')) + '</span>' +
      '<span class="rdv-cell">' + esc(t('rdv.rel.colSource')) + '</span>' +
      '<span class="rdv-row-actions"></span></div>';
    var rows = filtered();
    el.innerHTML = toolbar + '<div class="rdv-panel rdv-panel-flat">' + head +
      (rows.length ? rows.map(rowHtml).join('') : ui().empty(t('rdv.rel.empty'))) + '</div>';

    el.querySelectorAll('[data-filter]').forEach(function (b) {
      b.addEventListener('click', function () {
        st().filters.releaseStatus = b.dataset.filter;
        render(el);
      });
    });
    el.querySelectorAll('[data-act="rel-view"]').forEach(function (b) {
      b.addEventListener('click', function () { openDetail(b.dataset.id); });
    });
    el.querySelectorAll('[data-act="rel-reuse"]').forEach(function (b) {
      b.addEventListener('click', function () { reuse(b.dataset.id, b); });
    });
    var record = el.querySelector('[data-act="rel-record"]');
    if (record) record.addEventListener('click', function () {
      if (window.ReleaseForm) window.ReleaseForm.open({ mode: 'create' });
    });
  }

  window.ReleaseView = { render: render, openDetail: openDetail, reuse: reuse };
})();
