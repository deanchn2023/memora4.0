/* 研发库模块壳：工程侧栏、工程标题、一级标签与二级标签 */
(function () {
  'use strict';
  const { icon, esc, badge } = window.UI;

  const PRIMARY_TABS = [
    ['engineering', '工程'],
    ['secrets', '密钥'],
    ['configs', '发布配置'],
    ['archive', '工程档案']
  ];

  const SUB_TABS = [
    ['overview', '概览'], ['releases', '发布'], ['docs', '文档'],
    ['specs', '规格', 'Phase 2'], ['tasks', '任务', 'Phase 2'], ['code', '代码', 'P1']
  ];

  function projectItem(p, state) {
    const active = p.id === state.projectId;
    return `
      <button class="project-item ${active ? 'active' : ''}" data-project="${esc(p.id)}">
        <span class="project-avatar">${esc(p.name.slice(0, 1))}</span>
        <span class="project-meta">
          <span class="project-name-row">
            <span class="project-name">${esc(p.name)}</span>
            ${p.skillConnected ? badge('Skill', 'success') : ''}
          </span>
          <span class="project-sub">${esc(p.gitRemote || p.rootPath)}</span>
        </span>
        <span class="project-lock ${state.vaultUnlocked ? 'unlocked' : ''}" title="${state.vaultUnlocked ? '研发库已解锁' : '研发库已锁定'}">
          ${icon(state.vaultUnlocked ? 'unlock' : 'lock', 12)}
        </span>
      </button>`;
  }

  function projectList(state) {
    const q = String(state.projectQuery || '').trim().toLowerCase();
    const list = window.Mock.projects.filter((p) => !q || (p.name + ' ' + p.short + ' ' + p.rootPath).toLowerCase().includes(q));
    if (!list.length) {
      return `<div class="empty" style="padding:26px 12px">
        <div class="empty-icon">${icon('search', 18)}</div>
        <div class="empty-title">没有匹配的工程</div>
      </div>`;
    }
    return list.map((p) => projectItem(p, state)).join('');
  }

  function skillCard(project) {
    return `
      <div class="skill-card">
        <span class="skill-icon">${icon('terminal', 15)}</span>
        <span class="skill-text">
          <span class="skill-name">memora-engineering</span>
          <span class="skill-sub">${project.skillConnected ? 'Trae Skill · 已连接' : '尚未连接 Trae Skill'}</span>
        </span>
        ${project.skillConnected ? badge('在线', 'success') : ''}
      </div>`;
  }

  function projectHeader(project, state) {
    const unlocked = state.vaultUnlocked;
    return `
      <div class="project-header-top">
        <div class="project-title-block">
          <div class="project-title-row">
            <span class="project-title">${esc(project.name)}</span>
            ${badge(project.releaseCount + ' 次发布', 'neutral')}
            ${project.skillConnected ? badge('Skill 已连接', 'success') : badge('Skill 未连接', 'neutral')}
            ${unlocked ? badge('研发库已解锁', 'success') : badge('研发库已锁定', 'warning')}
          </div>
          <div class="project-path">
            <span class="path-item">${icon('folder', 12)}<span>${esc(project.rootPath)}</span></span>
            <span class="path-item">${icon('gitBranch', 12)}<span>${esc(project.gitRemote)} · ${esc(project.branch)}</span></span>
          </div>
        </div>
        <div class="header-actions-row">
          <button class="btn ghost sm" data-action="open-folder">${icon('folder', 14)}打开目录</button>
          <button class="btn ghost sm" data-action="skill-guide">${icon('terminal', 14)}Trae Skill</button>
          ${unlocked
            ? `<button class="btn ghost sm" data-action="vault-lock">${icon('lock', 14)}锁定研发库</button>`
            : `<button class="btn soft sm" data-action="goto-secrets">${icon('unlock', 14)}解锁研发库</button>`}
          <button class="btn primary sm" data-action="open-wizard">${icon('plus', 14)}记录发布</button>
        </div>
      </div>`;
  }

  function primaryTabs(state) {
    return PRIMARY_TABS.map(([key, label]) => `
      <button class="ptab ${state.primaryTab === key ? 'active' : ''}" data-primary="${key}" role="tab" aria-selected="${state.primaryTab === key}">
        ${esc(label)}
        ${key === 'secrets' && !state.vaultUnlocked ? `<span class="ptab-lock">${icon('lock', 11)}</span>` : ''}
      </button>`).join('');
  }

  function subTabs(state) {
    return SUB_TABS.map(([key, label, phase]) => `
      <button class="sub-tab ${state.subTab === key ? 'active' : ''}" data-tab="${key}">
        ${esc(label)}${phase ? `<span class="phase">${esc(phase)}</span>` : ''}
      </button>`).join('');
  }

  window.Shell = { projectList, skillCard, projectHeader, primaryTabs, subTabs };
})();
