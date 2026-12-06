/* 发布列表与发布详情 */
(function () {
  'use strict';
  const { icon, esc, status, badge } = window.UI;

  function row(r) {
    const st = status(r.status);
    const targets = r.servers ? { servers: r.servers, databases: r.databases || [] } : window.Mock.targetSets[r.targetSet] || {};
    return `
      <div class="release-row" data-action="open-release" data-id="${esc(r.id)}">
        <div class="release-id">
          <span class="release-version">${esc(r.version)}</span>
          <span class="env-chip env-${esc(r.env)}">${esc(r.env)}</span>
        </div>
        <div class="release-summary">
          <div class="release-summary-main">${esc(r.summary)}</div>
          <div class="release-summary-meta">
            <span class="mono">${esc(r.commit)}</span>
            <span>${esc(r.date)} ${esc(r.time)}</span>
            <span>${esc(r.duration)}</span>
            <span>${r.envKeyCount || 0} 个变量</span>
          </div>
        </div>
        <div class="release-targets">
          <span>${icon('server', 12)}${(targets.servers || []).length}</span>
          <span>${icon('database', 12)}${(targets.databases || []).length}</span>
          <span>${icon('fileText', 12)}${(r.docs || []).length}</span>
        </div>
        <div class="release-actions">
          ${badge(st.label, st.tone)}
          <button class="btn icon-only sm ghost" data-action="reuse-release" data-id="${esc(r.id)}" title="复用此配置">${icon('refresh', 14)}</button>
          <span class="icon" style="color:var(--text-3)">${icon('chevronRight', 15)}</span>
        </div>
      </div>`;
  }

  function render(project) {
    const state = window.EngineeringState.get();
    const all = window.Mock.releases.filter((r) => r.projectId === project.id);
    const list = window.EngineeringState.releases();
    const filters = [
      ['all', '全部'], ['prod', 'prod'], ['staging', 'staging'], ['dev', 'dev'], ['failed', '失败']
    ];

    return `
      <div class="content-inner">
        <div class="release-toolbar">
          <div class="filter-group">
            ${filters.map(([key, label]) => `
              <button class="filter-chip ${state.releaseFilter === key ? 'active' : ''}" data-action="release-filter" data-filter="${key}">${label}</button>
            `).join('')}
          </div>
          <span class="inline-note">${icon('clock', 13)} 最近一次 ${all[0] ? all[0].date + ' ' + all[0].time : '—'}</span>
          <span class="spacer"></span>
          <button class="btn ghost sm" data-action="goto" data-tab="docs">${icon('fileText', 14)}工程文档</button>
          <button class="btn primary sm" data-action="open-wizard">${icon('plus', 14)}记录发布</button>
        </div>

        <div class="card release-card">
          <div class="card-head">
            <div>
              <div class="card-title">发布记录</div>
              <div class="card-sub">${list.length} 条 · 敏感值默认掩码，解锁研发库后可查看</div>
            </div>
            <span class="badge badge-neutral">${project.envs.join(' / ')}</span>
          </div>
          ${list.length ? list.map(row).join('') : `
            <div class="empty">
              <div class="empty-icon">${icon('filter', 20)}</div>
              <div class="empty-title">当前筛选下没有发布记录</div>
              <div class="empty-text">换一个环境，或记录一次新的发布。</div>
              <button class="btn soft sm" data-action="release-filter" data-filter="all">清除筛选</button>
            </div>`}
        </div>
      </div>`;
  }

  function targetCard(t, isDb) {
    return `
      <div class="target-card ${isDb ? 'db' : ''}">
        <span class="target-icon">${icon(isDb ? 'database' : 'server', 15)}</span>
        <div style="min-width:0;flex:1">
          <div class="target-name">${esc(t.name)}</div>
          <div class="target-host">${esc(t.host)}${t.port ? ':' + esc(t.port) : ''}${isDb && t.database ? ' / ' + esc(t.database) : ''}</div>
          <div class="target-tags">
            ${isDb
              ? badge(t.engine || '数据库', 'violet')
              : badge(t.role || 'server', 'blue')}
            ${t.credentialRef ? badge(t.credentialRef, 'neutral') : ''}
            ${badge(t.status === 'healthy' ? '正常' : '需关注', t.status === 'healthy' ? 'success' : 'warning')}
          </div>
        </div>
      </div>`;
  }

  function envRows(release) {
    const vars = release.envVars || window.Mock.envSets[release.envSet] || [];
    const state = window.EngineeringState.get();
    if (!vars.length) return '<div class="field-hint">该发布没有记录环境变量。</div>';
    return vars.map((v) => {
      const key = 'rel:' + release.id + ':' + v.key;
      const shown = state.revealed[key];
      const isSecret = v.classification === 'secret';
      return `
        <div class="envy-row">
          <span class="envy-key">${esc(v.key)}</span>
          ${badge(isSecret ? 'secret' : 'plain', isSecret ? 'warning' : 'neutral')}
          <span style="font-size:10px;color:var(--text-3)">${esc(v.source || '—')}</span>
          <span class="envy-value ${isSecret && !shown ? 'masked' : ''}">${isSecret && !shown ? '••••••••' : esc(v.value)}</span>
          <span class="envy-actions">
            ${isSecret ? `<button class="btn icon-only sm ghost" data-action="toggle-secret" data-scope="release" data-id="${esc(release.id)}" data-key="${esc(v.key)}" title="${shown ? '隐藏' : '查看'}">${icon(shown ? 'eyeOff' : 'eye', 13)}</button>` : ''}
            <button class="btn icon-only sm ghost" data-action="copy-secret" data-key="${esc(v.key)}" title="复制">${icon('copy', 13)}</button>
          </span>
        </div>`;
    }).join('');
  }

  function detail(id) {
    const release = window.Mock.releases.find((r) => r.id === id);
    if (!release) return '';
    const st = status(release.status);
    const targets = release.servers
      ? { servers: release.servers, databases: release.databases || [] }
      : window.Mock.targetSets[release.targetSet] || { servers: [], databases: [] };
    const docs = (release.docs || []).map((id2) => window.Mock.docs.find((d) => d.id === id2)).filter(Boolean);
    return `
      <div class="drawer-backdrop" data-action="close-drawer"></div>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label="发布详情">
        <div class="drawer-head">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
              <span class="release-version" style="font-size:18px">${esc(release.version)}</span>
              <span class="env-chip env-${esc(release.env)}">${esc(release.env)}</span>
              ${badge(st.label, st.tone)}
            </div>
            <div class="release-detail-meta">
              <span class="mono">${esc(release.commit)}</span>
              <span>${esc(release.date)} ${esc(release.time)}</span>
              <span>${esc(release.duration)}</span>
              <span>${esc(release.operator)}</span>
            </div>
          </div>
          <button class="btn icon-only ghost" data-action="close-drawer" aria-label="关闭" style="margin-top:-4px">${icon('x', 16)}</button>
        </div>
        <div class="drawer-body">
          ${release.status === 'failed' && release.error ? `
            <div class="alert alert-danger" style="margin-bottom:14px">${icon('alertTriangle', 16)}<div><b>${esc(release.error)}</b><br>${esc(release.summary)}</div></div>
          ` : `
            <div class="release-detail-hero">
              <div style="flex:1;min-width:0">
                <div style="font-size:11px;font-weight:650;color:var(--text-2)">发布摘要</div>
                <div style="margin-top:5px;font-size:12px;line-height:1.6;color:var(--text)">${esc(release.summary)}</div>
                ${release.resultUrl ? `<div class="inline-note" style="margin-top:8px">${icon('link', 12)} ${esc(release.resultUrl)}</div>` : ''}
              </div>
            </div>
          `}

          <div class="detail-section">
            <div class="detail-section-title">${icon('key', 14)}配置快照 <span class="badge badge-warning">${release.envKeyCount} 个变量</span></div>
            <div style="border:1px solid var(--line);border-radius:10px;padding:4px 10px">
              ${envRows(release)}
            </div>
            <div class="inline-note" style="margin-top:7px">${icon('shield', 12)} 敏感值存放于研发库 · 密钥档案 v${release.secretProfile.version}</div>
          </div>

          <div class="detail-section">
            <div class="detail-section-title">${icon('server', 14)}服务器</div>
            ${(targets.servers || []).map((t) => targetCard(t, false)).join('') || '<div class="field-hint">未记录服务器</div>'}
          </div>

          <div class="detail-section">
            <div class="detail-section-title">${icon('database', 14)}数据库</div>
            ${(targets.databases || []).map((t) => targetCard(t, true)).join('') || '<div class="field-hint">未记录数据库</div>'}
          </div>

          <div class="detail-section">
            <div class="detail-section-title">${icon('fileText', 14)}关联工程文档</div>
            ${docs.length ? docs.map((d) => `
              <div class="target-card" style="cursor:pointer" data-action="open-doc" data-id="${esc(d.id)}">
                <span class="target-icon">${icon('fileText', 14)}</span>
                <div style="min-width:0;flex:1">
                  <div class="target-name">${esc(d.title)}</div>
                  <div class="target-host">${esc(d.updatedAt)} · 记事本 · 工程文档</div>
                </div>
                ${icon('chevronRight', 14)}
              </div>
            `).join('') : '<div class="field-hint">没有关联文档。</div>'}
          </div>
        </div>
        <div class="drawer-foot">
          <button class="btn ghost" data-action="close-drawer">关闭</button>
          <span class="spacer" style="flex:1"></span>
          <button class="btn primary" data-action="reuse-release" data-id="${esc(release.id)}">${icon('refresh', 14)}复用此配置</button>
        </div>
      </aside>`;
  }

  window.Views = window.Views || {};
  window.Views.releases = render;
  window.Views.releaseDrawer = detail;
})();
