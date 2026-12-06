/**
 * DeckCraft 视图事件绑定（从 deckView 抽离，控制单文件体积）
 */
(function () {
  'use strict';

  const t = (key, params) => window.DeckI18n.t(key, params);

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function bind(view) {
    const container = view.container;
    if (!container) return;
    let jobSearchTimer = null;

    // 工作台局部重渲染时锁定滚动位置，避免表单交互导致页面跳回顶部
    function rerenderBody() {
      const work = container.querySelector('.deck-work');
      const top = work ? work.scrollTop : 0;
      view._renderBody();
      const next = container.querySelector('.deck-work');
      if (next) next.scrollTop = top;
    }

    container.addEventListener('click', (e) => {
      const el = e.target.closest('[data-deck-open],[data-deck-upload],[data-deck-back],[data-deck-use],[data-deck-delete],' +
        '[data-deck-reanalyze],[data-deck-open-dir],[data-deck-edit-template],[data-deck-add-material],[data-deck-remove-material],' +
        '[data-deck-generate],[data-deck-cancel],[data-deck-open-output],[data-deck-reveal-output],[data-deck-job],[data-deck-new],' +
        '[data-deck-new-task],[data-deck-preview-prev],[data-deck-preview-next],[data-deck-preview-index],' +
        '[data-deck-open-doubao],[data-deck-jobs-page],[data-deck-duplicate]');
      if (!el) return;
      if (el.hasAttribute('data-deck-open')) view.openDetail(el.getAttribute('data-deck-open'));
      else if (el.hasAttribute('data-deck-upload')) window.DeckLearnTargets.runImport(view);
      else if (el.hasAttribute('data-deck-back')) view.goLibrary();
      else if (el.hasAttribute('data-deck-use')) view.openWorkbench(el.getAttribute('data-deck-use'));
      else if (el.hasAttribute('data-deck-delete')) view.deleteTemplate(el.getAttribute('data-deck-delete'));
      else if (el.hasAttribute('data-deck-reanalyze')) window.DeckLearnTargets.runReanalyze(view, el.getAttribute('data-deck-reanalyze'));
      else if (el.hasAttribute('data-deck-open-dir')) window.DeckApi.openTemplateDir(el.getAttribute('data-deck-open-dir'));
      else if (el.hasAttribute('data-deck-edit-template')) window.DeckTemplateEdit?.open(view);
      else if (el.hasAttribute('data-deck-add-material')) view.addMaterials();
      else if (el.hasAttribute('data-deck-remove-material')) view.removeMaterial(Number(el.getAttribute('data-deck-remove-material')));
      else if (el.hasAttribute('data-deck-generate')) view.generate();
      else if (el.hasAttribute('data-deck-cancel')) view.cancel(el.getAttribute('data-deck-cancel'));
      else if (el.hasAttribute('data-deck-open-output')) window.DeckVersion?.openOutput?.(el.getAttribute('data-deck-open-output'), false);
      else if (el.hasAttribute('data-deck-reveal-output')) window.DeckVersion?.openOutput?.(el.getAttribute('data-deck-reveal-output'), true);
      else if (el.hasAttribute('data-deck-open-doubao')) view.openInDoubao(el.getAttribute('data-deck-open-doubao'));
      else if (el.hasAttribute('data-deck-duplicate')) view.duplicateJob(el.getAttribute('data-deck-duplicate'));
      else if (el.hasAttribute('data-deck-job')) view.openJob(el.getAttribute('data-deck-job'));
      else if (el.hasAttribute('data-deck-new')) view.newDeck();
      else if (el.hasAttribute('data-deck-new-task')) view.newTask();
      else if (el.hasAttribute('data-deck-jobs-page')) {
        view.loadJobs(view.state.jobsKeyword, Number(el.getAttribute('data-deck-jobs-page')));
      } else if (el.hasAttribute('data-deck-preview-prev')) {
        window.DeckPreview.show(container, view.state.template, window.DeckPreview.index(container) - 1);
      } else if (el.hasAttribute('data-deck-preview-next')) {
        window.DeckPreview.show(container, view.state.template, window.DeckPreview.index(container) + 1);
      } else if (el.hasAttribute('data-deck-preview-index')) {
        window.DeckPreview.show(container, view.state.template, Number(el.getAttribute('data-deck-preview-index')));
      }
    });

    container.addEventListener('input', (e) => {
      const search = e.target.closest('#deckSearch');
      if (search) {
        view.state.search = search.value;
        if (view.screen === 'library') {
          const body = container.querySelector('#deckBody');
          if (body) body.innerHTML = view._statusBanner() + window.DeckLibrary.render(view.state);
          window.DeckPreview.hydrateCovers(container);
        }
        return;
      }
      const jobSearch = e.target.closest('#deckJobSearch');
      if (jobSearch) {
        view.state.jobsKeyword = jobSearch.value;
        clearTimeout(jobSearchTimer);
        jobSearchTimer = setTimeout(() => view.loadJobs(jobSearch.value, 0), 300);
        return;
      }
      const field = e.target.closest('[data-deck-field]');
      if (!field) return;
      const key = field.getAttribute('data-deck-field');
      if (field.type === 'checkbox') view.state[key] = !!field.checked;
      else if (field.tagName === 'SELECT') view.state[key] = field.value;
      else if (key === 'pageCount') view.state.pageCount = Number(field.value) || 12;
      else view.state[key] = field.value;
      if (key === 'illustration' && field.checked && view.state.queryBeforeOptimize) {
        toast(t('deck.msg.illustrationReopt'), 'info');
      }
      if (key === 'outlineFirst' && view.screen === 'workbench') view._renderTopbar();
    });

    container.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      if (e.target.closest('[data-deck-field="query"]')) view.generate();
    });

    if (window.DeckSkill) window.DeckSkill.bind(container, () => view.state, (skill) => {
      view.state.skill = skill;
      const sum = container.querySelector('.deck-advanced-sum');
      if (sum && window.DeckAdvanced) sum.textContent = window.DeckAdvanced.summary(view.state);
    });
    if (window.DeckMaterials) window.DeckMaterials.bind(container, () => view.state);
    if (window.DeckTheme) window.DeckTheme.bind(container, () => view.state, { rerender: rerenderBody });
    if (window.DeckOptimize) window.DeckOptimize.bind(container, () => view.state, { rerender: rerenderBody });
    if (window.DeckAdvanced) window.DeckAdvanced.bind(container, () => view.state, { rerender: rerenderBody });
    if (window.DeckTemplateSwitch) {
      window.DeckTemplateSwitch.bind(container, () => view.state, {
        switchTemplate: (id) => view.switchTemplate(id),
        rerender: rerenderBody
      });
    }
    if (window.DeckVoice) window.DeckVoice.bind(container, () => view.state);
    if (window.DeckLinks) window.DeckLinks.bind(container, () => view.state, { rerender: rerenderBody });
    if (window.DeckVersion) window.DeckVersion.bind(container, () => view.state, { rerender: rerenderBody });
    if (window.DeckPaste) {
      window.DeckPaste.bind(container, () => view.state, {
        screen: () => view.screen,
        enabled: () => view.screen === 'library' ||
          (view.screen === 'workbench' && !window.DeckWorkbench.isActive(view.state.currentJob) && !view.state.adapting),
        onTemplate: (path) => window.DeckLearnTargets.runImportPath(view, path),
        rerender: rerenderBody
      });
    }
    if (window.DeckOutline) window.DeckOutline.bind(container, () => view.state, { applyJob: (job) => view._applyJob(job), rerender: rerenderBody });
    if (window.DeckFeedback) {
      window.DeckFeedback.bind(container, () => view.state, {
        applyJob: (job) => view._applyJob(job),
        regenerate: () => view.regenerate(null, ''),
        rerenderResult: () => view._refreshResult()
      });
    }
    if (window.DeckSnippets) window.DeckSnippets.bind(container, () => view.state, {
      rerender: rerenderBody,
      rerenderTopbar: () => view._renderTopbar()
    });
    if (window.DeckHome) {
      window.DeckHome.bind(container, () => view.state, {
        open: (kind) => window.DeckHome.open(view, kind),
        close: () => window.DeckHome.close(view),
        rerenderModal: () => window.DeckHome.renderModal(view),
        rerenderAll: () => view.renderAll()
      });
    }
    if (window.DeckRegen) {
      window.DeckRegen.bind(container, () => view.state, {
        regenerate: (pages, note) => view.regenerate(pages, note),
        rerenderResult: () => view._refreshResult()
      });
    }
  }

  window.DeckBind = { bind };
})();
