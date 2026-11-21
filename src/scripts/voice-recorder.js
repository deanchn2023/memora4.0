/**
 * VoiceRecorder — 渲染进程音频采集模块
 *
 * 方案：getUserMedia → MediaRecorder(webm/opus)
 *       - onChunk：每个时间片的原始数据，实时转发给主进程 ASR
 *       - 内部 _chunks：累积全部 Blob（含 stop() 触发的最后一片）
 *         stop() 在 MediaRecorder onstop 后 resolve 出合并好的完整 webm Blob
 *       不做任何 AudioContext / decodeAudioData 操作（避免 macOS SIGSEGV）
 */

class VoiceRecorder {
  constructor() {
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.isRecording = false;
    this.onChunk = null; // 回调：时间片音频数据 (ArrayBuffer)，用于实时 ASR
    this.onLevel = null; // 回调：音量级别 (0-100)
    this._chunks = [];   // 本次录音全部 Blob（第一片含 webm 头，后续为簇）
    this._mimeType = '';
    this._stopDone = null; // stop() Promise 的 resolve
    this._startTime = 0;   // 本次录音起始时间戳
    this.lastDuration = 0; // 本次录音时长（秒），供播放器在 webm 缺少时长头时使用
  }

  _log(msg) {
    try { window.electronAPI?.syncLog?.('[VoiceRecorder] ' + msg); } catch (_) {}
    console.log('[VoiceRecorder]', msg);
  }

  async start() {
    if (this.isRecording) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前环境不支持麦克风访问');
    }

    this._log('Step 1: getUserMedia...');
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this._log('Step 1 OK: tracks=' + this.mediaStream.getAudioTracks().length);

    this._log('Step 2: create MediaRecorder...');
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
    this._mimeType = mimeType;
    this._log('Step 2: mimeType=' + (mimeType || '(default)'));

    this.mediaRecorder = new MediaRecorder(
      this.mediaStream,
      mimeType ? { mimeType } : {}
    );

    this._chunks = [];
    this._stopDone = null;

    this.mediaRecorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      // 无条件累积（stop() 触发的最后一片也必须保存，不能被 isRecording 挡掉）
      this._chunks.push(e.data);
      this._log('ondataavailable: size=' + e.data.size);
      e.data.arrayBuffer().then(buf => {
        if (this.onChunk) this.onChunk(buf);
        // 简单的音量估算：用数据包大小作为相对能量指标
        const level = Math.min(100, Math.round(e.data.size / 500));
        if (this.onLevel) this.onLevel(level);
      }).catch(() => {});
    };

    this.mediaRecorder.onerror = (e) => {
      this._log('MediaRecorder error: ' + (e.error?.message || String(e)));
    };

    // 关键：onstop 在最后一个 dataavailable 之后触发，此时 _chunks 已完整
    this.mediaRecorder.onstop = () => {
      const done = this._stopDone;
      this._stopDone = null;
      if (done) done();
    };

    this.mediaRecorder.start(500);
    this.isRecording = true;
    this._startTime = Date.now();
    this.lastDuration = 0;
    this._log('Step 2 OK: state=' + this.mediaRecorder.state);
  }

  /**
   * 停止录音。
   * @returns {Promise<Blob|null>} resolve 于 MediaRecorder onstop，
   *          返回本次录音合并后的完整 webm Blob（已含最后一片）。
   */
  stop() {
    return new Promise((resolve) => {
      const mr = this.mediaRecorder;

      const finish = () => {
        this.lastDuration = this._startTime ? (Date.now() - this._startTime) / 1000 : 0;
        const blob = this._chunks.length
          ? new Blob(this._chunks, { type: this._mimeType || this._chunks[0].type || 'audio/webm' })
          : null;
        this._chunks = [];
        this._startTime = 0;
        this._release();
        resolve(blob);
      };

      this.isRecording = false;

      if (!mr) {
        this._release();
        resolve(null);
        return;
      }

      this._stopDone = finish;
      try {
        if (mr.state !== 'inactive') {
          mr.stop();
        } else {
          finish();
        }
      } catch (_) {
        finish();
      }
    });
  }

  /** 释放麦克风 / 轨道 / 分析器 */
  _release() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
      this.mediaStream = null;
    }
    if (this.analyserSource) { try { this.analyserSource.disconnect(); } catch (_) {} this.analyserSource = null; }
    if (this.analyserNode) { try { this.analyserNode.disconnect(); } catch (_) {} this.analyserNode = null; }
    if (this.analyserContext) { this.analyserContext.close().catch(() => {}); this.analyserContext = null; }
    this.mediaRecorder = null;
  }

  async testMicrophone(onLevel, onComplete, duration = 3000) {
    try {
      this.onLevel = onLevel;
      this.onChunk = null;
      await this.start();
      setTimeout(() => {
        this.stop();
        if (onComplete) onComplete(true);
      }, duration);
    } catch (e) {
      if (onComplete) onComplete(false, e.message);
    }
  }
}

window.voiceRecorder = new VoiceRecorder();
