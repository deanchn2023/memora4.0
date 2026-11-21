// ============================================================
// recsummary.js - 录音摘要总结（LLM 多模板）IPC 收敛层（主进程）
//
// 所有 recsummary:* IPC 统一在此注册；main.js 只需 require 并调用 register()。
// 依赖通过 register(ctx) 注入：
//   { getSetting, setSetting, canMakeAICall, incrementAICallCount,
//     callAI, extractJson }
// 注意：_extractJson 仍由 main.js 持有（ai/router 域 3425 行也在使用），
//       本模块通过 ctx.extractJson 调用，经同名桥接函数保持业务代码逐字一致。
// ============================================================
const { ipcMain } = require('electron');

const RECSUMMARY_CONFIG_KEY = 'recsummary_config_v1';
const DEFAULT_RECSUMMARY_TEMPLATES = [
  {
    id: 'meeting', name: '会议纪要', enabled: true,
    systemPrompt: '适用于多人会议、评审会、例会等。重点提炼：会议背景与议题、讨论要点、关键结论、行动项（含负责人与截止时间）、遗留问题与下次会议安排。'
  },
  {
    id: 'project', name: '项目进度讨论', enabled: true,
    systemPrompt: '适用于项目进展同步、里程碑对齐、风险评审等。重点提炼：当前进度与完成情况、里程碑状态、风险与阻塞点、资源依赖、下一步计划与责任人、需升级协调的事项。'
  },
  {
    id: 'business', name: '商务洽谈', enabled: true,
    systemPrompt: '适用于客户拜访、商务谈判、合作洽谈等。重点提炼：客户/对方核心诉求、我方主张、报价与关键商务条款、双方共识、分歧与顾虑、承诺事项、下一步跟进动作。'
  },
  {
    id: 'solution', name: '方案介绍', enabled: true,
    systemPrompt: '适用于产品/技术方案讲解、投标述标、培训分享等。重点提炼：方案目标与适用场景、核心能力或架构、关键功能与亮点、实施路径/交付范围、差异化优势、客户关注的问题与解答。'
  },
  {
    id: 'general', name: '通用记录', enabled: true,
    systemPrompt: '适用于无法归入以上类型的一般录音。客观提炼：主题、核心观点、关键事实、待办事项、结论与后续动作。'
  }
];

let ctx = {};

function getSetting(key) { return ctx.getSetting(key); }
function setSetting(key, value) { return ctx.setSetting(key, value); }
function canMakeAICall() { return ctx.canMakeAICall(); }
function incrementAICallCount() { return ctx.incrementAICallCount(); }
async function callAI(options) { return ctx.callAI(options); }
// 规范实现仍在 main.js（ai/router 共用），此处仅桥接
function _extractJson(text) { return ctx.extractJson(text); }

function _defaultRecSummaryConfig() {
  return {
    enabled: true,
    templates: DEFAULT_RECSUMMARY_TEMPLATES.map(t => ({ ...t }))
  };
}

// 读取配置并与默认值合并（保留用户对 prompt 的修改，补齐缺失模板）
function _getRecSummaryConfig() {
  const base = _defaultRecSummaryConfig();
  let stored = null;
  try { stored = getSetting(RECSUMMARY_CONFIG_KEY); } catch (_) {}
  if (!stored || typeof stored !== 'object') return base;
  const out = {
    enabled: stored.enabled !== false,
    templates: base.templates.map(def => {
      const found = Array.isArray(stored.templates)
        ? stored.templates.find(t => t && t.id === def.id) : null;
      return found
        ? { ...def, enabled: found.enabled !== false, systemPrompt: typeof found.systemPrompt === 'string' ? found.systemPrompt : def.systemPrompt }
        : def;
    })
  };
  return out;
}

function register(deps) {
  ctx = deps || {};

  ipcMain.handle('recsummary:get-config', async () => _getRecSummaryConfig());

  ipcMain.handle('recsummary:set-config', async (event, config) => {
    const current = _getRecSummaryConfig();
    if (!config || typeof config !== 'object') return { success: false, error: '配置无效' };
    const next = {
      enabled: config.enabled !== false,
      templates: current.templates.map(def => {
        const incoming = Array.isArray(config.templates)
          ? config.templates.find(t => t && t.id === def.id) : null;
        if (!incoming) return def;
        return {
          ...def,
          enabled: incoming.enabled !== false,
          systemPrompt: typeof incoming.systemPrompt === 'string' && incoming.systemPrompt.trim()
            ? incoming.systemPrompt : def.systemPrompt
        };
      })
    };
    setSetting(RECSUMMARY_CONFIG_KEY, next);
    return { success: true, config: next };
  });

  ipcMain.handle('recsummary:generate', async (event, payload) => {
    try {
      if (!canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };
      const config = _getRecSummaryConfig();
      if (!config.enabled) return { success: false, disabled: true, error: '录音摘要总结已关闭' };

      const transcript = (payload && payload.transcript || '').trim();
      if (!transcript) return { success: false, error: '缺少录音转写文本' };

      const active = config.templates.filter(t => t.enabled !== false);
      const listLines = active.map((t, i) => `${i + 1}. ${t.id}（${t.name}）`).join('\n');
      const blockLines = active.map(t =>
        `### 模板 ${t.id}（${t.name}）\n${t.systemPrompt}`).join('\n\n');

      const systemContent =
`你是一名资深的录音内容分析专家。请根据用户提供的录音转写文本完成结构化总结。

【第一步：自动识别场景】
从下列场景模板中自动选择与录音内容最匹配的一个，并在 templateType 中返回其 id：
${listLines}

【第二步：按所选模板的指引提炼信息】
${blockLines}

【输出要求】
只输出一个 JSON 对象，不要输出任何解释性文字，也不要使用 markdown 代码块包裹。结构如下：
{
  "templateType": "上述模板 id 之一",
  "templateName": "对应模板中文名",
  "title": "为本次录音拟定的简洁标题",
  "coreViewpoints": ["核心观点"],
  "todos": [{"task":"待办事项","owner":"负责人，没有则留空","due":"时间，没有则留空"}],
  "agreements": ["达成一致的事项"],
  "disagreements": ["未达成一致或存在分歧的事项"],
  "sections": [{"heading":"按所选模板补充的分类信息标题","items":["条目"]}]
}
规则：
- 没有相应内容时返回空数组 []，严禁编造。
- sections 用于承载所选模板的特有分类信息（如会议结论、项目风险与阻塞、商务条款与诉求、方案要点等）。
- 必须输出合法、可被 JSON.parse 解析的 JSON。`;

      const { response } = await callAI({
        module: 'recsummary_generate',
        category: 'highvol',
        messages: [
          { role: 'system', content: systemContent },
          { role: 'user', content: '以下是录音转写文本：\n\n' + transcript }
        ]
      });

      if (!response || !response.ok) {
        return { success: false, error: response?._errorDetail || 'AI 服务暂不可用' };
      }
      incrementAICallCount();

      let text = response._fullContent;
      if (!text) {
        try {
          const data = await response.json();
          text = data.choices?.[0]?.message?.content || '';
        } catch (_) { text = await response.text().catch(() => ''); }
      }
      const data = _extractJson(text);
      return { success: true, data };
    } catch (error) {
      console.error('[RecSummary] generate failed:', error);
      return { success: false, error: error.message };
    }
  });
}

module.exports = { register };
