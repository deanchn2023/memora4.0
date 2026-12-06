/**
 * DeckCraft 素材列表与用途编辑
 *
 * 用途（role）随任务持久化；重新打开任务时可恢复素材与用途。
 */
(function () {
  'use strict';

  const { esc, fmtSize } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);
  const ROLES = ['auto', 'ppt', 'reference', 'logo', 'image', 'data'];

  function extOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
    return (m ? m[1] : 'file').toUpperCase().slice(0, 4);
  }

  function roleLabel(role) {
    return t('deck.role.' + (ROLES.includes(role) ? role : 'auto'));
  }

  function lockedOf(state) {
    return !!(window.DeckWorkbench && window.DeckWorkbench.isActive(state.currentJob));
  }

  function row(m, i, locked) {
    const role = ROLES.includes(m.role) ? m.role : 'auto';
    return (
      '<div class="deck-material-row">' +
        '<span class="deck-material-ext">' + esc(extOf(m.name)) + '</span>' +
        '<span class="deck-material-name">' + esc(m.name || '') +
          '<em>' + esc(fmtSize(m.size)) + '</em></span>' +
        '<label class="deck-material-role">' +
          '<span>' + esc(t('deck.material.role')) + '</span>' +
          '<select data-deck-material-role="' + i + '"' + (locked ? ' disabled' : '') + '>' +
            ROLES.map((r) => '<option value="' + r + '"' + (r === role ? ' selected' : '') + '>' +
              esc(roleLabel(r)) + '</option>').join('') +
          '</select>' +
        '</label>' +
        (locked ? '' : '<button type="button" class="deck-material-x" data-deck-remove-material="' + i +
          '" aria-label="remove">×</button>') +
      '</div>'
    );
  }

  function render(state) {
    const list = Array.isArray(state.materials) ? state.materials : [];
    if (!list.length) return '';
    const locked = lockedOf(state);
    return (
      '<div class="deck-materials">' +
        list.map((m, i) => row(m, i, locked)).join('') +
        '<div class="deck-material-hint">' + esc(t('deck.material.hint')) + '</div>' +
      '</div>'
    );
  }

  let bound = false;
  let getStateRef = null;

  function bind(container, getState) {
    getStateRef = getState;
    if (bound) return;
    bound = true;
    container.addEventListener('change', (e) => {
      const select = e.target.closest('[data-deck-material-role]');
      if (!select || !getStateRef) return;
      const state = getStateRef();
      const index = Number(select.getAttribute('data-deck-material-role'));
      const item = (state.materials || [])[index];
      if (!item) return;
      item.role = ROLES.includes(select.value) ? select.value : 'auto';
    });
  }

  window.DeckMaterials = { render, bind, ROLES, roleLabel };
})();
