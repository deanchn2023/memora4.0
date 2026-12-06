// ============================================================
// globalPasswordsView.js — 全部密码（非项目级）
// CSV 导入 / 导出、按名称/网址/用户名查询；密码默认掩码。
// 仅在研发库解锁后加载；密码只在本机渲染层使用，不写日志、不入审计。
// ============================================================
(function () {
  'use strict';

  var V = {
    el: null,
    items: [],
    version: 0,
    updatedAt: '',
    filter: '',
    shown: {},
    hidden: {},
    revealed: false,
    busy: false
  };

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function audit(action) {
    try {
      api().passwords.audit({ action: action }).catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  function nativeWrite(text) {
    if (window.electronAPI && typeof window.electronAPI.writeClipboardText === 'function') {
      return window.electronAPI.writeClipboardText(text);
    }
    return null;
  }

  async function copyText(text) {
    var via = '';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        via = 'navigator';
      }
    } catch (e) { /* 降级到 Electron 主进程剪贴板 */ }
    if (!via && window.electronAPI && typeof window.electronAPI.writeClipboardText === 'function') {
      try {
        await nativeWrite(text);
        via = 'electron';
      } catch (e) { /* ignore */ }
    }
    if (!via) return false;
    setTimeout(function () {
      try {
        if (via === 'electron') {
          var p = nativeWrite('');
          if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText('').catch(function () { /* ignore */ });
        }
      } catch (e) { /* ignore */ }
    }, 30000);
    return true;
  }

  function mask(v) {
    var s = String(v == null ? '' : v);
    if (!s) return '—';
    if (s.length <= 4) return '••••';
    return '••••' + s.slice(-4);
  }

  function visibleItems() {
    var q = String(V.filter || '').trim().toLowerCase();
    if (!q) return V.items;
    return V.items.filter(function (item) {
      return String(item.name || '').toLowerCase().indexOf(q) >= 0 ||
        String(item.url || '').toLowerCase().indexOf(q) >= 0 ||
        String(item.username || '').toLowerCase().indexOf(q) >= 0 ||
        String(item.note || '').toLowerCase().indexOf(q) >= 0;
    });
  }

  function rowHtml(item, idx, hasNotes) {
    var shown = V.revealed ? !V.hidden[item.id] : !!V.shown[item.id];
    return '<div class="rdv-pwd-row">' +
      '<span class="rdv-pwd-name" title="' + esc(item.name || '') + '">' + esc(item.name || '—') + '</span>' +
      '<span class="rdv-pwd-url" title="' + esc(item.url || '') + '">' + esc(item.url || '—') + '</span>' +
      '<span class="rdv-pwd-user" title="' + esc(item.username || '') + '">' + esc(item.username || '—') + '</span>' +
      '<span class="rdv-pwd-val" data-pwd-val="' + esc(item.id) + '" title="' + esc(shown ? item.password : '') + '">' +
        esc(shown ? (item.password || '—') : mask(item.password)) + '</span>' +
      (hasNotes
        ? '<span class="rdv-pwd-note" title="' + esc(item.note || '') + '">' + esc(item.note || '—') + '</span>'
        : '') +
      '<span class="rdv-pwd-actions">' +
        '<button type="button" class="rdv-btn sm" data-pwd-eye="' + idx + '">' + esc(shown ? t('rdv.hide') : t('rdv.reveal')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-pwd-copy="' + idx + '">' + esc(t('rdv.copy')) + '</button>' +
        '<button type="button" class="rdv-btn sm danger" data-pwd-del="' + idx + '">' + esc(t('rdv.delete')) + '</button>' +
      '</span>' +
    '</div>';
  }

  function panelHtml() {
    var items = visibleItems();
    var hasNotes = V.items.some(function (item) { return String(item.note || '').trim() !== ''; });
    var head = '<div class="rdv-pwd-head rdv-muted">' +
      '<span>' + esc(t('rdv.pwd.colName')) + '</span>' +
      '<span>' + esc(t('rdv.pwd.colUrl')) + '</span>' +
      '<span>' + esc(t('rdv.pwd.colUsername')) + '</span>' +
      '<span>' + esc(t('rdv.pwd.colPassword')) + '</span>' +
      (hasNotes ? '<span>' + esc(t('rdv.pwd.colNote')) + '</span>' : '') +
      '<span>' + esc(t('rdv.pwd.colActions')) + '</span></div>';
    var body = items.length
      ? items.map(function (item, idx) { return rowHtml(item, idx, hasNotes); }).join('')
      : ui().empty(V.items.length ? t('rdv.pwd.noMatch') : t('rdv.pwd.empty'));
    return '<div class="rdv-panel rdv-panel-flat rdv-pwd-panel' + (hasNotes ? ' has-note' : '') + '">' + head + body + '</div>';
  }

  function toolbarHtml() {
    return '<div class="rdv-toolbar rdv-gsec-toolbar rdv-pwd-toolbar">' +
      '<div class="rdv-gsec-toolbar-top">' +
        '<div class="rdv-toolbar-title">' + esc(t('rdv.pwd.allTitle')) + '</div>' +
        '<span class="rdv-gsec-count">' + esc(t('rdv.pwd.count', { n: V.items.length, v: V.version })) + '</span>' +
        '<div class="rdv-spacer"></div>' +
        '<button type="button" class="rdv-btn sm" data-pwd-refresh>' + esc(t('rdv.refresh')) + '</button>' +
        '<button type="button" class="rdv-btn sm" data-pwd-lock>' + esc(t('rdv.action.lock')) + '</button>' +
      '</div>' +
      '<div class="rdv-gsec-toolbar-main">' +
        '<input type="search" id="rdvPwdSearch" class="rdv-input rdv-gsec-search" placeholder="' +
          esc(t('rdv.pwd.search')) + '" value="' + esc(V.filter) + '">' +
        '<div class="rdv-spacer"></div>' +
        '<div class="rdv-gsec-actions">' +
          '<button type="button" class="rdv-btn sm' + (V.revealed ? ' primary' : '') + '" data-pwd-reveal-all>' +
            esc(V.revealed ? t('rdv.pwd.hideAll') : t('rdv.pwd.showAll')) + '</button>' +
          '<span class="rdv-gsec-sep"></span>' +
          '<button type="button" class="rdv-btn sm primary" data-pwd-import>' + esc(t('rdv.pwd.importBtn')) + '</button>' +
          '<button type="button" class="rdv-btn sm" data-pwd-export>' + esc(t('rdv.pwd.exportBtn')) + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="rdv-pwd-notice">' + esc(t('rdv.pwd.hint')) + '</div>' +
    '</div>';
  }

  function bindToolbar(el) {
    var search = el.querySelector('#rdvPwdSearch');
    if (search) {
      search.addEventListener('input', function () {
        V.filter = search.value;
        var host = el.querySelector('#rdvPwdPanel');
        if (host) { host.innerHTML = panelHtml(); bindRows(el, host); }
      });
    }
    var refresh = el.querySelector('[data-pwd-refresh]');
    if (refresh) refresh.addEventListener('click', function () { load(el); });
    var lock = el.querySelector('[data-pwd-lock]');
    if (lock) lock.addEventListener('click', async function () {
      try {
        await api().secrets.lock();
        ui().toast(t('rdv.sec.lockedToast'));
        render(el);
      } catch (e) {
        ui().toast(ui().errorText(e), 'error');
      }
    });
    var importBtn = el.querySelector('[data-pwd-import]');
    if (importBtn) importBtn.addEventListener('click', function () { importCsv(el); });
    var exportBtn = el.querySelector('[data-pwd-export]');
    if (exportBtn) exportBtn.addEventListener('click', function () { exportCsv(); });
    var revealAll = el.querySelector('[data-pwd-reveal-all]');
    if (revealAll) revealAll.addEventListener('click', function () {
      V.revealed = !V.revealed;
      V.shown = {};
      V.hidden = {};
      renderUnlocked(el);
      if (V.revealed) audit('passwords-reveal-all');
    });
  }

  function bindRows(el, host) {
    host.querySelectorAll('[data-pwd-eye]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var item = visibleItems()[Number(btn.dataset.pwdEye)];
        if (!item) return;
        var val = host.querySelector('[data-pwd-val="' + item.id + '"]');
        var current = V.revealed ? !V.hidden[item.id] : !!V.shown[item.id];
        var shown = !current;
        if (V.revealed) {
          if (shown) delete V.hidden[item.id];
          else V.hidden[item.id] = true;
        } else {
          V.shown[item.id] = shown;
        }
        if (val) {
          val.textContent = shown ? (item.password || '—') : mask(item.password);
          val.title = shown ? item.password : '';
        }
        btn.textContent = shown ? t('rdv.hide') : t('rdv.reveal');
        if (shown) audit('passwords-reveal');
      });
    });
    host.querySelectorAll('[data-pwd-copy]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var item = visibleItems()[Number(btn.dataset.pwdCopy)];
        if (!item) return;
        var ok = await copyText(String(item.password == null ? '' : item.password));
        if (!ok) { ui().toast(t('rdv.error'), 'error'); return; }
        audit('passwords-copy');
        ui().toast(t('rdv.pwd.copyDone'));
      });
    });
    host.querySelectorAll('[data-pwd-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var item = visibleItems()[Number(btn.dataset.pwdDel)];
        if (item) removeItem(item);
      });
    });
  }

  async function removeItem(item) {
    var ok = await ui().confirm(t('rdv.pwd.delete'), t('rdv.pwd.deleteConfirm', {
      name: item.name || item.url || '—',
      username: item.username || '—'
    }));
    if (!ok) return;
    try {
      await api().passwords.remove({ id: item.id });
      delete V.shown[item.id];
      ui().toast(t('rdv.pwd.deleted'));
      await load(V.el);
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
    }
  }

  async function exportCsv() {
    try {
      var res = await api().passwords.exportCsv();
      if (!res || res.canceled) return;
      if (res.empty) { ui().toast(t('rdv.pwd.exportEmpty')); return; }
      ui().toast(t('rdv.pwd.exported', { n: res.count, file: res.file || '' }));
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
    }
  }

  async function importCsv(el) {
    if (V.busy) return;
    V.busy = true;
    try {
      var picked = await api().passwords.pickCsv();
      if (!picked || picked.canceled) return;
      var items = Array.isArray(picked.items) ? picked.items : [];
      if (!items.length) {
        ui().toast(t('rdv.pwd.importEmpty'), 'error');
        return;
      }
      var preview = await api().passwords.preview({ items: items });
      if (!preview || !preview.total) {
        ui().toast(t('rdv.pwd.importEmpty'), 'error');
        return;
      }
      openImportModal(el, picked.filename || '', items, preview);
    } catch (e) {
      if (e && e.code === 'FILE_TOO_LARGE') ui().toast(t('rdv.pwd.fileTooLarge'), 'error');
      else ui().toast(ui().errorText(e), 'error');
    } finally {
      V.busy = false;
    }
  }

  function openImportModal(el, filename, items, preview) {
    var sample = items.slice(0, 8).map(function (item) {
      return '<div class="rdv-pwd-sample">' +
        '<span class="rdv-pwd-sample-name">' + esc(item.name || item.url || '—') + '</span>' +
        '<span class="rdv-pwd-sample-user">' + esc(item.username || '—') + '</span>' +
        '<span class="rdv-pwd-sample-pwd">' + esc(mask(item.password)) + '</span></div>';
    }).join('');
    var body = '<p class="rdv-pwd-import-file">' + esc(t('rdv.pwd.importFile', { file: filename || '—' })) + '</p>' +
      '<div class="rdv-pwd-import-counts">' +
        '<span class="rdv-badge rdv-badge-ok">' + esc(t('rdv.pwd.importAdded', { n: preview.added || 0 })) + '</span>' +
        '<span class="rdv-badge rdv-badge-warn">' + esc(t('rdv.pwd.importUpdated', { n: preview.updated || 0 })) + '</span>' +
        '<span class="rdv-badge rdv-badge-muted">' + esc(t('rdv.pwd.importSkipped', { n: preview.skipped || 0 })) + '</span>' +
      '</div>' +
      '<div class="rdv-section-title">' + esc(t('rdv.pwd.importSample')) + '</div>' +
      '<div class="rdv-pwd-samples">' + sample + '</div>' +
      '<p class="rdv-muted rdv-pwd-import-tip">' + esc(t('rdv.pwd.importMergeHint')) + '</p>';

    ui().modal({
      title: t('rdv.pwd.importTitle'),
      body: body,
      wide: true,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.pwd.importSave'), primary: true, onClick: async function (close, overlay, btn) {
          if (V.busy) return;
          V.busy = true;
          btn.disabled = true;
          try {
            var res = await api().passwords.import({ items: items });
            close();
            ui().toast(t('rdv.pwd.importDone', { added: res.added || 0, updated: res.updated || 0 }));
            await load(el);
          } catch (e) {
            btn.disabled = false;
            ui().toast(ui().errorText(e), 'error');
          } finally {
            V.busy = false;
          }
        } }
      ]
    });
  }

  function renderUnlocked(el) {
    el.innerHTML = toolbarHtml() + '<div id="rdvPwdPanel">' + panelHtml() + '</div>';
    bindToolbar(el);
    var host = el.querySelector('#rdvPwdPanel');
    if (host) bindRows(el, host);
  }

  async function load(el) {
    el.innerHTML = ui().loading();
    try {
      var data = await api().passwords.list();
      V.items = Array.isArray(data && data.items) ? data.items : [];
      V.version = Number(data && data.version) || 0;
      V.updatedAt = (data && data.updatedAt) || '';
      V.shown = {};
      V.hidden = {};
      V.revealed = false;
      renderUnlocked(el);
    } catch (e) {
      el.innerHTML = '<div class="rdv-card rdv-phase-card"><p class="rdv-phase-desc">' + esc(ui().errorText(e)) + '</p>' +
        '<button type="button" class="rdv-btn primary" id="rdvPwdRetry">' + esc(t('rdv.retry')) + '</button></div>';
      var retry = el.querySelector('#rdvPwdRetry');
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
        '<button type="button" class="rdv-btn primary" id="rdvPwdRetry">' + esc(t('rdv.retry')) + '</button></div>';
      var retry = el.querySelector('#rdvPwdRetry');
      if (retry) retry.addEventListener('click', function () { render(el); });
      return;
    }
    if (!status || !status.initialized || !status.unlocked) {
      return window.SecretsGate.render(el, status, function () { render(el); });
    }
    await load(el);
  }

  window.GlobalPasswordsView = { render: render };
})();
