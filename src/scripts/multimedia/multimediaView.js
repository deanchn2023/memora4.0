/**
 * 多媒体视图外壳
 *
 * 顶部导航「多媒体」承载 Deck 与视频两个子视图：
 * - 本文件只负责子标签栏、两个宿主容器与显隐切换；
 * - DeckView / VideoView 各自挂载到 #mmDeckHost / #mmVideoHost，互不感知外壳。
 */
(function () {
  'use strict';

  const TAB_KEY = 'memora.multimedia.tab';
  const TABS = ['deck', 'video'];

  const MultimediaView = {
    name: 'multimediaView',
    tab: 'deck',
    _videoInited: false,

    _readTab() {
      try {
        const saved = window.localStorage.getItem(TAB_KEY);
        return TABS.indexOf(saved) >= 0 ? saved : 'deck';
      } catch (_) {
        return 'deck';
      }
    },

    _writeTab(tab) {
      try { window.localStorage.setItem(TAB_KEY, tab); } catch (_) { /* ignore */ }
    },

    init() {
      const container = document.getElementById('deckView');
      if (!container) return;
      if (document.getElementById('mmDeckHost')) return; // 外壳已渲染
      this.tab = this._readTab();
      container.innerHTML =
        '<div class="mm-subtabs">' +
          '<div class="mm-subtabs-title" data-mm-title></div>' +
          '<div class="mm-seg" role="tablist">' +
            '<button type="button" class="mm-seg-btn" data-mm-tab="deck" role="tab">Deck</button>' +
            '<button type="button" class="mm-seg-btn" data-mm-tab="video" role="tab" data-mm-video-label></button>' +
          '</div>' +
        '</div>' +
        '<div id="mmDeckPane"><div id="mmDeckHost"></div></div>' +
        '<div class="hidden" id="mmVideoPane"><div id="mmVideoHost"></div></div>';
      this._bindTabs();
      this._applyLabels();
      this._applyTab(this.tab);
      try {
        window.i18n?.onChange?.(() => this._applyLabels());
      } catch (_) { /* ignore */ }
    },

    _applyLabels() {
      const t = (key, fallback) => {
        try {
          const value = window.i18n?.t?.(key);
          return value && value !== key ? value : fallback;
        } catch (_) { return fallback; }
      };
      const title = document.querySelector('#deckView [data-mm-title]');
      if (title) title.textContent = t('nav.deck', '多媒体');
      const video = document.querySelector('#deckView [data-mm-video-label]');
      if (video) video.textContent = t('nav.video', '视频');
    },

    _bindTabs() {
      const seg = document.querySelector('#deckView .mm-seg');
      if (!seg) return;
      seg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-mm-tab]');
        if (!btn) return;
        const tab = btn.getAttribute('data-mm-tab');
        if (TABS.indexOf(tab) < 0) return;
        this.tab = tab;
        this._writeTab(tab);
        this._applyTab(tab);
        if (tab === 'video') this._mountVideo();
        window.app?._setCurrentViewName?.('deck');
      });
    },

    _applyTab(tab) {
      const deckPane = document.getElementById('mmDeckPane');
      const videoPane = document.getElementById('mmVideoPane');
      if (!deckPane || !videoPane) return;
      const isDeck = tab !== 'video';
      deckPane.classList.toggle('hidden', !isDeck);
      videoPane.classList.toggle('hidden', isDeck);
      document.querySelectorAll('#deckView .mm-seg-btn').forEach((btn) => {
        const active = btn.getAttribute('data-mm-tab') === (isDeck ? 'deck' : 'video');
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    },

    _mountActive() {
      if (this.tab === 'video') {
        this._mountVideo();
        return;
      }
      window.DeckView?.show();
    },

    _mountVideo() {
      const host = document.getElementById('mmVideoHost');
      const video = window.VideoView;
      if (!video) {
        if (host && !host.querySelector('.mm-placeholder')) {
          let text = 'Loading…';
          try {
            const value = window.i18n?.t?.('common.loading');
            if (value && value !== 'common.loading') text = value;
          } catch (_) { /* ignore */ }
          host.innerHTML = '<div class="mm-placeholder">' + text + '</div>';
        }
        return;
      }
      // 只移除本模块的占位，保留 VideoView 可能已渲染的内容
      host?.querySelector('.mm-placeholder')?.remove();
      const booted = !!(this._videoInited || (host && host.firstElementChild));
      if (!booted) {
        try { video.init?.(); } catch (err) { console.warn('[MultimediaView] VideoView.init failed:', err); }
      }
      this._videoInited = true;
      try { video.show?.(); } catch (err) { console.warn('[MultimediaView] VideoView.show failed:', err); }
    },

    show() {
      const container = document.getElementById('deckView');
      if (!container) return;
      this.tab = this._readTab();
      container.classList.remove('hidden');
      this._applyTab(this.tab);
      this._mountActive();
      window.app?._setCurrentViewName?.('deck');
    }
  };

  window.MultimediaView = MultimediaView;

  function boot() {
    if (!document.getElementById('deckView')) {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
      return;
    }
    MultimediaView.init();
  }

  boot();
})();
