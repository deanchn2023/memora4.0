// ============================================================
// releaseConfigView.js — 发布配置：最近发布的非敏感配置 / 用于新发布 / 导出 .env
// ============================================================
(function () {
  'use strict';

  var C = { el: null, env: '', token: 0 };

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function envs() {
    var seen = {}, out = [];
    (st().releases || []).forEach(function (r) {
      if (r.environment && !seen[r.environment]) { seen[r.environment] = 1; out.push(r.environment); }
    });
    return out;
  }

  function latestOf(env) {
    return (st().releases || []).filter(function (r) {
      return r.environment === env && ui().normStatus(r.status) !== 'draft';
    }).sort(function (a, b) {
      return ui().timeValue(b.createdAt || b.finishedAt) - ui().timeValue(a.createdAt || a.finishedAt);
    })[0];
  }

  function configHtml(rel) {
    var status = ui().statusMeta(rel.status);
    var vars = ui().varsOf(rel);
    var servers = rel.servers || [];
    var dbs = rel.databases || [];
    var varChips = vars.length ? vars.map(function (v) {
      return '<span class="rdv-chip rdv-key-chip">' + esc(v.key) +
        (v.classification === 'secret' ? ui().badge(t('rdv.wiz.secret'), 'lock') : '') + '</span>';
    }).join('') : '<span class="rdv-muted">—</span>';
    var serverRows = servers.length ? servers.map(function (s) {
      return '<div class="rdv-res-row"><strong>' + esc(s.name || '—') + '</strong>' +
        '<span>' + esc((s.host || '—') + (s.port ? ':' + s.port : '')) + '</span>' +
        '<span class="rdv-muted">' + esc(s.role || s.credentialRef || '') + '</span></div>';
    }).join('') : '<div class="rdv-muted">—</div>';
    var dbRows = dbs.length ? dbs.map(function (d) {
      return '<div class="rdv-res-row"><strong>' + esc(d.name || '—') + '</strong>' +
        '<span>' + esc(d.engine || '—') + '</span>' +
        '<span class="rdv-muted">' + esc((d.host || '') + (d.port ? ':' + d.port : '') + (d.database ? '/' + d.database : '')) + '</span></div>';
    }).join('') : '<div class="rdv-muted">—</div>';

    return '<div class="rdv-detail-meta">' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.cfg.version')) + '</span><span class="rdv-kv-value">' + esc(rel.version || '—') + '</span></div>' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.cfg.time')) + '</span><span class="rdv-kv-value">' + esc(ui().fmtTime(rel.createdAt || rel.finishedAt)) + '</span></div>' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.rel.colStatus')) + '</span><span class="rdv-kv-value">' + ui().badge(status.label, status.tone) + '</span></div>' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.rel.colSource')) + '</span><span class="rdv-kv-value">' + ui().badge(ui().sourceMeta(rel.source).label, 'muted') + '</span></div>' +
      '</div>' +
      '<div class="rdv-cfg-actions">' +
        '<button type="button" class="rdv-btn primary" data-cfg-act="use">' + esc(t('rdv.cfg.use')) + '</button>' +
        '<button type="button" class="rdv-btn" data-cfg-act="export">' + esc(t('rdv.cfg.export')) + '</button>' +
      '</div>' +
      '<p class="rdv-hint">' + esc(t('rdv.cfg.hint')) + '</p>' +
      '<div class="rdv-section-title">' + esc(t('rdv.cfg.vars')) + '</div><div class="rdv-chips">' + varChips + '</div>' +
      '<div class="rdv-section-title">' + esc(t('rdv.cfg.servers')) + '</div>' + serverRows +
      '<div class="rdv-section-title">' + esc(t('rdv.cfg.databases')) + '</div>' + dbRows;
  }

  async function exportEnv(rel) {
    var all = ui().varsOf(rel).filter(function (v) { return v && v.key; });
    var plain = all.filter(function (v) { return v.classification !== 'secret'; });
    var secret = all.filter(function (v) { return v.classification === 'secret'; });
    var values = {};
    plain.forEach(function (v) { values[v.key] = v.value || ''; });

    if (secret.length) {
      var status = null;
      try { status = await api().secrets.status(); } catch (e) { status = null; }
      if (!status || !status.unlocked) {
        ui().toast(t('rdv.cfg.exportSecretLocked'), 'error');
      } else {
        var include = await ui().confirm(t('rdv.cfg.export'), t('rdv.cfg.exportSecretConfirm', { n: secret.length }));
        if (include) {
          var ref = rel.secretProfile;
          if (!ref || !ref.id) { ui().toast(t('rdv.cfg.exportSecretMissing'), 'error'); return; }
          try {
            var profile = await api().secrets.get({ id: ref.id });
            (profile.vars || []).forEach(function (v) { if (v && v.key) values[v.key] = v.value || ''; });
          } catch (e) {
            ui().toast(t('rdv.cfg.exportSecretMissing'), 'error');
            return;
          }
        }
      }
    }

    var keys = Object.keys(values);
    if (!keys.length) { ui().toast(t('rdv.cfg.noPlain'), 'error'); return; }
    var content = keys.map(function (k) { return k + '=' + values[k]; }).join('\n') + '\n';
    var project = st().project();
    var base = String((project && project.name) || 'project').replace(/[\\/:*?"<>|]+/g, '_');
    var file = base + '-' + C.env + '.env';
    var blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = file;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    ui().toast(t('rdv.cfg.exported', { file: file }));
  }

  async function renderBody() {
    var body = document.getElementById('rdvCfgBody');
    if (!body) return;
    var token = ++C.token;
    var latest = latestOf(C.env);
    if (!latest) { body.innerHTML = ui().empty(t('rdv.cfg.noConfig')); return; }
    body.innerHTML = ui().loading(t('rdv.cfg.loading'));
    try {
      var rel = await api().releases.get({ id: latest.id });
      if (token !== C.token || !document.body.contains(body)) return;
      body.innerHTML = '<div class="rdv-card rdv-panel rdv-cfg-card"><div class="rdv-panel-body">' + configHtml(rel || latest) + '</div></div>';
      body.querySelectorAll('[data-cfg-act]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.dataset.cfgAct === 'use' && window.ReleaseForm) {
            window.ReleaseForm.open({
              mode: 'config',
              config: {
                environment: C.env,
                vars: ui().varsOf(rel || latest),
                servers: (rel && rel.servers) || [],
                databases: (rel && rel.databases) || [],
                secretProfile: (rel && rel.secretProfile) || null
              }
            });
          } else if (btn.dataset.cfgAct === 'export') {
            exportEnv(rel || latest);
          }
        });
      });
    } catch (e) {
      if (token !== C.token) return;
      body.innerHTML = ui().empty(ui().errorText(e));
    }
  }

  function render(el) {
    C.el = el;
    var all = envs();
    if (!all.length) { el.innerHTML = ui().empty(t('rdv.cfg.empty')); return; }
    if (!C.env || all.indexOf(C.env) < 0) C.env = all[0];
    el.innerHTML = '<div class="rdv-toolbar"><div class="rdv-toolbar-title">' + esc(t('rdv.tab.releaseConfig')) + '</div>' +
      '<div class="rdv-spacer"></div>' +
      '<label class="rdv-inline-field"><span>' + esc(t('rdv.cfg.env')) + '</span><select id="rdvCfgEnv">' +
        all.map(function (env) {
          return '<option value="' + esc(env) + '"' + (env === C.env ? ' selected' : '') + '>' + esc(ui().envLabel(env)) + '</option>';
        }).join('') + '</select></label></div>' +
      '<div id="rdvCfgBody"></div>';
    var select = el.querySelector('#rdvCfgEnv');
    if (select) select.addEventListener('change', function () { C.env = select.value; renderBody(); });
    renderBody();
  }

  window.ReleaseConfigView = { render: render };
})();
