/* 工程档案（一级标签）：只展示 DocRef，不复制正文 */
(function () {
  'use strict';
  const { icon, esc, badge, docType } = window.UI;

  const TYPE_ORDER = ['requirement', 'design', 'spec', 'architecture', 'release-notes', 'other'];

  function groupDocs(docs) {
    const groups = {};
    docs.forEach((d) => {
      const key = TYPE_ORDER.indexOf(d.type) >= 0 ? d.type : 'other';
      if (!groups[key]) groups[key] = [];
      groups[key].push(d);
    });
    return TYPE_ORDER.filter((key) => groups[key] && groups[key].length)
      .map((key) => ({ key, list: groups[key] }));
  }

  function row(d) {
    const dt = docType(d.type);
    return `
      <div class="list-row clickable archive-row" data-action="archive-open" data-note="${esc(d.noteId)}" data-title="${esc(d.title)}">
        <span class="doc-icon type-${esc(d.type)}">${icon('fileText', 14)}</span>
        <div class="cell-main">
          <div class="cell-title">${esc(d.title)}</div>
          <div class="cell-sub">
            <span class="archive-note">${esc(d.noteId)}</span>
            <span>·</span>
            <span>${esc(d.source)}</span>
            <span>·</span>
            <span>${esc(d.updatedAt)}</span>
          </div>
        </div>
        <div>${badge(dt.label, dt.tone)}</div>
        <div class="cell-right inline-note">${icon('notebook', 12)}记事本</div>
      </div>`;
  }

  function groupCard(group) {
    const dt = docType(group.key);
    return `
      <div class="card archive-group">
        <div class="card-head">
          <div>
            <div class="card-title">${esc(dt.label)}</div>
            <div class="card-sub">点击在记事本中打开，研发库只保存 noteId 与类型</div>
          </div>
          <span class="badge badge-neutral">${group.list.length} 个引用</span>
        </div>
        ${group.list.map(row).join('')}
      </div>`;
  }

  function render() {
    const project = window.EngineeringState.project();
    const docs = window.Mock.docs.filter((d) => d.projectId === project.id);
    const groups = groupDocs(docs);
    return `
      <div class="content-inner">
        <div class="doc-toolbar">
          <div class="doc-breadcrumb">${icon('notebook', 12)}记事本 <span>/</span> <b>工程文档</b> <span>/</span> <b>${esc(project.name)}</b></div>
          <span class="spacer"></span>
          <span class="badge badge-neutral">${docs.length} 个 DocRef</span>
          <button class="btn ghost sm" data-action="open-notebook">${icon('external', 14)}在记事本中查看</button>
          <button class="btn ghost sm" data-action="import-doc">${icon('plus', 14)}导入文档</button>
        </div>
        <div class="alert alert-info" style="margin-bottom:14px">${icon('link', 16)}
          <div>工程档案只显示 DocRef（noteId + 类型 + 标题），点击模拟跳转记事本；不复制、不缓存正文。</div>
        </div>
        ${groups.length
          ? groups.map(groupCard).join('')
          : `<div class="card"><div class="empty">
              <div class="empty-icon">${icon('fileText', 20)}</div>
              <div class="empty-title">当前工程还没有文档引用</div>
              <div class="empty-text">在记事本「工程文档」分类新建或导入文档后，这里会按类型分组展示。</div>
              <button class="btn primary sm" data-action="import-doc">${icon('plus', 14)}导入第一篇文档</button>
            </div></div>`}
      </div>`;
  }

  window.Views = window.Views || {};
  window.Views.projectArchive = render;
})();
