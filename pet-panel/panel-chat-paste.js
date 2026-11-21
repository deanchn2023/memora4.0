'use strict';

/**
 * 对话输入框粘贴附件：图片 / 文件 / 文件夹 / zip。
 *
 * 有本地路径的剪贴板文件直接引用；截图等无路径数据落盘后再引用；
 * 纯路径文本（如 Finder 复制的文件夹 / ⌥⌘C 路径）交给主进程校验。
 * 快速问答不支持附件，只提示不写入。
 */

(function () {
  const PATH_LINE = /^(?:file:\/\/|\/|~\/)/i;

  function create(opts) {
    const options = opts || {};
    const api = options.api;
    const attach = options.attach;
    const onHint = options.onHint || function () {};
    const getMode = options.getMode || function () { return 'quick'; };

    function supported() {
      return getMode() !== 'quick';
    }

    function readBuffer(file) {
      if (file.arrayBuffer) return file.arrayBuffer();
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('读取失败'));
        reader.readAsArrayBuffer(file);
      });
    }

    async function addDataFile(file) {
      const buf = await readBuffer(file);
      const name = file.name || `粘贴图片-${Date.now()}.png`;
      const r = await api.saveChatAttachment({ name, data: buf });
      if (!r || !r.ok) {
        onHint((r && r.error) || '粘贴附件保存失败');
        return;
      }
      attach.add([{ path: r.path, name: r.name || name, size: r.size || 0 }]);
    }

    async function addFiles(files) {
      let added = 0;
      for (const f of files) {
        const p = f.path || '';
        if (p) {
          attach.add([{ path: p, name: f.name || p.split(/[\\/]/).pop(), size: f.size || 0 }]);
          added += 1;
          continue;
        }
        if (!f.size) {
          onHint('暂不支持该类型剪贴板内容，请用「＋文件」选择');
          continue;
        }
        try {
          await addDataFile(f);
          added += 1;
        } catch (e) {
          onHint((e && e.message) || '读取剪贴板附件失败');
        }
      }
      if (added) onHint(`已添加 ${added} 个附件`);
    }

    function pathCandidates(text) {
      const raw = String(text || '').trim();
      if (!raw || raw.length > 4000) return [];
      const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!lines.length) return [];
      return lines.every((s) => PATH_LINE.test(s)) ? lines : [];
    }

    async function onPaste(e) {
      if (!attach) return;
      const cd = e.clipboardData;
      if (!cd) return;
      const files = Array.from(cd.files || []);
      const paths = files.length ? [] : pathCandidates(cd.getData('text/plain'));
      if (!files.length && !paths.length) return;
      e.preventDefault();
      if (!supported()) {
        onHint('快速问答不支持附件，请切换到「深度执行」或「豆包工作」');
        return;
      }
      if (files.length) {
        await addFiles(files);
        return;
      }
      if (!api.chatAttachPaths) {
        onHint('当前版本不支持粘贴路径');
        return;
      }
      try {
        const r = await api.chatAttachPaths({ paths });
        if (!r || !r.ok) {
          onHint((r && r.error) || '未找到可添加的文件或文件夹');
          return;
        }
        attach.add(r.items);
        onHint(`已添加 ${r.items.length} 个附件`);
      } catch (_) {
        onHint('粘贴附件失败');
      }
    }

    function bind(input) {
      if (!input) return;
      input.addEventListener('paste', (e) => {
        onPaste(e).catch(() => onHint('粘贴附件失败'));
      });
    }

    return { bind, onPaste };
  }

  window.PanelChatPaste = { create };
})();
