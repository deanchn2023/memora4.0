// ============================================================
// audioWorkspace.js — 语音工作台编排层（双栏详情页）
//
// 职责：加载 note + 旁车 v2，装配播放器 / 转写 / 章节 / 摘要 / 导出，
// 处理 Tab、搜索、说话人筛选与重命名、待办转任务、片段、翻译。
// 挂 window.AudioWorkspace；App.openAudioKnowledge 优先委托本模块。
// ============================================================
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const AudioWorkspace = {
    _root: null,
    _note: null,
    _noteId: null,
    _segments: null,
    _bound: false,
    _summarizing: false,
    _tab: 'transcript',
    _prefs: { skipSilence: false, sentenceLoop: false },

    /** App.openAudioKnowledge 的委托入口 */
    async open(noteId, opts) {
      const E = window.electronAPI;
      if (!E?.notebookGetNote) return;
      window.AudioWorkspaceActions?.closeMoreMenu?.();
      const res = await E.notebookGetNote(noteId);
      const note = res?.note;
      if (!note) return;

      this._ensureDom();
      this._note = note;
      this._noteId = noteId;
      const seg = await window.AudioSidecar.load(note);
      this._segments = seg;

      const App = window.App;
      if (App) {
        App._akNote = note;
        App._akNoteId = noteId;
        App._akParentAudioId = note.parentAudioId || null;
        App._viewBeforeAudio = (App._currentViewName && App._currentViewName !== 'audio')
          ? App._currentViewName : 'notebook';
      }

      this._fillHeader(note);
      await window.AudioPlayer.setData(note, seg);
      window.AudioTranscript.setData(seg);
      window.AudioTranslate?.renderLanguage?.(this);
      window.AudioPlayerPrefs.restore(this);
      this._renderSpeakers();
      this._renderChapters();
      this._renderSummary();
      this._renderAppend(note);
      window.AudioQaHistory?.mount(this, note, seg);

      this.switchTab(opts?.tab || this._tab || 'transcript');
      this._showView();
      if (note.audioPath) this._loadWave(note.audioPath);
      else window.AudioPlayer.setPeaks(null);
    },

    switchTab(name) {
      this._tab = name || 'transcript';
      this._root?.querySelectorAll('[data-aks-tab]').forEach(t =>
        t.classList.toggle('active', t.dataset.aksTab === this._tab));
      ['transcript', 'summary', 'outline', 'qa'].forEach(n => {
        document.getElementById('aksPanel' + n[0].toUpperCase() + n.slice(1))
          ?.classList.toggle('hidden', n !== this._tab);
      });
      if (this._tab === 'summary') this._maybeGenerateSummary();
      if (this._tab === 'qa') window.AudioQaHistory?.refresh(this);
    },

    /* ---------------- DOM ---------------- */
    _ensureDom() {
      const host = document.getElementById('audioKnowledgeView');
      if (!host || document.getElementById('aksRoot')) { this._root = document.getElementById('aksRoot'); return; }
      const root = document.createElement('div');
      root.id = 'aksRoot';
      root.className = 'aks-root';
      root.innerHTML = window.AudioWorkspaceDom.template();
      host.appendChild(root);
      this._root = root;
      this._bindEvents();
    },

    _bindEvents() {
      if (this._bound) return;
      this._bound = true;
      const R = this._root;
      R.querySelector('#aksBack').addEventListener('click', () => this.close());
      R.querySelector('#aksTitle').addEventListener('change', () => this._saveTitle());
      R.querySelector('#aksTitle').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
      });
      R.querySelectorAll('[data-aks-tab]').forEach(t =>
        t.addEventListener('click', () => this.switchTab(t.dataset.aksTab)));
      R.querySelector('#aksSearchBtn').addEventListener('click', () => this._toggleSearch(true));
      R.querySelector('#aksSearchClose').addEventListener('click', () => this._toggleSearch(false));
      R.querySelector('#aksSearchPrev').addEventListener('click', () => this._jumpMatch(-1));
      R.querySelector('#aksSearchNext').addEventListener('click', () => this._jumpMatch(1));
      let timer = 0;
      R.querySelector('#aksSearchInput').addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const n = window.AudioTranscript.setQuery(R.querySelector('#aksSearchInput').value);
          R.querySelector('#aksSearchCount').textContent = n + ' 处';
        }, 100);
      });
      R.querySelector('#aksSearchInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this._jumpMatch(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') this._toggleSearch(false);
      });
      R.querySelector('#aksExportBtn').addEventListener('click', (e) => {
        window.AudioExport.openMenu(e.currentTarget, (format) => this._export(format));
      });
      R.querySelector('#aksMoreBtn').addEventListener('click', (e) =>
        window.AudioWorkspaceActions.openMoreMenu(this, e.currentTarget));
      R.querySelector('#aksSummaryGen').addEventListener('click', () => this._generateSummary(true));
      R.querySelector('#aksSkipSilence').addEventListener('change', (e) =>
        window.AudioPlayerPrefs.setSkipSilence(this, e.target.checked));
      R.querySelector('#aksSentenceLoop').addEventListener('change', (e) =>
        window.AudioPlayerPrefs.setLoop(this, e.target.checked));
      R.querySelector('#aksAppendBtn').addEventListener('click', () =>
        window.AudioWorkspaceActions.appendRecord(this));
      R.querySelector('#aksQaDrawerClose').addEventListener('click', () =>
        window.KnowledgePanel?.setDrawerOpen(false));
      R.querySelector('#aksTranscript').addEventListener('aks-speaker-click', (e) => {
        this._toggleSpeakerFilter(e.detail.speakerId);
      });
      R.addEventListener('keydown', (e) => this._onKeydown(e));

      window.AudioTranscript.init({
        container: R.querySelector('#aksTranscript'),
        onSeek: (ms) => window.AudioPlayer.seekMs(ms, true),
        onEdit: (id, text) => this._editUtterance(id, text),
        onRenameSpeaker: (id) => this._renameSpeaker(id),
        onAsk: (u, idx) => window.AudioTranslate?.askOrTranslate?.(this, u, idx) ||
          window.KnowledgeFollow?.ask?.({
            utterance: u,
            contextUtterances: (this._segments?.utterances || []).slice(Math.max(0, idx - 6), idx)
          })
      });
      window.AudioPlayer.init({
        audio: R.querySelector('#aksAudio'),
        waveCanvas: R.querySelector('#aksWave'),
        els: {
          cur: R.querySelector('#aksCur'), total: R.querySelector('#aksTotal'),
          progress: R.querySelector('#aksProgress'), fill: R.querySelector('#aksFill'),
          thumb: R.querySelector('#aksThumb'), btnPlay: R.querySelector('#aksPlay'),
          btnRewind: R.querySelector('#aksRewind'), btnForward: R.querySelector('#aksForward'),
          btnSpeed: R.querySelector('#aksSpeed')
        },
        onState: (playing) => {
          const btn = R.querySelector('#aksPlay');
          if (btn) { btn.textContent = playing ? '❚❚' : '▶'; btn.classList.toggle('playing', playing); }
        },
        onActive: (idx) => {
          window.AudioTranscript.activate(idx, { scroll: true });
          window.AudioPlayerPrefs.rearmLoop(this, idx);
          const u = this._segments?.utterances?.[idx];
          if (u) window.AudioChapters.setActiveByMs(document.getElementById('aksChapters'), u.startMs);
        }
      });
    },

    _onKeydown(e) {
      const tag = (e.target.tagName || '').toLowerCase();
      const editing = tag === 'input' || tag === 'textarea' || e.target.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault(); this._toggleSearch(true); return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        document.getElementById('aksExportBtn')?.click(); return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        window.AudioPlayerPrefs.setLoop(this, !this._prefs.sentenceLoop);
        return;
      }
      if (e.key === ' ' && !editing) {
        e.preventDefault();
        window.AudioPlayer.toggle();
      }
    },

    _showView() {
      const host = document.getElementById('audioKnowledgeView');
      ['calendarView','notebookView','knowledgeView','documentsView','insightView','aiAssistantView']
        .forEach(id => document.getElementById(id)?.classList.add('hidden'));
      document.getElementById('taskComposeView')?.classList.add('hidden');
      host?.classList.remove('hidden');
      host?.classList.add('aks-active');
      document.querySelectorAll('.view-tab').forEach(t => t.classList.remove('active'));
      const dn = document.querySelector('.date-navigator');
      if (dn) dn.style.display = 'none';
      window.App?._setCurrentViewName?.('audio');
    },

    async close() {
      window.AudioWorkspaceActions?.closeMoreMenu?.();
      window.AudioPlayer.pause();
      const host = document.getElementById('audioKnowledgeView');
      host?.classList.remove('aks-active');
      const App = window.App;
      if (!App) return;
      App._akNote = this._note;
      App._akNoteId = this._noteId;
      App._akParentAudioId = this._note?.parentAudioId || null;
      await App._hideAudioKnowledge();
    },

    /* ---------------- 数据渲染 ---------------- */
    _fillHeader(note) {
      const title = document.getElementById('aksTitle');
      if (title) title.value = note.title || '';
    },

    _renderSpeakers() {
      const box = document.getElementById('aksSpeakers');
      if (!box) return;
      const speakers = this._segments?.speakers || [];
      if (!speakers.length) { box.innerHTML = ''; return; }
      const active = window.AudioTranscript._filter;
      box.innerHTML = '<button type="button" class="aks-spk all' + (!active ? ' active' : '') +
        '" data-spk="">全部</button>' + speakers.map(s =>
        '<button type="button" class="aks-spk' + (active && active.has(s.id) ? ' active' : '') +
        '" data-spk="' + esc(s.id) + '" style="--spk:' + esc(s.color) + '" ' +
        'title="点击筛选 · 双击重命名"><i></i>' + esc(s.label) + '</button>').join('');
      box.querySelectorAll('[data-spk]').forEach(btn => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.spk;
          if (id) this._toggleSpeakerFilter(id);
          else { window.AudioTranscript.setFilter(null); this._renderSpeakers(); }
        });
        btn.addEventListener('dblclick', (e) => {
          e.preventDefault();
          const id = btn.dataset.spk;
          if (id) this._renameSpeaker(id);
        });
      });
    },

    _toggleSpeakerFilter(id) {
      const cur = window.AudioTranscript._filter;
      const set = new Set(cur ? Array.from(cur) : []);
      set.has(id) ? set.delete(id) : set.add(id);
      window.AudioTranscript.setFilter(set.size ? Array.from(set) : null);
      this._renderSpeakers();
    },

    _renderChapters() {
      const box = document.getElementById('aksChapters');
      window.AudioChapters.render(box, this._segments, {
        onJump: (ms) => window.AudioPlayer.seekMs(ms, true),
        onGenerate: () => this._generateChapters()
      });
      window.AudioChapters.renderOutline(document.getElementById('aksOutline'), this._segments, {
        onJump: (ms) => window.AudioPlayer.seekMs(ms, true),
        onGenerate: () => this._generateChapters()
      });
    },

    _renderSummary() {
      window.AudioSummary.render(document.getElementById('aksSummary'), this._note, {
        utterances: this._segments?.utterances || [],
        onJump: (ms) => window.AudioPlayer.seekMs(ms, true),
        onCreateTask: (todo) => this._createTask(todo)
      });
    },

    async _renderAppend(note) {
      const box = document.getElementById('aksAppendList');
      if (!box) return;
      const ids = Array.isArray(note.appendAudioIds) ? note.appendAudioIds : [];
      box.innerHTML = '';
      if (!ids.length) {
        box.innerHTML = '<p class="aks-append-empty">还没有追加录音。</p>';
        return;
      }
      for (const id of ids) {
        let item = null;
        try { item = (await window.electronAPI.notebookGetNote(id))?.note; } catch (_) {}
        if (!item) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'aks-append-item';
        btn.innerHTML = '<span>🎧 ' + esc(item.title || '追加录音') + '</span>' +
          '<span class="aks-append-time">' + (item.createdAt ? new Date(item.createdAt).toLocaleDateString('zh-CN') : '') + '</span>';
        btn.addEventListener('click', () => this.open(id));
        box.appendChild(btn);
      }
    },

    async _loadWave(audioPath) {
      const res = await window.electronAPI?.audioWaveform?.({ audioPath });
      if (res?.success && Array.isArray(res.peaks)) window.AudioPlayer.setPeaks(res.peaks);
      else window.AudioPlayer.setPeaks(null);
    },

    /* ---------------- 编辑与保存 ---------------- */
    async _saveSegments(extraNote) {
      const res = await window.AudioSidecar.save(this._note, this._segments);
      if (extraNote) {
        try { await window.electronAPI.notebookUpdateNote(this._noteId, extraNote); } catch (_) {}
      }
      return res;
    },

    async _saveTitle() {
      const value = String(document.getElementById('aksTitle')?.value || '').trim();
      if (!value || value === this._note?.title) return;
      this._note.title = value;
      try { await window.electronAPI.notebookUpdateNote(this._noteId, { title: value }); } catch (_) {}
      this._toast('标题已保存');
    },

    async _editUtterance(id, text) {
      const u = (this._segments?.utterances || []).find(x => x.id === id);
      if (!u) return;
      u.text = text;
      u.edited = true;
      await this._saveSegments();
      window.AudioTranscript.render();
      this._toast('已保存校对');
    },

    async _renameSpeaker(speakerId) {
      const spk = (this._segments?.speakers || []).find(s => s.id === speakerId);
      if (!spk) return;
      const label = (window.prompt('重命名说话人（全局生效）', spk.label) || '').trim();
      if (!label || label === spk.label) return;
      spk.label = label.slice(0, 24);
      await this._saveSegments();
      this._renderSpeakers();
      window.AudioTranscript.render();
      this._renderSummary();
      this._toast('说话人已重命名');
    },

    async _generateChapters() {
      const status = document.getElementById('aksSummaryStatus');
      this._toast('正在生成章节大纲…');
      try {
        const res = await window.AudioChapters.generate(this._noteId, this._segments);
        if (!res?.success) { this._toast('章节生成失败：' + (res?.error || '未知错误')); return; }
        this._segments.chapters = res.chapters || [];
        await this._saveSegments({ audioChapterCount: this._segments.chapters.length });
        this._renderChapters();
        if (status) status.textContent = '';
        this._toast(this._segments.chapters.length
          ? '已生成 ' + this._segments.chapters.length + ' 个章节'
          : '录音较短，未生成章节');
      } catch (e) {
        this._toast('章节生成失败：' + e.message);
      }
    },

    async _maybeGenerateSummary() {
      if (!this._note) return;
      if (this._note.aiSummaryStruct && typeof this._note.aiSummaryStruct === 'object') {
        this._renderSummary();
        return;
      }
      let enabled = true;
      try {
        const cfg = await window.electronAPI.recsummaryGetConfig();
        enabled = cfg?.enabled !== false;
      } catch (_) {}
      if (!enabled) {
        document.getElementById('aksSummary').innerHTML =
          '<div class="aks-empty"><p>摘要总结已关闭，可在「设置 → 录音摘要总结」中开启。</p></div>';
        return;
      }
      this._generateSummary(false);
    },

    async _generateSummary(force) {
      if (this._summarizing) return;
      const status = document.getElementById('aksSummaryStatus');
      const btn = document.getElementById('aksSummaryGen');
      this._summarizing = true;
      if (btn) btn.disabled = true;
      if (status) status.textContent = force ? '正在重新生成摘要…' : 'AI 正在分析录音内容…';
      try {
        const res = await window.AudioSummary.generate(this._noteId, this._segments, this._note);
        if (res?.success) {
          this._renderSummary();
          if (status) status.textContent = '';
        } else if (res?.disabled) {
          document.getElementById('aksSummary').innerHTML =
            '<div class="aks-empty"><p>摘要总结已关闭，可在「设置 → 录音摘要总结」中开启。</p></div>';
          if (status) status.textContent = '';
        } else if (status) {
          status.textContent = '❌ ' + (res?.error || '摘要生成失败');
        }
      } catch (e) {
        if (status) status.textContent = '❌ ' + e.message;
      } finally {
        this._summarizing = false;
        if (btn) btn.disabled = false;
      }
    },

    async _generateInsights() {
      this._toast('正在提炼关键词与金句…');
      try {
        const res = await window.AudioSummary.generateInsights(this._noteId, this._segments, this._note);
        if (res?.success) {
          this._renderSummary();
          this._toast('已生成 ' + ((res.keywords || []).length) + ' 个关键词');
        } else {
          this._toast('生成失败：' + (res?.error || '未知错误'));
        }
      } catch (e) {
        this._toast('生成失败：' + e.message);
      }
    },

    async _createTask(todo) {
      if (!todo?.task) return;
      const Store = window.Store;
      if (!Store?.addTask) { this._toast('任务模块未就绪'); return; }
      const ref = '[语音 ' + window.AudioSidecar.fmtShort(todo.startMs) + ']';
      try {
        Store.addTask({
          title: todo.task.slice(0, 80),
          description: ref + ' 来自《' + (this._note?.title || '语音记录') + '》\n' +
            '音频引用：memora-audio://' + this._noteId + '?t=' + (todo.startMs || 0),
          source: 'audio',
          taskType: 'manual',
          audioRef: { noteId: this._noteId, startMs: todo.startMs || 0 }
        });
        this._toast('已创建任务');
      } catch (e) {
        this._toast('创建任务失败：' + e.message);
      }
    },

    /* ---------------- 搜索 / 导出 / 更多 ---------------- */
    _toggleSearch(show) {
      const bar = document.getElementById('aksSearchBar');
      if (!bar) return;
      bar.classList.toggle('hidden', !show);
      if (show) {
        document.getElementById('aksSearchInput')?.focus();
      } else {
        document.getElementById('aksSearchInput').value = '';
        document.getElementById('aksSearchCount').textContent = '0 处';
        window.AudioTranscript.setQuery('');
      }
    },

    _jumpMatch(dir) {
      const hit = window.AudioTranscript.nextMatch(dir);
      if (hit) window.AudioPlayer.seekMs(hit.startMs, true);
    },

    async _export(format) {
      this._toast('正在导出 ' + format.toUpperCase() + '…');
      const res = await window.AudioExport.exportNote(this._noteId, format, this._segments);
      if (res?.success) this._toast('已导出：' + res.path);
      else if (!res?.canceled) this._toast('导出失败：' + (res?.error || '未知错误'));
    },

    _toast(msg) {
      const t = document.getElementById('aksToast');
      if (!t) return;
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
    }
  };

  window.AudioWorkspace = AudioWorkspace;
})();
