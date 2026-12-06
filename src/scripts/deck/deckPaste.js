/**
 * DeckCraft 素材粘贴
 *
 * 在 Deck 视图内直接按 ⌘V，把 Finder 中复制的文档作为生成素材。
 */
(function () {
  'use strict';

  const t = (key, params) => window.DeckI18n.t(key, params);
  let bound = false;
  let containerRef = null;
  let getStateRef = null;
  let ctxRef = null;

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  /** 从剪贴板事件中提取真实文件路径（Electron File.path） */
  function pathsOf(event) {
    const dt = event.clipboardData;
    if (!dt) return [];
    const files = [];
    try { for (const f of (dt.files || [])) files.push(f); } catch (_) { /* ignore */ }
    if (!files.length) {
      try {
        for (const item of (dt.items || [])) {
          if (item.kind !== 'file') continue;
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      } catch (_) { /* ignore */ }
    }
    const paths = [];
    for (const f of files) {
      const p = f && f.path;
      if (typeof p === 'string' && p && !paths.includes(p)) paths.push(p);
    }
    return paths;
  }

  async function addMaterials(paths) {
    const state = getStateRef && getStateRef();
    if (!state || !paths.length) return;
    const r = await window.DeckApi.addMaterials(paths);
    if (!r || !r.ok) {
      toast(t('deck.err.FAILED'), 'error');
      return;
    }
    const files = Array.isArray(r.files) ? r.files : [];
    if (!files.length) {
      toast(t('deck.msg.pasteNoFile'), 'error');
      return;
    }
    state.materials = Array.isArray(state.materials) ? state.materials : [];
    const existing = new Set(state.materials.map((m) => m.path));
    let added = 0;
    for (const f of files) {
      if (existing.has(f.path)) continue;
      state.materials.push(f);
      existing.add(f.path);
      added += 1;
    }
    if (ctxRef && ctxRef.rerender) ctxRef.rerender();
    if (added) toast(t('deck.msg.materialsAdded', { n: added }), 'success');
  }

  /** Deck 宿主被父级（如视频子页）隐藏时不应响应全局粘贴 */
  function isVisible() {
    if (!containerRef || containerRef.classList.contains('hidden')) return false;
    return containerRef.offsetParent !== null;
  }

  function onPaste(event) {
    if (!isVisible()) return;
    if (ctxRef && ctxRef.enabled && !ctxRef.enabled()) return;
    const paths = pathsOf(event);
    if (!paths.length) return;
    const screen = ctxRef && ctxRef.screen ? ctxRef.screen() : 'workbench';
    if (screen === 'library') {
      const pptx = paths.find((p) => /\.pptx$/i.test(p));
      event.preventDefault();
      if (!pptx) {
        toast(t('deck.msg.pastePptxOnly'), 'error');
        return;
      }
      if (ctxRef.onTemplate) ctxRef.onTemplate(pptx);
      return;
    }
    event.preventDefault();
    addMaterials(paths);
  }

  function bind(container, getState, ctx) {
    containerRef = container;
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;
    document.addEventListener('paste', onPaste);
    bindDrop(container);
  }

  /** 工作台支持拖拽文件到页面任意位置添加素材 */
  function canDrop() {
    if (!isVisible()) return false;
    if (ctxRef && ctxRef.enabled && !ctxRef.enabled()) return false;
    const screen = ctxRef && ctxRef.screen ? ctxRef.screen() : 'workbench';
    return screen === 'workbench';
  }

  function markDrop(on) {
    const work = containerRef && containerRef.querySelector('.deck-work');
    if (work) work.classList.toggle('deck-drop-active', !!on);
  }

  function bindDrop(container) {
    container.addEventListener('dragover', (e) => {
      if (!canDrop()) return;
      const dt = e.dataTransfer;
      if (!dt || !Array.from(dt.types || []).includes('Files')) return;
      e.preventDefault();
      dt.dropEffect = 'copy';
      markDrop(true);
    });
    container.addEventListener('dragleave', (e) => {
      if (e.relatedTarget && container.contains(e.relatedTarget)) return;
      markDrop(false);
    });
    container.addEventListener('drop', (e) => {
      if (!canDrop()) return;
      const dt = e.dataTransfer;
      if (!dt) return;
      const paths = [];
      for (const f of (dt.files || [])) {
        const p = f && f.path;
        if (typeof p === 'string' && p && !paths.includes(p)) paths.push(p);
      }
      markDrop(false);
      if (!paths.length) return;
      e.preventDefault();
      addMaterials(paths);
    });
  }

  window.DeckPaste = { bind };
})();
