'use strict';

/**
 * Memora 配置注册表（单一事实来源）
 *
 * 定位：把「有哪些设置项、存在哪、怎么生效、能不能对话改」集中声明。
 * 约束：
 *  - key 一旦发布不重命名；UI / MCP / 关于页统一使用 key。
 *  - 只描述设置项，不承载业务逻辑；读写由 adapters.js 注入。
 *  - secret 项读取只返回 isSet，绝不返回明文。
 *  - adapter=ui-only 的项暂不支持对话写入（渲染层 localStorage 尚未迁移）。
 */

const MENU_GROUPS = [
  { id: 'models', label: '模型与智能体', order: 10 },
  { id: 'experts', label: '专家与提示词', order: 20 },
  { id: 'personal', label: '个人与知识', order: 30 },
  { id: 'appearance', label: '外观与交互', order: 40 },
  { id: 'data', label: '数据与安全', order: 50 },
];

// 旧设置 Tab（用于「打开设置」跳转；adp/cc 面板当前被折叠到 DSH，故不提供跳转）
const DOMAIN_TABS = {
  llm: 'llm',
  dsh: 'dsh',
  asr: 'voice',
  pet: 'appearance',
  clipboard: 'clipboard',
  appearance: 'appearance',
  reminder: 'reminder',
  sync: 'sync',
  context: 'context',
  vault: 'vault',
};

const ITEMS = [];
const ITEM_MAP = new Map();

function add(def) {
  const item = {
    type: 'string',
    default: '',
    sensitivity: 'normal',
    apply: 'hot',
    adapter: 'settings',
    writable: true,
    requiresConfirm: def.sensitivity === 'secret' || def.sensitivity === 'danger',
    min: undefined,
    max: undefined,
    maxLength: undefined,
    enumValues: undefined,
    examples: [],
    uiTab: DOMAIN_TABS[def.domain] || '',
    ...def,
  };
  item.menuGroup = def.menuGroup || 'models';
  item.label = def.label;
  item.description = def.description || '';
  ITEMS.push(item);
  ITEM_MAP.set(item.key, item);
  return item;
}

// ========== 模型与智能体 ==========

// LLM
add({ key: 'llm.apiKey', domain: 'llm', menuGroup: 'models', label: 'LLM API Key', description: '通用 AI 调用的 API Key，留空时使用内置/组织配置', storageKey: 'api_key', sensitivity: 'secret', examples: ['把 LLM 的 API Key 换成 xxx'] });
add({ key: 'llm.baseUrl', domain: 'llm', menuGroup: 'models', label: 'LLM Base URL', description: 'OpenAI 兼容端点地址', storageKey: 'api_base_url', maxLength: 500, examples: ['把 LLM 的 Base URL 改成 https://…'] });
add({ key: 'llm.model', domain: 'llm', menuGroup: 'models', label: 'LLM 模型', description: '通用 AI 调用使用的模型名称', storageKey: 'api_model', maxLength: 200, examples: ['把 LLM 模型换成 doubao-seed-2.1-turbo'] });
add({ key: 'llm.dailyLimit', domain: 'llm', menuGroup: 'models', label: '每日调用上限', description: '自定义 Key 生效后的每日调用次数上限', storageKey: 'api_daily_limit', type: 'number', default: 1000, min: 0, max: 1000000, examples: ['把 LLM 每日调用上限改成 2000'] });
add({ key: 'llm.highVolume.apiKey', domain: 'llm', menuGroup: 'models', label: '大用量 API Key', description: '高频任务（剪贴板、记忆提取）专用 Key', storageKey: 'highvol_api_key', sensitivity: 'secret', examples: ['配置大用量模型的 API Key'] });
add({ key: 'llm.highVolume.baseUrl', domain: 'llm', menuGroup: 'models', label: '大用量 Base URL', description: '大用量模型端点；需与 Key 配对', storageKey: 'highvol_base_url', maxLength: 500, examples: ['把大用量 Base URL 改成 …'] });
add({ key: 'llm.highVolume.model', domain: 'llm', menuGroup: 'models', label: '大用量模型', description: '大用量任务使用的模型', storageKey: 'highvol_model', maxLength: 200, examples: ['把大用量模型换成 …'] });

