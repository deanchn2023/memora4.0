/* 工程概览 */
(function () {
  'use strict';
  const { icon, esc, status, badge, envTone } = window.UI;

  function statCard(opts) {
    return `
      <div class="stat-card ${opts.tone || ''}">
        <div class="stat-top">
          <span class="stat-label">${esc(opts.label)}</span>
          <span class="stat-icon">${icon(opts.icon, 15)}</span>
        </div>
        <div class="stat-value">${opts.value}${opts.unit ? `<small>${esc(opts.unit)}</small>` : ''}</div>
        <div class="stat-foot">${opts.foot || ''}</div>
      </div>`;
  }

  function recentRow(r) {
    const st = status(r.status);
    const docCount = (r.docs || []).length;
    return `
      <div class="recent-release" data-action="open-release" data-id="${esc(r.id)}" style="cursor:pointer">
        <div class="release-date-block"><b>${esc(r.date.slice(5).replace('-', '/'))}</b><span>${esc(r.time)}</span></div>
        <div class="recent-main">
          <div class="recent-title">
            <span class="recent-version">${esc(r.version)}</span>
            <span class="env-chip env-${esc(r.env)}">${esc(r.env)}</span>
            ${badge(st.label, st.tone)}
          </div>
          <div class="recent-desc">${esc(r.summary)}</div>
          <div class="recent-meta">
            <span class="mono">${esc(r.commit)}</span>
            <span>${esc(r.operator)}</span>
            <span>${esc(r.duration)}</span>
            <span>${r.envKeyCount || 0} 个变量</span>
            ${docCount ? `<span>${docCount} 篇文档</span>` : ''}
          </div>
        </div>
        <span class="icon" style="color:var(--text-3);align-self:center">${icon('chevronRight', 16)}</span>
      </div>`;
  }

  function render(project) {
    const all = window.Mock.releases.filter((r) => r.projectId === project.id);
    const latest = all[0];
    const docs = window.Mock.docs.filter((d) => d.projectId === project.id);
    const state = window.EngineeringState.get();
    const vaultProfile = window.Mock.vaultProfiles.find((p) => p.projectId === project.id);
    const envCount = project.envs.length;
    const prodReleases = all.filter((r) => r.env === 'prod');
    const successCount = all.filter((r) => r.status === 'succeeded').length;

    const envRows = project.envs.map((env) => {
      const list = all.filter((r) => r.env === env);
      const pct = Math.min(100, Math.max(8, list.length * 18));
      return `
        <div class="env-row">
          <span class="env-name">${esc(env)}</span>
          <span class="env-bar"><i style="width:${pct}%"></i></span>
          <span class="env-last">${list.length} 次 · ${list[0] ? esc(list[0].date.slice(5)) : '暂无'}</span>
        </div>`;
    }).join('');

    return `
      <div class="content-inner">
        <div class="overview-grid">
          ${statCard({
            label: '最近发布',
            icon: 'play',
            value: latest ? latest.version : '—',
            foot: latest ? `<span class="dot dot-${latest.status === 'succeeded' ? 'success' : latest.status === 'failed' ? 'danger' : 'warning'}"></span>${esc(latest.env)} · ${esc(latest.date)} ${esc(latest.time)}` : '暂无发布记录'
          })}
          ${statCard({
            label: '工程文档',
            icon: 'fileText',
            value: docs.length,
            unit: '篇',
            tone: 'tone-success',
            foot: '记事本 · 工程文档分类'
          })}
          ${statCard({
            label: '发布环境',
            icon: 'layers',
            value: envCount,
            unit: '个',
            foot: project.envs.map((e) => esc(e)).join(' / ')
          })}
          ${statCard({
            label: '研发库',
            icon: state.vaultUnlocked ? 'unlock' : 'lock',
            value: state.vaultUnlocked ? '已解锁' : '已锁定',
            tone: 'tone-accent',
            foot: vaultProfile ? `${vaultProfile.varCount} 个密钥变量 · v${vaultProfile.version}` : '尚未创建工程密钥档案'
          })}
        </div>

        <div class="overview-split">
          <div class="card release-card">
            <div class="card-head">
              <div>
                <div class="card-title">最近发布</div>
                <div class="card-sub">当前工程共 ${all.length} 次记录 · 成功 ${successCount} 次</div>
              </div>
              <button class="btn sm ghost" data-action="goto" data-tab="releases">查看全部${icon('arrowRight', 13)}</button>
            </div>
            ${all.length ? all.slice(0, 4).map(recentRow).join('') : `
              <div class="empty">
                <div class="empty-icon">${icon('play', 20)}</div>
                <div class="empty-title">还没有发布记录</div>
                <div class="empty-text">记录第一次发布后，这里会显示版本、环境、目标资源和关联文档。</div>
                <button class="btn primary sm" data-action="open-wizard">${icon('plus', 14)}记录发布</button>
              </div>`}
          </div>

          <div style="display:flex;flex-direction:column;gap:14px">
            <div class="card">
              <div class="card-head">
                <div>
                  <div class="card-title">环境分布</div>
                  <div class="card-sub">按发布环境统计</div>
                </div>
                <span class="badge badge-neutral">${all.length} 次</span>
              </div>
              <div class="card-pad" style="display:flex;flex-direction:column;gap:8px">
                ${envRows || '<div class="field-hint">暂无环境数据</div>'}
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <div>
                  <div class="card-title">Trae Skill</div>
                  <div class="card-sub">本机 CLI 连接状态</div>
                </div>
                ${project.skillConnected ? badge('已连接', 'success') : badge('未连接', 'neutral')}
              </div>
              <div class="card-pad skill-panel">
                <div class="skill-hero">
                  <span class="skill-icon">${icon('terminal', 18)}</span>
                  <div>
                    <div class="skill-hero-name">memora-engineering</div>
                    <div class="skill-hero-sub">${project.skillConnected ? '最近使用 ' + esc(window.Mock.skill.lastUsed) : '在 Trae 中安装后即可自动记录'}</div>
                  </div>
                </div>
                <div class="skill-cmd"><span>$</span> memora release context --project . --env prod</div>
                <div class="inline-note">${icon('shield', 13)} 敏感值通过临时 env 文件传递，不进入对话</div>
                <button class="btn ghost sm" data-action="skill-guide">${icon('external', 13)}查看 Skill 使用说明</button>
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }

  window.Views = window.Views || {};
  window.Views.overview = render;
})();
