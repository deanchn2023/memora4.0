// ============================================================
// audioWorkspaceActions.js — 语音工作台「更多」动作集
//
// 菜单构建与批量动作（翻译 / 片段 / 引用 / 插入正文 / 追加录音）。
// 所有函数以工作台实例 ws 作为第一参数，避免与 audioWorkspace 形成循环依赖。
// ============================================================
(function () {
  'use strict';

  let moreMenuOutside = null;

  /** 关闭「更多」菜单并注销外部点击监听 */
  function closeMoreMenu() {
    document.getElementById('aksMoreMenu')?.remove();
    if (moreMenuOutside) {
      document.removeEventListener('click', moreMenuOutside, true);
      moreMenuOutside = null;
    }
  }

  /** 在锚点下方展开「更多」菜单 */
  function openMoreMenu(ws, anchor) {
    window.AudioExport.closeMenu();
    closeMoreMenu();
    const rect = anchor.getBoundingClientRect();
    const items = [
      { id: 'chapters', label: '重新生成章节大纲' },
      { id: 'insights', label: '提炼关键词与金句' },
      { id: 'translate', label: '翻译转写（原文保留）' },
      { id: 'clip', label: '生成片段（当前句 / 已选句）' },
      { id: 'copy', label: '复制选中句引用' },
      { id: 'insert', label: '把转写插入正文' }
    ];
    const menu = document.createElement('div');
    menu.className = 'aks-menu';
    menu.id = 'aksMoreMenu';
    menu.style.cssText = 'position:fixed;z-index:9000;top:' + (rect.bottom + 6) + 'px;left:' +
      Math.max(8, Math.min(window.innerWidth - 280, rect.left - 180)) + 'px;min-width:250px;';
    menu.innerHTML = items.map(i =>
      '<button type="button" class="aks-menu-item" data-id="' + i.id + '">' + i.label + '</button>').join('') +
      '<label class="aks-menu-item aks-menu-check">翻译目标' +
        '<select id="aksTranslateLang">' +
          '<option>英文</option><option>中文</option><option>日文</option><option>韩文</option>' +
        '</select>' +
      '</label>' +
      '<label class="aks-menu-item aks-menu-check"><input type="checkbox" id="aksSelectMode"> 按句选择（片段 / 引用）</label>';
    document.body.appendChild(menu);
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-id]');
      if (!btn) return;
      const lang = menu.querySelector('#aksTranslateLang')?.value || '英文';
      closeMoreMenu();
      onMoreAction(ws, btn.dataset.id, { lang });
    });
    menu.querySelector('#aksSelectMode').addEventListener('change', (e) => {
      window.AudioTranscript.setSelectMode(e.target.checked);
      if (e.target.checked) ws._toast('已开启按句选择：点击句子勾选');
    });
    // 点击菜单外部（含切换页面）即关闭；菜单内的交互不会注销监听
    moreMenuOutside = (ev) => {
      if (!menu.contains(ev.target)) closeMoreMenu();
    };
    setTimeout(() => document.addEventListener('click', moreMenuOutside, true), 0);
  }

  async function onMoreAction(ws, id, opts) {
    if (id === 'chapters') return ws._generateChapters();
    if (id === 'insights') return ws._generateInsights();
    if (id === 'translate') return translate(ws, opts?.lang);
    if (id === 'clip') return clip(ws);
    if (id === 'copy') return copyCitation(ws);
    if (id === 'insert') return insertTranscript(ws);
  }

  async function translate(ws, lang) {
    const E = window.electronAPI;
    if (!E?.audioTranslate) return;
    // 本场语种非中文时默认翻成中文（原文保留），否则默认英文
    const segLang = String(ws?._segments?.language || '');
    const targetLang = lang || (segLang && segLang !== 'zh-CN' ? '中文' : '英文');
    ws._toast('正在翻译为' + targetLang + '…');
    const res = await E.audioTranslate({
      noteId: ws._noteId, targetLang, segments: ws._segments
    });
    if (res?.success) {
      const map = res.translations || {};
      ws._segments.translations = Object.assign({}, ws._segments.translations || {}, map);
      window.AudioTranscript.setTranslations(ws._segments.translations);
      // 批量译文同样持久化，重开工作台仍显示
      if (E.audioSegmentsSetTranslations && ws._note?.audioPath) {
        E.audioSegmentsSetTranslations({
          audioPath: ws._note.audioPath, translations: map
        }).catch(() => {});
      }
      ws._toast('已显示' + targetLang + '翻译（原文保留）');
    } else {
      ws._toast('翻译失败：' + (res?.error || '未知错误'));
    }
  }

  async function clip(ws) {
    const range = window.AudioTranscript.getSelectedRange();
    if (!range) { ws._toast('请先点击一句，或在「更多」中开启按句选择'); return; }
    ws._toast('正在生成片段…');
    const res = await window.AudioExport.clip(
      ws._noteId, range, (ws._note?.title || '语音') + '-片段');
    if (res?.success) ws._toast('片段已保存：' + res.path);
    else if (!res?.canceled) ws._toast('片段生成失败：' + (res?.error || '未知错误'));
  }

  async function copyCitation(ws) {
    const range = window.AudioTranscript.getSelectedRange();
    if (!range) { ws._toast('请先点击一句，或开启按句选择'); return; }
    const ok = await window.AudioExport.copyCitation(ws._segments, range);
    ws._toast(ok ? '引用已复制' : '复制失败');
  }

  async function insertTranscript(ws) {
    const text = window.AudioSidecar.plainTranscript(ws._segments);
    if (!text.trim()) { ws._toast('没有可插入的转写'); return; }
    const content = [ws._note.content, text].filter(Boolean).join('\n\n');
    try {
      await window.electronAPI.notebookUpdateNote(ws._noteId, { content });
      ws._note.content = content;
      ws._toast('已把转写插入正文');
    } catch (e) {
      ws._toast('插入失败：' + e.message);
    }
  }

  async function appendRecord(ws) {
    // 小忆速记优先：录完保存后自动把新录音挂回当前音频
    if (window.VoiceCapture && window.VoiceCapture.open) {
      window.VoiceCapture.open({ appendTo: ws._noteId });
      return;
    }
    // 兜底：小忆速记未加载时走旧录音弹窗
    const App = window.App;
    if (!App) return;
    App._akPendingAppendParent = ws._noteId;
    App.showTaskModal();
    await App._startVoiceInput();
  }

  window.AudioWorkspaceActions = {
    openMoreMenu, closeMoreMenu, onMoreAction, translate, clip, copyCitation, insertTranscript, appendRecord
  };
})();
