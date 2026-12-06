/* 记录发布 / 复用配置向导 */
(function () {
  'use strict';
  const { icon, esc, badge } = window.UI;

  const NEW_VERSION = 'v3.8.3';

  function newForm(project) {
    return {
      env: project.envs.includes('prod') ? 'prod' : project.envs[0],
      version: NEW_VERSION,
      commit: 'b7c8d9e',
      branch: project.branch || 'main',
      status: 'succeeded',
      summary: '',
      envVars: [],
      servers: [],
      databases: [],
      docs: []
    };
  }

  function createNew(project) {
    return {
      step: 1,
      mode: 'new',
      sourceVersion: '',
      form: newForm(project),
      error: '',
      busy: false
    };
  }

  function createReuse(project, payload, source) {
    const form = newForm(project);
    form.env = source.env;
    form.envVars = payload.envVars || [];
    form.servers = payload.servers || [];
    form.databases = payload.databases || [];
    form.docs = payload.docs || [];
    form.summary = '沿用 ' + source.version + ' 的发布配置，更新本次版本与变更。';
    return {
      step: 1,
      mode: 'reuse',
      sourceVersion: source.version,
      form,
      error: '',
      busy: false
    };
  }

  function stepper(step) {
    const labels = ['基本信息', '配置快照', '目标资源', '关联与确认'];
    return `
      <div class="stepper">
        ${labels.map((label, i) => {
          const n = i + 1;
          const cls = n === step ? 'active' : n < step ? 'done' : '';
          return `${i ? '<span class="step-line"></span>' : ''}
            <button class="step ${cls}" data-action="wiz-step" data-step="${n}" ${n > step ? 'disabled' : ''}>
              <span class="step-num">${n < step ? icon('check', 11) : n}</span>
              <span class="step-label">${label}</span>
            </button>`;
        }).join('')}
      </div>`;
  }

  function step1(w) {
    const f = w.form;
    return `
      ${w.mode === 'reuse' ? `<div class="alert alert-info" style="margin-bottom:14px">${icon('refresh', 16)}<div>已从 <b>${esc(w.sourceVersion)}</b> 复用配置；敏感值不会回显，保存时按当前研发库版本引用。</div></div>` : ''}
      <div class="form-grid">
        <div class="field">
          <label class="field-label">环境</label>
          <select class="select" data-wiz-field="env">
            ${['dev', 'staging', 'prod'].map((e) => `<option value="${e}" ${f.env === e ? 'selected' : ''}>${e}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="field-label">版本 / Tag <span style="color:var(--danger)">*</span></label>
          <input class="input mono" data-wiz-field="version" value="${esc(f.version)}" placeholder="例如 v3.8.3">
          ${w.error ? `<div class="field-hint" style="color:var(--danger)">${esc(w.error)}</div>` : ''}
        </div>
        <div class="field">
          <label class="field-label">分支</label>
          <input class="input mono" data-wiz-field="branch" value="${esc(f.branch)}">
        </div>
        <div class="field">
          <label class="field-label">提交</label>
          <input class="input mono" data-wiz-field="commit" value="${esc(f.commit)}">
        </div>
        <div class="field">
          <label class="field-label">发布结果</label>
          <select class="select" data-wiz-field="status">
            <option value="succeeded" ${f.status === 'succeeded' ? 'selected' : ''}>成功</option>
            <option value="failed" ${f.status === 'failed' ? 'selected' : ''}>失败</option>
            <option value="rolled_back" ${f.status === 'rolled_back' ? 'selected' : ''}>已回滚</option>
            <option value="draft" ${f.status === 'draft' ? 'selected' : ''}>仅保存草稿</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label">记录来源</label>
          <div class="input" style="display:flex;align-items:center;gap:7px;background:var(--surface-2);color:var(--text-2)">
            ${icon('terminal', 14)} ${w.mode === 'reuse' ? '复用配置' : '手动 / CLI'}
          </div>
        </div>
        <div class="field span-2">
          <label class="field-label">发布摘要</label>
          <textarea class="textarea" data-wiz-field="summary" rows="3" placeholder="这次发布了什么、有哪些风险或回滚说明…">${esc(f.summary)}</textarea>
        </div>
      </div>
      <div class="alert alert-info" style="margin-top:14px">${icon('terminal', 16)}
        <div>也可以由 Trae Skill 调用 <span class="mono">memora release record</span> 自动记录；这里用于补录或人工确认。</div>
      </div>`;
  }

  function envRows(f) {
    if (!f.envVars.length) {
      return `<div class="empty" style="padding:28px 16px">
        <div class="empty-icon">${icon('key', 18)}</div>
        <div class="empty-title">还没有环境变量</div>
        <div class="empty-text">可以从上次发布复用，或导入 .env；Token、密码等会自动标记为 secret。</div>
        <button class="btn soft sm" data-action="wiz-reuse-last">${icon('refresh', 14)}从上次发布复用</button>
      </div>`;
    }
    return `
      <table class="env-table">
        <thead><tr><th class="col-key">KEY</th><th>值</th><th class="col-class">分类</th><th class="col-source">来源</th><th class="col-del"></th></tr></thead>
        <tbody>
          ${f.envVars.map((v, i) => `
            <tr>
              <td class="col-key"><input class="input mono" data-wiz-env="${i}" data-prop="key" value="${esc(v.key)}" placeholder="KEY"></td>
              <td><input class="input ${v.classification === 'secret' ? 'mono' : ''}" type="${v.classification === 'secret' ? 'password' : 'text'}" data-wiz-env="${i}" data-prop="value" value="${esc(v.value)}" placeholder="${v.classification === 'secret' ? '保存到研发库' : '值'}"></td>
              <td class="col-class">
                <select class="select" data-wiz-env="${i}" data-prop="classification" style="height:30px;font-size:10.5px">
                  <option value="plain" ${v.classification === 'plain' ? 'selected' : ''}>plain</option>
                  <option value="secret" ${v.classification === 'secret' ? 'selected' : ''}>secret</option>
                </select>
              </td>
              <td class="col-source"><span class="inline-note">${esc(v.source || '手动')}</span></td>
              <td class="col-del"><button class="btn icon-only sm ghost" data-action="wiz-remove-env" data-index="${i}" title="删除">${icon('x', 13)}</button></td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }

  function step2(w) {
    const f = w.form;
    const secretCount = f.envVars.filter((v) => v.classification === 'secret').length;
    return `
      <div class="alert alert-info" style="margin-bottom:12px">${icon('shield', 16)}
        <div>${secretCount} 个敏感值将保存到研发库；台账只记录键名与引用，解锁后才能查看。</div>
      </div>
      <div class="doc-toolbar" style="margin-bottom:8px">
        <button class="btn ghost sm" data-action="wiz-reuse-last">${icon('refresh', 14)}从上次发布复用</button>
        <button class="btn ghost sm" data-action="wiz-import-env">${icon('fileText', 14)}导入 .env</button>
        <span class="spacer"></span>
        <button class="btn soft sm" data-action="wiz-add-env">${icon('plus', 14)}添加变量</button>
      </div>
      ${envRows(f)}
      <div class="inline-note" style="margin-top:8px">${icon('key', 12)}变量名包含 SECRET / TOKEN / PASSWORD / KEY 时会自动标记为 secret</div>`;
  }

  function targetCards(list, type) {
    if (!list.length) {
      return `<div class="empty" style="padding:24px 16px">
        <div class="empty-icon">${icon(type === 'server' ? 'server' : 'database', 18)}</div>
        <div class="empty-title">还没有${type === 'server' ? '服务器' : '数据库'}</div>
        <div class="empty-text">可以手动添加，或从 docker-compose / k8s 清单导入 host 与端口。</div>
      </div>`;
    }
    return list.map((t, i) => `
      <div class="target-card ${type === 'db' ? 'db' : ''}" style="align-items:flex-start">
        <span class="target-icon">${icon(type === 'server' ? 'server' : 'database', 15)}</span>
        <div style="flex:1;min-width:0;display:grid;grid-template-columns:1.1fr 1fr 72px;gap:6px">
          <input class="input" data-wiz-${type}="${i}" data-prop="name" value="${esc(t.name)}" placeholder="名称">
          <input class="input mono" data-wiz-${type}="${i}" data-prop="host" value="${esc(t.host)}" placeholder="host">
          <input class="input mono" data-wiz-${type}="${i}" data-prop="port" value="${esc(t.port || '')}" placeholder="端口">
          ${type === 'db'
            ? `<input class="input mono" data-wiz-db="${i}" data-prop="database" value="${esc(t.database || '')}" placeholder="database">
               <input class="input" data-wiz-db="${i}" data-prop="username" value="${esc(t.username || '')}" placeholder="username">
               <span class="inline-note" style="align-self:center">${icon('key', 12)}研发库凭证</span>`
            : `<span class="inline-note" style="align-self:center">${icon('key', 12)}研发库 SSH</span>
               <span class="inline-note" style="align-self:center">${icon('shield', 12)}受管目标</span>
               <span></span>`}
        </div>
        <button class="btn icon-only sm ghost" data-action="wiz-remove-${type}" data-index="${i}" title="删除">${icon('x', 14)}</button>
      </div>`).join('');
  }

  function step3(w) {
    const f = w.form;
    return `
      <div class="form-section" style="margin-bottom:12px">
        <div class="form-section-head">${icon('server', 14)}服务器
          <button class="btn sm ghost" data-action="wiz-add-server">${icon('plus', 12)}添加服务器</button>
        </div>
        <div class="form-section-body" style="padding:8px 10px">${targetCards(f.servers, 'server')}</div>
      </div>
      <div class="form-section">
        <div class="form-section-head">${icon('database', 14)}数据库
          <button class="btn sm ghost" data-action="wiz-add-db">${icon('plus', 12)}添加数据库</button>
        </div>
        <div class="form-section-body" style="padding:8px 10px">${targetCards(f.databases, 'db')}</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;margin-top:10px">
        <button class="btn ghost sm" data-action="wiz-import-compose">${icon('fileText', 14)}从 compose / k8s 导入</button>
        <span class="inline-note">${icon('shield', 12)}凭证只保存引用，不复制密码</span>
      </div>`;
  }

  function diffRows(f, project) {
    const baseline = window.Mock.releases.find((r) => r.projectId === project.id && r.env === f.env && r.id !== '');
    if (!baseline) return '<div class="field-hint">该环境还没有历史发布，本次将作为第一条记录。</div>';
    const baseVars = baseline.envVars || window.Mock.envSets[baseline.envSet] || [];
    const baseMap = new Map(baseVars.map((v) => [v.key, v]));
    const currMap = new Map(f.envVars.map((v) => [v.key, v]));
    const rows = [];
    f.envVars.forEach((v) => {
      const base = baseMap.get(v.key);
      if (!base) rows.push(`<div class="diff-row"><span class="diff-key">${esc(v.key)}</span>${badge('新增', 'success')}<span class="diff-new">${v.classification === 'secret' ? '新敏感值' : esc(v.value)}</span></div>`);
      else if (base.value !== v.value || base.classification !== v.classification) {
        rows.push(`<div class="diff-row"><span class="diff-key">${esc(v.key)}</span>${badge('变更', 'warning')}<span class="diff-changed">${v.classification === 'secret' || base.classification === 'secret' ? '已变更（已加密）' : esc(base.value) + ' → ' + esc(v.value)}</span></div>`);
      }
    });
    baseVars.forEach((v) => {
      if (!currMap.has(v.key)) rows.push(`<div class="diff-row"><span class="diff-key">${esc(v.key)}</span>${badge('移除', 'danger')}<span class="diff-removed">${esc(v.key)}</span></div>`);
    });
    if (!rows.length) return '<div class="field-hint">与上次同环境发布相比没有配置变化。</div>';
    return rows.join('');
  }

  function step4(w, project) {
    const f = w.form;
    const docs = window.Mock.docs.filter((d) => d.projectId === project.id);
    return `
      <div class="wiz-summary-grid">
        <div class="wiz-summary"><span>环境</span><b>${esc(f.env)}</b></div>
        <div class="wiz-summary"><span>版本</span><b>${esc(f.version || '—')}</b></div>
        <div class="wiz-summary"><span>变量</span><b>${f.envVars.length}</b></div>
        <div class="wiz-summary"><span>目标</span><b>${f.servers.length + f.databases.length}</b></div>
      </div>
      <div class="detail-section" style="margin-top:14px">
        <div class="detail-section-title">${icon('refresh', 14)}与上次发布对比</div>
        <div class="diff-box">${diffRows(f, project)}</div>
      </div>
      <div class="detail-section">
        <div class="detail-section-title">${icon('fileText', 14)}关联工程文档</div>
        <div class="check-list">
          ${docs.length ? docs.slice(0, 8).map((d) => `
            <label class="check-item">
              <input type="checkbox" data-wiz-doc="${esc(d.id)}" ${f.docs.includes(d.id) ? 'checked' : ''}>
              <span style="flex:1;min-width:0"><b style="font-weight:650">${esc(d.title)}</b><br><span style="color:var(--text-3)">${esc(d.updatedAt)} · ${esc(window.UI.docType(d.type).label)}</span></span>
              <span class="meta">${esc(d.source)}</span>
            </label>`).join('') : '<div class="field-hint">当前工程还没有文档，可先去「文档」页导入。</div>'}
        </div>
      </div>
      <div class="alert alert-warning" style="margin-top:14px">${icon('shield', 16)}
        <div>${f.envVars.filter((v) => v.classification === 'secret').length} 个敏感值将写入研发库；保存后发布台账只保留引用。</div>
      </div>`;
  }

  function render(w, project) {
    const step = w.step;
    const titles = ['记录本次发布', '配置快照', '目标资源', '关联与确认'];
    return `
      <div class="modal-backdrop" data-action="close-wizard-bg">
        <div class="modal" role="dialog" aria-modal="true" aria-label="记录发布">
          <div class="modal-head">
            <div style="min-width:0;flex:1">
              <div class="modal-title">${titles[step - 1]}</div>
              <div class="modal-sub">${esc(project.name)} · ${w.mode === 'reuse' ? '复用配置' : '手动记录'} · 步骤 ${step}/4</div>
            </div>
            <div class="modal-head-actions">
              <span class="badge badge-neutral">${icon('shield', 12)}敏感值入研发库</span>
              <button class="btn icon-only ghost" data-action="close-wizard" aria-label="关闭">${icon('x', 16)}</button>
            </div>
          </div>
          <div class="modal-body">
            ${stepper(step)}
            ${step === 1 ? step1(w) : step === 2 ? step2(w) : step === 3 ? step3(w) : step4(w, project)}
            ${w.error && step !== 1 ? `<div class="alert alert-danger" style="margin-top:12px">${icon('alertTriangle', 15)}${esc(w.error)}</div>` : ''}
          </div>
          <div class="modal-foot">
            <button class="btn ghost" data-action="close-wizard">取消</button>
            ${step > 1 ? `<button class="btn ghost" data-action="wiz-back">${icon('arrowLeft', 14)}上一步</button>` : ''}
            <span class="spacer"></span>
            ${step < 4
              ? `<button class="btn primary" data-action="wiz-next">下一步${icon('arrowRight', 14)}</button>`
              : `<button class="btn ghost" data-action="wiz-save-draft" ${w.busy ? 'disabled' : ''}>保存草稿</button>
                 <button class="btn primary" data-action="wiz-complete" ${w.busy ? 'disabled' : ''}>${w.busy ? '保存中…' : icon('check', 14) + '完成记录'}</button>`}
          </div>
        </div>
      </div>`;
  }

  window.Wizard = { createNew, createReuse, render, newForm };
})();
