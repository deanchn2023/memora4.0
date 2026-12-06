/**
 * 视频渲染层状态单例
 *
 * - 列表/状态/当前项目集中在此，避免各面板各自 invoke；
 * - 保存统一走 patchCurrent（默认 400ms 防抖），flush() 强制落盘；
 * - 进度事件只订阅一次，回调合并列表与当前项目后派发 video:progress。
 */
(function () {
  'use strict';

  const SAVE_DELAY = 400;

  function tr(key, fallback) {
    try {
      const value = window.VideoI18n?.t?.(key);
      return value && value !== key ? value : fallback;
    } catch (_) { return fallback; }
  }

  function fail(code, message) {
    return { ok: false, error: { code, message } };
  }

  function api() {
    return window.VideoApi || null;
  }

  function errorOf(res, fallbackCode) {
    if (res && res.error && (res.error.code || res.error.message)) return res.error;
    return { code: fallbackCode || 'FAILED', message: tr('video.err.FAILED', '操作失败，请重试') };
  }

  const VideoStore = {
    status: null,
    list: { keyword: '', page: 0, pageSize: 8, total: 0, pages: 1, items: [] },
    current: null,
    lastError: null,
    _saveTimer: null,
    _pending: {},
    _subscribed: false,
    _offProgress: null,

    _noApi() {
      const message = tr('video.err.NO_API', '视频接口不可用，请重启应用');
      this.lastError = { code: 'NO_API', message };
      return fail('NO_API', message);
    },

    async loadStatus() {
      const a = api();
      if (!a) return this._noApi();
      const res = await a.status();
      if (!res || !res.ok) {
        this.lastError = errorOf(res, 'FAILED');
        return res;
      }
      this.status = res;
      return res;
    },

    async loadList() {
      const a = api();
      if (!a) return this._noApi();
      const res = await a.listProjects({
        keyword: this.list.keyword || '',
        page: this.list.page || 0,
        pageSize: this.list.pageSize || 8
      });
      if (!res || !res.ok) {
        this.lastError = errorOf(res, 'FAILED');
        return res;
      }
      this.list.items = Array.isArray(res.projects) ? res.projects : [];
      this.list.total = Number(res.total) || 0;
      this.list.page = Number(res.page) || 0;
      this.list.pages = Math.max(1, Number(res.pages) || 1);
      return res;
    },

    async openProject(id) {
      const a = api();
      if (!a) return this._noApi();
      const res = await a.getProject(id);
      if (!res || !res.ok) {
        this.lastError = errorOf(res, 'NOT_FOUND');
        return res;
      }
      this.current = res.project || null;
      return res;
    },

    /** 重新拉取当前项目（不丢失当前 id），用于页面数据滞后于后台的场景 */
    async reloadCurrent() {
      const id = this.current && this.current.id;
      if (!id) return null;
      const res = await this.openProject(id);
      return res && res.ok !== false ? this.current : null;
    },

    async createProject(title) {
      const a = api();
      if (!a) return this._noApi();
      const res = await a.createProject(title);
      if (!res || !res.ok) {
        this.lastError = errorOf(res, 'FAILED');
        return res;
      }
      return res;
    },

    async deleteProject(id) {
      const a = api();
      if (!a) return this._noApi();
      const res = await a.deleteProject(id);
      if (!res || !res.ok) {
        this.lastError = errorOf(res, 'NOT_FOUND');
        return res;
      }
      if (this.current && this.current.id === id) this.current = null;
      const before = this.list.items.length;
      this.list.items = this.list.items.filter((item) => item.id !== id);
      if (this.list.items.length < before) {
        this.list.total = Math.max(0, this.list.total - 1);
      }
      return res;
    },

    patchCurrent(patch, opts) {
      if (!this.current) return Promise.resolve(fail('NO_PROJECT', tr('video.err.NO_PROJECT', '请先打开一个视频项目')));
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return Promise.resolve(fail('INVALID_PATCH', tr('video.err.INVALID_PATCH', '更新内容格式不正确')));
      }
      Object.assign(this.current, patch);
      this._pending = Object.assign({}, this._pending, patch);
      if (opts && opts.immediate) return this.flush();
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.flush();
      }, SAVE_DELAY);
      return Promise.resolve({ ok: true, deferred: true });
    },

    async flush() {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      const project = this.current;
      const patch = this._pending;
      this._pending = {};
      if (!project || !Object.keys(patch).length) return { ok: true, skipped: true };
      const a = api();
      if (!a) {
        this._pending = Object.assign({}, patch, this._pending);
        return this._noApi();
      }
      const res = await a.updateProject(project.id, patch);
      if (!res || !res.ok) {
        this._pending = Object.assign({}, patch, this._pending);
        this.lastError = errorOf(res, 'FAILED');
        return res || fail('FAILED', tr('video.common.saveFailed', '保存失败，请稍后重试'));
      }
      if (this.current && this.current.id === project.id) {
        this.current = Object.assign({}, res.project || {}, this._pending);
      }
      const item = this.list.items.find((x) => x.id === project.id);
      if (item && res.project) {
        item.title = res.project.title || item.title;
        item.status = res.project.status || item.status;
        item.step = res.project.step || item.step;
        item.updatedAt = res.project.updatedAt || item.updatedAt;
        if (Array.isArray(res.project.outputs)) item.hasOutput = res.project.outputs.length > 0;
      }
      return res;
    },

    /** 合并任务进度到列表与当前项目，并派发 video:progress */
    applyProgress(job) {
      if (!job || typeof job !== 'object') return;
      const id = job.projectId || job.id;
      if (id) {
        const item = this.list.items.find((x) => x.id === id);
        if (item) {
          if (job.status) item.status = job.status;
          if (job.step != null) item.step = job.step;
          if (job.updatedAt) item.updatedAt = job.updatedAt;
          if (job.hasOutput != null) item.hasOutput = !!job.hasOutput;
        }
        if (this.current && this.current.id === id) {
          if (job.status) this.current.status = job.status;
          if (job.step != null) this.current.step = job.step;
        }
      }
      try {
        window.dispatchEvent(new CustomEvent('video:progress', { detail: job }));
      } catch (_) { /* ignore */ }
    },

    _ensureSubscribed() {
      if (this._subscribed) return;
      const a = api();
      if (!a || typeof a.onJobProgress !== 'function') return;
      this._subscribed = true;
      this._offProgress = a.onJobProgress((job) => this.applyProgress(job));
    }
  };

  VideoStore._ensureSubscribed();
  window.VideoStore = VideoStore;
})();