// ADP 智能助手
add({ key: 'adp.appKey', domain: 'adp', menuGroup: 'models', label: 'ADP AppKey', description: '豆包 ADP 助手通用 AppKey', storageKey: 'adp_app_key', sensitivity: 'secret', examples: ['把 ADP 的 AppKey 换成 xxx'] });
add({ key: 'adp.url', domain: 'adp', menuGroup: 'models', label: 'ADP API 地址', description: 'ADP WebSocket 接口地址', storageKey: 'adp_url', maxLength: 500, examples: ['把 ADP 接口地址改成 …'] });
add({ key: 'adp.agentName', domain: 'adp', menuGroup: 'models', label: 'ADP 助手名称', description: '展示在对话中的助手名称', storageKey: 'adp_agent_name', maxLength: 100, examples: ['把 ADP 助手名称改成小忆'] });
add({ key: 'adp.appKeys.knowledge', domain: 'adp', menuGroup: 'models', label: '知识跟随 AppKey', storageKey: 'adp_knowledge_app_key', sensitivity: 'secret', examples: ['把知识跟随的 AppKey 换成 xxx'] });
add({ key: 'adp.appKeys.search', domain: 'adp', menuGroup: 'models', label: '搜索问答 AppKey', storageKey: 'adp_search_app_key', sensitivity: 'secret' });
add({ key: 'adp.appKeys.clustering', domain: 'adp', menuGroup: 'models', label: '聚类分析 AppKey', storageKey: 'adp_clustering_app_key', sensitivity: 'secret' });
add({ key: 'adp.appKeys.graph', domain: 'adp', menuGroup: 'models', label: '图谱构建 AppKey', storageKey: 'adp_graph_app_key', sensitivity: 'secret' });
add({ key: 'adp.appKeys.activation', domain: 'adp', menuGroup: 'models', label: '知识活化 AppKey', storageKey: 'adp_activation_app_key', sensitivity: 'secret' });
add({ key: 'adp.appKeys.evolution', domain: 'adp', menuGroup: 'models', label: '知识演化 AppKey', storageKey: 'adp_evolution_app_key', sensitivity: 'secret' });
add({ key: 'adp.appKeys.conflict', domain: 'adp', menuGroup: 'models', label: '冲突检测 AppKey', storageKey: 'adp_conflict_app_key', sensitivity: 'secret' });
add({ key: 'adp.fileShareApiKey', domain: 'adp', menuGroup: 'models', label: '文件共享 API Key', storageKey: 'file_share_api_key', sensitivity: 'secret' });
add({ key: 'adp.tencent.secretId', domain: 'adp', menuGroup: 'models', label: '腾讯云 SecretId', storageKey: 'adp_tc_secret_id', sensitivity: 'secret' });
add({ key: 'adp.tencent.secretKey', domain: 'adp', menuGroup: 'models', label: '腾讯云 SecretKey', storageKey: 'adp_tc_secret_key', sensitivity: 'secret' });
add({ key: 'adp.tencent.botBizId', domain: 'adp', menuGroup: 'models', label: '腾讯云 BotBizId', storageKey: 'adp_bot_biz_id', maxLength: 100 });

