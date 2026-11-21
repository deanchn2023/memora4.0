'use strict';

/**
 * 豆包任务附件：选择 / 拖拽 / 校验 / 提交清单。
 * 与服务端 runner 的限制保持一致：20 个、单文件 50MB、合计 200MB。
 */

(function () {
  const MAX_FILES = 20;
  const MAX_FILE_BYTES = 50 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

  function create(opts) {
    const options = opts || {};
    const api = options.api;
    const onHint = options.onHint || function () {};
    const ui = window.PanelDoubaoUI;
    const el = ui.el;
    let items = [];
    let pickBtn = null;
    let chipsEl = null;

    function totalBytes() {
      return items.reduce((n, it) => n + (it.size || 0), 0);
    }

    function render() {
      if (!chipsEl) return;
      chipsEl.innerHTML = '';
      chipsEl.hidden = items.length === 0;
      items.forEach((it, idx) => {
        const chip = el('span', 'db-attach-chip');
        chip.appendChild(el('span', 'db-attach-name', it.name));
        if (it.size) chip.appendChild(el('span', 'db-attach-size', ui.fmtSize(it.size)));
        const x = el('button', 'db-attach-remove', '×');
        x.title = '移除';
        x.addEventListener('click', () => remove(idx));
        chip.appendChild(x);
        chipsEl.appendChild(chip);
      });
    }

    function add(files) {
      const list = Array.isArray(files) ? files : [];
      let rejected = 0;
      for (const f of list) {
        const abs = String((f && f.path) || '');
        if (!abs) { rejected++; continue; }
        if (items.some((it) => it.path === abs)) continue;
        if (items.length >= MAX_FILES) { onHint(`最多添加 ${MAX_FILES} 个文件`); break; }
        if ((f.size || 0) > MAX_FILE_BYTES) {
          onHint(`「${f.name || abs}」超过 50MB，已跳过`);
          rejected++;
          continue;
        }
        if (totalBytes() + (f.size || 0) > MAX_TOTAL_BYTES) {
          onHint('附件合计超过 200MB，已跳过');
          break;
        }
        items.push({ path: abs, name: f.name || abs.split(/[\\/]/).pop() || abs, size: f.size || 0 });
      }
      if (rejected && !items.length) onHint('没有可添加的文件');
      render();
    }

    function remove(index) {
      items.splice(index, 1);
      render();
    }

    function clear() {
      items = [];
      render();
    }

    function payload() {
      return items.map((it) => ({ path: it.path, name: it.name }));
    }

    function bind(els) {
      pickBtn = els && els.pick;
      chipsEl = els && els.chips;
      if (pickBtn) {
        pickBtn.addEventListener('click', async () => {
          try {
            const r = await api.doubaoPickFiles();
            if (!r || !r.ok) { onHint('选择文件失败'); return; }
            if (!r.canceled) add(r.files);
          } catch (e) {
            onHint('选择文件失败');
          }
        });
      }
      const zone = els && els.zone;
      if (zone) {
        const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
        zone.addEventListener('dragover', (e) => {
          stop(e);
          zone.classList.add('db-drag');
        });
        zone.addEventListener('dragleave', (e) => {
          stop(e);
          zone.classList.remove('db-drag');
        });
        zone.addEventListener('drop', (e) => {
          stop(e);
          zone.classList.remove('db-drag');
          const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
          if (!files.length) return;
          add(files);
        });
      }
      render();
    }

    return {
      bind,
      add,
      remove,
      clear,
      payload,
      render,
      count: () => items.length,
      totalBytes,
      MAX_FILES,
    };
  }

  window.PanelDoubaoAttach = { create, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES };
})();
