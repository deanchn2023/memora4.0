// ============================================================
// audioExport.js — 导出菜单 / 片段生成 / 文本引用
// 挂 window.AudioExport。
// ============================================================
(function () {
  'use strict';

  const FORMATS = [
    { id: 'md', label: 'Markdown（章节 + 摘要 + 全文）' },
    { id: 'txt', label: '纯文本（时间戳 + 说话人）' },
    { id: 'srt', label: 'SRT 字幕' },
    { id: 'vtt', label: 'WebVTT 字幕（含说话人）' }
  ];

  const AudioExport = {
    /** 在按钮下方弹出格式菜单 */
    openMenu(anchor, onPick) {
      this.closeMenu();
      const rect = anchor.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.className = 'aks-menu';
      menu.id = 'aksExportMenu';
      menu.style.cssText = 'position:fixed;z-index:9000;top:' + (rect.bottom + 6) + 'px;left:' +
        Math.max(8, Math.min(window.innerWidth - 280, rect.left - 120)) + 'px;min-width:260px;';
      menu.innerHTML = FORMATS.map(f =>
        '<button type="button" class="aks-menu-item" data-format="' + f.id + '">' + f.label + '</button>'
      ).join('');
      document.body.appendChild(menu);
      menu.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-format]');
        if (!btn) return;
        this.closeMenu();
        onPick(btn.dataset.format);
      });
      setTimeout(() => {
        document.addEventListener('click', this._outside = (ev) => {
          if (!menu.contains(ev.target)) this.closeMenu();
        }, { once: true });
      }, 0);
    },

    closeMenu() {
      document.getElementById('aksExportMenu')?.remove();
      if (this._outside) {
        document.removeEventListener('click', this._outside);
        this._outside = null;
      }
    },

    async exportNote(noteId, format, segments) {
      const E = window.electronAPI;
      if (!E?.audioExport) return { success: false, error: '当前环境不支持导出' };
      return E.audioExport({ noteId, format, segments });
    },

    async clip(noteId, range, title) {
      const E = window.electronAPI;
      if (!E?.audioClip) return { success: false, error: '当前环境不支持片段生成' };
      return E.audioClip({
        noteId,
        startMs: range.startMs,
        endMs: range.endMs,
        title
      });
    },

    /** 选中句子的「文本 + 时间戳引用」复制到剪贴板 */
    async copyCitation(segments, range) {
      if (!range) return false;
      const utts = (segments.utterances || []).filter(u =>
        u.endMs > range.startMs && u.startMs < range.endMs);
      if (!utts.length) return false;
      const lines = utts.map(u => {
        const spk = window.AudioSidecar.speakerOf(segments, u.speakerId);
        return '[' + window.AudioSidecar.fmtShort(u.startMs) + ']' +
          (spk ? ' ' + spk.label + '：' : ' ') + u.text;
      });
      const text = lines.join('\n');
      try {
        if (window.electronAPI?.writeClipboardText) await window.electronAPI.writeClipboardText(text);
        else await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        return false;
      }
    }
  };

  window.AudioExport = AudioExport;
})();