// M-Agent（CC）
add({ key: 'cc.authToken', domain: 'cc', menuGroup: 'models', label: 'M-Agent Auth Token', description: 'Anthropic 兼容 API 的鉴权 Token', storageKey: 'cc_auth_token', sensitivity: 'secret' });
add({ key: 'cc.baseUrl', domain: 'cc', menuGroup: 'models', label: 'M-Agent Base URL', storageKey: 'cc_base_url', default: 'https://ark.cn-beijing.volces.com/api/coding', maxLength: 500 });
add({ key: 'cc.model', domain: 'cc', menuGroup: 'models', label: 'M-Agent 模型', storageKey: 'cc_model', default: 'auto', maxLength: 200 });
add({ key: 'cc.allowedTools', domain: 'cc', menuGroup: 'models', label: 'M-Agent 允许的工具', description: '逗号分隔的工具白名单', storageKey: 'cc_allowed_tools', default: 'Read,Glob,Grep,WebSearch,Bash,Write,Edit', maxLength: 1000 });
add({ key: 'cc.permissionMode', domain: 'cc', menuGroup: 'models', label: 'M-Agent 权限模式', storageKey: 'cc_permission_mode', default: 'default', type: 'enum', enumValues: ['default', 'acceptEdits', 'bypassPermissions', 'plan'], sensitivity: 'danger' });
add({ key: 'cc.maxTurns', domain: 'cc', menuGroup: 'models', label: 'M-Agent 最大轮次', storageKey: 'cc_max_turns', type: 'number', default: 50, min: 1, max: 500 });
add({ key: 'cc.defaultWorkdir', domain: 'cc', menuGroup: 'models', label: 'M-Agent 默认工作目录', storageKey: 'cc_default_workdir', type: 'path', maxLength: 1000 });
add({ key: 'cc.envVars', domain: 'cc', menuGroup: 'models', label: 'M-Agent 环境变量', description: 'JSON 数组，每项含 name/value', storageKey: 'cc_env_vars', type: 'json' });
add({ key: 'cc.openrouter.apiKey', domain: 'cc', menuGroup: 'models', label: 'OpenRouter API Key', storageKey: 'cc_openrouter_api_key', sensitivity: 'secret' });
add({ key: 'cc.openrouter.baseUrl', domain: 'cc', menuGroup: 'models', label: 'OpenRouter Base URL', storageKey: 'cc_openrouter_base_url', default: 'https://openrouter.ai/api/v1', maxLength: 500 });
add({ key: 'cc.openrouter.defaultModel', domain: 'cc', menuGroup: 'models', label: 'OpenRouter 默认模型', storageKey: 'cc_openrouter_default_model', maxLength: 200 });
add({ key: 'cc.activeProvider', domain: 'cc', menuGroup: 'models', label: 'M-Agent 活跃供应商', storageKey: 'cc_active_provider', type: 'enum', enumValues: ['volcano', 'volcano_agent', 'deepseek', 'tencent'], default: 'volcano' });

