/**
 * 记事本分类：标签、顺序与合并规则
 *
 * - 「Agent任务」置顶，其余分类按名称排序；
 * - 图片 / 语音分类只保留纯文字，不再带图标；
 * - 自定义分类覆盖默认 label 时仍保留默认排序位置。
 *
 * 以全局对象暴露，供 app.js 与 noteCompose.js 共用（不依赖构建工具）。
 */
(function () {
  'use strict';

  const DEFAULT_LABELS = {
    image: '图片',
    voice: '语音数据',
    meeting: '会议记录',
    feedback: '问题反馈',
    task: '待办任务',
    idea: '想法创意',
    product: '产品知识',
    agent: 'Agent任务',
    general: '其他',
  };

  const AGENT_KEY = 'agent';

  function _t(i18n, key, fallback) {
    try {
      const text = i18n && i18n.t ? i18n.t(key) : '';
      return text && text !== key ? text : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function _label(key, i18n, fallback) {
    return _t(i18n, `notebook.category.${key}`, fallback);
  }

  /** 分类展示名：自定义 > i18n > 默认中文 > 原始 key */
  function labelFor(category, customCategories, i18n) {
    const key = String(category || '');
    const custom = (customCategories || {})[key];
    if (custom && custom.label) return custom.label;
    return _label(key, i18n, DEFAULT_LABELS[key] || key);
  }

  function _defaultList(i18n) {
    return Object.keys(DEFAULT_LABELS).map((key) => ({
      key,
      label: _label(key, i18n, DEFAULT_LABELS[key]),
      isDefault: true,
    }));
  }

  /**
   * 合并默认分类与自定义分类，并返回展示顺序：
   * Agent任务 → 其余分类按名称升序。
   */
  function all(customCategories, i18n) {
    const custom = customCategories || {};
    const merged = {};
    _defaultList(i18n).forEach((cat) => {
      merged[cat.key] = { ...cat };
    });
    Object.keys(custom).forEach((key) => {
      const val = custom[key] || {};
      if (merged[key]) {
        if (val.label) merged[key].label = val.label;
      } else {
        merged[key] = { key, label: val.label || key, isDefault: false };
      }
    });

    const list = Object.keys(merged).map((key) => merged[key]);
    list.sort((a, b) => {
      if (a.key === AGENT_KEY) return -1;
      if (b.key === AGENT_KEY) return 1;
      return String(a.label).localeCompare(String(b.label), 'zh-Hans-CN');
    });
    return list;
  }

  window.NotebookCategories = { labelFor, all, DEFAULT_LABELS, AGENT_KEY };
})();
