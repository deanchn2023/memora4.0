// ============================================================
// audioTranscript.js — 转写区渲染 / 搜索高亮 / 说话人筛选 / 行内编辑
//
// 纯 DOM 模块：不持有业务数据，由 AudioWorkspace 传入 segments。
// 挂 window.AudioTranscript。
// ============================================================
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function highlight(raw, q) {
    const text = String(raw || '');
    if (!q) return esc(text);
    const lower = text.toLowerCase();
    const ql = String(q).toLowerCase();
    let i = 0;
    let out = '';
    while (i <= text.length) {
      const idx = lower.indexOf(ql, i);
      if (idx < 0) { out += esc(text.slice(i)); break; }
      out += esc(text.slice(i, idx)) + '<mark class="aks-hit">' + esc(text.slice(idx, idx + q.length)) + '</mark>';
      i = idx + q.length;
      if (!ql.length) break;
    }
    return out;
  }

  const AudioTranscript = {
    _container: null,
    _onSeek: null,
    _onEdit: null,
    _onRenameSpeaker: null,
    _onAsk: null,
    _segments: null,
    _query: '',
    _matches: [],
    _active: -1,
    _filter: null,          // Set<speakerId> | null
    _translations: {},
    _selectMode: false,
    _selected: new Set(),
    _manualUntil: 0,
    _renderedIds: [],

    init(opts) {
      if (this._container) return;
      this._container = opts.container;
      this._onSeek = opts.onSeek || function () {};
      this._onEdit = opts.onEdit || function () {};
      this._onRenameSpeaker = opts.onRenameSpeaker || function () {};
      this._onAsk = opts.onAsk || function () {};
      const box = this._container;
      box.addEventListener('click', (e) => this._onClick(e));
      box.addEventListener('dblclick', (e) => this._onDblClick(e));
      box.addEventListener('contextmenu', (e) => this._onContextMenu(e));
      // 用户主动滚动后 5 秒内暂停自动跟随
      const mark = () => { this._manualUntil = Date.now() + 5000; };
      box.addEventListener('wheel', mark, { passive: true });
      box.addEventListener('touchmove', mark, { passive: true });
    },

    setData(segments) {
      this._segments = segments;
      this._active = -1;
      // 已持久化的单句译文随旁车一起恢复
      this._translations = (segments && segments.translations) || {};
      this._selected.clear();
      this.render();
    },

    setTranslations(map) {
      this._translations = map || {};
      this.render();
    },

    setFilter(ids) {
      this._filter = Array.isArray(ids) && ids.length ? new Set(ids) : null;
      this.render();
    },

    setSelectMode(on) {
      this._selectMode = !!on;
      if (!on) this._selected.clear();
      this.render();
    },

    getSelectedRange() {
      const utts = this._segments?.utterances || [];
      if (!utts.length) return null;
      const picked = utts.filter(u => this._selected.has(u.id));
      if (picked.length) {
        return {
          startMs: Math.min.apply(null, picked.map(u => u.startMs)),
          endMs: Math.max.apply(null, picked.map(u => u.endMs)),
          count: picked.length
        };
      }
      const active = utts[this._active];
      if (active) return { startMs: active.startMs, endMs: active.endMs, count: 1 };
      return null;
    },

    setQuery(q) {
      this._query = String(q || '').trim();
      this._matches = [];
      const ql = this._query.toLowerCase();
      if (ql) {
        (this._segments?.utterances || []).forEach((u, i) => {
          if (String(u.text || '').toLowerCase().includes(ql)) this._matches.push(i);
        });
      }
      this.render();
      return this._matches.length;
    },

    /** Enter：跳到下一个命中并返回其时间 */
    nextMatch(dir) {
      if (!this._matches.length) return null;
      const cur = this._active;
      let target;
      if (dir < 0) {
        const before = this._matches.filter(i => i < cur);
        target = before.length ? before[before.length - 1] : this._matches[this._matches.length - 1];
      } else {
        target = this._matches.find(i => i > cur);
        if (target == null) target = this._matches[0];
      }
      const u = this._segments.utterances[target];
      this.activate(target, { scroll: true });
      return u ? { startMs: u.startMs, index: target } : null;
    },

    activate(index, opts) {
      const rows = this._container ? this._container.querySelectorAll('.aks-utt') : [];
      rows.forEach((row, i) => row.classList.toggle('active', i === index));
      this._active = index;
      if (index < 0 || opts?.scroll === false) return;
      if (Date.now() < this._manualUntil) return;
      const row = rows[index];
      const box = this._container;
      if (!row || !box) return;
      const top = row.offsetTop;
      const height = row.offsetHeight;
      const viewTop = box.scrollTop;
      const viewBottom = viewTop + box.clientHeight;
      if (top < viewTop + 24 || top + height > viewBottom - 24) {
        box.scrollTo({ top: Math.max(0, top - box.clientHeight / 2), behavior: 'smooth' });
      }
    },

    clearActive() {
      this.activate(-1);
    },

    _visibleList() {
      const utts = this._segments?.utterances || [];
      if (!this._filter) return utts.map((u, i) => ({ u, i }));
      return utts.map((u, i) => ({ u, i })).filter(x => x.u.speakerId && this._filter.has(x.u.speakerId));
    },

    render() {
      const box = this._container;
      if (!box) return;
      const seg = this._segments;
      if (!seg || !seg.utterances.length) {
        box.innerHTML = '<div class="aks-empty">暂无转写内容。录音结束后会自动生成逐句转写。</div>';
        return;
      }
      const list = this._visibleList();
      if (!list.length) {
        box.innerHTML = '<div class="aks-empty">当前筛选下没有发言。</div>';
        return;
      }
      const html = list.map(({ u, i }) => {
        const spk = (seg.speakers || []).find(s => s.id === u.speakerId);
        const color = spk?.color || '#8e8e93';
        const label = spk?.label || '';
        const trans = this._translations[u.id];
        const checked = this._selected.has(u.id);
        return '<div class="aks-utt' + (u.edited ? ' edited' : '') + (checked ? ' selected' : '') +
          '" data-id="' + esc(u.id) + '" data-index="' + i + '" data-start="' + u.startMs + '">' +
          (this._selectMode
            ? '<input type="checkbox" class="aks-utt-check"' + (checked ? ' checked' : '') + ' aria-label="选择句子">'
            : '') +
          '<span class="aks-utt-time">' + window.AudioSidecar.fmtShort(u.startMs) + '</span>' +
          (label
            ? '<button type="button" class="aks-utt-speaker" title="双击重命名说话人">' +
              '<i style="background:' + esc(color) + '"></i>' + esc(label) + '</button>'
            : '<span class="aks-utt-speaker ghost"></span>') +
          '<div class="aks-utt-body">' +
            '<span class="aks-utt-text" title="双击提问 · 右键编辑">' + highlight(u.text, this._query) + '</span>' +
            (u.edited ? '<span class="aks-utt-badge">已校对</span>' : '') +
            (trans ? '<span class="aks-utt-trans">' + esc(trans) + '</span>' : '') +
          '</div>' +
        '</div>';
      }).join('');
      box.innerHTML = html;
      if (this._active >= 0) this.activate(this._active, { scroll: false });
      this._renderedIds = list.map(x => x.i);
    },

    _rowIndex(row) {
      return Number(row?.dataset.index);
    },

    _onClick(e) {
      const row = e.target.closest('.aks-utt');
      if (!row) return;
      const idx = this._rowIndex(row);
      const u = this._segments?.utterances?.[idx];
      if (!u) return;

      const spkBtn = e.target.closest('.aks-utt-speaker');
      if (spkBtn && u.speakerId) {
        // 单击说话人标签用于筛选（由 workbench 绑定）
        this._container.dispatchEvent(new CustomEvent('aks-speaker-click', {
          bubbles: true, detail: { speakerId: u.speakerId }
        }));
        return;
      }

      if (this._selectMode || e.target.closest('.aks-utt-check')) {
        this._selected.has(u.id) ? this._selected.delete(u.id) : this._selected.add(u.id);
        row.classList.toggle('selected', this._selected.has(u.id));
        const cb = row.querySelector('.aks-utt-check');
        if (cb) cb.checked = this._selected.has(u.id);
        return;
      }

      // 拖动选中文本时不触发播放
      const sel = document.getSelection();
      if (sel && sel.toString().trim() && sel.anchorNode && row.contains(sel.anchorNode)) return;

      this.activate(idx, { scroll: false });
      this._onSeek(u.startMs);
    },

    _onDblClick(e) {
      const row = e.target.closest('.aks-utt');
      if (!row || this._selectMode) return;
      if (e.target.closest('.aks-utt-speaker')) {
        const idx = this._rowIndex(row);
        const u = this._segments?.utterances?.[idx];
        if (u?.speakerId) this._onRenameSpeaker(u.speakerId);
        return;
      }
      if (!e.target.closest('.aks-utt-text')) return;
      const idx = this._rowIndex(row);
      const u = this._segments?.utterances?.[idx];
      if (u) this._onAsk(u, idx);
    },

    _onContextMenu(e) {
      const row = e.target.closest('.aks-utt');
      if (!row || this._selectMode) return;
      if (!e.target.closest('.aks-utt-text')) return;
      e.preventDefault();
      const idx = this._rowIndex(row);
      const u = this._segments?.utterances?.[idx];
      if (u) this._startEdit(row, u);
    },

    _startEdit(row, u) {
      const textEl = row.querySelector('.aks-utt-text');
      if (!textEl || row.querySelector('.aks-utt-edit')) return;
      const ta = document.createElement('textarea');
      ta.className = 'aks-utt-edit';
      ta.value = u.text;
      textEl.replaceWith(ta);
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);

      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        const value = ta.value.trim();
        if (commit && value && value !== u.text) this._onEdit(u.id, value);
        else this.render();
      };
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); finish(true); }
        if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      });
      ta.addEventListener('blur', () => finish(true));
    }
  };

  window.AudioTranscript = AudioTranscript;
})();
