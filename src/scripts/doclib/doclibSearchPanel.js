// ============================================================
// doclibSearchPanel.js — 文档库统一检索条（渲染层）
//
// 挂载在 #doclibPanel 顶部（Tab 栏之上）：输入即搜（220ms 防抖），
// 支持类型/来源/状态筛选、正文片段、重复/版本/丢失徽标、
// 无结果时扩大到全盘（Find Files 本地索引）。
// ============================================================
(function () {
  'use strict';

  const P = window.DoclibPanels;
  const { t, esc, call, api, fmtSize, fmtTime, toast, debounce, whenDoclib, view, activateView } = P;

  const TYPE_ICON = {
    document: '📄', spreadsheet: '📊', presentation: '📽', image: '🖼',
    video: '🎬', audio: '🎧', archive: '🗜', code: '🧩', other: '📁',
  };

  const TYPE_LABEL = {
    zh: { document: '文档', spreadsheet: '表格', presentation: '演示', image: '图片',
          video: '视频', audio: '音频', archive: '压缩包', code: '代码', other: '其他' },
    en: { document: 'Documents', spreadsheet: 'Sheets', presentation: 'Slides', image: 'Images',
          video: 'Videos', audio: 'Audio', archive: 'Archives', code: 'Code', other: 'Other' },
  };

  function typeLabel(k) {
    const lang = (window.i18n && window.i18n.locale === 'en') ? 'en' : 'zh';
    return (TYPE_LABEL[lang] && TYPE_LABEL[lang][k]) || k;
  }

  const state = {
    items: [], total: 0, source: '', indexed: 0, localTotal: 0,
    searched: false, expanded: false, error: '',
  };

  let panel = null;
  let input = null;
  let typeSel = null;
  let sourceSel = null;
  let statusSel = null;
  let metaEl = null;
  let resultsEl = null;

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function tokensOf(q) {
    return String(q || '')
      .replace(/\b(type|dir|before|after|source|status):\S+/gi, ' ')
      .split(/\s+/).map(s => s.trim()).filter(Boolean);
  }

  function highlight(text, tokens) {
    const tks = (tokens || []).filter(Boolean).sort((a, b) => b.length - a.length).slice(0, 5);
    if (!tks.length) return esc(text);
    const re = new RegExp('(' + tks.map(escapeRe).join('|') + ')', 'gi');
    return String(text == null ? '' : text)
      .split(re)
      .map((part, i) => (i % 2 ? '<mark>' + esc(part) + '</mark>' : esc(part)))
      .join('');
  }

  function currentFilters() {
    const f = {};
    if (typeSel && typeSel.value) f.type = typeSel.value;
    if (sourceSel && sourceSel.value) f.source = sourceSel.value;
    if (statusSel && statusSel.value) f.status = statusSel.value;
    return f;
  }

  function isDoclibVisible() {
    const v = document.getElementById('doclibView');
    return !!v && !v.classList.contains('hidden');
  }

  /* ---------------- 渲染 ---------------- */

  function badges(it) {
    const out = [];
    if (!it.managed) out.push('<span class="dlp-badge local">' + esc(t('searchLocalTag')) + '</span>');
    if (it.pathCount > 1) out.push('<span class="dlp-badge dup">' + esc(t('searchDupTag')) + ' ×' + it.pathCount + '</span>');
    if (it.versionGroupId) out.push('<span class="dlp-badge ver">' + esc(t('searchVersionTag')) + '</span>');
    if (it.missing) out.push('<span class="dlp-badge miss">' + esc(t('searchMissingTag')) + '</span>');
    return out.join('');
  }

  function rowEl(it, tokens) {
    const row = document.createElement('div');
    row.className = 'dlp-sr' + (it.missing ? ' missing' : '');
    const icon = TYPE_ICON[it.type] || '📁';
    const snip = it.snippet
      ? '<div class="dlp-sr-snippet">' + highlight(it.snippet, tokens) + '</div>'
      : '';
    const verBtn = it.versionGroupId
      ? '<button type="button" class="dl-btn sm" data-act="ver">' + esc(t('searchVersionTag')) + '</button>'
      : '';
    row.innerHTML =
      '<span class="dlp-sr-icon">' + icon + '</span>' +
      '<div class="dlp-sr-main">' +
        '<div class="dlp-sr-name">' + highlight(it.name, tokens) + '</div>' +
        '<div class="dlp-sr-path" title="' + esc(it.path) + '">' + esc(it.path) + '</div>' +
        snip +
        '<div class="dlp-sr-badges">' + badges(it) + '</div>' +
      '</div>' +
      '<div class="dlp-sr-meta"><span>' + esc(fmtSize(it.size)) + '</span><span>' + esc(fmtTime(it.mtime)) + '</span></div>' +
      '<div class="dlp-sr-actions">' +
        '<button type="button" class="dl-btn sm primary" data-act="open">' + esc(t('open')) + '</button>' +
        '<button type="button" class="dl-btn sm" data-act="reveal">' + esc(t('reveal')) + '</button>' +
        verBtn +
      '</div>';

    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openItem(it);
    });
    row.querySelector('[data-act="open"]').addEventListener('click', () => openItem(it));
    row.querySelector('[data-act="reveal"]').addEventListener('click', () => P.reveal(it.path));
    const vb = row.querySelector('[data-act="ver"]');
    if (vb) vb.addEventListener('click', () => {
      if (window.DoclibVersionPanel) window.DoclibVersionPanel.open(it.versionGroupId);
    });
    return row;
  }

  async function openItem(it) {
    try { await call(api().openPath({ path: it.path })); }
    catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  function emptyEl() {
    const box = document.createElement('div');
    box.className = 'dlp-empty';
    let html = '<div class="dlp-empty-title">' + esc(state.error || t('searchEmpty')) + '</div>';
    if (!state.error && !state.expanded) {
      html += '<button type="button" class="dl-btn" data-act="expand">' + esc(t('searchExpand')) + '</button>';
    } else if (!state.error && state.expanded) {
      html += '<div class="dlp-empty-hint">' + esc(t('searchNotFoundLocal')) + '</div>';
    }
    box.innerHTML = html;
    const b = box.querySelector('[data-act="expand"]');
    if (b) b.addEventListener('click', () => { state.expanded = true; run(true); });
    return box;
  }

  function render() {
    if (!resultsEl) return;
    resultsEl.innerHTML = '';
    const tokens = tokensOf(input.value);
    if (!state.searched) {
      resultsEl.innerHTML = '<div class="dlp-empty"><div class="dlp-empty-title">' +
        esc(t('searchHint')) + '</div></div>';
      renderMeta();
      return;
    }

    if (!state.items.length) {
      resultsEl.appendChild(emptyEl());
      renderMeta();
      return;
    }

    const head = document.createElement('div');
    head.className = 'dlp-sr-head';
    head.textContent = state.total + ' ' + t('unitItems') + (state.source ? ' · ' + state.source : '');
    resultsEl.appendChild(head);
    state.items.forEach(it => resultsEl.appendChild(rowEl(it, tokens)));
    renderMeta();
  }

  function renderMeta() {
    if (!metaEl) return;
    const n = state.indexed || 0;
    let txt = t('searchIndexed', { n });
    if (state.localTotal) txt += ' · ' + t('searchSourceLocal') + ' ' + state.localTotal;
    metaEl.textContent = txt;
  }

  async function loadStatus() {
    try {
      const st = await call(api().searchStatus());
      state.indexed = st.indexed || 0;
      renderMeta();
    } catch (e) {}
  }

  /* ---------------- 搜索 ---------------- */

  async function run(immediate) {
    const q = input.value.trim();
    state.error = '';
    if (!q) {
      state.items = []; state.total = 0; state.searched = false;
      render();
      return;
    }
    activateView('search');
    const filters = currentFilters();
    if (state.expanded) filters.fallback = true;
    try {
      const r = await call(api().search({ query: q, filters, limit: 80 }));
      if (input.value.trim() !== q) return; // 过期结果
      state.items = r.items || [];
      state.total = r.total || state.items.length;
      state.source = r.source || '';
      state.indexed = r.indexed || state.indexed;
      state.localTotal = r.localTotal || 0;
      state.searched = true;
      render();
    } catch (e) {
      if (input.value.trim() !== q) return;
      state.items = []; state.total = 0; state.searched = true;
      state.error = t('error') + ': ' + (e.code || e.message);
      render();
    }
  }

  const runDebounced = debounce(() => run(false), 220);

  /* ---------------- 挂载 ---------------- */

  function mount(tabs) {
    panel = document.getElementById('doclibPanel');
    if (!panel) return;
    const bar = document.createElement('div');
    bar.className = 'dlp-searchbar';
    bar.innerHTML =
      '<span class="dlp-search-icon">🔍</span>' +
      '<input type="text" id="dlpSearchInput" class="dlp-search-input" autocomplete="off" ' +
        'placeholder="' + esc(t('searchPlaceholder')) + '">' +
      '<select id="dlpSearchType" class="dlp-search-sel">' +
        '<option value="">' + esc(t('searchTypeAll')) + '</option>' +
        '<option value="document">' + esc(typeLabel('document')) + '</option>' +
        '<option value="spreadsheet">' + esc(typeLabel('spreadsheet')) + '</option>' +
        '<option value="presentation">' + esc(typeLabel('presentation')) + '</option>' +
        '<option value="image">' + esc(typeLabel('image')) + '</option>' +
        '<option value="video">' + esc(typeLabel('video')) + '</option>' +
        '<option value="audio">' + esc(typeLabel('audio')) + '</option>' +
        '<option value="archive">' + esc(typeLabel('archive')) + '</option>' +
        '<option value="code">' + esc(typeLabel('code')) + '</option>' +
        '<option value="other">' + esc(typeLabel('other')) + '</option>' +
      '</select>' +
      '<select id="dlpSearchSource" class="dlp-search-sel">' +
        '<option value="">' + esc(t('searchSourceAll')) + '</option>' +
        '<option value="managed">' + esc(t('searchSourceManaged')) + '</option>' +
        '<option value="local">' + esc(t('searchSourceLocal')) + '</option>' +
      '</select>' +
      '<select id="dlpSearchStatus" class="dlp-search-sel">' +
        '<option value="">' + esc(t('searchStatusAll')) + '</option>' +
        '<option value="dup">' + esc(t('searchStatusDup')) + '</option>' +
        '<option value="version">' + esc(t('searchStatusVersion')) + '</option>' +
        '<option value="missing">' + esc(t('searchStatusMissing')) + '</option>' +
      '</select>' +
      '<span class="dlp-search-meta" id="dlpSearchMeta"></span>';

    panel.insertBefore(bar, tabs);
    input = bar.querySelector('#dlpSearchInput');
    typeSel = bar.querySelector('#dlpSearchType');
    sourceSel = bar.querySelector('#dlpSearchSource');
    statusSel = bar.querySelector('#dlpSearchStatus');
    metaEl = bar.querySelector('#dlpSearchMeta');
    const v = view('search', t('searchTab'), () => render());
    if (!v) return;
    resultsEl = v.body;
    resultsEl.classList.add('dlp-search-results');

    input.addEventListener('input', () => { state.expanded = false; runDebounced(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); run(true); }
      if (e.key === 'Escape') input.blur();
    });
    [typeSel, sourceSel, statusSel].forEach(sel =>
      sel.addEventListener('change', () => { if (input.value.trim()) run(true); }));

    document.addEventListener('keydown', (e) => {
      const k = e.key && e.key.toLowerCase();
      if (!((e.metaKey || e.ctrlKey) && k === 'k')) return;
      if (!isDoclibVisible()) return;
      e.preventDefault();
      input.focus();
      input.select();
    });

    renderMeta();
    loadStatus();
  }

  function focus() {
    if (!input) return;
    const view = document.getElementById('doclibView');
    if (view && view.classList.contains('hidden')) return;
    input.focus();
    input.select();
  }

  window.DoclibSearchPanel = { focus, refresh: () => run(true) };
  whenDoclib(mount);
})();
