/**
 * 步骤 1：需求访谈
 *
 * 需求描述 / 素材与参考 / 5 个访谈问题；答案值与跳过项写入 project.intake。
 * 标签只记录选择；用户点击「AI 优化」时基于已有需求与全部标签合并，点击「下一步」后调用 generateConcepts。
 */
(function () {
  'use strict';

  /* 选项值固定存中文原文，展示文案走 i18n key */
  const QUESTIONS = [
    { key: 'purpose', options: [
      ['产品介绍', 'video.intake.o.purpose.1'], ['技术解读', 'video.intake.o.purpose.2'],
      ['快速上手', 'video.intake.o.purpose.3'], ['趋势洞察', 'video.intake.o.purpose.4'],
      ['案例复盘', 'video.intake.o.purpose.5']
    ] },
    { key: 'audience', options: [
      ['普通用户', 'video.intake.o.audience.1'], ['行业客户', 'video.intake.o.audience.2'],
      ['团队内部', 'video.intake.o.audience.3'], ['管理层', 'video.intake.o.audience.4']
    ] },
    { key: 'platform', options: [
      ['内部培训 · 60 秒', 'video.intake.o.platform.1'], ['视频号 · 90 秒', 'video.intake.o.platform.2'],
      ['B 站 · 3 分钟', 'video.intake.o.platform.3'], ['官网 · 45 秒', 'video.intake.o.platform.4']
    ] },
    { key: 'style', options: [
      ['实拍素材', 'video.intake.o.style.1'], ['动态图解', 'video.intake.o.style.2'],
      ['手绘白板', 'video.intake.o.style.3'], ['科技感', 'video.intake.o.style.4']
    ] },
    { key: 'takeaway', options: [
      ['一句话讲清核心价值', 'video.intake.o.takeaway.1'],
      ['用一个真实场景让人记住', 'video.intake.o.takeaway.2'],
      ['用对比突出差异', 'video.intake.o.takeaway.3']
    ] }
  ];

  const VIM = window.VideoIntakeMaterials;
  const VIV = window.VideoIntakeVoice;
  let mainEl = null;
  let project = null;
  let ctx = null;
  let nextBusy = false;
  let saveTimer = null;
  let genBusy = false;
  let globalPasteBound = false;

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function hasText(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function api() { return window.VideoApi || null; }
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

  function answers() {
    return (project && project.intake && project.intake.answers) || {};
  }

  function intakeData() {
    return (project && project.intake) || {};
  }

  /** 已选中的预设标签；缺失项从 answers 反推（兼容旧项目与自动填充） */
  function selectedOptions() {
    const data = intakeData();
    const stored = data.selectedOptions && typeof data.selectedOptions === 'object' && !Array.isArray(data.selectedOptions)
      ? data.selectedOptions : {};
    const map = data.answers || {};
    const out = {};
    QUESTIONS.forEach((q) => {
      if (hasText(stored[q.key])) { out[q.key] = String(stored[q.key]); return; }
      const value = String(map[q.key] || '');
      if (q.options.some((o) => o[0] === value)) out[q.key] = value;
    });
    return out;
  }

  /** 标签下方手写内容；缺失项从 answers 反推（兼容旧项目与自动填充） */
  function freeTextValues() {
    const data = intakeData();
    const stored = data.freeText && typeof data.freeText === 'object' && !Array.isArray(data.freeText)
      ? data.freeText : {};
    const map = data.answers || {};
    const out = {};
    QUESTIONS.forEach((q) => {
      if (Object.prototype.hasOwnProperty.call(stored, q.key)) {
        const text = String(stored[q.key] == null ? '' : stored[q.key]).trim();
        if (text) out[q.key] = text;
        return;
      }
      const value = String(map[q.key] || '');
      if (value && !q.options.some((o) => o[0] === value)) out[q.key] = value;
    });
    return out;
  }

  function composeAnswers(selected, free) {
    const out = {};
    QUESTIONS.forEach((q) => {
      const parts = [selected[q.key], free[q.key]]
        .map((item) => String(item == null ? '' : item).trim())
        .filter(Boolean);
      if (parts.length) out[q.key] = parts.join('；').slice(0, 500);
    });
    return out;
  }

  /** 统一持久化：answers 供下游 LLM 使用，selectedOptions/freeText 保留界面选择状态 */
  function persistIntake(selected, free) {
    if (!project) return;
    const current = intakeData();
    const skipped = (Array.isArray(current.skipped) ? current.skipped : [])
      .filter((item) => hasText(selected[item]) || hasText(free[item]));
    project.intake = Object.assign({}, current, {
      answers: composeAnswers(selected, free),
      selectedOptions: selected,
      freeText: free,
      skipped
    });
    scheduleSave();
    updateCounter();
  }

  function source() {
    return (project && project.source) || {};
  }

  function setButtonBusy(btn, text) {
    if (!btn) return function () {};
    const label = btn.textContent;
    btn.disabled = true;
    btn.classList.add('is-loading');
    btn.textContent = text;
    return function () {
      btn.disabled = false;
      btn.classList.remove('is-loading');
      btn.textContent = label;
    };
  }

  function questionHtml(q, index) {
    const selected = selectedOptions()[q.key] || '';
    const freeValue = String(freeTextValues()[q.key] || '');
    const chips = q.options.map((o) => (
      '<button type="button" class="vi-chip' + (selected === o[0] ? ' selected' : '') + '" ' +
        'data-vi-option="' + esc(q.key) + '" data-vi-value="' + esc(o[0]) + '">' + esc(t(o[1])) +
      '</button>'
    )).join('');
    return (
      '<article class="vi-q" data-vi-q="' + esc(q.key) + '">' +
        '<div class="vi-q-head"><span class="vi-q-kicker">' +
          esc(t('video.intake.q.' + q.key + '.kicker')) + '</span>' +
          '<span class="vi-q-index">' + String(index + 1).padStart(2, '0') + ' / 05</span></div>' +
        '<h4 class="vi-q-title">' + esc(t('video.intake.q.' + q.key + '.title')) + '</h4>' +
        '<p class="vi-q-hint">' + esc(t('video.intake.q.' + q.key + '.hint')) + '</p>' +
        '<div class="vi-chips">' + chips + '</div>' +
        '<input class="vs-input vi-free" type="text" data-vi-free="' + esc(q.key) + '" ' +
          'autocomplete="off" spellcheck="false" value="' + esc(freeValue) + '" ' +
          'placeholder="' + esc(t('video.intake.freePlaceholder')) + '">' +
      '</article>'
    );
  }

  function pageHtml() {
    const answered = QUESTIONS.filter((q) => hasText(answers()[q.key])).length;
    return (
      '<div class="vi-page vs-step-inner">' +
        '<header class="vs-step-head">' +
          '<span class="vs-eyebrow">' + esc(t('video.step.1')) + '</span>' +
          '<h2 class="vs-step-title">' + esc(t('video.intake.title')) + '</h2>' +
          '<p class="vs-step-desc">' + esc(t('video.intake.desc')) + '</p>' +
        '</header>' +
        (VIM ? VIM.pageHtml(project) : '') +
        '<p class="vs-note vs-note-info">' + esc(t('video.intake.skipHint')) + '</p>' +
        '<p class="vs-note vs-note-info">' + esc(t('video.intake.llmHint')) + '</p>' +
        '<section class="vs-panel">' +
          '<div class="vs-panel-head"><h3>' + esc(t('video.intake.questionsTitle')) + '</h3>' +
            '<span class="vs-counter" data-vi-counter>' +
            esc(t('video.intake.answered', { n: answered, total: QUESTIONS.length })) +
            '</span></div>' +
          '<div class="vi-questions">' + QUESTIONS.map(questionHtml).join('') + '</div></section>' +
        '<section class="vs-panel">' +
          '<div class="vs-panel-head"><h3>' + esc(t('video.intake.pasteTitle')) + '</h3>' +
            '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vi-optimize>' +
              esc(t('video.intake.optimize')) + '</button></div>' +
          '<div class="vi-paste-wrap">' +
            '<textarea class="vs-textarea vi-paste" data-vi-paste rows="5" spellcheck="false" placeholder="' +
              esc(t('video.intake.pastePlaceholder')) + '">' + esc(source().pastedText || '') + '</textarea>' +
            (VIV ? VIV.buttonHtml() : '') +
          '</div>' +
          '<p class="vs-footnote">' + esc(t('video.intake.pasteHint')) + '</p>' +
          '<p class="vs-footnote vi-gen-status" data-vi-gen-status hidden></p></section>' +
        '<div class="vs-alert vs-alert-error" data-vi-error hidden></div>' +
        '<footer class="vs-step-foot">' +
          '<button type="button" class="vs-btn vs-btn-primary" data-vi-next>' +
            esc(t('video.intake.next')) + '</button>' +
          '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vi-retry hidden>' +
            esc(t('video.btn.retry')) + '</button>' +
        '</footer>' +
      '</div>'
    );
  }

  function updateCounter() {
    const el = mainEl && mainEl.querySelector('[data-vi-counter]');
    if (!el) return;
    const answered = QUESTIONS.filter((q) => hasText(answers()[q.key])).length;
    el.textContent = t('video.intake.answered', { n: answered, total: QUESTIONS.length });
  }

  function showError(message) {
    const box = mainEl && mainEl.querySelector('[data-vi-error]');
    const retry = mainEl && mainEl.querySelector('[data-vi-retry]');
    if (box) { box.textContent = message || ''; box.hidden = !message; }
    if (retry) retry.hidden = !message;
  }

  function scheduleSave(delay) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (ctx && project) ctx.save({ intake: project.intake });
    }, delay || 500);
  }

  function applySelected(key, value) {
    const selected = selectedOptions();
    const free = freeTextValues();
    if (hasText(value)) selected[key] = value;
    else delete selected[key];
    persistIntake(selected, free);
  }

  function applyFree(key, value) {
    const selected = selectedOptions();
    const free = freeTextValues();
    if (hasText(value)) free[key] = String(value).trim().slice(0, 500);
    else delete free[key];
    persistIntake(selected, free);
  }

  function markQuestion(key, value) {
    const q = mainEl && mainEl.querySelector('[data-vi-q="' + key + '"]');
    if (!q) return;
    q.querySelectorAll('[data-vi-option]').forEach((chip) => {
      chip.classList.toggle('selected', chip.getAttribute('data-vi-value') === value);
    });
  }

  function setGenStatus(text, isError) {
    const el = mainEl && mainEl.querySelector('[data-vi-gen-status]');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.toggle('is-error', !!isError);
  }

  function hasMergeContent(tags, description) {
    return hasText(description)
      || Object.keys(tags || {}).length > 0
      || Object.keys(answers()).some((key) => hasText(answers()[key]));
  }

  /** 用户主动触发：基于当前正文、全部标签与访谈答案合并优化；标签点击本身不调用 */
  async function optimizeRequirement(btn) {
    if (genBusy || !project || !api()) return;
    const tags = Object.assign({}, selectedOptions());
    const id = project.id;
    const ta = mainEl && mainEl.querySelector('[data-vi-paste]');
    const description = ta ? String(ta.value || '') : String(source().pastedText || '');
    if (!hasMergeContent(tags, description)) {
      setGenStatus(t('video.intake.nothingToMerge'), false);
      return;
    }
    genBusy = true;
    const restore = setButtonBusy(btn, t('video.intake.optimizingBtn'));
    setGenStatus(t('video.intake.optimizing'), false);
    try {
      const res = await api().generateRequirement(id, {
        action: 'optimize',
        tags,
        answers: Object.assign({}, answers()),
        description
      });
      if (!res || res.ok === false) {
        setGenStatus(errorText(res, 'video.intake.generateFailed'), true);
        return;
      }
      if (!project || project.id !== id) return;
      const text = String(res.text || '');
      const src = Object.assign({}, project.source || {}, { pastedText: text });
      project.source = src;
      const taNow = mainEl && mainEl.querySelector('[data-vi-paste]');
      if (taNow) taNow.value = text;
      if (ctx) await ctx.save({ source: src });
      const conflicts = Array.isArray(res.conflicts) ? res.conflicts.filter(Boolean) : [];
      if (conflicts.length) {
        setGenStatus(t('video.intake.optimizedConflicts', { items: conflicts.join('；') }), false);
      } else {
        setGenStatus(t('video.intake.optimized'), false);
      }
      if (ctx && ctx.toast) ctx.toast(t('video.intake.optimized'), 'success');
    } catch (_) {
      setGenStatus(t('video.intake.generateFailed'), true);
    } finally {
      genBusy = false;
      restore();
    }
  }

  function onChip(e) {
    const chip = e.target && e.target.closest ? e.target.closest('[data-vi-option]') : null;
    if (!chip) return;
    const key = chip.getAttribute('data-vi-option');
    const value = chip.getAttribute('data-vi-value');
    if (!key) return;
    const next = String(selectedOptions()[key] || '') === value ? '' : value;
    applySelected(key, next);
    markQuestion(key, next);
  }

  function onFree(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vi-free')) return;
    const key = input.getAttribute('data-vi-free');
    applyFree(key, String(input.value || ''));
    markQuestion(key, selectedOptions()[key] || '');
    scheduleSave(600);
  }

  function onPaste(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vi-paste') || !project) return;
    const src = Object.assign({}, project.source || {});
    src.pastedText = String(input.value || '');
    if (!src.type) src.type = 'manual';
    project.source = src;
    scheduleSave(600);
  }

  function repaint() {
    if (!mainEl || !project) return;
    mainEl.innerHTML = pageHtml();
    updateCounter();
  }

  function materialDeps() {
    return {
      getProject: () => project,
      t,
      esc,
      api,
      errorText,
      repaint,
      saveSource: async (source, opts) => {
        project.source = source;
        return ctx.save({ source }, opts);
      },
      applyProject: (next) => {
        if (!next) return;
        project = next;
        if (window.VideoStudio && typeof window.VideoStudio.applyProject === 'function') {
          window.VideoStudio.applyProject({ project: next });
        } else if (window.VideoStore) {
          window.VideoStore.current = next;
        }
      },
      setBusy: (value) => ctx.setBusy(!!value),
      toast: (message, type) => ctx.toast(message, type)
    };
  }

  async function generate(btn) {
    if (nextBusy) return;
    const apiRef = api();
    if (!apiRef || typeof apiRef.generateConcepts !== 'function') {
      showError(t('video.err.NO_API'));
      return;
    }
    const map = answers();
    const src = source();
    const hasMaterials = (Array.isArray(src.materials) && src.materials.length > 0)
      || (Array.isArray(src.links) && src.links.length > 0)
      || (Array.isArray(src.files) && src.files.length > 0);
    if ((!hasText(map.purpose) || !hasText(map.audience)) && !hasText(src.pastedText) && !hasMaterials) {
      ctx.toast(t('video.intake.needRequired'), 'error');
      return;
    }
    nextBusy = true;
    showError('');
    const restore = setButtonBusy(btn, t('video.intake.conceptsBusy'));
    ctx.setBusy(true);
    try {
      const skipped = QUESTIONS.filter((q) => !hasText(map[q.key])).map((q) => q.key);
      if (!project.intake) project.intake = { answers: {}, skipped: [] };
      project.intake = Object.assign({}, project.intake, { answers: map, skipped });
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const saveRes = await ctx.save({ intake: project.intake }, { immediate: true });
      if (saveRes && saveRes.ok === false) {
        showError(errorText(saveRes, 'video.intake.error'));
        return;
      }
      if (VIM && typeof VIM.parseDeferred === 'function') { await VIM.parseDeferred(); ctx.setBusy(true); }
      const res = await apiRef.generateConcepts(project.id);
      if (!res || !res.ok) {
        showError(errorText(res, 'video.intake.error'));
        return;
      }
      if (window.VideoStudio && typeof window.VideoStudio.applyProject === 'function') {
        window.VideoStudio.applyProject(res);
      } else if (window.VideoStore) {
        window.VideoStore.current = res.project || project;
      }
      await ctx.goStep(2);
    } finally {
      nextBusy = false;
      ctx.setBusy(false);
      restore();
    }
  }

  /** 视频需求页可见时，允许焦点不在素材区也直接粘贴文件 */
  function bindGlobalPaste() {
    if (globalPasteBound) return;
    globalPasteBound = true;
    document.addEventListener('paste', (e) => {
      if (e.defaultPrevented || !mainEl || !mainEl.isConnected || mainEl.offsetParent === null) return;
      if (!mainEl.querySelector('[data-vim-panel]')) return;
      if (e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      const files = Array.from((e.clipboardData && e.clipboardData.files) || [])
        .map((file) => file && file.path).filter(Boolean);
      if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      VIM.addPaths(files);
    });
  }

  function bind() {
    if (!mainEl || mainEl.dataset.viBound === '1') return;
    mainEl.dataset.viBound = '1';
    mainEl.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      const optimize = target.closest('[data-vi-optimize]');
      if (optimize) { optimizeRequirement(optimize); return; }
      const next = target.closest('[data-vi-next],[data-vi-retry]');
      if (next) generate(next);
    });
    mainEl.addEventListener('click', onChip);
    if (VIM && typeof VIM.bind === 'function') { VIM.bind(mainEl, materialDeps()); bindGlobalPaste(); }
    if (VIV && typeof VIV.bind === 'function') VIV.bind(mainEl, { toast: (msg, type) => ctx && ctx.toast(msg, type) });
    mainEl.addEventListener('input', (e) => {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-vi-paste')) onPaste(e);
      else onFree(e);
    });
    mainEl.addEventListener('change', onPaste);
  }

  function render(main, currentProject, context) {
    mainEl = main;
    project = currentProject;
    ctx = context;
    if (!mainEl || !project || !ctx) return;
    mainEl.innerHTML = pageHtml();
    bind();
  }

  window.VideoIntake = { render };
  function importMaterials() {
    if (!mainEl || !mainEl.isConnected || !mainEl.querySelector('.vi-page')) return;
    const current = window.VideoStore && window.VideoStore.current;
    if (!current || Number(current.step) !== 1) return;
    if (VIM && typeof VIM.pick === 'function') VIM.pick();
  }
  window.addEventListener('video:import-materials', importMaterials);
  window.addEventListener('video:import-code', importMaterials);
})();
