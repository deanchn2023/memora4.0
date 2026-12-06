/* Phase 2 / P1 页面 */
(function () {
  'use strict';
  const { icon, esc, badge } = window.UI;

  const CODE_RESULTS = [
    { file: 'src/engineering/releaseContext.js', line: 42, symbol: 'buildReleaseContext()', text: '组装复用配置、差异与临时 env 文件路径', kind: 'function' },
    { file: 'src/engineering/store.js', line: 118, symbol: 'saveRelease()', text: '写入发布台账，敏感值只保存 secretProfile 引用', kind: 'function' },
    { file: 'src/gateway/engineering-routes.js', line: 24, symbol: 'POST /api/engineering/releases', text: 'CLI 与工程中心共用的发布写入接口', kind: 'endpoint' },
    { file: 'bin/commands/engineering.js', line: 66, symbol: 'release context', text: '发布前生成临时 env 文件，权限 0600', kind: 'command' },
    { file: 'src/vault/projectSecrets.js', line: 31, symbol: 'createSecretProfile()', text: '在研发库中创建工程密钥档案版本', kind: 'function' },
    { file: 'src/scripts/engineering/releaseView.js', line: 15, symbol: 'renderReleaseList()', text: '发布记录列表与环境筛选', kind: 'function' }
  ];

  function phasePanel(kind) {
    const copy = kind === 'specs' ? {
      badge: 'Phase 2',
      title: '规格、任务与清单将在 Phase 2 落地',
      text: '目标是把 SpecDeck 对现有系统的管理能力收敛进 Memora，避免再起第二个服务。先完成发布管理闭环，再实现本地 spec / task / checklist 与历史数据导入。',
      points: ['Spec：验收条件与状态', 'Task：依赖、优先级、关联 AC', 'Checklist：规则与完成证据', '从 SpecDeck 导入历史数据', '不做图谱展示']
    } : {
      badge: 'Phase 2',
      title: '任务与清单将在 Phase 2 落地',
      text: '发布记录会先关联工程文档；等本地 spec / task / checklist 上线后，再补充“本次发布覆盖了哪些任务与验收项”。',
      points: ['任务列表与详情抽屉', '依赖关系与状态流转', '验收证据关联发布', 'SpecDeck 历史数据导入']
    };
    return `
      <div class="content-inner">
        <div class="phase-panel">
          <div class="phase-badge">${icon('clock', 12)}${copy.badge}</div>
          <h3>${copy.title}</h3>
          <p>${copy.text}</p>
          <div class="phase-points">
            ${copy.points.map((p) => `<span class="badge badge-neutral">${esc(p)}</span>`).join('')}
          </div>
          <div style="margin-top:18px">
            <button class="btn ghost sm" data-action="goto" data-tab="releases">先看发布管理${icon('arrowRight', 13)}</button>
          </div>
        </div>
      </div>`;
  }

  function codePanel() {
    const state = window.EngineeringState.get();
    const q = String(state.codeQuery || '').trim().toLowerCase();
    const list = q
      ? CODE_RESULTS.filter((r) => (r.file + ' ' + r.symbol + ' ' + r.text).toLowerCase().includes(q))
      : CODE_RESULTS;
    return `
      <div class="content-inner">
        <div class="doc-toolbar">
          <div class="search-box" style="width:360px">
            ${icon('search', 14)}
            <input class="input" id="codeSearchInput" value="${esc(state.codeQuery || '')}" placeholder="搜索符号、文件、接口或命令…" autocomplete="off">
          </div>
          <span class="badge badge-blue">索引 + rg</span>
          <span class="spacer"></span>
          <span class="inline-note">${icon('clock', 13)}索引于 2 分钟前</span>
          <button class="btn ghost sm" data-action="reindex-code">${icon('refresh', 14)}重建索引</button>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <div class="card-title">代码检索</div>
              <div class="card-sub">1,284 个文件 · 18,932 个符号 · 仅搜索，不做图谱展示</div>
            </div>
            <span class="badge badge-neutral" id="codeResultCount">${list.length} 条结果</span>
          </div>
          ${list.length ? list.map((r) => `
            <div class="list-row clickable" data-action="open-code" data-code-row data-file="${esc(r.file)}" data-line="${r.line}" data-search="${esc((r.file + ' ' + r.symbol + ' ' + r.text).toLowerCase())}" style="grid-template-columns:28px minmax(0,1fr) 74px">
              <span class="doc-icon">${icon(r.kind === 'endpoint' ? 'link' : r.kind === 'command' ? 'terminal' : 'fileText', 14)}</span>
              <div class="cell-main">
                <div class="cell-title mono" style="font-size:11.5px">${esc(r.file)}:${r.line}</div>
                <div class="cell-sub"><b style="color:var(--text-2)">${esc(r.symbol)}</b> <span>${esc(r.text)}</span></div>
              </div>
              <div>${badge(r.kind, r.kind === 'endpoint' ? 'teal' : r.kind === 'command' ? 'orange' : 'neutral')}</div>
            </div>
          `).join('') : `
            <div class="empty">
              <div class="empty-icon">${icon('search', 20)}</div>
              <div class="empty-title">没有匹配的代码</div>
              <div class="empty-text">试试函数名、文件路径或接口路径；P1 会通过 CLI 返回 file:line 与上下文。</div>
            </div>`}
        </div>

        <div class="card" style="margin-top:14px">
          <div class="card-head">
            <div>
              <div class="card-title">Trae Skill 调用</div>
              <div class="card-sub">Skill 使用 --json 获取结果，快速定位代码</div>
            </div>
            <span class="badge badge-success">已连接</span>
          </div>
          <div class="card-pad">
            <div class="skill-cmd"><span>$</span> memora code search --project . "release context" --json</div>
          </div>
        </div>
      </div>`;
  }

  window.Views = window.Views || {};
  window.Views.specs = () => phasePanel('specs');
  window.Views.tasks = () => phasePanel('tasks');
  window.Views.code = codePanel;
})();
