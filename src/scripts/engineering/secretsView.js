// ============================================================
// secretsView.js — 密钥标签：初始化 / 解锁门 / 档案列表 / 详情（掩码、复制、审计）
// 完整值只经 secrets.get 获取；复制 30 秒后清空剪贴板。
// ============================================================
(function () {
  'use strict';

  var V = { busy: false, values: {}, keys: {}, entry: null, revealedAll: false };
  var E = null;

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function audit(action, key, entry) {
    try {
      api().secrets.audit({
        action: action, projectId: st().projectId,
        environment: entry && entry.environment, entryId: entry && entry.entryId, key: key || ''
      }).catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  async function render(el) {
    el.innerHTML = ui().loading();
    var status = null;
    try {
      status = await api().secrets.status();
      st().secretsStatus = status;
    } catch (e) {
      el.innerHTML = '<div class="rdv-card rdv-phase-card"><p class="rdv-phase-desc">' + esc(ui().errorText(e)) + '</p>' +
        '<button type="button" class="rdv-btn primary" id="rdvSecRetry">' + esc(t('rdv.retry')) + '</button></div>';
      var retry = el.querySelector('#rdvSecRetry');
      if (retry) retry.addEventListener('click', function () { render(el); });
      return;
    }
    if (!status || !status.initialized || !status.unlocked) {
      return window.SecretsGate.render(el, status, function () { window.EngineeringView.refresh(); });
    }
    return renderUnlocked(el, status);
  }

  function cardHtml(item) {
    var source = ui().sourceMeta(item.source);
    return '<button type="button" class="rdv-sec-card" data-entry="' + esc(item.entryId) + '">' +
      '<div class="rdv-sec-card-head">' + ui().badge(ui().envLabel(item.environment), 'info') +
        '<span class="rdv-sec-ver">v' + esc(item.version || 1) + '</span></div>' +
      '<div class="rdv-sec-card-meta">' + esc(t('rdv.sec.varCount', { n: item.varCount || 0 })) +
        ' · ' + esc(t('rdv.sec.secretCount', { n: item.secretCount || 0 })) + '</div>' +
      '<div class="rdv-sec-card-foot"><span class="rdv-muted">' + esc(ui().fmtTime(item.updatedAt)) + '</span>' +
        ui().badge(source.label, 'muted') + '</div>' +
    '</button>';
  }

  function auditHtml() {
    var list = (st().audit || []).filter(function (a) {
      return !a.projectId || a.projectId === st().projectId;
    }).slice(0, 8);
    var rows = list.length ? list.map(function (a) {
      return '<div class="rdv-audit-row"><span class="rdv-audit-action">' + esc(a.action || '') + '</span>' +
        '<span>' + esc(ui().envLabel(a.environment)) + '</span>' +
        '<span class="rdv-muted">' + esc(a.key || '') + '</span>' +
        '<span class="rdv-muted">' + esc(ui().fmtTime(a.createdAt || a.at)) + '</span></div>';
    }).join('') : '<div class="rdv-muted">' + esc(t('rdv.sec.auditEmpty')) + '</div>';
    return '<div class="rdv-card rdv-panel"><div class="rdv-panel-head"><h3 class="rdv-panel-title">' + esc(t('rdv.sec.audit')) + '</h3></div>' +
      '<div class="rdv-panel-body">' + rows + '</div></div>';
  }

  function renderUnlocked(el) {
    var list = st().secretList || [];
    el.innerHTML = '<div class="rdv-toolbar"><div class="rdv-toolbar-title">' + esc(t('rdv.sec.title')) + '</div><div class="rdv-spacer"></div>' +
      '<button type="button" class="rdv-btn" data-act="sec-rescan-env">' + esc(t('rdv.sec.rescanEnv')) + '</button>' +
      '<button type="button" class="rdv-btn primary" data-act="sec-new">' + esc(t('rdv.sec.newEntry')) + '</button>' +
      '<button type="button" class="rdv-btn" data-act="sec-lock">' + esc(t('rdv.action.lock')) + '</button></div>' +
      (list.length ? '<div class="rdv-sec-grid">' + list.map(cardHtml).join('') + '</div>' : ui().empty(t('rdv.sec.empty'))) +
      auditHtml();
    el.querySelectorAll('[data-entry]').forEach(function (b) {
      b.addEventListener('click', function () { openDetail(b.dataset.entry); });
    });
    var add = el.querySelector('[data-act="sec-new"]');
    if (add) add.addEventListener('click', openNewEntry);
    var rescan = el.querySelector('[data-act="sec-rescan-env"]');
    if (rescan) rescan.addEventListener('click', function () { rescanEnv(); });
    var lock = el.querySelector('[data-act="sec-lock"]');
    if (lock) lock.addEventListener('click', async function () {
      if (V.busy) return;
      V.busy = true; lock.disabled = true;
      try {
        await api().secrets.lock();
        ui().toast(t('rdv.sec.lockedToast'));
        await window.EngineeringView.refresh();
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      } finally {
        V.busy = false;
        if (lock.isConnected) lock.disabled = false;
      }
    });
  }

  function secretRow(idx, label) {
    V.keys[idx] = label;
    return '<div class="rdv-secret-row"><span class="rdv-secret-key">' + esc(label) + '</span>' +
      '<span class="rdv-secret-val" data-secret="' + esc(idx) + '" data-shown="0">' + esc(t('rdv.sec.masked')) + '</span>' +
      '<button type="button" class="rdv-btn sm" data-act="sec-eye" data-idx="' + esc(idx) + '">' + esc(t('rdv.reveal')) + '</button>' +
      '<button type="button" class="rdv-btn sm" data-act="sec-copy" data-idx="' + esc(idx) + '">' + esc(t('rdv.copy')) + '</button></div>';
  }

  async function copySecretText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        setTimeout(function () { try { navigator.clipboard.writeText(''); } catch (e) { /* ignore */ } }, 30000);
        return true;
      }
      if (window.electronAPI && window.electronAPI.writeClipboardText) {
        await window.electronAPI.writeClipboardText(text);
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  /** 把整份档案拼成 .env 风格文本；凭证以注释块附在末尾 */
  function entryCopyText(entry) {
    var lines = [];
    (entry.vars || []).forEach(function (v) {
      if (v && v.key) lines.push(String(v.key) + '=' + String(v.value == null ? '' : v.value));
    });
    (entry.credentials || []).forEach(function (c) {
      if (!c) return;
      var label = [c.name, c.type, c.username].filter(Boolean).join(' · ') || 'credential';
      var val = c.password || c.privateKey || c.connectionString || '';
      lines.push('# credential: ' + label);
      lines.push(String(val));
    });
    return lines.join('\n');
  }

  function detailHtml(entry) {
    V.values = {};
    V.keys = {};
    V.revealedAll = false;
    var vars = entry.vars || [];
    var creds = entry.credentials || [];
    var varsHtml = vars.length ? vars.map(function (v, i) {
      var idx = 'v' + i;
      V.values[idx] = v.value == null ? '' : String(v.value);
      return secretRow(idx, v.key);
    }).join('') : '<div class="rdv-muted">—</div>';
    var credHtml = creds.length ? creds.map(function (c, i) {
      var idx = 'c' + i;
      V.values[idx] = String(c.password || c.privateKey || c.connectionString || '');
      return secretRow(idx, [c.name, c.type, c.username].filter(Boolean).join(' · '));
    }).join('') : '<div class="rdv-muted">—</div>';
    return '<div class="rdv-detail-meta">' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.sec.env')) + '</span><span class="rdv-kv-value">' + ui().badge(ui().envLabel(entry.environment), 'info') + '</span></div>' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.sec.version')) + '</span><span class="rdv-kv-value">v' + esc(entry.version || 1) + '</span></div>' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.sec.updated')) + '</span><span class="rdv-kv-value">' + esc(ui().fmtTime(entry.updatedAt || entry.createdAt)) + '</span></div>' +
        '<div class="rdv-kv"><span class="rdv-kv-label">' + esc(t('rdv.sec.source')) + '</span><span class="rdv-kv-value">' + ui().badge(ui().sourceMeta(entry.source).label, 'muted') + '</span></div>' +
      '</div>' +
      '<div class="rdv-sec-detail-actions">' +
        '<button type="button" class="rdv-btn sm" data-act="sec-reveal-all">' + esc(t('rdv.sec.showAll')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-act="sec-copy-all">' + esc(t('rdv.sec.copyAll')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-act="sec-export-json">' + esc(t('rdv.sec.exportJson')) + '</button>' +
      '</div>' +
      '<div class="rdv-section-title">' + esc(t('rdv.wiz.vars')) + '</div>' + varsHtml +
      '<div class="rdv-section-title">' + esc(t('rdv.sec.credentials')) + '</div>' + credHtml;
  }

  /** 导出单份档案为 JSON（值经用户主动触发，主进程弹保存框） */
  async function exportEntryJson() {
    var entry = V.entry || {};
    var vars = Array.isArray(entry.vars) ? entry.vars : [];
    var credentials = Array.isArray(entry.credentials) ? entry.credentials : [];
    var stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    var safeName = String(entry.projectName || entry.projectId || 'project').replace(/[^\w.-]+/g, '-');
    try {
      var res = await api().secrets.exportJson({
        filename: 'memora-secrets-' + safeName + '-' + (entry.environment || 'production') + '-' + stamp + '.json',
        projectId: entry.projectId || '',
        environment: entry.environment || '',
        data: {
          exportedAt: new Date().toISOString(),
          projectId: entry.projectId || '',
          projectName: entry.projectName || '',
          environment: entry.environment || 'production',
          version: entry.version || 0,
          vars: vars,
          credentials: credentials
        }
      });
      if (res && res.canceled) return;
      audit('export-json', '*', entry);
      ui().toast(t('rdv.sec.exportedJson', { n: vars.length + credentials.length }));
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
    }
  }

  async function openDetail(entryId) {
    if (!entryId) return;
    var m = ui().modal({
      title: t('rdv.sec.detail'), body: ui().loading(), wide: true,
      actions: [
        { label: t('rdv.sec.deleteProfile'), danger: true, onClick: async function (close) {
          var entry = V.entry || {};
          if (!entry.projectId) return;
          var ok = await ui().confirm(t('rdv.sec.deleteProfile'), t('rdv.sec.deleteConfirm', { env: ui().envLabel(entry.environment) }));
          if (!ok) return;
          try {
            var res = await api().secrets.remove({ projectId: entry.projectId, environments: [entry.environment] });
            close();
            ui().toast(t('rdv.sec.deleted', { n: (res && res.deleted) || 0 }));
            window.EngineeringView.refresh();
          } catch (e) {
            ui().toast(ui().errorText(e), 'error');
          }
        } },
        { label: t('rdv.close'), onClick: function (close) { close(); } }
      ]
    });
    try {
      var entry = await api().secrets.get({ entryId: entryId });
      if (!entry) { m.close(); return; }
      V.entry = entry;
      var body = m.el.querySelector('.rdv-modal-body');
      if (body) body.innerHTML = detailHtml(entry);
      bindDetail(m.el);
    } catch (e) {
      m.close();
      ui().toast(ui().errorText(e), 'error');
    }
  }

  function bindDetail(overlay) {
    overlay.querySelectorAll('[data-act="sec-eye"]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var idx = btn.dataset.idx;
        var val = overlay.querySelector('[data-secret="' + idx + '"]');
        if (!val) return;
        if (val.dataset.shown === '1') {
          val.textContent = t('rdv.sec.masked');
          val.dataset.shown = '0';
          btn.textContent = t('rdv.reveal');
          return;
        }
        val.textContent = V.values[idx] || '';
        val.dataset.shown = '1';
        btn.textContent = t('rdv.hide');
        audit('reveal', V.keys[idx] || '', V.entry || {});
      });
    });    overlay.querySelectorAll('[data-act="sec-copy"]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var text = V.values[btn.dataset.idx] || '';
        await copySecretText(text);
        audit('copy', V.keys[btn.dataset.idx] || '', V.entry || {});
        ui().toast(t('rdv.copied'));
      });
    });
    var revealAll = overlay.querySelector('[data-act="sec-reveal-all"]');
    if (revealAll) revealAll.addEventListener('click', async function () {
      V.revealedAll = !V.revealedAll;
      overlay.querySelectorAll('[data-secret]').forEach(function (val) {
        var idx = val.dataset.secret;
        val.textContent = V.revealedAll ? (V.values[idx] || '') : t('rdv.sec.masked');
        val.dataset.shown = V.revealedAll ? '1' : '0';
      });
      overlay.querySelectorAll('[data-act="sec-eye"]').forEach(function (btn) {
        btn.textContent = V.revealedAll ? t('rdv.hide') : t('rdv.reveal');
      });
      if (V.revealedAll) audit('reveal-all', '*', V.entry || {});
    });
    var copyAll = overlay.querySelector('[data-act="sec-copy-all"]');
    if (copyAll) copyAll.addEventListener('click', async function () {
      await copySecretText(entryCopyText(V.entry || {}));
      audit('copy-all', '*', V.entry || {});
      ui().toast(t('rdv.sec.copyAllDone'));
    });
    var exportBtn = overlay.querySelector('[data-act="sec-export-json"]');
    if (exportBtn) exportBtn.addEventListener('click', function () { exportEntryJson(); });
  }

  function editorHtml() {
    var vars = E.vars.map(function (v, i) {
      return '<div class="rdv-var-row">' +
        '<input data-sec-var="' + i + '" data-secv="key" placeholder="' + esc(t('rdv.wiz.key')) + '" value="' + esc(v.key) + '">' +
        '<input data-sec-var="' + i + '" data-secv="value" placeholder="' + esc(t('rdv.wiz.value')) + '" value="' + esc(v.value) + '">' +
        '<select data-sec-var="' + i + '" data-secv="classification">' +
          '<option value="plain"' + (v.classification === 'plain' ? ' selected' : '') + '>' + esc(t('rdv.wiz.plain')) + '</option>' +
          '<option value="secret"' + (v.classification === 'secret' ? ' selected' : '') + '>' + esc(t('rdv.wiz.secret')) + '</option>' +
        '</select>' +
        '<button type="button" class="rdv-x" data-sec-act="del-var" data-index="' + i + '">×</button></div>';
    }).join('');
    var creds = E.credentials.map(function (c, i) {
      return '<div class="rdv-res-edit">' +
        '<input data-sec-cred="' + i + '" data-secc="name" placeholder="' + esc(t('rdv.sec.credName')) + '" value="' + esc(c.name || '') + '">' +
        '<input data-sec-cred="' + i + '" data-secc="type" placeholder="' + esc(t('rdv.sec.credType')) + '" value="' + esc(c.type || '') + '">' +
        '<input data-sec-cred="' + i + '" data-secc="username" placeholder="' + esc(t('rdv.sec.credUser')) + '" value="' + esc(c.username || '') + '">' +
        '<input data-sec-cred="' + i + '" data-secc="password" type="password" placeholder="' + esc(t('rdv.sec.credValue')) + '" value="' + esc(c.password || '') + '">' +
        '<button type="button" class="rdv-x" data-sec-act="del-cred" data-index="' + i + '">×</button></div>';
    }).join('');
    return '<label class="rdv-field"><span>' + esc(t('rdv.sec.env')) + '</span><select id="rdvSecEnv">' +
        ['dev', 'stg', 'prod'].map(function (e) {
          return '<option value="' + e + '"' + (E.environment === e ? ' selected' : '') + '>' + esc(ui().envLabel(e)) + '</option>';
        }).join('') + '</select></label>' +
      '<div class="rdv-section-title">' + esc(t('rdv.wiz.vars')) + '</div><div id="rdvSecVarRows">' + vars + '</div>' +
      '<button type="button" class="rdv-btn sm" data-sec-act="add-var">＋ ' + esc(t('rdv.wiz.addVar')) + '</button>' +
      '<div class="rdv-section-title">' + esc(t('rdv.sec.credentials')) + '</div><div id="rdvSecCredRows">' + creds + '</div>' +
      '<button type="button" class="rdv-btn sm" data-sec-act="add-cred">＋ ' + esc(t('rdv.sec.addCred')) + '</button>';
  }

  function bindEditor(overlay) {
    overlay.querySelectorAll('[data-sec-var]').forEach(function (input) {
      function update() {
        var row = E.vars[Number(input.dataset.secVar)];
        if (row) row[input.dataset.secv] = input.value;
      }
      input.addEventListener('input', update);
      input.addEventListener('change', update);
    });
    overlay.querySelectorAll('[data-sec-cred]').forEach(function (input) {
      input.addEventListener('input', function () {
        var row = E.credentials[Number(input.dataset.secCred)];
        if (row) row[input.dataset.secc] = input.value;
      });
    });
    var env = overlay.querySelector('#rdvSecEnv');
    if (env) env.addEventListener('change', function () { E.environment = env.value; });
    overlay.querySelectorAll('[data-sec-act]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.dataset.secAct;
        if (act === 'add-var') { E.vars.push({ key: '', value: '', classification: 'plain' }); rerenderEditor(overlay); }
        else if (act === 'del-var') { E.vars.splice(Number(btn.dataset.index), 1); rerenderEditor(overlay); }
        else if (act === 'add-cred') { E.credentials.push({ name: '', type: '', username: '', password: '' }); rerenderEditor(overlay); }
        else if (act === 'del-cred') { E.credentials.splice(Number(btn.dataset.index), 1); rerenderEditor(overlay); }
      });
    });
  }

  function rerenderEditor(overlay) {
    var host = overlay.querySelector('#rdvSecEditor');
    if (!host) return;
    host.innerHTML = editorHtml();
    bindEditor(overlay);
  }

  function openNewEntry() {
    E = { environment: 'dev', vars: [{ key: '', value: '', classification: 'plain' }], credentials: [] };
    var body = '<div id="rdvSecEditor">' + editorHtml() + '</div>';
    var m = ui().modal({
      title: t('rdv.sec.newEntry'), body: body, wide: true,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.save'), primary: true, onClick: async function (close, overlay, btn) {
          var project = st().project();
          if (!project) return;
          var vars = E.vars.filter(function (v) { return String(v.key || '').trim(); }).map(function (v) {
            return { key: String(v.key).trim(), value: v.value, classification: v.classification };
          });
          var credentials = E.credentials.filter(function (c) { return String(c.name || '').trim(); });
          btn.disabled = true;
          try {
            await api().secrets.save({
              projectId: project.id, projectName: project.name, environment: E.environment,
              vars: vars, credentials: credentials, source: 'manual'
            });
            close();
            ui().toast(t('rdv.sec.entrySaved'));
            window.EngineeringView.refresh();
          } catch (e) {
            btn.disabled = false;
            ui().toast(ui().errorText(e), 'error');
          }
        } }
      ]
    });
    bindEditor(m.el);
  }

  window.SecretsView = { render: render, openDetail: openDetail };
})();
