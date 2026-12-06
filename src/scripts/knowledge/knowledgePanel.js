// ============================================================
// knowledgePanel.js — 知识跟随答案卡片 / 抽屉渲染
//
// 采集页宿主：右栏 #vcAnswersList；详情页宿主：抽屉 .kf-drawer。
// 只负责 DOM，不发起 DSH 请求；由 KnowledgeFollow 驱动。
// ============================================================
(function () {
  'use strict';

  function t(key, fallback, params) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback, params);
    }
    return fallback || key;
  }

  var STATUS_LABEL = {
    queued: '排队中',
    streaming: '回答中',
    done: '已完成',
    error: '失败',
    timeout: '回答超时',
    aborted: '已中止'
  };
  var ESC_RE = /[&<>"']/g;
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function esc(s) {
    return String(s == null ? '' : s).replace(ESC_RE, function (c) { return ESC_MAP[c]; });
  }

  function nl2br(s) {
    return esc(s).replace(/\n/g, '<br>');
  }

  function fmtTime(ms) {
    var t = Math.max(0, Math.round(Number(ms) || 0));
    var m = Math.floor(t / 60000);
    var s = Math.floor((t % 60000) / 1000);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  var KnowledgePanel = {
    _host: null,
    _countEl: null,
    _hintEl: null,
    _drawerEl: null,
    _mode: 'capture',
    _actions: {},
    _cards: new Map(),
    _order: [],
    _boundClick: null,
    _boundKeydown: null,
    _boundFocusOut: null,

    attach(opts) {
      this.detach();
      var o = opts || {};
      this._host = o.host || null;
      this._countEl = o.countEl || null;
      this._hintEl = o.hintEl || null;
      this._drawerEl = o.drawerEl || null;
      this._mode = o.mode === 'workspace' ? 'workspace' : 'capture';
      this._actions = o.actions || {};
      if (this._host) {
        this._host.innerHTML = '';
        this._boundClick = this._onClick.bind(this);
        this._boundKeydown = this._onKeydown.bind(this);
        this._boundFocusOut = this._onFocusOut.bind(this);
        this._host.addEventListener('click', this._boundClick);
        this._host.addEventListener('keydown', this._boundKeydown);
        this._host.addEventListener('focusout', this._boundFocusOut);
      }
      this._updateCount();
    },

    detach() {
      if (this._host) {
        if (this._boundClick) this._host.removeEventListener('click', this._boundClick);
        if (this._boundKeydown) this._host.removeEventListener('keydown', this._boundKeydown);
        if (this._boundFocusOut) this._host.removeEventListener('focusout', this._boundFocusOut);
      }
      this._boundClick = null;
      this._boundKeydown = null;
      this._boundFocusOut = null;
      this._host = null;
      this._countEl = null;
      this._hintEl = null;
      this._drawerEl = null;
      this._cards.clear();
      this._order = [];
      this._actions = {};
    },

    setDrawerOpen(open) {
      if (this._drawerEl) this._drawerEl.classList.toggle('hidden', !open);
    },

    setHint(text, tone) {
      if (!this._hintEl) return;
      this._hintEl.textContent = text || '';
      this._hintEl.classList.toggle('on', tone === 'on');
      this._hintEl.classList.toggle('warn', tone === 'warn');
    },

    /** 新建或更新卡片；返回卡片当前数据 */
    upsert(card) {
      if (!card || !card.id || !this._host) return null;
      var cur = this._cards.get(card.id);
      if (cur) {
        Object.assign(cur.data, card);
        this._renderCard(cur);
        return cur.data;
      }
      var data = Object.assign({
        mode: 'manual',
        question: '',
        answer: '',
        status: 'queued',
        startMs: 0,
        sources: [],
        createdAt: new Date().toISOString()
      }, card);
      var el = document.createElement('article');
      el.className = 'kf-card';
      el.dataset.id = data.id;
      el.innerHTML =
        '<header class="kf-card-head">' +
          '<span class="kf-mode' + (data.mode === 'auto' ? ' auto' : '') + '">' +
            (data.mode === 'auto' ? t('kf.mode.auto', '自动') : t('kf.mode.manual', '手动')) + '</span>' +
          '<span class="kf-time">' + fmtTime(data.startMs) + '</span>' +
          '<span class="kf-status queued">' + t('kf.status.queued', '排队中') + '</span>' +
        '</header>' +
        '<div class="kf-question"></div>' +
        '<div class="kf-answer"></div>' +
        '<div class="kf-sources"></div>' +
        '<div class="kf-actions"></div>';
      var item = { data: data, el: el };
      this._cards.set(data.id, item);
      this._host.insertBefore(el, this._host.firstChild);
      this._order.unshift(data.id);
      this._renderCard(item);
      this._updateCount();
      return data;
    },

    update(id, patch) {
      var item = this._cards.get(id);
      if (!item) return;
      Object.assign(item.data, patch || {});
      this._renderCard(item);
    },

    remove(id) {
      var item = this._cards.get(id);
      if (!item) return;
      item.el.remove();
      this._cards.delete(id);
      this._order = this._order.filter(x => x !== id);
      this._updateCount();
    },

    get(id) {
      return this._cards.get(id)?.data || null;
    },

    /** 批量渲染（详情页抽屉回放历史） */
    renderAnswers(list) {
      if (!this._host) return;
      this._host.innerHTML = '';
      this._cards.clear();
      this._order = [];
      // 卡片按 upsert 头插渲染：先按时间升序插入，最终呈时间倒序（最新在最上）
      var arr = Array.isArray(list) ? list.slice().sort((a, b) => (a.startMs || 0) - (b.startMs || 0)) : [];
      arr.forEach(a => this.upsert(a));
      this._updateCount();
    },

    _updateCount() {
      if (this._countEl) this._countEl.textContent = String(this._cards.size);
    },

    _renderCard(item) {
      var d = item.data;
      var el = item.el;
      el.dataset.status = d.status;
      var mode = el.querySelector('.kf-mode');
      mode.textContent = d.mode === 'auto' ? t('kf.mode.auto', '自动') : t('kf.mode.manual', '手动');
      mode.classList.toggle('auto', d.mode === 'auto');
      el.querySelector('.kf-time').textContent = fmtTime(d.startMs);
      var st = el.querySelector('.kf-status');
      st.className = 'kf-status ' + d.status;
      st.textContent = t('kf.status.' + d.status, STATUS_LABEL[d.status] || d.status);
      var editable = d.status === 'done' || d.status === 'error' || d.status === 'timeout';
      el.querySelector('.kf-question').innerHTML =
        '<span class="kf-q-prefix">' + esc(t('kf.questionPrefix', 'Q：')) + '</span>' +
        '<span class="kf-q-text' + (editable ? ' is-editable' : '') + '"' +
        (editable ? ' title="' + esc(t('kf.questionEditHint', '点击修改问题，回车重新生成')) + '"' : '') +
        '>' + esc(d.question) + '</span>';

      var ans = el.querySelector('.kf-answer');
      if (d.status === 'error' || d.status === 'timeout' || d.status === 'aborted') {
        ans.innerHTML = '<span class="kf-error">' +
          esc(d.error || t('kf.status.' + d.status, STATUS_LABEL[d.status])) + '</span>';
      } else if (!d.answer && d.status !== 'done') {
        ans.innerHTML = '<span class="kf-typing">' + t('kf.answerPreparing', '正在整理答案…') + '</span>';
      } else {
        ans.innerHTML = nl2br(d.answer || t('kf.answerEmpty', '资料中未提及。'));
      }

      // 来源只在答案落定后展示：检索先于回答完成，若在「排队中/整理中」就列出，
      // 会被误认为 AI 已参考这些资料作答；结论为「资料中未提及」时也不展示无关资料
      var src = el.querySelector('.kf-sources');
      var sources = Array.isArray(d.sources) ? d.sources : [];
      var showSources = d.status === 'done' && sources.length &&
        String(d.answer || '').indexOf('资料中未提及') < 0;
      src.innerHTML = showSources
        ? '<span class="kf-src-label">' + t('kf.sourceLabel', '来源') + '</span>' + sources.map((s, i) =>
            '<button type="button" class="kf-src" data-act="source" data-src="' + i + '" title="' +
            esc(s.title || '') + '">' + t('kf.sourceN', '[来源{n}]', { n: i + 1 }) + ' ' +
            esc(s.title || t('kf.untitled', '未命名笔记')) + '</button>'
          ).join('')
        : '';

      var acts = el.querySelector('.kf-actions');
      var buttons = [];
      if (d.status === 'done' && d.answer) {
        buttons.push(['saveNote', t('kf.act.saveNote', '存笔记')]);
        if (this._actions.onCreateTask) buttons.push(['task', t('kf.act.task', '转待办')]);
        buttons.push(['locate', t('kf.act.locate', '定位')]);
        if (this._actions.onRegenerate) buttons.push(['regen', t('kf.act.regen', '重新生成')]);
      }
      if (d.status === 'error' || d.status === 'timeout') {
        buttons.push(['retry', t('kf.act.retry', '重试')]);
      }
      if (this._mode === 'workspace' && this._actions.onDelete) {
        buttons.push(['delete', t('kf.act.delete', '删除')]);
      }
      acts.innerHTML = buttons.map(b =>
        '<button type="button" class="kf-act" data-act="' + b[0] + '">' + b[1] + '</button>'
      ).join('');
    },

    _questionCard(el) {
      var cardEl = el && el.closest ? el.closest('.kf-card') : null;
      var id = cardEl && cardEl.dataset.id;
      return id ? (this._cards.get(id)?.data || null) : null;
    },

    _beginQuestionEdit(el, e) {
      if (!el || el.isContentEditable) return;
      var data = this._questionCard(el);
      if (!data) return;
      if (data.status !== 'done' && data.status !== 'error' && data.status !== 'timeout') return;
      el.dataset.origin = String(data.question || '');
      el.contentEditable = 'true';
      el.classList.add('is-editing');
      el.focus();
      try {
        if (e && typeof e.clientX === 'number' && document.caretRangeFromPoint) {
          var range = document.caretRangeFromPoint(e.clientX, e.clientY);
          var sel = window.getSelection();
          if (range && sel && el.contains(range.startContainer)) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
      } catch (_) { /* 光标定位失败时落在内容末尾 */ }
    },

    _commitQuestion(el, regenerate) {
      if (!el || !el.isContentEditable) return;
      var data = this._questionCard(el);
      var origin = el.dataset.origin || '';
      delete el.dataset.origin;
      el.contentEditable = 'false';
      el.classList.remove('is-editing');
      if (!data) return;
      var text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text === origin) {
        el.textContent = origin;
        return;
      }
      data.question = text;
      el.textContent = text;
      this.update(data.id, { question: text });
      if (this._actions.onEditQuestion) {
        this._actions.onEditQuestion(data, !!regenerate);
      }
    },

    _onKeydown(e) {
      var q = e.target && e.target.closest ? e.target.closest('.kf-q-text') : null;
      if (!q || !q.isContentEditable) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this._commitQuestion(q, true);
        q.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        q.textContent = q.dataset.origin || '';
        delete q.dataset.origin;
        q.contentEditable = 'false';
        q.classList.remove('is-editing');
        q.blur();
      }
    },

    _onFocusOut(e) {
      var q = e.target && e.target.closest ? e.target.closest('.kf-q-text') : null;
      if (!q || !q.isContentEditable) return;
      this._commitQuestion(q, false);
    },

    _onClick(e) {
      var q = e.target.closest ? e.target.closest('.kf-q-text') : null;
      if (q && this._host && this._host.contains(q)) {
        this._beginQuestionEdit(q, e);
        return;
      }
      var btn = e.target.closest('[data-act]');
      if (!btn || !this._host || !this._host.contains(btn)) return;
      var cardEl = btn.closest('.kf-card');
      var id = cardEl?.dataset.id;
      var data = id ? this._cards.get(id)?.data : null;
      if (!data) return;
      var act = btn.dataset.act;
      if (act === 'source') {
        var s = (data.sources || [])[Number(btn.dataset.src)];
        if (s && this._actions.onOpenSource) this._actions.onOpenSource(data, s);
        return;
      }
      var fn = this._actions[{
        saveNote: 'onSaveNote',
        task: 'onCreateTask',
        locate: 'onLocate',
        regen: 'onRegenerate',
        retry: 'onRetry',
        delete: 'onDelete'
      }[act]];
      if (typeof fn === 'function') fn(data);
    }
  };

  window.KnowledgePanel = KnowledgePanel;
})();
