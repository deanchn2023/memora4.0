/**
 * 分镜单镜卡片 HTML（从 videoScript.js 拆出，控制单文件行数）
 */
(function () {
  'use strict';

  const TYPES = [
    { value: '动态图形', key: 'video.script.type.remotion' },
    { value: '图解', key: 'video.script.type.diagram' },
    { value: '图像', key: 'video.script.type.image' },
    { value: '实拍建议', key: 'video.script.type.live' }
  ];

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

  function typeOptions(current) {
    const value = String(current || '');
    const known = TYPES.some((item) => item.value === value);
    const opts = TYPES.map((item) => (
      '<option value="' + esc(item.value) + '"' + (item.value === value ? ' selected' : '') + '>' +
        esc(t(item.key)) + '</option>'
    )).join('');
    return opts + (value && !known ? '<option value="' + esc(value) + '" selected>' + esc(value) + '</option>' : '');
  }

  function sceneHtml(scene, index, total) {
    const id = String((scene && scene.id) || 'scene-' + (index + 1));
    const duration = Math.max(1, Number(scene && scene.durationSec) || 0);
    return (
      '<article class="vsc-card" data-vsc-card="' + esc(id) + '">' +
        '<header class="vsc-card-head">' +
          '<span class="vsc-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          '<label class="vsc-title-field"><span class="vs-sr">' + esc(t('video.script.field.title')) + '</span>' +
            '<input class="vs-input vsc-title" type="text" data-vsc-field="title" data-vsc-index="' + index + '" ' +
              'value="' + esc(scene.title || '') + '" autocomplete="off" spellcheck="false"></label>' +
          '<div class="vsc-tools">' +
            '<button type="button" class="vs-icon-btn" data-vsc-up="' + index + '"' +
              (index === 0 ? ' disabled' : '') + ' aria-label="' + esc(t('video.script.moveUp')) + '">↑</button>' +
            '<button type="button" class="vs-icon-btn" data-vsc-down="' + index + '"' +
              (index === total - 1 ? ' disabled' : '') + ' aria-label="' + esc(t('video.script.moveDown')) + '">↓</button>' +
            '<button type="button" class="vs-icon-btn danger" data-vsc-del="' + index + '"' +
              (total <= 1 ? ' disabled' : '') + '>' + esc(t('video.script.delete')) + '</button>' +
          '</div>' +
        '</header>' +
        '<div class="vsc-card-grid">' +
          '<label class="vs-field vsc-duration"><span class="vs-field-label">' +
            esc(t('video.sample.field.duration')) + '</span>' +
            '<input class="vs-input" type="number" min="1" step="1" data-vsc-field="durationSec" ' +
              'data-vsc-index="' + index + '" value="' + esc(duration) + '"></label>' +
          '<label class="vs-field vsc-type"><span class="vs-field-label">' +
            esc(t('video.script.field.type')) + '</span>' +
            '<select class="vs-select" data-vsc-field="type" data-vsc-index="' + index + '">' +
              typeOptions(scene.type) + '</select></label>' +
        '</div>' +
        '<label class="vs-field"><span class="vs-field-label">' + esc(t('video.script.field.narration')) + '</span>' +
          '<textarea class="vs-textarea" rows="2" data-vsc-field="narration" data-vsc-index="' + index + '" ' +
            'spellcheck="false">' + esc(scene.narration || '') + '</textarea></label>' +
        '<label class="vs-field"><span class="vs-field-label">' + esc(t('video.script.field.visual')) + '</span>' +
          '<textarea class="vs-textarea" rows="2" data-vsc-field="visual" data-vsc-index="' + index + '" ' +
            'spellcheck="false">' + esc(scene.visual || '') + '</textarea></label>' +
        '<div class="vsc-regen-toggle-row">' +
          '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vsc-regen-toggle="' + index + '">' +
            esc(t('video.script.regenerateScene')) + '</button></div>' +
        '<div class="vsc-regen" data-vsc-regen-panel="' + index + '" hidden>' +
          '<label class="vs-field"><span class="vs-field-label">' +
            esc(t('video.script.regenerateNote')) + '</span>' +
            '<input class="vs-input" type="text" data-vsc-note="' + index + '" autocomplete="off" ' +
              'placeholder="' + esc(t('video.script.regenerateNotePlaceholder')) + '"></label>' +
          '<div class="vsc-regen-actions">' +
            '<button type="button" class="vs-btn vs-btn-ghost vs-btn-sm" data-vsc-regen-cancel="' + index + '">' +
              esc(t('video.btn.cancel')) + '</button>' +
            '<button type="button" class="vs-btn vs-btn-primary vs-btn-sm" data-vsc-regen-confirm="' + index + '">' +
              esc(t('video.script.regenConfirm')) + '</button>' +
          '</div>' +
        '</div>' +
      '</article>'
    );
  }

  window.VideoScriptSceneHtml = { TYPES, sceneHtml };
})();
