// ============================================================
// voiceCapture.js — 实时语音采集工作台（编排层）
//
// 入口：侧栏话筒 #voiceInputBtn → VoiceCapture.open()
// 组成：VoiceCaptureDom（骨架）+ VoiceCaptureSession（录音/ASR）+ VoiceCaptureSave（落盘）
// 知识跟随：window.KnowledgeFollow 存在时挂载，未加载时降级为纯采集。
// ============================================================
(function () {
  'use strict';

  var MAX_ROWS = 400;

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function fmtClock(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    return h > 0
      ? h + ':' + pad2(m) + ':' + pad2(ss)
      : pad2(m) + ':' + pad2(ss);
  }

  // 取词：优先 KnowledgeI18n（含回退），i18n 未加载时用中文兜底
  function t(key, fallback, params) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback, params);
    }
    return fallback || key;
  }

  // 状态文案兜底；key 由 voice.capture.status.<state> 生成
  var STATUS_TEXT = {
    idle: '准备中',
    starting: '连接中',
    recording: '录音中',
    paused: '已暂停',
    stopping: '收尾中',
    saving: '保存中',
    done: '已完成',
    error: '录音异常'
  };

  var VoiceCapture = {
    _root: null,
    _session: null,
    _capture: null,
    _sentences: [],
    _markers: [],
    _answers: [],
    _saving: false,
    _state: 'idle',
    _appendTo: null,
    _manualUntil: 0,
    _toastTimer: null,
    _folded: 0,

    isActive() {
      return !!(this._root && this._root.classList.contains('show'));
    },

    open(opts) {
      if (this.isActive()) return;
      this._ensureRoot();
      this._reset();
      // opts.appendTo：从语音工作台「追加录音」进入，保存后挂回该父音频
      this._appendTo = (opts && opts.appendTo) || null;
      this._root.classList.add('show');
      this._setStatus('starting');
      this._setFollowChecked(this._readFollowEnabled());
      if (window.KnowledgeFollow && window.KnowledgeFollow.attach) {
        window.KnowledgeFollow.attach({
          host: this._root.querySelector('#vcAnswersList'),
          countEl: this._root.querySelector('#vcAnswersCount'),
          hintEl: this._root.querySelector('#vcAnswersHint'),
          mode: 'capture',
          onAnswersChange: (list) => { this._answers = Array.isArray(list) ? list : []; },
          onNotice: (msg) => this._toast(msg),
          onLocate: (card) => this._locateCard(card)
        });
      }
      this._start();
    },

    close() {
      this._discard();
      this._hide();
    },

    // ================= 内部：生命周期 =================

    async _start() {
      var S = window.VoiceCaptureSession;
      if (!S) {
        this._setStatus('error');
        this._toast(t('voice.capture.moduleMissing', '采集模块未加载'));
        return;
      }
      this._session = S.create({
        onState: (s) => this._handleState(s),
        onTimer: (sec) => this._setTimer(sec),
        onStable: (item) => this._onStable(item),
        onPartial: (text) => this._onPartial(text),
        onLevel: (lv) => this._setLevel(lv),
        onError: (msg) => this._toast(msg)
      });
      var res = await this._session.start();
      if (!res || !res.success) {
        this._setStatus('error');
        this._toast((res && res.error) || t('voice.capture.startFailed', '录音启动失败'));
      }
    },

    _handleState(state) {
      this._state = state;
      if (state === 'done' && !this._saving) return; // 保存流程自行接管状态
      this._setStatus(state);
    },

    async _finish() {
      if (this._saving) return;
      if (this._state === 'starting' || this._state === 'stopping') return;
      this._saving = true;
      this._lockActions(true);

      if (!this._capture) {
        this._setStatus('stopping');
        this._capture = await this._session.stop();
      }
      if (!this._capture) {
        this._saving = false;
        this._lockActions(false);
        this._setStatus('error');
        this._toast(t('voice.capture.nothingToSave', '没有可保存的录音'));
        return;
      }

      // 等待在途答案落定（最多 3 秒），避免保存后答案丢失
      if (window.KnowledgeFollow && window.KnowledgeFollow.flush) {
        try { await window.KnowledgeFollow.flush(3000); } catch (_) {}
      }
      if (window.KnowledgeFollow && window.KnowledgeFollow.getAnswers) {
        var list = window.KnowledgeFollow.getAnswers('capture');
        if (Array.isArray(list)) this._answers = list;
      }

      this._setStatus('saving');
      var payload = Object.assign({}, this._capture, {
        answers: this._answers,
        appendTo: this._appendTo || null
      });
      var saved;
      try {
        saved = await window.VoiceCaptureSave.save(payload, { title: this._title() });
      } catch (e) {
        saved = { ok: false, error: e.message };
      }

      if (!saved || !saved.ok) {
        this._saving = false;
        this._lockActions(false);
        this._setStatus('error');
        this._toast((saved && saved.error) || t('voice.capture.saveFailed', '保存失败，可重试'));
        return;
      }

      this._hide();
      this._saving = false;
      if (saved.sidecarError) console.warn('[VoiceCapture] 旁车保存失败:', saved.sidecarError);
      if (saved.duplicate) {
        // 采集页已隐藏，改用全局提示
        var dupMsg = t('voice.capture.duplicate', '内容重复，已保留录音文件');
        if (window.App && window.App.showToast) window.App.showToast(dupMsg, 'info');
        else console.warn('[VoiceCapture]', dupMsg);
      }
      if (saved.noteId && window.App && window.App.openAudioKnowledge) {
        // 追加录音回到父音频工作台（追加列表可见新录音）；普通录音打开自身
        var openId = saved.appendParentId || saved.noteId;
        this._appendTo = null;
        try { await window.App.openAudioKnowledge(openId); } catch (_) {}
      }
    },

    _discard() {
      if (this._session) {
        try { this._session.cancel(); } catch (_) {}
        this._session = null;
      }
      if (window.KnowledgeFollow && window.KnowledgeFollow.detach) {
        try { window.KnowledgeFollow.detach(); } catch (_) {}
      }
    },

    _hide() {
      if (window.KnowledgeFollow && window.KnowledgeFollow.detach) {
        try { window.KnowledgeFollow.detach(); } catch (_) {}
      }
      this._root && this._root.classList.remove('show');
      this._session = null;
      this._capture = null;
      this._saving = false;
    },

    _confirmExit() {
      var recording = this._state === 'recording' || this._state === 'paused';
      var hasText = this._sentences.length > 0;
      if (!hasText && !recording) {
        this._discard();
        this._hide();
        return;
      }
      var ok = window.confirm(t('voice.capture.exitConfirm', '当前录音尚未保存，确定放弃吗？'));
      if (!ok) return;
      this._discard();
      this._hide();
    },

    // ================= 内部：DOM =================

    _ensureRoot() {
      if (this._root) return;
      var root = document.createElement('div');
      root.id = 'voiceCaptureRoot';
      root.className = 'vc-root';
      root.innerHTML = window.VoiceCaptureDom.template();
      document.body.appendChild(root);
      this._root = root;
      this._bind();
      // 模板静态文案交由 App 统一翻译（data-i18n*）
      try { if (window.App && window.App._applyLocale) window.App._applyLocale(); } catch (_) {}
    },

    _bind() {
      var r = this._root;
      r.querySelector('#vcClose').addEventListener('click', () => this._confirmExit());
      r.querySelector('#vcCancel').addEventListener('click', () => this._confirmExit());
      r.querySelector('#vcFinish').addEventListener('click', () => this._finish());
      r.querySelector('#vcPause').addEventListener('click', () => this._togglePause());
      r.querySelector('#vcMark').addEventListener('click', () => this._mark());
      r.querySelector('#vcKnowledgeFollow').addEventListener('change', (e) => {
        this._writeFollowEnabled(e.target.checked);
        this._updateFollowHint();
        if (window.KnowledgeFollow && window.KnowledgeFollow.setEnabled) {
          window.KnowledgeFollow.setEnabled(e.target.checked);
        }
      });
      r.querySelector('#vcTranscript').addEventListener('dblclick', (e) => this._onDblClick(e));
      // 用户主动滚动后 5 秒内不抢滚动
      var mark = () => { this._manualUntil = Date.now() + 5000; };
      r.querySelector('#vcTranscript').addEventListener('wheel', mark, { passive: true });
      r.querySelector('#vcTranscript').addEventListener('touchmove', mark, { passive: true });
      this._onKeydown = (e) => {
        if (!this.isActive()) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          this._confirmExit();
        }
      };
      document.addEventListener('keydown', this._onKeydown);
    },

    _reset() {
      var r = this._root;
      this._sentences = [];
      this._markers = [];
      this._answers = [];
      this._capture = null;
      this._saving = false;
      this._folded = 0;
      this._manualUntil = 0;
      r.querySelector('#vcTitle').value = window.VoiceCaptureSave.defaultTitle();
      r.querySelector('#vcTranscript').innerHTML = '';
      r.querySelector('#vcPartial').textContent = '';
      r.querySelector('#vcEmpty').classList.remove('hide');
      r.querySelector('#vcAnswersList').innerHTML = '';
      r.querySelector('#vcAnswersCount').textContent = '0';
      r.querySelector('#vcCount').textContent = t('voice.capture.count', '已识别 {n} 句', { n: 0 });
      r.querySelector('#vcTimer').textContent = '00:00';
      r.querySelector('#vcLevelFill').style.width = '0%';
      r.querySelector('#vcPause').textContent = t('voice.capture.pause', '暂停');
      this._lockActions(false);
      this._updateFollowHint();
    },

    _title() {
      var input = this._root.querySelector('#vcTitle');
      return (input && input.value.trim()) || window.VoiceCaptureSave.defaultTitle();
    },

    _setStatus(state) {
      if (!this._root) return;
      this._state = state;
      this._root.dataset.state = state;
      var el = this._root.querySelector('#vcStatusText');
      if (el) el.textContent = t('voice.capture.status.' + state, STATUS_TEXT[state] || state);
      var pause = this._root.querySelector('#vcPause');
      if (pause) {
        pause.textContent = state === 'paused'
          ? t('voice.capture.resume', '继续')
          : t('voice.capture.pause', '暂停');
      }
    },

    _setTimer(sec) {
      if (!this._root) return;
      this._root.querySelector('#vcTimer').textContent = fmtClock(sec);
    },

    _setLevel(lv) {
      if (!this._root) return;
      var v = Math.max(0, Math.min(100, Number(lv) || 0));
      this._root.querySelector('#vcLevelFill').style.width = v + '%';
    },

    _lockActions(locked) {
      if (!this._root) return;
      ['#vcFinish', '#vcPause', '#vcMark', '#vcCancel'].forEach((sel) => {
        var el = this._root.querySelector(sel);
        if (el) el.disabled = !!locked;
      });
      var title = this._root.querySelector('#vcTitle');
      if (title) title.disabled = !!locked;
    },

    _setFollowChecked(on) {
      var cb = this._root.querySelector('#vcKnowledgeFollow');
      if (cb) cb.checked = !!on;
      this._updateFollowHint();
    },

    _updateFollowHint() {
      var hint = this._root.querySelector('#vcAnswersHint');
      if (!hint) return;
      var on = this._root.querySelector('#vcKnowledgeFollow').checked;
      hint.textContent = on
        ? t('voice.capture.hintOn', '已开启：识别到问题会自动检索记事本并推送答案；也可以双击某句话手动提问。')
        : t('voice.capture.hintOff', '知识跟随已关闭。双击任意一句话，可结合上文与记事本手动提问。');
      hint.classList.toggle('on', on);
    },

    _toast(msg) {
      if (!this._root || !msg) return;
      var el = this._root.querySelector('#vcToast');
      if (!el) return;
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    },

    // ================= 内部：转写渲染 =================

    _onStable(item) {
      this._sentences.push(item);
      this._appendSentenceRow(item);
      this._onPartial('');
      this._scrollToBottom();
      this._root.querySelector('#vcCount').textContent =
        t('voice.capture.count', '已识别 {n} 句', { n: this._sentences.length });
      if (window.KnowledgeFollow && window.KnowledgeFollow.onUtterance) {
        try { window.KnowledgeFollow.onUtterance(this._toUtterance(item)); } catch (_) {}
      }
    },

    _toUtterance(item) {
      var next = this._sentences[this._sentences.indexOf(item) + 1];
      return {
        id: item.id,
        text: item.text,
        startMs: item.atMs,
        endMs: next ? next.atMs : item.atMs + 1000,
        speakerId: null
      };
    },

    _appendSentenceRow(item) {
      var box = this._root.querySelector('#vcTranscript');
      this._root.querySelector('#vcEmpty').classList.add('hide');
      var row = document.createElement('div');
      row.className = 'vc-utt';
      row.dataset.id = item.id;
      row.innerHTML = '<span class="vc-utt-time">' + fmtClock(item.atMs / 1000) + '</span>' +
        '<span class="vc-utt-text">' + window.VoiceCaptureDom.esc(item.text) + '</span>';
      box.appendChild(row);
      while (box.querySelectorAll('.vc-utt').length > MAX_ROWS) {
        var first = box.querySelector('.vc-utt');
        if (!first) break;
        first.remove();
        this._folded += 1;
      }
      if (this._folded) {
        var fold = this._root.querySelector('#vcFolded');
        if (!fold) {
          fold = document.createElement('div');
          fold.id = 'vcFolded';
          fold.className = 'vc-folded';
          box.insertBefore(fold, box.firstChild);
        }
        fold.textContent = t('voice.capture.folded', '已折叠更早的 {n} 句', { n: this._folded });
      }
    },

    _onPartial(text) {
      var el = this._root.querySelector('#vcPartial');
      if (el) el.textContent = String(text || '');
    },

    _scrollToBottom() {
      if (Date.now() < this._manualUntil) return;
      var box = this._root.querySelector('#vcTranscript');
      if (box) box.scrollTop = box.scrollHeight;
    },

    _onDblClick(e) {
      var row = e.target.closest('.vc-utt');
      if (!row) return;
      var id = row.dataset.id;
      var idx = -1;
      for (var i = 0; i < this._sentences.length; i++) {
        if (this._sentences[i].id === id) { idx = i; break; }
      }
      if (idx < 0) return;
      var item = this._sentences[idx];
      var ctx = this._sentences.slice(Math.max(0, idx - 6), idx).map((s) => ({
        id: s.id, text: s.text, startMs: s.atMs, endMs: s.atMs, speakerId: null
      }));
      if (window.KnowledgeFollow && window.KnowledgeFollow.ask) {
        try {
          window.KnowledgeFollow.ask({
            source: 'capture',
            mode: 'manual',
            title: this._title(),
            utterance: this._toUtterance(item),
            contextUtterances: ctx
          });
        } catch (_) {}
      } else {
        this._toast(t('voice.capture.followMissing', '知识跟随模块未加载'));
      }
    },

    // ================= 内部：控制 =================

    _togglePause() {
      if (!this._session) return;
      if (this._state === 'recording') this._session.pause();
      else if (this._state === 'paused') this._session.resume();
    },

    _locateCard(card) {
      var id = card && (card.utteranceId || '');
      var row = id
        ? this._root.querySelector('.vc-utt[data-id="' + id + '"]')
        : this._root.querySelector('.vc-utt[data-at="' + (card && card.startMs) + '"]');
      if (!row) return;
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.classList.add('flash');
      setTimeout(() => row.classList.remove('flash'), 1200);
    },

    _mark() {
      if (!this._session) return;
      var item = this._session.mark();
      if (!item) return;
      this._markers.push(item);
      var box = this._root.querySelector('#vcTranscript');
      var row = document.createElement('div');
      row.className = 'vc-marker';
      row.innerHTML = '<span>' + window.VoiceCaptureDom.esc(item.label) + '</span>' +
        '<span class="vc-marker-time">' + fmtClock(item.atMs / 1000) + '</span>';
      box.appendChild(row);
      this._scrollToBottom();
    },

    // ================= 内部：开关持久化 =================

    _readFollowEnabled() {
      try {
        return typeof Store !== 'undefined' && Store.getSettings().knowledgeFollow === true;
      } catch (_) {
        return false;
      }
    },

    _writeFollowEnabled(on) {
      try {
        if (typeof Store === 'undefined') return;
        var s = Store.getSettings();
        s.knowledgeFollow = !!on;
        Store.saveSettings(s);
      } catch (_) {}
    }
  };

  window.VoiceCapture = VoiceCapture;
})();
