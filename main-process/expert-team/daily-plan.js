'use strict';

/**
 * 每日 8 位豆姐计划
 *
 * 输入：近 14 天使用记录 + 今日日程 + 12 位技能豆姐。
 * 首选交给助理（LLM）挑选并写理由；LLM 不可用时走规则评分兜底。
 * 结果按天缓存到 userData/expert-team/daily-plan.json。
 */

const { FILES } = require('./store');
const { DAILY_COUNT, DAILY_IDS, listSkillRoles, getRole } = require('./roster');
const { dateKey } = require('./usage');

const KEYWORD_HINTS = [
  { id: 'minutes', words: ['会议', '纪要', '客户会', '访谈'] },
  { id: 'ppt', words: ['ppt', '汇报', '演示', '路演', '宣讲'] },
  { id: 'solution', words: ['方案', '投标', '标书', '立项', '架构'] },
  { id: 'research', words: ['竞品', '调研', '对比', '市场'] },
  { id: 'data', words: ['数据', '业绩', '销售', '报表', '取数', '指标'] },
  { id: 'review', words: ['评审', '审核', '把关', '验收'] },
  { id: 'drawing', words: ['图纸', '研发', '交付物', '企标'] },
  { id: 'creative', words: ['封面', '海报', '配图', '视频', '视觉'] },
  { id: 'write', words: ['文档', '归档', '总结', '复盘', '整理'] },
  { id: 'translate', words: ['翻译', '英文', '英语', '本地化'] },
  { id: 'news', words: ['资讯', '新闻', '日报', '热点'] },
  { id: 'code', words: ['代码', '脚本', '开发', '调试', '报错'] },
];

function daysAgo(iso, nowDate) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return 999;
  return Math.floor((nowDate.getTime() - t) / 86400000);
}

function keywordScore(roleId, items) {
  const hint = KEYWORD_HINTS.find((h) => h.id === roleId);
  if (!hint) return { score: 0, hit: null };
  for (const item of items) {
    const title = String(item.title || '').toLowerCase();
    const hit = hint.words.find((w) => title.includes(w));
    if (hit) return { score: 6, hit: item.title };
  }
  return { score: 0, hit: null };
}

function buildRulePlan({ stats, scheduleDay, nowDate }) {
  const byId = new Map(stats.roles.map((r) => [r.roleId, r]));
  const ranked = listSkillRoles().map((role) => {
    const s = byId.get(role.id) || {};
    const kw = keywordScore(role.id, scheduleDay.items || []);
    const recency = (() => {
      const d = daysAgo(s.lastUsedAt, nowDate);
      if (d <= 0) return 3;
      if (d === 1) return 3;
      if (d <= 3) return 2;
      if (d <= 7) return 1;
      return 0;
    })();
    const score = (Number(s.countToday) || 0) * 5
      + Math.min(Number(s.count7) || 0, 10) * 2
      + Math.min(Number(s.count14) || 0, 20) * 0.5
      + recency
      + kw.score
      + (DAILY_IDS.includes(role.id) ? 0.1 : 0);
    return { role, score, kw, s };
  });
  ranked.sort((a, b) => b.score - a.score || DAILY_IDS.indexOf(a.role.id) - DAILY_IDS.indexOf(b.role.id));
  const picked = ranked.slice(0, DAILY_COUNT);
  const reasons = {};
  for (const item of picked) {
    if (item.kw.hit) reasons[item.role.id] = `今日日程含「${String(item.kw.hit).slice(0, 18)}」`;
    else if (item.s.countToday > 0) reasons[item.role.id] = `今天已用 ${item.s.countToday} 次`;
    else if (item.s.count7 > 0) reasons[item.role.id] = `近 7 天常用（${item.s.count7} 次）`;
    else reasons[item.role.id] = '保持团队能力覆盖';
  }
  const top = (scheduleDay.items || [])[0];
  return {
    date: dateKey(nowDate),
    roles: picked.map((p) => p.role.id),
    reasons,
    greeting: scheduleDay.total
      ? `今天 ${scheduleDay.total} 项日程，我按使用习惯安排了 8 位豆姐。`
      : '今天没有到期任务，我按最近使用习惯保留了 8 位豆姐。',
    focus: top ? `优先处理：${top.title}` : '没有紧急截止，适合推进长期事项。',
    source: 'rule',
  };
}

