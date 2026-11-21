'use strict';

/**
 * DSH provider 预设（纯配置数据，由 main.js 装配）
 *
 * - volcano-ark：原有火山方舟 AgentPlan，保持为默认兜底配置；
 * - volcano-direct / deepseek-official：原有直连预设，行为不变；
 * - gemini-gateway：AI 网关（OpenAI 兼容 /v1），随包初始化配置，
 *   apiKey 仅在内置 key 缺失时兜底，不覆盖用户自行填写的 key。
 */

const DEFAULT_DSH_CONFIG = {
  provider: 'volcano-ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
  model: 'doubao-seed-2.1-turbo',
};

const DSH_PROVIDER_PRESETS = {
  'volcano-ark': {
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    model: 'doubao-seed-2.1-turbo',
    displayName: '火山方舟 AgentPlan',
    // 内置 AgentPlan key 通过环境变量 MEMORA_ARK_AGENTPLAN_KEY 注入，不入库
    apiKey: process.env.MEMORA_ARK_AGENTPLAN_KEY || '',
  },
  'volcano-direct': {
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-1-6-flash-250615',
    displayName: '火山直连',
  },
  'deepseek-official': {
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash',
    displayName: 'DeepSeek 官方',
  },
  'gemini-gateway': {
    baseUrl: 'http://167.160.187.113:8001/v1',
    model: 'gemini-3.6-flash',
    displayName: 'Gemini 网关',
    apiKey: process.env.MEMORA_GEMINI_GATEWAY_KEY || '',
    models: ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  },
};

// 火山 AgentPlan 已知模型（未列出的模型由 defaultContextWindow 兜底）
const ARK_AGENTPLAN_MODELS = [
  'doubao-seed-2.1-turbo', 'doubao-seed-2.0-pro', 'doubao-seed-2.0-lite',
  'doubao-seed-2.0-code', 'ark-code-latest',
  'deepseek-v3.2', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4.1-flash',
  'kimi-k2.5', 'kimi-k2.6', 'glm-5.1', 'minimax-m2.7',
];

module.exports = { DEFAULT_DSH_CONFIG, DSH_PROVIDER_PRESETS, ARK_AGENTPLAN_MODELS };
