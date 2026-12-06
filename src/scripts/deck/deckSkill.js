/**
 * DeckCraft 技能选择器（输入 / 下拉，支持手写）
 *
 * 状态来自 DeckView.state：skills / skillsLoaded / skill；
 * 选择结果写回 state.skill，提交任务时由主进程拼成 /技能名 前缀。
 */
(function () {
  'use strict';

  const { esc } = window.DeckUtil;
  const t = (key, params) => window.DeckI18n.t(key, params);

  function queryOf(value) {
    return String(value || '').replace(/^\//, '').trim().toLowerCase();
  }

  function matches(skill, q) {
    if (!q) return true;
    const hay = `${skill.name} ${skill.displayName || ''} ${skill.description || ''}`.toLowerCase();
    return hay.includes(q);
  }

  function filtered(state, filter) {
    const list = Array.isArray(state.skills) ? state.skills : [];
    const q = queryOf(filter);
    const result = q ? list.filter((s) => matches(s, q)) : list.slice();
    if (!q && state.skill) {
      const idx = result.findIndex((s) => s.name === state.skill);
      if (idx > 0) result.unshift(result.splice(idx, 1)[0]);
    }
    return result.slice(0, 40);
  }

  function item(skill, active) {
    const tags = [];
    if (skill.ppt) tags.push(`<span class="deck-skill-tag ppt">${esc(t('deck.skill.pptTag'))}</span>`);
    tags.push(`<span class="deck-skill-tag">${esc(skill.source === 'user' ? t('deck.skill.userTag') : t('deck.skill.officialTag'))}</span>`);
    if (skill.usage) tags.push(`<span class="deck-skill-tag usage">${esc(t('deck.skill.usage', { n: skill.usage }))}</span>`);
    return (
      '<button type="button" class="deck-skill-item' + (active ? ' is-active' : '') +
        '" data-deck-skill-pick="' + esc(skill.name) + '">' +
        '<span class="deck-skill-item-name">' + esc(skill.displayName || skill.name) + tags.join('') + '</span>' +
        (skill.description
          ? '<span class="deck-skill-item-desc">' + esc(skill.description) + '</span>'
          : '') +
      '</button>'
    );
  }

  function menuHtml(state, filter) {
    if (!state.skillsLoaded) return '<div class="deck-skill-empty">' + esc(t('deck.skill.loading')) + '</div>';
    const list = filtered(state, filter || '');
    const items = [
      '<button type="button" class="deck-skill-item' + (state.skill ? '' : ' is-active') +
        '" data-deck-skill-pick=""><span class="deck-skill-item-name">' +
        esc(t('deck.skill.none')) + '</span></button>'
    ];
    if (!list.length) {
      items.push('<div class="deck-skill-empty">' + esc(t('deck.skill.noMatch')) + '</div>');
    } else {
      for (const skill of list) items.push(item(skill, skill.name === state.skill));
    }
    return items.join('');
  }

  function render(state, disabled) {
    return (
      '<div class="deck-skill" data-deck-skill>' +
        '<label class="deck-field deck-skill-field">' +
          '<span>' + esc(t('deck.skill.label')) + '</span>' +
          '<div class="deck-skill-input-wrap">' +
            '<input type="text" data-deck-field="skill" autocomplete="off" value="' + esc(state.skill || '') +
              '" placeholder="' + esc(t('deck.skill.ph')) + '"' + (disabled ? ' disabled' : '') + '>' +
            '<button type="button" class="deck-skill-toggle" data-deck-skill-toggle="1"' + (disabled ? ' disabled' : '') +
              ' aria-label="' + esc(t('deck.skill.label')) + '">▾</button>' +
          '</div>' +
        '</label>' +
        '<div class="deck-skill-menu hidden" data-deck-skill-menu>' + menuHtml(state) + '</div>' +
        '<div class="deck-skill-hint">' + esc(t('deck.skill.hint')) + '</div>' +
      '</div>'
    );
  }

  function menuOf(container) {
    return container.querySelector('[data-deck-skill-menu]');
  }

  function wrapOf(container) {
    return container.querySelector('[data-deck-skill]');
  }

  function open(container, state, filter) {
    const menu = menuOf(container);
    if (!menu) return;
    menu.innerHTML = menuHtml(state, filter);
    menu.classList.remove('hidden');
    menu.classList.remove('is-up');
    const wrap = wrapOf(container);
    if (wrap) wrap.classList.add('is-open');
    // 下方空间不足时向上展开，避免被 .deck-work 滚动容器裁掉
    const scroller = container.querySelector('.deck-work');
    const anchor = wrap && wrap.querySelector('.deck-skill-input-wrap');
    if (scroller && anchor) {
      const bound = scroller.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      const below = bound.bottom - rect.bottom - 8;
      const above = rect.top - bound.top - 8;
      if (below < menu.offsetHeight && above > below) menu.classList.add('is-up');
    }
  }

  function close(container) {
    const menu = menuOf(container);
    if (menu) menu.classList.add('hidden');
    const wrap = wrapOf(container);
    if (wrap) wrap.classList.remove('is-open');
  }

  /** 在 Deck 视图容器上做一次性事件委托 */
  function bind(container, getState, onChange) {
    if (!container || container.__deckSkillBound) return;
    container.__deckSkillBound = true;

    container.addEventListener('focusin', (e) => {
      if (!e.target.closest('[data-deck-field="skill"]')) return;
      open(container, getState());
    });

    container.addEventListener('click', (e) => {
      const input = container.querySelector('[data-deck-field="skill"]');
      const locked = input && input.disabled;
      if (e.target.closest('[data-deck-skill-toggle]')) {
        if (locked) return;
        const menu = menuOf(container);
        if (menu && menu.classList.contains('hidden')) open(container, getState());
        else close(container);
        return;
      }
      const pick = e.target.closest('[data-deck-skill-pick]');
      if (pick) {
        if (locked) return;
        const name = pick.getAttribute('data-deck-skill-pick') || '';
        onChange(name);
        if (input) input.value = name;
        close(container);
        return;
      }
      if (!e.target.closest('[data-deck-skill]')) close(container);
    });

    container.addEventListener('input', (e) => {
      if (!e.target.closest('[data-deck-field="skill"]')) return;
      onChange(e.target.value);
      open(container, getState(), e.target.value);
    });

    container.addEventListener('keydown', (e) => {
      if (!e.target.closest('[data-deck-field="skill"]')) return;
      const menu = menuOf(container);
      const isOpen = menu && !menu.classList.contains('hidden');
      if (e.key === 'Escape') {
        if (isOpen) {
          e.preventDefault();
          close(container);
        }
        return;
      }
      if (e.key === 'Enter' && isOpen) {
        const raw = String(e.target.value || '').trim().replace(/^\/+/, '');
        const picks = [...menu.querySelectorAll('[data-deck-skill-pick]')]
          .filter((b) => b.getAttribute('data-deck-skill-pick'));
        const exact = picks.find((b) => (b.getAttribute('data-deck-skill-pick') || '').toLowerCase() === raw.toLowerCase());
        e.preventDefault();
        if (exact) exact.click();
        else if (picks.length && raw) picks[0].click();
        else close(container);
      }
    });
  }

  window.DeckSkill = { render, bind, queryOf };
})();
