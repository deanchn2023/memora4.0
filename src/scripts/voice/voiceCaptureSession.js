// ============================================================
// voiceCaptureSession.js — 采集会话状态机（录音 + ASR + 计时 + 标记）
//
// 设计要点：
//  - 单文件连续录制：暂停用 track.enabled=false，不产生多段 webm；
//  - 实时分句：ASR 只给累积全文，这里按标点切稳定句；
//  - 权威数据以 asrStop().utterances 为准，客户端句子仅用于实时展示。
// ============================================================
(function () {
  'use strict';

  var SENTENCE_END = '。！？!?；;\n';
  // 英文缩写不视为句末（Mr. / Dr. / e.g. 等）
  var ABBR_RE = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|sr|jr|vs|etc|e\.g|i\.e|fig|no)\.$/i;

  /** 句末判定：中英日韩通用；英文句点须后接空白且非缩写 */
  function isSentenceEnd(text, i) {
    var ch = text.charAt(i);
    if (SENTENCE_END.indexOf(ch) >= 0) return true;
    if (ch !== '.') return false;
    var prev = text.charAt(i - 1);
    var next = text.charAt(i + 1);
    // 允许拉丁字母/数字，以及 CJK 汉字、日文假名、韩文谚文（韩语也用句点断句）
    if (!/[A-Za-z0-9\u00C0-\u024F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(prev)) return false;
    if (next && !/[\s"')\]]/.test(next)) return false;
    if (ABBR_RE.test(text.slice(Math.max(0, i - 5), i + 1))) return false;
    return true;
  }

  /** 按 isSentenceEnd 切句（保留句末标点） */
  function splitByEnd(text) {
    var out = [];
    var start = 0;
    for (var i = 0; i < text.length; i++) {
      if (!isSentenceEnd(text, i)) continue;
      var piece = text.slice(start, i + 1).trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
    var tail = text.slice(start).trim();
    if (tail) out.push(tail);
    return out;
  }

  function t(key, fallback, params) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback, params);
    }
    return fallback || key;
  }

  function nowId() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function createSession(cb) {
    var api = cb || {};
    var E = window.electronAPI;
    var state = 'idle';
    var startedAt = 0;
    var pausedAt = 0;
    var pausedTotal = 0;
    var timer = null;
    var markers = [];
    var sentences = [];
    var asrDead = false;
    var asrStarted = false;
    var diarizationOn = true;   // 本场是否启用说话人分离（语种非中英时为 false）
    var asrLanguage = '';       // 本场识别语种（主进程返回，自动模式为检测结果）
    var recorderStarted = false;
    var track = null;
    var consumedText = '';
    var buffer = '';
    var asrSegments = [];      // 录音中切换语种前的识别片段（旧引擎文本/分句）
    var asrSwitching = false;  // 切换期间丢弃旧引擎迟到结果
    var asrSwitchTask = null;  // 进行中的切换任务（结束录音时先等它收尾）

    function emitState(next) {
      state = next;
      if (api.onState) api.onState(next);
    }

    function runtimeMs() {
      if (!startedAt) return 0;
      var end = pausedAt || Date.now();
      return Math.max(0, end - startedAt - pausedTotal);
    }

    function tick() {
      if (api.onTimer) api.onTimer(Math.floor(runtimeMs() / 1000));
    }

    function startTimer() {
      stopTimer();
      timer = setInterval(tick, 500);
      tick();
    }

    function stopTimer() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function resetBuffer() {
      consumedText = '';
      buffer = '';
    }

    function emitSentence(text) {
      var t = String(text || '').trim();
      if (!t) return;
      var item = { id: nowId(), text: t, atMs: runtimeMs() };
      sentences.push(item);
      if (api.onStable) api.onStable(item);
    }

    /**
     * 从累积全文中切出稳定句；未闭合部分留给 partial。
     * consumedText 必须每帧推进到最新全文（buffer 只保留未成句尾巴），
     * 否则未成句期间的下一帧会把同一段前文当增量再次追加，产生叠加重复。
     */
    function consume(acc) {
      var text = String(acc || '');
      if (!text) return;
      if (text.indexOf(consumedText) === 0) {
        buffer += text.slice(consumedText.length);
      } else {
        // 累积文本被服务端修正（极少见）：按公共前缀对齐，只重建待成句尾巴
        var cp = 0;
        var max = Math.min(consumedText.length, text.length);
        while (cp < max && consumedText.charAt(cp) === text.charAt(cp)) cp++;
        var suffixStart = Math.max(0, consumedText.length - buffer.length);
        buffer = text.slice(Math.min(suffixStart, text.length));
      }
      consumedText = text;
      if (!buffer) return;
      var last = -1;
      for (var i = 0; i < buffer.length; i++) {
        if (isSentenceEnd(buffer, i)) last = i;
      }
      if (last < 0) return;
      var completed = buffer.slice(0, last + 1);
      buffer = buffer.slice(last + 1);
      splitByEnd(completed).forEach(emitSentence);
    }

    function onResult(data) {
      if (!data || asrSwitching) return;
      var acc = typeof data.accumulatedText === 'string' ? data.accumulatedText : null;
      if (acc !== null) {
        consume(acc);
        var preview = typeof data.preview === 'string' ? data.preview : '';
        var tail = preview.length > acc.length ? preview.slice(acc.length) : buffer;
        if (api.onPartial) api.onPartial(tail || '');
      } else if (data.isFinal) {
        consume((consumedText || '') + (data.text || ''));
        if (api.onPartial) api.onPartial('');
      } else if (api.onPartial) {
        api.onPartial(data.text || '');
      }
    }

    function onAsrError(data) {
      var msg = (data && data.message) || t('voice.capture.asrInterrupted', '语音识别中断');
      asrDead = true;
      if (api.onError) api.onError(msg + t('voice.capture.asrContinue', '，录音将继续'));
    }

    function bindAsr() {
      if (E.onASRResult) E.onASRResult(onResult);
      if (E.onASRError) E.onASRError(onAsrError);
    }

    function onLanguageChange(e) {
      var lang = e && e.detail && e.detail.language;
      if (!lang) return;
      asrSwitchTask = restartAsr(lang).catch(function () {}).then(function () {
        asrSwitchTask = null;
      });
    }

    /** 结束录音/取消前，先等语种切换任务收尾，避免新引擎未落地就被跳过 */
    async function settleSwitch() {
      if (!asrSwitchTask) return;
      try { await asrSwitchTask; } catch (_) {}
      asrSwitchTask = null;
    }

    /**
     * 录音中切换语种：结束当前 ASR 引擎，按新语种重连。
     * 已上屏句子保留；旧引擎文本进 asrSegments，保存时与后续文本拼接。
     */
    async function restartAsr(language) {
      if (state !== 'recording' && state !== 'paused') return;
      if (asrSwitching) return; // 连续切换时忽略上一次未完成的请求
      asrSwitching = true;
      try {
        if (asrStarted && !asrDead) {
          var offsetMs = runtimeMs();
          var res = null;
          try { res = await E.asrStop(); } catch (_) {}
          if (res && res.success && (res.text || (res.utterances && res.utterances.length))) {
            asrSegments.push({
              text: String(res.text || ''),
              utterances: Array.isArray(res.utterances) ? res.utterances : [],
              offsetMs: offsetMs
            });
          }
          asrStarted = false;
        }
        resetBuffer();
        var r = null;
        try { r = await E.asrStart({ language: language }); } catch (_) {}
        if (r && r.success) {
          asrStarted = true;
          asrDead = false;
          diarizationOn = r.diarization !== false;
          asrLanguage = r.language || language;
        } else {
          asrDead = true;
          if (api.onError) {
            api.onError((r && r.error) || t('voice.capture.relangFailed', '语种切换失败，录音将继续'));
          }
        }
      } finally {
        asrSwitching = false;
      }
    }

    async function checkMic() {
      if (!E.asrCheckMicPermission) return true;
      try {
        var perm = await E.asrCheckMicPermission();
        return !!perm.granted;
      } catch (_) {
        return true; // 权限检查失败不阻断，交给 getUserMedia 报错
      }
    }

    async function start() {
      if (state !== 'idle' && state !== 'done' && state !== 'error') return { success: false, error: 'already-started' };
      if (!E || !E.asrStart || !window.voiceRecorder) {
        return { success: false, error: t('voice.capture.unsupported', '当前环境不支持录音') };
      }
      emitState('starting');
      var ok = await checkMic();
      if (!ok) {
        emitState('error');
        return {
          success: false,
          error: t('voice.capture.micDenied', '麦克风权限未授权，请在系统设置 → 隐私与安全 → 麦克风中允许 Memora')
        };
      }

      resetBuffer();
      sentences = [];
      markers = [];
      asrSegments = [];
      asrDead = false;
      startedAt = Date.now();
      pausedAt = 0;
      pausedTotal = 0;

      bindAsr();
      // 录音中允许顶栏切换语种：就地重启 ASR
      window.removeEventListener('voice:language-change', onLanguageChange);
      window.addEventListener('voice:language-change', onLanguageChange);
      // 语种以录音顶栏选择为准（未加载时回退主进程设置）
      var lang = '';
      try {
        if (window.VoiceLanguagePicker && window.VoiceLanguagePicker.ready) {
          lang = await window.VoiceLanguagePicker.ready();
        }
      } catch (_) {}
      var startRes;
      try {
        startRes = await E.asrStart(lang ? { language: lang } : {});
      } catch (e) {
        startRes = { success: false, error: e.message };
      }
      if (!startRes || !startRes.success) {
        // 降级：转写不可用，但麦克风正常时仍继续录音，保存时旁车为空
        try { if (E.removeASRListeners) E.removeASRListeners(); } catch (_) {}
        asrDead = true;
        asrStarted = false;
        if (api.onError) api.onError(t('voice.capture.asrDegraded', '转写不可用，录音仍会保存'));
      } else {
        asrStarted = true;
        diarizationOn = startRes.diarization !== false;
        asrLanguage = startRes.language || '';
      }

      window.voiceRecorder.onChunk = function (buf) {
        if (asrDead) return;
        try { E.asrAudioChunk(new Uint8Array(buf)).catch(function () {}); } catch (_) {}
      };
      window.voiceRecorder.onLevel = function (lv) {
        if (api.onLevel) api.onLevel(lv);
      };
      try {
        await window.voiceRecorder.start();
        recorderStarted = true;
        track = window.voiceRecorder.mediaStream && window.voiceRecorder.mediaStream.getAudioTracks
          ? window.voiceRecorder.mediaStream.getAudioTracks()[0] : null;
      } catch (e) {
        await teardown();
        emitState('error');
        return { success: false, error: t('voice.capture.micFailed', '麦克风启动失败：{msg}', { msg: e.message }) };
      }

      startedAt = Date.now();
      emitState('recording');
      startTimer();
      return { success: true };
    }

    function pause() {
      if (state !== 'recording') return false;
      if (track) track.enabled = false;
      pausedAt = Date.now();
      stopTimer();
      emitState('paused');
      return true;
    }

    function resume() {
      if (state !== 'paused') return false;
      pausedTotal += Date.now() - (pausedAt || Date.now());
      pausedAt = 0;
      if (track) track.enabled = true;
      emitState('recording');
      startTimer();
      return true;
    }

    function mark(label) {
      if (state !== 'recording' && state !== 'paused') return null;
      var fallbackLabel = '标记 ' + (markers.length + 1);
      if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
        fallbackLabel = window.KnowledgeI18n.t('voice.capture.markN', '标记 {n}', { n: markers.length + 1 });
      }
      var item = { id: nowId(), atMs: runtimeMs(), label: label || fallbackLabel };
      markers.push(item);
      return item;
    }

    async function teardown() {
      stopTimer();
      await settleSwitch();
      window.removeEventListener('voice:language-change', onLanguageChange);
      if (recorderStarted && window.voiceRecorder) {
        try { await window.voiceRecorder.stop(); } catch (_) {}
        recorderStarted = false;
      }
      if (asrStarted) {
        try { await E.asrStop(); } catch (_) {}
        asrStarted = false;
      }
      try { if (E.removeASRListeners) E.removeASRListeners(); } catch (_) {}
      track = null;
    }

    function buildUtterances(durationMs) {
      if (!sentences.length) return [];
      return sentences.map(function (s, i) {
        var next = sentences[i + 1];
        var start = Math.min(s.atMs, Math.max(0, durationMs - 1));
        var end = next ? Math.min(next.atMs, durationMs) : durationMs;
        return {
          id: 'u' + (i + 1),
          text: s.text,
          startMs: start,
          endMs: Math.max(start + 1, end),
          speakerId: null
        };
      });
    }

    async function stop() {
      if (state !== 'recording' && state !== 'paused') return null;
      await settleSwitch();
      emitState('stopping');
      if (state === 'paused') {
        pausedTotal += Date.now() - (pausedAt || Date.now());
        pausedAt = 0;
      }
      stopTimer();

      var durationMs = runtimeMs();
      var blob = null;
      if (recorderStarted && window.voiceRecorder) {
        try { blob = await window.voiceRecorder.stop(); } catch (_) {}
        recorderStarted = false;
      }
      var text = sentences.map(function (s) { return s.text; }).join('');
      var priorText = asrSegments.map(function (s) { return s.text; }).join('');
      var utterances = [];
      if (asrStarted && !asrDead) {
        try {
          var res = await E.asrStop();
          if (res && res.success) {
            // 切换过语种时旧引擎文本需与末段文本拼接，避免前半场丢失
            text = (priorText + String(res.text || '')) || text;
            // 多段引擎时间轴各自从 0 开始，无法直接合并；由本机句子兜底生成
            if (!asrSegments.length) utterances = Array.isArray(res.utterances) ? res.utterances : [];
            if (res.language) asrLanguage = res.language;
          }
        } catch (_) {}
      } else if (priorText) {
        text = priorText;
      }
      asrStarted = false;
      window.removeEventListener('voice:language-change', onLanguageChange);
      try { if (E.removeASRListeners) E.removeASRListeners(); } catch (_) {}
      track = null;

      durationMs = Math.max(durationMs, Math.round((window.voiceRecorder.lastDuration || 0) * 1000));
      if (!utterances.length) utterances = buildUtterances(durationMs);
      emitState('done');
      return {
        blob: blob,
        text: String(text || '').trim(),
        utterances: utterances,
        durationMs: durationMs,
        durationSec: Math.round(durationMs / 100) / 10,
        markers: markers.slice(),
        language: asrLanguage,
        diarization: diarizationOn && !asrDead
      };
    }

    async function cancel() {
      if (state === 'idle') return;
      emitState('stopping');
      await teardown();
      emitState('done');
    }

    return {
      start: start,
      pause: pause,
      resume: resume,
      mark: mark,
      stop: stop,
      cancel: cancel,
      getState: function () { return state; },
      getRuntimeMs: runtimeMs,
      getMarkers: function () { return markers.slice(); }
    };
  }

  window.VoiceCaptureSession = { create: createSession };
})();
