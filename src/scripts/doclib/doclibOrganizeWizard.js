// ============================================================
// doclibOrganizeWizard.js — 文档整理向导（渲染层）
//
// 三个页签：
//   ① 受管目录：添加/移除目录、可整理 / 仅索引、立即扫描
//   ② 桌面清理：选目录 → 预览分类 → 软链归档（默认）/ 移动归档 → 执行
//   ③ 归类规则：自定义关键词/扩展名/目录前缀 → 目标分类
// ============================================================
(function () {
  'use strict';

  const P = window.DoclibPanels;
  const { t, esc, call, api, fmtSize, toast, view, activateView } = P;

  const STATUS_LABEL = {
    zh: { move: '移动', 'link-only': '库内已有·补链接', unmatched: '待分类' },
    en: { move: 'Move', 'link-only': 'Existing · link', unmatched: 'Unsorted' },
  };

  function statusLabel(s) {
    const lang = (window.i18n && window.i18n.locale === 'en') ? 'en' : 'zh';
    return (STATUS_LABEL[lang] && STATUS_LABEL[lang][s]) || s || '';
  }

  const state = {
    tab: 'roots',
    roots: [], rootsBusy: false,
    deskSource: '', deskMode: 'link', deskPreview: null, deskSel: new Set(), deskBusy: false,
    rules: [], rulesBusy: false,
  };

  let m = null;
  let bound = false;

  function ensure() {
    if (!m) m = view('wizard', t('wizTab'), onShow);
    return m;
  }

  function onShow() {
    if (!bound) { bind(); bound = true; }
    render();
    loadRoots();
    loadRules();
    initDeskSource();
  }

  function open(tab) {
    state.tab = ['roots', 'desktop', 'rules'].includes(tab) ? tab : 'roots';
    state.deskPreview = null;
    state.deskSel = new Set();
    state.rootsBusy = false;
    state.deskBusy = false;
    state.rulesBusy = false;
    if (!ensure()) return;
    activateView('wizard');
  }

  async function initDeskSource() {
    if (state.deskSource) return;
    try {
      const r = await call(api().desktopPath());
      if (r && r.path) state.deskSource = r.path;
    } catch (e) {}
    if (m && state.tab === 'desktop') render();
  }

  async function loadRoots() {
    try {
      const r = await call(api().managedRoots({ action: 'list' }));
      state.roots = r.roots || [];
    } catch (e) {
      state.roots = [];
      toast(t('error') + ': ' + (e.code || e.message), 'error');
    }
    if (m && state.tab === 'roots') render();
  }

  async function loadRules() {
    try {
      const r = await call(api().getOrganizeRules());
      state.rules = r.rules || [];
    } catch (e) {
      state.rules = [];
    }
    if (m && state.tab === 'rules') render();
  }

  /* ---------------- 事件 ---------------- */

  function bind() {
    m.body.addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]');
      if (!el || el.disabled) return;
      const act = el.dataset.act;
      if (act === 'tab') { state.tab = el.dataset.tab; render(); return; }
      if (act === 'roots-add') return addRoot();
      if (act === 'roots-scan') return scanRoots();
      if (act === 'roots-remove') return removeRoot(el.dataset.key);
      if (act === 'desk-choose') return chooseDesk();
      if (act === 'desk-scan') return doPreview();
      if (act === 'desk-apply') return applyDesk();
      if (act === 'rule-add') { addRule(); return; }
      if (act === 'rule-save') return saveRules();
      if (act === 'rule-del') {
        state.rules.splice(Number(el.dataset.i), 1);
        render();
      }
    });

    m.body.addEventListener('change', (e) => {
      const el = e.target;
      const act = el.dataset.act;
      if (act === 'root-mode') return setRootMode(el.dataset.key, el.value);
      if (act === 'desk-mode') {
        state.deskMode = el.value === 'move' ? 'move' : 'link';
        render();
        return;
      }
      if (act === 'desk-item') {
        const key = el.dataset.key;
        if (el.checked) state.deskSel.add(key); else state.deskSel.delete(key);
        render();
        return;
      }
      if (act === 'desk-group') {
        const gi = Number(el.dataset.g);
        const g = state.deskPreview && state.deskPreview.groups[gi];
        if (!g) return;
        g.items.forEach(it => {
          if (el.checked) state.deskSel.add(it.key); else state.deskSel.delete(it.key);
        });
        render();
      }
    });
  }

  /* ---------------- 受管目录 ---------------- */

  async function addRoot() {
    if (state.rootsBusy) return;
    state.rootsBusy = true;
    try {
      const r = await call(api().managedRoots({ action: 'add', mode: 'manage' }));
      if (!r.canceled) state.roots = r.roots || state.roots;
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
    finally { state.rootsBusy = false; render(); }
  }

  async function scanRoots() {
    if (state.rootsBusy) return;
    state.rootsBusy = true; render();
    try {
      const r = await call(api().managedRoots({ action: 'scan' }));
      state.roots = r.roots || state.roots;
      toast(t('rootsScanDone', { n: r.scannedFiles || 0 }), 'success');
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
    finally { state.rootsBusy = false; render(); }
  }

  async function setRootMode(key, mode) {
    try {
      const r = await call(api().managedRoots({ action: 'set-mode', key, mode }));
      state.roots = r.roots || state.roots;
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
    render();
  }

  async function removeRoot(key) {
    if (!key || !confirm(t('rootsRemoveConfirm'))) return;
    try {
      const r = await call(api().managedRoots({ action: 'remove', key }));
      state.roots = r.roots || state.roots;
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
    render();
  }

  /* ---------------- 桌面清理 ---------------- */

  async function chooseDesk() {
    try {
      const r = await call(api().chooseDir());
      if (r && r.path) {
        state.deskSource = r.path;
        state.deskPreview = null;
        state.deskSel = new Set();
        render();
      }
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  async function doPreview() {
    if (state.deskBusy) return;
    if (!state.deskSource) return;
    state.deskBusy = true; render();
    try {
      const r = await call(api().organizePreview({ sourceRoot: state.deskSource, mode: state.deskMode }));
      if (!r || r.canceled) return;
      state.deskPreview = r;
      state.deskSel = new Set((r.plan.items || []).filter(i => i.selected).map(i => i.key));
    } catch (e) {
      state.deskPreview = null;
      if (e.code === 'LIBRARY_REQUIRED' || e.code === 'NO_LIBRARY_ROOT') toast(t('libRequired'), 'error');
      else toast(t('error') + ': ' + (e.code || e.message), 'error');
    } finally {
      state.deskBusy = false;
      render();
    }
  }

  async function applyDesk() {
    const pv = state.deskPreview;
    if (!pv || !pv.plan) return;
    const items = (pv.plan.items || []).map(it => ({ ...it, selected: state.deskSel.has(it.key) }));
    const n = items.filter(i => i.selected).length;
    if (!n) return toast(t('deskNothingSelected'), 'error');
    if (state.deskMode === 'move' && !confirm(t('deskApplyConfirm', { n }))) return;
    try {
      const r = await call(api().organizeApply({
        items, mode: state.deskMode, sourceRoot: pv.source || state.deskSource, confirm: true,
      }));
      toast(t('deskDone', {
        moved: r.moved || 0, links: r.linksCreated || 0, skipped: r.skipped || 0,
      }), 'success');
      state.deskPreview = null;
      state.deskSel = new Set();
      await doPreview();
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
  }

  /* ---------------- 归类规则 ---------------- */

  function addRule() {
    state.rules.push({
      id: '', name: '', priority: 50, target: '',
      match: { ext: [], nameKeywords: [], dirPrefix: '', mtimeBefore: '' },
    });
    render();
    if (m) m.body.scrollTop = m.body.scrollHeight;
  }

  async function saveRules() {
    if (state.rulesBusy || !m) return;
    const rows = Array.from(m.body.querySelectorAll('[data-rule-row]'));
    const rules = rows.map(row => {
      const get = (f) => {
        const el = row.querySelector('[data-f="' + f + '"]');
        return el ? el.value : '';
      };
      return {
        id: row.dataset.id || '',
        name: get('name'),
        priority: get('priority'),
        target: get('target'),
        match: {
          nameKeywords: get('keywords'),
          ext: get('exts'),
          dirPrefix: get('dirPrefix'),
        },
      };
    });
    const bad = rules.some(r => {
      const hasMatch = (r.match.ext && r.match.ext.trim()) ||
        (r.match.nameKeywords && r.match.nameKeywords.trim()) ||
        (r.match.dirPrefix && r.match.dirPrefix.trim());
      return !r.target.trim() || !hasMatch;
    });
    if (bad) return toast(t('rulesRequired'), 'error');
    state.rulesBusy = true;
    try {
      const r = await call(api().setOrganizeRules({ rules }));
      state.rules = r.rules || [];
      toast(t('rulesSaved'), 'success');
    } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
    finally { state.rulesBusy = false; render(); }
  }

  /* ---------------- 渲染 ---------------- */

  function tabBtn(key, label) {
    return '<button type="button" class="dlp-wiz-tab' + (state.tab === key ? ' active' : '') +
      '" data-act="tab" data-tab="' + key + '">' + esc(label) + '</button>';
  }

  function rootsPane() {
    const rows = state.roots.length ? state.roots.map(r => {
      const modes =
        '<select class="dlp-select" data-act="root-mode" data-key="' + esc(r.key) + '">' +
          '<option value="manage"' + (r.mode === 'manage' ? ' selected' : '') + '>' + esc(t('rootsModeManage')) + '</option>' +
          '<option value="index"' + (r.mode === 'index' ? ' selected' : '') + '>' + esc(t('rootsModeIndex')) + '</option>' +
        '</select>';
      return '<div class="dlp-root-row' + (r.present ? '' : ' missing') + '">' +
        '<span class="dlp-root-path" title="' + esc(r.path) + '">' + esc(r.path) + '</span>' +
        '<span class="dlp-root-docs">' + esc(t('rootsDocs', { n: r.docCount || 0 })) + '</span>' +
        (r.present ? '' : '<span class="dlp-badge miss">' + esc(t('rootsMissing')) + '</span>') +
        modes +
        '<button type="button" class="dl-btn sm" data-act="roots-remove" data-key="' + esc(r.key) + '">' +
          esc(t('rootsRemove')) + '</button>' +
      '</div>';
    }).join('') : '<div class="dlp-empty"><div class="dlp-empty-title">' + esc(t('rootsEmpty')) + '</div></div>';

    return '<div class="dlp-wiz-bar">' +
        '<button type="button" class="dl-btn primary" data-act="roots-add"' + (state.rootsBusy ? ' disabled' : '') + '>' +
          esc(t('rootsAdd')) + '</button>' +
        '<button type="button" class="dl-btn" data-act="roots-scan"' + (state.rootsBusy ? ' disabled' : '') + '>' +
          esc(state.rootsBusy ? t('rootsScanning') : t('rootsScan')) + '</button>' +
        '<span class="dlp-hint">' + esc(t('rootsHint')) + '</span>' +
      '</div>' +
      '<div class="dlp-roots">' + rows + '</div>';
  }

  function deskPane() {
    const pv = state.deskPreview;
    let body = '<div class="dlp-empty"><div class="dlp-empty-title">' +
      esc(state.deskBusy ? t('loading') : t('deskNoPreview')) + '</div></div>';

    if (pv && pv.groups) {
      if (!pv.groups.length) {
        body = '<div class="dlp-empty"><div class="dlp-empty-title">' + esc(t('deskEmpty')) + '</div></div>';
      } else {
        body = pv.groups.map((g, gi) => {
          const allSel = g.items.length && g.items.every(it => state.deskSel.has(it.key));
          const items = g.items.map(it => {
            const seg = it.primary && Array.isArray(it.primary.segments)
              ? it.primary.segments.join(' / ') : '';
            return '<div class="dlp-desk-item">' +
              '<label class="dlp-check"><input type="checkbox" data-act="desk-item" data-key="' + esc(it.key) + '"' +
                (state.deskSel.has(it.key) ? ' checked' : '') + '></label>' +
              '<span class="dlp-desk-name" title="' + esc(it.source) + '">' + esc(it.name) + '</span>' +
              '<span class="dlp-desk-target">' + esc(seg) + '</span>' +
              '<span class="dlp-badge">' + esc(statusLabel(it.status)) + '</span>' +
              '<span class="dlp-desk-size">' + esc(fmtSize(it.size)) + '</span>' +
            '</div>';
          }).join('');
          return '<div class="dlp-desk-group">' +
            '<div class="dlp-desk-ghead">' +
              '<label class="dlp-check"><input type="checkbox" data-act="desk-group" data-g="' + gi + '"' +
                (allSel ? ' checked' : '') + '></label>' +
              '<span class="dlp-desk-gname">' + esc(g.label) + '</span>' +
              '<span class="dlp-desk-gstat">' + g.count + ' · ' + esc(fmtSize(g.size)) + '</span>' +
            '</div>' +
            '<div class="dlp-desk-items">' + items + '</div>' +
          '</div>';
        }).join('');
      }
    }

    const guard = pv && pv.guard && pv.guard.prunedCount
      ? '<span class="dlp-warn">' + esc(t('deskGuard', { n: pv.guard.prunedCount })) + '</span>' : '';
    const matched = pv && pv.rulesMatched
      ? '<span class="dlp-ok">' + esc(t('deskRulesMatched', { n: pv.rulesMatched })) + '</span>' : '';
    const summary = pv
      ? '<div class="dlp-desk-summary">' +
          '<span>' + esc(t('deskTotal', { n: (pv.plan.items || []).length })) + '</span>' +
          '<span>' + esc(t('deskSelected', { n: state.deskSel.size })) + '</span>' +
          guard + matched +
        '</div>'
      : '';

    return '<div class="dlp-wiz-bar">' +
        '<span class="dlp-label">' + esc(t('deskSource')) + '</span>' +
        '<span class="dlp-desk-source" title="' + esc(state.deskSource) + '">' + esc(state.deskSource) + '</span>' +
        '<button type="button" class="dl-btn sm" data-act="desk-choose">' + esc(t('deskChoose')) + '</button>' +
      '</div>' +
      '<div class="dlp-dup-modebar">' +
        '<label class="dlp-radio"><input type="radio" name="deskmode" data-act="desk-mode" value="link"' +
          (state.deskMode === 'link' ? ' checked' : '') + '> ' + esc(t('deskModeLink')) + '</label>' +
        '<label class="dlp-radio"><input type="radio" name="deskmode" data-act="desk-mode" value="move"' +
          (state.deskMode === 'move' ? ' checked' : '') + '> ' + esc(t('deskModeMove')) + '</label>' +
        '<span class="dlp-mode-hint">' +
          esc(state.deskMode === 'move' ? t('deskModeMoveHint') : t('deskModeLinkHint')) + '</span>' +
      '</div>' +
      '<div class="dlp-wiz-bar">' +
        '<button type="button" class="dl-btn primary" data-act="desk-scan"' + (state.deskBusy ? ' disabled' : '') + '>' +
          esc(state.deskBusy ? t('loading') : t('deskScan')) + '</button>' +
        '<button type="button" class="dl-btn" data-act="desk-apply"' +
          (pv && state.deskSel.size && !state.deskBusy ? '' : ' disabled') + '>' +
          esc(t('deskApply')) + '</button>' +
        summary +
      '</div>' +
      '<div class="dlp-desk-list">' + body + '</div>';
  }

  function ruleRow(r, i) {
    const mch = r.match || {};
    const exts = Array.isArray(mch.ext) ? mch.ext.join(',') : (mch.ext || '');
    const kws = Array.isArray(mch.nameKeywords) ? mch.nameKeywords.join(',') : (mch.nameKeywords || '');
    return '<div class="dlp-rule-row" data-rule-row data-id="' + esc(r.id || '') + '">' +
      '<input class="dlp-input" data-f="name" placeholder="' + esc(t('rulesName')) + '" value="' + esc(r.name || '') + '">' +
      '<input class="dlp-input" data-f="keywords" placeholder="' + esc(t('rulesKeywords')) + '" value="' + esc(kws) + '">' +
      '<input class="dlp-input" data-f="exts" placeholder="' + esc(t('rulesExts')) + '" value="' + esc(exts) + '">' +
      '<input class="dlp-input" data-f="dirPrefix" placeholder="' + esc(t('rulesDirPrefix')) + '" value="' + esc(mch.dirPrefix || '') + '">' +
      '<input class="dlp-input" data-f="target" placeholder="' + esc(t('rulesTarget')) + '" value="' + esc(r.target || '') + '">' +
      '<input class="dlp-input dlp-input-num" data-f="priority" type="number" placeholder="' +
        esc(t('rulesPriority')) + '" value="' + esc(String(r.priority == null ? 50 : r.priority)) + '">' +
      '<button type="button" class="dl-btn sm danger" data-act="rule-del" data-i="' + i + '">' +
        esc(t('rulesDelete')) + '</button>' +
    '</div>';
  }

  function rulesPane() {
    const rows = state.rules.length
      ? state.rules.map(ruleRow).join('')
      : '<div class="dlp-empty"><div class="dlp-empty-title">' + esc(t('rulesEmpty')) + '</div></div>';
    return '<div class="dlp-wiz-bar">' +
        '<button type="button" class="dl-btn primary" data-act="rule-add">' + esc(t('rulesAdd')) + '</button>' +
        '<button type="button" class="dl-btn" data-act="rule-save"' + (state.rulesBusy ? ' disabled' : '') + '>' +
          esc(t('commonSave')) + '</button>' +
        '<span class="dlp-hint">' + esc(t('rulesHint')) + '</span>' +
      '</div>' +
      '<div class="dlp-rules">' + rows + '</div>';
  }

  function render() {
    if (!m) return;
    const keepScroll = m.body.scrollTop;
    const pane = state.tab === 'desktop' ? deskPane() : (state.tab === 'rules' ? rulesPane() : rootsPane());
    m.body.innerHTML =
      '<div class="dlp-wiz-tabs">' +
        tabBtn('roots', t('wizTabRoots')) +
        tabBtn('desktop', t('wizTabDesktop')) +
        tabBtn('rules', t('wizTabRules')) +
      '</div>' +
      '<div class="dlp-wiz-pane">' + pane + '</div>';
    m.body.scrollTop = keepScroll;
  }

  window.DoclibOrganizeWizard = { open };

  P.whenDoclib(() => { ensure(); });
})();