function normalizePlan(raw, fallback, stats) {
  const roles = [];
  if (raw && Array.isArray(raw.roles)) {
    for (const item of raw.roles) {
      const id = typeof item === 'string' ? item : (item && item.id);
      if (getRole(id) && id !== 'director' && !roles.includes(id)) roles.push(id);
    }
  }
  // 不足 8 位用规则结果补齐（LLM 少给/给错时不至于空桌）
  for (const id of fallback.roles) {
    if (roles.length >= DAILY_COUNT) break;
    if (!roles.includes(id)) roles.push(id);
  }
  const byId = new Map(stats.roles.map((r) => [r.roleId, r]));
  const reasons = {};
  for (const id of roles.slice(0, DAILY_COUNT)) {
    const given = raw && raw.reasons && (raw.reasons[id] || raw.reasons[getRole(id)?.name]);
    reasons[id] = typeof given === 'string' && given.trim()
      ? given.trim().slice(0, 40)
      : (fallback.reasons[id] || '保持团队能力覆盖');
  }
  const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return {
    date: fallback.date,
    roles: roles.slice(0, DAILY_COUNT),
    reasons,
    greeting: clean(raw && raw.greeting, 80) || fallback.greeting,
    focus: clean(raw && raw.focus, 60) || fallback.focus,
    source: 'llm',
    usageHint: byId.size,
  };
}

function parseJson(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch (_) {}
  const fenced = s.replace(/```(?:json)?/gi, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(fenced.slice(start, end + 1)); } catch (_) {}
  }
  return null;
}

/**
 * @param {object} deps
 * @param {object} deps.store
 * @param {object} deps.usage
 * @param {object} deps.schedule
 * @param {(payload:{messages:Array})=>Promise<string>} deps.callLLM
 * @param {object} [deps.log]
 * @param {()=>Date} [deps.now]
 */
function createDailyPlan({ store, usage, schedule, callLLM, log = console, now = () => new Date() }) {
  let generating = null;

  function readCache() {
    const data = store.readJson(FILES.plan, null);
    if (!data || !Array.isArray(data.roles) || data.roles.length !== DAILY_COUNT) return null;
    return data;
  }

  function getTodayCached() {
    const data = readCache();
    return data && data.date === dateKey(now()) ? data : null;
  }

  function roleLines() {
    return listSkillRoles()
      .map((r) => `- ${r.id}：${r.name}｜${r.persona}${r.skillId ? `｜技能 ${r.skillId}` : '｜纯提示词'}｜别名 ${r.aliases.slice(0, 4).join('/')}`)
      .join('\n');
  }

  function usageText(stats) {
    const sorted = stats.roles.slice().sort((a, b) => b.count14 - a.count14);
    if (!sorted.length) return '暂无使用记录（新用户）。';
    return sorted.map((r) => {
      const role = getRole(r.roleId);
      return `- ${r.roleId}（${role ? role.name : '未知'}）：今天 ${r.countToday} 次，近 7 天 ${r.count7} 次，近 14 天 ${r.count14} 次`;
    }).join('\n');
  }

  async function generate({ force = false } = {}) {
    const cached = getTodayCached();
    if (cached && !force) return { plan: cached, cached: true };
    if (generating) return generating;
    generating = (async () => {
      const nowDate = now();
      const stats = usage.getStats();
      const scheduleDay = schedule.getToday();
      const fallback = buildRulePlan({ stats, scheduleDay, nowDate });
      let plan = fallback;
      if (typeof callLLM === 'function') {
        try {
          const content = await callLLM({
            messages: [
              {
                role: 'system',
                content: '你是「助理豆姐」，负责豆姐团的每日排班。只输出 JSON，不要解释、不要 Markdown。',
              },
              {
                role: 'user',
                content: [
                  `今天是 ${dateKey(nowDate)}。请从下面 12 位技能豆姐中挑选正好 ${DAILY_COUNT} 位今天上桌。`,
                  '规则：优先今天/近期被使用的角色；结合今日日程；保持能力覆盖；不要选 director。',
                  '',
                  '【技能豆姐】',
                  roleLines(),
                  '',
                  '【近 14 天使用记录】',
                  usageText(stats),
                  '',
                  '【今日日程】',
                  scheduleDay.items.length
                    ? scheduleDay.items.slice(0, 8).map((i) => `- ${i.time} ${i.title}（${i.priority}）`).join('\n')
                    : '今日没有到期任务。',
                  '',
                  '输出 JSON：{"roles":["ppt","minutes"],"reasons":{"ppt":"理由"},"greeting":"一句话晨会问候","focus":"今天最该推进的一件事"}',
                  `roles 必须正好 ${DAILY_COUNT} 个且来自上面的 id。`,
                ].join('\n'),
              },
            ],
          });
          const raw = parseJson(content);
          if (raw) {
            plan = normalizePlan(raw, fallback, stats);
            log.log?.('[ExpertTeam] 助理已生成每日计划');
          } else {
            plan = { ...fallback, note: 'LLM 返回非 JSON，已使用规则兜底' };
          }
        } catch (e) {
          plan = { ...fallback, note: `LLM 失败：${e && e.message ? e.message : e}` };
          log.warn?.('[ExpertTeam] 每日计划 LLM 失败，使用规则兜底:', e && e.message);
        }
      }
      const record = { version: 1, ...plan, generatedAt: nowDate.toISOString() };
      store.writeJson(FILES.plan, record);
      return { plan: record, cached: false };
    })();
    try {
      return await generating;
    } finally {
      generating = null;
    }
  }

  return { getTodayCached, generate };
}

module.exports = { createDailyPlan, buildRulePlan, parseJson };
