/**
 * 视频工作台外壳
 *
 * 只负责 7 步布局、步骤门禁、顶栏、右侧建议/决策与子步骤装配；
 * 各步骤内容由 videoIntake / videoConcepts / videoSample / videoScript 渲染。
 */
(function () {
  'use strict';

  const TOTAL_STEPS = 7;
  const STEP_MODULES = {
    1: 'VideoIntake',
    2: 'VideoConcepts',
    3: 'VideoSample',
    4: 'VideoScript',
    5: 'VideoProduction',
    6: 'VideoQa',
    7: 'VideoDelivery'
  };
  const STATUS_TONE = {
    draft: 'muted',
    creating: 'blue',
    create_unknown: 'amber',
    running: 'blue',
    idle: 'muted',
    completed: 'green',
    failed: 'red',
    timeout: 'amber',
    needs_attention: 'amber'
  };

  function t(key, params) {
    return window.VideoI18n ? window.VideoI18n.t(key, params) : key;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hasText(value) {
    return String(value == null ? '' : value).trim().length > 0;
  }

  function clampStep(value) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) ? Math.min(TOTAL_STEPS, Math.max(1, n)) : 1;
  }

  function scenesOf(project) {
    const sb = project && project.storyboard;
    return sb && Array.isArray(sb.scenes) ? sb.scenes : [];
  }

  function storyboardReady(project) {
    const scenes = scenesOf(project);
    return scenes.length > 0 && scenes.every((s) => hasText(s && s.narration));
  }

  function outputsReady(project) {
    return !!(project && Array.isArray(project.outputs) && project.outputs.length > 0);
  }

  /** 7 步门禁；供导航与外部冒烟测试复用 */
  function canEnter(step, project) {
    const n = Number(step);
    if (!Number.isFinite(n) || n < 1 || n > TOTAL_STEPS) return false;
    if (!project) return n === 1;
    if (n === 1) return true;
    const answers = (project.intake && project.intake.answers) || {};
    if (n === 2) return hasText(answers.purpose) && hasText(answers.audience);
    const concepts = Array.isArray(project.concepts) ? project.concepts : [];
    if (n === 3) return concepts.length > 0 && hasText(project.selectedConceptId);
    if (n === 4) {
      return !!project.sample && (!!project.sample.confirmedAt || Number(project.step) >= 4);
    }
    if (n === 5) return storyboardReady(project) || Number(project.step) >= 5;
    if (n === 6 || n === 7) return outputsReady(project);
    return false;
  }

  function lockMessage(step) {
    const key = 'video.studio.lock.' + Number(step);
    const text = t(key);
    return text === key ? t('video.err.UNAVAILABLE') : text;
  }

  function errorText(res, fallbackKey) {
    const code = res && res.error && res.error.code;
    if (code) {
      const key = 'video.err.' + code;
      const text = t(key);
      if (text !== key) return text;
    }
    const msg = res && res.error && res.error.message;
    return msg || t(fallbackKey || 'video.err.FAILED');
  }

  function statusText(project) {
    const status = String((project && project.status) || 'draft');
    return window.VideoI18n ? window.VideoI18n.statusLabel(status) : status;
  }

  function statusTone(project) {
    return STATUS_TONE[String((project && project.status) || 'draft')] || 'muted';
  }

  function hhmm(value) {
    const d = new Date(String(value || ''));
    if (Number.isNaN(d.getTime())) return '--:--';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function decisionLines(project) {
    const list = Array.isArray(project && project.decisions) ? project.decisions : [];
    return list.slice(-8).map((item) => {
      const action = typeof item === 'string' ? item : (item && item.action) || '';
      let detail = item && item.detail;
      if (detail && typeof detail === 'object') {
        detail = detail.title || detail.text || '';
      }
      return (
        '<div class="vs-decision">' +
          '<time class="vs-decision-time">' + esc(hhmm(item && item.at)) + '</time>' +
          '<span class="vs-decision-body">' +
            '<span class="vs-decision-action">' + esc(action) + '</span>' +
            (detail ? '<span class="vs-decision-detail">' + esc(detail) + '</span>' : '') +
          '</span>' +
        '</div>'
      );
    }).join('');
  }

  function stepNavHtml(project) {
    const current = clampStep(project.step); const finished = String((project && project.status) || '') === 'completed';
    let html = '';
    for (let n = 1; n <= TOTAL_STEPS; n += 1) {
      const unlocked = canEnter(n, project);
      const state = n === current ? (finished ? 'done' : 'active') : (unlocked ? (n < current ? 'done' : 'ready') : 'locked');
      const stateKey = n === current && finished ? 'complete' : state;
      const label = window.VideoI18n ? window.VideoI18n.stepLabel(n) : String(n);
      html +=
        '<button type="button" class="vs-step ' + state + '" data-vs-step="' + n + '"' +
          (unlocked ? '' : ' aria-disabled="true"') + '>' +
          '<span class="vs-step-num">' + (state === 'done' ? '✓' : n) + '</span>' +
          '<span class="vs-step-text">' +
            '<span class="vs-step-name">' + esc(label) + '</span>' +
            '<span class="vs-step-state">' + esc(t('video.studio.state.' + stateKey)) + '</span>' +
          '</span>' +
        '</button>';
    }
    return html;
  }

  function asideHtml(project) {
    const step = clampStep(project.step);
    const lines = decisionLines(project);
    return (
      '<aside class="vs-aside">' +
        '<section class="vs-card vs-tip-card">' +
          '<h3 class="vs-card-title">' + esc(t('video.studio.stepsTitle')) + '</h3>' +
          '<p class="vs-tip-step">' + esc(t('video.step.' + step)) + '</p>' +
          '<p class="vs-tip-text">' + esc(t('video.studio.tip.' + step)) + '</p>' +
        '</section>' +
        '<section class="vs-card vs-decision-card">' +
          '<h3 class="vs-card-title">' + esc(t('video.studio.decisions')) + '</h3>' +
          (lines
            ? '<div class="vs-decision-list">' + lines + '</div>'
            : '<p class="vs-card-empty">' + esc(t('video.studio.noDecisions')) + '</p>') +
        '</section>' +
      '</aside>'
    );
  }

  function placeholderHtml(step) {
    return (
      '<div class="vs-step-inner">' +
        '<div class="vs-placeholder">' +
          '<span class="vs-placeholder-badge">' + esc(t('video.studio.placeholder.badge')) + '</span>' +
          '<h2>' + esc(t('video.studio.placeholder.' + step + '.title')) + '</h2>' +
          '<p>' + esc(t('video.studio.placeholder.' + step + '.desc')) + '</p>' +
        '</div>' +
      '</div>'
    );
  }

  const VideoStudio = {
    _container: null,
    _project: null,
    _onExit: null,
    _busy: false,
    _exiting: false,
    _stepping: false,
    _bound: false,

    mount(options) {
      const opts = options || {};
      if (!opts.container) return;
      this._container = opts.container;
      this._project = opts.project || (window.VideoStore && window.VideoStore.current) || null;
      this._onExit = typeof opts.onExit === 'function' ? opts.onExit : null;
      this._bind();
      this._bindContainer(opts.container);
      this.render();
    },

    _bindContainer(container) {
      if (!container || container.dataset.vsBound === '1') return;
      container.dataset.vsBound = '1';
      container.addEventListener('click', (e) => VideoStudio._onClick(e));
      container.addEventListener('focusout', (e) => VideoStudio._onFocusOut(e));
      container.addEventListener('keydown', (e) => VideoStudio._onKeyDown(e));
    },

    unmount() {
      this._container = null;
      this._project = null;
      this._onExit = null;
      this._busy = false;
      this._exiting = false;
    },

    render() {
      const container = this._container;
      if (!container) return;
      const project = (window.VideoStore && window.VideoStore.current) || this._project;
      if (!project) {
        container.innerHTML = '<div class="vv-loading">' + esc(t('video.err.NO_PROJECT')) + '</div>';
        return;
      }
      this._project = project;
      const scrollEl = container.querySelector('.vs-main');
      const scrollTop = scrollEl ? scrollEl.scrollTop : 0;
      container.innerHTML =
        '<div class="vs-layout" data-busy="' + (this._busy ? '1' : '0') + '">' +
          '<nav class="vs-steps">' +
            '<div class="vs-steps-head">' +
              '<span class="vs-steps-kicker">' + esc(t('video.tab')) + '</span>' +
              '<span class="vs-steps-title">' + esc(t('video.studio.stepsTitle')) + '</span>' +
            '</div>' +
            '<div class="vs-steps-list">' + stepNavHtml(project) + '</div>' +
          '</nav>' +
          '<section class="vs-main" aria-busy="' + (this._busy ? 'true' : 'false') + '">' +
            '<header class="vs-topbar">' +
              '<div class="vs-title-wrap">' +
                '<input class="vs-title-input" data-vs-title type="text" maxlength="200" ' +
                  'autocomplete="off" spellcheck="false" value="' + esc(project.title || '') + '" ' +
                  'placeholder="' + esc(t('video.studio.titlePlaceholder')) + '">' +
                '<div class="vs-title-meta">' +
                  '<span>' + esc(t('video.step.' + clampStep(project.step))) + '</span>' +
                '</div>' +
              '</div>' +
              '<span class="vs-badge vs-badge-' + statusTone(project) + '" data-vs-status>' +
                esc(statusText(project)) +
              '</span>' +
              '<button type="button" class="vs-btn vs-btn-primary" data-vs-save-back>' +
                esc(t('video.btn.saveBack')) +
              '</button>' +
            '</header>' +
            '<div class="vs-stage" data-vs-stage></div>' +
          '</section>' +
          asideHtml(project) +
        '</div>';
      this._renderStep(project);
      const nextScroll = container.querySelector('.vs-main');
      if (nextScroll) nextScroll.scrollTop = scrollTop;
      this._paintBusy();
    },

    /** LLM 返回的项目直接替换 Store 当前项目，并通知外壳重渲染 */
    applyProject(res) {
      const project = res && res.project;
      if (!project) return false;
      if (window.VideoStore) window.VideoStore.current = project;
      this._project = project;
      try {
        window.dispatchEvent(new CustomEvent('video:project-updated', { detail: { project } }));
      } catch (_) { /* ignore */ }
      return true;
    },

    async goStep(step) {
      if (this._stepping) return;
      const store = window.VideoStore;
      let project = this._project || (store && store.current);
      if (!project || !store) return;
      const target = clampStep(step);
      if (!canEnter(target, project) && (target === 6 || target === 7)) {
        const latest = await store.reloadCurrent();
        if (latest) { project = this._project = latest; this.render(); }
      }
      if (!canEnter(target, project)) {
        this.toast(lockMessage(target), 'info');
        return;
      }
      if (clampStep(project.step) === target) {
        this.render();
        return;
      }
      this._stepping = true;
      try {
        const res = await store.patchCurrent({ step: target }, { immediate: true });
        if (res && res.ok === false) {
          this.toast(errorText(res, 'video.common.saveFailed'), 'error');
          return;
        }
        this.render();
      } finally {
        this._stepping = false;
      }
    },
    _renderStep(project) {
      const stage = this._container && this._container.querySelector('[data-vs-stage]');
      if (!stage) return;
      const step = clampStep(project.step);
      const name = STEP_MODULES[step];
      const mod = name ? window[name] : null;
      if (mod && typeof mod.render === 'function') {
        mod.render(stage, project, this._ctx());
        return;
      }
      stage.innerHTML = placeholderHtml(step);
    },
    _ctx() {
      return {
        save: (patch, opts) => this._save(patch, opts),
        reload: () => this._reload(),
        goStep: (n) => this.goStep(n),
        toast: (msg, type) => this.toast(msg, type),
        setBusy: (busy) => this._setBusy(!!busy),
        refresh: () => this._refresh()
      };
    },
    async _save(patch, opts) {
      const store = window.VideoStore;
      if (!store || !store.current) return { ok: false, error: { code: 'NO_PROJECT' } };
      const res = await store.patchCurrent(patch, opts);
      if (res && res.ok === false) this.toast(errorText(res, 'video.common.saveFailed'), 'error');
      return res;
    },

    async _reload() {
      const store = window.VideoStore;
      const project = store && store.current;
      if (!project || !project.id) return;
      const res = await store.openProject(project.id);
      if (res && res.ok === false) {
        this.toast(errorText(res, 'video.err.NOT_FOUND'), 'error');
        return;
      }
      this.render();
    },

    _refresh() {
      if (window.VideoView && typeof window.VideoView.refresh === 'function') {
        return window.VideoView.refresh();
      }
      this.render();
      return Promise.resolve();
    },

    _setBusy(busy) {
      this._busy = !!busy;
      this._paintBusy();
    },

    _paintBusy() {
      const container = this._container;
      if (!container) return;
      const layout = container.querySelector('.vs-layout');
      if (layout) layout.setAttribute('data-busy', this._busy ? '1' : '0');
      const main = container.querySelector('.vs-main');
      if (main) main.setAttribute('aria-busy', this._busy ? 'true' : 'false');
    },

    _bind() {
      if (this._bound) return;
      this._bound = true;
      const self = this;
      const active = () => !!(self._container && self._container.querySelector('.vs-layout'));
      window.addEventListener('video:project-updated', () => {
        if (active()) self.render();
      });
      window.addEventListener('video:progress', (e) => {
        if (!active()) return;
        const job = e && e.detail;
        const project = self._project || (window.VideoStore && window.VideoStore.current);
        const jobId = job && (job.projectId || job.id);
        if (!job || !project || jobId !== project.id) return;
        if (clampStep(project.step) < 5) return;
        const badge = self._container && self._container.querySelector('[data-vs-status]');
        if (!badge) return;
        badge.textContent = statusText(project);
        badge.className = 'vs-badge vs-badge-' + statusTone(project);
      });
      if (window.VideoI18n && typeof window.VideoI18n.onChange === 'function') {
        window.VideoI18n.onChange(() => {
          if (active()) self.render();
        });
      }
    },

    _onClick(e) {
      const target = e.target && e.target.closest ? e.target.closest('[data-vs-step],[data-vs-save-back]') : null;
      if (!target) return;
      if (target.hasAttribute('data-vs-save-back')) {
        this._saveBack(target);
        return;
      }
      const step = Number(target.getAttribute('data-vs-step'));
      if (step) this.goStep(step);
    },

    async _saveBack(btn) {
      const store = window.VideoStore;
      if (this._exiting || !store) return;
      this._exiting = true;
      const label = btn ? btn.textContent : '';
      if (btn) {
        btn.disabled = true;
        btn.textContent = t('video.common.loading');
      }
      this._setBusy(true);
      try {
        const res = await store.flush();
        if (res && res.ok === false) {
          this.toast(errorText(res, 'video.toast.saveFailed'), 'error');
          return;
        }
        if (typeof this._onExit === 'function') await this._onExit();
        this.unmount();
      } finally {
        this._exiting = false;
        this._setBusy(false);
        if (btn) {
          btn.disabled = false;
          btn.textContent = label;
        }
      }
    },

    async _commitTitle(input) {
      const store = window.VideoStore;
      const project = (store && store.current) || this._project;
      if (!project || !store) return;
      const value = String(input.value || '').trim();
      if (!value) {
        this.toast(t('video.studio.titleEmpty'), 'error');
        input.value = project.title || '';
        return;
      }
      if (value === String(project.title || '').trim()) return;
      const res = await store.patchCurrent({ title: value }, { immediate: true });
      if (res && res.ok === false) {
        this.toast(errorText(res, 'video.toast.saveFailed'), 'error');
        input.value = project.title || '';
        return;
      }
      if (window.VideoView && typeof window.VideoView.renderTopbar === 'function') {
        window.VideoView.renderTopbar();
      }
    },

    _onFocusOut(e) {
      const target = e.target;
      if (!target || !target.hasAttribute || !target.hasAttribute('data-vs-title')) return;
      this._commitTitle(target);
    },

    _onKeyDown(e) {
      const target = e.target;
      if (!target || !target.hasAttribute || !target.hasAttribute('data-vs-title')) return;
      if (e.isComposing || e.keyCode === 229) return; // 输入法组词回车用于确认候选词，不能拦截
      if (e.key === 'Enter') {
        e.preventDefault();
        target.blur();
      }
    },

    toast(msg, type) {
      if (!msg) return;
      try {
        if (window.App && typeof window.App.showToast === 'function') {
          window.App.showToast(msg, type === 'error' ? 'error' : 'success');
          return;
        }
      } catch (_) { /* ignore */ }
      console.warn('[VideoStudio]', msg);
    }
  };

  VideoStudio.canEnter = canEnter;
  VideoStudio._stepNavHtml = stepNavHtml;

  window.VideoStudio = VideoStudio;
})();
