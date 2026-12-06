// ============================================================
// releaseForm.js — 记录发布四步向导（新建 / 复用配置 / 差异摘要）
// 保存时 secret 值允许随请求发送；已保存的 secret 永不回显。
// ============================================================
(function () {
  'use strict';

  var M = { modal: null, el: null, mode: 'create', step: 1, d: null, diff: null, diffKey: '', busy: false };

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }
  function clone(v) { try { return JSON.parse(JSON.stringify(v || [])); } catch (e) { return []; } }

  function blank() {
    return {
      environment: 'dev', version: '', branch: '', gitCommit: '', status: 'succeeded', summary: '',
      vars: [{ key: '', value: '', classification: 'plain' }], servers: [], databases: [], docRefs: [], secretProfile: null
    };
  }

  function fromRelease(rel) {
    var d = blank();
    d.environment = rel.environment || 'dev';
    d.branch = rel.branch || '';
    d.vars = ui().varsOf(rel).map(function (v) {
      return { key: v.key, value: v.classification === 'secret' ? '' : v.value, classification: v.classification };
    });
    if (!d.vars.length) d.vars = [{ key: '', value: '', classification: 'plain' }];
    d.servers = clone(rel.servers);
    d.databases = clone(rel.databases);
    d.docRefs = (rel.docRefs || []).map(function (ref) { return typeof ref === 'string' ? ref : (ref.noteId || ref.id); }).filter(Boolean);
    d.secretProfile = rel.secretProfile || null;
    d.platform = rel.platform || '';
    d.loginRequired = !!rel.loginRequired;
    d.operator = rel.operator || '';
    d.loginAccount = rel.loginAccount || '';
    d.agentkitUsed = !!rel.agentkitUsed;
    d.agentkitApp = rel.agentkitApp || '';
    d.resources = clone(rel.resources);
    return d;
  }

  function fromConfig(cfg) {
    var d = blank();
    d.environment = cfg.environment || 'dev';
    d.vars = (cfg.vars || []).map(function (v) {
      return { key: v.key, value: v.classification === 'secret' ? '' : v.value, classification: v.classification };
    });
    if (!d.vars.length) d.vars = [{ key: '', value: '', classification: 'plain' }];
    d.servers = clone(cfg.servers);
    d.databases = clone(cfg.databases);
    d.secretProfile = cfg.secretProfile || null;
    return d;
  }

  function open(opts) {
    opts = opts || {};
    M.mode = opts.mode || 'create';
    if (opts.release) M.d = fromRelease(opts.release);
    else if (opts.config) M.d = fromConfig(opts.config);
    else M.d = blank();
    M.step = 1; M.diff = null; M.diffKey = ''; M.busy = false;
    M.modal = ui().modal({
      title: M.mode === 'create' ? t('rdv.wiz.title') : t('rdv.wiz.reuseTitle'),
      body: '<div id="rdvWiz"></div>',
      wide: true
    });
    M.el = M.modal.el.querySelector('#rdvWiz');
    render();
  }

  function option(value, label, current) {
    return '<option value="' + esc(value) + '"' + (current === value ? ' selected' : '') + '>' + esc(label) + '</option>';
  }

  function fieldInput(field, label, ph, value) {
    return '<label class="rdv-field"><span>' + esc(label) + '</span><input type="text" data-field="' + field + '" placeholder="' + esc(ph || '') + '" value="' + esc(value || '') + '"></label>';
  }

  function fieldSelect(field, label, opts) {
    return '<label class="rdv-field"><span>' + esc(label) + '</span><select data-field="' + field + '">' + opts + '</select></label>';
  }

  function stepper() {
    var labels = [t('rdv.wiz.step1'), t('rdv.wiz.step2'), t('rdv.wiz.step3'), t('rdv.wiz.step4')];
    return '<div class="rdv-stepper">' + labels.map(function (label, i) {
      var n = i + 1;
      var cls = M.step === n ? ' active' : (M.step > n ? ' done' : '');
      return '<div class="rdv-step' + cls + '"><span class="rdv-step-num">' + (M.step > n ? '✓' : n) + '</span><span>' + esc(label) + '</span></div>';
    }).join('') + '</div>';
  }

  function step1() {
    var d = M.d;
    return '<div class="rdv-form-grid">' +
      fieldSelect('environment', t('rdv.wiz.env'), ['dev', 'stg', 'prod'].map(function (e) { return option(e, ui().envLabel(e), d.environment); }).join('')) +
      fieldInput('version', t('rdv.wiz.version'), t('rdv.wiz.versionPh'), d.version) +
      fieldInput('branch', t('rdv.wiz.branch'), t('rdv.wiz.branchPh'), d.branch) +
      fieldInput('gitCommit', t('rdv.wiz.commit'), t('rdv.wiz.commitPh'), d.gitCommit) +
      fieldSelect('status', t('rdv.wiz.status'), ['succeeded', 'failed', 'running'].map(function (s) { return option(s, ui().statusMeta(s).label, d.status); }).join('')) +
    '</div>' +
    '<label class="rdv-field"><span>' + esc(t('rdv.wiz.summary')) + '</span><textarea data-field="summary" rows="3" placeholder="' + esc(t('rdv.wiz.summaryPh')) + '">' + esc(d.summary) + '</textarea></label>';
  }

  function step2() {
    var d = M.d;
    var rows = d.vars.map(function (v, i) {
      return '<div class="rdv-var-row">' +
        '<input data-var="' + i + '" data-vfield="key" placeholder="' + esc(t('rdv.wiz.key')) + '" value="' + esc(v.key) + '">' +
        '<input data-var="' + i + '" data-vfield="value" placeholder="' + (v.classification === 'secret' ? esc(t('rdv.rel.secretMask')) : esc(t('rdv.wiz.value'))) + '" value="' + esc(v.value) + '">' +
        '<select data-var="' + i + '" data-vfield="classification">' +
          option('plain', t('rdv.wiz.plain'), v.classification) + option('secret', t('rdv.wiz.secret'), v.classification) +
        '</select>' +
        '<button type="button" class="rdv-x" data-act="wiz-del-var" data-index="' + i + '" title="' + esc(t('rdv.delete')) + '">×</button>' +
      '</div>';
    }).join('');
    return '<div class="rdv-wiz-tools">' +
        '<button type="button" class="rdv-btn sm" data-act="wiz-paste-toggle">' + esc(t('rdv.wiz.pasteEnv')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-act="wiz-add-var">＋ ' + esc(t('rdv.wiz.addVar')) + '</button>' +
        '<span class="rdv-hint">' + esc(t('rdv.wiz.secretHint')) + '</span>' +
      '</div>' +
      '<div class="rdv-paste-box hidden" id="rdvPasteBox"><textarea id="rdvEnvPaste" rows="4" placeholder="' + esc(t('rdv.wiz.pastePh')) + '"></textarea>' +
        '<button type="button" class="rdv-btn primary sm" data-act="wiz-import-env">' + esc(t('rdv.wiz.importEnv')) + '</button></div>' +
      '<div class="rdv-var-table">' + (rows || '<div class="rdv-muted">' + esc(t('rdv.wiz.noVars')) + '</div>') + '</div>';
  }

  function step3() {
    var d = M.d;
    var servers = d.servers.map(function (s, i) {
      return '<div class="rdv-res-edit">' +
        '<input data-srv="' + i + '" data-sfield="name" placeholder="' + esc(t('rdv.wiz.name')) + '" value="' + esc(s.name || '') + '">' +
        '<input data-srv="' + i + '" data-sfield="host" placeholder="' + esc(t('rdv.wiz.host')) + '" value="' + esc(s.host || '') + '">' +
        '<input data-srv="' + i + '" data-sfield="port" placeholder="' + esc(t('rdv.wiz.port')) + '" value="' + esc(s.port || '') + '">' +
        '<input data-srv="' + i + '" data-sfield="role" placeholder="' + esc(t('rdv.wiz.role')) + '" value="' + esc(s.role || '') + '">' +
        '<input data-srv="' + i + '" data-sfield="credentialRef" placeholder="' + esc(t('rdv.wiz.cred')) + '" value="' + esc(s.credentialRef || '') + '">' +
        '<button type="button" class="rdv-x" data-act="wiz-del-srv" data-index="' + i + '">×</button></div>';
    }).join('');
    var dbs = d.databases.map(function (x, i) {
      return '<div class="rdv-res-edit">' +
        '<input data-db="' + i + '" data-dfield="name" placeholder="' + esc(t('rdv.wiz.name')) + '" value="' + esc(x.name || '') + '">' +
        '<input data-db="' + i + '" data-dfield="engine" placeholder="' + esc(t('rdv.wiz.engine')) + '" value="' + esc(x.engine || '') + '">' +
        '<input data-db="' + i + '" data-dfield="host" placeholder="' + esc(t('rdv.wiz.host')) + '" value="' + esc(x.host || '') + '">' +
        '<input data-db="' + i + '" data-dfield="port" placeholder="' + esc(t('rdv.wiz.port')) + '" value="' + esc(x.port || '') + '">' +
        '<input data-db="' + i + '" data-dfield="database" placeholder="' + esc(t('rdv.wiz.dbName')) + '" value="' + esc(x.database || '') + '">' +
        '<input data-db="' + i + '" data-dfield="username" placeholder="' + esc(t('rdv.wiz.username')) + '" value="' + esc(x.username || '') + '">' +
        '<input data-db="' + i + '" data-dfield="credentialRef" placeholder="' + esc(t('rdv.wiz.cred')) + '" value="' + esc(x.credentialRef || '') + '">' +
        '<button type="button" class="rdv-x" data-act="wiz-del-db" data-index="' + i + '">×</button></div>';
    }).join('');
    return '<div class="rdv-section-title">' + esc(t('rdv.wiz.servers')) + '</div>' + servers +
      '<button type="button" class="rdv-btn sm" data-act="wiz-add-srv">＋ ' + esc(t('rdv.wiz.addServer')) + '</button>' +
      '<div class="rdv-section-title">' + esc(t('rdv.wiz.databases')) + '</div>' + dbs +
      '<button type="button" class="rdv-btn sm" data-act="wiz-add-db">＋ ' + esc(t('rdv.wiz.addDb')) + '</button>';
  }

  function step4() {
    var docs = st().docs || [];
    var checks = docs.length ? docs.map(function (doc) {
      var id = ui().noteIdOf(doc);
      return '<label class="rdv-doc-check"><input type="checkbox" data-doc="' + esc(id) + '"' + (M.d.docRefs.indexOf(id) >= 0 ? ' checked' : '') + '>' +
        '<span class="rdv-doc-check-title">' + esc(doc.title || '') + '</span>' +
        '<span class="rdv-muted">' + esc(ui().docTypeLabel(doc.docType)) + '</span></label>';
    }).join('') : '<div class="rdv-muted">' + esc(t('rdv.wiz.noDocs')) + '</div>';
    return '<div class="rdv-section-title">' + esc(t('rdv.wiz.docs')) + '</div><div class="rdv-doc-list">' + checks + '</div>' +
      '<div class="rdv-section-title">' + esc(t('rdv.wiz.diff')) + '</div><div id="rdvDiff">' + esc(t('rdv.wiz.diffLoading')) + '</div>';
  }

  function foot() {
    var left = M.step > 1 ? '<button type="button" class="rdv-btn" data-act="wiz-prev">' + esc(t('rdv.wiz.prev')) + '</button>' : '<span></span>';
    var right = M.step < 4
      ? '<button type="button" class="rdv-btn primary" data-act="wiz-next">' + esc(t('rdv.wiz.next')) + '</button>'
      : '<button type="button" class="rdv-btn" data-act="wiz-draft">' + esc(t('rdv.wiz.saveDraft')) + '</button>' +
        '<button type="button" class="rdv-btn primary" data-act="wiz-finish">' + esc(t('rdv.wiz.finish')) + '</button>';
    return '<div class="rdv-wizard-foot">' + left + '<div class="rdv-spacer"></div>' + right + '</div>';
  }

  function render() {
    if (!M.el) return;
    var body = M.step === 1 ? step1() : M.step === 2 ? step2() : M.step === 3 ? step3() : step4();
    M.el.innerHTML = stepper() + '<div class="rdv-wizard-body">' + body + '</div>' + foot();
    bind();
    if (M.step === 4) loadDiff();
  }

  function bind() {
    M.el.querySelectorAll('[data-field]').forEach(function (input) {
      function update() {
        M.d[input.dataset.field] = input.value;
        if (input.dataset.field === 'environment') { M.diff = null; M.diffKey = ''; }
      }
      input.addEventListener('input', update);
      input.addEventListener('change', update);
    });
    M.el.querySelectorAll('[data-var]').forEach(function (input) {
      function update() {
        var row = M.d.vars[Number(input.dataset.var)];
        if (row) row[input.dataset.vfield] = input.value;
      }
      input.addEventListener('input', update);
      input.addEventListener('change', update);
    });
    M.el.querySelectorAll('[data-srv]').forEach(function (input) {
      input.addEventListener('input', function () {
        var row = M.d.servers[Number(input.dataset.srv)];
        if (row) row[input.dataset.sfield] = input.value;
      });
    });
    M.el.querySelectorAll('[data-db]').forEach(function (input) {
      input.addEventListener('input', function () {
        var row = M.d.databases[Number(input.dataset.db)];
        if (row) row[input.dataset.dfield] = input.value;
      });
    });
    M.el.querySelectorAll('[data-doc]').forEach(function (box) {
      box.addEventListener('change', function () {
        var id = box.dataset.doc;
        var at = M.d.docRefs.indexOf(id);
        if (box.checked && at < 0) M.d.docRefs.push(id);
        if (!box.checked && at >= 0) M.d.docRefs.splice(at, 1);
      });
    });
    M.el.querySelectorAll('[data-act]').forEach(function (btn) {
      btn.addEventListener('click', function () { action(btn.dataset.act, btn.dataset.index); });
    });
  }

  function action(act, index) {
    if (act === 'wiz-next') { if (validate(M.step)) { M.step++; render(); } return; }
    if (act === 'wiz-prev') { if (M.step > 1) { M.step--; render(); } return; }
    if (act === 'wiz-add-var') { M.d.vars.push({ key: '', value: '', classification: 'plain' }); render(); return; }
    if (act === 'wiz-del-var') { M.d.vars.splice(Number(index), 1); render(); return; }
    if (act === 'wiz-paste-toggle') { var box = document.getElementById('rdvPasteBox'); if (box) box.classList.toggle('hidden'); return; }
    if (act === 'wiz-import-env') { importEnv(); return; }
    if (act === 'wiz-add-srv') { M.d.servers.push({ name: '', host: '', port: '', role: '', credentialRef: '' }); render(); return; }
    if (act === 'wiz-del-srv') { M.d.servers.splice(Number(index), 1); render(); return; }
    if (act === 'wiz-add-db') { M.d.databases.push({ name: '', engine: '', host: '', port: '', database: '', username: '', credentialRef: '' }); render(); return; }
    if (act === 'wiz-del-db') { M.d.databases.splice(Number(index), 1); render(); return; }
    if (act === 'wiz-draft') { submit(true); return; }
    if (act === 'wiz-finish') { submit(false); }
  }

  function validate(step) {
    if (step === 1 && !String(M.d.version || '').trim()) { ui().toast(t('rdv.wiz.versionRequired'), 'error'); return false; }
    return true;
  }

  function validateVars() {
    for (var i = 0; i < M.d.vars.length; i++) {
      var v = M.d.vars[i];
      if (!String(v.key || '').trim() && String(v.value || '').trim()) { ui().toast(t('rdv.wiz.keyRequired'), 'error'); return false; }
    }
    return true;
  }

  function importEnv() {
    var ta = document.getElementById('rdvEnvPaste');
    if (!ta) return;
    var lines = String(ta.value || '').split(/\r?\n/);
    var parsed = [];
    lines.forEach(function (line) {
      line = line.trim();
      if (!line || line.charAt(0) === '#') return;
      if (line.indexOf('export ') === 0) line = line.slice(7).trim();
      var at = line.indexOf('=');
      if (at <= 0) return;
      var key = line.slice(0, at).trim();
      var val = line.slice(at + 1).trim();
      var q = val.charAt(0);
      if ((q === '"' || q === "'") && val.charAt(val.length - 1) === q) val = val.slice(1, -1);
      if (key) parsed.push({ key: key, value: val, classification: 'plain' });
    });
    if (!parsed.length) { ui().toast(t('rdv.wiz.importEmpty'), 'error'); return; }
    parsed.forEach(function (item) {
      var hit = M.d.vars.filter(function (v) { return v.key === item.key; })[0];
      if (hit) hit.value = item.value; else M.d.vars.push(item);
    });
    render();
    ui().toast(t('rdv.wiz.imported', { n: parsed.length }));
  }

  function diffOf(prev, cur) {
    var prevVars = {}, curVars = {};
    ui().varsOf(prev).forEach(function (v) { prevVars[v.key] = v; });
    cur.vars.forEach(function (v) { if (String(v.key || '').trim()) curVars[String(v.key).trim()] = v; });
    var added = [], removed = [], changed = [];
    Object.keys(curVars).forEach(function (k) { if (!prevVars[k]) added.push(k); });
    Object.keys(prevVars).forEach(function (k) { if (!curVars[k]) removed.push(k); });
    Object.keys(curVars).forEach(function (k) {
      var a = prevVars[k], b = curVars[k];
      if (!a) return;
      var secret = a.classification === 'secret' || b.classification === 'secret';
      if (a.value !== b.value || a.classification !== b.classification) changed.push(secret ? k + ' · ' + t('rdv.wiz.diffSecret') : k);
    });
    function sig(x) { return x.name || x.host || ''; }
    function collect(oldArr, newArr) {
      var o = {}, n = {};
      (oldArr || []).forEach(function (x) { if (sig(x)) o[sig(x)] = x; });
      (newArr || []).forEach(function (x) { if (sig(x)) n[sig(x)] = x; });
      var a = [], r = [], c = [];
      Object.keys(n).forEach(function (k) { if (!o[k]) a.push(k); });
      Object.keys(o).forEach(function (k) { if (!n[k]) r.push(k); });
      Object.keys(n).forEach(function (k) { if (o[k] && JSON.stringify(o[k]) !== JSON.stringify(n[k])) c.push(k); });
      return { a: a, r: r, c: c };
    }
    var srv = collect(prev.servers, cur.servers);
    var db = collect(prev.databases, cur.databases);
    [srv.a, db.a].forEach(function (arr) { added = added.concat(arr.map(function (n) { return String(n); })); });
    [srv.r, db.r].forEach(function (arr) { removed = removed.concat(arr.map(function (n) { return String(n); })); });
    [srv.c, db.c].forEach(function (arr) { changed = changed.concat(arr.map(function (n) { return String(n); })); });
    return { added: added, removed: removed, changed: changed };
  }

  function diffHtml(diff) {
    if (!diff) return '<div class="rdv-muted">' + esc(t('rdv.wiz.diffNone')) + '</div>';
    function chips(list) {
      return list.length ? list.map(function (x) { return '<span class="rdv-chip">' + esc(x) + '</span>'; }).join('') : '<span class="rdv-muted">—</span>';
    }
    return '<div class="rdv-diff-cols">' +
      '<div><div class="rdv-diff-label add">' + esc(t('rdv.wiz.diffAdded')) + '</div>' + chips(diff.added) + '</div>' +
      '<div><div class="rdv-diff-label remove">' + esc(t('rdv.wiz.diffRemoved')) + '</div>' + chips(diff.removed) + '</div>' +
      '<div><div class="rdv-diff-label change">' + esc(t('rdv.wiz.diffChanged')) + '</div>' + chips(diff.changed) + '</div>' +
    '</div>';
  }

  async function loadDiff() {
    var key = M.d.environment;
    if (M.diffKey === key) return;
    M.diffKey = key;
    var box = document.getElementById('rdvDiff');
    var prev = (st().releases || []).filter(function (r) {
      return r.environment === M.d.environment && ui().normStatus(r.status) !== 'draft';
    }).sort(function (a, b) {
      return ui().timeValue(b.createdAt || b.finishedAt) - ui().timeValue(a.createdAt || a.finishedAt);
    })[0];
    if (!prev) {
      if (box && document.body.contains(box)) box.innerHTML = '<div class="rdv-muted">' + esc(t('rdv.wiz.diffNone')) + '</div>';
      return;
    }
    try {
      var rel = await api().releases.get({ id: prev.id });
      M.diff = diffOf(rel || {}, M.d);
      box = document.getElementById('rdvDiff');
      if (box && document.body.contains(box)) box.innerHTML = diffHtml(M.diff);
    } catch (e) {
      box = document.getElementById('rdvDiff');
      if (box && document.body.contains(box)) box.innerHTML = '<div class="rdv-muted">' + esc(ui().errorText(e)) + '</div>';
    }
  }

  async function submit(draft) {
    if (M.busy) return;
    if (!validate(1) || !validateVars()) return;
    M.busy = true;
    M.el.querySelectorAll('.rdv-wizard-foot .rdv-btn').forEach(function (b) { b.disabled = true; });
    var d = M.d;
    var vars = d.vars.filter(function (v) { return String(v.key || '').trim(); }).map(function (v) {
      return { key: String(v.key).trim(), value: v.value, classification: v.classification };
    });
    var payload = {
      projectId: st().projectId,
      environment: d.environment,
      version: String(d.version || '').trim(),
      branch: String(d.branch || '').trim(),
      gitCommit: String(d.gitCommit || '').trim(),
      status: draft ? 'draft' : (d.status || 'succeeded'),
      summary: String(d.summary || '').trim(),
      envVars: vars,
      secretProfile: d.secretProfile || undefined,
      servers: d.servers,
      databases: d.databases,
      docRefs: d.docRefs.slice(),
      platform: d.platform || undefined,
      loginRequired: d.loginRequired,
      operator: d.operator || undefined,
      loginAccount: d.loginAccount || undefined,
      agentkitUsed: d.agentkitUsed,
      agentkitApp: d.agentkitApp || undefined,
      resources: Array.isArray(d.resources) ? d.resources : undefined,
      source: 'manual',
      draft: !!draft
    };
    try {
      await api().releases.save(payload);
      ui().toast(draft ? t('rdv.wiz.draftSaved') : t('rdv.wiz.done'));
      if (M.modal) M.modal.close();
      window.EngineeringView.refresh();
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
      M.busy = false;
      M.el.querySelectorAll('.rdv-wizard-foot .rdv-btn').forEach(function (b) { b.disabled = false; });
    }
  }

  window.ReleaseForm = { open: open };
})();
