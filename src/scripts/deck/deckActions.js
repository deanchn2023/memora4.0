/**
 * DeckCraft 任务动作（生成 / 选区重生成 / 豆包打开 / 粘贴建模板）
 */
(function () {
  'use strict';

  const t = (key, params) => window.DeckI18n.t(key, params);

  async function generate(view, outlineFirst) {
    const s = view.state;
    if (s.adapting) {
      view.toast(t('deck.msg.adaptBusy'), 'error');
      return;
    }
    if (window.DeckWorkbench.isActive(s.currentJob)) {
      view.toast(t('deck.msg.busy'), 'error');
      return;
    }
    if (!s.template) {
      view.toast(t('deck.err.NO_TEMPLATE'), 'error');
      return;
    }
    const query = String(s.query || '').trim();
    if (!query) {
      view.toast(t('deck.msg.needQuery'), 'error');
      return;
    }
    const useOutline = typeof outlineFirst === 'boolean' ? outlineFirst : !!s.outlineFirst;
    const brand = s.brand
      ? { ...s.brand, colors: s.theme || s.brand.colors || [] }
      : (s.theme ? { logoPath: '', font: '', footer: '', colors: s.theme } : null);
    const payload = {
      templateId: s.template.id,
      query,
      materials: s.materials,
      links: s.links || [],
      skill: String(s.skill || '').trim(),
      theme: s.theme || null,
      illustration: !!s.illustration,
      brand
    };
    const r = useOutline ? await window.DeckApi.createOutline(payload) : await window.DeckApi.generate(payload);
    if (!r || !r.ok) {
      view.toast(view._err(r && r.error), 'error');
      return;
    }
    if (r.job) {
      view.state.currentJob = r.job;
      view.state.currentJobId = r.job.id;
      view._upsertJob(r.job);
      view.state.selectedPages = [];
    }
    view.toast(useOutline ? t('deck.msg.outlineStarted') : t('deck.msg.genStarted'), 'success');
    view.renderAll();
  }

  async function regenerate(view, pages, note) {
    const s = view.state;
    const job = s.currentJob;
    if (!job || job.status !== 'done') {
      view.toast(t('deck.err.NOT_DONE'), 'error');
      return;
    }
    if (window.DeckWorkbench.isActive(s.currentJob)) {
      view.toast(t('deck.msg.busy'), 'error');
      return;
    }
    if (!Array.isArray(pages) || !pages.length) {
      const all = (Array.isArray(job.pages) ? job.pages : []).map((p) => Number(p.index)).filter(Boolean);
      if (!all.length) {
        await generate(view, false);
        return;
      }
      pages = all;
    }
    const r = await window.DeckApi.regeneratePages({ baseJobId: job.id, pages, note: String(note || '').trim() });
    if (!r || !r.ok) {
      view.toast(view._err(r && r.error), 'error');
      return;
    }
    if (r.job) {
      view.state.currentJob = r.job;
      view.state.currentJobId = r.job.id;
      view.state.selectedPages = [];
      view.state.regenNote = '';
      view._upsertJob(r.job);
    }
    view.toast(t('deck.msg.regenStarted'), 'success');
    view.renderAll();
  }

  async function openInDoubao(view, id) {
    if (!id) return;
    const r = await window.DeckApi.openInDoubao(id);
    if (!r || !r.ok) {
      view.toast(r && r.error === 'NO_SESSION' ? t('deck.msg.noSession') : view._err(r && r.error), 'error');
      return;
    }
    view.toast(t('deck.msg.openedInDoubao'));
  }

  async function importTemplatePath(view, file) {
    if (!file) return;
    const r = await window.DeckApi.importTemplatePath(file);
    if (!r || !r.ok) {
      view.toast(r && r.error === 'NOT_PPTX' ? t('deck.msg.pastePptxOnly') : view._err(r && r.error), 'error');
      return;
    }
    if (r.job) view._upsertJob(r.job);
    view.toast(t('deck.msg.uploadStarted'), 'success');
    view.screen = 'library';
    view.renderAll();
  }

  window.DeckActions = { generate, regenerate, openInDoubao, importTemplatePath };
})();
