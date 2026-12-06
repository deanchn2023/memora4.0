/**
 * DeckCraft 模板详情
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;

  function t(key, params) {
    return window.DeckI18n.t(key, params);
  }

  function trackLabel(track) {
    if (track === 'direct_clone') return t('deck.track.clone');
    if (track === 'dynamic') return t('deck.track.dynamic');
    return t('deck.track.slot');
  }

  function trackClass(track) {
    if (track === 'direct_clone') return 'clone';
    if (track === 'dynamic') return 'dynamic';
    return 'slot';
  }

  function preview(tpl) {
    const list = Array.isArray(tpl.previews) ? tpl.previews : [];
    if (list.length) {
      const thumbs = list.map((_, i) => (
        '<button type="button" class="deck-preview-thumb" data-deck-preview-index="' + i + '">' +
          '<span>' + String(i + 1).padStart(2, '0') + '</span>' +
        '</button>'
      )).join('');
      return (
        '<div class="deck-preview-stage deck-preview-loading" id="deckPreviewStage">' +
          '<img id="deckPreviewImg" data-deck-preview-id="' + esc(tpl.id) + '" alt="">' +
          '<span class="deck-preview-empty">' + esc(t('deck.preview.failed')) + '</span>' +
        '</div>' +
        '<div class="deck-preview-tools">' +
          '<span class="deck-preview-hint">' + esc(t('deck.preview.hint', { n: list.length })) + '</span>' +
          '<span class="deck-preview-nav">' +
            '<button type="button" class="deck-preview-arrow" data-deck-preview-prev="1" aria-label="prev">‹</button>' +
            '<span class="deck-preview-counter" id="deckPreviewCounter">1 / ' + list.length + '</span>' +
            '<button type="button" class="deck-preview-arrow" data-deck-preview-next="1" aria-label="next">›</button>' +
          '</span>' +
        '</div>' +
        '<div class="deck-preview-strip" id="deckPreviewStrip">' + thumbs + '</div>'
      );
    }
    const palette = Array.isArray(tpl.palette) && tpl.palette.length ? tpl.palette : ['#0A84FF', '#1D1D1F', '#F5F5F7'];
    return (
      '<div class="deck-preview-stage' + (tpl.dark ? ' is-dark' : '') + '" style="--deck-accent:' + esc(palette[0]) + '">' +
        '<div class="deck-preview-slide">' +
          '<span class="deck-line deck-line-lg"></span>' +
          '<span class="deck-line deck-line-md"></span>' +
          '<span class="deck-line deck-line-sm"></span>' +
          '<div class="deck-blocks"><i class="accent"></i><i></i><i></i></div>' +
          '<div class="deck-preview-foot"><span>DeckCraft</span>' +
          '<span>01 / ' + esc(tpl.slideCount || 12) + '</span></div>' +
        '</div>' +
      '</div>'
    );
  }

  function archetypeRows(tpl) {
    const list = Array.isArray(tpl.archetypes) && tpl.archetypes.length ? tpl.archetypes : [];
    if (!list.length) return '<div class="deck-empty">—</div>';
    return '<div class="deck-archetypes">' + list.map((a) => (
      '<div class="deck-archetype-row">' +
        '<span class="deck-dot"></span>' +
        '<span class="deck-archetype-name">' + esc(a.label || a.key) + '</span>' +
        '<span class="deck-track deck-track-' + trackClass(a.track) + '">' + esc(trackLabel(a.track)) + '</span>' +
      '</div>'
    )).join('') + '</div>';
  }

  function palette(tpl) {
    const colors = Array.isArray(tpl.palette) && tpl.palette.length ? tpl.palette : ['#D3D4DA'];
    return '<div class="deck-swatches">' + colors.slice(0, 6).map((c) =>
      '<span class="deck-swatch" style="background:' + esc(c) + '" title="' + esc(c) + '"></span>').join('') + '</div>';
  }

  function specRows(tpl) {
    const fonts = tpl.fonts || {};
    const cap = tpl.capacity || {};
    const margin = tpl.tokens && tpl.tokens.safeMargin;
    const marginText = margin ? `${margin.top}/${margin.right}/${margin.bottom}/${margin.left}` : t('deck.detail.unknown');
    const rows = [
      [t('deck.detail.titleFont'), fonts.heading || t('deck.detail.unknown')],
      [t('deck.detail.bodyFont'), fonts.body || t('deck.detail.unknown')],
      [t('deck.detail.margin'), marginText],
      [t('deck.detail.capacity'), cap.maxColumns ? `${cap.maxColumns} × ${cap.maxRows}` : t('deck.detail.unknown')],
      [t('deck.detail.cellLimit'), cap.maxCharsPerCell ? `${cap.maxCharsPerCell}` : t('deck.detail.unknown')]
    ];
    return rows.map(([k, v]) =>
      '<div class="deck-kv"><span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span></div>').join('');
  }

  function descriptionCard(tpl) {
    return (
      '<div class="deck-desc-card">' +
        '<div class="deck-side-title">' + esc(t('deck.detail.description')) + '</div>' +
        '<p>' + esc(tpl.description || t('deck.detail.unknown')) + '</p>' +
      '</div>'
    );
  }

  function componentRow(c, tpl) {
    const meta = (Array.isArray(tpl.archetypes) ? tpl.archetypes : []).find((a) => a.key === c.archetype) || {};
    const label = c.label || meta.label || c.archetype || '—';
    const track = c.render_mode || c.renderMode || meta.track || '';
    const cap = c.capacity_limits || c.capacity || {};
    const capParts = [];
    if (cap.maxColumns || cap.maxRows) capParts.push(`${cap.maxColumns || '?'} × ${cap.maxRows || '?'}`);
    if (cap.maxCharsPerCell) capParts.push(`${cap.maxCharsPerCell} 字/格`);
    const slots = Array.isArray(c.slots) ? c.slots.length : 0;
    const variants = Array.isArray(c.variants) ? c.variants.length : 0;
    const when = c.whenToUse || c.when_to_use || meta.whenToUse || '';
    const source = c.source_slide_index || c.sourceSlideIndex || c.sourceSlide || meta.sourceSlide;
    return (
      '<div class="deck-parse-row">' +
        '<div class="deck-parse-head">' +
          '<b>' + esc(label) + '</b>' +
          (track ? '<span class="deck-track deck-track-' + trackClass(track) + '">' + esc(trackLabel(track)) + '</span>' : '') +
          (source ? '<span class="deck-parse-source">' + esc(t('deck.detail.sourceSlide', { n: source })) + '</span>' : '') +
        '</div>' +
        (when ? '<p>' + esc(when) + '</p>' : '') +
        '<div class="deck-parse-meta">' +
          '<span>' + esc(t('deck.detail.slots', { n: slots })) + '</span>' +
          (variants ? '<span>' + esc(t('deck.detail.variants', { n: variants })) + '</span>' : '') +
          (capParts.length ? '<span>' + esc(t('deck.detail.capacityLine', { v: capParts.join(' / ') })) + '</span>' : '') +
        '</div>' +
      '</div>'
    );
  }

  function parseDetail(tpl) {
    const list = Array.isArray(tpl.components) ? tpl.components : [];
    if (!list.length) return '';
    return (
      '<details class="deck-parse-detail">' +
        '<summary>' + esc(t('deck.detail.parseDetail')) + ' · ' +
          esc(t('deck.detail.components', { n: list.length })) + '</summary>' +
        '<div class="deck-parse-list">' + list.slice(0, 20).map((c) => componentRow(c, tpl)).join('') + '</div>' +
      '</details>'
    );
  }

  function render(tpl) {
    const sourceLabel = tpl.source === 'uploaded' ? t('deck.detail.uploadedSource') : t('deck.detail.builtinSource');
    const actions = [
      tpl.source === 'uploaded'
        ? '<button type="button" class="deck-btn ghost" data-deck-edit-template="' + esc(tpl.id) + '">' + esc(t('deck.detail.edit')) + '</button>'
        : '',
      tpl.source === 'uploaded'
        ? '<button type="button" class="deck-btn ghost" data-deck-reanalyze="' + esc(tpl.id) + '">' + esc(t('deck.detail.reanalyze')) + '</button>'
        : '',
      tpl.source === 'uploaded'
        ? '<button type="button" class="deck-btn ghost danger" data-deck-delete="' + esc(tpl.id) + '">' + esc(t('deck.detail.delete')) + '</button>'
        : ''
    ].join('');
    return (
      '<div class="deck-detail" data-template-id="' + esc(tpl.id) + '">' +
        '<div class="deck-detail-head">' +
          '<div class="deck-detail-title-wrap">' +
            '<h2>' + esc(tpl.name) + '</h2>' +
            '<span class="deck-detail-source">' + esc(sourceLabel) +
              (tpl.slideCount ? ' · ' + esc(tpl.slideCount) + ' ' + esc(t('deck.pagesUnit')) : '') +
            '</span>' +
          '</div>' +
          '<div class="deck-detail-actions">' + actions +
            (tpl.source === 'uploaded'
              ? '<button type="button" class="deck-btn ghost" data-deck-open-dir="' + esc(tpl.id) + '">' + esc(t('deck.detail.openDir')) + '</button>'
              : '') +
            '<button type="button" class="deck-btn primary" data-deck-use="' + esc(tpl.id) + '">' + esc(t('deck.detail.use')) + '</button>' +
          '</div>' +
        '</div>' +

        descriptionCard(tpl) +

        '<div class="deck-detail-grid">' +
          '<div class="deck-preview-card">' +
            preview(tpl) +
            (Array.isArray(tpl.previews) && tpl.previews.length
              ? ''
              : '<div class="deck-preview-tools">' +
                  '<span class="deck-preview-hint">' + esc(t('deck.detail.noPreview')) + '</span>' +
                '</div>') +
          '</div>' +
          '<aside class="deck-side">' +
            '<div class="deck-side-card">' +
              '<div class="deck-side-title">' + esc(t('deck.detail.archetypes')) + '</div>' +
              archetypeRows(tpl) +
            '</div>' +
            '<div class="deck-side-card">' +
              '<div class="deck-side-title">' + esc(t('deck.detail.palette')) + '</div>' +
              palette(tpl) +
            '</div>' +
            '<div class="deck-side-card">' +
              '<div class="deck-side-title">' + esc(t('deck.detail.spec')) + '</div>' +
              specRows(tpl) +
            '</div>' +
          '</aside>' +
        '</div>' +
        parseDetail(tpl) +
      '</div>'
    );
  }

  window.DeckDetail = { render };
})();
