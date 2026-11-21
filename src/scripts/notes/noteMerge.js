'use strict';

/**
 * 记事本「合并为一个」：批量按钮 + 拖拽叠加共用同一套业务。
 *
 * 入口（app.js 仅做事件转发）：
 *  - 批量工具栏 #batchMergeNotes → mergeSelected()
 *  - 拖拽中部叠加到目标卡片 → mergeInto(targetId, dragIds)
 *
 * 规则：以目标记事项（批量时取列表中最靠前的一条）为基础，按列表顺序拼接
 * 正文 / 富文本 / 标签，来源记事项删除；提供 10 秒撤销。
 * 图片记事项：目标有封面则保留；目标无封面时取第一张来源图片作封面，
 * 其余来源图片转成记事本附件内嵌到富文本，合并后一条记事项内可展示多张图片。
 * 语音记事项无法在合并后保留音频文件，直接拒绝合并。
 */
(function () {
  const SEP_TEXT = '\n\n---\n\n';
  const SEP_HTML = '<hr style="border:none;border-top:1px solid var(--border-light);margin:16px 0;">';
  const IMAGE_EXT_RE = /^(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/;

  function t(key, fallback, params) {
    const text = window.i18n?.t ? window.i18n.t(key, params) : fallback;
    return text === key ? fallback : text;
  }

  function toast(message, type) {
    try { window.App?.showToast?.(message, type); } catch (_) {}
  }

  function escapeHtml(text) {
    return String(text || '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  /** 纯文本记事项补成 HTML，避免合并后富文本预览丢失这一段正文 */
  function textToHtml(text) {
    return String(text || '')
      .split(/\n{2,}/)
      .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
      .join('');
  }

  function activeCategory() {
    return document.querySelector('.category-item.active')?.dataset.category || 'all';
  }

  /** 合并成功后刷新列表并清空勾选 */
  async function refreshList() {
    try {
      document.querySelectorAll('.note-checkbox:checked').forEach(cb => {
        cb.checked = false;
        cb.closest('.note-item')?.classList.remove('note-selected');
      });
      window.App?.hideNotebookBatchBar?.();
      await window.App?.loadNotes?.(activeCategory());
    } catch (e) {
      console.error('[NoteMerge] refresh failed:', e);
    }
  }

  /** 按 key 去重合并（附件 / 文件引用 / 链接引用） */
  function unionBy(list, keyFn) {
    const seen = new Set();
    return list.filter(item => {
      const key = keyFn(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function dataUrlToBytes(dataUrl) {
    const base64 = String(dataUrl || '').split(',')[1] || '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /**
   * 图片记事项 → 附件形式的只读图片块。
   * 合并后图片以记事本附件保存，来源笔记删除不影响图片。
   */
  async function imageNoteToFigure(note) {
    const api = window.electronAPI;
    const read = await api.notebookGetImage(note.imagePath);
    if (!read?.success || !read.dataUrl) throw new Error('image unreadable: ' + note.imagePath);
    const rawExt = (String(note.imagePath).split('/').pop().split('.').pop() || 'png').toLowerCase();
    const mime = (/^data:image\/([a-z0-9+.-]+);/i.exec(read.dataUrl) || [])[1] || '';
    const mimeExt = mime === 'jpeg' ? 'jpg' : mime.replace(/[^a-z0-9]/g, '');
    // get-image 恒返回 image/png 的 dataURL，优先沿用文件真实扩展名（jpg 等）避免附件 MIME 错配
    const ext = IMAGE_EXT_RE.test(rawExt) ? rawExt : (/^[a-z0-9]{2,5}$/.test(mimeExt) ? mimeExt : 'png');
    const title = (note.title || '图片').trim() || '图片';
    const name = title.toLowerCase().endsWith('.' + ext) ? title : `${title}.${ext}`;
    const saved = await api.notebookExtras.saveAttachment({ name, ext, bytes: dataUrlToBytes(read.dataUrl) });
    if (!saved?.success || !saved.attachment) throw new Error('attachment save failed');
    return {
      attachment: saved.attachment,
      html: `<figure style="margin:0 0 12px"><img data-attachment-id="${saved.attachment.id}" alt="${escapeHtml(title)}" style="max-width:100%;border-radius:12px;display:block"/></figure>`,
    };
  }

  /** 语音记事项合并后无法保留音频文件，暂不支持 */
  function unsupported(note) {
    return !!note && !!note.audioPath;
  }

  /**
   * 把 sourceIds 合并进 targetId。
   * @returns {Promise<{success:boolean, error?:string}>}
   */
  async function mergeInto(targetId, sourceIds) {
    const ids = [...new Set((sourceIds || []).filter(id => id && id !== targetId))];
    if (!targetId || ids.length === 0) return { success: false, error: 'no-source' };
    const api = window.electronAPI;
    if (!api?.notebookGetNote) return { success: false, error: 'no-api' };

    let notes;
    try {
      const results = await Promise.all([targetId, ...ids].map(id => api.notebookGetNote(id)));
      notes = results.map(r => r?.note).filter(Boolean);
    } catch (e) {
      console.error('[NoteMerge] load notes failed:', e);
      toast(t('notebook.mergeFailed', '合并失败'), 'error');
      return { success: false, error: e.message };
    }

    const target = notes.find(n => n.id === targetId);
    const sources = ids.map(id => notes.find(n => n.id === id)).filter(Boolean);
    if (!target || sources.length === 0) {
      toast(t('notebook.mergeFailed', '合并失败：未找到记事项'), 'error');
      return { success: false, error: 'not-found' };
    }
    if ([target, ...sources].some(unsupported)) {
      toast(t('notebook.mergeUnsupported', '语音记事项暂不支持合并'), 'warning');
      return { success: false, error: 'unsupported' };
    }

    const ordered = [target, ...sources];
    // 目标没有封面图时，用第一张来源图片作为封面，合并后的卡片能直接看到图片
    const coverSource = target.imagePath ? null : (sources.find(n => n.imagePath) || null);
    const coverPath = target.imagePath || coverSource?.imagePath || null;
    // 附件 / 引用随内容一起并入，来源删除后正文里的引用仍然有效
    const mergedAttachments = unionBy(ordered.flatMap(n => n.attachments || []), a => a.id || a.name);
    const mergedFileRefs = unionBy(ordered.flatMap(n => n.fileRefs || []), r => r.path || r.name);
    const mergedUrlRefs = unionBy(ordered.flatMap(n => n.urlRefs || []), u => u.url);

    // 逐段拼正文：来源图片转成附件图片块（目标封面与自身 imagePath 由编辑器置顶展示）
    let mergedHtml = '';
    try {
      for (const note of ordered) {
        let part = (note.htmlContent || '').trim();
        if (!part) {
          const text = (note.content || '').trim();
          part = text ? textToHtml(text) : '';
        }
        if (note.imagePath && note.id !== targetId && note !== coverSource) {
          // eslint-disable-next-line no-await-in-loop
          const figure = await imageNoteToFigure(note);
          mergedAttachments.push(figure.attachment);
          part = figure.html + part;
        }
        if (part) mergedHtml += (mergedHtml ? SEP_HTML : '') + part;
      }
    } catch (e) {
      console.error('[NoteMerge] convert image failed:', e);
      toast(t('notebook.mergeImageFailed', '图片读取失败，未执行合并'), 'error');
      return { success: false, error: e.message };
    }

    const mergedContent = ordered.map(n => (n.content || '').trim()).filter(Boolean).join(SEP_TEXT);
    const mergedTags = [...new Set(ordered.flatMap(n => n.tags || []))];

    const backup = {
      targetId,
      target: {
        content: target.content || '',
        htmlContent: target.htmlContent || null,
        tags: target.tags || [],
        attachments: target.attachments || [],
        fileRefs: target.fileRefs || [],
        urlRefs: target.urlRefs || [],
        imagePath: target.imagePath || null,
      },
      sourceNotes: [],
    };

    try {
      const updateResult = await api.notebookUpdateNote(targetId, {
        content: mergedContent,
        htmlContent: mergedHtml || null,
        tags: mergedTags,
        attachments: mergedAttachments,
        fileRefs: mergedFileRefs,
        urlRefs: mergedUrlRefs,
        imagePath: coverPath,
      });
      if (!updateResult?.success) throw new Error(updateResult?.error || 'update failed');
    } catch (e) {
      console.error('[NoteMerge] merge failed:', e);
      toast(t('notebook.mergeFailed', '合并失败'), 'error');
      return { success: false, error: e.message };
    }

    // 来源逐条删除：单条失败不阻断整体合并，记录后提示手动检查
    let failed = 0;
    for (const note of sources) {
      let clearedImage = false;
      try {
        if (note.imagePath) {
          // 先解除 imagePath 再删除：主进程不会删图片文件，撤销合并时原样恢复
          // eslint-disable-next-line no-await-in-loop
          await api.notebookUpdateNote(note.id, { imagePath: null });
          clearedImage = true;
        }
        // eslint-disable-next-line no-await-in-loop
        const del = await api.notebookDeleteNote(note.id, 'merged into ' + targetId);
        if (del?.success === false) throw new Error('delete failed');
        backup.sourceNotes.push({ ...note });
      } catch (e) {
        if (clearedImage) {
          try { await api.notebookUpdateNote(note.id, { imagePath: note.imagePath }); } catch (_) {}
        }
        console.error('[NoteMerge] delete source failed:', note.id, e);
        failed += 1;
      }
    }

    await refreshList();
    showUndoToast(target, sources.length, backup);
    if (failed > 0) toast(t('notebook.mergePartial', '部分来源记事项删除失败，请手动检查'), 'warning');
    return { success: true };
  }

  /** 批量工具栏：列表中最靠前的一条作为合并目标 */
  async function mergeSelected() {
    const ids = [...document.querySelectorAll('.note-checkbox:checked')]
      .map(cb => cb.closest('.note-item')?.dataset.id)
      .filter(Boolean);
    if (ids.length < 2) {
      toast(t('notebook.mergeNeedTwo', '请至少选择 2 条记事项'), 'warning');
      return { success: false, error: 'need-two' };
    }
    return mergeInto(ids[0], ids.slice(1));
  }

  function showUndoToast(target, count, backup) {
    document.getElementById('mergeUndoToast')?.remove();
    const el = document.createElement('div');
    el.id = 'mergeUndoToast';
    el.className = 'merge-undo-toast';

    const text = document.createElement('span');
    text.className = 'merge-undo-text';
    text.textContent = t('notebook.mergeDone', `已合并 ${count} 条记事项到「${target.title || '无标题'}」`, {
      n: count,
      title: target.title || '无标题',
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'merge-undo-btn';
    btn.textContent = t('notebook.mergeUndo', '撤销');

    el.append(text, btn);
    document.body.appendChild(el);
    const autoHide = setTimeout(() => el.remove(), 10000);
    btn.addEventListener('click', async () => {
      clearTimeout(autoHide);
      el.remove();
      await undoMerge(backup);
    });
  }

  async function undoMerge(backup) {
    const api = window.electronAPI;
    try {
      await api.notebookUpdateNote(backup.targetId, backup.target);
      for (const note of backup.sourceNotes) {
        // eslint-disable-next-line no-await-in-loop
        await api.notebookAddNote(note);
      }
      toast(t('notebook.mergeUndone', '已撤销合并'), 'success');
      await refreshList();
    } catch (e) {
      console.error('[NoteMerge] undo failed:', e);
      toast(t('notebook.mergeUndoFailed', '撤销失败'), 'error');
    }
  }

  function bind() {
    document.getElementById('batchMergeNotes')?.addEventListener('click', () => {
      mergeSelected();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  window.NoteMerge = { mergeInto, mergeSelected };
})();
