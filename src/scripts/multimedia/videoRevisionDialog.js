/**
 * 「生成新一版」修改要求对话框
 *
 * 收集多行补充信息；可选添加补充文档。
 * 文档在点击确认时加入项目素材，开始制作时随素材一并上传挂载给云端。
 */
(function () {
  'use strict';

  function t(key) {
    return window.VideoI18n ? window.VideoI18n.t(key) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function baseName(file) {
    const parts = String(file || '').split(/[\\/]/);
    return parts[parts.length - 1] || String(file || '');
  }

  function hasApi() {
    return !!(window.VideoApi && typeof window.VideoApi.addMaterialPaths === 'function');
  }

  /** 导入文档并写入 project.source.materials，保证后续启动时进入上传挂载清单 */
  async function attachDocs(projectId, paths) {
    const api = window.VideoApi;
    const imported = await api.addMaterialPaths(projectId, paths);
    if (!imported || imported.ok === false) return imported || { ok: false };
    const files = Array.isArray(imported.files) ? imported.files : [];
    if (!files.length) return { ok: true };
    const latest = await api.getProject(projectId);
    if (!latest || latest.ok === false || !latest.project) {
      return { ok: false, error: { code: 'LOAD_FAILED', message: t('video.revision.docsFailed') } };
    }
    const project = latest.project;
    const source = Object.assign({}, project.source || {});
    const list = Array.isArray(source.materials) ? source.materials.map((item) => Object.assign({}, item)) : [];
    const seen = new Set(list.map((item) => item.path));
    files.forEach((file) => {
      if (!file || !file.path || seen.has(file.path)) return;
      seen.add(file.path);
      list.push(file);
    });
    source.type = 'materials';
    source.materials = list;
    if (!Array.isArray(source.links)) source.links = [];
    const saved = await api.updateProject(projectId, { source });
    if (!saved || saved.ok === false) return saved || { ok: false };
    if (window.VideoStore && window.VideoStore.current &&
        window.VideoStore.current.id === projectId && saved.project) {
      window.VideoStore.current = saved.project;
    }
    return saved;
  }

  function open(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const withDocs = !!opts.projectId;
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'vr-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.innerHTML =
        '<div class="vr-card">' +
          '<h3 class="vr-title">' + esc(opts.title || t('video.revision.title')) + '</h3>' +
          '<p class="vr-hint">' + esc(opts.hint || t('video.revision.hint')) + '</p>' +
          '<textarea class="vs-textarea vr-input" data-vr-input rows="5" ' +
            'placeholder="' + esc(opts.placeholder || t('video.revision.placeholder')) + '">' +
            esc(opts.defaultValue || '') + '</textarea>' +
          (withDocs
            ? '<div class="vr-docs">' +
                '<div class="vr-docs-head">' +
                  '<span class="vr-docs-title">' + esc(t('video.revision.docsTitle')) + '</span>' +
                  '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vr-pick>' +
                    esc(t('video.revision.docsPick')) + '</button>' +
                '</div>' +
                '<p class="vr-docs-hint">' + esc(t('video.revision.docsHint')) + '</p>' +
                '<ul class="vr-docs-list" data-vr-docs></ul>' +
                '<p class="vr-docs-error" data-vr-docs-error hidden></p>' +
              '</div>'
            : '') +
          '<p class="vr-error" data-vr-error hidden>' + esc(t('video.revision.required')) + '</p>' +
          '<div class="vr-actions">' +
            '<button type="button" class="vs-btn vs-btn-ghost" data-vr-cancel>' +
              esc(t('video.revision.cancel')) + '</button>' +
            '<button type="button" class="vs-btn vs-btn-primary" data-vr-confirm>' +
              esc(opts.confirm || t('video.revision.confirm')) + '</button>' +
          '</div>' +
        '</div>';

      const input = overlay.querySelector('[data-vr-input]');
      const error = overlay.querySelector('[data-vr-error]');
      const docsList = overlay.querySelector('[data-vr-docs]');
      const docsError = overlay.querySelector('[data-vr-docs-error]');
      const pickBtn = overlay.querySelector('[data-vr-pick]');
      const confirmBtn = overlay.querySelector('[data-vr-confirm]');
      const picked = [];
      let closed = false;

      function showDocsError(message) {
        if (!docsError) return;
        docsError.textContent = message || t('video.revision.docsFailed');
        docsError.hidden = false;
      }

      function renderDocs() {
        if (!docsList) return;
        if (!picked.length) {
          docsList.innerHTML = '<li class="vr-docs-empty">' + esc(t('video.revision.docsEmpty')) + '</li>';
          return;
        }
        docsList.innerHTML = picked.map((item, index) => (
          '<li class="vr-doc">' +
            '<span class="vr-doc-name" title="' + esc(item.path) + '">' + esc(item.name) + '</span>' +
            '<button type="button" class="vr-doc-remove" data-vr-remove="' + index + '" ' +
              'aria-label="' + esc(t('video.revision.docsRemove')) + '">×</button>' +
          '</li>'
        )).join('');
      }

      const close = (value) => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        resolve(value);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') close(null);
      };

      if (docsList) renderDocs();
      if (pickBtn) {
        pickBtn.addEventListener('click', async () => {
          if (closed || !hasApi() || typeof window.VideoApi.pickRevisionDocs !== 'function') {
            showDocsError(t('video.err.NO_API'));
            return;
          }
          const label = pickBtn.textContent;
          pickBtn.disabled = true;
          pickBtn.textContent = t('video.revision.docsPicking');
          try {
            const res = await window.VideoApi.pickRevisionDocs();
            if (closed) return;
            if (!res || res.ok === false) {
              showDocsError((res && res.error && res.error.message) || t('video.revision.docsFailed'));
              return;
            }
            if (res.canceled) return;
            (Array.isArray(res.paths) ? res.paths : []).forEach((file) => {
              const path = String(file || '');
              if (!path || picked.some((item) => item.path === path)) return;
              picked.push({ path, name: baseName(path) });
            });
            docsError.hidden = true;
            renderDocs();
          } catch (_) {
            if (!closed) showDocsError(t('video.revision.docsFailed'));
          } finally {
            if (!closed && pickBtn.isConnected) {
              pickBtn.disabled = false;
              pickBtn.textContent = label;
            }
          }
        });
      }
      if (docsList) {
        docsList.addEventListener('click', (event) => {
          const btn = event.target && event.target.closest ? event.target.closest('[data-vr-remove]') : null;
          if (!btn) return;
          const index = Number(btn.getAttribute('data-vr-remove'));
          if (!Number.isInteger(index) || index < 0) return;
          picked.splice(index, 1);
          renderDocs();
        });
      }

      overlay.querySelector('[data-vr-cancel]').addEventListener('click', () => close(null));
      confirmBtn.addEventListener('click', async () => {
        if (closed) return;
        const text = String(input.value || '').trim();
        if (!text) {
          error.hidden = false;
          input.focus();
          return;
        }
        if (picked.length && withDocs) {
          const label = confirmBtn.textContent;
          confirmBtn.disabled = true;
          confirmBtn.textContent = t('video.revision.docsAdding');
          let res;
          try {
            res = await attachDocs(opts.projectId, picked.map((item) => item.path));
          } catch (_) {
            res = { ok: false };
          }
          if (closed) return;
          if (!res || res.ok === false) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = label;
            showDocsError((res && res.error && res.error.message) || t('video.revision.docsFailed'));
            return;
          }
        }
        close(text);
      });
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) close(null);
      });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(overlay);
      setTimeout(() => {
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) { /* ignore */ }
      }, 0);
    });
  }

  window.VideoRevisionDialog = { open };
})();
