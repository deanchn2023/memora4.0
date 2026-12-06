// ============================================================
// docsView.js — 工程文档：类型筛选 / 新建 / 本地文件导入 / 只读打开
// 文档正文存记事本，DocRef 仅保存引用；只读打开也供工程档案复用。
// ============================================================
(function () {
  'use strict';

  function t(key, params) { return window.EngineeringI18n.t(key, params); }
  function st() { return window.EngineeringState; }
  function ui() { return window.EngineeringUi; }
  function api() { return window.EngineeringApi; }
  function esc(v) { return window.EngineeringUi.esc(v); }

  function guessType(name) {
    var n = String(name || '').toLowerCase();
    if (n.indexOf('spec') >= 0) return 'spec';
    if (n.indexOf('design') >= 0 || n.indexOf('设计') >= 0) return 'design';
    if (n.indexOf('arch') >= 0 || n.indexOf('架构') >= 0) return 'architecture';
    if (n.indexOf('release') >= 0 || n.indexOf('发布') >= 0) return 'release-notes';
    if (n.indexOf('req') >= 0 || n.indexOf('需求') >= 0) return 'requirement';
    return 'other';
  }

  function filteredDocs() {
    var f = st().filters.docType || 'all';
    var docs = st().docs || [];
    if (f === 'all') return docs;
    return docs.filter(function (d) { return ui().normDocType(d.docType) === f; });
  }

  function rowHtml(doc) {
    var source = doc.noteId ? t('rdv.doc.sourceNotebook') : t('rdv.doc.sourceFile');
    var loc = doc.relPath || doc.sourcePath || '';
    return '<button type="button" class="rdv-row" data-doc-id="' + esc(ui().docIdOf(doc)) + '">' +
      '<span class="rdv-row-main"><span class="rdv-row-title">' + esc(doc.title || '—') + '</span>' +
        '<span class="rdv-row-sub">' + esc(source) + (loc ? ' · ' + esc(loc) : '') + ' · ' + esc(ui().fmtTime(doc.updatedAt)) + '</span></span>' +
      '<span class="rdv-row-side">' + ui().badge(ui().docTypeLabel(doc.docType), 'info') +
        ui().badge(ui().sourceMeta(doc.source).label, 'muted') + '</span>' +
    '</button>';
  }

  function render(el) {
    var f = st().filters.docType || 'all';
    var types = ['all'].concat(ui().DOC_TYPES);
    var chips = types.map(function (type) {
      var label = type === 'all' ? t('rdv.doc.all') : ui().docTypeLabel(type);
      return '<button type="button" class="rdv-filter' + (f === type ? ' active' : '') + '" data-doc-filter="' + type + '">' + esc(label) + '</button>';
    }).join('');
    var docs = filteredDocs();
    el.innerHTML = '<div class="rdv-toolbar"><div class="rdv-filters">' + chips + '</div>' +
      '<div class="rdv-spacer"></div>' +
      '<button type="button" class="rdv-btn" data-act="doc-import">' + esc(t('rdv.doc.import')) + '</button>' +
      '<button type="button" class="rdv-btn primary" data-act="doc-new">' + esc(t('rdv.doc.new')) + '</button></div>' +
      '<input type="file" id="rdvDocFile" accept=".md,.markdown,.txt,text/plain,text/markdown" hidden>' +
      '<div class="rdv-panel rdv-panel-flat">' + (docs.length ? docs.map(rowHtml).join('') : ui().empty(t('rdv.doc.empty'))) + '</div>';

    el.querySelectorAll('[data-doc-filter]').forEach(function (b) {
      b.addEventListener('click', function () {
        st().filters.docType = b.dataset.docFilter;
        render(el);
      });
    });
    el.querySelectorAll('[data-doc-id]').forEach(function (b) {
      b.addEventListener('click', function () { openDoc(b.dataset.docId); });
    });
    var file = el.querySelector('#rdvDocFile');
    var importBtn = el.querySelector('[data-act="doc-import"]');
    if (importBtn && file) importBtn.addEventListener('click', function () { file.click(); });
    if (file) file.addEventListener('change', function () {
      var f0 = file.files && file.files[0];
      file.value = '';
      if (f0) importFile(f0);
    });
    var newBtn = el.querySelector('[data-act="doc-new"]');
    if (newBtn) newBtn.addEventListener('click', openNewDoc);
  }

  function openNewDoc() {
    var options = ui().DOC_TYPES.map(function (type) {
      return '<option value="' + type + '">' + esc(ui().docTypeLabel(type)) + '</option>';
    }).join('');
    var body = '<div class="rdv-form-grid">' +
        '<label class="rdv-field"><span>' + esc(t('rdv.doc.type')) + '</span><select id="rdvDocType">' + options + '</select></label>' +
        '<label class="rdv-field"><span>' + esc(t('rdv.doc.title')) + '</span><input type="text" id="rdvDocTitle"></label>' +
      '</div>' +
      '<label class="rdv-field"><span>' + esc(t('rdv.doc.content')) + '</span><textarea id="rdvDocContent" rows="10"></textarea></label>';
    ui().modal({
      title: t('rdv.doc.new'),
      body: body,
      wide: true,
      actions: [
        { label: t('rdv.cancel'), onClick: function (close) { close(); } },
        { label: t('rdv.save'), primary: true, onClick: async function (close, overlay, btn) {
          var title = overlay.querySelector('#rdvDocTitle').value.trim();
          var content = overlay.querySelector('#rdvDocContent').value;
          var type = overlay.querySelector('#rdvDocType').value;
          if (!title || !content.trim()) { ui().toast(t('rdv.doc.titleRequired'), 'error'); return; }
          btn.disabled = true;
          try {
            await api().docs.import({ projectId: st().projectId, type: type, title: title, content: content, sourcePath: '' });
            close();
            ui().toast(t('rdv.doc.created'));
            window.EngineeringView.refresh();
          } catch (e) {
            btn.disabled = false;
            ui().toast(e && e.code === 'SECRET_DETECTED' ? t('rdv.doc.secretDetected') : ui().errorText(e), 'error');
          }
        } }
      ]
    });
  }

  function importFile(file) {
    var reader = new FileReader();
    reader.onload = async function () {
      var content = String(reader.result || '');
      var title = String(file.name || '').replace(/\.[^.]+$/, '');
      try {
        await api().docs.import({
          projectId: st().projectId, type: guessType(file.name), title: title,
          content: content, sourcePath: file.path || file.name
        });
        ui().toast(t('rdv.doc.imported'));
        window.EngineeringView.refresh();
      } catch (e) {
        ui().toast(e && e.code === 'SECRET_DETECTED' ? t('rdv.doc.secretDetected') : ui().errorText(e), 'error');
      }
    };
    reader.onerror = function () { ui().toast(t('rdv.doc.readFailed'), 'error'); };
    reader.readAsText(file);
  }

  function docById(id) {
    var list = st().docs || [];
    for (var i = 0; i < list.length; i++) {
      if (ui().docIdOf(list[i]) === id) return list[i];
    }
    return null;
  }

  function showFilePreview(doc, res) {
    var body = '<div class="rdv-readonly-head">' +
        '<div class="rdv-readonly-title">' + esc((res && res.title) || doc.title || '') + '</div>' +
        '<div class="rdv-readonly-meta">' + esc((res && res.sourcePath) || doc.sourcePath || '') + '</div></div>' +
      '<pre class="rdv-readonly-body">' + esc((res && res.content) || '') + '</pre>';
    ui().modal({
      title: t('rdv.doc.readonly'),
      body: body,
      wide: true,
      actions: [
        { label: t('rdv.doc.reveal'), onClick: function () { openExternal('reveal', doc); } },
        { label: t('rdv.doc.openExternal'), primary: true, onClick: function () { openExternal('open', doc); } },
        { label: t('rdv.close'), onClick: function (close) { close(); } }
      ]
    });
  }

  async function openExternal(kind, doc) {
    try {
      await api().docs[kind]({ projectId: st().projectId, docId: ui().docIdOf(doc) });
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
    }
  }

  async function openDoc(docId) {
    var doc = docById(docId);
    if (!doc) { ui().toast(t('rdv.doc.notFound'), 'error'); return; }
    if (doc.noteId) return openNote(doc.noteId, doc.title);
    var res = null;
    try {
      res = await api().docs.read({ projectId: st().projectId, docId: ui().docIdOf(doc) });
    } catch (e) {
      ui().toast(ui().errorText(e), 'error');
      return;
    }
    if (res && res.noteId) return openNote(res.noteId, res.title || doc.title);
    showFilePreview(doc, res);
  }

  async function openInNotebook(noteId, text) {
    var tab = document.querySelector('.view-tab[data-view="notebook"]');
    if (!tab) {
      if (await ui().copyText(text)) ui().toast(t('rdv.doc.copiedOnly'));
      return;
    }
    tab.click();
    await new Promise(function (r) { setTimeout(r, 450); });
    var ok = false;
    try {
      if (window.app && typeof window.app.editNote === 'function') {
        await window.app.editNote(noteId);
        await new Promise(function (r) { setTimeout(r, 200); });
        var view = document.getElementById('noteEditorView');
        ok = !!(view && !view.classList.contains('hidden'));
      }
    } catch (e) { ok = false; }
    if (!ok && await ui().copyText(text)) ui().toast(t('rdv.doc.copiedOnly'));
  }

  async function openNote(noteId, fallbackTitle) {
    if (!noteId) { ui().toast(t('rdv.doc.noteMissing'), 'error'); return; }
    var note = null;
    try {
      var r = await window.electronAPI.notebookGetNote(noteId);
      note = r && (r.note || r);
    } catch (e) { note = null; }
    if (!note) { ui().toast(t('rdv.doc.readFailed'), 'error'); return; }
    var text = note.content || note.text || '';
    var body = '<div class="rdv-readonly-head"><div class="rdv-readonly-title">' + esc(note.title || fallbackTitle || '') + '</div>' +
      '<div class="rdv-readonly-meta">' + esc(ui().fmtTime(note.updatedAt || note.createdAt)) + '</div></div>' +
      '<pre class="rdv-readonly-body">' + esc(text) + '</pre>';
    ui().modal({
      title: t('rdv.doc.readonly'),
      body: body,
      wide: true,
      actions: [
        { label: t('rdv.close'), onClick: function (close) { close(); } },
        { label: t('rdv.doc.openNotebook'), primary: true, onClick: function (close) { close(); openInNotebook(noteId, text); } }
      ]
    });
  }

  window.DocsView = { render: render, openDoc: openDoc, openNote: openNote };
})();