const CC_PROVIDERS = [
  { id: 'volcano', label: '火山引擎 Coding', baseUrl: 'https://ark.cn-beijing.volces.com/api/coding' },
  { id: 'volcano_agent', label: '火山 AgentPlan', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
  { id: 'deepseek', label: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com' },
  { id: 'tencent', label: '腾讯云', baseUrl: '' },
];
for (const p of CC_PROVIDERS) {
  add({ key: `cc.providers.${p.id}.baseUrl`, domain: 'cc', menuGroup: 'models', label: `${p.label} Base URL`, storageKey: `cc_provider_${p.id}_baseUrl`, default: p.baseUrl, maxLength: 500 });
  add({ key: `cc.providers.${p.id}.authToken`, domain: 'cc', menuGroup: 'models', label: `${p.label} Auth Token`, storageKey: `cc_provider_${p.id}_authToken`, sensitivity: 'secret' });
  add({ key: `cc.providers.${p.id}.model`, domain: 'cc', menuGroup: 'models', label: `${p.label} 模型`, storageKey: `cc_provider_${p.id}_model`, maxLength: 200 });
}
add({ key: 'cc.providers.volcanoAgent.imageGenModel', domain: 'cc', menuGroup: 'models', label: '火山 Agent 图像生成模型', storageKey: 'cc_provider_volcano_agent_imageGenModel', maxLength: 200 });
add({ key: 'cc.providers.volcanoAgent.videoGenModel', domain: 'cc', menuGroup: 'models', label: '火山 Agent 视频生成模型', storageKey: 'cc_provider_volcano_agent_videoGenModel', maxLength: 200 });
add({ key: 'cc.providers.volcanoAgent.embeddingModel', domain: 'cc', menuGroup: 'models', label: '火山 Agent 向量化模型', storageKey: 'cc_provider_volcano_agent_embeddingModel', maxLength: 200 });
add({ key: 'cc.providers.volcanoAgent.enableDoubaoSearch', domain: 'cc', menuGroup: 'models', label: '火山 Agent 豆包搜索', storageKey: 'cc_provider_volcano_agent_enableDoubaoSearch', type: 'boolean', default: true });
add({ key: 'cc.providers.volcanoAgent.enableAgentMemory', domain: 'cc', menuGroup: 'models', label: '火山 Agent 记忆', storageKey: 'cc_provider_volcano_agent_enableAgentMemory', type: 'boolean', default: true });

// DSH
add({ key: 'dsh.apiKey', domain: 'dsh', menuGroup: 'models', label: 'DSH API Key', description: '留空时按 provider 预设 / LLM 配置回退', storageKey: 'dsh_api_key', sensitivity: 'secret', apply: 'dsh', adapter: 'dsh', examples: ['把 DSH 的 API Key 换成 xxx'] });
add({ key: 'dsh.provider', domain: 'dsh', menuGroup: 'models', label: 'DSH Provider', storageKey: 'dsh_provider', type: 'enum', enumValues: ['volcano-ark', 'volcano-direct', 'deepseek-official', 'gemini-gateway'], default: 'volcano-ark', apply: 'dsh', sensitivity: 'danger', examples: ['把 DSH 的 Provider 换成 deepseek-official'] });
add({ key: 'dsh.model', domain: 'dsh', menuGroup: 'models', label: 'DSH 模型', storageKey: 'dsh_model', default: 'doubao-seed-2.1-turbo', maxLength: 200, apply: 'dsh', examples: ['把 DSH 模型换成 doubao-seed-2.1-turbo'] });
add({ key: 'dsh.searchHarness', domain: 'dsh', menuGroup: 'models', label: '豆包搜索 Harness', description: '火山 AgentPlan 联网搜索，每月 500 次免费额度', storageKey: 'dsh_search_harness', type: 'boolean', default: true, apply: 'dsh', examples: ['关闭 DSH 的联网搜索'] });
add({ key: 'dsh.autoUpgrade', domain: 'dsh', menuGroup: 'models', label: 'DSH 自动升级', storageKey: 'dsh_auto_upgrade', type: 'boolean', default: true, apply: 'hot', examples: ['关闭 DSH 自动升级'] });
add({ key: 'dsh.defaultWorkdir', domain: 'dsh', menuGroup: 'models', label: 'DSH 默认工作目录', storageKey: 'dsh_default_workdir', type: 'path', maxLength: 1000, apply: 'dsh' });
add({ key: 'dsh.registry', domain: 'dsh', menuGroup: 'models', label: 'DSH 升级镜像源', storageKey: 'dsh_registry', maxLength: 300, apply: 'hot' });

// ========== 外观与交互 ==========

// 语音 ASR
add({ key: 'asr.provider', domain: 'asr', menuGroup: 'appearance', label: 'ASR 供应商', storageKey: 'asr_provider', type: 'enum', enumValues: ['volcano', 'tencent'], default: 'volcano', examples: ['把语音转写换成腾讯云'] });
add({ key: 'asr.volcano.apiKey', domain: 'asr', menuGroup: 'appearance', label: '火山 ASR API Key', storageKey: 'asr_volcano_apiKey', sensitivity: 'secret' });
add({ key: 'asr.tencent.appId', domain: 'asr', menuGroup: 'appearance', label: '腾讯云 ASR AppID', storageKey: 'asr_tencent_appId', maxLength: 100 });
add({ key: 'asr.tencent.secretId', domain: 'asr', menuGroup: 'appearance', label: '腾讯云 ASR SecretID', storageKey: 'asr_tencent_secretId', sensitivity: 'secret' });
add({ key: 'asr.tencent.secretKey', domain: 'asr', menuGroup: 'appearance', label: '腾讯云 ASR SecretKey', storageKey: 'asr_tencent_secretKey', sensitivity: 'secret' });
add({ key: 'asr.tencent.engineModel', domain: 'asr', menuGroup: 'appearance', label: '腾讯云 ASR 引擎模型', storageKey: 'asr_tencent_engineModelType', type: 'enum', enumValues: ['16k_zh_en', '16k_zh', '16k_en', '16k_yue', '16k_ja', '16k_ko', '16k_multi_lang'], default: '16k_zh_en' });

// 桌宠（走 pet manager，写入会即时广播到宠物窗口）
add({ key: 'pet.enabled', domain: 'pet', menuGroup: 'appearance', label: '桌面宠物', storageKey: 'pet.enabled', type: 'boolean', default: true, adapter: 'pet', examples: ['把桌宠显示出来'] });
add({ key: 'pet.avatar', domain: 'pet', menuGroup: 'appearance', label: '桌宠形象', description: 'doujie（豆姐）/ xiaoyi（小忆）', storageKey: 'pet.avatar', type: 'enum', enumValues: ['doujie', 'xiaoyi'], default: 'doujie', adapter: 'pet', examples: ['把桌宠形象换成小忆', '把桌宠形象换回豆姐'] });
add({ key: 'pet.name', domain: 'pet', menuGroup: 'appearance', label: '桌宠名称', storageKey: 'pet.name', default: '豆姐', maxLength: 12, adapter: 'pet', examples: ['把桌宠名字改成小墨'] });
add({ key: 'pet.scale', domain: 'pet', menuGroup: 'appearance', label: '桌宠大小', description: '0.6 ~ 1.6 倍', storageKey: 'pet.scale', type: 'number', default: 1, min: 0.6, max: 1.6, adapter: 'pet', examples: ['把桌宠调到 120%'] });
add({ key: 'pet.mode', domain: 'pet', menuGroup: 'appearance', label: '桌宠模式', description: 'pet（单宠）/ team（桌宠团）', storageKey: 'pet.mode', type: 'enum', enumValues: ['pet', 'team'], default: 'pet', adapter: 'pet', examples: ['打开桌宠团', '切回单宠模式'] });

// 剪贴板（走 clipboard 域，保存后 scheduler 实时生效）
add({ key: 'clipboard.freqEnabled', domain: 'clipboard', menuGroup: 'appearance', label: '动态频率检测', storageKey: 'clipboard_freq_enabled', type: 'boolean', default: true, adapter: 'clipboard' });
add({ key: 'clipboard.bufferEnabled', domain: 'clipboard', menuGroup: 'appearance', label: '剪贴板暂存聚合', storageKey: 'clipboard_buffer_enabled', type: 'boolean', default: true, adapter: 'clipboard', examples: ['关闭剪贴板暂存聚合'] });
add({ key: 'clipboard.associationEnabled', domain: 'clipboard', menuGroup: 'appearance', label: '剪贴板关联分析', storageKey: 'clipboard_association_enabled', type: 'boolean', default: true, adapter: 'clipboard' });
add({ key: 'clipboard.splitPromptEnabled', domain: 'clipboard', menuGroup: 'appearance', label: '拆分提示词', storageKey: 'clipboard_split_prompt_enabled', type: 'boolean', default: true, adapter: 'clipboard' });
add({ key: 'clipboard.expertAutoProcess', domain: 'clipboard', menuGroup: 'appearance', label: '专家自动处理', storageKey: 'clipboard_expert_auto_process', type: 'boolean', default: true, adapter: 'clipboard', examples: ['关闭剪贴板专家自动处理'] });
add({ key: 'clipboard.freqActive', domain: 'clipboard', menuGroup: 'appearance', label: '活跃检测间隔(ms)', storageKey: 'clipboard_freq_active', type: 'number', default: 200, min: 50, max: 60000, adapter: 'clipboard' });
add({ key: 'clipboard.freqNormal', domain: 'clipboard', menuGroup: 'appearance', label: '普通检测间隔(ms)', storageKey: 'clipboard_freq_normal', type: 'number', default: 800, min: 50, max: 60000, adapter: 'clipboard' });
add({ key: 'clipboard.freqIdle', domain: 'clipboard', menuGroup: 'appearance', label: '空闲检测间隔(ms)', storageKey: 'clipboard_freq_idle', type: 'number', default: 15000, min: 1000, max: 300000, adapter: 'clipboard' });
add({ key: 'clipboard.freqDisabled', domain: 'clipboard', menuGroup: 'appearance', label: '禁用检测间隔(ms)', storageKey: 'clipboard_freq_disabled', type: 'number', default: 10000, min: 1000, max: 300000, adapter: 'clipboard' });
add({ key: 'clipboard.activeThreshold', domain: 'clipboard', menuGroup: 'appearance', label: '活跃判定阈值(ms)', storageKey: 'clipboard_active_threshold', type: 'number', default: 10000, min: 1000, max: 300000, adapter: 'clipboard' });
add({ key: 'clipboard.idleThreshold', domain: 'clipboard', menuGroup: 'appearance', label: '空闲判定阈值(ms)', storageKey: 'clipboard_idle_threshold', type: 'number', default: 60000, min: 1000, max: 600000, adapter: 'clipboard' });

// ========== 暂不支持对话写入（渲染层 localStorage） ==========

// 界面语言：主进程持久化 + 渲染层 i18n 桥接，支持对话修改
add({
  key: 'appearance.locale',
  domain: 'appearance',
  menuGroup: 'appearance',
  label: '界面语言',
  description: '界面显示语言；修改后立即生效',
  type: 'enum',
  enumValues: ['zh', 'en'],
  default: 'zh',
  storageKey: 'locale',
  apply: 'hot',
  examples: ['把界面语言改成英文', '把界面语言设置为中文'],
});

function addUiOnly(group, domain, entries) {
  for (const [key, label, type, def] of entries) {
    add({
      key, domain, menuGroup: group, label, type, default: def,
      adapter: 'ui-only', writable: false, apply: 'hot',
      description: '该设置存放在渲染层，当前需在设置界面修改',
    });
  }
}

addUiOnly('appearance', 'appearance', [
  ['appearance.glassEffect', '毛玻璃效果', 'boolean', true],
  ['appearance.orbEffect', '光球特效', 'boolean', true],
  ['appearance.hoverEffect', '悬停特效', 'boolean', true],
]);
addUiOnly('appearance', 'reminder', [
  ['reminder.enoughTime', '预留时间提醒', 'boolean', true],
  ['reminder.nearDeadline', '紧急提醒', 'boolean', true],
  ['reminder.overdue', '逾期任务持续提醒', 'boolean', true],
  ['reminder.overdueInterval', '逾期提醒间隔(分钟)', 'number', 60],
  ['reminder.startupCheck', '启动时检查逾期', 'boolean', true],
  ['reminder.notification', '系统通知', 'boolean', true],
  ['reminder.inApp', '应用内弹窗', 'boolean', true],
  ['reminder.syncSystemCalendar', '同步待办到系统日历', 'boolean', false],
]);
addUiOnly('data', 'sync', [
  ['sync.enabled', '云同步总开关', 'boolean', false],
  ['sync.serverUrl', '同步服务器', 'string', ''],
  ['sync.scope.tasks', '同步待办', 'boolean', true],
  ['sync.scope.notes', '同步笔记', 'boolean', true],
  ['sync.scope.knowledge', '同步知识', 'boolean', true],
  ['sync.scope.clipboard', '同步剪贴板', 'boolean', true],
  ['sync.scope.conversations', '同步会话', 'boolean', true],
]);
addUiOnly('personal', 'context', [
  ['context.localEnabled', '本地上下文注入', 'boolean', true],
]);
addUiOnly('data', 'vault', [
  ['vault.autoLock', '闲置自动锁定', 'boolean', true],
  ['vault.idleTimeout', '闲置锁定时长(秒)', 'number', 300],
  ['vault.lockOnLeave', '离开保险库立即锁定', 'boolean', true],
  ['vault.enableTouchID', 'Touch ID 解锁', 'boolean', true],
  ['vault.sensitiveSuggestion', '高敏关键词加密建议', 'boolean', true],
]);

// ========== 查询 API ==========

function getItem(key) {
  return ITEM_MAP.get(String(key || '')) || null;
}

function listItems(group) {
  if (!group || group === 'all') return ITEMS.slice();
  return ITEMS.filter((i) => i.menuGroup === group || i.domain === group);
}

function getGroups() {
  return MENU_GROUPS.map((g) => ({
    ...g,
    total: ITEMS.filter((i) => i.menuGroup === g.id).length,
    writable: ITEMS.filter((i) => i.menuGroup === g.id && i.writable).length,
  }));
}

function publicItem(item) {
  return {
    key: item.key,
    group: item.menuGroup,
    domain: item.domain,
    label: item.label,
    description: item.description,
    type: item.type,
    default: item.sensitivity === 'secret' ? '' : item.default,
    sensitivity: item.sensitivity,
    apply: item.apply,
    writable: item.writable,
    requiresConfirm: item.requiresConfirm,
    min: item.min,
    max: item.max,
    maxLength: item.maxLength,
    enumValues: item.enumValues,
    examples: item.examples,
    uiTab: item.uiTab,
  };
}

module.exports = { MENU_GROUPS, ITEMS, getItem, listItems, getGroups, publicItem };
