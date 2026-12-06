/**
 * DeckCraft 首页（模板库）维护入口：品牌包 / 需求片段
 *
 * 品牌包与常用需求片段在本机保存，新建 Deck 时自动读取并在生成任务中使用。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);
  const HEX_RE = /^#[0-9a-f]{6}$/i;
  const IMG_RE = /\.(png|jpe?g|webp)$/i;

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function brandOf(state) {
    return Object.assign({ logoPath: '', font: '', footer: '', colors: [] }, state.homeBrand || state.brand || {});
  }

  function fileName(p) {
    const parts = String(p || '').split(/[\\/]/);
    return parts[parts.length - 1] || '';
  }

  function modalHead(title, hint) {
    return (
      '<div class="deck-modal-head">' +
        '<div><h3>' + esc(title) + '</h3>' +
          (hint ? '<p class="deck-modal-hint">' + esc(hint) + '</p>' : '') + '</div>' +
        '<button type="button" class="deck-modal-close" data-deck-home-close="1" aria-label="' + esc(t('deck.home.close')) + '">×</button>' +
      '</div>'
    );
  }

  function colorInput(label, index, value) {
    return (
      '<label class="deck-home-color"><span>' + esc(label) + '</span>' +
        '<input type="text" class="deck-input" data-deck-home-color="' + index + '" value="' + esc(value || '') +
          '" placeholder="#RRGGBB" maxlength="7"></label>'
    );
  }

  /** 已拆解的内置品牌包：火山引擎模板的字体与色板 */
  function presetsOf(state) {
    const list = Array.isArray(state.templates) ? state.templates : [];
    return list.filter((tpl) => tpl && tpl.source === 'builtin' && Array.isArray(tpl.palette) && tpl.palette.length);
  }

  function dots(palette) {
    return '<span class="deck-home-preset-dots">' +
      palette.slice(0, 6).map((c) => '<i style="background:' + esc(c) + '"></i>').join('') +
      '</span>';
  }

  function renderPresets(state) {
    const list = presetsOf(state);
    if (!list.length) return '';
    return (
      '<div class="deck-home-presets">' +
        '<div class="deck-home-presets-head">' + esc(t('deck.home.brandPresets')) + '</div>' +
        list.map((tpl) => {
          const fonts = tpl.fonts || {};
          const font = [fonts.heading, fonts.body].filter(Boolean).join(' / ');
          return (
            '<div class="deck-home-preset">' +
              '<div class="deck-home-preset-main">' +
                '<b>' + esc(tpl.name || tpl.id) + '</b>' +
                (font ? '<span class="deck-home-preset-meta">' + esc(font) + '</span>' : '') +
                dots(tpl.palette) +
              '</div>' +
              '<button type="button" class="deck-btn ghost" data-deck-home-preset="' + esc(tpl.id) + '">' +
                esc(t('deck.home.brandApply')) + '</button>' +
            '</div>'
          );
        }).join('') +
        '<div class="deck-home-preset-note">' + esc(t('deck.home.brandPresetNote')) + '</div>' +
      '</div>'
    );
  }

  /** 从拆解色板挑品牌色：优先高饱和主色，跳过白色背景 */
  function presetColors(palette) {
    const list = (Array.isArray(palette) ? palette : [])
      .map((c) => String(c || '').trim().toUpperCase())
      .filter((c) => HEX_RE.test(c));
    if (!list.length) return [];
    const saturation = (hex) => {
      const r = parseInt(hex.slice(1, 3), 16) / 255;
      const g = parseInt(hex.slice(3, 5), 16) / 255;
      const b = parseInt(hex.slice(5, 7), 16) / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      return max === 0 ? 0 : (max - min) / max;
    };
    const sorted = list.slice().sort((a, b) => saturation(b) - saturation(a));
    const brand = sorted[0];
    const out = [brand];
    for (const c of list) {
      if (out.length >= 3) break;
      if (c === '#FFFFFF' || out.indexOf(c) >= 0) continue;
      out.push(c);
    }
    return out;
  }

  function applyPreset(templateId) {
    const state = getStateRef ? getStateRef() : null;
    if (!state || !state.homeBrand) return;
    const tpl = presetsOf(state).find((x) => x.id === templateId);
    if (!tpl) return;
    const fonts = tpl.fonts || {};
    state.homeBrand.font = [fonts.heading, fonts.body].filter(Boolean).join(' / ').slice(0, 80);
    const colors = presetColors(tpl.palette);
    if (colors.length) state.homeBrand.colors = colors;
    rerender();
    toast(t('deck.home.brandApplied', { name: tpl.name || tpl.id }));
  }

  function renderBrand(state) {
    const b = brandOf(state);
    const colors = Array.isArray(b.colors) ? b.colors : [];
    return (
      '<div class="deck-modal" role="dialog" aria-modal="true" aria-label="' + esc(t('deck.brand.title')) + '">' +
        modalHead(t('deck.brand.title'), t('deck.home.brandHint')) +
        '<div class="deck-modal-body">' +
          renderPresets(state) +
          '<div class="deck-home-logo">' +
            '<div class="deck-home-logo-box' + (b.logoPath ? ' has-logo' : '') + '">' +
              (b.logoPath
                ? '<span class="deck-home-logo-name">' + esc(fileName(b.logoPath)) + '</span>'
                : '<span class="deck-home-logo-empty">' + esc(t('deck.home.logoEmpty')) + '</span>') +
            '</div>' +
            '<div class="deck-home-logo-actions">' +
              '<button type="button" class="deck-btn ghost" data-deck-home-logo-pick="1">' +
                esc(t('deck.home.pickLogo')) + '</button>' +
              (b.logoPath
                ? '<button type="button" class="deck-btn ghost danger" data-deck-home-logo-clear="1">' +
                  esc(t('deck.home.removeLogo')) + '</button>'
                : '') +
              '<span class="deck-home-logo-hint">' + esc(t('deck.home.logoHint')) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="deck-home-fields">' +
            '<label class="deck-home-field"><span>' + esc(t('deck.brand.font')) + '</span>' +
              '<input type="text" class="deck-input" data-deck-home-brand="font" value="' + esc(b.font || '') +
                '" placeholder="' + esc(t('deck.brand.fontPh')) + '"></label>' +
            '<label class="deck-home-field"><span>' + esc(t('deck.brand.footer')) + '</span>' +
              '<input type="text" class="deck-input" data-deck-home-brand="footer" value="' + esc(b.footer || '') +
                '" placeholder="' + esc(t('deck.brand.footerPh')) + '"></label>' +
          '</div>' +
          '<div class="deck-home-colors">' +
            colorInput(t('deck.home.colorPrimary'), 0, colors[0]) +
            colorInput(t('deck.home.colorSecondary'), 1, colors[1]) +
            colorInput(t('deck.home.colorAccent'), 2, colors[2]) +
          '</div>' +
          '<div class="deck-modal-note">' + esc(t('deck.home.brandNote')) + '</div>' +
        '</div>' +
        '<div class="deck-modal-foot">' +
          '<button type="button" class="deck-btn ghost" data-deck-home-close="1">' + esc(t('deck.home.cancel')) + '</button>' +
          '<button type="button" class="deck-btn primary" data-deck-home-brand-save="1">' +
            esc(t('deck.brand.save')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function snippetRow(item) {
    const preset = item.kind === 'preset';
    return (
      '<div class="deck-home-snippet">' +
        '<div class="deck-home-snippet-text">' +
          '<b>' + esc(item.name || '') +
            (preset ? ' <span class="deck-home-snippet-kind">' + esc(t('deck.home.snippetPresetTag')) + '</span>' : '') +
          '</b>' +
          '<p>' + esc(item.text || '') + '</p>' +
        '</div>' +
        '<div class="deck-home-snippet-tools">' +
          '<button type="button" class="deck-btn ghost" data-deck-home-snippet-edit="' + esc(item.id) + '">' +
            esc(t('deck.home.snippetEdit')) + '</button>' +
          '<button type="button" class="deck-btn ghost danger" data-deck-home-snippet-del="' + esc(item.id) + '">' +
            esc(t('deck.snippets.delete')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderSnippets(state) {
    const all = Array.isArray(state.snippets) ? state.snippets : [];
    const presets = all.filter((s) => s && s.kind === 'preset')
      .sort((a, b) => (a.order === undefined ? 999 : Number(a.order)) - (b.order === undefined ? 999 : Number(b.order)));
    const customs = all.filter((s) => s && s.kind !== 'preset');
    const list = presets.concat(customs);
    const editing = list.find((s) => s.id === state.homeSnippetEditId) || null;
    return (
      '<div class="deck-modal" role="dialog" aria-modal="true" aria-label="' + esc(t('deck.home.snippetsTitle')) + '">' +
        modalHead(t('deck.home.snippetsTitle'), t('deck.home.snippetsHint')) +
        '<div class="deck-modal-body">' +
          '<div class="deck-home-snippet-list">' +
            (list.length ? list.map(snippetRow).join('') : '<div class="deck-empty">' + esc(t('deck.home.snippetEmpty')) + '</div>') +
          '</div>' +
          '<div class="deck-home-snippet-add">' +
            '<div class="deck-home-snippet-add-head">' +
              esc(editing ? t('deck.home.snippetEditTitle') : t('deck.home.snippetAdd')) +
            '</div>' +
            '<input type="text" id="deckHomeSnippetName" class="deck-input" maxlength="40" placeholder="' +
              esc(t('deck.snippets.namePh')) + '" value="' + esc(editing ? editing.name || '' : '') + '">' +
            '<textarea id="deckHomeSnippetText" class="deck-textarea" rows="4" maxlength="4000" placeholder="' +
              esc(t('deck.home.snippetTextPh')) + '">' + esc(editing ? editing.text || '' : '') + '</textarea>' +
            '<div class="deck-home-snippet-add-actions">' +
              (editing
                ? '<button type="button" class="deck-btn ghost" data-deck-home-snippet-cancel-edit="1">' +
                  esc(t('deck.home.snippetCancelEdit')) + '</button>'
                : '') +
              '<button type="button" class="deck-btn primary" data-deck-home-snippet-add="1">' +
                esc(editing ? t('deck.home.snippetSaveEdit') : t('deck.home.snippetSave')) + '</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function render(state) {
    return (
      '<div class="deck-modal-overlay" data-deck-home-overlay="1">' +
        (state.homeModal === 'snippets' ? renderSnippets(state) : renderBrand(state)) +
      '</div>'
    );
  }

  function renderModal(view) {
    const root = view.container && view.container.querySelector('#deckModalRoot');
    if (!root) return;
    const openFlag = !!view.state.homeModal;
    root.classList.toggle('hidden', !openFlag);
    root.innerHTML = openFlag ? render(view.state) : '';
  }

  function open(view, kind) {
    if (kind !== 'brand' && kind !== 'snippets') return;
    view.state.homeModal = kind;
    view.state.homeSnippetEditId = null;
    if (kind === 'brand') {
      const b = view.state.brand || {};
      view.state.homeBrand = {
        logoPath: b.logoPath || '',
        font: b.font || '',
        footer: b.footer || '',
        colors: Array.isArray(b.colors) ? b.colors.slice(0, 3) : []
      };
    }
    renderModal(view);
  }

  function close(view) {
    view.state.homeModal = null;
    view.state.homeBrand = null;
    view.state.homeSnippetEditId = null;
    renderModal(view);
  }

  let bound = false;
  let getStateRef = null;
  let ctxRef = null;

  function rerender() {
    if (ctxRef && ctxRef.rerenderModal) ctxRef.rerenderModal();
  }

  async function pickLogo() {
    const state = getStateRef ? getStateRef() : null;
    if (!state || !state.homeBrand) return;
    const r = await window.DeckApi.pickMaterials();
    if (!r || !r.ok || r.canceled) return;
    const file = (r.files || [])[0];
    if (!file || !file.path) return;
    if (!IMG_RE.test(file.path)) {
      toast(t('deck.home.logoInvalid'), 'error');
      return;
    }
    state.homeBrand.logoPath = file.path;
    rerender();
  }

  async function saveBrand() {
    const state = getStateRef ? getStateRef() : null;
    if (!state || !state.homeBrand) return;
    const raw = state.homeBrand.colors || [];
    const colors = raw.map((c) => String(c || '').trim().toUpperCase());
    if (colors.some((c) => c && !HEX_RE.test(c))) {
      toast(t('deck.home.colorInvalid'), 'error');
      return;
    }
    const payload = {
      logoPath: state.homeBrand.logoPath || '',
      font: state.homeBrand.font || '',
      footer: state.homeBrand.footer || '',
      colors: colors.filter((c) => HEX_RE.test(c))
    };
    const r = await window.DeckApi.saveBrand(payload);
    if (!r || !r.ok) {
      toast(t('deck.err.BRAND_FAILED'), 'error');
      return;
    }
    state.brand = r.brand || payload;
    state.homeBrand = null;
    if (ctxRef && ctxRef.close) ctxRef.close();
    if (ctxRef && ctxRef.rerenderAll) ctxRef.rerenderAll();
    toast(t('deck.msg.brandSaved'));
  }

  async function saveSnippet(container) {
    const state = getStateRef ? getStateRef() : null;
    if (!state) return;
    const nameEl = container.querySelector('#deckHomeSnippetName');
    const textEl = container.querySelector('#deckHomeSnippetText');
    const text = textEl ? String(textEl.value || '').trim() : '';
    if (!text) {
      toast(t('deck.msg.needQuery'), 'error');
      return;
    }
    const r = await window.DeckApi.saveSnippet({
      id: state.homeSnippetEditId || '',
      name: nameEl ? String(nameEl.value || '').trim() : '',
      text
    });
    if (!r || !r.ok) {
      toast(t('deck.err.SNIPPET_FAILED'), 'error');
      return;
    }
    state.snippets = r.snippets || [];
    state.homeSnippetEditId = null;
    rerender();
    toast(t('deck.msg.snippetSaved'));
  }

  function editSnippet(id) {
    const state = getStateRef ? getStateRef() : null;
    if (!state) return;
    state.homeSnippetEditId = id;
    rerender();
    setTimeout(() => {
      const el = document.getElementById('deckHomeSnippetText');
      if (el) { el.focus(); el.scrollIntoView({ block: 'nearest' }); }
    }, 0);
  }

  function cancelEditSnippet() {
    const state = getStateRef ? getStateRef() : null;
    if (!state) return;
    state.homeSnippetEditId = null;
    rerender();
  }

  async function deleteSnippet(id) {
    const state = getStateRef ? getStateRef() : null;
    if (!state) return;
    const r = await window.DeckApi.deleteSnippet(id);
    if (!r || !r.ok) return;
    state.snippets = r.snippets || [];
    if (state.homeSnippetEditId === id) state.homeSnippetEditId = null;
    rerender();
  }

  function bind(container, getState, ctx) {
    getStateRef = getState;
    ctxRef = ctx || {};
    if (bound) return;
    bound = true;

    container.addEventListener('click', (e) => {
      const open = e.target.closest('[data-deck-home]');
      if (open) {
        if (ctxRef.open) ctxRef.open(open.getAttribute('data-deck-home'));
        return;
      }
      if (e.target.closest('[data-deck-home-close]')) {
        if (ctxRef.close) ctxRef.close();
        return;
      }
      if (e.target.classList && e.target.classList.contains('deck-modal-overlay')) {
        if (ctxRef.close) ctxRef.close();
        return;
      }
      if (e.target.closest('[data-deck-home-logo-pick]')) {
        pickLogo();
        return;
      }
      const preset = e.target.closest('[data-deck-home-preset]');
      if (preset) {
        applyPreset(preset.getAttribute('data-deck-home-preset'));
        return;
      }
      if (e.target.closest('[data-deck-home-logo-clear]')) {
        const state = getStateRef ? getStateRef() : null;
        if (!state || !state.homeBrand) return;
        state.homeBrand.logoPath = '';
        rerender();
        return;
      }
      if (e.target.closest('[data-deck-home-brand-save]')) {
        saveBrand();
        return;
      }
      if (e.target.closest('[data-deck-home-snippet-add]')) {
        saveSnippet(container);
        return;
      }
      if (e.target.closest('[data-deck-home-snippet-cancel-edit]')) {
        cancelEditSnippet();
        return;
      }
      const edit = e.target.closest('[data-deck-home-snippet-edit]');
      if (edit) {
        editSnippet(edit.getAttribute('data-deck-home-snippet-edit'));
        return;
      }
      const del = e.target.closest('[data-deck-home-snippet-del]');
      if (del) deleteSnippet(del.getAttribute('data-deck-home-snippet-del'));
    });

    container.addEventListener('input', (e) => {
      const state = getStateRef ? getStateRef() : null;
      if (!state || !state.homeBrand) return;
      const field = e.target.closest('[data-deck-home-brand]');
      if (field) {
        state.homeBrand[field.getAttribute('data-deck-home-brand')] = field.value;
        return;
      }
      const color = e.target.closest('[data-deck-home-color]');
      if (color) {
        const idx = Number(color.getAttribute('data-deck-home-color'));
        state.homeBrand.colors = Array.isArray(state.homeBrand.colors) ? state.homeBrand.colors : [];
        state.homeBrand.colors[idx] = color.value;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const state = getStateRef ? getStateRef() : null;
      if (!state || !state.homeModal) return;
      if (ctxRef.close) ctxRef.close();
    });
  }

  window.DeckHome = { render, bind, open, close, renderModal };
})();
