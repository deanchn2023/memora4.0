// ============================================================
// audioStudio.js — 语音工作台能力 IPC（主进程）
//
// 通道：波形、导出、片段、AI 章节/关键词/翻译、语音库聚合。
// 依赖 register(ctx) 注入：{ canMakeAICall, incrementAICallCount,
//   callAI, extractJson, getNotebook }
// 运行态（notebook 实例）每次调用时经 getter 获取，禁止加载时快照。
// ============================================================
const { app, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const sidecar = require('../audio/sidecar');
const store = require('../audio/segmentsStore');
const exporter = require('../audio/exporter');
const waveform = require('../audio/waveform');
const ai = require('../audio/aiAnalyzer');
const { runFfmpeg } = require('../audio/ffmpeg');

const FORMAT_FILTERS = {
  md: { name: 'Markdown', ext: 'md' },
  txt: { name: '纯文本', ext: 'txt' },
  srt: { name: 'SRT 字幕', ext: 'srt' },
  vtt: { name: 'WebVTT 字幕', ext: 'vtt' }
};

let ctx = {};

function getNote(noteId) {
  const notebook = ctx.getNotebook && ctx.getNotebook();
  return notebook && notebook.getNoteById ? notebook.getNoteById(noteId) : null;
}

function safeName(s) {
  return String(s || '语音记录').replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 60);
}

function segmentsFromPayload(payload, note) {
  const raw = payload?.segments;
  if (raw && Array.isArray(raw.utterances) && raw.utterances.length) {
    return store.normalize(raw, { durationMs: raw.durationMs || note?.audioDuration * 1000, language: raw.language });
  }
  const sc = note?.audioPath ? sidecar.readSidecar(note.audioPath) : null;
  return store.normalize(sc || {}, {
    content: note?.content,
    durationMs: note?.audioDuration ? Math.round(note.audioDuration * 1000) : 0
  });
}

function register(deps) {
  ctx = deps || {};

  ipcMain.handle('audio:waveform', async (event, payload) => {
    try {
      const audioPath = payload?.audioPath;
      if (!sidecar.isSafeAudioPath(audioPath)) return { success: false, error: 'invalid audioPath' };
      return await waveform.getWaveform(audioPath, payload?.bins);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('audio:export', async (event, payload) => {
    try {
      const format = String(payload?.format || 'md').toLowerCase();
      const fmt = FORMAT_FILTERS[format];
      if (!fmt) return { success: false, error: '不支持的导出格式' };
      const note = getNote(payload?.noteId);
      if (!note) return { success: false, error: '记事项不存在' };
      const segments = segmentsFromPayload(payload, note);
      const built = exporter.buildContent(format, note, segments);
      if (!built) return { success: false, error: '导出内容为空' };

      const defaultPath = path.join(
        app.getPath('downloads'),
        safeName(note.title || '语音记录') + '.' + built.ext
      );
      const picked = await dialog.showSaveDialog({
        defaultPath,
        filters: [{ name: fmt.name, extensions: [fmt.ext] }]
      });
      if (picked.canceled || !picked.filePath) return { success: false, canceled: true };
      fs.writeFileSync(picked.filePath, built.content, 'utf8');
      return { success: true, path: picked.filePath };
    } catch (e) {
      console.error('[AudioStudio] export failed:', e);
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('audio:clip', async (event, payload) => {
    try {
      const note = getNote(payload?.noteId);
      if (!note?.audioPath) return { success: false, error: '该记事项没有音频文件' };
      if (!sidecar.isSafeAudioPath(note.audioPath) || !fs.existsSync(note.audioPath)) {
        return { success: false, error: '音频文件不存在或不可访问' };
      }
      const startMs = Math.max(0, Math.round(Number(payload?.startMs) || 0));
      const endMs = Math.max(startMs + 300, Math.round(Number(payload?.endMs) || 0));
      const ext = path.extname(note.audioPath).replace('.', '') || 'webm';
      const base = safeName(payload?.title || (note.title ? note.title + '-片段' : '片段'));
      const picked = await dialog.showSaveDialog({
        defaultPath: path.join(app.getPath('downloads'), base + '.' + ext),
        filters: [{ name: '音频', extensions: [ext] }]
      });
      if (picked.canceled || !picked.filePath) return { success: false, canceled: true };

      const res = await runFfmpeg([
        '-hide_banner', '-loglevel', 'error', '-y',
        '-ss', (startMs / 1000).toFixed(3),
        '-t', ((endMs - startMs) / 1000).toFixed(3),
        '-i', note.audioPath,
        '-vn', '-c', 'copy', picked.filePath
      ], { timeoutMs: 120000 });
      if (res.code !== 0) return { success: false, error: res.stderr || '片段生成失败' };
      return { success: true, path: picked.filePath, startMs, endMs };
    } catch (e) {
      console.error('[AudioStudio] clip failed:', e);
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('audio:analyze', async (event, payload) => {
    try {
      if (!ctx.canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };
      const note = getNote(payload?.noteId);
      const segments = segmentsFromPayload(payload, note);
      if (!segments.utterances.length) return { success: false, error: '缺少转写内容' };
      const kind = String(payload?.kind || 'chapters');
      if (kind === 'keywords') return await ai.analyzeKeywords(ctx, segments);
      return await ai.analyzeChapters(ctx, segments);
    } catch (e) {
      console.error('[AudioStudio] analyze failed:', e);
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('audio:translate', async (event, payload) => {
    try {
      if (!ctx.canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };
      const note = getNote(payload?.noteId);
      const segments = segmentsFromPayload(payload, note);
      if (!segments.utterances.length) return { success: false, error: '缺少转写内容' };
      return await ai.translateSegments(ctx, segments, payload?.targetLang || '英文');
    } catch (e) {
      console.error('[AudioStudio] translate failed:', e);
      return { success: false, error: e.message };
    }
  });

  // 单句翻译：双击非中文句子时调用（不依赖 noteId，直接翻译文本）
  ipcMain.handle('audio:translate-one', async (event, payload) => {
    try {
      if (!ctx.canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };
      return await ai.translateText(ctx, payload?.text, payload?.targetLang || '中文');
    } catch (e) {
      console.error('[AudioStudio] translate-one failed:', e);
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register };
