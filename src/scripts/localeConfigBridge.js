'use strict';

/**
 * 界面语言的配置桥
 *
 * 目的：让 appearance.locale 成为可对话修改的配置项。
 *  - DSH / MCP 通过 configService 写入 locale → 广播 config:changed → 渲染层即时切换。
 *  - 用户点击顶栏语言按钮 → i18n.setLocale → 回写 configService，保持两端一致。
 *  - 首次运行时若本地已有 memora_locale，以本地偏好为准并回写配置（一次性迁移）。
 *
 * 只读写固定的 appearance.locale，不触碰其它配置。
 */
(function () {
  const KEY = 'appearance.locale';
  let applyingRemote = false;
  let initialized = false;

  function i18n() {
    return window.i18n || null;
  }

  function currentLocale() {
    const i = i18n();
    if (!i) return null;
    if (typeof i.getLocale === 'function') return i.getLocale();
    if (typeof i.locale === 'string') return i.locale;
    return i._locale || null;
  }

  function normalize(value) {
    return value === 'zh' || value === 'en' ? value : null;
  }

  function applyLocale(locale) {
    const i = i18n();
    const next = normalize(locale);
    if (!i || !next || currentLocale() === next) return;
    applyingRemote = true;
    try {
      i.setLocale(next);
    } finally {
      applyingRemote = false;
    }
  }

  function persistLocale(locale) {
    const api = window.electronAPI && window.electronAPI.config;
    if (!api || !normalize(locale)) return;
    try {
      Promise.resolve(api.setValues({
        changes: [{ key: KEY, value: locale }],
        dryRun: false,
        confirm: true,
        source: 'ui',
      })).catch((e) => console.warn('[Locale] persist failed:', e && e.message ? e.message : e));
    } catch (e) {
      console.warn('[Locale] persist failed:', e && e.message ? e.message : e);
    }
  }

  function readLocal() {
    try {
      const saved = localStorage.getItem('memora_locale');
      return normalize(saved);
    } catch (_) {
      return null;
    }
  }

  async function init() {
    if (initialized) return;
    initialized = true;
    const i = i18n();
    const api = window.electronAPI && window.electronAPI.config;
    if (!i || !api) return;

    if (typeof i.onChange === 'function') {
      i.onChange((locale) => {
        if (applyingRemote) return;
        persistLocale(locale);
      });
    }

    if (typeof api.onChanged === 'function') {
      api.onChanged((payload) => {
        const changes = (payload && payload.changes) || [];
        for (const change of changes) {
          if (change && change.key === KEY) applyLocale(change.after);
        }
      });
    }

    const local = readLocal();
    if (local) {
      // 已有本地偏好：以本地为准并同步到配置，避免默认值覆盖用户选择
      persistLocale(local);
      return;
    }

    try {
      const res = await api.getValues({ keys: [KEY] });
      const item = res && res.items && res.items[0];
      if (item && item.value) applyLocale(item.value);
    } catch (e) {
      console.warn('[Locale] load failed:', e && e.message ? e.message : e);
    }
  }

  window.LocaleConfigBridge = { init, KEY };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  } else {
    setTimeout(init, 0);
  }
})();
