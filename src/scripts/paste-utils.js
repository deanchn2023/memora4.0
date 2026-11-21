// ============================================================
// PasteUtils — 粘贴内容规范化（RichEditor / 记事本共用）
//   · normalizeHTML：清洗来源标记，只保留语义格式
//   · hasVisibleContent：判断清洗后是否还有可显示内容
// 纯 <script> 加载，挂 window.PasteUtils
// ============================================================
(function () {
  'use strict';

  // 只保留语义格式的内联样式；颜色/底色/字号/字体/定位/可见性/显示模式一律丢弃，
  // 避免深色来源文本贴进浅色编辑器后不可见，也避免来源 class 与编辑器 CSS 冲突
  const KEEP_STYLE = /^(font-weight|font-style|text-decoration|text-align)$/i;
  const DROP_TAGS = 'script, style, link, meta, iframe, object, embed, title, base';

  function normalizeHTML(html) {
    const temp = document.createElement('div');
    temp.innerHTML = String(html || '');
    temp.querySelectorAll(DROP_TAGS).forEach(el => el.remove());

    temp.querySelectorAll('*').forEach(el => {
      Array.from(el.attributes).forEach(attr => {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'class' || name === 'id') {
          el.removeAttribute(attr.name);
          return;
        }
        if (name !== 'style') return;
        const kept = [];
        String(attr.value || '').split(';').forEach(decl => {
          const idx = decl.indexOf(':');
          if (idx <= 0) return;
          const prop = decl.slice(0, idx).trim();
          const value = decl.slice(idx + 1).trim();
          if (value && KEEP_STYLE.test(prop)) kept.push(prop + ': ' + value);
        });
        if (kept.length) el.setAttribute('style', kept.join('; '));
        else el.removeAttribute('style');
      });
    });

    return temp.innerHTML;
  }

  // 清洗结果若只剩包装标签（没有文本也没有多媒体），调用方应回退纯文本插入
  function hasVisibleContent(html) {
    const temp = document.createElement('div');
    temp.innerHTML = String(html || '');
    if (temp.querySelector('img, video, audio, table, hr')) return true;
    return temp.textContent.replace(/\s+/g, '').length > 0;
  }

  window.PasteUtils = { normalizeHTML, hasVisibleContent };
})();
