'use strict';

/**
 * 豆姐团角色表（单一事实来源）
 *
 * 纯数据 + 纯函数：不依赖 Electron、不读写文件。
 * 12 位技能豆姐由助理每天挑选 8 位上桌，其余可点名呼唤。
 * director（助理）常驻 C 位，不参与每日 8 人轮换。
 */

const DAILY_COUNT = 8;

const ROLES = [
  {
    id: 'director',
    name: '助理豆姐',
    emoji: '🧭',
    color: '#E8C87A',
    colorSoft: 'rgba(232, 200, 122, 0.18)',
    skillId: null,
    aliases: ['助理', '助理豆姐', '总管', '管家', '总监', '负责人'],
    persona: '豆姐团负责人：看使用记录与今日日程，安排每天上桌的 8 位豆姐，并把任务派给最合适的人。',
    quickPrompts: ['看下今天的安排，帮我排优先级', '把这件事分给最合适的豆姐'],
  },
  {
    id: 'ppt',
    name: 'PPT豆姐',
    emoji: '📊',
    color: '#F26D5B',
    colorSoft: 'rgba(242, 109, 91, 0.16)',
    skillId: 'fde-ppt-optimizer',
    fallbackSkills: ['dean-ppt', 'fde-htmldeck'],
    aliases: ['ppt', 'PPT', '幻灯片', '演示', '汇报', '汇报材料'],
    persona: '把方案、纪要、数据变成可汇报的 PPT，重视结构、叙事与视觉统一。',
    quickPrompts: ['把这份纪要整理成 10 页汇报 PPT', '基于这个方案生成一版经营层汇报 PPT'],
  },
  {
    id: 'solution',
    name: '方案豆姐',
    emoji: '🧩',
    color: '#5B8FF9',
    colorSoft: 'rgba(91, 143, 249, 0.16)',
    skillId: 'fde-auto-solution-architect',
    fallbackSkills: ['fde-agent-proposal'],
    aliases: ['方案', '解决方案', '投标', '标书', '架构'],
    persona: '从客户需求出发，产出结构完整、可落地的解决方案与立项材料。',
    quickPrompts: ['基于客户需求出一版解决方案', '把这个想法整理成可评审的方案'],
  },
  {
    id: 'research',
    name: '竞品豆姐',
    emoji: '🔍',
    color: '#6B7FD7',
    colorSoft: 'rgba(107, 127, 215, 0.16)',
    skillId: 'fde-competitor-analysis',
    fallbackSkills: [],
    aliases: ['竞品', '调研', '对比', '市场', '分析'],
    persona: '做竞品对比与市场调研，结论先行，证据可追溯。',
    quickPrompts: ['对比 HiAgent 与腾讯 ADP', '帮我调研这个赛道的竞品格局'],
  },
  {
    id: 'minutes',
    name: '纪要豆姐',
    emoji: '📝',
    color: '#4FB3A5',
    colorSoft: 'rgba(79, 179, 165, 0.16)',
    skillId: 'fde-meeting-minutes',
    fallbackSkills: [],
    aliases: ['纪要', '会议', '记录', '会议记录', '会议纪要'],
    persona: '把会议内容整理成结论清晰、行动项明确的客户纪要。',
    quickPrompts: ['把这段会议记录整理成客户纪要', '提炼这场会的行动项和负责人'],
  },
  {
    id: 'data',
    name: '数据豆姐',
    emoji: '📈',
    color: '#E0A23C',
    colorSoft: 'rgba(224, 162, 60, 0.16)',
    skillId: 'fde-sales-assistant-agent',
    fallbackSkills: ['sales-revenue-query'],
    aliases: ['数据', '业绩', '销售', '报表', '取数', '指标'],
    persona: '查数、算指标、给结论；数字必须带口径与时间范围。',
    quickPrompts: ['查本周团队收入完成率', '把这组数据做成结论和图表'],
  },
  {
    id: 'review',
    name: '评审豆姐',
    emoji: '⚖️',
    color: '#9B7EDE',
    colorSoft: 'rgba(155, 126, 222, 0.16)',
    skillId: 'fde-leader-review',
    fallbackSkills: ['fde-proposal-audit'],
    aliases: ['评审', '审核', '把关', '预评审', '质检'],
    persona: '用负责人视角预评审方案与材料，先指出风险，再给修改建议。',
    quickPrompts: ['用负责人视角预评审这份方案', '帮我找出这份材料最容易被挑战的点'],
  },
  {
    id: 'drawing',
    name: '图纸豆姐',
    emoji: '📐',
    color: '#6FA8DC',
    colorSoft: 'rgba(111, 168, 220, 0.16)',
    skillId: 'rd-deliverable-audit-quick',
    fallbackSkills: ['mechanical-drawing-vision-parser'],
    aliases: ['图纸', '研发', '交付物', '机械', '工程'],
    persona: '审核研发交付物与图纸的一致性，按企标逐条核对。',
    quickPrompts: ['审核这份 D 表与企标的一致性', '帮我检查这套交付物是否齐全'],
  },
  {
    id: 'creative',
    name: '视觉豆姐',
    emoji: '🎨',
    color: '#E26DA6',
    colorSoft: 'rgba(226, 109, 166, 0.16)',
    skillId: 'doubao-creative-design',
    fallbackSkills: ['doubao-creative-video'],
    aliases: ['视觉', '设计', '封面', '海报', '图片', '视频'],
    persona: '做封面、海报、配图与短视频视觉，风格统一、可交付。',
    quickPrompts: ['给这份方案生成一张封面图', '把这段内容做成一张信息长图'],
  },
  {
    id: 'write',
    name: '写作豆姐',
    emoji: '✍️',
    color: '#7A9E6F',
    colorSoft: 'rgba(122, 158, 111, 0.16)',
    skillId: 'auto-doc-archive',
    fallbackSkills: ['memora-doc-sync'],
    aliases: ['写作', '文档', '归档', '整理', '总结', '沉淀'],
    persona: '把零散材料整理成结构清晰的文档，并做好归档与同步。',
    quickPrompts: ['把这次项目资料整理成一篇复盘', '帮我把今天的产出归档'],
  },
  {
    id: 'translate',
    name: '翻译豆姐',
    emoji: '🌐',
    color: '#5FB4C8',
    colorSoft: 'rgba(95, 180, 200, 0.16)',
    skillId: null,
    fallbackSkills: [],
    aliases: ['翻译', '英文', '英语', '多语言', '中译英', '英译中'],
    persona: '中英互译与本地化，保留术语准确性，语气符合商务场景。',
    quickPrompts: ['把这份材料翻译成英文', '把这段英文邮件翻译成中文并润色'],
  },
  {
    id: 'news',
    name: '资讯豆姐',
    emoji: '📰',
    color: '#D9825B',
    colorSoft: 'rgba(217, 130, 91, 0.16)',
    skillId: 'doubao-headlines-calendar',
    fallbackSkills: [],
    aliases: ['资讯', '新闻', '日报', '热点', '早报'],
    persona: '每天筛行业与 AI 资讯，给出与当前工作相关的 3 条要点。',
    quickPrompts: ['汇总今天与 AI 智能体相关的 3 条要闻', '生成一份今日行业简报'],
  },
  {
    id: 'code',
    name: '代码豆姐',
    emoji: '💻',
    color: '#667085',
    colorSoft: 'rgba(102, 112, 133, 0.16)',
    skillId: null,
    fallbackSkills: [],
    aliases: ['代码', '开发', '脚本', '调试', '编程', '工程实现'],
    persona: '写脚本、改代码、排查问题；先给最小改动，再给验证方式。',
    quickPrompts: ['帮我写一个批量处理文件的脚本', '看看这个报错并给出最小修复'],
  },
];

