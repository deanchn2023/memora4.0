/**
 * 视频视图控制器
 *
 * 只负责外壳顶栏、列表/工作台切换与全局事件桥接；
 * 列表由 VideoLibrary 渲染，工作台由后续 VideoStudio.mount 接入。
 */
(function () {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  const VideoView = {
    name: 'videoView',
    container: null,
    mode: 'list',
    _booted: false,
    _bound: false,
    _localeBound: false,
    _loading: true,
    _refreshing: false,
    _creating: false,

    init() {
      const host = document.getElementById('mmVideoHost');
      if (!host) return;
      this.container = host;
      if (!host.querySelector('.vv-shell')) {
        host.innerHTML =
          '<div class="vv-shell">' +
            '<div class="vv-topbar" id="vvTopbar"></div>' +
            '<div class="vv-body" id="vvBody"></div>' +
          '</div>';
      }
      if (!this._bound) {
        this._bound = true;
        this.container.addEventListener('click', (e) => this._onClick(e));
      }
      if (!this._localeBound) {
        this._localeBound = true;
        window.VideoI18n.onChange(() => {
          this.renderTopbar();
          if (this.mode === 'studio') this.renderStudio();
          else this.renderList();
        });
      }
      if (this._booted) return;
      this._booted = true;
      this._loading = true;
      this.renderTopbar();
      const body = document.getElementById('vvBody');
      if (body) body.innerHTML = '<div class="vv-loading">' + esc(t('video.loading')) + '</div>';
      this.refresh();
    },

    show() {
      if (!this.container) this.init();
      this.container = this.container || document.getElementById('mmVideoHost');
      if (!this.container) return;
      this.container.classList.remove('hidden');
      if (this._loading) return;
      if (window.VideoStore && window.VideoStore.current) this.renderStudio();
      else this.renderList();
    },

    async refresh() {
      if (!window.VideoStore) return;
      if (this._refreshing) return;
      this._refreshing = true;
      let listRes = null;
      try {
        const out = await Promise.all([
          window.VideoStore.loadStatus(),
          window.VideoStore.loadList()
        ]);
        listRes = out[1];
      } finally {
        this._refreshing = false;
        this._loading = false;
      }
      if (listRes && listRes.ok === false) {
        this.toast(this._errorText(listRes, 'video.toast.loadFailed'), 'error');
      }
      if (window.VideoStore.current) this.renderStudio();
      else this.renderList();
    },

    renderTopbar() {
      const bar = document.getElementById('vvTopbar');
      if (!bar) return;
      bar.innerHTML = this._topbarHtml();
    },

    _topbarHtml() {
      const store = window.VideoStore;
      const status = store && store.status;
      const project = store && store.current;
      const cap = status && status.keyConfigured === false
        ? '<button type="button" class="vv-cap warn" data-vv-settings="1">' +
            '<span class="vv-cap-dot"></span>' + esc(t('video.cap.noKey')) +
          '</button>'
        : '';

      if (this.mode === 'studio' && project) {
        const sub = window.VideoI18n.stepLabel(project.step) + ' · ' + window.VideoI18n.statusLabel(project.status);
        return (
          '<button type="button" class="vv-back" data-vv-back="1">‹ ' + esc(t('video.btn.back')) + '</button>' +
          '<div class="vv-heading">' +
            '<div class="vv-title">' + esc(project.title || t('video.untitled')) + '</div>' +
            '<div class="vv-subtitle">' + esc(sub) + '</div>' +
          '</div>' +
          '<div class="vv-actions">' + cap +
            '<button type="button" class="vv-btn primary" data-vv-save-back="1">' + esc(t('video.btn.saveBack')) + '</button>' +
          '</div>'
        );
      }

      return (
        '<div class="vv-heading">' +
          '<div class="vv-title">' + esc(t('video.title')) + '</div>' +
          '<div class="vv-subtitle">' + esc(t('video.subtitle')) + '</div>' +
        '</div>' +
        '<div class="vv-actions">' + cap +
          '<button type="button" class="vv-btn ghost" data-vv-import="1">' + esc(t('video.importCode')) + '</button>' +
          '<button type="button" class="vv-btn primary" data-vv-new="1">＋ ' + esc(t('video.newProject')) + '</button>' +
        '</div>'
      );
    },

    renderList() {
      this.mode = 'list';
      this.renderTopbar();
      const body = document.getElementById('vvBody');
      if (!body) return;
      if (window.VideoLibrary && typeof window.VideoLibrary.render === 'function') {
        window.VideoLibrary.render(body);
      } else {
        body.innerHTML = '<div class="vv-loading">' + esc(t('video.loading')) + '</div>';
      }
    },

    renderStudio() {
      const store = window.VideoStore;
      const project = store && store.current;
      if (!project) {
        this.renderList();
        return;
      }
      this.mode = 'studio';
      this.renderTopbar();
      const body = document.getElementById('vvBody');
      if (!body) return;
      if (window.VideoStudio && typeof window.VideoStudio.mount === 'function') {
        window.VideoStudio.mount({
          container: body,
          project,
          onExit: () => this._exitStudio()
        });
      } else {
        body.innerHTML = '<div class="vv-loading">' + esc(t('video.workbench.loading')) + '</div>';
      }
    },

    async openProject(id) {
      if (!id || !window.VideoStore) return;
      const res = await window.VideoStore.openProject(id);
      if (!res || !res.ok) {
        this.toast(this._errorText(res, 'video.toast.openFailed'), 'error');
        return;
      }
      this.renderStudio();
    },

    async createProject(title) {
      if (this._creating || !window.VideoStore) return;
      this._creating = true;
      try {
        const res = await window.VideoStore.createProject(title || t('video.defaultTitle'));
        if (!res || !res.ok) {
          this.toast(this._errorText(res, 'video.err.FAILED'), 'error');
          return;
        }
        const id = res.project && res.project.id;
        if (!id) {
          this.toast(t('video.err.FAILED'), 'error');
          return;
        }
        await this.openProject(id);
      } finally {
        this._creating = false;
      }
    },

    async _exitStudio() {
      const store = window.VideoStore;
      if (!store || !store.current) {
        this.renderList();
        return;
      }
      const res = await store.flush();
      if (res && res.ok === false) {
        this.toast(this._errorText(res, 'video.toast.saveFailed'), 'error');
        return;
      }
      if (!(res && res.skipped)) this.toast(t('video.toast.saved'), 'success');
      store.current = null;
      await this.refresh();
    },

    _onClick(e) {
      const target = e.target && e.target.closest ? e.target.closest(
        '[data-vv-back],[data-vv-save-back],[data-vv-import],[data-vv-new],[data-vv-settings]'
      ) : null;
      if (!target) return;
      if (target.hasAttribute('data-vv-settings')) {
        window.dispatchEvent(new CustomEvent('video:open-settings'));
        return;
      }
      if (target.hasAttribute('data-vv-import')) {
        window.dispatchEvent(new CustomEvent('video:import-materials'));
        return;
      }
      if (target.hasAttribute('data-vv-new')) {
        this.createProject(t('video.defaultTitle'));
        return;
      }
      this._exitStudio();
    },

    _errorText(res, fallbackKey) {
      const code = res && res.error && res.error.code;
      if (code) {
        const key = 'video.err.' + code;
        const text = t(key);
        if (text !== key) return text;
      }
      return t(fallbackKey || 'video.err.FAILED');
    },

    toast(msg, type) {
      if (!msg) return;
      try {
        if (window.App && typeof window.App.showToast === 'function') {
          window.App.showToast(msg, type || 'success');
          return;
        }
      } catch (_) { /* ignore */ }
      console.warn('[VideoView]', msg);
    }
  };

  window.VideoView = VideoView;
})();
