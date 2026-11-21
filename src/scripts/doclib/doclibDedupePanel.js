// ============================================================
// doclibDedupePanel.js — 重复文件清理面板（渲染层）
//
// 只处理同 hash 的完整重复；默认「仅标记」不改盘。
// 支持：保留项选择、link（软链替换）/trash（回收区+软链）执行、
// 整批撤销、回收区恢复/彻底删除、近似重复提示。
// ============================================================
(function () {
  'use strict';

  const P = window.DoclibPanels;
  const { t, esc, call, api, fmtSize, fmtTime, toast, view, activateView } = P;

  const state = {
    groups: [], wasted: 0, near: [], nearCount: 0,
    mode: 'flag', selected: new Set(), batchId: '',
    includeNear: false, trash: null, scanning: false, scanned: false,
  };

  let m = null;
  let bound = false;

  function ensure() {
    if (!m) m = view('dedupe', t('dupTab'), onShow);
    return m;
  }

  function onShow() {
    if (!bound) { bind(); bound = true; }
    if (!state.scanned) doScan();
  }

  function open() {
    state.groups = []; state.wasted = 0; state.near = [];
    state.mode = 'flag'; state.selected = new Set(); state.batchId = '';
    state.includeNear = false; state.trash = null; state.scanning = false;
    state.scanned = false;
    if (!ensure()) return;
    activateView('dedupe');
  }

  function bind() {
    m.body.addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]');
      if (!el || el.disabled) return;
      const act = el.dataset.act;
      if (act === 'scan') return doScan();
      if (act === 'exec') return execute();
      if (act === 'undo') return undo();
      if (act === 'trash') return toggleTrash();
      if (act === 'restore') return doRestore(el.dataset.batch);
      if (act === 'purge') return doPurge(el.dataset.batch);
      if (act === 'open') return openPath(el.dataset.path);
      if (act === 'reveal') return P.reveal(el.dataset.path);
    });
    m.body.addEventListener('change', (e) => {
      const el = e.target;
      const act = el.dataset.act;
      const i = Number(el.dataset.i);
      if (act === 'sel') {
        if (el.checked) state.selected.add(i); else state.selected.delete(i);
        render();
      } else if (act === 'keep') {
        const g = state.groups[i];
        if (!g) return;
        g.keep = el.value;
        g.files.forEach(f => { f.isKeep = f.path === g.keep; });
        render();
      } else if (act === 'mode') {
        state.mode = ['flag', 'link', 'trash'].includes(el.value) ? el.value : 'flag';
        render();
      } else if (act === 'near') {
        state.includeNear = !!el.checked;
        doScan();
      }
    });
  }

  /* ---------------- 扫描 ---------------- */

  async function doScan() {
    if (state.scanning) return;
    state.scanning = true;
    render();
    try {
      const r = await call(api().dupScan({ includeNear: state.includeNear }));
      state.groups = (r.groups || []).map(g => ({ ...g }));
      state.wasted = r.wastedBytes || 0;
      state.near = r.near || [];
      state.nearCount = r.nearCount || state.near.length;
      state.selected = new Set(state.groups.map((_, i) => i));
    } catch (e) {
      toast(t('error') + ': ' + (e.code || e.message), 'error');
      state.groups = [];
    } finally {
      state.scanning = false;
      state.scanned = true;
      render();
    }
  }

  function selectedGroups() {
    return state.groups.filter((_, i) => state.selected.has(i));
  }

  function removeCount(groups) {
    return groups.reduce((n, g) => n + g.files.filter(f => f.path !== g.keep).length, 0);
  }

  /* ---------------- 执行 / 撤销 ---------------- */

  async function execute() {
    const picked = selectedGroups();
    if (!picked.length) return toast(t('dupNoGroups'), 'info');
    const removes = removeCount(picked);
    if (state.mode === 'link' && !confirm(t('dupConfirmLink', { n: removes }))) return;
    if (state.mode === 'trash' && !confirm(t('dupConfirmTrash', { n: removes }))) return;
    try {
      const r = await call(api().dupApply({
        mode: state.mode,
        confirm: true,
        groups: picked.map(g => ({
          hash: g.hash, name: g.name, keep: g.keep,
          files: g.files.map(f => f.path),
        })),
      }));
      state.batchId = r.batchId || '';
      const n = (r.linked || 0) + (r.trashed || 0) + (r.marked || 0);
      toast(t('dupDone', { kept: r.kept || 0, n, s: fmtSize(r.freedBytes || 0) }), 'success');
      await doScan();
    } catch (e) {
      toast(t('error') + ': ' + (e.code || e.message), 'error');
    }
  }

  async function undo() {
    if (!state.batchId) return;
    try {
      const r = await call(api().dupUndo({ batchId: state.batchId }));
      toast(t('dupUndoDone', { n: r.restored || 0 }), 'success');
      state.batchId = '';
      await doScan();
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  async function toggleTrash() {
    if (state.trash !== null) { state.trash = null; render(); return; }
    try {
      const r = await call(api().trashList({}));
      state.trash = r.items || [];
    } catch (e) {
      state.trash = [];
      toast(t('error') + ': ' + (e.code || e.message), 'error');
    }
    render();
  }

  async function doRestore(batchId) {
    try {
      const r = await call(api().trashRestore({ batchId }));
      toast(t('dupUndoDone', { n: r.restored || 0 }), 'success');
      const rr = await call(api().trashList({}));
      state.trash = rr.items || [];
      await doScan();
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  async function doPurge(batchId) {
    if (!confirm(t('dupPurgeConfirm'))) return;
    try {
      await call(api().trashPurge({ batchId }));
      const rr = await call(api().trashList({}));
      state.trash = rr.items || [];
      render();
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  async function openPath(p) {
    try { await call(api().openPath({ path: p })); }
    catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  /* ---------------- 渲染 ---------------- */

  function modeHint() {
    if (state.mode === 'link') return t('dupModeHintLink');
    if (state.mode === 'trash') return t('dupModeHintTrash');
    return t('dupModeHintFlag');
  }

  function groupEl(g, i) {
    const checked = state.selected.has(i) ? ' checked' : '';
    const files = g.files.map(f => {
      const tags = [];
      if (f.managed) tags.push('<span class="dlp-badge">' + esc(t('dupManaged')) + '</span>');
      if (f.isPrimary) tags.push('<span class="dlp-badge pin">' + esc(t('dupPrimary')) + '</span>');
      return '<div class="dlp-dup-file' + (f.isKeep ? ' keep' : '') + '">' +
        '<label class="dlp-radio"><input type="radio" name="keep_' + i + '" data-act="keep" data-i="' + i + '" ' +
          'value="' + esc(f.path) + '"' + (f.isKeep ? ' checked' : '') + '></label>' +
        '<span class="dlp-dup-tag">' + (f.isKeep ? esc(t('dupKeep')) : '') + '</span>' +
        '<span class="dlp-dup-path" title="' + esc(f.path) + '">' + esc(f.path) + '</span>' +
        '<span class="dlp-dup-filemeta">' + esc(fmtSize(f.size)) + ' · ' + esc(fmtTime(f.mtime)) + '</span>' +
        tags.join('') +
        '<button type="button" class="dl-btn sm" data-act="open" data-path="' + esc(f.path) + '">' + esc(t('open')) + '</button>' +
        '<button type="button" class="dl-btn sm" data-act="reveal" data-path="' + esc(f.path) + '">' + esc(t('reveal')) + '</button>' +
      '</div>';
    }).join('');

    return '<div class="dlp-dup-group">' +
      '<div class="dlp-dup-ghead">' +
        '<label class="dlp-check"><input type="checkbox" data-act="sel" data-i="' + i + '"' + checked + '></label>' +
        '<span class="dlp-dup-name" title="' + esc(g.name) + '">' + esc(g.name) + '</span>' +
        '<span class="dlp-dup-size">' + esc(fmtSize(g.size)) + ' × ' + g.files.length + '</span>' +
        '<span class="dlp-dup-waste">' + esc(t('dupWasted', { s: fmtSize(g.wastedBytes) })) + '</span>' +
      '</div>' +
      '<div class="dlp-dup-files">' + files + '</div>' +
    '</div>';
  }

  function nearEl() {
    if (!state.includeNear || !state.near.length) return '';
    const rows = state.near.slice(0, 30).map(g => {
      const paths = (g.items || []).map(it => it.path).filter(Boolean);
      return '<div class="dlp-near-row"><span class="dlp-near-name">' + esc(g.name) + '</span>' +
        '<span class="dlp-near-count">' + paths.length + '</span></div>';
    }).join('');
    return '<div class="dlp-near"><div class="dlp-sec-title">' + esc(t('dupNearTitle')) + '</div>' +
      '<div class="dlp-sec-hint">' + esc(t('dupNearHint')) + '</div>' + rows + '</div>';
  }

  function trashEl() {
    if (state.trash === null) return '';
    const list = state.trash;
    if (!list.length) {
      return '<div class="dlp-trash"><div class="dlp-sec-title">' + esc(t('dupTrashTitle')) + '</div>' +
        '<div class="dlp-empty-hint">' + esc(t('dupTrashEmpty')) + '</div></div>';
    }
    const rows = list.map(b =>
      '<div class="dlp-trash-row">' +
        '<span class="dlp-trash-at">' + esc(fmtTime(b.at)) + '</span>' +
        '<span class="dlp-trash-stat">' + b.count + ' · ' + esc(fmtSize(b.bytes)) + '</span>' +
        '<span class="dlp-trash-age">' + esc(t('dupAgeDays', { n: b.ageDays })) + '</span>' +
        '<button type="button" class="dl-btn sm" data-act="restore" data-batch="' + esc(b.batchId) + '"' +
          (b.undone ? ' disabled' : '') + '>' + esc(t('dupRestore')) + '</button>' +
        '<button type="button" class="dl-btn sm danger" data-act="purge" data-batch="' + esc(b.batchId) + '">' +
          esc(t('dupPurge')) + '</button>' +
      '</div>'
    ).join('');
    return '<div class="dlp-trash"><div class="dlp-sec-title">' + esc(t('dupTrashTitle')) + '</div>' + rows + '</div>';
  }

  function render() {
    if (!m) return;
    const keepScroll = m.body.scrollTop;
    const allSelected = state.groups.length > 0 && state.selected.size === state.groups.length;
    const list = state.groups.length
      ? state.groups.map(groupEl).join('')
      : '<div class="dlp-empty"><div class="dlp-empty-title">' +
          esc(state.scanning ? t('loading') : t('dupNoGroups')) + '</div></div>';
    const extra = state.near.length && state.includeNear ? ' · ' + t('dupNearTitle') + ' ' + state.nearCount : '';

    m.body.innerHTML =
      '<div class="dlp-dup-toolbar">' +
        '<button type="button" class="dl-btn primary" data-act="scan"' + (state.scanning ? ' disabled' : '') + '>' +
          esc(state.scanning ? t('loading') : t('dupScan')) + '</button>' +
        '<label class="dlp-check inline"><input type="checkbox" data-act="near"' + (state.includeNear ? ' checked' : '') + '>' +
          esc(t('dupNearTitle')) + '</label>' +
        '<span class="dlp-dup-wasted">' + esc(t('dupGroupCount', { n: state.groups.length })) +
          (state.wasted ? ' · ' + esc(t('dupWasted', { s: fmtSize(state.wasted) })) : '') + extra + '</span>' +
      '</div>' +
      '<div class="dlp-dup-modebar">' +
        '<span class="dlp-label">' + esc(t('dupMode')) + '</span>' +
        ['flag', 'link', 'trash'].map(k =>
          '<label class="dlp-radio"><input type="radio" name="dupmode" data-act="mode" value="' + k + '"' +
          (state.mode === k ? ' checked' : '') + '> ' +
          esc(k === 'flag' ? t('dupModeFlag') : (k === 'link' ? t('dupModeLink') : t('dupModeTrash'))) +
          '</label>').join('') +
        '<span class="dlp-mode-hint">' + esc(modeHint()) + '</span>' +
      '</div>' +
      '<div class="dlp-dup-actionbar">' +
        '<label class="dlp-check"><input type="checkbox" data-act="selall"' +
          (allSelected ? ' checked' : '') + '>' + esc(t('dupSelectAll')) + '</label>' +
        '<span class="dlp-dup-count">' + esc(t('dupSelected', { n: state.selected.size })) + '</span>' +
        '<button type="button" class="dl-btn primary" data-act="exec"' +
          (state.selected.size ? '' : ' disabled') + '>' + esc(t('dupExecute')) + '</button>' +
        (state.batchId
          ? '<button type="button" class="dl-btn" data-act="undo">' + esc(t('dupUndo')) + '</button>'
          : '') +
        '<span class="dlp-grow"></span>' +
        '<button type="button" class="dl-btn" data-act="trash">' +
          esc(t('dupTrashTitle')) + (state.trash !== null ? ' (' + state.trash.length + ')' : '') + '</button>' +
      '</div>' +
      '<div class="dlp-dup-list">' + list + '</div>' +
      nearEl() + trashEl();
    m.body.scrollTop = keepScroll;

    const selAll = m.body.querySelector('[data-act="selall"]');
    if (selAll) selAll.addEventListener('change', () => {
      if (selAll.checked) state.selected = new Set(state.groups.map((_, i) => i));
      else state.selected.clear();
      render();
    });
  }

  window.DoclibDedupePanel = { open };

  P.whenDoclib(() => { ensure(); });
})();
