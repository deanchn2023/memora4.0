/**
 * 第 1 步素材面板：文档 / 图片 / 视频 / 音频 / 网页与飞书链接
 *
 * 只负责面板渲染与交互；项目保存、错误文案、重绘由 videoIntake 注入。
 */
(function () {
  'use strict';

  const COMPLEX_EXT = /\.(pdf|doc|docx|ppt|pptx|xls|xlsx|key|pages|numbers)$/i;
  const VIA = window.VideoIntakeActions;
  let root = null;
  let deps = null;
  let working = false;
  let parsing = false;
  let saveTimer = null;

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sourceOf(project) {
    return project && project.source && typeof project.source === 'object' ? project.source : {};
  }

  function materialsOf(project) {
    const list = sourceOf(project).materials;
    return Array.isArray(list) ? list : [];
  }

  function linksOf(project) {
    const list = sourceOf(project).links;
    return Array.isArray(list) ? list : [];
  }

  function isComplex(item) {
    return COMPLEX_EXT.test(String((item && item.name) || (item && item.path) || ''));
  }

  function needsParse(item) {
    if (!item) return false;
    const worker = isComplex(item) || ['image', 'video', 'audio'].includes(item.kind);
    return (worker || item.kind === 'document') && item.status !== 'parsed';
  }

  function hasPending(project) {
    return linksOf(project).some((item) => item && item.url && item.status !== 'parsed')
      || materialsOf(project).some(needsParse);
  }

  function needsWorker(project) {
    return linksOf(project).some((item) => item && item.url && item.status !== 'parsed')
      || materialsOf(project).some((item) => item && item.status !== 'parsed'
        && (isComplex(item) || ['image', 'video', 'audio'].includes(item.kind)));
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function kindLabel(kind) {
    return t('video.materials.kind.' + (kind || 'document'));
  }

  function statusText(item) {
    if (parsing && item.status !== 'parsed') return t('video.materials.status.parsing');
    if (item.status === 'parsed') return t('video.materials.status.parsed');
    if (item.status === 'attached') return t('video.materials.status.attached');
    if (item.status === 'failed') return t('video.materials.status.failed');
    return t('video.materials.status.pending');
  }

  function linkTitle(link) {
    if (link.title) return link.title;
    try { return new URL(link.url).hostname; } catch (_) { return link.url; }
  }

  function materialRows(project) {
    return materialsOf(project).map((item) => (
      '<li class="vim-file" data-vim-file="' + esc(item.id) + '">' +
        '<span class="vim-file-kind">' + esc(kindLabel(item.kind)) + '</span>' +
        '<div class="vim-file-main"><div class="vim-file-name">' + esc(item.name || '') + '</div>' +
          '<div class="vim-file-meta">' + esc(fmtSize(item.size)) + ' · ' + esc(statusText(item)) + '</div>' +
          '<input class="vs-input vim-note" type="text" data-vim-note="' + esc(item.id) + '" ' +
            'value="' + esc(item.note || '') + '" autocomplete="off" ' +
            'placeholder="' + esc(t('video.materials.notePlaceholder')) + '"></div>' +
        '<button type="button" class="vs-icon-btn danger" data-vim-remove-material="' + esc(item.id) + '">' +
          esc(t('video.materials.remove')) + '</button>' +
      '</li>'
    )).join('');
  }

  function linkRows(project) {
    return linksOf(project).map((link) => (
      '<li class="vim-link" data-vim-link="' + esc(link.id) + '">' +
        '<span class="vim-link-kind">' + esc(t(link.kind === 'feishu' ? 'video.materials.kind.feishu' : 'video.materials.kind.web')) + '</span>' +
        '<span class="vim-link-title" title="' + esc(link.url) + '">' + esc(linkTitle(link)) + '</span>' +
        '<span class="vim-link-status">' + esc(statusText(link)) + '</span>' +
        '<button type="button" class="vs-icon-btn danger" data-vim-remove-link="' + esc(link.id) + '">' +
          esc(t('video.materials.remove')) + '</button>' +
      '</li>'
    )).join('');
  }

  function pageHtml(project) {
    const materials = materialsOf(project);
    const links = linksOf(project);
    const pending = hasPending(project);
    const attached = VIA ? VIA.hasDeferred(project) : false;
    const worker = needsWorker(project);
    const failed = materials.filter((item) => item.status === 'failed').length
      + links.filter((item) => item.status === 'failed').length;
    return (
      '<section class="vs-panel vim-panel" data-vim-panel>' +
        '<div class="vs-panel-head"><h3>' + esc(t('video.materials.title')) + '</h3>' +
          '<span class="vs-counter">' +
            esc(t('video.materials.count', { files: materials.length, links: links.length })) +
          '</span></div>' +
        '<div class="vim-drop" data-vim-drop>' +
          '<p class="vim-drop-title">' + esc(t('video.materials.dropHint')) + '</p>' +
          '<button type="button" class="vs-btn vs-btn-sm" data-vim-pick' + (working ? ' disabled' : '') + '>' +
            esc(t(working ? 'video.materials.importing' : 'video.materials.upload')) + '</button>' +
          '<p class="vs-footnote">' + esc(t('video.materials.support')) + '</p>' +
        '</div>' +
        '<div class="vim-link-add">' +
          '<input class="vs-input" type="text" data-vim-link-input autocomplete="off" spellcheck="false" ' +
            'placeholder="' + esc(t('video.materials.linkPlaceholder')) + '">' +
          '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vim-add-link' +
            (working ? ' disabled' : '') + '>' + esc(t('video.materials.addLink')) + '</button>' +
        '</div>' +
        (materials.length ? '<ul class="vim-files">' + materialRows(project) + '</ul>' : '') +
        (links.length ? '<ul class="vim-links">' + linkRows(project) + '</ul>' : '') +
        (window.VideoMaterialsDigest ? window.VideoMaterialsDigest.html(project, { t, esc }) : '') +
        '<div class="vim-actions">' +
          (pending
            ? '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vim-attach' +
              (working ? ' disabled' : '') + '>' + esc(t('video.materials.attach')) + '</button>'
            : '') +
          ((pending || attached)
            ? '<button type="button" class="vs-btn vs-btn-primary vs-btn-sm" data-vim-parse' +
              (working ? ' disabled' : '') + '>' +
              esc(t(parsing ? 'video.materials.parsing' : 'video.materials.parse')) + '</button>' +
              '<p class="vs-footnote vim-parse-note">' + esc(t(parsing
                ? (worker ? 'video.materials.parsingWorker' : 'video.materials.parsingLocal')
                : (attached ? 'video.materials.attachedHint' : 'video.materials.actionNote'))) + '</p>'
            : '') +
          (failed ? '<span class="vim-warn">' + esc(t('video.materials.failed', { n: failed })) + '</span>' : '') +
        '</div>' +
      '</section>'
    );
  }

  function mergeFiles(project, files) {
    const source = Object.assign({}, sourceOf(project));
    const list = materialsOf(project).map((item) => Object.assign({}, item));
    const seen = new Set(list.map((item) => item.path));
    (Array.isArray(files) ? files : []).forEach((file) => {
      if (!file || !file.path || seen.has(file.path)) return;
      seen.add(file.path);
      list.push(file);
    });
    source.type = 'materials';
    source.materials = list;
    if (!Array.isArray(source.links)) source.links = [];
    return source;
  }

  function mergeLinks(project, text) {
    const source = Object.assign({}, sourceOf(project));
    const list = linksOf(project).map((item) => Object.assign({}, item));
    const seen = new Set(list.map((item) => String(item.url || '').replace(/#.*$/, '').replace(/\/+$/, '')));
    const parts = String(text || '').split(/[\s,，;；]+/).filter(Boolean);
    let added = 0;
    for (const part of parts) {
      if (!/^https?:\/\//i.test(part)) continue;
      const key = part.replace(/#.*$/, '').replace(/\/+$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      let kind = 'web';
      try {
        const host = new URL(part).hostname;
        if (/(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/i.test(host)) kind = 'feishu';
      } catch (_) { continue; }
      list.push({
        id: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'link-' + Date.now() + '-' + list.length,
        url: part,
        kind,
        title: '',
        status: 'pending',
        digest: '',
        error: ''
      });
      added += 1;
      if (list.length >= 10) break;
    }
    source.type = 'materials';
    source.links = list;
    if (!Array.isArray(source.materials)) source.materials = [];
    return { source, added };
  }

  async function save(source) {
    const res = await deps.saveSource(source, { immediate: true });
    if (res && res.ok === false) {
      deps.toast(deps.errorText(res, 'video.materials.saveFailed'), 'error');
      return false;
    }
    return true;
  }

  async function addFiles(files) {
    if (working || !files.length) return;
    const project = deps.getProject();
    if (!project) return;
    working = true;
    deps.setBusy(true);
    deps.repaint();
    try {
      await save(mergeFiles(project, files));
      deps.toast(t('video.materials.added', { n: files.length }), 'success');
    } finally {
      working = false;
      deps.setBusy(false);
      deps.repaint();
    }
  }

  async function pickFiles() {
    if (working) return;
    const api = deps.api();
    if (!api || typeof api.pickMaterials !== 'function') {
      deps.toast(t('video.err.NO_API'), 'error');
      return;
    }
    const project = deps.getProject();
    if (!project) return;
    working = true;
    deps.setBusy(true);
    deps.repaint();
    try {
      const res = await api.pickMaterials(project.id);
      if (!res || !res.ok) {
        deps.toast(deps.errorText(res, 'video.materials.addFailed'), 'error');
        return;
      }
      if (res.canceled || !Array.isArray(res.files) || !res.files.length) return;
      await save(mergeFiles(project, res.files));
      deps.toast(t('video.materials.added', { n: res.files.length }), 'success');
    } catch (_) {
      deps.toast(t('video.materials.addFailed'), 'error');
    } finally {
      working = false;
      deps.setBusy(false);
      deps.repaint();
    }
  }

  async function addPaths(paths) {
    if (working || !Array.isArray(paths) || !paths.length) return;
    const api = deps.api();
    if (!api || typeof api.addMaterialPaths !== 'function') {
      deps.toast(t('video.err.NO_API'), 'error');
      return;
    }
    const project = deps.getProject();
    if (!project) return;
    working = true;
    deps.setBusy(true);
    deps.repaint();
    try {
      const res = await api.addMaterialPaths(project.id, paths);
      if (!res || !res.ok) {
        deps.toast(deps.errorText(res, 'video.materials.addFailed'), 'error');
        return;
      }
      if (!Array.isArray(res.files) || !res.files.length) return;
      await save(mergeFiles(project, res.files));
      deps.toast(t('video.materials.added', { n: res.files.length }), 'success');
    } catch (_) {
      deps.toast(t('video.materials.addFailed'), 'error');
    } finally {
      working = false;
      deps.setBusy(false);
      deps.repaint();
    }
  }

  async function addLinks(text) {
    if (working) return;
    const project = deps.getProject();
    if (!project) return;
    const merged = mergeLinks(project, text);
    if (!merged.added) {
      deps.toast(t('video.materials.linkInvalid'), 'error');
      return;
    }
    working = true;
    deps.setBusy(true);
    try {
      const ok = await save(merged.source);
      if (ok) deps.toast(t('video.materials.added', { n: merged.added }), 'success');
    } finally {
      working = false;
      deps.setBusy(false);
      deps.repaint();
    }
  }

  async function removeItem(attr, id) {
    if (working) return;
    const project = deps.getProject();
    if (!project) return;
    const source = Object.assign({}, sourceOf(project));
    if (attr === 'material') {
      source.materials = materialsOf(project).filter((item) => String(item.id) !== String(id));
    } else {
      source.links = linksOf(project).filter((item) => String(item.id) !== String(id));
    }
    working = true;
    try {
      await save(source);
    } finally {
      working = false;
      deps.repaint();
    }
  }

  function answersSignature(project) { return JSON.stringify((project && project.intake && project.intake.answers) || {}); }

  function parseNow() {
    if (working) return Promise.resolve({ ok: false, skipped: true });
    const api = deps.api();
    const project = deps.getProject();
    if (!project) return Promise.resolve({ ok: false, skipped: true });
    if (!api || typeof api.parseMaterials !== 'function') {
      deps.toast(t('video.err.NO_API'), 'error');
      return Promise.resolve({ ok: false, skipped: true });
    }
    if (!hasPending(project) && !(VIA && VIA.hasDeferred(project))) return Promise.resolve({ ok: true, skipped: true });
    const before = answersSignature(project);
    working = true;
    parsing = true;
    deps.setBusy(true);
    deps.repaint();
    const run = async () => {
      try {
        // 用户在补充说明后立即点解析时，先落盘，避免后端读到旧备注
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await save(sourceOf(deps.getProject())); }
        const res = await api.parseMaterials(project.id);
        if (!res || !res.ok) {
          deps.toast(deps.errorText(res, 'video.materials.parseFailed'), 'error');
          return { ok: false };
        }
        deps.applyProject(res.project);
        const warnings = Array.isArray(res.warnings) ? res.warnings.filter(Boolean) : [];
        const filled = before !== answersSignature(res.project);
        const digest = (res.project && res.project.source && res.project.source.digest) || {};
        const provider = digest.provider ? t('video.materials.provider.' + digest.provider) : '';
        if (warnings.length) deps.toast(warnings[0], 'warn');
        else deps.toast(t(filled ? 'video.materials.autoFilled' : 'video.materials.parsedToast', { provider }), 'success');
        return { ok: true, warnings };
      } catch (_) {
        deps.toast(t('video.materials.parseFailed'), 'error');
        return { ok: false };
      } finally {
        working = false;
        parsing = false;
        deps.setBusy(false);
        deps.repaint();
      }
    };
    return run();
  }

  function parseDeferred() {
    const project = deps.getProject();
    if (!project || !VIA || !VIA.hasDeferred(project)) return Promise.resolve({ ok: true, skipped: true });
    return parseNow();
  }

  function onClick(e) {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return false;
    if (target.closest('[data-vim-pick]')) { pickFiles(); return true; }
    if (target.closest('[data-vim-parse]')) { parseNow(); return true; }
    const linkBtn = target.closest('[data-vim-add-link]');
    if (linkBtn) {
      const input = root && root.querySelector('[data-vim-link-input]');
      addLinks(input ? input.value : '');
      if (input) input.value = '';
      return true;
    }
    const rmMaterial = target.closest('[data-vim-remove-material]');
    if (rmMaterial) {
      removeItem('material', rmMaterial.getAttribute('data-vim-remove-material'));
      return true;
    }
    const rmLink = target.closest('[data-vim-remove-link]');
    if (rmLink) {
      removeItem('link', rmLink.getAttribute('data-vim-remove-link'));
      return true;
    }
    return false;
  }
  function onInput(e) {
    const input = e.target;
    if (!input || !input.hasAttribute || !input.hasAttribute('data-vim-note')) return false;
    const project = deps.getProject();
    if (!project) return true;
    const id = input.getAttribute('data-vim-note');
    const list = materialsOf(project).map((item) => (
      String(item.id) === String(id) ? Object.assign({}, item, { note: String(input.value || '') }) : item
    ));
    const source = Object.assign({}, sourceOf(project), { materials: list });
    project.source = source;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      save(source);
    }, 600);
    return true;
  }
  function onKeyDown(e) {
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-vim-link-input')) {
      if (e.isComposing || e.keyCode === 229) return false;
      if (e.key === 'Enter') {
        e.preventDefault();
        addLinks(e.target.value);
        e.target.value = '';
        return true;
      }
    }
    return false;
  }

  function onDragOver(e) {
    if (!e.target || !e.target.closest || !e.target.closest('[data-vim-panel]')) return false;
    e.preventDefault();
    return true;
  }

  function onDrop(e) {
    if (!e.target || !e.target.closest || !e.target.closest('[data-vim-panel]')) return false;
    e.preventDefault();
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
      .map((file) => file && file.path).filter(Boolean);
    if (files.length) addPaths(files);
    return true;
  }

  function onPaste(e) {
    if (!e.target || !e.target.closest || !e.target.closest('[data-vim-panel]')) return false;
    if (e.target.closest && e.target.closest('input,textarea')) return false;
    const data = e.clipboardData;
    if (!data) return false;
    const files = Array.from(data.files || []).map((file) => file && file.path).filter(Boolean);
    if (files.length) {
      e.preventDefault(); e.stopPropagation();
      addPaths(files);
      return true;
    }
    const text = String(data.getData('text') || '').trim();
    if (!/https?:\/\//i.test(text)) return false;
    e.preventDefault(); e.stopPropagation();
    addLinks(text);
    return true;
  }

  function bind(el, injected) {
    if (!el || el.dataset.vimBound === '1') return;
    el.dataset.vimBound = '1';
    root = el;
    deps = injected;
    if (VIA) VIA.bind(el, { t, toast: deps.toast, getProject: deps.getProject, setBusy: deps.setBusy, repaint: deps.repaint,
      saveSource: (source) => save(source), isWorking: () => working, setWorking: (value) => { working = !!value; } });
    el.addEventListener('click', (e) => { onClick(e); });
    el.addEventListener('input', (e) => { onInput(e); });
    el.addEventListener('keydown', (e) => { onKeyDown(e); });
    el.addEventListener('dragover', (e) => { onDragOver(e); });
    el.addEventListener('drop', (e) => { onDrop(e); });
    el.addEventListener('paste', (e) => { onPaste(e); });
  }

  window.VideoIntakeMaterials = { pageHtml, bind, parseDeferred, pick: pickFiles, addPaths };
})();
