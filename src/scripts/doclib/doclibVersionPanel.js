// ============================================================
// doclibVersionPanel.js — 版本族面板（渲染层）
//
// 展示「近似同名」文件族（v1/v2/(1)/副本/定稿…），按版本号与修改时间排序；
// 「标为最新」记录 versionPins 标记（不改磁盘、不改主路径）。
// ============================================================
(function () {
  'use strict';

  const P = window.DoclibPanels;
  const { t, esc, call, api, fmtSize, fmtTime, toast, view, activateView } = P;

  let m = null;
  let data = null;
  let focusGroup = '';

  function ensure() {
    if (!m) m = view('versions', t('verTab'), () => load());
    return m;
  }

  function open(groupId) {
    focusGroup = String(groupId || '');
    if (!ensure()) return;
    activateView('versions');
  }

  async function load() {
    if (!m) return;
    m.body.innerHTML = '<div class="dlp-loading">' + esc(t('loading')) + '</div>';
    try {
      data = await call(api().versions({ limit: 500 }));
    } catch (e) {
      m.body.innerHTML = '<div class="dlp-empty">' + esc(t('error') + ': ' + (e.code || e.message)) + '</div>';
      return;
    }
    render();
  }

  function render() {
    if (!m) return;
    const all = (data && data.groups) || [];
    const list = focusGroup ? all.filter(g => g.groupId === focusGroup) : all;
    m.body.innerHTML = '';

    if (!list.length) {
      const box = document.createElement('div');
      box.className = 'dlp-empty';
      box.innerHTML = '<div class="dlp-empty-title">' + esc(t('verEmpty')) + '</div>' +
        (focusGroup
          ? '<button type="button" class="dl-btn" data-act="all">' + esc(t('searchAll')) + '</button>'
          : '');
      const b = box.querySelector('[data-act="all"]');
      if (b) b.addEventListener('click', () => { focusGroup = ''; render(); });
      m.body.appendChild(box);
      return;
    }

    const head = document.createElement('div');
    head.className = 'dlp-ver-top';
    head.innerHTML = '<span>' + esc(String(list.length) + ' ' + t('unitGroups')) + '</span>' +
      (focusGroup
        ? '<button type="button" class="dl-btn sm" data-act="all">' + esc(t('searchAll')) + '</button>'
        : '');
    const allBtn = head.querySelector('[data-act="all"]');
    if (allBtn) allBtn.addEventListener('click', () => { focusGroup = ''; render(); });
    m.body.appendChild(head);

    list.forEach(g => m.body.appendChild(groupEl(g)));
  }

  function groupEl(g) {
    const card = document.createElement('div');
    card.className = 'dlp-ver-group';
    const head = document.createElement('div');
    head.className = 'dlp-ver-head';
    head.innerHTML =
      '<span class="dlp-ver-name" title="' + esc(g.label) + '">' + esc(g.label) + '</span>' +
      '<span class="dlp-ver-count">' + esc(t('verCount', { n: g.versions.length })) + '</span>' +
      '<span class="dlp-ver-total">' + esc(fmtSize(g.totalSize)) + '</span>';
    card.appendChild(head);

    const list = document.createElement('div');
    list.className = 'dlp-ver-list';
    g.versions.forEach((v, i) => {
      const row = document.createElement('div');
      row.className = 'dlp-ver-row' + (i === 0 ? ' latest' : '');
      const tag = i === 0
        ? '<span class="dlp-badge ver">' + esc(t('verLatest')) + '</span>'
        : (v.pinned ? '<span class="dlp-badge pin">' + esc(t('verPinned')) + '</span>' : '');
      row.innerHTML =
        '<span class="dlp-ver-idx">v' + (g.versions.length - i) + '</span>' +
        '<div class="dlp-ver-main">' +
          '<div class="dlp-ver-file">' + esc(v.name) + tag + '</div>' +
          '<div class="dlp-ver-path" title="' + esc(v.path) + '">' + esc(v.path) + '</div>' +
        '</div>' +
        '<div class="dlp-ver-meta">' + esc(fmtSize(v.size)) + '<br>' + esc(fmtTime(v.mtime)) + '</div>' +
        '<div class="dlp-ver-actions">' +
          '<button type="button" class="dl-btn sm" data-act="open">' + esc(t('open')) + '</button>' +
          '<button type="button" class="dl-btn sm" data-act="reveal">' + esc(t('reveal')) + '</button>' +
          '<button type="button" class="dl-btn sm" data-act="pin"' + (i === 0 ? ' disabled' : '') + '>' +
            esc(t('verSetPinned')) + '</button>' +
        '</div>';

      row.querySelector('[data-act="open"]').addEventListener('click', async () => {
        try { await call(api().openPath({ path: v.path })); }
        catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
      });
      row.querySelector('[data-act="reveal"]').addEventListener('click', () => P.reveal(v.path));
      row.querySelector('[data-act="pin"]').addEventListener('click', async () => {
        try {
          await call(api().versionSetPrimary({ groupId: g.groupId, path: v.path }));
          toast(t('verPinnedDone'), 'success');
          await load();
        } catch (e) { toast(t('error') + ': ' + (e.code || e.message), 'error'); }
      });
      list.appendChild(row);
    });
    card.appendChild(list);
    return card;
  }

  window.DoclibVersionPanel = { open };

  P.whenDoclib(() => { ensure(); });
})();
