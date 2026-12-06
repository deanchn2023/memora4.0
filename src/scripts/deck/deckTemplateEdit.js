/**
 * 我的模板信息编辑弹窗：名称、解析描述、风格/场景、配色、字体、容量与版式
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);
  const HEX_RE = /^#[0-9a-f]{6}$/i;

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function rootOf(view) {
    let root = view.container.querySelector('#deckTplEditRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'deckTplEditRoot';
      view.container.appendChild(root);
    }
    return root;
  }

  function field(label, inner, className) {
    return (
      '<label class="deck-tpl-field' + (className ? ' ' + className : '') + '">' +
        '<span>' + esc(label) + '</span>' + inner +
      '</label>'
    );
  }

  function input(name, value, type, extra) {
    return '<input class="deck-input" data-deck-tpl-field="' + name + '" type="' + (type || 'text') + '"' +
      (extra || '') + ' value="' + esc(value === undefined || value === null ? '' : value) + '">';
  }

  function paletteFields(tpl) {
    const colors = Array.isArray(tpl.palette) ? tpl.palette.slice(0, 6) : [];
    let out = '';
    for (let i = 0; i < 6; i += 1) {
      out += '<input class="deck-input deck-tpl-color" data-deck-tpl-color="' + i + '" maxlength="7" ' +
        'placeholder="#RRGGBB" value="' + esc(colors[i] || '') + '">';
    }
    return '<div class="deck-tpl-colors">' + out + '</div>';
  }

  function archetypeRows(tpl) {
    const list = Array.isArray(tpl.archetypes) ? tpl.archetypes : [];
    if (!list.length) return '<div class="deck-empty">—</div>';
    return list.map((a) => (
      '<div class="deck-tpl-arch-row" data-deck-tpl-arch-row="1" data-key="' + esc(a.key || '') + '">' +
        '<div class="deck-tpl-arch-key">' + esc((a.key || '') + (a.track ? ' · ' + a.track : '')) + '</div>' +
        '<input class="deck-input" data-deck-tpl-arch-field="label" maxlength="40" value="' + esc(a.label || '') + '">' +
        '<input class="deck-input" data-deck-tpl-arch-field="whenToUse" maxlength="200" value="' + esc(a.whenToUse || '') + '">' +
      '</div>'
    )).join('');
  }

  function render(view) {
    const tpl = view.state.template;
    if (!tpl) return '';
    const cap = tpl.capacity || {};
    const fonts = tpl.fonts || {};
    return (
      '<div class="deck-modal-overlay" data-deck-tpl-overlay="1">' +
        '<div class="deck-modal deck-tpl-edit-modal" role="dialog" aria-modal="true" aria-label="' + esc(t('deck.tplEdit.title')) + '">' +
          '<div class="deck-modal-head">' +
            '<div><h3>' + esc(t('deck.tplEdit.title')) + '</h3>' +
              '<p class="deck-modal-hint">' + esc(t('deck.tplEdit.hint')) + '</p></div>' +
            '<button type="button" class="deck-modal-close" data-deck-tpl-close="1" aria-label="' + esc(t('deck.home.close')) + '">×</button>' +
          '</div>' +
          '<div class="deck-modal-body deck-tpl-edit-body">' +
            '<div class="deck-tpl-edit-grid">' +
              field(t('deck.tplEdit.name'), input('name', tpl.name)) +
              field(t('deck.tplEdit.description'), '<textarea class="deck-textarea" rows="4" maxlength="2000" data-deck-tpl-field="description">' + esc(tpl.description || '') + '</textarea>', 'deck-tpl-span2') +
              field(t('deck.tplEdit.styleTags'), input('styleTags', (tpl.styleTags || []).join('、'))) +
              field(t('deck.tplEdit.scenarios'), input('scenarios', (tpl.scenarios || []).join('、'))) +
              field(t('deck.tplEdit.aspect'), input('aspect', tpl.aspect || '16:9')) +
              field(t('deck.tplEdit.pages'), input('slideCount', tpl.slideCount || 0, 'number', ' min="0" max="200"')) +
              field(t('deck.tplEdit.fontHeading'), input('fontHeading', fonts.heading)) +
              field(t('deck.tplEdit.fontBody'), input('fontBody', fonts.body)) +
              field(t('deck.tplEdit.palette'), paletteFields(tpl), 'deck-tpl-span2') +
              field(t('deck.tplEdit.columns'), input('capColumns', cap.maxColumns || 0, 'number', ' min="0" max="50"')) +
              field(t('deck.tplEdit.rows'), input('capRows', cap.maxRows || 0, 'number', ' min="0" max="50"')) +
              field(t('deck.tplEdit.chars'), input('capChars', cap.maxCharsPerCell || 0, 'number', ' min="0" max="500"')) +
              field(t('deck.tplEdit.capNote'), input('capNote', cap.note || '')) +
              '<label class="deck-tpl-check"><input type="checkbox" data-deck-tpl-field="dark"' + (tpl.dark ? ' checked' : '') + '>' +
                '<span>' + esc(t('deck.tplEdit.dark')) + '</span></label>' +
            '</div>' +
            '<div class="deck-tpl-edit-section">' + esc(t('deck.tplEdit.archetypes')) + '</div>' +
            '<div class="deck-tpl-arch-list">' + archetypeRows(tpl) + '</div>' +
            '<div class="deck-modal-note">' + esc(t('deck.tplEdit.note')) + '</div>' +
          '</div>' +
          '<div class="deck-modal-foot">' +
            '<button type="button" class="deck-btn ghost" data-deck-tpl-close="1">' + esc(t('deck.tplEdit.cancel')) + '</button>' +
            '<button type="button" class="deck-btn primary" data-deck-tpl-save="1">' + esc(t('deck.tplEdit.save')) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function close(view) {
    const root = view.container.querySelector('#deckTplEditRoot');
    if (root) root.innerHTML = '';
  }

  function open(view) {
    const tpl = view.state.template;
    if (!tpl || tpl.source !== 'uploaded') return;
    const root = rootOf(view);
    root.innerHTML = render(view);
    bind(view);
  }

  async function save(view) {
    const root = view.container.querySelector('#deckTplEditRoot');
    if (!root) return;
    const tpl = view.state.template;
    const val = (name) => {
      const el = root.querySelector('[data-deck-tpl-field="' + name + '"]');
      return el ? String(el.value || '').trim() : '';
    };
    const name = val('name');
    if (!name) {
      toast(t('deck.tplEdit.invalidName'), 'error');
      return;
    }
    const palette = [...root.querySelectorAll('[data-deck-tpl-color]')]
      .map((el) => String(el.value || '').trim().toUpperCase())
      .filter(Boolean);
    if (palette.some((c) => !HEX_RE.test(c))) {
      toast(t('deck.tplEdit.invalidColor'), 'error');
      return;
    }
    const archetypes = [...root.querySelectorAll('[data-deck-tpl-arch-row]')].map((row) => ({
      key: row.getAttribute('data-key') || '',
      label: (row.querySelector('[data-deck-tpl-arch-field="label"]') || {}).value || '',
      whenToUse: (row.querySelector('[data-deck-tpl-arch-field="whenToUse"]') || {}).value || ''
    }));
    const darkEl = root.querySelector('[data-deck-tpl-field="dark"]');
    const patch = {
      id: tpl.id,
      name,
      description: val('description'),
      styleTags: val('styleTags'),
      scenarios: val('scenarios'),
      palette,
      fonts: { heading: val('fontHeading'), body: val('fontBody') },
      capacity: {
        maxColumns: val('capColumns'),
        maxRows: val('capRows'),
        maxCharsPerCell: val('capChars'),
        note: val('capNote')
      },
      aspect: val('aspect'),
      slideCount: val('slideCount'),
      dark: !!(darkEl && darkEl.checked),
      archetypes
    };
    const btn = root.querySelector('[data-deck-tpl-save]');
    if (btn) btn.disabled = true;
    let r = null;
    try {
      r = await window.DeckApi.updateTemplate(patch);
    } catch (_) {
      r = null;
    }
    if (!r || !r.ok) {
      if (btn) btn.disabled = false;
      toast(view._err ? view._err(r && r.error) : (r && r.error) || t('deck.err.FAILED'), 'error');
      return;
    }
    view.state.template = r.template;
    view.state.templates = (view.state.templates || []).map((item) =>
      item.id === r.template.id ? { ...item, ...r.template } : item);
    close(view);
    view.renderAll();
    toast(t('deck.tplEdit.saved'));
  }

  let boundRoot = null;

  function bind(view) {
    const root = rootOf(view);
    if (boundRoot === root) return;
    boundRoot = root;
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-deck-tpl-close]')) {
        close(view);
        return;
      }
      if (e.target.closest('[data-deck-tpl-save]')) {
        save(view);
        return;
      }
      if (e.target.classList.contains('deck-modal-overlay')) close(view);
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close(view);
    });
  }

  window.DeckTemplateEdit = { open, close };
})();
