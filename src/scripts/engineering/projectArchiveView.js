// ============================================================
// projectArchiveView.js — 工程档案：DocRef 按类型分组 / 只读打开 / 解除引用
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function rowHtml(doc) {
    var source = doc.sourcePath ? t('rdv.doc.sourceFile') : t('rdv.doc.sourceNotebook');
    return '<div class="rdv-row rdv-archive-row">' +
      '<button type="button" class="rdv-row-main rdv-row-click" data-open="' + esc(ui().docIdOf(doc)) + '">' +
        '<span class="rdv-row-title">' + esc(doc.title || '—') + '</span>' +
        '<span class="rdv-row-sub">' + esc(source) + ' · ' + esc(ui().fmtTime(doc.updatedAt)) + '</span></button>' +
      '<span class="rdv-row-side">' + ui().badge(ui().docTypeLabel(doc.docType), 'info') +
        ui().badge(ui().sourceMeta(doc.source).label, 'muted') + '</span>' +
      '<button type="button" class="rdv-btn sm" data-unlink="' + esc(ui().docIdOf(doc)) + '">' + esc(t('rdv.doc.remove')) + '</button>' +
    '</div>';
  }

  function render(el) {
    var docs = st().docs || [];
    if (!docs.length) { el.innerHTML = ui().empty(t('rdv.arc.empty')); return; }
    var groups = {};
    ui().DOC_TYPES.forEach(function (type) { groups[type] = []; });
    docs.forEach(function (doc) { groups[ui().normDocType(doc.docType)].push(doc); });
    el.innerHTML = ui().DOC_TYPES.filter(function (type) { return groups[type].length; }).map(function (type) {
      return '<div class="rdv-card rdv-panel"><div class="rdv-panel-head"><h3 class="rdv-panel-title">' +
        esc(ui().docTypeLabel(type)) + ' <span class="rdv-count">' + groups[type].length + '</span></h3></div>' +
        '<div class="rdv-panel-body">' + groups[type].map(rowHtml).join('') + '</div></div>';
    }).join('');

    el.querySelectorAll('[data-open]').forEach(function (btn) {
      btn.addEventListener('click', function () { window.DocsView.openDoc(btn.dataset.open); });
    });
    el.querySelectorAll('[data-unlink]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var docId = btn.dataset.unlink;
        if (!docId) return;
        var ok = await ui().confirm(t('rdv.doc.remove'), t('rdv.doc.removeConfirm'));
        if (!ok) return;
        btn.disabled = true;
        try {
          await api().docs.remove({ projectId: st().projectId, docId: docId });
          ui().toast(t('rdv.doc.removed'));
          window.EngineeringView.refresh();
        } catch (e) {
          btn.disabled = false;
          ui().toast(ui().errorText(e), 'error');
        }
      });
    });
  }

  window.ProjectArchiveView = { render: render };
})();
