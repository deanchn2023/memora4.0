// ============================================================
// knowledgeFollow.js — 知识跟随编排（开关 / 队列 / 落盘 / 卡片操作）
//
// 两个宿主：
//  - 采集页：稳定句 → 自动提问（开关开），答案暂存内存，保存时随旁车写入；
//  - 详情页：双击句子手动提问，done 后立即 append 到旁车 answers。
// DSH 单次执行在 knowledgeRunner（单轮串行队列由本模块保证）。
// ============================================================
(function () {
  'use strict';

  var MAX_QUEUE = 3;
  var MAX_CAPTURE_ANSWERS = 100;

  function newId() {
    return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // 界面提示取词
  function t(key, fallback, params) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback, params);
    }
    return fallback || key;
  }

  var KnowledgeFollow = {
    _mode: null,
    _enabled: false,
    _ctx: null,
    _recent: [],
    _captureAnswers: [],
    _workspaceAnswers: [],
    _queue: [],
    _running: false,
    _guard: null,
    // 同一场录音（一次 attach 生命周期）复用同一个问答会话（DSH sessionId / 豆包 CLI session_id）；首个问答回填
    _sessionId: '',
    _noticeFn: null,
    _onAnswersChange: null,
    _onAnswersSaved: null,
    _attachOpts: null,

    isEnabled() {
      return this._enabled;
    },

    setEnabled(on) {
      this._enabled = !!on;
      if (!this._enabled) {
        // 关闭后不再启动新的自动提问；在途请求允许完成
        this._queue = this._queue.filter((job) => {
          if (job.mode !== 'auto') return true;
          window.KnowledgePanel.remove(job.id);
          return false;
        });
      }
      this._persistEnabled();
      this._updateHint();
    },

    attach(opts) {
      var o = opts || {};
      this.detach();
      // 新一轮录音 / 新的详情页：清空上一场的会话，首问再创建
      this._sessionId = '';
      this._attachOpts = o;
      this._mode = o.mode === 'workspace' ? 'workspace' : 'capture';
      this._recent = [];
      this._queue = [];
      this._noticeFn = o.onNotice || null;
      this._onAnswersChange = o.onAnswersChange || null;
      this._onAnswersSaved = o.onAnswersSaved || null;
      this._locateFn = o.onLocate || null;
      this._createTaskFn = o.onCreateTask || null;
      if (this._mode === 'capture') {
        this._captureAnswers = [];
        this._enabled = this._readEnabled();
        this._getGuard().reset();
      }
      window.KnowledgePanel.attach({
        host: o.host,
        countEl: o.countEl,
        hintEl: o.hintEl,
        drawerEl: o.drawerEl,
        mode: this._mode,
        actions: {
          onLocate: (card) => this._locate(card),
          onSaveNote: (card) => this._saveAsNote(card),
          onCreateTask: (card) => this._createTask(card),
          onRetry: (card) => this._regenerate(card),
          onRegenerate: (card) => this._regenerate(card),
          onEditQuestion: (card, regenerate) => this._editQuestion(card, regenerate),
          onDelete: (card) => this.deleteAnswer(card),
          onOpenSource: (card, source) => this._openSource(source)
        }
      });
      this._updateHint();
    },

    detach() {
      this._queue = [];
      this._mode = null;
      this._ctx = null;
      this._recent = [];
      this._sessionId = '';
      this._attachOpts = null;
      window.KnowledgePanel.detach();
    },

    /** 详情页上下文：{ noteId, title, audioPath, utterances, answers, speakerLabel } */
    setContext(ctx) {
      this._ctx = ctx || null;
      this._workspaceAnswers = Array.isArray(ctx?.answers) ? ctx.answers.slice() : [];
      window.KnowledgePanel.renderAnswers(this._workspaceAnswers);
      this._updateHint();
    },

    /** 采集页稳定句入口 */
    onUtterance(u) {
      if (!u || !u.text) return;
      this._recent.push(u);
      if (this._recent.length > 12) this._recent.shift();
      if (this._mode !== 'capture' || !this._enabled) return;
      var guard = this._getGuard();
      if (!guard.check(u, Date.now())) {
        var st = guard.stats();
        if (st.count >= st.max) {
          window.KnowledgePanel.setHint(
            t('kf.hint.limit', '已达到本场自动回答上限（{n} 次），仍可双击句子手动提问。', { n: st.max }),
            'warn'
          );
        }
        return;
      }
      var context = this._recent.slice(Math.max(0, this._recent.length - 7), this._recent.length - 1);
      this._enqueue({
        mode: 'auto',
        utterance: u,
        contextUtterances: context
      });
    },

    /** 手动提问：{ utterance, contextUtterances, answerId, mode } */
    ask(params) {
      if (!this._mode) return;
      var p = params || {};
      this._enqueue({
        mode: p.mode === 'auto' ? 'auto' : 'manual',
        utterance: p.utterance || {},
        contextUtterances: Array.isArray(p.contextUtterances) ? p.contextUtterances : [],
        answerId: p.answerId || '',
        title: p.title || ''
      });
    },

    /** 等待在途答案（最多 ms 毫秒），保存前调用 */
    async flush(ms) {
      var limit = Number(ms) || 3000;
      var start = Date.now();
      while (this._running || this._queue.length) {
        if (Date.now() - start >= limit) break;
        await sleep(100);
      }
    },

    getAnswers(scope) {
      if (scope === 'workspace') return this._workspaceAnswers.slice();
      return this._captureAnswers.slice();
    },

    /** 详情页「问答」Tab 删除入口 */
    deleteAnswer(card) {
      if (card && card.id) this._deleteAnswer(card);
    },

    // ================= 队列 =================

    _getGuard() {
      if (!this._guard && window.KnowledgeQuestion) {
        this._guard = window.KnowledgeQuestion.createGuard();
      }
      return this._guard;
    },

    _enqueue(p) {
      var u = p.utterance || {};
      var question = String(u.text || '').trim();
      if (!question) return;
      if (p.mode === 'auto' && this._queue.length >= MAX_QUEUE) {
        window.KnowledgePanel.setHint(
          t('kf.hint.queueFull', '自动回答排队已满（{n}），该问题已跳过。', { n: MAX_QUEUE }),
          'warn'
        );
        return;
      }
      var id = p.answerId || newId();
      var card = {
        id: id,
        mode: p.mode === 'auto' ? 'auto' : 'manual',
        question: question,
        answer: '',
        status: 'queued',
        utteranceId: u.id || '',
        startMs: Number(u.startMs) || 0,
        endMs: Number(u.endMs) || Number(u.startMs) || 0,
        speakerId: u.speakerId || '',
        sources: [],
        createdAt: new Date().toISOString()
      };
      window.KnowledgePanel.upsert(card);
      window.KnowledgePanel.setDrawerOpen(true);
      this._queue.push({
        id: id,
        mode: card.mode,
        card: card,
        context: p.contextUtterances || [],
        title: p.title || '',
        regenerate: !!p.answerId
      });
      this._pump();
    },

    async _pump() {
      if (this._running || !this._queue.length) return;
      this._running = true;
      var job = this._queue.shift();
      try {
        await this._runJob(job);
      } catch (e) {
        this._finalize(job, { status: 'error', error: e.message });
      } finally {
        this._running = false;
        this._pump();
      }
    },

    async _runJob(job) {
      var runner = window.KnowledgeRunner;
      if (!runner || !runner.run) {
        this._finalize(job, { status: 'error', error: t('kf.err.notReady', '知识跟随模块未就绪') });
        return;
      }
      var ctx = this._ctx;
      if (job.title) ctx = Object.assign({}, ctx || {}, { title: job.title });
      var res = await runner.run(job, ctx, {
        onSources: (sources) => window.KnowledgePanel.update(job.id, { sources: sources }),
        onStatus: (status) => window.KnowledgePanel.update(job.id, { status: status }),
        onStream: (answer) => window.KnowledgePanel.update(job.id, { answer: answer })
      }, {
        // 同一场录音内复用同一个会话；首问创建后回填，后续问题带上它
        sessionId: this._sessionId,
        onSession: (sid) => { this._sessionId = sid; }
      });
      this._finalize(job, res || { status: 'error', error: t('kf.err.dshCall', 'DSH 调用失败') });
    },

    // ================= 落定与操作 =================

    async _finalize(job, result) {
      var card = Object.assign({}, job.card, {
        answer: String(result.answer || '').trim(),
        status: result.status,
        error: result.error || ''
      });
      window.KnowledgePanel.update(job.id, {
        answer: card.answer,
        status: card.status,
        error: card.error
      });
      if (card.status !== 'done' || !card.answer) return;

      if (this._mode === 'capture') {
        this._captureAnswers = this._captureAnswers.filter(a => a.id !== card.id);
        this._captureAnswers.push(card);
        if (this._captureAnswers.length > MAX_CAPTURE_ANSWERS) {
          this._captureAnswers = this._captureAnswers.slice(-MAX_CAPTURE_ANSWERS);
        }
        if (this._onAnswersChange) {
          try { this._onAnswersChange(this.getAnswers('capture')); } catch (_) {}
        }
        return;
      }

      // 详情页：立即写入旁车，失败仅提示，不影响界面
      var E = window.electronAPI;
      var audioPath = this._ctx?.audioPath;
      if (!E?.audioSegmentsAppendAnswer || !audioPath) {
        this._notice(t('kf.notice.noAudioPath', '答案未保存（缺少音频路径）'));
        return;
      }
      try {
        var res = await E.audioSegmentsAppendAnswer({ audioPath: audioPath, answer: card });
        if (res && res.success) {
          this._workspaceAnswers = Array.isArray(res.answers) ? res.answers : this._workspaceAnswers;
          if (this._onAnswersSaved) {
            try { this._onAnswersSaved(this._workspaceAnswers); } catch (_) {}
          }
        } else {
          this._notice(t('kf.notice.answerSaveFailed', '答案未保存：{msg}', {
            msg: (res && res.error) || t('kf.err.sidecarWrite', '旁车写入失败')
          }));
        }
      } catch (e) {
        this._notice(t('kf.notice.answerSaveFailed', '答案未保存：{msg}', { msg: e.message }));
      }
    },

    _regenerate(card) {
      this.ask({
        mode: 'manual',
        answerId: card.id,
        utterance: {
          id: card.utteranceId,
          text: card.question,
          startMs: card.startMs,
          endMs: card.endMs,
          speakerId: card.speakerId
        },
        contextUtterances: this._contextForCard(card)
      });
    },

    /** 修改问题：同步内存/旁车；回车提交时直接按新问题重新生成 */
    _editQuestion(card, regenerate) {
      var question = String(card && card.question || '').trim();
      if (!question) return;
      if (this._mode === 'capture') {
        var hit = this._captureAnswers.find(a => a.id === card.id);
        if (hit) hit.question = question;
        if (this._onAnswersChange) {
          try { this._onAnswersChange(this.getAnswers('capture')); } catch (_) {}
        }
      } else {
        var E = window.electronAPI;
        var audioPath = this._ctx?.audioPath;
        if (E?.audioSegmentsAppendAnswer && audioPath) {
          E.audioSegmentsAppendAnswer({ audioPath: audioPath, answer: card }).then((res) => {
            if (res && res.success) {
              this._workspaceAnswers = Array.isArray(res.answers) ? res.answers : this._workspaceAnswers;
              if (this._onAnswersSaved) {
                try { this._onAnswersSaved(this._workspaceAnswers); } catch (_) {}
              }
            }
          }).catch(() => {});
        }
      }
      if (regenerate) this._regenerate(card);
    },

    _contextForCard(card) {
      var list = this._ctx?.utterances || [];
      if (!list.length) return this._recent.slice(-3);
      var idx = list.findIndex(u => u.id && u.id === card.utteranceId);
      if (idx < 0) idx = list.findIndex(u => u.startMs === card.startMs);
      if (idx < 0) return [];
      return list.slice(Math.max(0, idx - 3), idx);
    },

    _locate(card) {
      if (this._locateFn) {
        try { this._locateFn(card); } catch (_) {}
        return;
      }
      if (this._ctx && typeof this._ctx.onLocate === 'function') {
        try { this._ctx.onLocate(card); } catch (_) {}
      }
    },

    _createTask(card) {
      if (this._createTaskFn) {
        try { this._createTaskFn(card); return; } catch (_) {}
      }
      if (this._ctx && typeof this._ctx.onCreateTask === 'function') {
        try { this._ctx.onCreateTask(card); return; } catch (_) {}
      }
      var Store = window.Store;
      if (!Store || !Store.addTask) { this._notice(t('kf.err.taskNotReady', '任务模块未就绪')); return; }
      Store.addTask({
        title: card.question.slice(0, 80),
        description: '问：' + card.question + '\n答：' + (card.answer || ''),
        source: 'knowledge-follow',
        taskType: 'manual'
      });
      this._notice(t('kf.notice.taskCreated', '已创建待办'));
    },

    async _saveAsNote(card) {
      var E = window.electronAPI;
      if (!E || !E.notebookAddNote) { this._notice(t('kf.err.noteNotReady', '记事本未就绪')); return; }
      var content = '问：' + card.question + '\n\n答：' + (card.answer || '');
      if (Array.isArray(card.sources) && card.sources.length) {
        content += '\n\n来源：' + card.sources.map(s => s.title).join('、');
      }
      try {
        var res = await E.notebookAddNote({
          title: card.question.slice(0, 50),
          content: content,
          category: 'general',
          tags: ['知识跟随']
        });
        if (res && res.success) {
          this._notice(res.duplicate
            ? t('kf.notice.noteDuplicate', '相同内容已存在')
            : t('kf.notice.noteSaved', '已保存为笔记'));
        } else {
          this._notice(t('kf.notice.saveNoteFailed', '保存失败'));
        }
      } catch (e) {
        this._notice(t('kf.notice.saveNoteFailedMsg', '保存失败：{msg}', { msg: e.message }));
      }
    },

    async _deleteAnswer(card) {
      var E = window.electronAPI;
      var audioPath = this._ctx?.audioPath;
      if (!E?.audioSegmentsDeleteAnswer || !audioPath) return;
      try {
        var res = await E.audioSegmentsDeleteAnswer({ audioPath: audioPath, answerId: card.id });
        if (res && res.success) {
          this._workspaceAnswers = Array.isArray(res.answers)
            ? res.answers
            : this._workspaceAnswers.filter(a => a.id !== card.id);
          window.KnowledgePanel.remove(card.id);
          if (this._onAnswersSaved) {
            try { this._onAnswersSaved(this._workspaceAnswers); } catch (_) {}
          }
        } else {
          this._notice(t('kf.notice.deleteFailed', '删除失败：{msg}', {
            msg: (res && res.error) || t('kf.err.unknown', '未知错误')
          }));
        }
      } catch (e) {
        this._notice(t('kf.notice.deleteFailed', '删除失败：{msg}', { msg: e.message }));
      }
    },

    _openSource(source) {
      if (!source || !source.noteId) return;
      try { window.App?.editNote?.(source.noteId); } catch (_) {}
    },

    _notice(msg) {
      if (this._noticeFn) {
        try { this._noticeFn(msg); return; } catch (_) {}
      }
      console.log('[KnowledgeFollow]', msg);
    },

    _updateHint() {
      if (this._mode === 'capture') {
        window.KnowledgePanel.setHint(
          this._enabled
            ? t('kf.hint.on', '已开启：识别到问题会自动检索记事本并推送答案；也可以双击某句话手动提问。')
            : t('kf.hint.off', '知识跟随已关闭。双击任意一句话，可结合上文与记事本手动提问。'),
          this._enabled ? 'on' : ''
        );
      } else if (this._mode === 'workspace') {
        window.KnowledgePanel.setHint(t('kf.hint.workspace', '双击任意转写句子，可结合上文与记事本提问。'), '');
      }
    },

    _readEnabled() {
      try {
        return typeof Store !== 'undefined' && Store.getSettings().knowledgeFollow === true;
      } catch (_) {
        return false;
      }
    },

    _persistEnabled() {
      try {
        if (typeof Store === 'undefined') return;
        var s = Store.getSettings();
        s.knowledgeFollow = this._enabled;
        Store.saveSettings(s);
      } catch (_) {}
    }
  };

  window.KnowledgeFollow = KnowledgeFollow;
})();
