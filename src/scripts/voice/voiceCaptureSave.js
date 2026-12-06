// ============================================================
// voiceCaptureSave.js — 采集落盘流水线
//
// 顺序：音频先落盘 → 建语音笔记（会议记录）→ 旁车 v2（逐句/章节/问答）。
// 任一步失败都不丢录音：已写入的音频文件保留并回传路径。
// ============================================================
(function () {
  'use strict';

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function i18nText(key, fallback, params) {
    if (window.KnowledgeI18n && window.KnowledgeI18n.t) {
      return window.KnowledgeI18n.t(key, fallback, params);
    }
    return fallback || key;
  }

  function defaultTitle(now) {
    var d = now || new Date();
    var stamp = pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    return i18nText('voice.capture.defaultTitle', '语音记录 {stamp}', { stamp: stamp });
  }

  /** 标记 → 章节：endMs 取下一标记或总时长（cleanChapters 要求 endMs > startMs） */
  function toChapters(markers, durationMs) {
    var list = Array.isArray(markers) ? markers : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i] || {};
      var start = Math.max(0, Math.round(Number(m.atMs) || 0));
      var next = list[i + 1];
      var end = next ? Math.round(Number(next.atMs) || 0) : Math.round(Number(durationMs) || 0);
      if (end <= start) continue;
      out.push({
        title: String(m.label || i18nText('voice.capture.markN', '标记 {n}', { n: i + 1 })),
        startMs: start,
        endMs: end
      });
    }
    return out;
  }

  /** 记事本双语正文：逐句「原文 + 中文译文」，无译文时保留原文 */
  function bilingualContent(transcript, title, utterances, translations) {
    var list = Array.isArray(utterances) ? utterances : [];
    var map = translations && typeof translations === 'object' ? translations : {};
    var blocks = [];
    for (var i = 0; i < list.length; i++) {
      var u = list[i] || {};
      var text = String(u.text || '').trim();
      if (!text) continue;
      var tr = String(map[u.id] || '').trim();
      blocks.push(tr && tr !== text ? text + '\n' + tr : text);
    }
    var body = blocks.join('\n\n').trim();
    if (!body) body = String(transcript || '').trim();
    return body || ('[' + title + ']');
  }

  function toBytes(blob) {
    if (!blob) return Promise.resolve(null);
    if (blob.arrayBuffer) {
      return blob.arrayBuffer()
        .then(function (buf) { return new Uint8Array(buf); })
        .catch(function () { return null; });
    }
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onload = function () { resolve(new Uint8Array(reader.result)); };
      reader.onerror = function () { resolve(null); };
      reader.readAsArrayBuffer(blob);
    });
  }

  async function addNote(payload) {
    var E = window.electronAPI;
    var res = await E.notebookAddNote(payload);
    if (!res || !res.success) return { ok: false, error: (res && res.error) || '笔记创建失败' };
    if (res.note) return { ok: true, note: res.note };
    // 全局内容去重：内容追加标题后缀再试一次
    var retry = await E.notebookAddNote(Object.assign({}, payload, {
      content: payload.content + '\n\n[' + payload.title + ']'
    }));
    if (!retry || !retry.success) return { ok: false, error: (retry && retry.error) || '笔记创建失败' };
    if (!retry.note) return { ok: false, duplicate: true, error: '内容重复，已保留录音文件' };
    return { ok: true, note: retry.note, duplicate: true };
  }

  /** 子录音挂父音频：父记 appendAudioIds + 子记 parentAudioId */
  async function linkAppend(parentId, childId) {
    var E = window.electronAPI;
    var res = await E.notebookGetNote(parentId);
    var parent = res && res.note;
    var ids = parent && Array.isArray(parent.appendAudioIds) ? parent.appendAudioIds.slice() : [];
    if (ids.indexOf(childId) < 0) ids.push(childId);
    await E.notebookUpdateNote(parentId, { appendAudioIds: ids });
    await E.notebookUpdateNote(childId, { parentAudioId: parentId });
  }

  /**
   * 保存一场采集。
   * @param {Object} capture { blob, text, utterances, durationMs, markers, answers }
   * @param {Object} opts { title }
   * @returns {Promise<{ok:boolean, noteId?:string, audioPath?:string, title?:string,
   *                    duplicate?:boolean, sidecarError?:string, error?:string}>}
   */
  async function save(capture, opts) {
    var E = window.electronAPI;
    var o = opts || {};
    var c = capture || {};
    var title = String(o.title || '').trim() || defaultTitle();
    var durationMs = Math.max(0, Math.round(Number(c.durationMs) || 0));
    var utterances = Array.isArray(c.utterances) ? c.utterances : [];
    var translations = c.translations && typeof c.translations === 'object' ? c.translations : {};
    var transcript = String(c.text || '').trim();
    var content = bilingualContent(transcript, title, utterances, translations);

    var bytes = await toBytes(c.blob);
    if (!bytes || !bytes.length) return { ok: false, error: '没有可保存的录音' };

    // 1) 音频落盘
    var audio;
    try {
      audio = await E.notebookSaveAudio({ bytes: bytes, ext: 'webm' });
    } catch (e) {
      audio = { success: false, error: e.message };
    }
    if (!audio || !audio.success || !audio.path) {
      return { ok: false, error: (audio && audio.error) || '录音保存失败' };
    }

    // 2) 语音笔记（会议记录）
    let noteRes;
    try {
      noteRes = await addNote({
        title: title,
        content: content,
        category: 'meeting',
        audioPath: audio.path,
        audioDuration: Math.round(durationMs / 100) / 10
      });
    } catch (e) {
      noteRes = { ok: false, error: e.message };
    }
    if (!noteRes.ok) {
      return {
        ok: false,
        audioPath: audio.path,
        error: noteRes.error + '（录音已保留）'
      };
    }

    // 2.5) 追加录音：把新录音挂到父音频（失败不阻断保存）
    var appendParentId = String(c.appendTo || '');
    var appendLinked = false;
    if (appendParentId && noteRes.note && noteRes.note.id) {
      try {
        await linkAppend(appendParentId, noteRes.note.id);
        appendLinked = true;
      } catch (e) {
        console.warn('[VoiceCapture] 追加关联失败:', e.message);
      }
    }

    // 3) 旁车 v2：逐句时间戳 / 标记章节 / 本场问答
    var answers = Array.isArray(c.answers) ? c.answers : [];
    var sidecarError = '';
    if (utterances.length) {
      try {
        var seg = await E.audioSegmentsSave({
          audioPath: audio.path,
          utterances: utterances,
          durationMs: durationMs,
          chapters: toChapters(c.markers, durationMs),
          answers: answers,
          translations: translations,
          language: c.language || '',
          // 说话人分离关闭（多语种/自动模式）时不伪造「说话人 A」，保持无说话人展示
          isNew: c.diarization !== false
        });
        if (!seg || !seg.success) sidecarError = (seg && seg.error) || '时间戳保存失败';
      } catch (e) {
        sidecarError = e.message;
      }
    }

    // 打标：本次刚结束的录音，工作台首次打开时自动整理问题清单
    try {
      if (window.sessionStorage) window.sessionStorage.setItem('memora:qaDigestPending', audio.path);
    } catch (_) {}

    return {
      ok: true,
      noteId: noteRes.note && noteRes.note.id,
      audioPath: audio.path,
      note: noteRes.note,
      title: (noteRes.note && noteRes.note.title) || title,
      duplicate: !!noteRes.duplicate,
      appendParentId: appendLinked ? appendParentId : '',
      sidecarError: sidecarError
    };
  }

  window.VoiceCaptureSave = { save: save, defaultTitle: defaultTitle, toChapters: toChapters };
})();