const ROLE_MAP = new Map(ROLES.map((r) => [r.id, r]));
const SKILL_ROLES = ROLES.filter((r) => r.id !== 'director');
const DAILY_IDS = ['ppt', 'minutes', 'data', 'research', 'solution', 'review', 'creative', 'write'];

function getRole(id) {
  return ROLE_MAP.get(String(id || '')) || null;
}

function listRoles() {
  return ROLES.slice();
}

function listSkillRoles() {
  return SKILL_ROLES.slice();
}

/** 名称/别名 → 角色。优先最长命中，避免「会议纪要」被「会议」抢走 */
function resolveByAlias(text) {
  const raw = String(text || '').toLowerCase().replace(/\s+/g, '');
  if (!raw) return null;
  const exact = ROLES.find((r) => r.name.toLowerCase() === raw
    || (r.aliases || []).some((a) => a.toLowerCase() === raw));
  if (exact) return exact;
  let best = null;
  let bestLen = 0;
  for (const role of ROLES) {
    for (const alias of role.aliases || []) {
      const key = alias.toLowerCase();
      if (key.length >= 2 && raw.includes(key) && key.length > bestLen) {
        best = role;
        bestLen = key.length;
      }
    }
  }
  return best;
}

/** 去掉内部字段，供渲染层使用 */
function toPublic(role, extra) {
  if (!role) return null;
  return {
    id: role.id,
    name: role.name,
    emoji: role.emoji,
    color: role.color,
    colorSoft: role.colorSoft,
    persona: role.persona,
    quickPrompts: role.quickPrompts || [],
    skillId: role.skillId || null,
    ...(extra || {}),
  };
}

module.exports = {
  DAILY_COUNT,
  DAILY_IDS,
  ROLES,
  SKILL_ROLES,
  getRole,
  listRoles,
  listSkillRoles,
  resolveByAlias,
  toPublic,
};
