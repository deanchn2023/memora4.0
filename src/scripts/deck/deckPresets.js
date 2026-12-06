/**
 * DeckCraft 需求场景模板
 *
 * 场景数据在 deckPresetsData.js；本文件负责文案拼装，用于初始化首页需求管理。
 * 叙事结构已写入各场景模板文本，随需求直接进入 prompt，不再单独选择。
 * 每个场景模板覆盖七类约束：内容策略 / 品牌规范 / 版式密度 /
 * 数据与图表 / 输出规格 / 质量校验 / 知识范围。
 */
(function () {
  'use strict';

  function zh(p) {
    return [
      '内容策略：',
      `主题：${p.topic}`,
      `页数：${p.pages}（含封面、目录、章节页、总结、致谢）`,
      `面向对象：${p.audience}`,
      `使用场景：${p.scene}`,
      `语气：${p.tone}`,
      `叙事结构：${p.structure}；每章按此结构组织`,
      '必备页型：封面、目录、章节页、内容页、总结、致谢',
      `每页要点：不超过 ${p.bullets} 条，每条不超过 ${p.chars} 字；超出自动拆页，不压缩字号`,
      '禁用词与合规：绝对化用语（第一/最强/唯一/100%/国家级）、未公开客户名称、未授权数据；行业术语首次出现给出中英文全称',
      '品牌规范：Logo 固定封面右上与页眉左侧，保留安全区不拉伸；标题/正文字体与字号层级按模板；页脚含项目名与页码；不使用品牌禁用色；图标统一线性风格；图片优先实拍，插画/3D 仅作辅助',
      `版式密度：${p.density}；图文比例 ${p.ratio}；表格最多 ${p.cols} 列 × ${p.rows} 行；单页超过容量阈值自动拆页；保留至少 ${p.white} 留白；母版固定元素（Logo/页脚/装饰）不得改动`,
      `数据与图表：数据标注来源与统计口径；${p.charts}；数字统一千分位与单位；对比给出基准；禁止编造示例数据，缺失处标注「待补充」`,
      `输出规格：16:9；风格与所选模板一致；可导出 PDF/PNG；每页写演讲者备注；目录与页码联动；导出 1920×1080；文件名「${p.file}」`,
      '质量校验：生成后自动体检文字溢出、元素越界、对比度、品牌色、敏感词与重复内容，列出问题页后再交付',
      `知识范围：${p.knowledge}；优先使用我上传的文档（用户文档 > 内部知识库 > 模型常识）；${p.online}`,
      `必须包含：${p.must}`
    ].join('\n');
  }

  function en(p) {
    return [
      'Content strategy:',
      `Topic: ${p.topic}`,
      `Slides: ${p.pages} (cover, agenda, section dividers, summary, thanks)`,
      `Audience: ${p.audience}`,
      `Scenario: ${p.scene}`,
      `Tone: ${p.tone}`,
      `Narrative: ${p.structure}; organize every section accordingly`,
      'Required pages: cover, agenda, section divider, content, summary, thanks',
      `Bullets: max ${p.bullets} per slide, max ${p.chars} characters each; split pages instead of shrinking text`,
      'Banned words & compliance: superlatives (No.1 / best / only / 100%), undisclosed client names, unauthorized data; define jargon on first use',
      'Brand rules: logo top-right on cover and left in header, keep safe area, never stretch; use template fonts and type scale; footer with project name and page number; no banned brand colors; consistent line icons; prefer real photos over illustration/3D',
      `Density: ${p.density}; image/text ratio ${p.ratio}; tables max ${p.cols} columns × ${p.rows} rows; auto-split when over capacity; keep ${p.white} white space; never move master elements`,
      `Data & charts: cite sources and definitions; ${p.charts}; thousands separators and units; provide a comparison baseline; never fabricate sample data, mark gaps as TBD`,
      `Output: 16:9; match the selected template; export PDF/PNG; speaker notes on every slide; agenda linked to page numbers; 1920×1080; file name "${p.file}"`,
      'Quality check: auto-check overflow, out-of-bounds, contrast, brand colors, sensitive words and duplicates; list problem slides before delivery',
      `Knowledge: ${p.knowledge}; priority is my documents > internal knowledge base > model knowledge; ${p.online}`,
      `Must include: ${p.must}`
    ].join('\n');
  }

  const SCENARIOS = (window.DeckPresetsData && Array.isArray(window.DeckPresetsData.SCENARIOS))
    ? window.DeckPresetsData.SCENARIOS
    : [];

  function locale() {
    return window.DeckI18n && window.DeckI18n.locale ? window.DeckI18n.locale() : 'zh';
  }

  function textOf(key) {
    const preset = SCENARIOS.find((p) => p.key === key);
    if (!preset) return '';
    return locale() === 'en' ? en(preset.en) : zh(preset.zh);
  }

  window.DeckPresets = { SCENARIOS, textOf };
})();
