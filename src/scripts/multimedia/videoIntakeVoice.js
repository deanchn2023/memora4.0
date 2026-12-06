/**
 * 视频需求描述语音输入
 *
 * 复用应用内 ASR 通道（asr:start / audio-chunk / stop）与 voiceRecorder；
 * 识别结果实时写回 [data-vi-paste]，不覆盖录音前已有文本。
 */
(function () {
  'use strict';

  let recording = false;
  let preText = '';
  let finalText = '';
  let partial = '';
  let root = null;
  let deps = null;

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function toast(message, type) {
    if (deps && typeof deps.toast === 'function') deps.toast(message, type || 'error');
    else {
      try { window.App?.showToast?.(message, type || 'error'); } catch (_) { /* ignore */ }
    }
  }

  function buttonHtml() {
    return (
      '<button type="button" class="vi-voice-btn" data-vi-voice="1" title="' +
        t('video.intake.voice.start').replace(/"/g, '&quot;') + '">' +
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
          '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/>' +
          '<path d="M19 11v1a7 7 0 0 1-14 0v-1"/><line x1="12" y1="19" x2="12" y2="22"/>' +
        '</svg>' +
      '</button>'
    );
  }

  function textarea() {
    return root && root.querySelector('[data-vi-paste]');
  }

  function setButtonState(on) {
    const btn = root && root.querySelector('[data-vi-voice]');
    if (!btn) return;
    btn.classList.toggle('is-recording', on);
    btn.title = t(on ? 'video.intake.voice.stop' : 'video.intake.voice.start');
  }

  function applyText() {
    const ta = textarea();
    if (!ta) return;
    const spoken = `${finalText}${partial}`.trim();
    ta.value = [preText, spoken].filter(Boolean).join(' ').trim();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function cleanup() {
    try { window.electronAPI?.removeASRListeners?.(); } catch (_) { /* ignore */ }
    recording = false;
    setButtonState(false);
  }

  async function start() {
    if (recording) return;
    const api = window.electronAPI;
    if (!api || !api.asrStart || !window.voiceRecorder) {
      toast(t('video.intake.voice.unavailable'));
      return;
    }
    if (window.voiceRecorder.isRecording) {
      toast(t('video.intake.voice.busy'));
      return;
    }
    if (api.asrCheckMicPermission) {
      try {
        const perm = await api.asrCheckMicPermission();
        if (perm && perm.granted === false) {
          toast(t('video.intake.voice.micDenied'));
          return;
        }
      } catch (_) { /* 交给 getUserMedia 报错 */ }
    }
    let provider = 'volcano';
    try {
      const cfg = await api.asrGetConfig();
      provider = (cfg && cfg.provider) || 'volcano';
      if (provider === 'tencent') {
        const tc = (cfg && cfg.tencent) || {};
        if (!tc.appId || !tc.secretId || !tc.secretKey) {
          toast(t('video.intake.voice.tencentMissing'));
          return;
        }
      }
    } catch (_) { /* 使用默认 provider */ }

    const ta = textarea();
    preText = String((ta && ta.value) || '').trim();
    finalText = '';
    partial = '';
    try { api.removeASRListeners?.(); } catch (_) { /* ignore */ }

    api.onASRResult((data) => {
      if (!data) return;
      const acc = typeof data.accumulatedText === 'string' ? data.accumulatedText : null;
      if (acc !== null) {
        finalText = acc;
        const p = typeof data.preview === 'string' ? data.preview : acc;
        partial = p.startsWith(acc) ? p.slice(acc.length) : p;
      } else if (data.isFinal) {
        finalText += data.text || '';
        partial = '';
      } else {
        partial = data.text || '';
      }
      applyText();
    });
    api.onASRError((data) => {
      toast(t('video.intake.voice.error', { msg: (data && data.message) || '' }));
      stop(true);
    });

    const res = await api.asrStart({ provider });
    if (!res || !res.success) {
      cleanup();
      toast((res && res.error) || t('video.intake.voice.startFailed'));
      return;
    }

    recording = true;
    setButtonState(true);
    window.voiceRecorder.onChunk = async (buffer) => {
      try {
        await api.asrAudioChunk(new Uint8Array(buffer));
      } catch (_) { /* 单块失败不中断 */ }
    };
    try {
      await window.voiceRecorder.start();
    } catch (_) {
      toast(t('video.intake.voice.startFailed'));
      await stop(true);
    }
  }

  async function stop(silent) {
    if (!recording) {
      cleanup();
      return;
    }
    recording = false;
    try { window.voiceRecorder.stop(); } catch (_) { /* ignore */ }
    let res = null;
    try { res = await window.electronAPI.asrStop(); } catch (_) { /* ignore */ }
    try { window.electronAPI.removeASRListeners?.(); } catch (_) { /* ignore */ }
    if (res && res.text) finalText = res.text;
    partial = '';
    applyText();
    setButtonState(false);
    if (!silent) toast(t('video.intake.voice.done'), 'success');
  }

  function bind(container, injected) {
    root = container;
    deps = injected || {};
    if (!container || container.dataset.viVoiceBound === '1') return;
    container.dataset.viVoiceBound = '1';
    container.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('[data-vi-voice]');
      if (!btn) return;
      e.preventDefault();
      if (recording) stop(false);
      else start();
    });
  }

  window.VideoIntakeVoice = {
    buttonHtml,
    bind,
    stop: () => stop(true),
    isRecording: () => recording
  };
})();
