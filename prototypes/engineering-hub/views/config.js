/* 发布配置（一级标签）：最近一次发布的非敏感配置，不新增独立存储 */
(function () {
  'use strict';
  const { icon, esc, badge, status } = window.UI;

  function releaseVars(release) {
    return release.envVars || window.Mock.envSets[release.envSet] || [];
  }

  function releaseTargets(release) {
    if (release.servers) return { servers: release.servers, databases: release.databases || [] };
    return window.Mock.targetSets[release.targetSet] || { servers: [], databases: [] };
  }

  function latestFor(project, env) {
    return window.Mock.releases.find((r) => r.projectId === project.id && r.env === env);
  }

  function varRow(v) {
    const isSecret = v.classification === 'secret';
    return `
      <div class="config-var-row">
        <span class="mono">${esc(v.key)}</span>
        ${badge(isSecret ? 'secret' : 'plain', isSecret ? 'warning' : 'neutral')}
        <span class="config-var-value ${isSecret ? 'masked' : ''}">${isSecret ? '•••••• 研发库' : esc(v.value || '—')}</span>
      </div>`;
  }

  function targetRow(t, isDb) {
    return `
      <div class="config-target">
        <span class="target-icon">${icon(isDb ? 'database' : 'server', 14)}</span>
        <div style="min-width:0;flex:1">
          <div class="target-name">${esc(t.name)}</div>
          <div class="target-host">${esc(t.host)}${t.port ? ':' + esc(t.port) : ''}${isDb && t.database ? ' / ' + esc(t.database) : ''}</div>
        </div>
        ${badge(isDb ? (t.engine || '数据库') : (t.role || 'server'), isDb ? 'violet' : 'blue')}
      </div>`;
  }

  function envCard(project, env) {
    const release = latestFor(project, env);
    if (!release) {
      return `
        <div class="card config-card">
          <div class="card-head">
            <div class="config-title-row">
              <span class="env-chip env-${esc(env)}">${esc(env)}</span>
              <span class="inline-note">该环境还没有发布记录</span>
            </div>
            <button class="btn primary sm" data-action="open-wizard">${icon('plus', 14)}记录发布</button>
          </div>
          <div class="empty" style="padding:26px 20px">
            <div class="empty-title">暂无可用配置</div>
            <div class="empty-text">记录一次发布后，这里会展示字段键名、服务器与数据库，供下次发布复用。</div>
          </div>
        </div>`;
    }
    const vars = releaseVars(release);
    const targets = releaseTargets(release);
    const plainCount = vars.filter((v) => v.classification === 'plain').length;
    const st = status(release.status);
    return `
      <div class="card config-card">
        <div class="card-head">
          <div>
            <div class="config-title-row">
              <span class="env-chip env-${esc(env)}">${esc(env)}</span>
              <span class="release-version">${esc(release.version)}</span>
              ${badge(st.label, st.tone)}
              <span class="inline-note">${icon('clock', 12)}${esc(release.date)} ${esc(release.time)}</span>
            </div>
            <div class="card-sub">字段 ${vars.length} 个（plain ${plainCount} / secret ${vars.length - plainCount}）· 服务器 ${targets.servers.length} · 数据库 ${targets.databases.length}</div>
          </div>
          <div class="config-actions">
            <button class="btn ghost sm" data-action="export-env" data-id="${esc(release.id)}" data-env="${esc(env)}">${icon('fileText', 13)}导出 .env（仅 plain）</button>
            <button class="btn ghost sm" data-action="open-release" data-id="${esc(release.id)}">${icon('eye', 13)}详情</button>
            <button class="btn soft sm" data-action="reuse-release" data-id="${esc(release.id)}">${icon('refresh', 14)}用于新发布</button>
          </div>
        </div>
        <div class="config-body-grid">
          <div>
            <div class="detail-section-title">${icon('key', 13)}字段键名（不含 secret 值）</div>
            <div class="config-vars">
              ${vars.length ? vars.map(varRow).join('') : '<div class="field-hint" style="padding:6px 0">该发布没有记录字段。</div>'}
            </div>
          </div>
          <div>
            <div class="detail-section-title">${icon('server', 13)}服务器 / 数据库</div>
            <div class="config-targets">
              ${targets.servers.map((t) => targetRow(t, false)).join('')}
              ${targets.databases.map((t) => targetRow(t, true)).join('') || '<div class="field-hint">未记录数据库。</div>'}
            </div>
          </div>
        </div>
      </div>`;
  }

  function render() {
    const project = window.EngineeringState.project();
    return `
      <div class="content-inner">
        <div class="rdv-section-head">
          <div>
            <div class="card-title">发布配置 · 最近一次发布</div>
            <div class="card-sub">${esc(project.name)} · 数据来自最近一次发布的非敏感配置，不新增独立存储</div>
          </div>
          <span class="inline-note">${icon('shield', 13)}敏感值请到「密钥」标签解锁查看</span>
        </div>
        <div class="config-list">
          ${project.envs.map((env) => envCard(project, env)).join('')}
        </div>
      </div>`;
  }

  window.Views = window.Views || {};
  window.Views.releaseConfig = render;
})();
