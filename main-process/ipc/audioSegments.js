// ============================================================
// audioSegments.js — ASR 逐句时间戳旁车存储（主进程，v2）
//
// 旁车：<audioPath>.asr.json
// v2 schema 见 main-process/audio/segmentsStore.js；读取 v1 时内存升级，
// 用户产生编辑/重存时写回 v2。main.js 仅调用 register()。
// ============================================================
const { ipcMain } = require('electron');
const store = require('../audio/segmentsStore');
const sidecar = require('../audio/sidecar');

function normalizeForRead(data, audioPath) {
  if (!data) return null;
  const out = store.normalize(data, {});
  // 旧 v1 无 durationMs 时按最后一句结束时间兜底
  if (!out.durationMs && out.utterances.length) {
    out.durationMs = out.utterances[out.utterances.length - 1].endMs;
  }
  out.audioPath = audioPath;
  return out;
}

function register() {
  ipcMain.handle('audio-segments:save', async (event, payload) => {
    try {
      const audioPath = payload?.audioPath;
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      const data = store.normalize(payload, {
        durationMs: payload?.durationMs,
        language: payload?.language,
        isNew: payload?.isNew === true
      });
      if (!data.utterances.length) return { success: false, error: 'empty utterances' };
      sidecar.writeSidecar(audioPath, data);
      console.log('[AudioSegments] saved v2:', audioPath, `(${data.utterances.length} 句 / ${data.speakers.length} 人)`);
      return { success: true, count: data.utterances.length, data };
    } catch (e) {
      console.error('[AudioSegments] save error:', e.message);
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('audio-segments:get', async (event, audioPath) => {
    try {
      if (!sidecar.isSafeAudioPath(audioPath)) {
        return { success: false, utterances: [], speakers: [], chapters: [], answers: [] };
      }
      const raw = sidecar.readSidecar(audioPath);
      if (!raw) return { success: true, version: 2, utterances: [], speakers: [], chapters: [], answers: [], durationMs: 0 };
      const data = normalizeForRead(raw, audioPath);
      return { success: true, ...data };
    } catch (e) {
      console.error('[AudioSegments] get error:', e.message);
      return { success: false, utterances: [], speakers: [], chapters: [], answers: [] };
    }
  });

  // 知识跟随：追加/覆盖一条答案（按 id upsert，不改 utterances）
  ipcMain.handle('audio-segments:append-answer', async (event, payload) => {
    try {
      const audioPath = payload?.audioPath;
      const incoming = payload?.answer;
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      if (!incoming || !String(incoming.question || '').trim()) {
        return { success: false, error: 'invalid answer' };
      }
      const raw = sidecar.readSidecar(audioPath);
      const data = store.normalize(raw || {}, { durationMs: raw?.durationMs });
      const merged = (data.answers || []).filter(a => a.id !== incoming.id).concat([incoming]);
      data.answers = store.cleanAnswers(merged);
      sidecar.writeSidecar(audioPath, data);
      return { success: true, count: data.answers.length, answers: data.answers };
    } catch (e) {
      console.error('[AudioSegments] append-answer error:', e.message);
      return { success: false, error: e.message };
    }
  });

  // 知识跟随：删除一条答案
  ipcMain.handle('audio-segments:delete-answer', async (event, payload) => {
    try {
      const audioPath = payload?.audioPath;
      const answerId = String(payload?.answerId || '');
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      if (!answerId) return { success: false, error: 'invalid answerId' };
      const raw = sidecar.readSidecar(audioPath);
      if (!raw) return { success: true, count: 0, answers: [] };
      const data = store.normalize(raw, { durationMs: raw?.durationMs });
      data.answers = (data.answers || []).filter(a => a.id !== answerId);
      sidecar.writeSidecar(audioPath, data);
      return { success: true, count: data.answers.length, answers: data.answers };
    } catch (e) {
      console.error('[AudioSegments] delete-answer error:', e.message);
      return { success: false, error: e.message };
    }
  });

  // 单句翻译结果持久化：按 utteranceId 合并写入 translations（原文不动）
  ipcMain.handle('audio-segments:set-translations', async (event, payload) => {
    try {
      const audioPath = payload?.audioPath;
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      const raw = sidecar.readSidecar(audioPath);
      if (!raw) return { success: false, error: 'no sidecar' };
      const data = store.normalize(raw, { durationMs: raw?.durationMs });
      const incoming = payload?.translations && typeof payload.translations === 'object'
        ? payload.translations : {};
      data.translations = store.cleanTranslations(
        { ...(data.translations || {}), ...incoming }, data.utterances);
      sidecar.writeSidecar(audioPath, data);
      return { success: true, translations: data.translations };
    } catch (e) {
      console.error('[AudioSegments] set-translations error:', e.message);
      return { success: false, error: e.message };
    }
  });

  // 会议结束：保存「问题清单 + 统一答复」整理结果
  ipcMain.handle('audio-segments:set-digest', async (event, payload) => {    try {
      const audioPath = payload?.audioPath;
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      const digest = store.cleanDigest(payload?.digest);
      if (!digest) return { success: false, error: 'empty digest' };
      const raw = sidecar.readSidecar(audioPath);
      if (!raw) return { success: false, error: 'no sidecar' };
      const data = store.normalize(raw, { durationMs: raw?.durationMs });
      data.qaDigest = digest;
      sidecar.writeSidecar(audioPath, data);
      return { success: true, qaDigest: digest };
    } catch (e) {
      console.error('[AudioSegments] set-digest error:', e.message);
      return { success: false, error: e.message };
    }
  });

  // 删除旁车（删除录音时由渲染层调用）
  ipcMain.handle('audio-segments:delete', async (event, audioPath) => {
    try {
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      const fs = require('fs');
      const file = sidecar.sidecarPath(audioPath);
      if (fs.existsSync(file)) fs.unlinkSync(file);
      const wave = sidecar.wavePath(audioPath);
      if (fs.existsSync(wave)) fs.unlinkSync(wave);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register };
