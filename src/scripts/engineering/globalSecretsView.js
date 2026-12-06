// ============================================================
// globalSecretsView.js — 全局密钥总览（非项目级）
// 跨工程汇总同名同值密钥：搜索 / 显示全部 / 复制全部 / 同值多处一键更新。
// 仅在研发库解锁后加载；值只在本机渲染层使用，不写日志、不入审计。
// ============================================================
(function () {
  'use strict';

  var V = {
    el: null,
    items: [],
    groups: [],
    filter: '',
    onlyDup: false,
    revealed: false,
    shown: {},
    selected: {},
    busy: false
  };

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function audit(action) {
    try {
      api().secrets.audit({ action: action, projectId: '', environment: '', entryId: '', key: '*' })
        .catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  async function copyText(text) {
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

  function maskValue(value) {
    var s = String(value == null ? '' : value);
    if (!s) return '—';
    if (s.length <= 4) return '••••';
    return '••••' + s.slice(-4);
  }

  /** 按 类型 + 键名 + 字段 + 值 分组：同值多处即视为同一密钥 */
  function buildGroups(items) {
    var map = {};
    (items || []).forEach(function (item) {
      if (!item) return;
      var id = [item.kind, item.key, item.field, item.value].join('\u0000');
      if (!map[id]) {
        map[id] = {
          kind: item.kind, key: item.key, field: item.field,
          classification: item.classification, value: item.value,
          occurrences: []
        };
      }
      map[id].occurrences.push(item);
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) {
        return String(a.key).localeCompare(String(b.key)) || String(a.value).localeCompare(String(b.value));
      })
      .map(function (g, i) { g.gid = 'g' + i; return g; });
  }

  function visibleGroups() {
    var q = String(V.filter || '').trim().toLowerCase();
    return V.groups.filter(function (g) {
      if (V.onlyDup && g.occurrences.length < 2) return false;
      if (!q) return true;
      if (String(g.key).toLowerCase().indexOf(q) >= 0) return true;
      return g.occurrences.some(function (o) {
        return String(o.projectName || o.projectId || '').toLowerCase().indexOf(q) >= 0 ||
          String(o.environment || '').toLowerCase().indexOf(q) >= 0;
      });
    });
  }

  function locationsOf(g) {
    var seen = {};
    var list = [];
    g.occurrences.forEach(function (o) {
      var name = (o.projectName || o.projectId || '—') + ' · ' + (o.environment || 'production');
      if (seen[name]) return;
      seen[name] = true;
      list.push(name);
    });
    return list;
  }

  function rowHtml(g, idx) {
    var shown = !!V.shown[idx] || V.revealed;
    var locs = locationsOf(g);
    var badges = ui().badge(g.classification === 'secret' ? t('rdv.wiz.secret') : t('rdv.wiz.plain'),
      g.classification === 'secret' ? 'lock' : 'muted');
    if (g.kind === 'credential') badges += ui().badge(t('rdv.sec.credential'), 'info');
    if (g.occurrences.length > 1) badges += ui().badge(t('rdv.sec.dupBadge', { n: g.occurrences.length }), 'warn');
    return '<div class="rdv-gsec-row">' +
      '<span class="rdv-gsec-check"><input type="checkbox" data-gs-check="' + g.gid + '"' +
        (V.selected[g.gid] ? ' checked' : '') + ' aria-label="' + esc(g.key) + '"></span>' +
      '<span class="rdv-gsec-key"><span class="rdv-gsec-name">' + esc(g.key) + '</span>' + badges + '</span>' +
      '<span class="rdv-gsec-val" data-gs-val="' + idx + '" title="' + esc(shown ? g.value : '') + '">' +
        esc(shown ? (g.value || '—') : maskValue(g.value)) + '</span>' +
      '<span class="rdv-gsec-loc" title="' + esc(locs.join('，')) + '">' + esc(locs.join('，')) + '</span>' +
      '<span class="rdv-gsec-actions">' +
        '<button type="button" class="rdv-btn sm" data-gs-eye="' + idx + '">' + esc(shown ? t('rdv.hide') : t('rdv.reveal')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-gs-copy="' + idx + '">' + esc(t('rdv.copy')) + '</button>' +
        '<button type="button" class="rdv-btn sm primary" data-gs-update="' + idx + '">' + esc(t('rdv.sec.updateAll')) + '</button>' +
      '</span>' +
    '</div>';
  }

  function panelHtml() {
    var groups = visibleGroups();
    var head = '<div class="rdv-gsec-head rdv-muted">' +
      '<span></span>' +
      '<span>' + esc(t('rdv.sec.colKey')) + '</span>' +
      '<span>' + esc(t('rdv.sec.colValue')) + '</span>' +
      '<span>' + esc(t('rdv.sec.colLocations')) + '</span>' +
      '<span></span></div>';
    var rows = groups.length ? groups.map(rowHtml).join('') : ui().empty(t('rdv.sec.noMatch'));
    return '<div class="rdv-panel rdv-panel-flat">' + head + rows + '</div>';
  }

  function toolbarHtml() {
    var dupCount = V.groups.filter(function (g) { return g.occurrences.length > 1; }).length;
    return '<div class="rdv-toolbar rdv-gsec-toolbar">' +
      '<div class="rdv-gsec-toolbar-top">' +
        '<div class="rdv-toolbar-title">' + esc(t('rdv.sec.allTitle')) + '</div>' +
        '<span class="rdv-gsec-count">' + esc(t('rdv.sec.allCount', { keys: V.groups.length, dup: dupCount })) + '</span>' +
        '<div class="rdv-spacer"></div>' +
        '<button type="button" class="rdv-btn sm" data-gs-refresh>' + esc(t('rdv.refresh')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-gs-lock>' + esc(t('rdv.action.lock')) + '</button>' +
      '</div>' +
      '<div class="rdv-gsec-toolbar-main">' +
        '<input type="search" id="rdvGsSearch" class="rdv-input rdv-gsec-search" placeholder="' + esc(t('rdv.sec.searchAll')) + '" value="' + esc(V.filter) + '">' +
        '<button type="button" class="rdv-btn sm' + (V.onlyDup ? ' primary' : '') + '" data-gs-dup>' +
          esc(t('rdv.sec.onlyDup')) + '</button>' +
        '<div class="rdv-spacer"></div>' +
        '<div class="rdv-gsec-actions">' +
          '<button type="button" class="rdv-btn sm" data-gs-import>' + esc(t('rdv.sec.importBtn')) + '</button>' +
          '<button type="button" class="rdv-btn sm" data-gs-batch disabled>' + esc(t('rdv.sec.batchUpdate')) + '</button>' +
          '<button type="button" class="rdv-btn sm" data-gs-export>' + esc(t('rdv.sec.exportJson')) + '</button>' +
          '<span class="rdv-gsec-sep"></span>' +
          '<button type="button" class="rdv-btn sm" data-gs-reveal-all>' + esc(V.revealed ? t('rdv.sec.hideAll') : t('rdv.sec.showAll')) + '</button>' +
          '<button type="button" class="rdv-btn sm" data-gs-copy-all>' + esc(t('rdv.sec.copyAll')) + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function bindToolbar(el) {
    var search = el.querySelector('#rdvGsSearch');
    if (search) {
      search.addEventListener('input', function () {
        V.filter = search.value;
        var host = el.querySelector('#rdvGsPanel');
        if (host) { host.innerHTML = panelHtml(); bindRows(el, host); }
      });
    }
    var dup = el.querySelector('[data-gs-dup]');
    if (dup) dup.addEventListener('click', function () {
      V.onlyDup = !V.onlyDup;
      renderUnlocked(el);
    });
    var reveal = el.querySelector('[data-gs-reveal-all]');
    if (reveal) reveal.addEventListener('click', async function () {
      V.revealed = !V.revealed;
      V.shown = {};
      renderUnlocked(el);
      if (V.revealed) audit('reveal-all');
    });
    var copyAll = el.querySelector('[data-gs-copy-all]');
    if (copyAll) copyAll.addEventListener('click', async function () {
      var text = copyAllText();
      if (!text) { ui().toast(t('rdv.sec.empty')); return; }
      await copyText(text);
      audit('copy-all');
      ui().toast(t('rdv.sec.copyAllDone'));
    });
    var batch = el.querySelector('[data-gs-batch]');
    if (batch) batch.addEventListener('click', function () { openBatchUpdate(); });
    var importBtn = el.querySelector('[data-gs-import]');
    if (importBtn) importBtn.addEventListener('click', function () {
      if (window.GlobalSecretsImport) window.GlobalSecretsImport.open(function () { load(el); });
    });
    var exportBtn = el.querySelector('[data-gs-export]');
    if (exportBtn) exportBtn.addEventListener('click', function () { exportJson(); });
    var refresh = el.querySelector('[data-gs-refresh]');
    if (refresh) refresh.addEventListener('click', function () { load(el); });
    var lock = el.querySelector('[data-gs-lock]');
    if (lock) lock.addEventListener('click', async function () {
      try {
        await api().secrets.lock();
        ui().toast(t('rdv.sec.lockedToast'));
        render(el);
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
    });
    refreshBatchBtn(el);
  }

  function selectedGroups() {
    return V.groups.filter(function (g) { return !!V.selected[g.gid]; });
  }

  function refreshBatchBtn(el) {
    var btn = el.querySelector('[data-gs-batch]');
    if (!btn) return;
    var n = selectedGroups().length;
    btn.disabled = n === 0;
    btn.classList.toggle('primary', n > 0);
    btn.textContent = n ? t('rdv.sec.batchUpdateN', { n: n }) : t('rdv.sec.batchUpdate');
  }

  function copyAllText() {
    var sections = {};
    visibleGroups().forEach(function (g) {
      g.occurrences.forEach(function (o) {
        var loc = (o.projectName || o.projectId || '—') + ' / ' + (o.environment || 'production');
        if (!sections[loc]) sections[loc] = [];
        if (g.kind === 'credential') {
          sections[loc].push('# credential ' + g.key + ' (' + g.field + ')');
          sections[loc].push(String(g.value || ''));
        } else {
          sections[loc].push(String(g.key) + '=' + String(g.value == null ? '' : g.value));
        }
      });
    });
    return Object.keys(sections).map(function (loc) {
      return '# ' + loc + '\n' + sections[loc].join('\n');
    }).join('\n\n');
  }

  function bindRows(el, host) {
    host.querySelectorAll('[data-gs-check]').forEach(function (box) {
      box.addEventListener('change', function () {
        if (box.checked) V.selected[box.dataset.gsCheck] = true;
        else delete V.selected[box.dataset.gsCheck];
        refreshBatchBtn(el);
      });
    });
    host.querySelectorAll('[data-gs-eye]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = btn.dataset.gsEye;
        var val = host.querySelector('[data-gs-val="' + idx + '"]');
        var g = visibleGroups()[Number(idx)];
        if (!val || !g) return;
        var shown = !V.shown[idx] && !V.revealed;
        V.shown[idx] = shown;
        val.textContent = shown ? (g.value || '—') : maskValue(g.value);
        val.title = shown ? g.value : '';
        btn.textContent = shown ? t('rdv.hide') : t('rdv.reveal');
        if (shown) audit('reveal');
      });
    });
    host.querySelectorAll('[data-gs-copy]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var g = visibleGroups()[Number(btn.dataset.gsCopy)];
        if (!g) return;
        await copyText(String(g.value == null ? '' : g.value));
        audit('copy');
        ui().toast(t('rdv.copied'));
      });
    });
    host.querySelectorAll('[data-gs-update]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openUpdate(Number(btn.dataset.gsUpdate));
      });
    });
  }

  /** 勾选多条密钥后批量更新：同值时只填一个新值；混合值可按统一值或逐项填写 */
  function openBatchUpdate() {
    var picked = selectedGroups();
    if (!picked.length) return;
    var sameValue = picked.every(function (g) {
      return String(g.value == null ? '' : g.value) === String(picked[0].value == null ? '' : picked[0].value);
    });
    var totalOcc = picked.reduce(function (n, g) { return n + g.occurrences.length; }, 0);
    var desc = sameValue
      ? t('rdv.sec.batchSameDesc', { keys: picked.length, n: totalOcc })
      : t('rdv.sec.batchMixedDesc', { keys: picked.length, n: totalOcc });

    var rows = picked.map(function (g) {
      return '<div class="rdv-gsec-batch-row">' +
        '<div class="rdv-gsec-batch-key"><span class="rdv-gsec-name">' + esc(g.key) + '</span>' +
          '<span class="rdv-muted">' + esc(locationsOf(g).join('，')) + '</span></div>' +
        '<input type="password" class="rdv-input" data-gs-batch-input="' + g.gid + '" autocomplete="new-password" placeholder="' + esc(t('rdv.sec.batchKeep')) + '">' +
      '</div>';
    }).join('');

    var body = '<p class="rdv-muted rdv-gsec-hint">' + esc(desc) + '</p>' +
      '<label class="rdv-field"><span>' + esc(t('rdv.sec.unifiedValue')) + '</span>' +
        '<input type="password" id="rdvGsUnifiedValue" class="rdv-input" autocomplete="new-password" placeholder="' +
          esc(sameValue ? t('rdv.sec.newValue') : t('rdv.sec.unifiedPlaceholder')) + '"></label>' +
      '<label class="rdv-check"><input type="checkbox" id="rdvGsBatchShow"><span>' + esc(t('rdv.sec.showValue')) + '</span></label>' +
      (sameValue ? '' : '<div class="rdv-section-title">' + esc(t('rdv.sec.perKeyValues')) + '</div>' + rows);

    var m = ui().modal({
      title: t('rdv.sec.batchUpdate'), body: body, wide: true,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.confirm'), primary: true, onClick: async function (close, overlay, btn) {
          if (V.busy) return;
          var unifiedInput = overlay.querySelector('#rdvGsUnifiedValue');
          var unified = unifiedInput ? unifiedInput.value : '';
          var plans = [];
          if (unified !== '') {
            var allTargets = [];
            picked.forEach(function (g) {
              g.occurrences.forEach(function (o) {
                allTargets.push({ entryId: o.entryId, kind: o.kind, key: o.key, field: o.field });
              });
            });
            plans.push({ targets: allTargets, value: unified });
          } else if (!sameValue) {
            picked.forEach(function (g) {
              var input = overlay.querySelector('[data-gs-batch-input="' + g.gid + '"]');
              var value = input ? input.value : '';
              if (value === '') return;
              plans.push({
                value: value,
                targets: g.occurrences.map(function (o) {
                  return { entryId: o.entryId, kind: o.kind, key: o.key, field: o.field };
                })
              });
            });
          }
          if (!plans.length) { ui().toast(t('rdv.sec.batchEmpty'), 'error'); return; }
          V.busy = true; btn.disabled = true;
          var total = 0;
          try {
            for (var i = 0; i < plans.length; i += 1) {
              var res = await api().secrets.update({ targets: plans[i].targets, value: plans[i].value });
              total += res && Array.isArray(res.updated) ? res.updated.length : 0;
            }
            close();
            ui().toast(t('rdv.sec.updatedAll', { n: total }));
            load(V.el);
          } catch (e) {
            btn.disabled = false;
            ui().toast(ui().errorText(e), 'error');
          } finally {
            V.busy = false;
          }
        } }
      ]
    });

    var show = m.el.querySelector('#rdvGsBatchShow');
    if (show) show.addEventListener('change', function () {
      var type = show.checked ? 'text' : 'password';
      m.el.querySelectorAll('#rdvGsUnifiedValue, [data-gs-batch-input]').forEach(function (input) {
        input.type = type;
      });
    });
  }

  /** 导出当前筛选结果为 JSON（含明文值，由用户主动触发） */
  async function exportJson() {
    var items = [];
    visibleGroups().forEach(function (g) {
      g.occurrences.forEach(function (o) {
        items.push({
          projectId: o.projectId || '', projectName: o.projectName || '',
          environment: o.environment || 'production', kind: g.kind,
          key: g.key, field: g.field, classification: g.classification,
          value: String(g.value == null ? '' : g.value),
          version: o.version || 0, updatedAt: o.updatedAt || ''
        });
      });
    });
    if (!items.length) { ui().toast(t('rdv.sec.empty')); return; }
    var stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    try {
      var res = await api().secrets.exportJson({
        filename: 'memora-secrets-all-' + stamp + '.json',
        data: { exportedAt: new Date().toISOString(), total: items.length, items: items }
      });
      if (res && res.canceled) return;
      audit('export-json');
      ui().toast(t('rdv.sec.exportedJson', { n: items.length }));
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
    }
  }

  function openUpdate(idx) {
    var g = visibleGroups()[idx];
    if (!g) return;
    var locs = g.occurrences.map(function (o) {
      return '<div class="rdv-gsec-occ"><span>' + esc(o.projectName || o.projectId || '—') + '</span>' +
        '<span class="rdv-muted">' + esc(o.environment || 'production') + '</span></div>';
    }).join('');
    var body = '<p class="rdv-gsec-update-desc">' + esc(t('rdv.sec.updateDesc', { key: g.key, n: g.occurrences.length })) + '</p>' +
      '<div class="rdv-gsec-occ-list">' + locs + '</div>' +
      '<label class="rdv-field"><span>' + esc(t('rdv.sec.newValue')) + '</span>' +
        '<input type="password" id="rdvGsNewValue" class="rdv-input" autocomplete="new-password"></label>' +
      '<label class="rdv-check"><input type="checkbox" id="rdvGsShowValue"><span>' + esc(t('rdv.sec.showValue')) + '</span></label>' +
      '<p class="rdv-muted rdv-gsec-hint">' + esc(t('rdv.sec.updateHint')) + '</p>';
    var m = ui().modal({
      title: t('rdv.sec.updateAll'),
      body: body,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.confirm'), primary: true, onClick: async function (close, overlay, btn) {
          var input = overlay.querySelector('#rdvGsNewValue');
          var value = input ? input.value : '';
          if (value === '') { ui().toast(t('rdv.sec.valueRequired'), 'error'); return; }
          if (V.busy) return;
          V.busy = true; btn.disabled = true;
          try {
            var targets = g.occurrences.map(function (o) {
              return { entryId: o.entryId, kind: o.kind, key: o.key, field: o.field };
            });
            var res = await api().secrets.update({ targets: targets, value: value });
            var n = res && Array.isArray(res.updated) ? res.updated.length : 0;
            close();
            ui().toast(t('rdv.sec.updatedAll', { n: n }));
            load(V.el);
          } catch (e) {
            btn.disabled = false;
            ui().toast(ui().errorText(e), 'error');
          } finally {
            V.busy = false;
          }
        } }
      ]
    });
    var box = m.el.querySelector('#rdvGsShowValue');
    var input = m.el.querySelector('#rdvGsNewValue');
    if (box && input) box.addEventListener('change', function () {
      input.type = box.checked ? 'text' : 'password';
    });
  }

  function renderUnlocked(el) {
    el.innerHTML = toolbarHtml() + '<div id="rdvGsPanel">' + panelHtml() + '</div>';
    bindToolbar(el);
    var host = el.querySelector('#rdvGsPanel');
    if (host) bindRows(el, host);
  }

  async function load(el) {
    el.innerHTML = ui().loading();
    try {
      var items = await api().secrets.overview();
      V.items = Array.isArray(items) ? items : [];
      V.groups = buildGroups(V.items);
      V.revealed = false;
      V.shown = {};
      V.selected = {};
      renderUnlocked(el);
    } catch (e) {
      el.innerHTML = '<div class="rdv-card rdv-phase-card"><p class="rdv-phase-desc">' + esc(ui().errorText(e)) + '</p>' +
        '<button type="button" class="rdv-btn primary" id="rdvGsRetry">' + esc(t('rdv.retry')) + '</button></div>';
      var retry = el.querySelector('#rdvGsRetry');
      if (retry) retry.addEventListener('click', function () { render(el); });
    }
  }

  async function render(el) {
    V.el = el;
    el.innerHTML = ui().loading();
    var status = null;
    try {
      status = await api().secrets.status();
      st().secretsStatus = status;
    } catch (e) {
      el.innerHTML = '<div class="rdv-card rdv-phase-card"><p class="rdv-phase-desc">' + esc(ui().errorText(e)) + '</p>' +
        '<button type="button" class="rdv-btn primary" id="rdvGsRetry">' + esc(t('rdv.retry')) + '</button></div>';
      var retry = el.querySelector('#rdvGsRetry');
      if (retry) retry.addEventListener('click', function () { render(el); });
      return;
    }
    if (!status || !status.initialized || !status.unlocked) {
      return window.SecretsGate.render(el, status, function () { render(el); });
    }
    await load(el);
  }

  window.GlobalSecretsView = { render: render };
})();
