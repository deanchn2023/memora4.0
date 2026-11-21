// ============================================================
// audioPlayer.js — 播放器：波形、倍速、跳静音、句间循环、播放跟随
//
// 单一时间源：requestAnimationFrame + 二分查找当前句，
// 避免 timeupdate 与高亮定时器双源漂移。
// 挂 window.AudioPlayer。
// ============================================================
(function () {
  'use strict';

  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const SKIP_GAP_MS = 1500;

  const AudioPlayer = {
    _audio: null,
    _canvas: null,
    _els: {},
    _segments: null,
    _onActive: null,
    _onState: null,
    _onDuration: null,
    _active: -1,
    _raf: 0,
    _speed: 1,
    _peaks: null,
    _skipSilence: false,
    _loop: null,
    _probed: false,
    _probeDone: false,
    _lastWaveAt: 0,
    _bound: false,

    init(opts) {
      this._audio = opts.audio;
      this._canvas = opts.waveCanvas;
      this._els = opts.els || {};
      this._onActive = opts.onActive || function () {};
      this._onState = opts.onState || function () {};
      this._onDuration = opts.onDuration || function () {};
      if (this._bound) return;
      this._bound = true;

      const a = this._audio;
      a.addEventListener('play', () => { this._onState(true); this._startLoop(); });
      a.addEventListener('pause', () => { this._onState(false); this._stopLoop(); this._drawWave(); });
      a.addEventListener('ended', () => {
        this._onState(false); this._stopLoop(); this._updateActive(-1);
      });
      a.addEventListener('loadedmetadata', () => this._resolveDuration());
      a.addEventListener('durationchange', () => this._resolveDuration());
      a.addEventListener('timeupdate', () => {
        this._renderTime();
        if (a.paused) this._syncActive();
      });

      this._els.progress?.addEventListener('click', (e) => this._seekByEvent(e));
      if (this._canvas) {
        this._canvas.addEventListener('click', (e) => this._seekByEvent(e, true));
        window.addEventListener('resize', () => this._drawWave());
      }
      this._els.btnPlay?.addEventListener('click', () => this.toggle());
      this._els.btnRewind?.addEventListener('click', () => this.skip(-15));
      this._els.btnForward?.addEventListener('click', () => this.skip(15));
      this._els.btnSpeed?.addEventListener('click', () => this.cycleSpeed());
    },

    async setData(note, segments) {
      const a = this._audio;
      this._segments = segments;
      this._active = -1;
      this._loop = null;
      this._probed = false;
      this._probeDone = false;
      this._peaks = null;
      a.pause();
      a.playbackRate = this._speed;
      if (note?.audioPath) {
        try {
          a.src = await this._toFileUrl(note.audioPath);
        } catch (_) { a.removeAttribute('src'); }
      } else {
        a.removeAttribute('src');
      }
      const total = segments?.durationMs || Math.round((note?.audioDuration || 0) * 1000);
      this._setTimeUI(0, total);
      this._drawWave();
    },

    async _toFileUrl(p) {
      if (/^(https?:|file:|blob:)/.test(p)) return p;
      if (window.electronAPI?.pathToFileUrl) return window.electronAPI.pathToFileUrl(p);
      return 'file://' + encodeURI(p);
    },

    toggle() {
      if (!this._audio.src) return;
      this._audio.paused ? this._audio.play().catch(() => {}) : this._audio.pause();
    },

    pause() {
      try { this._audio.pause(); } catch (_) {}
    },

    seekMs(ms, autoplay) {
      if (!this._audio.src) return;
      const target = Math.max(0, Number(ms) || 0) / 1000;
      try { this._audio.currentTime = target; } catch (_) {}
      this._renderTime();
      this._syncActive();
      if (autoplay) this._audio.play().catch(() => {});
    },

    skip(sec) {
      if (!this._audio.src) return;
      const dur = this._durationSec();
      this._audio.currentTime = Math.max(0, Math.min(dur || 1e9, this._audio.currentTime + sec));
    },

    cycleSpeed() {
      this._speed = SPEEDS[(SPEEDS.indexOf(this._speed) + 1) % SPEEDS.length];
      this._audio.playbackRate = this._speed;
      if (this._els.btnSpeed) {
        this._els.btnSpeed.textContent = this._speed.toFixed(2).replace(/0$/, '').replace(/\.$/, '') + 'x';
      }
    },

    setSkipSilence(on) { this._skipSilence = !!on; },

    setSentenceLoop(index) {
      const utts = this._segments?.utterances || [];
      const u = utts[index];
      this._loop = u ? { startMs: u.startMs, endMs: u.endMs, index } : null;
    },

    getLoopIndex() { return this._loop ? this._loop.index : -1; },

    setPeaks(peaks) {
      this._peaks = Array.isArray(peaks) && peaks.length ? peaks : null;
      this._drawWave();
    },

    _durationSec() {
      const a = this._audio;
      if (isFinite(a.duration) && a.duration > 0) return a.duration;
      const ms = this._segments?.durationMs;
      return ms > 0 ? ms / 1000 : 0;
    },

    async _resolveDuration() {
      const a = this._audio;
      if (isFinite(a.duration) && a.duration > 0) {
        this._probeDone = true;
        this._setTimeUI(a.currentTime, a.duration);
        return;
      }
      if (this._probed) return;
      this._probed = true;
      // MediaRecorder webm 常报 Infinity：跳到极大位置暴露真实时长
      try {
        await new Promise((res) => {
          const once = () => { a.removeEventListener('timeupdate', once); res(); };
          a.addEventListener('timeupdate', once);
          a.currentTime = 1e101;
          setTimeout(res, 600);
        });
        if (isFinite(a.duration) && a.duration > 0) {
          a.currentTime = 0;
          this._setTimeUI(0, a.duration);
        } else {
          a.currentTime = 0;
        }
      } catch (_) {}
      this._probeDone = true;
    },

    /** 等待可精确定位的时机（时长探测完成后再 seek，避免被探测重置为 0） */
    whenSeekable(timeoutMs = 3000) {
      return new Promise((resolve) => {
        if (!this._audio?.src) return resolve(false);
        const started = Date.now();
        const tick = () => {
          if (this._probeDone) return resolve(true);
          if (Date.now() - started > timeoutMs) return resolve(true);
          setTimeout(tick, 80);
        };
        tick();
      });
    },

    _setTimeUI(cur, dur) {
      const S = window.AudioSidecar;
      if (this._els.cur) this._els.cur.textContent = S ? S.fmtClock(cur * 1000) : '00:00:00';
      if (this._els.total) {
        this._els.total.textContent = dur > 0 ? (S ? S.fmtClock(dur * 1000) : '') : '00:00:00';
      }
      this._setProgress(cur, dur);
    },

    _renderTime() {
      const a = this._audio;
      const dur = this._durationSec();
      if (this._els.cur) this._els.cur.textContent = window.AudioSidecar.fmtClock(a.currentTime * 1000);
      if (dur > 0 && this._els.total) this._els.total.textContent = window.AudioSidecar.fmtClock(dur * 1000);
      this._setProgress(a.currentTime, dur);
    },

    _setProgress(cur, dur) {
      const pct = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) * 100 : 0;
      if (this._els.fill) this._els.fill.style.width = pct + '%';
      if (this._els.thumb) this._els.thumb.style.left = pct + '%';
    },

    _seekByEvent(e, isWave) {
      if (!this._audio.src) return;
      const box = isWave ? this._canvas : this._els.progress;
      if (!box) return;
      const r = box.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const dur = this._durationSec();
      if (dur > 0) this.seekMs(ratio * dur * 1000, false);
    },

    _startLoop() {
      if (this._raf) return;
      const tick = () => {
        if (this._audio.paused) { this._raf = 0; return; }
        this._raf = requestAnimationFrame(tick);
        const ms = this._audio.currentTime * 1000;
        this._renderTime();
        this._maybeSkipGap(ms);
        if (this._loop && ms >= this._loop.endMs - 40) {
          this._audio.currentTime = Math.max(0, this._loop.startMs / 1000);
          return;
        }
        this._syncActive();
        this._drawWaveThrottled();
      };
      this._raf = requestAnimationFrame(tick);
    },

    _stopLoop() {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = 0;
    },

    _maybeSkipGap(ms) {
      if (!this._skipSilence) return;
      const utts = this._segments?.utterances || [];
      if (!utts.length) return;
      let next = null;
      let prev = null;
      for (const u of utts) {
        if (u.startMs > ms) { next = u; break; }
        prev = u;
      }
      if (next && (!prev || (ms > prev.endMs + 150 && next.startMs - prev.endMs > SKIP_GAP_MS))) {
        if (next.startMs - ms > 250) this._audio.currentTime = next.startMs / 1000;
      }
    },

    _syncActive() {
      const utts = this._segments?.utterances || [];
      const idx = window.AudioSidecar.indexAt(utts, this._audio.currentTime * 1000);
      this._updateActive(idx);
    },

    _updateActive(idx) {
      if (idx === this._active) return;
      this._active = idx;
      this._onActive(idx);
    },

    _drawWaveThrottled() {
      const now = Date.now();
      if (now - this._lastWaveAt < 200) return;
      this._lastWaveAt = now;
      this._drawWave();
    },

    _drawWave() {
      const canvas = this._canvas;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 320;
      const h = canvas.clientHeight || 56;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const peaks = this._peaks;
      if (!peaks) {
        ctx.fillStyle = 'rgba(142,142,147,.18)';
        ctx.fillRect(0, h / 2 - 1, w, 2);
        return;
      }
      const dur = this._durationSec();
      const progress = dur > 0 ? this._audio.currentTime / dur : 0;
      const barW = Math.max(1, w / peaks.length * 0.72);
      const gap = w / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const peak = Math.max(0.04, peaks[i]);
        const bh = Math.max(2, peak * (h - 8));
        const x = i * gap;
        ctx.fillStyle = (i / peaks.length) <= progress
          ? 'rgba(0,122,255,.85)' : 'rgba(142,142,147,.35)';
        ctx.fillRect(x, (h - bh) / 2, barW, bh);
      }
    }
  };

  window.AudioPlayer = AudioPlayer;
})();
