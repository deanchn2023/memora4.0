'use strict';

/**
 * DSH 工作台输入框预填桥
 *
 * 用途：关于页的「对话配置」引导点击后，打开 DSH 工作台并把指令填入输入框，
 * 由用户确认后自行发送。不自动发送、不代替用户确认配置变更。
 *
 * 实现：webview.executeJavaScript 在 guest 页面内查找可见 textarea（DSH 输入框为
 * 受控 textarea），用原生 value setter + input 事件写入；失败时退回 execCommand，
 * 再失败则复制到剪贴板并提示用户粘贴。
 */
(function () {
  const READY_TIMEOUT_MS = 20000;
  const POLL_MS = 250;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function toast(message, type) {
    try {
      if (window.App && typeof window.App.showToast === 'function') {
        window.App.showToast(message, type || 'success');
        return;
      }
    } catch (_) {}
    console.log(`[DshBridge] ${message}`);
  }

  function copyToClipboard(text) {
    try {
      if (window.electronAPI && typeof window.electronAPI.writeClipboardText === 'function') {
        window.electronAPI.writeClipboardText(text);
        return true;
      }
    } catch (_) {}
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    return false;
  }

  async function waitForGuest(timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const wv = document.getElementById('dshWebview');
      if (wv && window.App && window.App._dshGuestReady) return wv;
      await sleep(POLL_MS);
    }
    return null;
  }

  /** 在 guest 页面内执行的注入脚本（返回 {ok, reason, length}） */
  function buildInjector(text) {
    return `(function () {
      const text = ${JSON.stringify(String(text || ''))};
      const visible = (el) => {
        try {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 80 && r.height > 20 && s.display !== 'none'
            && s.visibility !== 'hidden' && s.opacity !== '0';
        } catch (_) { return false; }
      };
      const areas = Array.from(document.querySelectorAll('textarea')).filter(visible);
      let target = areas.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return ((rb.width * rb.height) - (ra.width * ra.height)) || (rb.bottom - ra.bottom);
      })[0];
      let kind = 'textarea';
      if (!target) {
        const editables = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(visible);
        target = editables[editables.length - 1] || null;
        kind = 'contenteditable';
      }
      if (!target) return { ok: false, reason: 'no-input' };

      target.focus();
      if (kind === 'textarea') {
        try {
          const proto = window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype;
          const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(target, text);
          else target.value = text;
          target.dispatchEvent(new Event('input', { bubbles: true }));
          target.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (_) {}
        if (target.value !== text) {
          try {
            target.setSelectionRange(0, target.value.length);
            document.execCommand('insertText', false, text);
          } catch (_) {}
        }
        try { target.setSelectionRange(target.value.length, target.value.length); } catch (_) {}
        return { ok: target.value === text, kind, length: target.value.length };
      }

      try {
        target.textContent = text;
        target.dispatchEvent(new InputEvent('input', { bubbles: true }));
      } catch (_) {}
      return { ok: true, kind };
    })()`;
  }

  async function openWithPrompt(text) {
    const prompt = String(text || '').trim();
    if (!prompt) return false;
    const App = window.App;

    try {
      if (App && typeof App.hideSettingsModal === 'function') App.hideSettingsModal();
      if (App && typeof App.showAIAssistantView === 'function') App.showAIAssistantView();
      if (App && typeof App._ensureDshWorkbench === 'function') {
        await App._ensureDshWorkbench();
      }

      const wv = await waitForGuest(READY_TIMEOUT_MS);
      if (!wv) throw new Error('工作台尚未就绪');

      let result = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          result = await wv.executeJavaScript(buildInjector(prompt), true);
        } catch (e) {
          result = { ok: false, reason: e.message };
        }
        if (result && result.ok) break;
        await sleep(400);
      }

      if (result && result.ok) {
        toast('已填入 DSH 输入框，确认后发送即可应用配置', 'success');
        return true;
      }
      throw new Error((result && result.reason) || '未找到输入框');
    } catch (e) {
      copyToClipboard(prompt);
      toast(`自动填入失败（${e.message}），指令已复制，请粘贴到 DSH 输入框`, 'warning');
      return false;
    }
  }

  window.DshBridge = { openWithPrompt, copyToClipboard };
})();
