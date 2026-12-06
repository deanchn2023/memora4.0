/**
 * DeckCraft 模板预览（详情页主图 / 缩略图带 / 模板库封面）
 *
 * 由主进程 deck:template-preview 按页返回 data URL，本模块只负责缓存与 DOM 更新。
 */
(function () {
  'use strict';

  const cache = new Map();
  let seq = 0;
  let total = 0;

  async function dataUrl(id, index) {
    const key = `${id}:${index}`;
    if (cache.has(key)) return cache.get(key);
    const r = await window.DeckApi.templatePreview(id, index);
    cache.set(key, r);
    return r;
  }

  function index(container) {
    const active = container.querySelector('#deckPreviewStrip [data-deck-preview-index].is-active');
    return active ? Number(active.getAttribute('data-deck-preview-index')) : 0;
  }

  async function show(container, tpl, target) {
    if (!tpl) return;
    const n = total || (tpl.previews || []).length;
    if (!n) return;
    const idx = ((Number(target) || 0) % n + n) % n;
    const stage = container.querySelector('#deckPreviewStage');
    const img = container.querySelector('#deckPreviewImg');
    const counter = container.querySelector('#deckPreviewCounter');
    if (!stage || !img) return;
    stage.classList.remove('is-empty');
    stage.classList.add('deck-preview-loading');
    container.querySelectorAll('[data-deck-preview-index]').forEach((el) => {
      el.classList.toggle('is-active', Number(el.getAttribute('data-deck-preview-index')) === idx);
    });
    if (counter) counter.textContent = `${idx + 1} / ${n}`;
    const mySeq = ++seq;
    const r = await dataUrl(tpl.id, idx);
    if (mySeq !== seq) return;
    if (r && r.ok && r.dataUrl) {
      img.src = r.dataUrl;
      img.onerror = () => stage.classList.add('is-empty');
      stage.classList.remove('deck-preview-loading');
    } else {
      stage.classList.add('is-empty');
      stage.classList.remove('deck-preview-loading');
    }
  }

  async function hydrateStrip(container, tpl) {
    const thumbs = Array.from(container.querySelectorAll('#deckPreviewStrip [data-deck-preview-index]'));
    for (const el of thumbs) {
      const idx = Number(el.getAttribute('data-deck-preview-index'));
      const r = await dataUrl(tpl.id, idx);
      if (!r || !r.ok || !r.dataUrl || !el.isConnected) continue;
      const img = document.createElement('img');
      img.src = r.dataUrl;
      img.alt = '';
      el.appendChild(img);
      el.classList.add('is-loaded');
    }
  }

  function setup(container, tpl) {
    const previews = Array.isArray(tpl && tpl.previews) ? tpl.previews : [];
    if (!previews.length) return;
    total = previews.length;
    show(container, tpl, 0);
    hydrateStrip(container, tpl);
  }

  async function hydrateCovers(container) {
    const imgs = Array.from(container.querySelectorAll('[data-deck-cover-id]'));
    for (const el of imgs) {
      const id = el.getAttribute('data-deck-cover-id');
      const r = await dataUrl(id, 0);
      if (r && r.ok && r.dataUrl && el.isConnected) el.src = r.dataUrl;
    }
  }

  window.DeckPreview = {
    setup,
    show,
    index,
    hydrateStrip,
    hydrateCovers
  };
})();
