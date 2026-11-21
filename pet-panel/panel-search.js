'use strict';

/**
 * 面板「文件检索」页：本机文件 + 豆包产物 + 豆包归档文档，一次输入并行检索。
 * 输入为空时展示近 7 天检索记录（时间倒序），点击记录可重新检索。
 */

window.PanelSearch = (function () {
  const items = window.PanelSearchItems;
  const LOCAL_SOURCE_LABEL = {
    index: '文档库索引',
    spotlight: 'Spotlight',
    'index+spotlight': '文档库索引 + Spotlight',
    fs: '降级扫描',
  };

  let api = null;
  let els = null;
  let onGiveToChat = null;
  let state = null;
  let flat = [];
  let selected = -1;
  let selectedKey = '';
  let timer = null;
  let historyTimer = null;
  let requestId = 0;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function section(title, hintText) {
    const box = el('div', 'db-section');
    box.appendChild(el('div', 'db-section-title', title));
    if (hintText) box.appendChild(el('span', 'db-section-hint', hintText));
    return box;
  }

  function hint(text) {
    if (els && els.hint) els.hint.textContent = text || '';
  }

  function setBusy(busy) {
    if (!els || !els.searchBtn) return;
    els.searchBtn.disabled = !!busy;
    els.searchBtn.textContent = busy ? '检索中' : '检索';
    els.searchBtn.classList.toggle('busy', !!busy);
  }

  function setFooterPath(text) {
    if (!els) return;
    els.footer.textContent = text || '';
    els.footer.title = text || '';
  }

  // ── 格式化 ──

  function fmtAgo(ts) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  // ── 检索记录 ──

  function showHistory() {
    if (!els) return;
    els.list.innerHTML = '';
    flat = [];
    selected = -1;
    selectedKey = '';
    setFooterPath('');
    const history = window.PanelSearchHistory;
    const rows = history ? history.read() : [];
    if (!rows.length) {
      els.list.appendChild(el('div', 'queue-empty', '输入关键词，检索豆包归档、产物与本机文件'));
      return;
    }
    els.list.appendChild(section('最近检索', `近 ${history.maxDays} 天 · 时间倒序`));
    for (const row of rows) {
      const node = el('div', 'result');
      node.appendChild(el('div', 'name', row.q));
      const meta = [];
      if (row.count) meta.push(`${row.count} 个结果`);
      meta.push(fmtAgo(row.ts));
      node.appendChild(el('div', 'dir', meta.join(' · ')));
      node.addEventListener('click', () => {
        els.searchInput.value = row.q;
        runSearch();
      });
      els.list.appendChild(node);
    }
  }

  // ── 结果归一化（见 panel-search-items.js） ──

  function buildGroups() {
    return items.buildGroups(state);
  }

  function updateHint() {
    if (!state) return;
    const groups = buildGroups();
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    const pending = [];
    if (state.pending.docs || state.pending.artifacts) pending.push('豆包');
    if (state.pending.local) pending.push('本机');
    if (pending.length) {
      hint(`检索中… ${pending.join('、')}${total ? ` · 已找到 ${total} 个` : ''}`);
      return;
    }
    const counts = {};
    for (const g of groups) counts[g.kind] = g.items.length;
    const parts = [];
    if (counts.docs) parts.push(`归档 ${counts.docs}`);
    if (counts.artifacts) parts.push(`产物 ${counts.artifacts}`);
    if (counts.local) parts.push(`本机 ${counts.local}`);
    const localSrc = LOCAL_SOURCE_LABEL[state.searchSource] || '';
    const failed = Object.keys(state.error || {}).length > 0;
    hint(`${total} 个结果${parts.length ? ` · ${parts.join(' · ')}` : ''} · ${state.elapsedMs || 0} ms`
      + `${localSrc && counts.local ? ` · ${localSrc}` : ''}${failed ? ' · 部分来源不可用' : ''}`);
  }

  // ── 渲染 ──

  function resultRow(it, idx) {
    const row = el('div', 'result');
    row.dataset.idx = String(idx);
    const name = el('div', 'name');
    name.appendChild(document.createTextNode(it.name));
    const tag = it.kind === 'docs' ? '归档' : it.kind === 'artifacts' ? '产物' : '本机';
    name.appendChild(el('span', 'tag', tag));
    row.appendChild(name);
    row.appendChild(el('div', 'dir', it.sub));
    row.addEventListener('click', () => select(idx));
    row.addEventListener('dblclick', () => openItem(it));
    return row;
  }

  function render() {
    if (!els) return;
    els.list.innerHTML = '';
    if (!state) {
      showHistory();
      return;
    }
    const groups = buildGroups();
    flat = [];
    for (const group of groups) {
      els.list.appendChild(section(group.title, `${group.items.length} 个`));
      for (const it of group.items) {
        flat.push(it);
        els.list.appendChild(resultRow(it, flat.length - 1));
      }
    }
    if (!flat.length) {
      const pending = state.pending.docs || state.pending.artifacts || state.pending.local;
      els.list.appendChild(el('div', 'queue-empty',
        pending ? '正在检索…' : '没有找到匹配文件 · 可调整来源或检索范围再试'));
    }
    if (!flat.length) {
      selected = -1;
      selectedKey = '';
    } else {
      let idx = flat.findIndex((entry) => items.itemKey(entry) === selectedKey);
      if (idx < 0) idx = 0;
      selected = idx;
      selectedKey = items.itemKey(flat[idx]);
    }
    paintSelection();
    setFooterPath(selected >= 0 ? (flat[selected].url || flat[selected].path || '') : '');
  }

  function paintSelection() {
    if (!els) return;
    els.list.querySelectorAll('.result[data-idx]').forEach((node) => {
      node.classList.toggle('selected', Number(node.dataset.idx) === selected);
    });
  }

  function select(idx) {
    if (!flat[idx]) return;
    selected = idx;
    selectedKey = items.itemKey(flat[idx]);
    paintSelection();
    const node = els.list.querySelector(`.result[data-idx="${idx}"]`);
    if (node) node.scrollIntoView({ block: 'nearest' });
    setFooterPath(flat[idx].url || flat[idx].path || '');
  }

  // ── 检索 ──

  function resetState(query) {
    state = {
      query,
      docs: [],
      artifacts: [],
      local: [],
      pending: { docs: false, artifacts: false, local: false },
      error: {},
      startedAt: Date.now(),
      elapsedMs: 0,
      searchSource: '',
    };
    selectedKey = '';
  }

  function partDone(rid) {
    if (rid !== requestId || !state) return;
    updateHint();
    render();
  }

  function scheduleHistoryRecord(rid, query, count) {
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => {
      if (rid !== requestId || !window.PanelSearchHistory) return;
      window.PanelSearchHistory.record(query, count);
    }, 900);
  }

  async function runSearch() {
    if (!els) return;
    const query = els.searchInput.value.trim();
    clearTimeout(timer);
    clearTimeout(historyTimer);
    if (!query) {
      requestId += 1;
      state = null;
      setBusy(false);
      hint(`输入关键词检索豆包归档、产物与本机文件 · 记录保留 ${window.PanelSearchHistory.maxDays} 天`);
      render();
      return;
    }

    const rid = ++requestId;
    resetState(query);
    setBusy(true);
    hint('检索中…');
    render();

    const source = els.sourceSelect.value;
    const jobs = [];

    if (source !== 'local') {
      state.pending.docs = true;
      state.pending.artifacts = true;
      jobs.push(
        api.doubaoSearchDocs({ query, sort: 'time-desc', limit: 100 })
          .then((r) => {
            if (rid !== requestId || !state) return;
            state.pending.docs = false;
            if (r && r.ok) state.docs = Array.isArray(r.items) ? r.items : [];
            else state.error.docs = (r && r.error) || 'FAILED';
            partDone(rid);
          })
          .catch(() => {
            if (rid !== requestId || !state) return;
            state.pending.docs = false;
            state.error.docs = 'FAILED';
            partDone(rid);
          })
      );
      jobs.push(
        api.doubaoSearchArtifacts({ query, sort: 'time-desc', limit: 100 })
          .then((r) => {
            if (rid !== requestId || !state) return;
            state.pending.artifacts = false;
            if (r && r.ok) state.artifacts = Array.isArray(r.items) ? r.items : [];
            else state.error.artifacts = (r && r.error) || 'FAILED';
            partDone(rid);
          })
          .catch(() => {
            if (rid !== requestId || !state) return;
            state.pending.artifacts = false;
            state.error.artifacts = 'FAILED';
            partDone(rid);
          })
      );
    }

    if (source !== 'doubao') {
      state.pending.local = true;
      jobs.push(
        api.search({ query, scope: els.scopeSelect.value, requestId: rid })
          .then((res) => {
            if (rid !== requestId || !state) return;
            state.pending.local = false;
            if (res && res.source === 'error') state.error.local = res.error || 'FAILED';
            else state.local = Array.isArray(res && res.items) ? res.items : [];
            state.searchSource = (res && res.source) || '';
            partDone(rid);
          })
          .catch(() => {
            if (rid !== requestId || !state) return;
            state.pending.local = false;
            state.error.local = 'FAILED';
            partDone(rid);
          })
      );
    }

    await Promise.all(jobs);
    if (rid !== requestId || !state) return;
    state.elapsedMs = Date.now() - state.startedAt;
    setBusy(false);
    updateHint();
    render();
    scheduleHistoryRecord(rid, query, flat.length);
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 250);
  }

  // ── 操作 ──

  function openItem(it) {
    if (!it) return;
    if (it.openKind === 'link') {
      if (it.url) api.doubaoOpenLink({ url: it.url });
      return;
    }
    if (it.openKind === 'artifact') {
      if (it.taskId && it.rel) api.doubaoOpen({ taskId: it.taskId, action: 'artifact', rel: it.rel });
      return;
    }
    if (it.openKind === 'workspace') {
      if (it.path) api.doubaoOpenPath({ path: it.path });
      return;
    }
    if (it.path) api.searchOpen({ path: it.path });
  }

  function revealItem(it) {
    if (!it) return;
    if (it.openKind === 'artifact') {
      if (it.taskId && it.rel) {
        api.doubaoOpen({ taskId: it.taskId, action: 'artifact', rel: it.rel, reveal: true });
      }
      return;
    }
    if (it.openKind === 'workspace') {
      if (it.path) api.doubaoOpenPath({ path: it.path, reveal: true });
      return;
    }
    if (it.openKind === 'path' && it.path) api.searchOpen({ path: it.path, reveal: true });
  }

  function actionsForSelected(kind) {
    const it = flat[selected];
    if (!it) return;
    const target = it.url || it.path;
    if (kind === 'open') openItem(it);
    else if (kind === 'reveal') revealItem(it);
    else if (kind === 'copy' && target) api.copyText(target);
    else if (kind === 'give' && target && onGiveToChat) onGiveToChat(target);
  }

  // ── 生命周期 ──

  function updateSourceUi() {
    if (!els) return;
    const doubaoOnly = els.sourceSelect.value === 'doubao';
    els.scopeSelect.disabled = doubaoOnly;
  }

  async function init(opts) {
    api = opts.api;
    els = opts.els;
    onGiveToChat = opts.onGiveToChat || null;

    els.searchInput.addEventListener('input', schedule);
    els.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        if (!flat.length) return;
        e.preventDefault();
        select(Math.min(flat.length - 1, selected + 1));
      } else if (e.key === 'ArrowUp') {
        if (!flat.length) return;
        e.preventDefault();
        select(Math.max(0, selected - 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        const query = els.searchInput.value.trim();
        if (flat[selected] && state && state.query === query) openItem(flat[selected]);
        else runSearch();
      }
    });
    els.scopeSelect.addEventListener('change', () => {
      api.setOption('pet.search.scope', els.scopeSelect.value);
      runSearch();
    });
    els.sourceSelect.addEventListener('change', () => {
      updateSourceUi();
      runSearch();
    });

    try {
      const roots = await api.searchRoots();
      if (roots && roots.scope) els.scopeSelect.value = roots.scope;
    } catch (_) {}
    updateSourceUi();
    hint(`输入关键词检索豆包归档、产物与本机文件 · 记录保留 ${window.PanelSearchHistory.maxDays} 天`);
    render();
  }

  function focus() {
    if (els && els.searchInput) els.searchInput.focus();
  }

  function runNow() {
    if (!els) return;
    clearTimeout(timer);
    runSearch();
  }

  function openWith(seed) {
    if (!seed || !seed.query || !els) return;
    els.searchInput.value = String(seed.query);
    runSearch();
  }

  return { init, focus, openWith, runNow, actionsForSelected };
})();
