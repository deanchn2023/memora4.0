/* 发布向导控制器：打开、复用、保存与表单交互 */
(function () {
  'use strict';
  const S = window.EngineeringState;
  let ctx = null;

  function init(context) { ctx = context; }

  function open(wizard) {
    S.set({ wizard, drawer: null });
    ctx.renderDrawer();
    ctx.renderModal();
    const body = document.querySelector('.modal-body');
    if (body) body.scrollTop = 0;
  }

  function openNew() {
    open(window.Wizard.createNew(S.project()));
  }

  function close() {
    S.set({ wizard: null });
    ctx.renderModal();
  }

  async function reuse(id) {
    const res = await window.EngineeringApi.reuseRelease(id);
    if (!res || !res.ok) { ctx.toast('未找到该发布记录', 'error'); return; }
    const source = window.Mock.releases.find((r) => r.id === id);
    open(window.Wizard.createReuse(S.project(), res, source));
    ctx.toast('已复用 ' + source.version + ' 的配置', 'success');
  }

  async function save(draft) {
    const w = S.get().wizard;
    if (!w) return;
    if (!String(w.form.version || '').trim()) {
      w.step = 1;
      w.error = '请填写版本 / Tag';
      ctx.renderModal();
      return;
    }
    w.busy = true;
    ctx.renderModal();
    const form = w.form;
    const project = S.project();
    const profile = window.Mock.vaultProfiles.find((p) => p.projectId === project.id && p.env === form.env)
      || window.Mock.vaultProfiles.find((p) => p.projectId === project.id)
      || { id: 'sec_new', version: 1 };
    const payload = {
      projectId: project.id,
      version: form.version,
      commit: form.commit,
      branch: form.branch,
      env: form.env,
      status: draft ? 'draft' : form.status,
      summary: form.summary || (draft ? '未完成的发布草稿' : '发布记录'),
      envKeyCount: form.envVars.length,
      envVars: form.envVars,
      servers: form.servers,
      databases: form.databases,
      docs: form.docs,
      secretProfile: { id: profile.id, version: profile.version },
      resultUrl: ''
    };
    const res = await window.EngineeringApi.saveRelease(payload);
    if (!res || !res.ok) {
      w.busy = false;
      ctx.toast('保存失败，请重试', 'error');
      ctx.renderModal();
      return;
    }
    project.releaseCount += 1;
    project.updatedAt = '刚刚';
    S.set({
      wizard: null,
      primaryTab: 'engineering',
      subTab: 'releases',
      releaseFilter: 'all',
      drawer: { type: 'release', id: res.release.id }
    });
    ctx.render();
    ctx.toast(draft ? '已保存发布草稿' : '发布记录已保存', 'success');
  }

  function step(delta) {
    const w = S.get().wizard;
    if (!w) return;
    if (delta > 0 && w.step === 1 && !String(w.form.version || '').trim()) {
      w.error = '请填写版本 / Tag';
      ctx.renderModal();
      return;
    }
    w.error = '';
    w.step = Math.max(1, Math.min(4, w.step + delta));
    ctx.renderModal();
    const body = document.querySelector('.modal-body');
    if (body) body.scrollTop = 0;
  }

  function addDemoEnv() {
    const w = S.get().wizard;
    if (!w) return;
    w.form.envVars.push(
      { key: 'NEW_API_TOKEN', value: 'demo-token', classification: 'secret', source: '手动' },
      { key: 'FEATURE_FLAG', value: 'on', classification: 'plain', source: '手动' }
    );
    ctx.toast('已添加 2 个演示变量', 'success');
    ctx.renderModal();
  }

  function addDemoTargets() {
    const w = S.get().wizard;
    if (!w) return;
    w.form.servers.push({ name: 'memora-worker-01', host: '10.0.12.30', port: 4100, role: 'app', region: 'cn-beijing', credentialRef: '研发库 · SSH', status: 'healthy' });
    w.form.databases.push({ name: 'memora_mysql_replica', engine: 'MySQL 8.0', host: '10.0.12.22', port: 3306, database: 'memora_prod', username: 'memora_app', credentialRef: '研发库 · DB', status: 'healthy' });
    ctx.toast('已从 compose 导入 2 个目标', 'success');
    ctx.renderModal();
  }

  async function reuseLast() {
    const w = S.get().wizard;
    if (!w) return;
    const last = window.Mock.releases.find((r) => r.projectId === S.project().id && r.env === w.form.env);
    if (!last) { ctx.toast('该环境还没有历史发布', 'error'); return; }
    const res = await window.EngineeringApi.reuseRelease(last.id);
    if (!res.ok) return;
    w.form.envVars = res.envVars;
    w.form.servers = res.servers;
    w.form.databases = res.databases;
    ctx.toast('已填入 ' + last.version + ' 的配置', 'success');
    ctx.renderModal();
  }

  function handleAction(action, el, e) {
    if (action === 'open-wizard') { openNew(); return true; }
    if (action === 'reuse-release') { if (e) e.stopPropagation(); reuse(el.dataset.id); return true; }
    if (action === 'close-wizard') { close(); return true; }
    if (action === 'close-wizard-bg') { if (e.target === el) close(); return true; }
    if (action === 'wiz-next') { step(1); return true; }
    if (action === 'wiz-back') { step(-1); return true; }
    if (action === 'wiz-step') {
      const w = S.get().wizard;
      const n = Number(el.dataset.step);
      if (w && n <= w.step) { w.step = n; w.error = ''; ctx.renderModal(); }
      return true;
    }
    if (action === 'wiz-add-env') { S.get().wizard.form.envVars.push({ key: '', value: '', classification: 'plain', source: '手动' }); ctx.renderModal(); return true; }
    if (action === 'wiz-remove-env') { S.get().wizard.form.envVars.splice(Number(el.dataset.index), 1); ctx.renderModal(); return true; }
    if (action === 'wiz-import-env') { addDemoEnv(); return true; }
    if (action === 'wiz-add-server') { S.get().wizard.form.servers.push({ name: '', host: '', port: '', role: 'app', credentialRef: '研发库 · SSH', status: 'healthy' }); ctx.renderModal(); return true; }
    if (action === 'wiz-remove-server') { S.get().wizard.form.servers.splice(Number(el.dataset.index), 1); ctx.renderModal(); return true; }
    if (action === 'wiz-add-db') { S.get().wizard.form.databases.push({ name: '', engine: 'MySQL 8.0', host: '', port: '', database: '', username: '', credentialRef: '研发库 · DB', status: 'healthy' }); ctx.renderModal(); return true; }
    if (action === 'wiz-remove-db') { S.get().wizard.form.databases.splice(Number(el.dataset.index), 1); ctx.renderModal(); return true; }
    if (action === 'wiz-import-compose') { addDemoTargets(); return true; }
    if (action === 'wiz-reuse-last') { reuseLast(); return true; }
    if (action === 'wiz-save-draft') { save(true); return true; }
    if (action === 'wiz-complete') { save(false); return true; }
    return false;
  }

  function handleInput(t) {
    const w = S.get().wizard;
    if (!w) return false;
    if (t.dataset.wizField) { w.form[t.dataset.wizField] = t.value; return true; }
    if (t.dataset.wizEnv !== undefined) {
      const v = w.form.envVars[Number(t.dataset.wizEnv)];
      if (v) v[t.dataset.prop] = t.value;
      return true;
    }
    if (t.dataset.wizServer !== undefined) {
      const v = w.form.servers[Number(t.dataset.wizServer)];
      if (v) v[t.dataset.prop] = t.value;
      return true;
    }
    if (t.dataset.wizDb !== undefined) {
      const v = w.form.databases[Number(t.dataset.wizDb)];
      if (v) v[t.dataset.prop] = t.value;
      return true;
    }
    return false;
  }

  function handleChange(t) {
    const w = S.get().wizard;
    if (!w) return false;
    if (t.dataset.wizField) { w.form[t.dataset.wizField] = t.value; return true; }
    if (t.dataset.wizEnv !== undefined) {
      const v = w.form.envVars[Number(t.dataset.wizEnv)];
      if (v) v[t.dataset.prop] = t.value;
      if (t.dataset.prop === 'classification') ctx.renderModal();
      return true;
    }
    if (t.dataset.wizDoc) {
      const idx = w.form.docs.indexOf(t.dataset.wizDoc);
      if (t.checked && idx < 0) w.form.docs.push(t.dataset.wizDoc);
      if (!t.checked && idx >= 0) w.form.docs.splice(idx, 1);
      return true;
    }
    return false;
  }

  window.WizardActions = { init, openNew, reuse, save, step, handleAction, handleInput, handleChange, close };
})();
