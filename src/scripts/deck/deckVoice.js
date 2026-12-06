/**
 * DeckCraft 需求语音输入
 *
 * 复用应用内 ASR 通道（asr:start / audio-chunk / stop）与 voiceRecorder；
 * 识别结果实时写回 state.query，不覆盖录音前已有文本。
 */
(function () {
  'use strict';

  const t = (key, params) => window.DeckI18n.t(key, params);
  let recording = false;
  let preText = '';
  let finalText = '';
  let partial = '';
  let bound = false;
  let containerRef = null;
  let getStateRef = null;

  function toast(message, type) {
    try { window.App?.showToast?.(message, type || 'success'); } catch (_) { /* ignore */ }
  }

  function button() {
    return (
      '<button type="button" class="deck-voice-btn" data-deck-voice="1" title="' +
        window.DeckUtil.esc(t('deck.voice.start')) + '">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
          '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/>' +
          '<path d="M19 11v1a7 7 0 0 1-14 0v-1"/><line x1="12" y1="19" x2="12" y2="22"/>' +
        '</svg>' +
      '</button>'
    );
  }

  function setButtonState(on) {
    const btn = containerRef && containerRef.querySelector('[data-deck-voice]');
    if (!btn) return;
    btn.classList.toggle('is-recording', on);
    btn.title = t(on ? 'deck.voice.stop' : 'deck.voice.start');
  }

  function applyText() {
    if (!getStateRef) return;
    const state = getStateRef();
    const spoken = `${finalText}${partial}`.trim();
    const full = [preText, spoken].filter(Boolean).join(' ').trim();
    state.query = full;
    const ta = containerRef && containerRef.querySelector('[data-deck-field="query"]');
    if (ta) {
      ta.value = full;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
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
      toast(t('deck.voice.unavailable'), 'error');
      return;
    }
    if (window.voiceRecorder.isRecording) {
      toast(t('deck.voice.busy'), 'error');
      return;
    }
    if (api.asrCheckMicPermission) {
      try {
        const perm = await api.asrCheckMicPermission();
        if (perm && perm.granted === false) {
          toast(t('deck.voice.micDenied'), 'error');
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
          toast(t('deck.voice.tencentMissing'), 'error');
          return;
        }
      }
    } catch (_) { /* 使用默认 provider */ }

    preText = String((getStateRef && getStateRef().query) || '').trim();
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
      toast(t('deck.voice.error', { msg: (data && data.message) || '' }), 'error');
      stop(true);
    });

    const res = await api.asrStart({ provider });
    if (!res || !res.success) {
      cleanup();
      toast((res && res.error) || t('deck.voice.startFailed'), 'error');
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
    } catch (e) {
      toast(t('deck.voice.startFailed'), 'error');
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
    if (!silent) toast(t('deck.voice.done'));
  }

  function bind(container, getState) {
    containerRef = container;
    getStateRef = getState;
    if (bound) return;
    bound = true;
    container.addEventListener('click', (e) => {
      if (!e.target.closest('[data-deck-voice]')) return;
      e.preventDefault();
      if (recording) stop(false);
      else start();
    });
  }

  window.DeckVoice = {
    button,
    bind,
    stop: () => stop(true),
    isRecording: () => recording
  };
})();
