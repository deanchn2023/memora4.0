/* 研发库原型入口：模块壳、一级/二级标签与事件接线 */
(function () {
  'use strict';
  const { icon, esc } = window.UI;
  const S = window.EngineeringState;

  const els = {
    viewTabs: document.getElementById('viewTabs'),
    rdvView: document.getElementById('rdvView'),
    projectList: document.getElementById('projectList'),
    sidebarSkill: document.getElementById('sidebarSkill'),
    projectHeader: document.getElementById('projectHeader'),
    primaryTabs: document.getElementById('primaryTabs'),
    subTabsBar: document.getElementById('subTabsBar'),
    subTabs: document.getElementById('subTabs'),
    contentScroll: document.getElementById('contentScroll'),
    subView: document.getElementById('subView'),
    engineeringPane: document.getElementById('engineeringPane'),
    secretsPane: document.getElementById('secretsPane'),
    configPane: document.getElementById('configPane'),
    archivePane: document.getElementById('archivePane'),
    modalRoot: document.getElementById('modalRoot'),
    drawerRoot: document.getElementById('drawerRoot'),
    toastRoot: document.getElementById('toastRoot')
  };

  const NAV_LABELS = {
    calendar: '日历', documents: '记事本', knowledge: '知识',
    assets: '资产', insight: '洞察', deck: 'Deck'
  };

  function toast(message, tone) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `${icon(tone === 'error' ? 'alertTriangle' : tone === 'success' ? 'checkCircle' : 'check', 15)}<span>${esc(message)}</span>`;
    els.toastRoot.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  /* ---------- 滚动记忆：切换工程/标签不跳顶 ---------- */
  function scrollKey() {
    const st = S.get();
    return st.projectId + '|' + st.primaryTab + '|' + (st.primaryTab === 'engineering' ? st.subTab : '');
  }

  function rememberScroll() {
    S.get().scrollMem[scrollKey()] = els.contentScroll.scrollTop;
  }

  function restoreScroll() {
    els.contentScroll.scrollTop = S.get().scrollMem[scrollKey()] || 0;
  }

  /* ---------- 渲染 ---------- */
  function renderProjectList() {
    els.projectList.innerHTML = window.Shell.projectList(S.get());
    els.sidebarSkill.innerHTML = window.Shell.skillCard(S.project());
  }

  function renderProjectHeader() {
    els.projectHeader.innerHTML = window.Shell.projectHeader(S.project(), S.get());
  }

  function renderPrimaryTabs() {
    els.primaryTabs.innerHTML = window.Shell.primaryTabs(S.get());
  }

  function renderSubTabs() {
    els.subTabs.innerHTML = window.Shell.subTabs(S.get());
  }

  function renderSubView() {
    const st = S.get();
    const p = S.project();
    let html = '';
    if (st.subTab === 'overview') html = window.Views.overview(p);
    else if (st.subTab === 'releases') html = window.Views.releases(p);
    else if (st.subTab === 'docs') html = window.Views.docs(p);
    else if (st.subTab === 'specs') html = window.Views.specs(p);
    else if (st.subTab === 'tasks') html = window.Views.tasks(p);
    else if (st.subTab === 'code') html = window.Views.code(p);
    els.subView.innerHTML = html;
  }

  function renderSecrets() { els.secretsPane.innerHTML = window.Views.secrets(); }
  function renderConfigs() { els.configPane.innerHTML = window.Views.releaseConfig(); }
  function renderArchive() { els.archivePane.innerHTML = window.Views.projectArchive(); }

  function showPane(tab) {
    els.engineeringPane.classList.toggle('hidden', tab !== 'engineering');
    els.secretsPane.classList.toggle('hidden', tab !== 'secrets');
    els.configPane.classList.toggle('hidden', tab !== 'configs');
    els.archivePane.classList.toggle('hidden', tab !== 'archive');
    els.subTabsBar.classList.toggle('hidden', tab !== 'engineering');
  }

  function renderTabContent() {
    const tab = S.get().primaryTab;
    showPane(tab);
    if (tab === 'engineering') {
      renderSubTabs();
      renderSubView();
    } else if (tab === 'secrets') renderSecrets();
    else if (tab === 'configs') renderConfigs();
    else renderArchive();
    renderDrawer();
  }

  function render() {
    renderProjectList();
    renderProjectHeader();
    renderPrimaryTabs();
    renderTabContent();
    renderModal();
    restoreScroll();
  }

  function switchPrimary(tab) {
    const st = S.get();
    if (st.primaryTab === tab && !st.drawer) return;
    const top = els.contentScroll.scrollTop;
    rememberScroll();
    S.set({ primaryTab: tab, drawer: null });
    if (st.scrollMem[scrollKey()] === undefined) st.scrollMem[scrollKey()] = top;
    renderPrimaryTabs();
    renderTabContent();
    restoreScroll();
  }

  function switchSub(tab) {
    const top = els.contentScroll.scrollTop;
    rememberScroll();
    S.set({ subTab: tab, drawer: null });
    if (S.get().scrollMem[scrollKey()] === undefined) S.get().scrollMem[scrollKey()] = top;
    renderSubTabs();
    renderSubView();
    renderDrawer();
    restoreScroll();
  }

  function selectProject(id) {
    const top = els.contentScroll.scrollTop;
    rememberScroll();
    S.set({
      projectId: id,
      subTab: 'overview',
      releaseFilter: 'all',
      docsFilter: 'all',
      drawer: null
    });
    if (S.get().scrollMem[scrollKey()] === undefined) S.get().scrollMem[scrollKey()] = top;
    render();
  }

  function renderDrawer() {
    const drawer = S.get().drawer;
    if (!drawer) { els.drawerRoot.innerHTML = ''; return; }
    if (drawer.type === 'release') els.drawerRoot.innerHTML = window.Views.releaseDrawer(drawer.id);
    else if (drawer.type === 'doc') els.drawerRoot.innerHTML = window.Views.docDrawer(drawer.id);
    else if (drawer.type === 'vault') els.drawerRoot.innerHTML = window.Views.vaultDrawer(drawer.id);
  }

  function renderModal() {
    const state = S.get();
    els.modalRoot.innerHTML = state.wizard ? window.Wizard.render(state.wizard, S.project()) : '';
  }

  /* ---------- 研发库锁定 ---------- */
  async function unlockVault(touchId) {
    const input = document.getElementById('vaultPassword');
    const password = input ? input.value : '';
    if (!touchId && !password) {
      S.set({ vaultError: '请输入主密码' });
      renderSecrets();
      return;
    }
    S.set({ busy: 'unlock', vaultError: '' });
    renderSecrets();
    const res = await window.EngineeringApi.unlockVault(password, touchId);
    if (!res.ok) {
      S.set({ busy: '', vaultError: '主密码不正确，请重试' });
      renderSecrets();
      return;
    }
    S.set({ busy: '', vaultUnlocked: true, vaultError: '' });
    rememberScroll();
    renderProjectList();
    renderProjectHeader();
    renderPrimaryTabs();
    renderTabContent();
    restoreScroll();
    toast(touchId ? '已通过 Touch ID 解锁' : '研发库已解锁，secret 默认掩码', 'success');
  }

  function lockVault() {
    S.set({ vaultUnlocked: false, drawer: null, revealed: {}, revealConfirm: '' });
    rememberScroll();
    renderProjectList();
    renderProjectHeader();
    renderPrimaryTabs();
    renderTabContent();
    renderSecrets();
    restoreScroll();
    toast('研发库已锁定，密钥值已隐藏', 'success');
  }

  function gotoSecrets() {
    switchPrimary('secrets');
    setTimeout(() => {
      const input = document.getElementById('vaultPassword');
      if (input) input.focus();
    }, 0);
  }

  function requestReveal(id, key) {
    const st = S.get();
    const k = 'vault:' + id + ':' + key;
    if (st.revealed[k]) {
      st.revealed[k] = false;
      S.set({ revealConfirm: '' });
      renderDrawer();
      return;
    }
    S.set({ revealConfirm: k });
    renderDrawer();
  }

  function confirmReveal() {
    const st = S.get();
    if (!st.revealConfirm) return;
    if (!st.vaultUnlocked) { toast('请先解锁研发库', 'error'); return; }
    st.revealed[st.revealConfirm] = true;
    S.set({ revealConfirm: '' });
    renderDrawer();
    toast('已显示密钥值（演示，不写入真实数据）', 'success');
  }

  function filterCodeRows() {
    const state = S.get();
    const q = String(state.codeQuery || '').trim().toLowerCase();
    let visible = 0;
    els.subView.querySelectorAll('[data-code-row]').forEach((row) => {
      const hit = !q || row.dataset.search.includes(q);
      row.classList.toggle('hidden', !hit);
      if (hit) visible += 1;
    });
    const count = document.getElementById('codeResultCount');
    if (count) count.textContent = visible + ' 条结果';
  }

  /* ---------- 事件 ---------- */
  document.addEventListener('click', async (e) => {
    const viewTab = e.target.closest('[data-view]');
    if (viewTab) {
      const view = viewTab.dataset.view;
      if (view !== 'rdv') {
        toast((NAV_LABELS[view] || view) + ' 模块保持现有样式，本次原型聚焦研发库', 'success');
      }
      return;
    }

    const ptab = e.target.closest('[data-primary]');
    if (ptab) { switchPrimary(ptab.dataset.primary); return; }

    const projectBtn = e.target.closest('[data-project]');
    if (projectBtn) { selectProject(projectBtn.dataset.project); return; }

    const subTab = e.target.closest('[data-tab]');
    if (subTab) { switchSub(subTab.dataset.tab); return; }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (window.WizardActions.handleAction(action, actionEl, e)) return;

    if (action === 'goto') { switchSub(actionEl.dataset.tab); return; }
    if (action === 'goto-secrets') { gotoSecrets(); return; }
    if (action === 'vault-unlock') { unlockVault(false); return; }
    if (action === 'vault-touch') { unlockVault(true); return; }
    if (action === 'vault-lock') { lockVault(); return; }
    if (action === 'request-reveal') { requestReveal(actionEl.dataset.id, actionEl.dataset.key); return; }
    if (action === 'confirm-reveal') { confirmReveal(); return; }
    if (action === 'cancel-reveal') { S.set({ revealConfirm: '' }); renderDrawer(); return; }
    if (action === 'toggle-secret') {
      const st = S.get();
      if (!st.vaultUnlocked) { toast('请先解锁研发库', 'error'); return; }
      const scope = actionEl.dataset.scope === 'release' ? 'rel' : actionEl.dataset.scope;
      const k = scope + ':' + actionEl.dataset.id + ':' + actionEl.dataset.key;
      st.revealed[k] = !st.revealed[k];
      renderDrawer();
      return;
    }
    if (action === 'copy-secret') {
      if (!S.get().vaultUnlocked) toast('解锁后才能复制密钥值', 'error');
      else toast('已复制 ' + actionEl.dataset.key + '（演示）· 30 秒后自动清空剪贴板', 'success');
      return;
    }
    if (action === 'open-vault-profile') { S.set({ drawer: { type: 'vault', id: actionEl.dataset.id } }); renderDrawer(); return; }
    if (action === 'open-release') { S.set({ drawer: { type: 'release', id: actionEl.dataset.id } }); renderDrawer(); return; }
    if (action === 'open-doc') { S.set({ drawer: { type: 'doc', id: actionEl.dataset.id } }); renderDrawer(); return; }
    if (action === 'close-drawer') { S.set({ drawer: null }); renderDrawer(); return; }
    if (action === 'release-filter') { rememberScroll(); S.set({ releaseFilter: actionEl.dataset.filter }); renderSubView(); restoreScroll(); return; }
    if (action === 'docs-filter') { rememberScroll(); S.set({ docsFilter: actionEl.dataset.filter }); renderSubView(); restoreScroll(); return; }
    if (action === 'export-env') {
      const rel = window.Mock.releases.find((r) => r.id === actionEl.dataset.id);
      const vars = rel ? (rel.envVars || window.Mock.envSets[rel.envSet] || []) : [];
      const plain = vars.filter((v) => v.classification === 'plain').length;
      toast('已导出 .env：' + plain + ' 个 plain 变量（演示，不写文件）', 'success');
      return;
    }
    if (action === 'archive-open') {
      toast('演示：跳转记事本 ' + actionEl.dataset.note + ' · ' + actionEl.dataset.title, 'success');
      return;
    }
    if (action === 'sec-new') { toast('新建密钥档案将在 P0 实现', 'success'); return; }
    if (action === 'sec-edit') { toast('编辑密钥档案将在 P0 实现', 'success'); return; }
    if (action === 'skill-guide') { toast('Trae Skill 指南：发布前 context，发布后 record', 'success'); return; }
    if (action === 'new-project') { toast('注册新工程将在 P0 实现', 'success'); return; }
    if (action === 'open-folder') { toast('演示：打开工程目录', 'success'); return; }
    if (action === 'open-notebook') { toast('演示：在记事本中打开工程文档分类', 'success'); return; }
    if (action === 'new-doc') { toast('演示：新建工程文档', 'success'); return; }
    if (action === 'import-doc') { toast('演示：导入 Markdown 到工程文档', 'success'); return; }
    if (action === 'reindex-code') { toast('演示：索引已刷新', 'success'); return; }
    if (action === 'open-code') { toast(actionEl.dataset.file + ':' + actionEl.dataset.line, 'success'); return; }
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'projectSearch') { S.set({ projectQuery: t.value }, true); renderProjectList(); return; }
    if (t.id === 'codeSearchInput') { S.set({ codeQuery: t.value }, true); filterCodeRows(); return; }
    window.WizardActions.handleInput(t);
  });

  document.addEventListener('change', (e) => {
    window.WizardActions.handleChange(e.target);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (S.get().wizard) { window.WizardActions.close(); return; }
      if (S.get().drawer) { S.set({ drawer: null }); renderDrawer(); }
    }
    if (e.key === 'Enter' && e.target && e.target.id === 'vaultPassword') unlockVault(false);
  });

  els.contentScroll.addEventListener('scroll', () => {
    S.get().scrollMem[scrollKey()] = els.contentScroll.scrollTop;
  });

  window.WizardActions.init({ toast, render, renderModal, renderDrawer });
  window.EngineeringApp = { toast, render };
  render();
})();
