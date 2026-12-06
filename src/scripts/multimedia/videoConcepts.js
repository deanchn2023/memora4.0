/**
 * 步骤 2：方案提案
 *
 * 3 张方案卡（可编辑标题/钩子）、假设提示、换一批与生成小样。
 */
(function () {
  'use strict';

  const LETTERS = ['A', 'B', 'C', 'D'];

  let mainEl = null;
  let project = null;
  let ctx = null;
  let busy = false;
  let saveTimer = null;

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hasText(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function api() {
    return window.VideoApi || null;
  }

  function errorText(res, fallbackKey) {
    const msg = res && res.error && res.error.message;
    if (msg) return String(msg);
    const code = res && res.error && res.error.code;
    if (code) {
      const key = 'video.err.' + code;
      const text = t(key);
      if (text !== key) return text;
    }
    return t(fallbackKey || 'video.err.FAILED');
  }

  function concepts() {
    return project && Array.isArray(project.concepts) ? project.concepts : [];
  }

  function conceptId(item, index) {
    return String((item && item.id) || LETTERS[index] || index + 1);
  }

  function assumptionText(item) {
    if (typeof item === 'string') return item;
    if (!item || typeof item !== 'object') return t('video.concepts.assumptionDefault');
    const label = item.label || item.key || item.title || '';
    const value = item.value || item.text || item.detail || '';
    if (hasText(label) && hasText(value)) return String(label) + '：' + String(value);
    if (hasText(label)) return String(label);
    if (hasText(value)) return String(value);
    return t('video.concepts.assumptionDefault');
  }

  function assumptionsHtml() {
    const list = Array.isArray(project && project.assumptions) ? project.assumptions : [];
    if (!list.length) return '';
    return (
      '<aside class="vc-assumptions">' +
        '<div class="vc-assumptions-title">' + esc(t('video.concepts.assumptions')) + '</div>' +
        '<ul class="vc-assumptions-list">' +
          list.map((item) => '<li>' + esc(assumptionText(item)) + '</li>').join('') +
        '</ul>' +
      '</aside>'
    );
  }

  function cardHtml(item, index) {
    const id = conceptId(item, index);
    const selected = String(project.selectedConceptId || '') === id;
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const shots = Number(item.shots) || 0;
    return (
      '<article class="vc-card' + (selected ? ' selected' : '') + '" data-vc-select="' + esc(id) + '" ' +
        'role="radio" aria-checked="' + (selected ? 'true' : 'false') + '" tabindex="0">' +
        '<div class="vc-card-top">' +
          '<span class="vc-letter">' + esc(LETTERS[index] || id) + '</span>' +
          '<span class="vc-radio" aria-hidden="true"></span>' +
        '</div>' +
        '<label class="vc-label" for="vcTitle' + index + '">' + esc(t('video.concepts.titlePlaceholder')) + '</label>' +
        '<input id="vcTitle' + index + '" class="vs-input vc-title-input" type="text" ' +
          'data-vc-field="title" data-vc-index="' + index + '" value="' + esc(item.title || '') + '" ' +
          'autocomplete="off" spellcheck="false">' +
        '<label class="vc-label" for="vcHook' + index + '">' + esc(t('video.concepts.hook')) + '</label>' +
        '<input id="vcHook' + index + '" class="vs-input vc-hook-input" type="text" ' +
          'data-vc-field="hook" data-vc-index="' + index + '" value="' + esc(item.hook || '') + '" ' +
          'autocomplete="off" spellcheck="false">' +
        (hasText(item.why)
          ? '<div class="vc-why"><span class="vc-why-label">' + esc(t('video.concepts.why')) + '</span>' +
            '<p>' + esc(item.why) + '</p></div>'
          : '') +
        (tags.length
          ? '<div class="vc-tags">' + tags.map((tag) => '<span class="vs-tag">' + esc(tag) + '</span>').join('') + '</div>'
          : '') +
        '<div class="vc-meta">' +
          (shots ? '<span>' + esc(t('video.concepts.shots', { n: shots })) + '</span>' : '') +
          (hasText(item.visual) ? '<span class="vc-visual">' + esc(item.visual) + '</span>' : '') +
        '</div>' +
      '</article>'
    );
  }

  function pageHtml() {
    const items = concepts();
    const selected = String(project.selectedConceptId || '');
    const picked = items.find((item, index) => conceptId(item, index) === selected);
    const body = items.length
      ? '<div class="vc-grid">' + items.map(cardHtml).join('') + '</div>'
      : '<div class="vs-empty">' +
          '<h3>' + esc(t('video.concepts.empty')) + '</h3>' +
          '<p>' + esc(t('video.concepts.emptyHint')) + '</p>' +
        '</div>';
    return (
      '<div class="vc-page vs-step-inner">' +
        '<header class="vs-step-head">' +
          '<span class="vs-eyebrow">' + esc(t('video.step.2')) + '</span>' +
          '<h2 class="vs-step-title">' + esc(t('video.concepts.title')) + '</h2>' +
          '<p class="vs-step-desc">' + esc(t('video.concepts.desc')) + '</p>' +
        '</header>' +
        assumptionsHtml() +
        body +
        '<div class="vs-alert vs-alert-error" data-vc-error hidden></div>' +
        '<footer class="vc-foot">' +
          '<span class="vc-picked" data-vc-picked>' +
            esc(picked ? t('video.concepts.selected', { id: selected }) : t('video.concepts.none')) +
          '</span>' +
          '<span class="vc-foot-spacer"></span>' +
          '<button type="button" class="vs-btn vs-btn-ghost" data-vc-regen' +
            (busy ? ' disabled' : '') + '>' + esc(t('video.concepts.regenerate')) + '</button>' +
          '<button type="button" class="vs-btn vs-btn-primary" data-vc-next' +
            (selected && picked && !busy ? '' : ' disabled') + '>' +
            esc(t('video.concepts.next')) +
          '</button>' +
        '</footer>' +
      '</div>'
    );
  }

  function showError(message) {
    const box = mainEl && mainEl.querySelector('[data-vc-error]');
    if (!box) return;
    box.textContent = message || '';
    box.hidden = !message;
  }

  function setBusyButton(btn, text) {
    if (!btn) return function () {};
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = text;
    return function () {
      btn.disabled = false;
      btn.textContent = label;
    };
  }

  /** 纯函数：选中存在的方案（供 UI 与冒烟测试复用） */
  function selectConcept(targetProject, id) {
    if (!targetProject || !id) return targetProject;
    const items = Array.isArray(targetProject.concepts) ? targetProject.concepts : [];
    const exists = items.some((item, index) => conceptId(item, index) === String(id));
    if (!exists) return targetProject;
    targetProject.selectedConceptId = String(id);
    return targetProject;
  }

  function markSelected(id) {
    if (!mainEl) return;
    mainEl.querySelectorAll('[data-vc-select]').forEach((card) => {
      const active = card.getAttribute('data-vc-select') === String(id);
      card.classList.toggle('selected', active);
      card.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    const picked = mainEl.querySelector('[data-vc-picked]');
    if (picked) picked.textContent = t('video.concepts.selected', { id });
    const next = mainEl.querySelector('[data-vc-next]');
    if (next) next.disabled = false;
  }

  async function select(id) {
    if (!project || busy) return;
    selectConcept(project, id);
    markSelected(project.selectedConceptId);
    await ctx.save({ selectedConceptId: project.selectedConceptId }, { immediate: true });
  }

  function scheduleSaveConcepts() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (ctx && project) ctx.save({ concepts: project.concepts });
    }, 500);
  }

  function onField(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vc-field')) return;
    const index = Number(input.getAttribute('data-vc-index'));
    const field = input.getAttribute('data-vc-field');
    const item = concepts()[index];
    if (!item || (field !== 'title' && field !== 'hook')) return;
    item[field] = String(input.value || '');
    scheduleSaveConcepts();
  }

  async function onFieldBlur(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vc-field')) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (ctx && project) await ctx.save({ concepts: project.concepts }, { immediate: true });
  }

  async function regenerate(btn) {
    if (busy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.generateConcepts !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    if (!window.confirm(t('video.concepts.regenerateConfirm'))) return;
    busy = true;
    showError('');
    const restore = setBusyButton(btn, t('video.concepts.generating'));
    ctx.setBusy(true);
    try {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      await ctx.save({ concepts: project.concepts }, { immediate: true });
      const res = await apiRef.generateConcepts(project.id);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.concepts.error'));
        return;
      }
      if (window.VideoStudio && typeof window.VideoStudio.applyProject === 'function') {
        window.VideoStudio.applyProject(res);
      }
    } finally {
      busy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  async function next(btn) {
    if (busy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.generateSample !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    if (!project.selectedConceptId) {
      ctx.toast(t('video.concepts.none'), 'error');
      return;
    }
    busy = true;
    showError('');
    const restore = setBusyButton(btn, t('video.concepts.generatingSample'));
    ctx.setBusy(true);
    try {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await ctx.save({ concepts: project.concepts }, { immediate: true });
      const res = await apiRef.generateSample(project.id, project.selectedConceptId);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.concepts.error'));
        return;
      }
      if (window.VideoStudio && typeof window.VideoStudio.applyProject === 'function') {
        window.VideoStudio.applyProject(res);
      }
      await ctx.goStep(3);
    } finally {
      busy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  function bind() {
    if (!mainEl || mainEl.dataset.vcBound === '1') return;
    mainEl.dataset.vcBound = '1';
    mainEl.addEventListener('click', (e) => {
      const target = e.target;
      // 输入框/标签内的点击不触发卡片选中；按钮必须继续向下分发，否则底部操作会失效
      if (target && target.closest && target.closest('input,textarea,label')) return;
      const card = target && target.closest ? target.closest('[data-vc-select]') : null;
      if (card) {
        select(card.getAttribute('data-vc-select'));
        return;
      }
      const regen = target.closest && target.closest('[data-vc-regen]');
      if (regen) {
        regenerate(regen);
        return;
      }
      const go = target.closest && target.closest('[data-vc-next]');
      if (go && !go.disabled) next(go);
    });
    mainEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target && e.target.closest ? e.target.closest('[data-vc-select]') : null;
      if (!card || e.target !== card) return;
      e.preventDefault();
      select(card.getAttribute('data-vc-select'));
    });
    mainEl.addEventListener('input', onField);
    mainEl.addEventListener('focusout', onFieldBlur);
  }

  function render(main, currentProject, context) {
    mainEl = main;
    project = currentProject;
    ctx = context;
    if (!mainEl || !project || !ctx) return;
    mainEl.innerHTML = pageHtml();
    bind();
  }

  window.VideoConcepts = { render, selectConcept };
})();
