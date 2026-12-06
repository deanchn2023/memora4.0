// ============================================================
// voiceCaptureEdit.js — 实时转写句子编辑与双击提问
//
// 交互：
//  - 单击句子进入行内编辑，Enter 保存、Esc 取消、失焦保存；
//  - 双击句子直接发起知识跟随（带临近三条上文）；
//  - 保存后同步 item.text（会话保存复用同一对象）并刷新中文译文。
// ============================================================
(function () {
  'use strict';

  var root = null;
  var capture = null;
  var editing = null;

  function findItem(id) {
    var list = capture && Array.isArray(capture._sentences) ? capture._sentences : [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function ask(item) {
    if (!item) return;
    if (window.VoiceCaptureTranslate && window.VoiceCaptureTranslate.ask) {
      window.VoiceCaptureTranslate.ask(capture, root, item, capture._sentences);
    }
  }

  function caretAt(el, x, y) {
    try {
      var range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
      if (!range || !el.contains(range.startContainer)) return;
      var sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) { /* 取不到光标就落在末尾 */ }
  }

  function apply(row, item, el) {
    if (!editing || editing.el !== el) return;
    var ed = editing;
    editing = null;
    var text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    el.contentEditable = 'false';
    row.classList.remove('is-editing');
    if (!text || text === ed.origin) {
      el.textContent = ed.origin;
      return;
    }
    item.text = text;
    el.textContent = text;
    if (window.VoiceCaptureTranslate && window.VoiceCaptureTranslate.refresh) {
      window.VoiceCaptureTranslate.refresh(capture, root, item);
    }
  }

  function cancel(row, el) {
    if (!editing || editing.el !== el) return;
    var origin = editing.origin;
    editing = null;
    el.contentEditable = 'false';
    row.classList.remove('is-editing');
    el.textContent = origin;
  }

  function start(row, item, el, e) {
    editing = { row: row, item: item, el: el, origin: String(item.text || ''), startedAt: Date.now() };
    row.classList.add('is-editing');
    el.contentEditable = 'true';
    el.focus();
    if (e && typeof e.clientX === 'number') caretAt(el, e.clientX, e.clientY);
  }

  function onClick(e) {
    var el = e.target && e.target.closest ? e.target.closest('.vc-utt-text') : null;
    if (!el || !root || !root.contains(el)) return;
    var row = el.closest('.vc-utt');
    if (!row) return;
    if (editing) {
      if (editing.el === el) return; // 编辑中双击用于选词，不触发提问
      apply(editing.row, editing.item, editing.el);
    }
    if (e.detail >= 2) ask(findItem(row.dataset.id));
  }

  function onContextMenu(e) {
    var el = e.target && e.target.closest ? e.target.closest('.vc-utt-text') : null;
    if (!el || !root || !root.contains(el)) return;
    e.preventDefault();
    var row = el.closest('.vc-utt');
    if (!row) return;
    if (editing) {
      if (editing.el === el) return;
      apply(editing.row, editing.item, editing.el);
    }
    var target = findItem(row.dataset.id);
    if (target) start(row, target, el, e);
  }

  function onKey(e) {
    if (!editing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      var row = editing.row;
      var el = editing.el;
      apply(row, editing.item, el);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel(editing.row, editing.el);
    }
  }

  function onFocusOut(e) {
    if (!editing || e.target !== editing.el) return;
    apply(editing.row, editing.item, editing.el);
  }

  function bind(rootEl, cap) {
    if (!rootEl || root === rootEl) return;
    unbind();
    root = rootEl;
    capture = cap;
    root.addEventListener('click', onClick);
    root.addEventListener('contextmenu', onContextMenu);
    root.addEventListener('keydown', onKey);
    root.addEventListener('focusout', onFocusOut);
  }

  function unbind() {
    if (!root) return;
    root.removeEventListener('click', onClick);
    root.removeEventListener('contextmenu', onContextMenu);
    root.removeEventListener('keydown', onKey);
    root.removeEventListener('focusout', onFocusOut);
    root = null;
    capture = null;
    editing = null;
  }

  window.VoiceCaptureEdit = { bind: bind, unbind: unbind };
})();
