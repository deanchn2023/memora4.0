/**
 * 步骤 5：视频参数表单（画幅/分辨率推荐、联动、读取与校验）
 *
 * 从 videoProduction.js 拆出，避免装配文件持续膨胀；本模块不持有项目状态，
 * 全部读写都通过传入的 mainEl 完成。
 */
(function () {
  'use strict';

  const M = window.VideoProductionModel;
  const H = window.VideoProductionHtml;

  function panelOf(mainEl) {
    return mainEl && mainEl.querySelector('[data-vpo-panel]');
  }

  function validSide(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 360 && n <= 3840 && Math.round(n) % 2 === 0;
  }

  /** 默认参数：16:9 / 1920×1080，Code2Video 渲染，适合电脑与网页全屏播放 */
  function defaultOptions() {
    return {
      ratio: '16:9', width: 1920, height: 1080,
      engine: 'code2video', seedanceModel: 'seedance-2-5',
      voiceover: true, subtitles: true, music: false,
      confirmedAt: new Date().toISOString()
    };
  }

  function read(mainEl) {
    const panel = panelOf(mainEl);
    if (!panel) return null;
    const ratioEl = panel.querySelector('[data-vpo-ratio]');
    const widthEl = panel.querySelector('[data-vpo-width]');
    const heightEl = panel.querySelector('[data-vpo-height]');
    const engineEl = panel.querySelector('[data-vpo-engine]');
    const modelEl = panel.querySelector('[data-vpo-model]');
    const voice = panel.querySelector('[data-vpo-voiceover]');
    const subtitles = panel.querySelector('[data-vpo-subtitles]');
    const music = panel.querySelector('[data-vpo-music]');
    const ratio = String((ratioEl && ratioEl.value) || '');
    return {
      ratio: ratio === 'custom' ? '' : ratio,
      width: Number(widthEl && widthEl.value),
      height: Number(heightEl && heightEl.value),
      engine: String((engineEl && engineEl.value) || 'code2video'),
      seedanceModel: String((modelEl && modelEl.value) || 'seedance-2-5'),
      voiceover: !!(voice && voice.checked),
      subtitles: !!(subtitles && subtitles.checked),
      music: !!(music && music.checked),
      confirmedAt: new Date().toISOString()
    };
  }

  function valid(options) {
    return !!options && validSide(options.width) && validSide(options.height);
  }

  function syncResolutionSelect(panel, ratio, width, height) {
    const sel = panel && panel.querySelector('[data-vpo-res]');
    if (!sel || !H || typeof H.resolutionOptionsHtml !== 'function') return;
    sel.innerHTML = H.resolutionOptionsHtml(ratio, width, height);
  }

  function updateSummary(mainEl) {
    const panel = panelOf(mainEl);
    if (!panel) return;
    const widthEl = panel.querySelector('[data-vpo-width]');
    const heightEl = panel.querySelector('[data-vpo-height]');
    const ratioEl = panel.querySelector('[data-vpo-ratio]');
    const width = Number(widthEl && widthEl.value);
    const height = Number(heightEl && heightEl.value);
    const res = panel.querySelector('[data-vpo-resolution]');
    if (res && width && height) res.textContent = width + ' × ' + height;
    const label = panel.querySelector('[data-vpo-ratio-label]');
    if (label && ratioEl) {
      label.textContent = ratioEl.value && ratioEl.value !== 'custom'
        ? ratioEl.value
        : (width && height ? width + '×' + height : '');
    }
  }

  /** 当前表单值（不落库），用于生成方式提示与模型能力提醒 */
  function formState(mainEl) {
    const panel = panelOf(mainEl);
    if (!panel) return null;
    const engineEl = panel.querySelector('[data-vpo-engine]');
    const modelEl = panel.querySelector('[data-vpo-model]');
    const ratioEl = panel.querySelector('[data-vpo-ratio]');
    const widthEl = panel.querySelector('[data-vpo-width]');
    const heightEl = panel.querySelector('[data-vpo-height]');
    return {
      engine: String((engineEl && engineEl.value) || 'code2video'),
      seedanceModel: String((modelEl && modelEl.value) || ''),
      ratio: String((ratioEl && ratioEl.value) || ''),
      width: Number(widthEl && widthEl.value),
      height: Number(heightEl && heightEl.value)
    };
  }

  function updateEngineHint(mainEl) {
    const panel = panelOf(mainEl);
    const state = formState(mainEl);
    if (!panel || !state) return;
    const hint = panel.querySelector('[data-vpo-engine-hint]');
    if (hint) hint.textContent = M.engineHint(state);
    const field = panel.querySelector('.vpo-model-field');
    if (field) field.hidden = state.engine !== 'seedance';
    const label = panel.querySelector('[data-vpo-engine-label]');
    if (label) label.textContent = M.engineLabel(state);
  }

  function refresh(mainEl) {
    updateSummary(mainEl);
    updateEngineHint(mainEl);
  }

  function onChange(e, mainEl) {
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    const engine = target.closest('[data-vpo-engine]');
    if (engine) {
      updateEngineHint(mainEl);
      return;
    }
    const model = target.closest('[data-vpo-model]');
    if (model) {
      updateEngineHint(mainEl);
      return;
    }
    const ratio = target.closest('[data-vpo-ratio]');
    if (ratio) {
      const preset = M.RATIO_PRESETS.find((item) => item.ratio === ratio.value);
      const panel = panelOf(mainEl);
      if (preset && panel) {
        const widthEl = panel.querySelector('[data-vpo-width]');
        const heightEl = panel.querySelector('[data-vpo-height]');
        if (widthEl) widthEl.value = preset.width;
        if (heightEl) heightEl.value = preset.height;
        syncResolutionSelect(panel, preset.ratio, preset.width, preset.height);
      } else if (panel) {
        const widthEl = panel.querySelector('[data-vpo-width]');
        const heightEl = panel.querySelector('[data-vpo-height]');
        syncResolutionSelect(panel, '', Number(widthEl && widthEl.value), Number(heightEl && heightEl.value));
      }
      refresh(mainEl);
      return;
    }
    const res = target.closest('[data-vpo-res]');
    if (res) {
      const panel = panelOf(mainEl);
      const ratioEl = panel && panel.querySelector('[data-vpo-ratio]');
      const ratioKey = String((ratioEl && ratioEl.value) || '');
      const preset = M.RATIO_PRESETS.find((item) => item.ratio === ratioKey);
      const match = preset && res.value !== 'custom'
        ? preset.resolutions.find((item) => (item.width + 'x' + item.height) === res.value)
        : null;
      if (match && panel) {
        const widthEl = panel.querySelector('[data-vpo-width]');
        const heightEl = panel.querySelector('[data-vpo-height]');
        if (widthEl) widthEl.value = match.width;
        if (heightEl) heightEl.value = match.height;
        refresh(mainEl);
      } else if (res.value === 'custom' && panel) {
        const widthEl = panel.querySelector('[data-vpo-width]');
        if (widthEl) widthEl.focus();
      }
      return;
    }
    if (target.closest('[data-vpo-width],[data-vpo-height]')) {
      const panel = panelOf(mainEl);
      const ratioEl = panel && panel.querySelector('[data-vpo-ratio]');
      const widthEl = panel && panel.querySelector('[data-vpo-width]');
      const heightEl = panel && panel.querySelector('[data-vpo-height]');
      const width = Number(widthEl && widthEl.value);
      const height = Number(heightEl && heightEl.value);
      const preset = width && height ? M.ratioPresetOf(width, height) : null;
      if (ratioEl) ratioEl.value = preset ? preset.ratio : 'custom';
      syncResolutionSelect(panel, preset ? preset.ratio : '', width, height);
      refresh(mainEl);
      return;
    }
    if (target.closest('[data-vpo-voiceover],[data-vpo-subtitles],[data-vpo-music]')) {
      refresh(mainEl);
    }
  }

  window.VideoProductionOptions = {
    defaultOptions, read, valid, updateSummary, onChange, panelOf
  };
})();
