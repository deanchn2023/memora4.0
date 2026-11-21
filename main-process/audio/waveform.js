// ============================================================
// waveform.js — 波形峰值（主进程，纯计算 + ffmpeg 解码）
//
// 1 小时录音目标 <3s：ffmpeg 解码为 8k/16bit/mono 原始 PCM，
// 再按 bin 计算 RMS 并归一化。缓存到 <audioPath>.wave.json。
// 禁止渲染进程 decodeAudioData（见 voice-recorder.js 说明）。
// ============================================================
const fs = require('fs');
const { runFfmpeg } = require('./ffmpeg');
const sidecar = require('./sidecar');

const DEFAULT_BINS = 800;
const WAVE_VERSION = 1;

/** 从 s16le PCM 计算归一化 RMS 峰值 */
function computeRmsBins(pcm, bins) {
  const count = Math.max(1, bins || DEFAULT_BINS);
  const samples = Math.floor(pcm.length / 2);
  if (!samples) return new Array(count).fill(0);
  const per = Math.max(1, Math.floor(samples / count));
  const out = new Array(count).fill(0);
  for (let b = 0; b < count; b++) {
    const start = b * per;
    const end = Math.min(samples, start + per);
    let sum = 0;
    for (let i = start; i < end; i++) {
      const v = pcm.readInt16LE(i * 2) / 32768;
      sum += v * v;
    }
    out[b] = Math.sqrt(sum / Math.max(1, end - start));
  }
  const max = out.reduce((a, v) => Math.max(a, v), 0) || 1;
  return out.map(v => Math.round(Math.min(1, v / max) * 1000) / 1000);
}

/** 读取或生成波形缓存 */
async function getWaveform(audioPath, bins) {
  const count = bins || DEFAULT_BINS;
  const cacheFile = sidecar.wavePath(audioPath);
  const cached = sidecar.readJson(cacheFile, null);
  if (cached && cached.version === WAVE_VERSION && Array.isArray(cached.peaks) && cached.peaks.length) {
    return { success: true, cached: true, ...cached };
  }
  if (!fs.existsSync(audioPath)) return { success: false, error: '音频文件不存在' };

  const res = await runFfmpeg([
    '-hide_banner', '-loglevel', 'error',
    '-i', audioPath,
    '-ac', '1', '-ar', '8000',
    '-f', 's16le', 'pipe:1'
  ], { timeoutMs: 120000 });

  if (res.code !== 0) return { success: false, error: res.stderr || 'ffmpeg 解码失败' };
  const peaks = computeRmsBins(res.stdout, count);
  const data = {
    version: WAVE_VERSION,
    bins: count,
    sampleRate: 8000,
    peaks,
    durationMs: Math.round((res.stdout.length / 2 / 8000) * 1000)
  };
  try { sidecar.writeJson(cacheFile, data); } catch (e) {
    console.warn('[Waveform] cache write failed:', e.message);
  }
  return { success: true, cached: false, ...data };
}

module.exports = { DEFAULT_BINS, computeRmsBins, getWaveform };
