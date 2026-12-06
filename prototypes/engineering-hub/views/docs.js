/* 工程文档：记事本「工程文档」分类 */
(function () {
  'use strict';
  const { icon, esc, docType, badge } = window.UI;

  function docIcon(d) {
    return `<span class="doc-icon type-${esc(d.type)}">${icon('fileText', 14)}</span>`;
  }

  function row(d) {
    const dt = docType(d.type);
    return `
      <div class="list-row clickable" data-action="open-doc" data-id="${esc(d.id)}">
        ${docIcon(d)}
        <div class="cell-main">
          <div class="cell-title">${esc(d.title)}</div>
          <div class="cell-sub">
            <span>${esc(d.source)}</span>
            <span>·</span>
            <span>${esc(d.updatedAt)}</span>
          </div>
        </div>
        <div>${badge(dt.label, dt.tone)}</div>
        <div class="cell-right">${icon('chevronRight', 15)}</div>
      </div>`;
  }

  function render(project) {
    const state = window.EngineeringState.get();
    const all = window.Mock.docs.filter((d) => d.projectId === project.id);
    const list = window.EngineeringState.docs();
    const filters = [
      ['all', '全部'], ['requirement', '需求'], ['design', '设计'],
      ['spec', 'Spec'], ['architecture', '架构'], ['release-notes', '发布说明']
    ];
    return `
      <div class="content-inner">
        <div class="doc-breadcrumb">${icon('notebook', 12)}记事本 <span>/</span> <b>工程文档</b> <span>/</span> <b>${esc(project.name)}</b></div>
        <div class="doc-toolbar">
          <div class="filter-group">
            ${filters.map(([key, label]) => `
              <button class="filter-chip ${state.docsFilter === key ? 'active' : ''}" data-action="docs-filter" data-filter="${key}">${label}</button>
            `).join('')}
          </div>
          <span class="spacer"></span>
          <button class="btn ghost sm" data-action="open-notebook">${icon('external', 14)}在记事本中查看</button>
          <button class="btn ghost sm" data-action="import-doc">${icon('plus', 14)}导入文档</button>
          <button class="btn primary sm" data-action="new-doc">${icon('plus', 14)}新建文档</button>
        </div>

        <div class="card doc-list">
          <div class="card-head">
            <div>
              <div class="card-title">工程文档</div>
              <div class="card-sub">${list.length} 篇 · 按记事本分类归档，研发库只保存引用</div>
            </div>
            <span class="badge badge-neutral">${all.length} 篇总计</span>
          </div>
          ${list.length ? list.map(row).join('') : `
            <div class="empty">
              <div class="empty-icon">${icon('fileText', 20)}</div>
              <div class="empty-title">这个分类下还没有文档</div>
              <div class="empty-text">导入设计稿、需求或 Spec，正文会保存到记事本，并自动归入当前工程文件夹。</div>
              <button class="btn primary sm" data-action="import-doc">${icon('plus', 14)}导入第一篇文档</button>
            </div>`}
        </div>
      </div>`;
  }

  function detail(id) {
    const d = window.Mock.docs.find((x) => x.id === id);
    if (!d) return '';
    const dt = docType(d.type);
    return `
      <div class="drawer-backdrop" data-action="close-drawer"></div>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label="文档详情">
        <div class="drawer-head">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
              ${badge(dt.label, dt.tone)}
              <span class="inline-note">${esc(d.updatedAt)}</span>
            </div>
            <div style="margin-top:6px;font-size:16px;font-weight:730;letter-spacing:-.02em;line-height:1.35">${esc(d.title)}</div>
          </div>
          <button class="btn icon-only ghost" data-action="close-drawer" aria-label="关闭" style="margin-top:-4px">${icon('x', 16)}</button>
        </div>
        <div class="drawer-body">
          <div class="doc-meta-grid">
            ${badge('记事本 · 工程文档', 'teal')}
            ${badge(d.source, 'neutral')}
            <span class="badge badge-neutral mono">${esc(d.noteId)}</span>
          </div>
          <div class="doc-preview">${esc(d.preview)}

这里是演示正文。正式实现时，正文保存在记事本笔记中，工程中心只保存 noteId、文档类型与来源路径；研发库不会复制正文。

关联发布：v3.8.2 / prod；敏感值仍由研发库统一管理。</div>
          <div class="detail-section">
            <div class="detail-section-title">${icon('link', 14)}关联信息</div>
            <dl class="detail-kv">
              <dt>所属工程</dt><dd>${esc(window.Mock.projects.find((p) => p.id === d.projectId)?.name || '')}</dd>
              <dt>记事本分类</dt><dd>工程文档</dd>
              <dt>文件夹</dt><dd>${esc(window.Mock.projects.find((p) => p.id === d.projectId)?.name || '')} · 工程文档</dd>
              <dt>来源</dt><dd>${esc(d.source)}</dd>
            </dl>
          </div>
        </div>
        <div class="drawer-foot">
          <button class="btn ghost" data-action="close-drawer">关闭</button>
          <span style="flex:1"></span>
          <button class="btn primary" data-action="open-notebook">${icon('external', 14)}在记事本中打开</button>
        </div>
      </aside>`;
  }

  window.Views = window.Views || {};
  window.Views.docs = render;
  window.Views.docDrawer = detail;
})();
