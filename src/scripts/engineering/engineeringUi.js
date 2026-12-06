// ============================================================
// engineeringUi.js — 研发库通用 UI 原语（转义 / 时间 / toast / 弹层 / 徽章）
// 文档只读打开由 docsView 提供（DocsView.openNote）。
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtTime(ts) {
    if (ts == null || ts === '') return '—';
    var n = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!n && n !== 0) return '—';
    if (n < 1e12) n *= 1000;
    var d = new Date(n);
    function p(x) { return x < 10 ? '0' + x : '' + x; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function timeValue(ts) {
    if (ts == null || ts === '') return 0;
    if (typeof ts === 'number') return ts < 1e12 ? ts * 1000 : ts;
    var n = Date.parse(ts);
    return isNaN(n) ? 0 : n;
  }

  function toast(msg, type) {
    try {
      var app = window.App || window.app;
      if (app && typeof app.showToast === 'function') {
        app.showToast(msg, type === 'error' ? 'error' : 'success');
        return;
      }
    } catch (e) { /* fall through */ }
    var el = document.getElementById('rdvToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rdvToast';
      el.className = 'rdv-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.toggle('error', type === 'error');
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(function () { el.classList.remove('show'); }, 2400);
  }

  function errorText(e) {
    var code = e && (e.code || e.message);
    var map = {
      API_MISSING: 'rdv.errorApi',
      ENGINEERING_API_MISSING: 'rdv.errorApi',
      VAULT_LOCKED: 'rdv.errorLocked',
      LOCKED: 'rdv.errorLocked',
      NOT_INITIALIZED: 'rdv.errorLocked',
      RATE_LIMITED: 'rdv.errorRate',
      INVALID_CREDENTIALS: 'rdv.sec.pwWrong',
      PROJECT_NOT_FOUND: 'rdv.errorProject',
      INVALID_FOLDER: 'rdv.errorFolder',
      WORKSPACE_EMPTY: 'rdv.errorWorkspaceEmpty',
      SCANNER_UNAVAILABLE: 'rdv.errorScanUnavailable',
      DOC_NOT_FOUND: 'rdv.doc.notFound',
      DOC_NOT_LINKED: 'rdv.doc.notFound',
      FILE_NOT_FOUND: 'rdv.doc.fileMissing',
      FILE_TOO_LARGE: 'rdv.doc.fileTooLarge',
      UNSUPPORTED_DOC: 'rdv.doc.unsupported',
      OPEN_FAILED: 'rdv.doc.openFailed',
      INVALID_SOURCE_PATH: 'rdv.doc.pathInvalid',
      TOUCH_UNAVAILABLE: 'rdv.sec.touchUnavailable',
      PASSWORD_NOT_FOUND: 'rdv.pwd.notFound',
      PASSWORD_LIMIT: 'rdv.pwd.limit'
    };
    if (code && map[code]) return t(map[code]);
    if (e && e.code === 'SECRET_DETECTED') return t('rdv.doc.secretDetected');
    return code || t('rdv.error');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fallback */ }
    try {
      if (window.electronAPI && typeof window.electronAPI.writeClipboardText === 'function') {
        await window.electronAPI.writeClipboardText(text);
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  /** 创建模态；actions: [{label, primary, danger, onClick(close, overlay, btn)}] */
  function modal(opts) {
    opts = opts || {};
    var overlay = document.createElement('div');
    overlay.className = 'rdv-overlay';
    overlay.innerHTML =
      '<div class="rdv-modal' + (opts.wide ? ' rdv-modal-wide' : '') + '" role="dialog">' +
        '<div class="rdv-modal-head"><div class="rdv-modal-title">' + esc(opts.title || '') + '</div>' +
          '<button type="button" class="rdv-x" data-rdv-close aria-label="' + esc(t('rdv.close')) + '">×</button></div>' +
        '<div class="rdv-modal-body">' + (opts.body || '') + '</div>' +
        '<div class="rdv-modal-foot"></div>' +
      '</div>';
    document.body.appendChild(overlay);

    var closed = false;
    var closable = opts.dismissable !== false;
    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (typeof opts.onClose === 'function') opts.onClose();
    }
    function tryClose() { if (closable) close(); }
    function onKey(e) { if (e.key === 'Escape') tryClose(); }
    document.addEventListener('keydown', onKey);
    var xBtn = overlay.querySelector('[data-rdv-close]');
    if (closable) xBtn.addEventListener('click', tryClose);
    else xBtn.style.display = 'none';
    if (closable) overlay.addEventListener('click', function (e) { if (e.target === overlay) tryClose(); });
    var foot = overlay.querySelector('.rdv-modal-foot');
    (opts.actions || []).forEach(function (a) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rdv-btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : '');
      btn.textContent = a.label;
      btn.addEventListener('click', function () { if (a.onClick) a.onClick(close, overlay, btn); });
      foot.appendChild(btn);
    });
    if (!foot.children.length) foot.style.display = 'none';
    var autof = overlay.querySelector('.rdv-modal-body input:not([type="hidden"]), .rdv-modal-body textarea, .rdv-modal-body select');
    if (autof) setTimeout(function () { autof.focus(); }, 40);
    return { el: overlay, close: close };
  }

  function confirmDialog(title, message) {
    return new Promise(function (resolve) {
      var done = false;
      modal({
        title: title,
        body: '<div class="rdv-confirm-msg">' + esc(message) + '</div>',
        onClose: function () { if (!done) { done = true; resolve(false); } },
        actions: [
          { label: t('rdv.cancel'), onClick: function (close) { close(); } },
          { label: t('rdv.confirm'), primary: true, onClick: function (close) { done = true; resolve(true); close(); } }
        ]
      });
    });
  }

  function drawer(opts) {
    opts = opts || {};
    var m = modal({ title: opts.title, body: opts.body, wide: true });
    m.el.classList.add('rdv-overlay-drawer');
    m.el.querySelector('.rdv-modal').classList.add('rdv-modal-drawer');
    m.el.querySelector('.rdv-modal-foot').style.display = 'none';
    return m;
  }

  function badge(text, tone) {
    return '<span class="rdv-badge rdv-badge-' + (tone || 'muted') + '">' + esc(text) + '</span>';
  }

  var STATUS = {
    succeeded: ['rdv.status.succeeded', 'ok'], success: ['rdv.status.succeeded', 'ok'],
    failed: ['rdv.status.failed', 'danger'], failure: ['rdv.status.failed', 'danger'],
    running: ['rdv.status.running', 'warn'], draft: ['rdv.status.draft', 'muted'],
    rolled_back: ['rdv.status.rolled_back', 'warn'], incomplete: ['rdv.status.incomplete', 'warn']
  };
  function normStatus(s) {
    s = String(s || '').toLowerCase();
    if (s === 'success') return 'succeeded';
    if (s === 'failure') return 'failed';
    return s || 'draft';
  }
  function statusMeta(s) {
    var n = normStatus(s);
    var row = STATUS[n];
    return row ? { key: n, tone: row[1], label: t(row[0]) } : { key: n, tone: 'muted', label: String(s || t('rdv.unknown')) };
  }
  function normSource(s) {
    s = String(s || 'manual').toLowerCase();
    if (s === 'trae-skill' || s === 'trae') return 'trae';
    return s === 'cli' ? 'cli' : 'manual';
  }
  function sourceMeta(s) {
    var n = normSource(s);
    return { key: n, label: t('rdv.source.' + n) };
  }

  var DOC_TYPES = ['requirement', 'design', 'spec', 'architecture', 'release-notes', 'other'];
  function normDocType(type) {
    var v = String(type || 'other');
    if (v === 'release' || v === 'releaseNotes' || v === 'release-note') return 'release-notes';
    return DOC_TYPES.indexOf(v) >= 0 ? v : 'other';
  }
  function docTypeLabel(type) { return t('rdv.doc.type.' + normDocType(type)); }
  function envLabel(env) {
    var k = 'rdv.env.' + env;
    var v = t(k);
    return v === k ? String(env || '—') : v;
  }
  function platformLabel(platform) {
    var v = String(platform || '').toLowerCase();
    if (v === 'vefaas') return 'veFaaS';
    if (v === 'agentkit') return 'AgentKit';
    if (v === 'other') return t('rdv.rel.platformOther');
    return v ? String(platform) : '';
  }

  function varsOf(rel) {
    var arr = (rel && (rel.envVars || rel.vars || rel.envKeys || (rel.config && rel.config.vars))) || [];
    if (!Array.isArray(arr)) return [];
    return arr.map(function (v) {
      if (typeof v === 'string') return { key: v, value: '', classification: 'plain' };
      return {
        key: v.key || v.name || '',
        value: v.value != null ? String(v.value) : '',
        classification: v.classification === 'secret' ? 'secret' : 'plain'
      };
    }).filter(function (v) { return v.key; });
  }

  function docIdOf(doc) { return (doc && (doc.id || doc.docId)) || ''; }
  function noteIdOf(doc) { return (doc && (doc.noteId || doc.id)) || ''; }
  function empty(text) { return '<div class="rdv-empty"><div class="rdv-empty-icon">◇</div><div class="rdv-empty-text">' + esc(text || t('rdv.empty')) + '</div></div>'; }
  function loading(text) { return '<div class="rdv-loading">' + esc(text || t('rdv.loading')) + '</div>'; }

  window.EngineeringUi = {
    esc: esc, fmtTime: fmtTime, timeValue: timeValue, toast: toast, errorText: errorText, copyText: copyText,
    modal: modal, confirm: confirmDialog, drawer: drawer, badge: badge,
    normStatus: normStatus, statusMeta: statusMeta, normSource: normSource, sourceMeta: sourceMeta,
    DOC_TYPES: DOC_TYPES, normDocType: normDocType, docTypeLabel: docTypeLabel, envLabel: envLabel,
    platformLabel: platformLabel,
    varsOf: varsOf, docIdOf: docIdOf, noteIdOf: noteIdOf, empty: empty, loading: loading
  };
})();
