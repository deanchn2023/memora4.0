/* 密钥（一级标签）：当前工程的研发库档案，锁定态只展示摘要 */
(function () {
  'use strict';
  const { icon, esc, badge } = window.UI;

  function state() { return window.EngineeringState.get(); }

  function profiles() {
    const project = window.EngineeringState.project();
    return window.Mock.vaultProfiles.filter((p) => p.projectId === project.id);
  }

  function envValues(profile) {
    return window.Mock.envSets[profile.projectId + ':' + profile.env] || [];
  }

  function summaryCard(p) {
    const unlocked = state().vaultUnlocked;
    return `
      <div class="vault-card vault-summary ${unlocked ? 'clickable' : 'locked'}"
        ${unlocked ? `data-action="open-vault-profile" data-id="${esc(p.id)}" role="button" tabindex="0"` : ''}>
        <div class="vault-card-top">
          <span class="vault-key-icon">${icon(unlocked ? 'key' : 'lock', 17)}</span>
          <div style="min-width:0;flex:1">
            <div class="vault-card-name">${esc(p.project)} · ${esc(p.env)} 环境</div>
            <div class="vault-card-env">
              <span class="env-chip env-${esc(p.env)}">${esc(p.env)}</span>
              ${badge('v' + p.version, 'neutral')}
            </div>
          </div>
          ${unlocked ? icon('chevronRight', 15) : ''}
        </div>
        <div class="vault-card-meta">
          <div class="vault-card-stats">
            <span><b>${p.varCount}</b> 个变量</span>
            <span>更新于 <b>${esc(p.updatedAt)}</b></span>
          </div>
        </div>
        <div class="vault-card-foot ${unlocked ? 'unlocked' : ''}">
          ${unlocked
            ? `${icon('eye', 12)}查看档案（值默认掩码）`
            : `${icon('shield', 12)}锁定态仅显示摘要，值不可见`}
        </div>
      </div>`;
  }

  function lockPanel() {
    const st = state();
    const busy = st.busy === 'unlock';
    return `
      <div class="vault-lock-card" style="margin-top:18px">
        <div class="vault-lock-icon">${icon('lock', 26)}</div>
        <h2>密钥需要解锁后查看</h2>
        <p>工程、发布配置与工程档案可继续浏览；<br>密钥档案只显示环境、版本、变量数与更新时间。</p>
        <div class="vault-pw field">
          <label class="field-label">主密码</label>
          <input class="input" id="vaultPassword" type="password" placeholder="输入主密码" autocomplete="off">
          ${st.vaultError
            ? `<div class="field-hint" style="color:var(--danger)">${esc(st.vaultError)}</div>`
            : '<div class="field-hint">演示密码：demo123</div>'}
        </div>
        <div class="vault-lock-actions">
          <button class="btn primary lg" data-action="vault-unlock" ${busy ? 'disabled' : ''}>
            ${busy ? '解锁中…' : icon('unlock', 15) + '解锁研发库'}
          </button>
          <button class="btn ghost" data-action="vault-touch" ${busy ? 'disabled' : ''}>
            ${icon('shield', 14)}使用 Touch ID
          </button>
        </div>
        <div class="vault-hint">连续失败会触发限速 · 复制敏感值 30 秒后自动清空剪贴板</div>
      </div>`;
  }

  function unlockedBar() {
    return `
      <div class="alert alert-info" style="margin-top:16px">${icon('unlock', 16)}
        <div>研发库已解锁。secret 默认掩码，查看需二次确认；复制后 30 秒自动清空剪贴板。离开本模块可按设置立即锁定。</div>
      </div>
      <div class="rdv-inline-actions">
        <button class="btn ghost sm" data-action="sec-new">${icon('plus', 14)}新建密钥档案</button>
        <span class="inline-note">${icon('shield', 13)}AES-256-GCM · 本机加密 · 审计不记录值</span>
      </div>`;
  }

  function render() {
    const st = state();
    const list = profiles();
    return `
      <div class="content-inner">
        <div class="rdv-section-head">
          <div>
            <div class="card-title">当前工程 · 密钥档案</div>
            <div class="card-sub">${esc(window.EngineeringState.project().name)} · 只展示本工程范围，不含跨工程混合列表</div>
          </div>
          ${st.vaultUnlocked ? badge('已解锁', 'success') : badge('已锁定', 'warning')}
        </div>
        ${list.length
          ? `<div class="vault-grid">${list.map(summaryCard).join('')}</div>`
          : `<div class="empty"><div class="empty-icon">${icon('key', 20)}</div><div class="empty-title">当前工程还没有密钥档案</div><div class="empty-text">记录发布时勾选 secret 变量，即可在这里生成加密档案。</div></div>`}
        ${st.vaultUnlocked ? unlockedBar() : lockPanel()}
      </div>`;
  }

  function varRow(p, v) {
    const st = state();
    const key = 'vault:' + p.id + ':' + v.key;
    const shown = st.revealed[key];
    const isSecret = v.classification === 'secret';
    const envVar = envValues(p).find((x) => x.key === v.key);
    const plain = envVar ? envVar.value : '—';
    return `
      <div class="envy-row">
        <span class="envy-key">${esc(v.key)}</span>
        ${badge(isSecret ? 'secret' : 'plain', isSecret ? 'warning' : 'neutral')}
        <span class="inline-note">${esc(v.updatedAt || p.updatedAt)}</span>
        <span class="envy-value ${isSecret && !shown ? 'masked' : ''}">${isSecret && !shown ? '••••••••' : (isSecret ? 'demo-value-not-real' : esc(plain))}</span>
        <span class="envy-actions">
          ${isSecret ? `<button class="btn icon-only sm ghost" data-action="request-reveal" data-id="${esc(p.id)}" data-key="${esc(v.key)}" title="查看需二次确认">${icon(shown ? 'eyeOff' : 'eye', 13)}</button>` : ''}
          <button class="btn icon-only sm ghost" data-action="copy-secret" data-key="${esc(v.key)}" title="复制（30 秒后清空）">${icon('copy', 13)}</button>
        </span>
      </div>`;
  }

  function detail(id) {
    const p = window.Mock.vaultProfiles.find((x) => x.id === id);
    if (!p) return '';
    const st = state();
    const vars = p.vars.length ? p.vars : envValues(p).map((v) => ({ key: v.key, classification: v.classification, updatedAt: p.updatedAt }));
    const pendingKey = st.revealConfirm && st.revealConfirm.indexOf('vault:' + p.id + ':') === 0
      ? st.revealConfirm.split(':').pop() : '';
    return `
      <div class="drawer-backdrop" data-action="close-drawer"></div>
      <aside class="drawer" role="dialog" aria-modal="true" aria-label="密钥档案">
        <div class="drawer-head">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
              <span class="badge badge-warning">工程密钥</span>
              <span class="env-chip env-${esc(p.env)}">${esc(p.env)}</span>
              ${badge('v' + p.version, 'neutral')}
            </div>
            <div style="margin-top:6px;font-size:16px;font-weight:730;letter-spacing:-.02em">${esc(p.project)} · ${esc(p.env)}</div>
            <div class="inline-note" style="margin-top:4px">${icon('lock', 12)}entry ${esc(p.entryId)} · 更新 ${esc(p.updatedAt)}</div>
          </div>
          <button class="btn icon-only ghost" data-action="close-drawer" aria-label="关闭" style="margin-top:-4px">${icon('x', 16)}</button>
        </div>
        <div class="drawer-body">
          <div class="vault-detail-hero">
            <span class="vault-key-icon">${icon('shield', 20)}</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:12px;font-weight:700">${p.varCount} 个变量 · 不可变版本 v${p.version}</div>
              <div class="field-hint" style="margin-top:3px">发布台账只保存此档案的 id 与版本；密钥轮换会产生新版本。</div>
            </div>
          </div>

          ${pendingKey ? `
            <div class="alert alert-warning reveal-confirm-bar">${icon('shield', 16)}
              <div>确认查看 <b class="mono">${esc(pendingKey)}</b>？查看操作会写入审计，值只在本机显示。</div>
              <button class="btn soft sm" data-action="confirm-reveal">确认查看</button>
              <button class="btn ghost sm" data-action="cancel-reveal">取消</button>
            </div>` : ''}

          <div class="detail-section">
            <div class="detail-section-title">${icon('key', 14)}变量（secret 默认掩码）</div>
            <div class="envy-table">
              ${vars.length ? vars.map((v) => varRow(p, v)).join('') : '<div class="field-hint" style="padding:8px 0">该环境暂无变量明细。</div>'}
            </div>
            <div class="inline-note" style="margin-top:7px">${icon('alertTriangle', 12)}查看需二次确认；复制后 30 秒自动清空剪贴板；审计只记录操作，不记录值。</div>
          </div>

          <div class="detail-section">
            <div class="detail-section-title">${icon('clock', 14)}最近审计</div>
            <div class="vault-audit">
              ${(p.audit.length ? p.audit : [{ at: p.updatedAt, action: '创建密钥档案', actor: '我' }]).map((a) => `
                <div class="audit-row">
                  <span class="audit-at">${esc(a.at)}</span>
                  <span class="audit-action">${esc(a.action)}</span>
                  <span class="audit-actor">${esc(a.actor)}</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
        <div class="drawer-foot">
          <button class="btn ghost" data-action="close-drawer">关闭</button>
          <span style="flex:1"></span>
          <button class="btn soft" data-action="sec-edit">${icon('settings', 14)}编辑档案</button>
        </div>
      </aside>`;
  }

  window.Views = window.Views || {};
  window.Views.secrets = render;
  window.Views.vaultDrawer = detail;
})();
