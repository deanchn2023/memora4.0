/**
 * 视频素材解析结果展示
 *
 * 从 videoIntakeMaterials 抽离的纯渲染函数：展示解析字数、实际提供方与 LLM 补全状态。
 */
(function () {
  'use strict';

  function sourceOf(project) {
    return project && project.source && typeof project.source === 'object' ? project.source : {};
  }

  function html(project, deps) {
    const t = deps.t;
    const esc = deps.esc;
    const digest = sourceOf(project).digest;
    if (!digest || !digest.text) return '';
    const provider = t('video.materials.provider.' + (digest.provider || digest.method || 'local'));
    const warnings = Array.isArray(digest.warnings) ? digest.warnings.filter(Boolean) : [];
    const suggestions = Array.isArray(digest.suggestions) ? digest.suggestions.filter(Boolean) : [];
    return (
      '<details class="vim-digest"><summary>' +
        esc(t('video.materials.parsed', { chars: String(digest.text.length), method: provider })) +
        (digest.interview === 'llm' ? ' · ' + esc(t('video.materials.llmFilled')) : '') +
      '</summary><pre class="vim-digest-text">' + esc(digest.text.slice(0, 1200)) +
      (digest.text.length > 1200 ? '\n…' : '') + '</pre>' +
      (warnings.length ? '<p class="vim-warn">' + esc(warnings.join('；')) + '</p>' : '') +
      '</details>' +
      (suggestions.length
        ? '<div class="vim-suggest"><strong>' + esc(t('video.materials.suggestions')) + '</strong><ul>' +
          suggestions.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ul></div>'
        : '')
    );
  }

  window.VideoMaterialsDigest = { html };
})();
