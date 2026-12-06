const { app, BrowserWindow, ipcMain, clipboard, Notification, Tray, Menu, nativeImage, powerMonitor, session, systemPreferences } = require('electron');
const os = require('os');

// 加载 .env 环境变量（开发时使用，打包后 .env 不存在则忽略）
try { require('dotenv').config(); } catch (_) {}

// 防止 EPIPE 崩溃：stdout/stderr 管道关闭时（如终端关闭），console.log 写入会抛出 EPIPE
process.stdout.on('error', (err) => { if (err.code === 'EPIPE') process.exit(0); });
process.stderr.on('error', (err) => { if (err.code === 'EPIPE') process.exit(0); });

// 全局兜底：主进程未捕获异常 / 未处理 rejection 只记录日志，不弹 Electron 原生 showErrorBox。
// 原生错误框的 -[NSAlert runModal] 会阻塞整个主进程事件循环（CDP、IPC、窗口交互全部停摆），
// 历史上曾因单个 IPC 回调抛错导致全应用假死。任何业务异常都不应拖垮整个应用。
process.on('uncaughtException', (err) => {
  try { console.error('[Main] uncaughtException:', (err && err.stack) || err); } catch (_) {}
});
process.on('unhandledRejection', (reason) => {
  try { console.error('[Main] unhandledRejection:', (reason && reason.stack) || reason); } catch (_) {}
});

// Electron 28 + macOS: getUserMedia + AudioContext 可能导致渲染进程 SIGSEGV(crashed 11)
// 禁用音频服务沙箱化可修复此问题（Chromium 已知 bug）
app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox,AudioServiceOutOfProcess');
// 禁用 GPU 沙箱（可能干扰音频权限）
app.commandLine.appendSwitch('no-sandbox');
// 禁用音频服务独立进程，改为在渲染进程内处理
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// 单实例锁的锁目录取当前 userData，因此必须在 requestSingleInstanceLock() 之前确定数据目录。
// 按发行渠道分离：打包版 → memoravault（日常使用的稳定数据）；开发版 → memoravault-dev。
// 二者 userData 完全独立（单实例锁 / dsh-home / dsh-runtime / 数据库 / 小忆会话），
// 因此已安装版本与开发版可同时运行，互不抢占、互不污染。
const path = require('path');
const DATA_DIR_NAME = app.isPackaged ? 'memoravault' : 'memoravault-dev';
try { app.setPath('userData', path.join(app.getPath('appData'), DATA_DIR_NAME)); } catch (_) {}

// 单实例锁：防止多个 Electron 实例同时运行（避免疯狂开窗口）
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  // 如果已有实例在运行，直接退出
  app.quit();
}
const { exec } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
// 保险库 IPC 收敛层（vault:* 统一注册，不在本文件内联业务逻辑）
const vaultIPC = require('./src/vault/vault-ipc');
const { cleanupStaleSessions } = require('./src/vault/tempSession');
// v4.1 研发库 / 工程中心：台账存储、文档桥、工程密钥、解锁门与闲置锁定
const engineeringStoreMod = require('./src/engineering/store');
const engineeringDocsMod = require('./src/engineering/docs');
const engineeringScannerMod = require('./src/engineering/scanner');
const engineeringIpc = require('./src/engineering/ipc');
const projectSecretsStoreMod = require('./src/vault/projectSecretsStore');
const projectSecretsIpc = require('./src/vault/projectSecretsIpc');
const globalPasswordsStoreMod = require('./src/vault/globalPasswordsStore');
const globalPasswordsIpc = require('./src/vault/globalPasswordsIpc');
const vaultAccessMod = require('./src/vault/vaultAccess');
const vaultIdleLock = require('./src/vault/vaultIdleLock');
// 记事本扩展 IPC：附件粘贴 + 文件夹分组
const notebookExtrasIPC = require('./src/notebookExtras/notebook-extras-ipc');
// 文档库（普通文档库）IPC：本地扫描 + 笔记附件 + hash + 关联
const doclibIPC = require('./src/doclib/doclib-ipc');
const doclibScheduler = require('./src/doclib/doclibScheduler');
// 豆包 CLI：DSH MCP 挂接 + 任务归档索引队列
const { ensureDshDoubaoMcp } = require('./main-process/dsh/mcp-doubao-cli');
const doubaoCliArchive = require('./main-process/doubao-cli/archive-queue');
// 本地账号（可配置，默认关闭）：scrypt 账号库 + IPC 收敛
const { createLocalAuthStore } = require('./src/auth/localAuthStore');
const { registerLocalAuthIPC } = require('./src/auth/local-auth-ipc');
// 系统壳能力 IPC 收敛层（system:* 统一注册：Finder 定位本地文件）
const systemIpc = require('./main-process/ipc/system');
// 窗口导航防护：链接一律走系统浏览器，禁止应用窗口被网页导航顶掉
const navigationGuard = require('./main-process/navigationGuard');
// Agent 产物系统 IPC 收敛层（artifacts:* 统一注册）
const artifactsIpc = require('./main-process/ipc/artifacts');
// 关系人脉图谱 IPC 收敛层（relationship:* 统一注册）
const relationshipIpc = require('./main-process/ipc/relationship');
// v2.3 洞察模块 IPC 收敛层（insight:* 统一注册；并向 multimodal 提供共享 helper）
const insightIpc = require('./main-process/ipc/insight');
// v2.3 多模态知识库 IPC 收敛层（multimodal:* 统一注册）
const multimodalIpc = require('./main-process/ipc/multimodal');
// 语音 ASR 实时识别 IPC 收敛层（asr:* 统一注册）
const asrIpc = require('./main-process/ipc/asr');
// ASR 逐句时间戳旁车存储 IPC（audio-segments:* 统一注册）
const audioSegmentsIpc = require('./main-process/ipc/audioSegments');
// DSH 只读状态 IPC（dsh:get-status，知识跟随排队判断）
const dshStatusIpc = require('./main-process/ipc/dshStatus');
// 录音摘要总结 IPC 收敛层（recsummary:* 统一注册）
const recsummaryIpc = require('./main-process/ipc/recsummary');
// 语音工作台 IPC（波形/导出/片段/AI 章节关键词/语音库）
const audioStudioIpc = require('./main-process/ipc/audioStudio');
// 记事本 IPC 收敛层（notebook* 统一注册）
const notebookIpc = require('./main-process/ipc/notebook');
// Prompt 文件管理/变量预览/优化器 IPC 收敛层（prompt:* + optimizer:* 统一注册）
const promptIpc = require('./main-process/ipc/prompt');
// 专家系统/专家团群聊 IPC 收敛层（experts:* + expert-groups:* + expert-chat:*）
const expertsIpc = require('./main-process/ipc/experts');
// Skill 管理（v2.7 CC 模式）IPC 收敛层（skill:* 统一注册；导出 getSkillsDir 供 CC 自动安装复用）
const skillIpc = require('./main-process/ipc/skill');
// SkillHub 市场集成 IPC 收敛层（skillhub:* 统一注册；导出 execAsync 回喂 skill 域解压）
const skillhubIpc = require('./main-process/ipc/skillhub');
// v3.1 向量数据库 IPC 收敛层（vector:* 统一注册；导出 checkVectorConsistency 供启动检查）
const vectorIpc = require('./main-process/ipc/vector');
// 知识萃取 IPC 收敛层（knowledge:*；导出 extractKnowledgeAtoms/getClusteringCallStats 供主流程复用）
const knowledgeIpc = require('./main-process/ipc/knowledge');
// 知识图谱 / GraphRAG IPC 收敛层（graph:* 统一注册）
const graphIpc = require('./main-process/ipc/graph');
// 云端同步 IPC 收敛层（sync:*；导出 syncApiRequest/uploadNoteImage/deleteNoteImage/isServerImagePath/serverPathToLocalFilename 供跨域复用）
const syncIpc = require('./main-process/ipc/sync');
const FormData = require('form-data');

// Anthropic-to-OpenAI Proxy（OpenRouter 集成）
const { createAnthropicProxy } = require('./src/proxy/anthropic-proxy');
let anthropicProxy = null;
let anthropicProxyPort = null;

// SubTask Poller（异步子任务轮询）
const { subTaskPoller, extractTaskIds } = require('./src/proxy/subtask-poller');

// DeepSeek Harness (dsh) 运行时客户端（v4.0 DSH 模式）
const { DshRuntime, resolveNodeCommand, resolveDshBin, setDshOverlayDir, getDshVersionInfo } = require('./dsh/dshClient');
const { DshWebServer } = require('./main-process/dsh-web-server');

// ─── 桌面宠物：独立模块（main-process/pet-window.js + pet/），主进程仅做最小只读挂钩 ───
const { initPet } = require('./main-process/pet-window');
const { createPetPower } = require('./main-process/pet-power');
// 桌宠右键「整理今日网址」：业务与历史库读取在 url-digest.js，此处仅注入依赖
const { init: initUrlDigest } = require('./main-process/url-digest');
// 桌宠 × 豆包工作：连接/探针/状态机/每日笔记全部在 main-process/doubao/*，此处仅装配
const { init: initDoubaoPet } = require('./main-process/doubao/service');
const { registerDoubaoIPC } = require('./main-process/ipc/doubao');
// 桌宠 × Trae：只读采样 trae-cli 会话 rollout，任务完成时气泡提醒（不写记事本）
const traePet = require('./main-process/trae/service');
// 小忆能力扩展（P1 面板 / P2 待办执行 / P3 文件检索）：全部为工厂 + 依赖注入
const { createTurnService } = require('./main-process/dsh/turn-service');
const { createVideoMaterialRunner } = require('./main-process/video/materialRunner');
const { createProviderRoute } = require('./main-process/dsh/provider-route');
const { DEFAULT_DSH_CONFIG, DSH_PROVIDER_PRESETS, ARK_AGENTPLAN_MODELS } = require('./main-process/dsh/provider-presets');
const { createSessionQueue } = require('./main-process/pet-agent/session-queue');
const { createDshSessionIndex } = require('./main-process/dsh/session-index');
const { createTaskIntent } = require('./main-process/pet-agent/task-intent');
const { createTaskRunner } = require('./main-process/pet-agent/task-runner');
const { createChatStore } = require('./main-process/pet-agent/chat-store');
const { createFileSearch } = require('./main-process/pet-agent/file-search');
const { createQuickChat } = require('./main-process/pet-agent/quick-chat');
const { createPetPanelWindow } = require('./main-process/pet-panel-window');
const { registerAgentIPC } = require('./main-process/ipc/agent');
// 豆包 CLI 任务 IPC 收敛层（doubao-cli:*；业务在 main-process/doubao-cli/*）
const { registerDoubaoCliIPC } = require('./main-process/ipc/doubao-cli');
const { createExpertTeam } = require('./main-process/expert-team');
const { registerExpertTeamIPC } = require('./main-process/ipc/expert-team');
const { registerKnowledgeIPC } = require('./main-process/ipc/knowledge');
// DeckCraft：模板库 / 生成任务（deck:*；业务在 main-process/deck/*）
const { registerDeck } = require('./main-process/deck');
// 多媒体视频（video:*；业务在 main-process/video/*）
const { register: registerVideo } = require('./main-process/video');
const systemActions = require('./main-process/pet-agent/system-actions');
let petManager = null;
let expertTeam = null;
let petPower = null;
let doubaoPet = null;
// 小忆面板窗口实例与「关闭文件夹窗口」菜单回调（均延迟就绪，经 getter 取用）
let agentPanelWindow = null;
let agentCloseFolders = null;
// 挂钩统一走以下安全包装：宠物未启动/异常时绝不影响业务链路
function petThinking(active, source) { try { petManager && petManager.bus.setThinking(!!active, source || 'dsh'); } catch (_) {} }
function petFocus(active) { try { petManager && petManager.bus.setFocus(!!active); } catch (_) {} }
function petNotify(kind, bubble) { try { petManager && petManager.bus.notify(kind, bubble); } catch (_) {} }
function petHappy(kind, bubble) { try { petManager && petManager.bus.happy(kind, bubble); } catch (_) {} }
// dsh 运行时细分状态（全部经安全包装，宠物未启动/异常绝不影响业务链路）
function petConnecting(active) { try { petManager && petManager.bus.setConnecting(!!active); } catch (_) {} }
function petWorking(active) { try { petManager && petManager.bus.setWorking(!!active); } catch (_) {} }
function petSpeaking(active) { try { petManager && petManager.bus.setSpeaking(!!active); } catch (_) {} }
function petAsking(active) { try { petManager && petManager.bus.setAsking(!!active); } catch (_) {} }
function petError(active) { try { petManager && petManager.bus.setError(!!active); } catch (_) {} }
function petSubagent(active) { try { petManager && petManager.bus.setSubagent(!!active); } catch (_) {} }
function petDshReset() { try { petManager && petManager.bus.resetDsh(); } catch (_) {} }

// ─── 功能开关（打包后可在 Resources/app-config.json 修改；默认关闭）───
function loadFeatureFlags() {
  const flags = { localAuth: false };
  try {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'app-config.json')]
      : [path.join(__dirname, 'build', 'app-config.json'), path.join(__dirname, 'app-config.json')];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        const cfg = JSON.parse(fs.readFileSync(c, 'utf8'));
        if (cfg && cfg.features && typeof cfg.features.localAuth === 'boolean') {
          flags.localAuth = cfg.features.localAuth;
        }
        break;
      }
    }
  } catch (e) {
    console.error('[Features] Load error:', e.message);
  }
  if (process.env.MEMORA_LOCAL_AUTH === '1') flags.localAuth = true;
  if (process.env.MEMORA_LOCAL_AUTH === '0') flags.localAuth = false;
  return flags;
}
const FEATURE_FLAGS = loadFeatureFlags();
// 供 preload 同步读取（渲染层守卫需尽早按开关安装）
ipcMain.on('app:get-feature-flags', (event) => { event.returnValue = FEATURE_FLAGS; });
if (FEATURE_FLAGS.localAuth) console.log('[Features] Local auth enabled');

// ─── Provider Registry（供应商注册表）───
const PROVIDER_REGISTRY = {
  volcano: {
    id: 'volcano',
    name: '火山引擎 Coding Plan',
    shortName: '火山引擎',
    region: 'cn',
    type: 'direct',           // Anthropic 兼容直连
    icon: '🌋',
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', default: 'https://ark.cn-beijing.volces.com/api/coding' },
      { key: 'authToken', label: 'Auth Token', type: 'password', placeholder: 'ark-xxxxxxxx' },
      { key: 'modelList', label: '模型列表', type: 'textarea', default: '' },
      { key: 'model', label: '模型', type: 'select', default: 'auto', options: [
        { value: 'auto', label: 'Auto（智能调度）' },
      ]},
    ],
    envMap: (config) => ({
      ANTHROPIC_BASE_URL: config.baseUrl,
      ANTHROPIC_AUTH_TOKEN: config.authToken,
      ANTHROPIC_MODEL: config.model,
    }),
  },

  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    region: 'cn',
    type: 'direct',           // Anthropic 兼容直连
    icon: '🔵',
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', default: 'https://api.deepseek.com/anthropic' },
      { key: 'apiKey', label: 'API Key', type: 'password', placeholder: 'sk-xxxxxxxx' },
      { key: 'modelList', label: '模型列表', type: 'textarea', default: '' },
      { key: 'model', label: '模型', type: 'select', options: [
        { value: 'deepseek-chat', label: 'DeepSeek Chat (快速)' },
        { value: 'deepseek-reasoner', label: 'DeepSeek Reasoner (推理)' },
      ]},
    ],
    envMap: (config) => ({
      ANTHROPIC_BASE_URL: config.baseUrl,
      ANTHROPIC_AUTH_TOKEN: config.apiKey,
      ANTHROPIC_MODEL: config.model,
    }),
  },

  tencent: {
    id: 'tencent',
    name: '腾讯云 Coding Plan',
    shortName: '腾讯云',
    region: 'cn',
    type: 'direct',           // Anthropic 兼容直连
    icon: '🐧',
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', default: 'https://api.lkeap.cloud.tencent.com/coding/anthropic' },
      { key: 'apiKey', label: 'API Key', type: 'password', placeholder: 'sk-sp-xxxxxxxx' },
      { key: 'modelList', label: '模型列表', type: 'textarea', default: '' },
      { key: 'model', label: '模型', type: 'select', options: [
        { value: 'tc-code-latest', label: 'Auto (自动匹配)' },
        { value: 'minimax-m2.5', label: 'MiniMax-M2.5' },
        { value: 'kimi-k2.5', label: 'Kimi-K2.5' },
        { value: 'glm-5', label: 'GLM-5' },
        { value: 'hunyuan-t1', label: 'Hunyuan-T1' },
        { value: 'hunyuan-turbos', label: 'Hunyuan-TurboS' },
      ]},
    ],
    envMap: (config) => ({
      ANTHROPIC_BASE_URL: config.baseUrl,
      ANTHROPIC_AUTH_TOKEN: config.apiKey,
      ANTHROPIC_MODEL: config.model,
    }),
  },

  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter（海外多模型）',
    shortName: 'OpenRouter',
    region: 'global',
    type: 'proxy',            // OpenAI 格式，需代理翻译
    icon: '🌐',
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', default: 'https://openrouter.ai/api/v1' },
      { key: 'apiKey', label: 'API Key', type: 'password', placeholder: 'sk-or-v1-xxxxxxxx' },
      { key: 'defaultModel', label: '默认模型', type: 'text', placeholder: 'anthropic/claude-sonnet-4' },
    ],
    proxyConfig: (config) => ({
      upstreamBaseUrl: config.baseUrl,
      upstreamApiKey: config.apiKey,
      upstreamAuthType: 'bearer',
    }),
  },

  volcano_agent: {
    id: 'volcano_agent',
    name: '火山引擎 Agent Plan',
    shortName: 'Agent Plan',
    region: 'cn',
    type: 'direct',           // Anthropic 兼容直连（与 Coding Plan 相同协议）
    icon: '🌋',
    plan: 'agent',            // 标记为 Agent Plan（用于区分 Coding Plan）
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', default: 'https://ark.cn-beijing.volces.com/api/agent' },
      { key: 'authToken', label: 'API Key', type: 'password', placeholder: 'ark-xxxxxxxx' },
      { key: 'modelList', label: '模型列表', type: 'textarea', default: '' },
      { key: 'model', label: '主模型', type: 'select', default: 'auto', options: [
        { value: 'auto', label: 'Auto（智能调度）' },
        { value: 'doubao-seed-1-6-vision', label: 'Doubao-Seed-1.6-Vision（代码+视觉）' },
        { value: 'doubao-seed-1-6', label: 'Doubao-Seed-1.6（纯文本）' },
        { value: 'deepseek-v3.1', label: 'DeepSeek-V3.1（推理）' },
      ]},
      // Agent Plan 专属：多模态模型路由
      { key: 'imageGenModel', label: '图像生成模型', type: 'select', default: 'doubao-seedream-3-0', options: [
        { value: 'doubao-seedream-3-0', label: 'Doubao-Seedream-3.0' },
      ]},
      { key: 'videoGenModel', label: '视频生成模型', type: 'select', default: 'seedance-2-0', options: [
        { value: 'seedance-2-0', label: 'Seedance-2.0' },
      ]},
      { key: 'embeddingModel', label: '向量化模型', type: 'select', default: 'doubao-embedding-text', options: [
        { value: 'doubao-embedding-text', label: 'Doubao-Embedding-Text' },
      ]},
      // Harness 开关
      { key: 'enableDoubaoSearch', label: '启用豆包搜索', type: 'toggle', default: 'true' },
      { key: 'enableAgentMemory', label: '启用 Agent 记忆', type: 'toggle', default: 'false' },
    ],
    envMap: (config) => ({
      ANTHROPIC_BASE_URL: config.baseUrl,
      ANTHROPIC_AUTH_TOKEN: config.authToken,
      ANTHROPIC_MODEL: config.model,
    }),
  },
};

// 读取供应商配置
function getProviderConfig(providerId) {
  const provider = PROVIDER_REGISTRY[providerId];
  if (!provider) return {};
  const config = {};
  for (const field of provider.fields) {
    config[field.key] = getSetting(`cc_provider_${providerId}_${field.key}`) || field.default || '';
  }
  config.enabled = getSetting(`cc_provider_${providerId}_enabled`) === 'true';
  return config;
}

// 判断供应商是否已配置
function isProviderConfigured(providerId) {
  const provider = PROVIDER_REGISTRY[providerId];
  if (!provider) return false;
  const config = getProviderConfig(providerId);
  return provider.fields
    .filter(f => f.type === 'password')
    .every(f => config[f.key] && config[f.key].trim() !== '');
}

// 获取所有供应商列表（含未配置的，前端按 configured 字段标记禁用）
function getAvailableProviders() {
  return Object.values(PROVIDER_REGISTRY)
    .sort((a, b) => {
      if (a.region === 'cn' && b.region !== 'cn') return -1;
      if (a.region !== 'cn' && b.region === 'cn') return 1;
      return a.name.localeCompare(b.name);
    });
}

// 旧配置迁移
function migrateOldCCConfig() {
  // 火山引擎：旧 cc_auth_token → 新 cc_provider_volcano_authToken
  if (getSetting('cc_auth_token') && !getSetting('cc_provider_volcano_authToken')) {
    setSetting('cc_provider_volcano_authToken', getSetting('cc_auth_token'));
    setSetting('cc_provider_volcano_baseUrl', getSetting('cc_base_url') || DEFAULT_CC_CONFIG.baseUrl);
    setSetting('cc_provider_volcano_model', getSetting('cc_model') || DEFAULT_CC_CONFIG.model);
    setSetting('cc_provider_volcano_enabled', 'true');
  }
  // OpenRouter：旧 cc_openrouter_api_key → 新 cc_provider_openrouter_apiKey
  if (getSetting('cc_openrouter_api_key') && !getSetting('cc_provider_openrouter_apiKey')) {
    setSetting('cc_provider_openrouter_apiKey', getSetting('cc_openrouter_api_key'));
    setSetting('cc_provider_openrouter_baseUrl', getSetting('cc_openrouter_base_url') || 'https://openrouter.ai/api/v1');
    setSetting('cc_provider_openrouter_defaultModel', getSetting('cc_openrouter_default_model') || '');
    setSetting('cc_provider_openrouter_enabled', 'true');
  }
}

// Claude Code Agent SDK（v2.7 CC 模式）— ESM 模块，需动态 import
let claudeAgentSDK = null;
// 异步加载 SDK（ESM 不能用 require，需动态 import）
async function loadClaudeAgentSDK() {
  if (claudeAgentSDK !== null) return claudeAgentSDK;
  try {
    claudeAgentSDK = await import('@anthropic-ai/claude-agent-sdk');
    console.log('[CC] Claude Agent SDK loaded successfully');
    return claudeAgentSDK;
  } catch (e) {
    console.warn('[CC] Claude Agent SDK not available:', e.message);
    claudeAgentSDK = false; // 标记加载失败，避免重复尝试
    return false;
  }
}
// 启动时预加载
loadClaudeAgentSDK();

// M-Agent 模式默认配置（Anthropic 兼容 API）
const DEFAULT_CC_CONFIG = {
  baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
  authToken: process.env.CC_AUTH_TOKEN || '',
  model: 'auto',
  allowedTools: 'Read,Glob,Grep,WebSearch,Bash,Write,Edit',
  permissionMode: 'default',
  maxTurns: 50,
};

// 剪贴板智能监控系统
const { startClipboardWatcher, stopClipboardWatcher, getScheduler } = require('./clipboard');
const { getClipboardHash } = require('./clipboard/hashUtils');

let mainWindow;
let tray;
let clipboardWatcher;
let lastClipboardText = '';
let isAnalyzing = false; // 防止并发分析
let processedClipboardHashes = new Set();
let processedImageHashes = new Set();  // 剪贴板图片像素级 SHA-256 去重
const MAX_CLIPBOARD_HASHES = 500; // 限制哈希记录数量防止内存膨胀

// 因临时原因（每日限额 / 接口异常）未能分析的剪贴板内容：排队稍后自动重试
let deferredClipboardItems = [];
let deferredClipboardTimer = null;
const DEFERRED_RETRY_MS = 60000;

/** 记录一条延后分析的剪贴板文本（按文本去重），并确保重试定时器在运行 */
function enqueueDeferredClipboard(text, reason) {
  if (!text) return;
  if (!deferredClipboardItems.some(x => x.text === text)) {
    deferredClipboardItems.push({ text, reason });
    console.log(`[Clipboard] ⏱️ 内容已加入延后重试队列 (${deferredClipboardItems.length}条): ${reason}`);
  }
  if (!deferredClipboardTimer) {
    deferredClipboardTimer = setInterval(retryDeferredClipboard, DEFERRED_RETRY_MS);
  }
}

/** 定时重试：恢复额度（如跨天计数清零）后自动分析排队内容 */
async function retryDeferredClipboard() {
  if (!deferredClipboardItems.length) {
    if (deferredClipboardTimer) { clearInterval(deferredClipboardTimer); deferredClipboardTimer = null; }
    return;
  }
  // 额度仍不可用：等待下一轮
  if (!canMakeAICall()) return;
  const item = deferredClipboardItems.shift();
  console.log('[Clipboard] 🔄 重试延后分析的剪贴板内容');
  try { await analyzeClipboardText(item.text); } catch (_) { /* finally 已复位 */ }
}

// 🔧 辅助函数：同时输出到主进程终端和前端 DevTools
function _sendLog(msg) {
  console.log(msg);
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('clipboard-log', msg);
    } catch (_) {}
  }
}

// 数据库层（JSON文件存储）
const { Database } = require('./src/scripts/database');
let db;

// AI 调用审计日志
const AIAuditLogger = require('./auditLogger');
let auditLogger = null;

/**
 * 审计封装的 DeepSeek API 调用
 * 所有 DeepSeek API 调用应使用此函数替代原生 fetch，自动记录审计日志
 * @param {object} params
 * @param {string} params.module - 调用模块名
 * @param {object} params.apiConfig - { baseUrl, apiKey, model }
 * @param {Array} params.messages - OpenAI 格式 messages
 * @param {object} params.fetchOptions - 额外 fetch 参数 (temperature, max_tokens, stream, response_format 等)
 * @param {string} params.traceId - 可选追踪ID
 * @param {AbortSignal} params.signal - 可选 AbortSignal
 * @returns {Promise<{response: Response, auditId: string}>}
 */
async function auditedDeepSeekCall({ module, apiConfig, messages, fetchOptions = {}, traceId, signal }) {
  const startTime = Date.now();
  let auditRecord = {
    module,
    model: apiConfig.model,
    baseUrl: apiConfig.baseUrl,
    apiKey: apiConfig.apiKey || null,
    adpAppKey: null,
    input: {
      systemPromptLen: messages.find(m => m.role === 'system')?.content?.length || 0,
      userPromptLen: messages.filter(m => m.role === 'user').reduce((sum, m) => {
        const len = typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length;
        return sum + len;
      }, 0),
      userPrompt: messages.filter(m => m.role === 'user').map(m => {
        if (typeof m.content === 'string') return m.content;
        return m.content.filter(c => c.type === 'text').map(c => c.text).join(' ');
      }).join('\n'),
    },
    output: { status: null, contentLen: 0, content: '', finishReason: null },
    tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    latencyMs: 0,
    error: null,
    traceId: traceId || null,
  };

  try {
    // 🔧 防御：baseUrl 不能为空，否则 URL 解析失败
    if (!apiConfig.baseUrl) {
      throw new Error('API Base URL 未配置，请在设置中填写 Base URL（如 https://api.deepseek.com）');
    }
    
    const body = {
      model: apiConfig.model,
      messages,
      ...fetchOptions,
    };

    // 🔧 防御：如果调用方没传 signal，自动加 120s 超时
    // 防止 API 无响应时 fetch 永远挂起，导致剪贴板 isAnalyzing 卡死
    // （30s 对思考型模型 + 大 system prompt 不够，剪贴板分析曾因此被误中断）
    let ownAbortController = null;
    let effectiveSignal = signal;
    if (!signal) {
      ownAbortController = new AbortController();
      effectiveSignal = ownAbortController.signal;
      setTimeout(() => {
        ownAbortController.abort();
        console.warn(`[AI] ⚠️ fetch 超时 120s，已自动中断 (module=${module})`);
      }, 120000);
    }

    const response = await fetch(`${apiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiConfig.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: effectiveSignal,
    });

    auditRecord.output.status = response.status;

    // 对于非流式调用，解析响应并记录 token
    if (!fetchOptions.stream && response.ok) {
      // Clone response 以便审计日志可以读取 body
      const clonedResponse = response.clone();
      try {
        const data = await clonedResponse.json();
        const content = data.choices?.[0]?.message?.content || '';
        if (content) {
          auditRecord.output.content = content;
          auditRecord.output.contentLen = content.length;
          auditRecord.output.finishReason = data.choices?.[0]?.finish_reason || null;
          // 将完整内容挂载到 response 对象上，避免后续调用方重复读取 body 导致失败
          response._fullContent = content;
        }
        if (data.usage) {
          auditRecord.tokens = {
            prompt_tokens: data.usage.prompt_tokens || 0,
            completion_tokens: data.usage.completion_tokens || 0,
            total_tokens: data.usage.total_tokens || 0,
          };
        }
      } catch (_) {}
    }

    auditRecord.latencyMs = Date.now() - startTime;

    if (!response.ok) {
      try {
        const errBody = await response.clone().text();
        auditRecord.error = `HTTP ${response.status}: ${errBody.substring(0, 200)}`;
      } catch (_) {
        auditRecord.error = `HTTP ${response.status} ${response.statusText}`;
      }
    }

    return { response, auditId: auditRecord.id };
  } catch (err) {
    auditRecord.error = err.message;
    auditRecord.latencyMs = Date.now() - startTime;
    throw err;
  } finally {
    // 异步记录审计日志，不影响主流程
    if (auditLogger) {
      try { auditLogger.record(auditRecord); } catch (_) {}
    }
  }
}

// i18n
const { I18n } = require('./src/scripts/i18n');

// 自动备份定时器
let autoBackupTimer = null;

// 每周优化器定时器
let weeklyOptimizerTimer = null;

// 默认内置API Key（用户未配置时使用，限制10次/天）
// 打包版不内置 LLM API Key，用户必须登录从云端同步或手动填写
// 开发时通过 .env 的 DEFAULT_API_KEY 配置
const DEFAULT_API_KEY = process.env.DEFAULT_API_KEY || '';
const DEFAULT_BASE_URL = process.env.DEFAULT_BASE_URL || 'https://ark.cn-beijing.volces.com/api/plan/v3';
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || 'deepseek-v4-flash';

// 大用量 LLM 默认配置（高并发场景：剪贴板分析、记忆提取等高频调用）
const DEFAULT_HIGHVOL_BASE_URL = process.env.DEFAULT_HIGHVOL_BASE_URL || 'https://ark.cn-beijing.volces.com/api/plan/v3';
const DEFAULT_HIGHVOL_MODEL = process.env.DEFAULT_HIGHVOL_MODEL || 'deepseek-v4-flash';

// 默认限制（使用内置Key时）
const DEFAULT_DAILY_LIMIT_FOR_BUILTIN_KEY = 100;

// ===== 全局 AI 模式控制 =====
// 'agent' = 所有 AI 调用走 ADP 智能体（已有 ADP 用原逻辑，原 LLM 调用改走通用 ADP AppKey）
// 'llm'   = 所有 AI 调用走本地 LLM（已有 LLM 用原逻辑，原 ADP 调用改走大用量/小用量 LLM）
// 'dsh'   = 所有对话走 DeepSeek Harness 智能体（dsh --profile sdk 子进程）
function getGlobalAIMode() {
  const stored = getSetting('global_ai_mode');
  // 仅保留 DSH：无存储值默认 DSH；旧的 agent/llm/cc 全部迁移为 dsh
  if (!stored) return 'dsh';
  if (stored === 'agent' || stored === 'llm' || stored === 'cc') {
    setSetting('global_ai_mode', 'dsh');
    return 'dsh';
  }
  return stored;
}

function setGlobalAIMode(mode) {
  if (mode === 'agent' || mode === 'llm' || mode === 'cc' || mode === 'dsh') {
    setSetting('global_ai_mode', mode);
    return true;
  }
  return false;
}

// AI调用限制配置
let AI_DAILY_LIMIT = 1000;
const AI_CALLS_KEY = 'taskflow_ai_calls_count';
const AI_CALLS_DATE_KEY = 'taskflow_ai_calls_date';

// ===== 远程配置管理（v2.0 组织配置） =====
let authState = {
  isLoggedIn: false,
  provider: null,  // 'remote' | 'local' | null
  token: null,
  user: null,  // { id, email, name, org_id, org_name, role }
  env: 'beta',  // 'beta' | 'production'
  forceLocalConfig: false  // 已登录但强制使用本地配置
};

let remoteConfig = null;  // 服务器配置（仅内存，不写磁盘，退出登录即清空）
let configPollTimer = null;  // 配置定期同步计时器

// 环境配置（打包后不依赖环境变量，地址直接硬编码）
const DEFAULT_AUTH_SERVERS = {
  beta: {
    name: 'Beta 版本（测试）',
    authUrl: process.env.AUTH_SERVER_URL || 'http://121.5.164.126:3010',
    configUrl: process.env.CONFIG_SERVER_URL || 'http://121.5.164.126:3450',
    toolkitUrl: process.env.TOOLKIT_SERVER_URL || 'http://121.5.164.126:3010',
    loginPath: '/api/auth/login',
    loginField: 'username',
    configPath: '/memora/config',
    validatePath: '/api/auth/me'
  },
  production: {
    name: '正式版本',
    authUrl: process.env.AUTH_SERVER_URL || 'http://121.5.164.126:3010',
    configUrl: process.env.CONFIG_SERVER_URL || 'http://121.5.164.126:3450',
    toolkitUrl: process.env.TOOLKIT_SERVER_URL || 'http://121.5.164.126:3010',
    loginPath: '/api/auth/login',
    loginField: 'username',
    configPath: '/memora/config',
    validatePath: '/api/auth/me'
  }
};

// 深拷贝默认配置作为运行时配置
let AUTH_SERVERS = structuredClone(DEFAULT_AUTH_SERVERS);

// 从持久化存储加载自定义服务器地址
function loadCustomServerUrls() {
  try {
    const custom = getSetting('custom_server_urls');
    if (custom && typeof custom === 'string') {
      const parsed = JSON.parse(custom);
      for (const env of ['beta', 'production']) {
        if (parsed[env]) {
          if (parsed[env].authUrl) {
            AUTH_SERVERS[env].authUrl = parsed[env].authUrl;
            // 同步调整登录路径：ADPToolkit 用 /api/auth/login，config-server 用 /auth/login
            if (parsed[env].authUrl.includes(':3010') || parsed[env].authUrl.includes(':3000')) {
              AUTH_SERVERS[env].loginPath = '/api/auth/login';
              AUTH_SERVERS[env].validatePath = '/api/auth/me';
              AUTH_SERVERS[env].loginField = 'username';
            } else if (parsed[env].authUrl.includes(':3450')) {
              AUTH_SERVERS[env].loginPath = '/auth/login';
              AUTH_SERVERS[env].validatePath = '/auth/validate';
              AUTH_SERVERS[env].loginField = 'email';
            }
          }
          if (parsed[env].configUrl) AUTH_SERVERS[env].configUrl = parsed[env].configUrl;
          if (parsed[env].toolkitUrl) AUTH_SERVERS[env].toolkitUrl = parsed[env].toolkitUrl;
        }
      }
      console.log('[Auth] Loaded custom server URLs:', JSON.stringify(parsed));
    }
  } catch (err) {
    console.error('[Auth] Failed to load custom server URLs:', err.message);
  }
}

// 保存自定义服务器地址到持久化存储
function saveCustomServerUrls(urls) {
  setSetting('custom_server_urls', JSON.stringify(urls));
}

// 验证服务器地址是否可用
async function validateServerUrl(authUrl, configUrl, loginPath) {
  try {
    // 1. 检查 authUrl 可达性（GET 根路径或 health endpoint）
    const healthUrl = authUrl.replace(/\/$/, '');
    const healthRes = await fetch(healthUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(8000)  // 8 秒超时
    });
    // 只要不超时、不 DNS 失败就算可达（某些服务器根路径返回 404 也正常）
    if (healthRes.status === 0) return { valid: false, error: '服务器无响应' };

    // 2. 检查 configUrl 可达性
    if (configUrl && configUrl !== authUrl) {
      const configHealthUrl = configUrl.replace(/\/$/, '');
      const configRes = await fetch(configHealthUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(8000)
      });
      if (configRes.status === 0) return { valid: false, error: '配置服务器无响应' };
    }

    return { valid: true, error: null };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return { valid: false, error: '连接超时（8秒）' };
    }
    if (err.code === 'ENOTFOUND') return { valid: false, error: 'DNS 解析失败，域名不存在' };
    if (err.code === 'ECONNREFUSED') return { valid: false, error: '连接被拒绝，服务器未运行' };
    return { valid: false, error: `网络错误: ${err.message}` };
  }
}

// 获取当前环境的服务器配置
const APP_VERSION = require('./package.json').version;

// 上报登录活动
async function reportLoginActivity(configLoaded = true) {
  if (!authState.isLoggedIn || !authState.token) return;
  const server = getAuthServer();
  try {
    const baseUrl = server.configUrl || server.authUrl;
    await fetch(`${baseUrl}/memora/activity/login`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${authState.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        login_source: 'memora_client',
        config_loaded: configLoaded,
        app_version: APP_VERSION,
        platform: process.platform
      })
    });
    console.log('[Auth] Login activity reported');
  } catch (err) {
    console.error('[Auth] Report login activity failed:', err.message);
  }
}

// 上报登出活动
async function reportLogoutActivity() {
  if (!authState.token) return;
  const server = getAuthServer();
  try {
    const baseUrl = server.configUrl || server.authUrl;
    await fetch(`${baseUrl}/memora/activity/logout`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${authState.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        login_source: 'memora_client',
        app_version: APP_VERSION,
        platform: process.platform
      })
    });
    console.log('[Auth] Logout activity reported');
  } catch (err) {
    console.error('[Auth] Report logout activity failed:', err.message);
  }
}

// 拉取服务端通知
async function fetchServerNotifications() {
  if (!authState.isLoggedIn || !authState.token) return [];
  const server = getAuthServer();
  try {
    const baseUrl = server.configUrl || server.authUrl;
    const res = await fetch(`${baseUrl}/memora/notifications`, {
      headers: { 'Authorization': `Bearer ${authState.token}` }
    });
    if (res.ok) {
      const data = await res.json();
      console.log('[Notifications] Fetched', (data.notifications || []).length, 'notifications,', data.unread_count || 0, 'unread');
      return data.notifications || [];
    }
    console.warn('[Notifications] Fetch failed:', res.status, res.statusText, 'from', baseUrl);
    return [];
  } catch (err) {
    console.error('[Notifications] Fetch error:', err.message, '(baseUrl:', (server.configUrl || server.authUrl), ')');
    return [];
  }
}

// 获取未读通知数
async function fetchUnreadNotificationCount() {
  if (!authState.isLoggedIn || !authState.token) return 0;
  const server = getAuthServer();
  try {
    const baseUrl = server.configUrl || server.authUrl;
    const res = await fetch(`${baseUrl}/memora/notifications/unread-count`, {
      headers: { 'Authorization': `Bearer ${authState.token}` }
    });
    if (res.ok) {
      const data = await res.json();
      return data.unread_count || 0;
    }
    return 0;
  } catch (err) {
    console.error('[Notifications] Unread count error:', err.message);
    return 0;
  }
}

// 标记通知已读
async function markNotificationRead(notificationId) {
  if (!authState.isLoggedIn || !authState.token) return false;
  const server = getAuthServer();
  try {
    const baseUrl = server.configUrl || server.authUrl;
    const res = await fetch(`${baseUrl}/memora/notifications/${notificationId}/read`, {
      method: 'PUT',
      headers: { 'Authorization': `Bearer ${authState.token}` }
    });
    return res.ok;
  } catch (err) {
    console.error('[Notifications] Mark read error:', err.message);
    return false;
  }
}

// 标记所有通知已读
async function markAllNotificationsRead() {
  if (!authState.isLoggedIn || !authState.token) return false;
  const server = getAuthServer();
  try {
    const baseUrl = server.configUrl || server.authUrl;
    const res = await fetch(`${baseUrl}/memora/notifications/read-all`, {
      method: 'PUT',
      headers: { 'Authorization': `Bearer ${authState.token}` }
    });
    return res.ok;
  } catch (err) {
    console.error('[Notifications] Mark all read error:', err.message);
    return false;
  }
}

function getAuthServer() {
  return AUTH_SERVERS[authState.env || 'beta'];
}

// 获取认证专用的 URL（send-code/register 等认证接口始终走 ADPToolkit）
// 只有 ADPToolkit 有完整认证接口（send-code/register/login 等），
// AnyDev 等资源服务器不具备认证能力
function getAuthUrlForAuth() {
  const server = getAuthServer();
  // 如果 authUrl 指向非 ADPToolkit 服务器（如 AnyDev），fallback 到默认 ADPToolkit 地址
  if (server.authUrl.includes(':3010') || server.authUrl.includes(':3450')) {
    return server.authUrl;
  }
  // 自定义地址（如 AnyDev :3000）不提供认证接口，回退到 ADPToolkit
  console.log('[Auth] authUrl is not ADPToolkit, falling back to default:', DEFAULT_AUTH_SERVERS[authState.env || 'beta'].authUrl);
  return DEFAULT_AUTH_SERVERS[authState.env || 'beta'].authUrl;
}

// 记忆系统
const { MemoryStore, MEMORY_TYPES, MEMORY_CATEGORIES, BUSINESS_CATEGORIES, BUSINESS_KEYWORDS } = require('./src/scripts/memory');
let memoryStore;

// 记事本系统
const { Notebook } = require('./src/scripts/notebook');
let notebook;

// 知识萃取系统
let knowledgeStore;
let graphDb;

// Prompt 引擎
const PromptEngine = require('./src/scripts/promptEngine');
const promptEngine = new PromptEngine();

// 打包后 prompts 需要可写，使用 userData 目录
const PROMPT_DIR = path.join(app.getPath('userData'), 'prompts');

// 初始化 prompts 目录：首次运行时从内置 prompts 复制到 userData
function initPrompts() {
  if (!fs.existsSync(PROMPT_DIR)) {
    fs.mkdirSync(PROMPT_DIR, { recursive: true });
    console.log('[Prompts] Created prompt directory:', PROMPT_DIR);
  }
  // 从内置 prompts 复制默认文件（不覆盖已有文件）
  const builtinDir = path.join(__dirname, 'prompts');
  if (fs.existsSync(builtinDir)) {
    const files = fs.readdirSync(builtinDir);
    for (const file of files) {
      const src = path.join(builtinDir, file);
      const dest = path.join(PROMPT_DIR, file);
      if (!fs.existsSync(dest) && fs.statSync(src).isFile()) {
        fs.copyFileSync(src, dest);
        console.log('[Prompts] Copied default:', file);
      }
    }
    // 复制子目录（如 backups, candidates）
    for (const subdir of ['backups', 'candidates']) {
      const srcSub = path.join(builtinDir, subdir);
      const destSub = path.join(PROMPT_DIR, subdir);
      if (fs.existsSync(srcSub) && !fs.existsSync(destSub)) {
        fs.mkdirSync(destSub, { recursive: true });
        const subFiles = fs.readdirSync(srcSub);
        for (const f of subFiles) {
          const sf = path.join(srcSub, f);
          const df = path.join(destSub, f);
          if (fs.statSync(sf).isFile() && !fs.existsSync(df)) {
            fs.copyFileSync(sf, df);
          }
        }
        console.log('[Prompts] Copied subdir:', subdir);
      }
    }
  }
}

// 获取 scripts 目录的正确路径（打包后需要从 asar.unpacked 读取）
function getScriptPath(relativePath) {
  if (app.isPackaged) {
    const unpackedPath = path.join(process.resourcesPath, 'app.asar.unpacked', relativePath);
    if (fs.existsSync(unpackedPath)) return unpackedPath;
  }
  return path.join(__dirname, relativePath);
}

// 获取资源文件路径（图标等，打包后需要从 asar.unpacked 读取）
function getResourcePath(relativePath) {
  if (app.isPackaged) {
    const unpackedPath = path.join(process.resourcesPath, 'app.asar.unpacked', relativePath);
    if (fs.existsSync(unpackedPath)) return unpackedPath;
  }
  return path.join(__dirname, relativePath);
}

// 初始化 memory/notebook 数据目录（打包后从 ASAR 内迁移已有数据到 userData）
function initDataDirectories() {
  if (!app.isPackaged) return; // 开发模式不需要迁移
  
  const userData = app.getPath('userData');
  
  // 初始化 memory 目录（创建空数据文件，不复制 ASAR 内的开发数据）
  const memoryDest = path.join(userData, 'memory');
  if (!fs.existsSync(memoryDest)) {
    try {
      fs.mkdirSync(memoryDest, { recursive: true });
      // 写入空的记忆数据
      if (!fs.existsSync(path.join(memoryDest, 'memories.json'))) {
        fs.writeFileSync(path.join(memoryDest, 'memories.json'), '[]', 'utf8');
      }
      if (!fs.existsSync(path.join(memoryDest, 'entity-graph.json'))) {
        fs.writeFileSync(path.join(memoryDest, 'entity-graph.json'), '{}', 'utf8');
      }
      console.log('[Data] Initialized empty memory directory');
    } catch (e) { console.error('[Data] Failed to init memory:', e); }
  }
  
  // 初始化 notebook 目录（创建空数据文件）
  const notebookDest = path.join(userData, 'notebook');
  if (!fs.existsSync(notebookDest)) {
    try {
      fs.mkdirSync(notebookDest, { recursive: true });
      if (!fs.existsSync(path.join(notebookDest, 'notes.json'))) {
        fs.writeFileSync(path.join(notebookDest, 'notes.json'), '[]', 'utf8');
      }
      if (!fs.existsSync(path.join(notebookDest, 'categories.json'))) {
        fs.writeFileSync(path.join(notebookDest, 'categories.json'), '[]', 'utf8');
      }
      console.log('[Data] Initialized empty notebook directory');
    } catch (e) { console.error('[Data] Failed to init notebook:', e); }
  }
}

// === FeedbackLogger 反馈闭环系统 ===
class FeedbackLogger {
  constructor() {
    const dir = path.join(app.getPath('userData'), 'feedback');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.tracesFile = path.join(dir, 'ai_traces.jsonl');
    this.feedbackFile = path.join(dir, 'feedback_log.jsonl');
    this.tracesCache = new Map();
    this.tracesCacheLimit = 200;
  }

  newTraceId() {
    return `tr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  }

  recordTrace(trace) {
    try {
      const line = JSON.stringify(trace) + '\n';
      fs.appendFileSync(this.tracesFile, line, 'utf8');
      this.tracesCache.set(trace.trace_id, trace);
      if (this.tracesCache.size > this.tracesCacheLimit) {
        const firstKey = this.tracesCache.keys().next().value;
        this.tracesCache.delete(firstKey);
      }
    } catch (e) { console.error('[FeedbackLogger] recordTrace error:', e); }
  }

  getTrace(traceId) {
    if (this.tracesCache.has(traceId)) return this.tracesCache.get(traceId);
    try {
      if (!fs.existsSync(this.tracesFile)) return null;
      const lines = fs.readFileSync(this.tracesFile, 'utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]) continue;
        try {
          const obj = JSON.parse(lines[i]);
          if (obj.trace_id === traceId) return obj;
        } catch {}
      }
    } catch (e) { console.error('[FeedbackLogger] getTrace error:', e); }
    return null;
  }

  recordFeedback(feedback) {
    try {
      feedback.fb_id = feedback.fb_id ||
        `fb_${new Date().toISOString().replace(/[:T.-]/g, '').slice(0, 14)}_${crypto.randomBytes(2).toString('hex')}`;
      feedback.ts = feedback.ts || new Date().toISOString();

      if (feedback.trace_id) {
        const trace = this.getTrace(feedback.trace_id);
        if (trace) {
          feedback.module = feedback.module || trace.module;
          feedback.ai_output = feedback.ai_output || trace.output;
          feedback.context = feedback.context || {};
          feedback.context.source_input = feedback.context.source_input || trace.input?.text;
          feedback.context.elapsed_since_ai_ms =
            new Date(feedback.ts) - new Date(trace.ts);
        }
      }

      if (feedback.action === 'edit' && feedback.ai_output && feedback.user_final) {
        feedback.diff = this._computeDiff(feedback.ai_output, feedback.user_final);
      }

      fs.appendFileSync(this.feedbackFile, JSON.stringify(feedback) + '\n', 'utf8');
      return feedback.fb_id;
    } catch (e) { console.error('[FeedbackLogger] recordFeedback error:', e); return null; }
  }

  queryFeedback(options = {}) {
    const { module, action, since, limit = 100 } = options;
    try {
      if (!fs.existsSync(this.feedbackFile)) return [];
      const lines = fs.readFileSync(this.feedbackFile, 'utf8').split('\n');
      const result = [];
      for (let i = lines.length - 1; i >= 0 && result.length < limit; i--) {
        if (!lines[i]) continue;
        try {
          const obj = JSON.parse(lines[i]);
          if (module && obj.module !== module) continue;
          if (action && obj.action !== action) continue;
          if (since && new Date(obj.ts) < new Date(since)) continue;
          result.push(obj);
        } catch {}
      }
      return result;
    } catch (e) { return []; }
  }

  getRecentBadCases(module, limit = 30) {
    return this.queryFeedback({ module, action: 'reject', limit })
      .concat(this.queryFeedback({ module, action: 'edit', limit }))
      .sort((a, b) => new Date(b.ts) - new Date(a.ts))
      .slice(0, limit);
  }

  _computeDiff(before, after) {
    const diff = {};
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const k of keys) {
      if (JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k])) {
        diff[k] = { from: before?.[k], to: after?.[k] };
      }
    }
    return diff;
  }
}

let feedbackLogger;

// v3.1: 向量数据库服务
let embeddingService;
let vectorIndex;
let vectorQueue;
let unifiedContextLayer;
let memoryActivation;

// === 用户画像 ===
function getDefaultProfile() {
  return {
    user: { name: '', english_name: '', role: '', industries: [] },
    frequent_persons: [],
    active_projects: [],
    preferences: {
      priority_signals: ['紧急', 'ASAP', '立即', '今天', '务必'],
      low_priority_signals: ['FYI', '有空', '可选', '参考', '随意']
    },
    work_patterns: { peak_hours: ['09:00-12:00', '14:00-17:00'], task_completion_rate: 0.7 },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

// 默认的记忆提取Prompt
const DEFAULT_MEMORY_EXTRACTION_PROMPT = `你是一个个人上下文记忆系统AI。
你的任务：从用户复制的文本中提取关键信息，生成结构化的记忆摘要。

记忆分层原则：
1. 瞬时记忆（5分钟~1小时）：当前工作上下文，如正在调试、正在研究
2. 短期记忆（1天~7天）：近期关注的内容、项目、人物
3. 长期记忆（数月）：长期目标、重要人物关系、核心兴趣

需要提取的信息类型：
1. **记忆类型**（memory_type）：
   - "instant"：瞬时记忆（当前工作上下文）
   - "short"：短期记忆（近期关注）
   - "long"：长期记忆（重要信息）

2. **内容分类**（category）：
   - "task"：待办事项
   - "interest"：兴趣关注
   - "person"：人物关系
   - "project"：项目信息
   - "goal"：长期目标
   - "knowledge"：知识要点
   - "action"：行动记录

3. **关键信息**（key_info）：
   - 摘要（不超过50字）
   - 人物（提到的人名、角色）
   - 主题（讨论的核心话题）
   - 关键观点（重要结论、见解、决策）
   - 情感倾向（positive/neutral/negative）
   - 重要性（high/medium/low）

4. **实体信息**（entities）：
   - 人名、公司名、产品名、技术栈等

输出格式（JSON）：
{
  "memory_type": "short",
  "category": "interest",
  "summary": "简短摘要（不超过50字）",
  "persons": ["人物1", "人物2"],
  "topics": ["主题1", "主题2"],
  "key_points": ["观点1", "观点2"],
  "sentiment": "positive",
  "importance": "medium",
  "entities": [
    {"name": "实体名", "type": "person/company/product/tech"}
  ]
}

示例：
输入：昨天我跟四部白酒赛道的销售leader讨论了产品差异
输出：
{
  "memory_type": "short",
  "category": "person",
  "summary": "与白酒赛道销售leader讨论产品差异",
  "persons": ["四部白酒赛道销售leader"],
  "topics": ["产品差异", "销售"],
  "key_points": ["讨论产品差异", "白酒赛道"],
  "sentiment": "neutral",
  "importance": "medium",
  "entities": [
    {"name": "四部白酒赛道销售leader", "type": "person"},
    {"name": "白酒赛道", "type": "industry"}
  ]
}

注意：
- 只输出JSON格式
- 不要添加额外解释
- 如果没有相关信息，对应字段为空数组或null
- summary必须简洁，不超过50字`;

// 获取当前API配置
function getAPIConfig() {
  // v2.0: 登录状态优先使用服务器配置（除非用户强制使用本地配置）
  if (authState.isLoggedIn && remoteConfig?.api && !authState.forceLocalConfig) {
    // 🔧 校验云端配置完整性：base_url + api_key + model 三者必须有值
    const rApiKey = remoteConfig.api.api_key;
    const rBaseUrl = remoteConfig.api.base_url;
    const rModel = remoteConfig.api.model;
    if (rApiKey && rBaseUrl && rModel) {
      return {
        apiKey: rApiKey,
        baseUrl: rBaseUrl,
        model: rModel,
        dailyLimit: remoteConfig.api.daily_limit || 500,
        isCustomKey: false  // 组织Key
      };
    }
    // 云端配置不完整，回退到本地配置
    console.warn('[AI] 云端 API 配置不完整（缺少 base_url/api_key/model），回退到本地配置');
  }
  
  const userApiKey = getSetting('api_key');
  const userBaseUrl = getSetting('api_base_url');
  const userModel = getSetting('api_model');
  const userDailyLimit = parseInt(getSetting('api_daily_limit'));
  
  // 🔧 关键校验：自定义 base_url 必须配对对应的 API Key
  // 如果用户设了 base_url 但没设 api_key，不能回退到 DEFAULT_API_KEY
  // 否则用内置的 key 请求其他平台接口会鉴权失败
  if (userBaseUrl && !userApiKey) {
    console.warn('[AI] api_base_url 已设置但无配对 API Key，回退到默认配置');
    return {
      apiKey: DEFAULT_API_KEY,
      baseUrl: DEFAULT_BASE_URL,
      model: DEFAULT_MODEL,
      dailyLimit: DEFAULT_API_KEY ? DEFAULT_DAILY_LIMIT_FOR_BUILTIN_KEY : 0,
      isCustomKey: false
    };
  }
  
  const effectiveApiKey = userApiKey || DEFAULT_API_KEY;
  return {
    apiKey: effectiveApiKey,
    baseUrl: userBaseUrl || DEFAULT_BASE_URL,
    model: userModel || DEFAULT_MODEL,
    dailyLimit: userDailyLimit || (userApiKey ? 1000 : (DEFAULT_API_KEY ? DEFAULT_DAILY_LIMIT_FOR_BUILTIN_KEY : 0)),
    isCustomKey: !!userApiKey
  };
}

// 获取大用量 LLM 配置（高频调用场景：剪贴板分析、记忆提取等）
// 兼容所有 OpenAI 接口格式的大模型，需确保 Base URL + API Key + Model 三者配对
function getHighVolLLMConfig() {
  // 优先云端配置
  if (authState.isLoggedIn && remoteConfig?.api && !authState.forceLocalConfig) {
    const hvBaseUrl = remoteConfig.api.highvol_base_url;
    const hvApiKey = remoteConfig.api.highvol_api_key || remoteConfig.api.api_key;
    if (hvBaseUrl && hvApiKey) {
      return {
        apiKey: hvApiKey,
        baseUrl: hvBaseUrl,
        model: remoteConfig.api.highvol_model || DEFAULT_HIGHVOL_MODEL,
        dailyLimit: remoteConfig.api.daily_limit || 500,
        isCustomKey: false
      };
    }
    // 云端未配置大用量，回退到通用 LLM 配置（含完整性校验）
    return getAPIConfig();
  }
  
  const userApiKey = getSetting('highvol_api_key');
  const userBaseUrl = getSetting('highvol_base_url');
  const userModel = getSetting('highvol_model');
  
  if (userBaseUrl) {
    // 🔧 关键校验：Base URL + API Key + Model 必须三者配对
    // 不能用 api_key（可能是另一个平台）去请求 highvol_base_url
    if (!userApiKey) {
      console.warn('[AI] highvol_base_url 已设置但无配对 highvol_api_key，回退到通用配置');
      return getAPIConfig();
    }
    return {
      apiKey: userApiKey,
      baseUrl: userBaseUrl,
      model: userModel || DEFAULT_HIGHVOL_MODEL,
      dailyLimit: parseInt(getSetting('api_daily_limit')) || 1000,
      isCustomKey: true
    };
  }
  
  // 未配置大用量 LLM，回退到通用 LLM 配置
  return getAPIConfig();
}

// ===== 统一 AI 调用路由（v2.3 全局模式控制） =====
// 根据全局模式 (agent/llm) 和调用类别自动路由到 ADP 或 LLM
// - module: 调用模块名（用于审计）
// - category: 'highvol'(大用量) | 'lowvol'(小用量) — 仅 llm 模式下区分模型选择
// - messages: OpenAI 格式消息数组
// - fetchOptions: fetch 参数
// - adpAppKey: agent 模式下使用的 ADP AppKey（可选，默认通用 AppKey）
// - signal: AbortSignal
// - traceId: 追踪 ID
// - structured: false 表示对话类场景（可走 ADP 智能体），true 表示需要结构化 JSON 返回（必须走 LLM）
async function callAI({ module, category = 'lowvol', messages, fetchOptions = {}, adpAppKey, signal, traceId, structured = true }) {
  const mode = getGlobalAIMode();
  
  if (mode === 'agent' && !structured) {
    // Agent 模式 + 对话类场景：走 ADP 智能体
    const result = await callADPForLLM({ module, messages, adpAppKey, traceId });
    if (!result.response) {
      // ADP 失败时构造错误 response 供调用方兼容
      result.response = { ok: false, status: 500, async json() { return {}; }, async text() { return result.error || 'ADP调用失败'; } };
    }
    return result;
  } else {
    // LLM 模式 或 Agent 模式下需要结构化 JSON 返回 或 对话类但 LLM 模式：走本地 LLM
    const apiConfig = category === 'highvol' ? getHighVolLLMConfig() : getAPIConfig();
    return await auditedDeepSeekCall({ module, apiConfig, messages, fetchOptions, traceId, signal });
  }
}

// ADP 通用调用（非流式，用于替代原 LLM 调用场景）
// 将 OpenAI messages 格式转为 ADP 单轮对话
async function callADPForLLM({ module, messages, adpAppKey, traceId }) {
  const adpConfig = await getADPConfigInternal();
  const appKey = adpAppKey || adpConfig.appKey;
  const url = adpConfig.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
  
  // 从 messages 提取 system prompt 和 user content
  let systemRole = '';
  let userContent = '';
  for (const msg of messages) {
    if (msg.role === 'system') {
      systemRole += (systemRole ? '\n' : '') + (typeof msg.content === 'string' ? msg.content : '');
    } else if (msg.role === 'user') {
      userContent += (userContent ? '\n' : '') + (typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content));
    } else if (msg.role === 'assistant' && msg.content) {
      userContent += `\n[助手之前的回复]: ${typeof msg.content === 'string' ? msg.content : ''}`;
    }
  }

  const convId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

  const body = {
    AppKey: appKey,
    ConversationId: convId,
    VisitorId: 'memora_user',
    Contents: [{ Type: 'text', Text: userContent }],
    RequestId: requestId,
    Incremental: false,
    Stream: 'enable',
    ...(systemRole ? { SystemRole: systemRole } : {}),
  };

  const startTime = Date.now();
  const auditRecord = {
    module: `adp_${module}`,
    model: `adp_v2`,
    baseUrl: url,
    apiKey: null,
    adpAppKey: appKey ? `${appKey.substring(0, 8)}...` : null,
    input: { systemPromptLen: systemRole.length, userPromptLen: userContent.length, userPrompt: userContent.substring(0, 200) },
    output: { status: null, contentLen: 0, content: '', finishReason: null },
    tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    latencyMs: 0,
    error: null,
    traceId: traceId || null,
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    auditRecord.output.status = response.status;

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      auditRecord.error = `ADP HTTP ${response.status}: ${errText.substring(0, 200)}`;
      auditRecord.latencyMs = Date.now() - startTime;
      if (auditLogger) try { auditLogger.record(auditRecord); } catch (_) {}
      return { response: null, auditId: auditRecord.id, error: auditRecord.error };
    }

    // 读取 SSE 流，收集完整回复
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    let thinkingContent = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') continue;
        try {
          const evt = JSON.parse(dataStr);
          // V2 事件类型
          if (evt.event === 'text.delta' && evt.data?.content) {
            fullContent += evt.data.content;
          } else if (evt.event === 'thought' && evt.data?.content) {
            thinkingContent += evt.data.content;
          } else if (evt.event === 'error') {
            auditRecord.error = `ADP Error: ${evt.data?.message || JSON.stringify(evt.data)}`;
          } else if (evt.event === 'token_stat' && evt.data) {
            auditRecord.tokens.prompt_tokens = evt.data.input_tokens || 0;
            auditRecord.tokens.completion_tokens = evt.data.output_tokens || 0;
            auditRecord.tokens.total_tokens = auditRecord.tokens.prompt_tokens + auditRecord.tokens.completion_tokens;
          }
        } catch (e) { /* 忽略非JSON行 */ }
      }
    }

    auditRecord.output.contentLen = fullContent.length;
    auditRecord.output.content = fullContent.substring(0, 500);
    auditRecord.output.finishReason = 'stop';
    auditRecord.latencyMs = Date.now() - startTime;
    if (auditLogger) try { auditLogger.record(auditRecord); } catch (_) {}
    incrementAICallCount(); // ADP 调用也计数

    // 返回与 auditedDeepSeekCall 兼容的结构
    // 构造一个 fake response 对象，让调用方可以直接读取完整文本
    const fakeResponse = {
      ok: true,
      status: 200,
      body: null, // 非流式，body 为 null
      _fullContent: fullContent,
      _thinkingContent: thinkingContent,
      async json() { return { choices: [{ message: { content: fullContent }, finish_reason: 'stop' }] }; },
      async text() { return fullContent; },
    };

    return { response: fakeResponse, auditId: auditRecord.id, fullContent, thinkingContent };
  } catch (err) {
    auditRecord.error = err.message;
    auditRecord.latencyMs = Date.now() - startTime;
    if (auditLogger) try { auditLogger.record(auditRecord); } catch (_) {}
    return { response: null, auditId: auditRecord.id, error: err.message };
  }
}

// 内部获取 ADP 配置（避免 IPC）
async function getADPConfigInternal() {
  if (authState.isLoggedIn && remoteConfig?.adp && !authState.forceLocalConfig) {
    return {
      appKey: remoteConfig.adp.app_key || DEFAULT_ADP_APP_KEY,
      url: remoteConfig.adp.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat',
      knowledgeAppKey: remoteConfig.adp.knowledge_app_key || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
      searchAppKey: remoteConfig.adp.search_app_key || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
      clusteringAppKey: remoteConfig.adp.clustering_app_key || DEFAULT_ADP_CLUSTERING_APP_KEY,
      graphAppKey: remoteConfig.adp.graph_app_key || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
      activationAppKey: remoteConfig.adp.activation_app_key || DEFAULT_ADP_ACTIVATION_APP_KEY,
      evolutionAppKey: remoteConfig.adp.evolution_app_key || DEFAULT_ADP_EVOLUTION_APP_KEY,
      conflictAppKey: remoteConfig.adp.conflict_app_key || DEFAULT_ADP_CONFLICT_APP_KEY,
    };
  }
  return {
    appKey: getSetting('adp_app_key') || DEFAULT_ADP_APP_KEY,
    url: getSetting('adp_url') || 'https://wss.lke.cloud.tencent.com/adp/v2/chat',
    knowledgeAppKey: getSetting('adp_knowledge_app_key') || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
    searchAppKey: getSetting('adp_search_app_key') || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
    clusteringAppKey: getSetting('adp_clustering_app_key') || DEFAULT_ADP_CLUSTERING_APP_KEY,
    graphAppKey: getSetting('adp_graph_app_key') || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
    activationAppKey: getSetting('adp_activation_app_key') || DEFAULT_ADP_ACTIVATION_APP_KEY,
    evolutionAppKey: getSetting('adp_evolution_app_key') || DEFAULT_ADP_EVOLUTION_APP_KEY,
    conflictAppKey: getSetting('adp_conflict_app_key') || DEFAULT_ADP_CONFLICT_APP_KEY,
  };
}

// 默认的AI分析Prompt
const DEFAULT_AI_PROMPT = `你是一个任务识别AI。
你的目标：从用户复制到剪切板的文本中，判断用户是否是在表达一个"未来需要执行的事项"。

识别为任务的强信号（命中任一即优先判定为任务）：
- @提及 + 行动要求（如"@XX 你收集一下"、"@XX 安排"）
- 编号列表 + 行动描述（如"1）报价审批流程太重... 2）标前评审..."）

满足以下条件也识别为任务：
1. 存在明确或隐含行动（如：发送、完成、回复、处理、联系、收集、反馈、整理、梳理、简化、评审、确认、跟进等）
2. 存在未来时间或隐含待办（需要、记得、看看怎么、想想怎么等）
3. 用户可能希望被提醒

间接待办也必须识别：
- "我们需要整理一下" → 是待办
- "大家有问题反馈到XX这里" → 是待办
- "看看怎么简化" → 是待办
- "找大家收集一下" → 是待办

不要把以下内容识别成任务：
- 普通聊天
- 文章段落
- 感慨评论
- 新闻资讯
- 代码片段
- URL链接

请输出JSON。格式如下：
{
  "is_task": true,
  "confidence": 0.92,
  "title": "明天下午给客户发报价",
  "description": "用户需要给客户发送报价单",
  "time": {
      "raw": "明天下午",
      "normalized": "2026-05-29 15:00:00",
      "is_all_day": false
  },
  "priority": "medium",
  "tags": ["工作","客户"],
  "is_valid_info": true,
  "reason": "包含明确行动和时间"
}

如果不是任务：
{
  "is_task": false,
  "confidence": 0.95,
  "is_valid_info": false,
  "reason": "只是普通聊天"
}

规则：
- title要简短，不超过20字
- 不要虚构时间
- 时间不明确时normalized为null
- ⚠️ 时间语义必须与原文一致："上午"→8-11点，"下午"→13-17点，"晚上"→19-22点，"中午"→12点。严禁将"上午"解析为下午时间
- ⚠️ 相对时间推断：无明确日期前缀的"上午/下午/晚上"默认指向当天（除非当前已过该时段）。"今晚/今早"强制当天，"明晚/明早"强制明天
- 当前时间：${new Date().toLocaleString('zh-CN')}
- confidence必须0~1之间
- 只输出JSON，不要有其他内容
- @提及 + 行动要求 → is_task=true, confidence >= 0.9
- 编号列表 + 行动描述 → is_task=true, confidence >= 0.85

示例1（输入）：明天上午组织新人培训
示例1（输出）：{"is_task":true,"confidence":0.95,"title":"组织新人培训","description":"明天上午组织新人培训","time":{"raw":"明天上午","normalized":null,"is_all_day":false},"priority":"medium","tags":["工作"],"is_valid_info":true,"reason":"存在明确行动和时间"}

示例2（输入）：明天下午三点提醒我给客户发合同
示例2（输出）：{"is_task":true,"confidence":0.98,"title":"给客户发合同","description":"提醒用户给客户发送合同","time":{"raw":"明天下午三点","normalized":null,"is_all_day":false},"priority":"high","tags":["工作"],"is_valid_info":true,"reason":"存在明确行动与具体时间"}

示例3（输入）：下周找房东续租
示例3（输出）：{"is_task":true,"confidence":0.91,"title":"联系房东续租","description":"用户需要处理续租事项","time":{"raw":"下周","normalized":null,"is_all_day":false},"priority":"medium","tags":["生活"],"is_valid_info":true,"reason":"存在未来待办事项"}

示例4（输入）：特朗普访问中国可能利好稀土板块
示例4（输出）：{"is_task":false,"confidence":0.96,"is_valid_info":false,"reason":"新闻观点，不是用户待办"}

示例5（输入）：周五之前把PPT做完
示例5（输出）：{"is_task":true,"confidence":0.97,"title":"完成PPT","description":"用户需要在周五前完成PPT","time":{"raw":"周五之前","normalized":null,"is_all_day":false},"priority":"high","tags":["工作"],"is_valid_info":true,"reason":"明确待办和截止时间"}

示例6（输入）：另外昨天跟强总反馈了流程问题，我们需要整理一下，@Dean 你找大家收集一下流程上的问题，我们看看怎么简化。比如 1）报价审批流程太重，每个价格都要审批 2）标前评审流程重，标品也要评审 3）进入中标后的项目，架构师还要花很多精力跟进
示例6（输出）：{"is_task":true,"confidence":0.95,"title":"收集整理流程问题并简化","description":"@Dean找大家收集流程问题，看看怎么简化：1）报价审批流程太重 2）标前评审流程重 3）架构师跟进精力大","time":{"raw":null,"normalized":null,"is_all_day":false},"priority":"high","tags":["工作","流程"],"is_valid_info":true,"reason":"@提及+行动要求+编号列表，强待办信号"}

示例7（输入）：下午有2份PPT：1、我们专场：ADP 4.0升级+demo+跨行业案例 2、katy行业专场：ADP 4.0升级+demo+零售+四部案例
示例7（输出）：{"is_task":true,"confidence":0.95,"title":"准备2份PPT材料","description":"下午需要准备两份PPT：我们专场和katy行业专场","time":{"raw":"下午","normalized":null,"is_all_day":false},"priority":"high","tags":["工作","PPT"],"is_valid_info":true,"reason":"包含明确待办事项"}`;

// 获取当前使用的Prompt（优先读取 .md 模板文件，回退到设置或默认）
function getCurrentAIPrompt() {
  // 优先读取模板文件
  const templatePath = path.join(PROMPT_DIR, 'task_recognition_v2.0.md');
  if (fs.existsSync(templatePath)) {
    try {
      let content = fs.readFileSync(templatePath, 'utf8');
      // 移除模板变量标记，替换为实际值（剪贴板分析场景没有完整上下文）
      const profile = loadProfile();
      content = content.replace(/\{\{user_profile\.name\}\}/g, profile.user?.name || '用户')
                       .replace(/\{\{user_profile\.english_name\}\}/g, profile.user?.english_name || '')
                       .replace(/\{\{user_profile\.role\}\}/g, profile.user?.role || '')
                       .replace(/\{\{current_time\}\}/g, new Date().toLocaleString('zh-CN'))
                       .replace(/\{\{#each user_profile\.industries\}\}\{\{this\}\}\{\{#unless @last\}\}、\{\{\/unless\}\}\{\{\/each\}\}/g, (profile.user?.industries || []).join('、'));
      return content;
    } catch (e) {
      console.error('[Prompt] Failed to read task_recognition_v2.0.md:', e);
    }
  }
  // 回退到设置或默认
  if (db) {
    const settings = db.getSettings();
    return settings.ai_prompt || DEFAULT_AI_PROMPT;
  }
  return getSetting('ai_prompt') || DEFAULT_AI_PROMPT;
}

// 获取当前使用的记忆提取Prompt（优先读取 .md 模板文件，回退到设置或默认）
function getCurrentMemoryPrompt() {
  const templatePath = path.join(PROMPT_DIR, 'memory_extraction_v2.0.md');
  if (fs.existsSync(templatePath)) {
    try {
      let content = fs.readFileSync(templatePath, 'utf8');
      const profile = loadProfile();
      content = content.replace(/\{\{user_profile\.name\}\}/g, profile.user?.name || '用户')
                       .replace(/\{\{user_profile\.english_name\}\}/g, profile.user?.english_name || '')
                       .replace(/\{\{user_profile\.role\}\}/g, profile.user?.role || '')
                       .replace(/\{\{current_time\}\}/g, new Date().toLocaleString('zh-CN'))
                       .replace(/\{\{#each user_profile\.industries\}\}\{\{this\}\}\{\{#unless @last\}\}、\{\{\/unless\}\}\{\{\/each\}\}/g, (profile.user?.industries || []).join('、'));
      return content;
    } catch (e) {
      console.error('[Prompt] Failed to read memory_extraction_v2.0.md:', e);
    }
  }
  if (db) {
    const settings = db.getSettings();
    return settings.memory_prompt || DEFAULT_MEMORY_EXTRACTION_PROMPT;
  }
  return getSetting('memory_prompt') || DEFAULT_MEMORY_EXTRACTION_PROMPT;
}

// 智能过滤配置
const FILTER_CONFIG = {
  maxLength: 1000, // 最大字数限制（放宽，让 AI 判定是否有效信息）
  confidenceThreshold: 0.9, // 自动弹出建议的置信度阈值
  lowConfidenceThreshold: 0.7, // 静默候选的置信度阈值
  
  // 纯代码/纯技术格式黑名单（只过滤明显不是人类自然语言的内容，其余全交给AI判断）
  blacklistPatterns: [
    /^[a-z][a-z0-9+.-]*:\/\/\S+$/i, // 纯链接（http/https/file/ftp 等任意 scheme）
    /^(?:~|\/|[A-Za-z]:[\\/])\S*$/, // 纯本地文件路径（/Users/...、~/...、C:\...）
    /^SELECT\s+/i, // SQL查询
    /^{[\s\S]*}$/, // JSON对象
    /^function\s+/i, // 函数定义
    /^const\s+/i, // 常量定义
    /^let\s+/i, // 变量定义
    /^var\s+/i, // 变量定义
    /^import\s+/i, // 导入语句
    /^export\s+/i, // 导出语句
    /^def\s+/i, // Python函数
    /^class\s+/i, // 类定义
    /^```/, // 代码块
    /^0x[0-9a-fA-F]+$/ // 十六进制
  ]
};

// 预分类器：轻量规则判断是否需要调用AI
function preClassify(text) {
  // 1. 空内容检查
  if (!text || text.trim().length === 0) {
    return { shouldAnalyze: false, reason: '空内容' };
  }

  const trimmed = text.trim();

  // 2. 长度检查（合并后的文本允许更长，由缓冲器的 maxTotalLength 控制）
  const effectiveMaxLength = text.startsWith('[以下是从剪贴板分') ? 3000 : FILTER_CONFIG.maxLength;
  if (text.length > effectiveMaxLength) {
    return { shouldAnalyze: false, reason: `内容过长（${text.length}字 > ${effectiveMaxLength}字）` };
  }

  // 2.5 短文本过滤：太短的内容没有足够信息量，直接拒绝
  // 含 @提及 或 编号列表 的短文本可能是有效任务信号，放行到 3
  const hasAtMentionShort = /@\S+/.test(trimmed);
  const hasNumberedListShort = /\d+[）\).]\s*/.test(trimmed);
  if (trimmed.length < 6 && !hasAtMentionShort && !hasNumberedListShort) {
    return { shouldAnalyze: false, reason: `内容过短（${trimmed.length}字 < 6字）` };
  }

  // 2.6 短文本类型过滤：单字、纯数字、纯人名、纯词组
  if (trimmed.length <= 20) {
    // 纯数字（如 893157353）
    if (/^\d+$/.test(trimmed)) {
      return { shouldAnalyze: false, reason: '纯数字' };
    }
    // 单字（如 翚）
    if (trimmed.length === 1) {
      return { shouldAnalyze: false, reason: '单字' };
    }
    // 纯英文单词/短语无上下文（如 Forward Deployed Engineer）
    // 仅当不含中文且 ≤20 字时过滤（纯英文短语通常没有足够的中文上下文来判断意图）
    if (!/[\u4e00-\u9fa5]/.test(trimmed) && trimmed.length <= 30 && !hasAtMentionShort) {
      // 但保留含问号的英文
      if (!/[?？]/.test(trimmed)) {
        return { shouldAnalyze: false, reason: '纯英文短文本无上下文' };
      }
    }
    // 纯词组（2-6个汉字，无标点无动词，如"私有化""客户反馈""报价单"）
    // 检测：全是汉字且 ≤6字 且无标点
    if (/^[\u4e00-\u9fa5]{1,6}$/.test(trimmed)) {
      return { shouldAnalyze: false, reason: '纯词组（无上下文）' };
    }
    // 纯人名（2-4个汉字 + 可能带姓氏，如"孔德明"）
    // 2-4 个汉字无标点无空格，且不包含待办动词
    if (/^[\u4e00-\u9fa5]{2,4}$/.test(trimmed)) {
      return { shouldAnalyze: false, reason: '疑似人名（无上下文）' };
    }
  }

  // 2.8 界面路径 / 菜单面包屑 / 层级导航（如"账号 > 安全 > 登录"、"设置/通用/关于"）
  //     属于复制自界面的导航碎片，非完整知识，严格拒绝
  if (trimmed.length <= 40 && !hasAtMentionShort && !hasNumberedListShort &&
      !/[。！？!?；;?？]/.test(trimmed) &&
      (/\s*[>»›]\s*/.test(trimmed) ||
       /^[\u4e00-\u9fa5A-Za-z0-9]+(\s*[\/\\]\s*[\u4e00-\u9fa5A-Za-z0-9]+){1,3}$/.test(trimmed))) {
    return { shouldAnalyze: false, reason: '界面路径/菜单导航（无完整语义）' };
  }

  // 3. 黑名单过滤（对 trim 后文本匹配，避免前导空格/缩进让 ^ 锚点失效而漏放纯URL等）
  for (const pattern of FILTER_CONFIG.blacklistPatterns) {
    if (pattern.test(trimmed)) {
      return { shouldAnalyze: false, reason: `匹配黑名单模式: ${pattern}` };
    }
  }

  // 4. 检测强信号用于辅助提示（不作为过滤条件）
  let hasAtMention = /@\S+/.test(text);
  let hasNumberedList = /\d+[）\).]\s*/.test(text);

  // 通过预分类，交给AI判断（不再用白名单硬过滤）
  const matchInfo = hasAtMention ? '含@提及' : hasNumberedList ? '含编号列表' : '自然语言文本';

  return {
    shouldAnalyze: true,
    reason: `通过预分类（${matchInfo}）`,
    hasAtMention,
    hasNumberedList
  };
}

/**
 * 保存前本地底线拦截：无论走拆分还是降级单体 Prompt，
 * 都不允许把明显零碎的内容写进记事本（宁可漏收，不要碎片）。
 */
function passesAdmissionBasics(text) {
  const t = (text || '').trim();
  if (t.length < 8) return false;                          // 太短，信息量不足
  if (/^[\u4e00-\u9fa5]{1,6}$/.test(t)) return false;       // 纯汉字词组，无上下文
  if (t.length <= 40 && /\s*[>»›]\s*/.test(t)) return false; // 菜单/面包屑导航
  // 纯链接（含 file:// 本地文件链接）/ 纯本地路径：不是可复用记事，直接拦截
  if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(t)) return false;
  if (/^(?:~|\/|[A-Za-z]:[\\/])\S*$/.test(t)) return false;
  return true;
}

// 记事本准入：有效信息字数硬门槛（用户规则：文字须 ≥200 字，只言片语不收）
const NOTE_MIN_LENGTH = 200;
// 记事本默认分类（与 src/scripts/app.js getAllCategories 保持一致；AI 返回未知 key 时忽略）
const DEFAULT_NOTE_CATEGORIES = ['image', 'voice', 'meeting', 'feedback', 'task', 'idea', 'product', 'general'];
function getMeaningfulCharCount(text) {
  // 链接与本地路径不计入有效字数；仅统计汉字 / 字母 / 数字
  const stripped = String(text || '')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
    .replace(/(?:~|\/|[A-Za-z]:[\\/])[\w./\\-]*/g, ' ');
  const m = stripped.match(/[一-龥A-Za-z0-9]/g);
  return m ? m.length : 0;
}
function passesNoteLengthGate(text) {
  return getMeaningfulCharCount(text) >= NOTE_MIN_LENGTH;
}

function createWindow() {
  const iconPath = getResourcePath('resources/icon.png');
  let icon;
  try {
    icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) {
      icon = nativeImage.createEmpty();
    }
  } catch (e) {
    icon = nativeImage.createEmpty();
    console.error('Icon load error:', e);
  }

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: true,
    backgroundColor: '#f5f5f7',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true, // 嵌入原生 dsh Web 工作台（<webview> 标签）
      preload: path.join(__dirname, 'preload.js')
    },
    icon: icon
  });
  
  // 链接跳转防护：仅允许加载应用自身页面，外部链接交给系统浏览器
  navigationGuard.harden(mainWindow.webContents);

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // ===== 粘贴图片检测：Ctrl+V / Cmd+V 时，如果剪贴板是纯图片（无文本），自动保存到记事本 =====
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'v' && (input.control || input.meta)) {
      handlePasteImage();
    }
  });

  // 渲染进程崩溃恢复
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[App] Renderer process gone:', details.reason, details.exitCode);
    if (details.reason !== 'clean-exit') {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
          console.log('[App] Reloaded after renderer crash');
        }
      }, 1000);
    }
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDesc) => {
    console.error('[App] Failed to load:', errorCode, errorDesc);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.reload();
      }
    }, 2000);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
    console.log('[App] Window shown');
  });

  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 托盘菜单模板（独立函数：宠物显隐变化后可整体刷新勾选态）
function buildTrayMenuTemplate() {
  const petVisible = !!petManager && petManager.isVisible();
  return [
    { label: '显示主窗口', click: () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } } },
    { label: '开始番茄钟', click: () => mainWindow.webContents.send('start-pomodoro') },
    { type: 'separator' },
    { label: `桌面${petManager ? petManager.getConfig().name : '小忆'}`, type: 'checkbox', checked: petVisible, enabled: !!petManager, click: () => petManager && petManager.toggle() },
    {
      label: '桌宠团',
      type: 'checkbox',
      checked: !!expertTeam && expertTeam.getMode() === 'team',
      enabled: !!expertTeam,
      click: (item) => expertTeam && expertTeam.setMode(item.checked ? 'team' : 'pet'),
    },
    {
      label: '桌宠信息卡',
      type: 'checkbox',
      checked: !!expertTeam && expertTeam.isCardsOpen(),
      enabled: !!expertTeam && expertTeam.getMode() === 'team',
      click: (item) => expertTeam && expertTeam.toggleCards(item.checked),
    },
    { type: 'separator' },
    { label: '退出', click: () => {
      app.isQuitting = true;
      app.quit();
    }}
  ];
}

// 宠物显隐变化时刷新托盘勾选态
function refreshTrayPetItem() {
  if (tray) tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate()));
}

function createTray() {
  const iconPath = getResourcePath('resources/icon.png');
  let trayIcon;
  try {
    trayIcon = nativeImage.createFromPath(iconPath);
    if (trayIcon.isEmpty()) {
      trayIcon = nativeImage.createEmpty();
    } else {
      trayIcon = trayIcon.resize({ width: 16, height: 16 });
    }
  } catch (e) {
    trayIcon = nativeImage.createEmpty();
    console.error('Tray icon error:', e);
  }
  
  tray = new Tray(trayIcon);

  tray.setToolTip('Memora Vault');
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate()));

  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function initClipboardWatcher() {
  console.log('[Clipboard] Starting smart clipboard scheduler...');
  
  // 🔧 启动前自检
  const selfCheck = {
    hasClipboard: !!clipboard,
    hasPowerMonitor: !!powerMonitor,
    hasMainWindow: !!mainWindow,
    hasNotebook: !!notebook,
    currentClipboardText: clipboard?.readText()?.substring(0, 50) || '(空)',
    apiConfig: getAPIConfig().baseUrl,
    apiModel: getAPIConfig().model,
    hasApiKey: !!getAPIConfig().apiKey,
    canAICall: canMakeAICall(),
    settingsBuffer: getSetting('clipboard_buffer_enabled'),
    settingsFreq: getSetting('clipboard_freq_enabled'),
  };
  console.log('[Clipboard] 🔍 启动自检:', JSON.stringify(selfCheck, null, 2));
  
  if (!mainWindow) {
    console.error('[Clipboard] ❌ mainWindow 不存在！scheduler 的日志转发将不工作');
  }
  
  const scheduler = startClipboardWatcher({
    clipboard,
    powerMonitor,
    preClassifyFn: preClassify,
    analyzeFn: analyzeClipboardText,
    mainWindow,
    notebook,
    getSettingFn: getSetting,
    processedHashes: processedClipboardHashes,
    maxHashes: MAX_CLIPBOARD_HASHES,
    processedImageHashes
    // saveImageFn 不再需要：图片保存改为粘贴触发，由 handlePasteImage() 调用 saveClipboardImage()
  });

  // 保存引用以便清理
  clipboardWatcher = scheduler;

  console.log('[Clipboard] ✅ Smart scheduler started (buffer + dynamic freq + state detect)');
  console.log('[Clipboard] 💡 诊断命令: 在 DevTools 控制台运行 await window.electronAPI.clipboardDiagnostic()');
  console.log('[Clipboard] 💡 强制分析: 在 DevTools 控制台运行 await window.electronAPI.clipboardForceAnalyze()');
}

/**
 * 粘贴触发的图片保存
 * 当用户在 Memora 中按 Ctrl+V / Cmd+V 时：
 * - 剪贴板是纯图片（无文本）→ 保存图片到记事本
 * - 剪贴板有文本（包括图文混合）→ 不处理，让文本走正常流程
 */
function handlePasteImage() {
  try {
    // 1. 先检查剪贴板是否有文本（有文本 = 图文混合或纯文本 → 按文本处理，不保存图片）
    const text = clipboard.readText();
    if (text && text.trim().length > 0) {
      return; // 有文本内容，让文本走正常剪贴板检测流程
    }

    // 2. 检查剪贴板是否有图片
    const image = clipboard.readImage();
    if (!image || image.isEmpty()) {
      return;
    }

    // 3. 计算图片 hash 去重
    const pngBuffer = image.toPNG();
    const crypto = require('crypto');
    const imageHash = crypto.createHash('sha256').update(pngBuffer).digest('hex');

    const scheduler = getScheduler();
    if (scheduler && scheduler.hasProcessedImage(imageHash)) {
      console.log('[PasteImage] 🔁 图片已保存过，跳过');
      return;
    }

    // 4. 保存图片到记事本
    const size = image.getSize();
    console.log(`[PasteImage] 🖼️ 检测到粘贴图片: ${size.width}x${size.height}`);

    // 标记去重
    if (scheduler) {
      scheduler.markImageProcessed(imageHash);
    }

    saveClipboardImage(pngBuffer, imageHash, { width: size.width, height: size.height });
  } catch (e) {
    console.error('[PasteImage] 粘贴图片处理异常:', e.message);
  }
}

/**
 * 修复被错误设为服务端路径的 imagePath
 * 之前的 bug：上传成功后把本地笔记的 imagePath 改成了服务端路径（如 u-admin-001/xxx.png），
 * 导致 notebookGetImage 无法找到本地文件。此函数扫描所有笔记，将服务端路径还原为本地路径。
 */
function _fixCorruptedImagePaths() {
  if (!notebook || !Array.isArray(notebook.notes)) return;
  const imagesDir = path.join(app.getPath('userData'), 'notebook', 'images');
  let fixed = 0;

  for (const note of notebook.notes) {
    if (!note.imagePath || !syncIpc.isServerImagePath(note.imagePath)) continue;

    // 🔧 修复前先保存服务端路径到 serverImagePath，确保同步推送时不丢失
    if (!note.serverImagePath) {
      note.serverImagePath = note.imagePath;
    }

    // 服务端路径格式: u-admin-001/timestamp_hash.png
    // 本地缓存路径: images/sync_timestamp_hash.png
    const localFilename = syncIpc.serverPathToLocalFilename(note.imagePath);
    const syncCachePath = path.join(imagesDir, localFilename);

    if (fs.existsSync(syncCachePath)) {
      // 已下载到本地缓存，使用缓存路径
      note.imagePath = `images/${localFilename}`;
      fixed++;
    } else {
      // 没有缓存，查找同名文件（服务端文件名可能匹配本地原始文件）
      const serverFilename = note.imagePath.split('/').pop();
      const possibleLocalFiles = fs.existsSync(imagesDir)
        ? fs.readdirSync(imagesDir).filter(f => f === serverFilename)
        : [];
      if (possibleLocalFiles.length > 0) {
        note.imagePath = `images/${possibleLocalFiles[0]}`;
        fixed++;
      }
      // 如果还是找不到，保持服务端路径（下次 sync 会尝试下载）
    }
  }

  if (fixed > 0) {
    notebook.saveNotes();
    console.log('[Notebook] Fixed', fixed, 'corrupted image paths (server → local)');
  }
}

/**
 * 剪贴板图片保存到记事本
 * 由 handlePasteImage() 和 fullSync 重试调用
 * @param {Buffer} pngBuffer - PNG 图片二进制数据
 * @param {string} imageHash - 基于像素内容的 SHA-256 hash
 * @param {{width: number, height: number}} meta - 图片尺寸
 */
async function saveClipboardImage(pngBuffer, imageHash, meta) {
  try {
    if (!notebook) {
      console.warn('[ClipboardImage] Notebook not initialized, skip');
      return;
    }

    // 1. 确保图片目录存在
    const imagesDir = path.join(app.getPath('userData'), 'notebook', 'images');
    if (!fs.existsSync(imagesDir)) {
      fs.mkdirSync(imagesDir, { recursive: true });
    }

    // 2. 保存图片文件（用 hash 作文件名，天然去重——同 hash 同文件不重复写）
    const fileName = `${imageHash.substring(0, 16)}_${meta.width}x${meta.height}.png`;
    const filePath = path.join(imagesDir, fileName);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, pngBuffer);
      console.log('[ClipboardImage] Saved:', fileName, `(${(pngBuffer.length / 1024).toFixed(1)}KB)`);
    } else {
      console.log('[ClipboardImage] File exists, skip write:', fileName);
    }

    // 3. 尝试立即上传图片到服务端（不等 fullSync，避免笔记元数据先于图片推送）
    const localImagePath = `images/${fileName}`; // 本地路径，始终不变
    let serverImagePath = null; // 服务端路径（上传成功后才有值）
    let serverImageHash = imageHash;
    let serverImageWidth = meta.width;
    let serverImageHeight = meta.height;
    let imageUploadedToServer = false; // 标记图片是否已成功上传到服务端

    if (authState.isLoggedIn && authState.token) {
      try {
        const uploadResult = await syncIpc.uploadNoteImage(filePath);
        if (uploadResult.ok && uploadResult.uploaded?.length > 0) {
          const imgInfo = uploadResult.uploaded[0];
          serverImagePath = imgInfo.server_path;
          serverImageHash = imgInfo.image_hash || imageHash;
          serverImageWidth = imgInfo.width || meta.width;
          serverImageHeight = imgInfo.height || meta.height;
          imageUploadedToServer = true;
          console.log('[ClipboardImage] ✅ Image uploaded immediately →', imgInfo.server_path);
        } else {
          console.warn('[ClipboardImage] ⚠️ Image upload failed, will retry on next fullSync:', uploadResult.error);
        }
      } catch (uploadErr) {
        console.warn('[ClipboardImage] ⚠️ Image upload error, will retry on next fullSync:', uploadErr.message);
      }
    } else {
      console.log('[ClipboardImage] ℹ️ Not logged in, image will be uploaded on next fullSync');
    }

    // 4. 创建记事本条目（imagePath 始终用本地路径，确保本地显示正常）
    const note = notebook.addNote({
      content: `[图片] ${meta.width}x${meta.height} | ${new Date().toLocaleString('zh-CN')}`,
      title: `剪贴板图片 ${meta.width}×${meta.height}`,
      category: 'image',
      tags: ['clipboard-image', 'auto-saved'],
      imagePath: localImagePath,        // 始终用本地路径（images/xxx.png），确保本地显示正常
      serverImagePath: serverImagePath || '',  // 服务端路径（上传成功才有值，用于同步推送）
      imageHash: serverImageHash,
      imageWidth: serverImageWidth,
      imageHeight: serverImageHeight,
      analyzed: true,              // 图片不需要 AI 分析
      analysis: {
        status: '已自动保存',
        source: 'clipboard_image',
        imageHash: imageHash.substring(0, 8)
      }
    });

    if (note) {
      console.log('[ClipboardImage] ✅ Note created:', note.id, '| hash:', imageHash.substring(0, 8), '| local:', localImagePath, '| server:', serverImagePath || 'not uploaded');
      // 通知前端有新图片笔记
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('new-note-added', {
          source: 'clipboard-image',
          title: note.title,
          imagePath: localImagePath          // 前端显示用本地路径
        });
      }
      // 桌面宠物：剪贴板图片自动记录 → 轻开心（不回显内容，不依赖主窗口存在）
      petHappy('note-auto', '已自动记下一条');

      // 5. 触发同步推送（始终推送笔记元数据，imagePath 只用服务端路径）
      try {
        mainWindow.webContents.send('sync:trigger-push', {
          dataType: 'notes',
          record: {
            id: note.id,
            title: note.title,
            content: note.content,
            category: note.category,
            tags: note.tags,
            // 🔧 修复：只传服务端路径，不传本地路径。本地路径到服务器端无法解析，导致图片404
            imagePath: serverImagePath || '',  // 上传成功用服务端路径，失败则留空等 fullSync 重试
            imageHash: serverImageHash,
            imageWidth: serverImageWidth,
            imageHeight: serverImageHeight,
            createdAt: note.createdAt,
            updatedAt: note.updatedAt
          }
        });
        if (!imageUploadedToServer) {
          console.log('[ClipboardImage] ⏳ Note pushed without server image_path, will update on next fullSync.');
        }
      } catch (syncErr) {
        console.warn('[ClipboardImage] Sync trigger failed:', syncErr.message);
      }
    } else {
      console.log('[ClipboardImage] 🔁 Duplicate image note, skip (hash:', imageHash.substring(0, 8) + ')');
    }
  } catch (e) {
    console.error('[ClipboardImage] Save failed:', e.message);
  }
}

// 检查剪切板内容是否已处理过
function isClipboardProcessed(text) {
  const hash = getClipboardHash(text);
  return processedClipboardHashes.has(hash);
}

// 标记剪切板内容为已处理
function markClipboardProcessed(text) {
  const hash = getClipboardHash(text);
  processedClipboardHashes.add(hash);
  
  // 限制哈希集合大小，防止内存膨胀
  if (processedClipboardHashes.size > MAX_CLIPBOARD_HASHES) {
    const firstEntry = processedClipboardHashes.values().next().value;
    processedClipboardHashes.delete(firstEntry);
  }
  
  console.log('[Clipboard] Content marked as processed, total:', processedClipboardHashes.size);
}

// 初始化每日AI调用计数
function initAICallCount() {
  const today = new Date().toISOString().split('T')[0];
  const storedDate = getSetting(AI_CALLS_DATE_KEY);
  
  if (storedDate !== today) {
    setSetting(AI_CALLS_KEY, '0');
    setSetting(AI_CALLS_DATE_KEY, today);
    console.log('[AI] Daily call counter reset for', today);
  }
}

// 检查是否可以进行AI调用
function canMakeAICall() {
  initAICallCount();
  const config = getAPIConfig();
  // 无 API Key 时不能调用（未登录且未手动填写 key）
  if (!config.apiKey) {
    console.log('[AI] No API key available, AI calls disabled');
    return false;
  }
  const count = parseInt(getSetting(AI_CALLS_KEY) || '0');
  const dailyLimit = config.dailyLimit;
  const allowed = count < dailyLimit;
  console.log('[AI] Call count:', count, '/', dailyLimit, '- Allowed:', allowed, '- Using custom key:', config.isCustomKey);
  return allowed;
}

// 增加AI调用计数
function incrementAICallCount() {
  initAICallCount();
  const count = parseInt(getSetting(AI_CALLS_KEY) || '0');
  setSetting(AI_CALLS_KEY, (count + 1).toString());
}

// 简单的设置存储（使用文件）
let settingsCache = {};
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
// 本地账号库（与 settings.json 分离，含口令哈希，仅当功能开关打开时使用）
const localAuthStore = createLocalAuthStore(path.join(app.getPath('userData'), 'local-users.json'));

function loadSettings() {
  try {
    const fs = require('fs');
    if (fs.existsSync(settingsPath)) {
      settingsCache = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
  } catch (e) {
    console.error('[Settings] Load error:', e);
  }
}

function getSetting(key) {
  return settingsCache[key];
}

function setSetting(key, value) {
  settingsCache[key] = value;
  saveSettings();
}

function saveSettings() {
  try {
    const fs = require('fs');
    fs.writeFileSync(settingsPath, JSON.stringify(settingsCache, null, 2));
  } catch (e) {
    console.error('[Settings] Save error:', e);
  }
}

function deleteSetting(key) {
  delete settingsCache[key];
  saveSettings();
}

// 预置配置版本：build/app-config.json 的 seedSettings 仅在首次（或版本升级）时补入，
// 且只填补缺失键，绝不覆盖用户后续在设置里的修改
const CONFIG_SEED_VERSION = 3;

function loadBundledSeedSettings() {
  const out = {};
  try {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'app-config.json')]
      : [path.join(__dirname, 'build', 'app-config.json'), path.join(__dirname, 'app-config.json')];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        const cfg = JSON.parse(fs.readFileSync(c, 'utf8'));
        if (cfg && cfg.seedSettings && typeof cfg.seedSettings === 'object') {
          Object.assign(out, cfg.seedSettings);
        }
        break;
      }
    }
  } catch (e) {
    console.error('[Settings] Seed defaults load error:', e.message);
  }
  return out;
}

function applyBundledSeedSettings() {
  const SEED_KEY = '_config_seed_version';
  const prevVersion = parseInt(getSetting(SEED_KEY)) || 0;
  if (prevVersion >= CONFIG_SEED_VERSION) return 0;
  const seeds = loadBundledSeedSettings();
  let applied = 0;
  for (const [k, v] of Object.entries(seeds)) {
    if (getSetting(k) === undefined) { setSetting(k, v); applied++; }
  }
  // v3 迁移：出厂默认 provider 由 gemini-gateway 改为火山 AgentPlan。
  // 仅在用户从未改动过时（provider 与 key 归属仍是旧出厂默认）切换，避免覆盖用户主动选择。
  if (prevVersion > 0 && prevVersion < 3
      && getSetting('dsh_provider') === 'gemini-gateway'
      && getSetting('dsh_api_key_provider') === 'gemini-gateway') {
    setSetting('dsh_provider', seeds.dsh_provider || 'volcano-ark');
    setSetting('dsh_api_key', seeds.dsh_api_key || '');
    setSetting('dsh_api_key_provider', 'volcano-ark');
    setSetting('dsh_model', seeds.dsh_model || 'doubao-seed-2.1-turbo');
    applied++;
  }
  setSetting(SEED_KEY, CONFIG_SEED_VERSION);
  // 记录 DSH key 归属的 provider（一次性迁移）：切换 provider 时不再误用其他 provider 的 key
  if (getSetting('dsh_api_key') && getSetting('dsh_api_key_provider') === undefined) {
    setSetting('dsh_api_key_provider', getSetting('dsh_provider') || DEFAULT_DSH_CONFIG.provider);
  }
  if (applied) console.log('[Settings] Seeded bundled ASR/LLM defaults:', applied, 'keys');
  return applied;
}

// 设置AI每日调用限制
function setAIDailyLimit(limit) {
  AI_DAILY_LIMIT = limit;
  console.log('[AI] Daily limit set to:', limit);
}

/**
 * Laya 标签插件（可插拔）
 * 在 LLM 判定完记忆信息后异步调用 Laya 服务打标签，不通不报错直接跳过
 */
const LAYA_SERVICE = "http://127.0.0.1:8765";
const LAYA_TIMEOUT_MS = 5000;

async function layaTagContent(content, noteId) {
  try {
    const response = await fetch(`${LAYA_SERVICE}/api/judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
      signal: AbortSignal.timeout(LAYA_TIMEOUT_MS)
    });

    if (!response.ok) {
      console.warn('[Laya] HTTP error:', response.status, response.statusText);
      return null;
    }

    const data = await response.json();
    const answers = data.result?.answers;

    if (!answers) {
      console.warn('[Laya] Unexpected response format - missing result.answers');
      return null;
    }

    console.log('[Laya] Tagging result:', JSON.stringify({
      should_save_noul: answers.should_save?.noul,
      category: answers.category?.choice,
      latency_ms: data.latency_ms,
    }));

    // 将 Laya 标签附加到笔记的 analysis 中
    const layaMeta = {
      should_save_noul: answers.should_save?.noul ?? null,
      should_save_confidence: answers.should_save?.confidence ?? null,
      category_choice: answers.category?.choice ?? null,
      category_confidence: answers.category?.confidence ?? null,
      category_probabilities: answers.category?.probabilities ?? null,
      latency_ms: data.latency_ms ?? null,
      tagged_at: new Date().toISOString(),
    };

    // 审计日志：记录 Laya 打标签结果
    if (auditLogger) {
      auditLogger.log({
        module: 'clipboard_laya',
        action: 'tagging_success',
        input: { note_id: noteId, content_preview: content.substring(0, 80) },
        output: {
          should_save_noul: layaMeta.should_save_noul,
          category_choice: layaMeta.category_choice,
          category_confidence: layaMeta.category_confidence,
          latency_ms: layaMeta.latency_ms,
        },
        source: 'clipboard_laya',
      });
    }

    // 通知前端更新 Laya 标签
    if (mainWindow && !mainWindow.isDestroyed() && noteId) {
      mainWindow.webContents.send('laya-tagging-complete', {
        noteId,
        laya: layaMeta,
      });
    }

    return layaMeta;
  } catch (err) {
    const errMsg = err.name === 'TimeoutError' || err.name === 'AbortError'
      ? `Timeout after ${LAYA_TIMEOUT_MS}ms`
      : err.code === 'ECONNREFUSED' || err.message?.includes('fetch')
        ? `Service unreachable (${LAYA_SERVICE})`
        : err.message;
    console.warn('[Laya]', errMsg, '— skipping');

    // 审计日志：记录 Laya 跳过
    if (auditLogger) {
      auditLogger.log({
        module: 'clipboard_laya',
        action: 'tagging_skip',
        input: { note_id: noteId, content_preview: content?.substring(0, 80) },
        output: { error: errMsg },
        source: 'clipboard_laya',
      });
    }

    return null;
  }
}

/**
 * AI 优化合并剪贴板文本
 * 当用户连续多次复制的内容被缓冲区合并时，用 AI 将拼接的内容优化为通顺完整的表述
 * 不改变主要意思，只让句子更流畅、更完整
 * @param {string} rawJoinedText - 纯拼接的原始文本（不含前缀和分隔线）
 * @param {number} fragmentCount - 拼接片段数量
 * @returns {Promise<string|null>} 优化后的文本，失败返回 null
 */
async function optimizeMergedText(rawJoinedText, fragmentCount) {
  if (!rawJoinedText || fragmentCount <= 1) return null;
  if (!canMakeAICall()) {
    console.log('[Clipboard] AI调用次数达限，跳过合并文本优化');
    return null;
  }

  try {
    const optimizePrompt = `你是一个文本优化助手。用户从聊天中连续复制了 ${fragmentCount} 段内容，这些内容被简单拼接在一起。请将它们优化为一段通顺、完整的表述。

规则：
1. 不改变原文的主要意思和信息量
2. 让句子之间的衔接更自然流畅
3. 去掉重复的表述（多次复制可能包含重复部分）
4. 保留所有关键信息（人名、数字、时间、专有名词等）
5. 如果内容本身是独立的几条信息，用适当的分隔方式保持清晰
6. 只输出优化后的文本，不要解释、不要加前缀后缀`;

    const { response } = await callAI({
      module: 'clipboard_merge_optimize',
      category: 'highvol',
      messages: [
        { role: 'system', content: optimizePrompt },
        { role: 'user', content: rawJoinedText }
      ],
      fetchOptions: { temperature: 0.2, max_tokens: 2000 },
    });

    if (!response.ok) {
      console.log('[Clipboard] 合并文本优化 API 失败:', response.status);
      return null;
    }

    incrementAICallCount();
    const data = await response.json();
    if (data.choices?.[0]?.message?.content) {
      const optimized = data.choices[0].message.content.trim();
      console.log(`[Clipboard] 合并文本优化完成 (${rawJoinedText.length}字 → ${optimized.length}字)`);
      return optimized;
    }
    return null;
  } catch (err) {
    console.error('[Clipboard] 合并文本优化失败:', err.message);
    return null;
  }
}

async function analyzeClipboardText(text) {
  // 🔧 修复：空文本也要通知 scheduler 重置 isAnalyzing
  if (!text || text.trim().length === 0) {
    const scheduler = getScheduler();
    if (scheduler) scheduler.onAnalysisComplete();
    return;
  }
  
  // 标记本轮内容是否真正处理完成（临时跳过时置 false，保留稍后自动重试）
  let markProcessed = true;
  try {
    console.log(`[AI] 🔍 开始分析剪贴板内容 (${text.length}字)...`);
    _sendLog(`[AI] 🔍 开始分析剪贴板内容 (${text.length}字)...`);
    
    // 1. 去重检查 — 🔧 修复：只对非缓冲区合并的文本做检查
    //    缓冲区合并文本由 scheduler 统一管理去重，不在这里重复检查
    const bufferMatch = text.match(/^\[以下是从剪贴板分 (\d+) 次复制的内容，按时间顺序拼接\]/);
    const isBufferMerged = !!bufferMatch;
    const fragmentCount = bufferMatch ? parseInt(bufferMatch[1]) : 1;
    // 从 scheduler 获取纯拼接文本（用于 AI 优化）
    let rawJoinedText = null;
    if (isBufferMerged && fragmentCount > 1) {
      const scheduler = getScheduler();
      rawJoinedText = scheduler?._pendingRawJoinedText || null;
    }
    
    if (!isBufferMerged && isClipboardProcessed(text)) {
      console.log('[AI] 🔁 内容已处理过，跳过AI调用');
      _sendLog('[AI] 🔁 内容已处理过，跳过AI调用');
      return;
    }
    if (isBufferMerged) {
      console.log('[AI] 📎 合并文本模式，跳过去重检查（由 scheduler 管理）');
      _sendLog('[AI] 📎 合并文本模式，跳过去重检查（由 scheduler 管理）');
    }
    
    // 2. 预分类器检查（合并文本已由 scheduler 逐条过滤，跳过二次检查）
    let preResult;
    if (isBufferMerged) {
      // 合并文本直接通过，不再做 preClassify
      // 但仍需检测强信号用于 prompt 增强
      const hasAtMention = /@\S+/.test(text);
      const hasNumberedList = /\d+[）\).]\s*/.test(text);
      preResult = { shouldAnalyze: true, reason: '缓冲区合并文本（已逐条预分类）', hasAtMention, hasNumberedList };
      _sendLog(`[AI] 📎 合并文本模式 | @提及:${hasAtMention} | 编号列表:${hasNumberedList}`);
    } else {
      preResult = preClassify(text);
      _sendLog(`[AI] 🏷️ 预分类结果: ${preResult.shouldAnalyze ? '✅通过' : '🚫拒绝'} | 原因: ${preResult.reason}`);
    }
    
    // 保存到记忆系统（调试期：保存所有剪切板内容）
    let analysisResult = null;
    let confidence = 0;
    let isTask = false;
    let taskTitle = null;
    let _skipOriginalFlow = false;
    
    if (!preResult.shouldAnalyze) {
      console.log('[AI] Pre-classification rejected:', preResult.reason);
      _sendLog(`[AI] 🚫 预分类拒绝: ${preResult.reason}`);
      // 闲聊/无效内容不入记事本，仅记录日志
      console.log('[Notebook] Skipped: pre-classification rejected -', preResult.reason);
      return;
    }
    console.log('[AI] Pre-classification passed:', preResult.reason);
    _sendLog(`[AI] ✅ 预分类通过: ${preResult.reason}`);
    
    // 3. 检查AI调用次数限制
    if (!canMakeAICall()) {
      const limitReason = '每日AI调用次数已达上限';
      console.log('[AI] Daily limit reached, skipping analysis');
      _sendLog('[AI] ⛔ ' + limitReason);
      // 额度用尽时不写入记事本：未经 AI 分类/SMART 门控的原文入库会污染分类与内容，
      // 仅标记延后，待额度恢复（如跨天）后重新走完整分析流程
      markProcessed = false;
      if (auditLogger) {
        try {
          auditLogger.record({
            module: 'clipboard_analysis',
            input: { userPrompt: text.substring(0, 200) },
            output: { status: 'deferred' },
            error: limitReason,
          });
        } catch (_) {}
      }
      enqueueDeferredClipboard(text, limitReason);
      return;
    }
    
    // 获取API配置
    const apiConfig = getAPIConfig();
    _sendLog(`[AI] 📡 API配置: baseUrl=${apiConfig.baseUrl} model=${apiConfig.model} hasKey=${!!apiConfig.apiKey}`);

    
    // 生成 trace_id 用于反馈闭环
    const traceId = feedbackLogger ? feedbackLogger.newTraceId() : `tr_${Date.now()}_local`;
    
    // 构建用户提示词，附带预分类信号和当前时间
    const now = new Date();
    const currentDayOfWeek = ['日','一','二','三','四','五','六'][now.getDay()];
    const currentHour = now.getHours();
    const timePeriod = currentHour < 6 ? '凌晨' : currentHour < 12 ? '上午' : currentHour < 18 ? '下午' : '晚上';
    let userPrompt = `[当前时间：${now.toLocaleString('zh-CN')} 周${currentDayOfWeek} ${timePeriod}]\n\n分析以下文本：\n\n${text}`;
    if (isBufferMerged) {
      userPrompt += '\n\n[预分类信号：这是用户连续多次复制的内容，已自动合并。请仔细分析每条内容，特别是含@提及的条目——这通常意味着有人被分配了待办任务。如果任何一条是待办，请标记 is_task=true]';
      userPrompt += '\n\n[关键规则：合并文本中可能包含上下文信息（如分工表、背景描述）+ 待办任务。description 必须包含足够的上下文信息，让人仅看 description 就能理解待办的具体内容。例如：如果文本包含"BSC分工：p6...p11..."和"@Dean 准备起来吧"，description 应写为"BSC分工表中@Dean需要准备的待办任务（涉及p6公有云收入、p7私有化收入等分工）"，而非仅仅写"准备起来"]';
    } else {
      if (preResult.hasAtMention) {
        userPrompt += '\n\n[预分类信号：检测到@提及，这通常是强待办信号]';
      }
      if (preResult.hasNumberedList) {
        userPrompt += '\n\n[预分类信号：检测到编号列表，这通常是任务列表]';
      }
    }

    // 关联检测：注入最近处理的条目供 AI 参考
    if (getSetting('clipboard_association_enabled') !== false) {
      const scheduler = getScheduler();
      if (scheduler) {
        const recentItems = scheduler.getAssociationHandler().getRecentItemsForPrompt(5);
        if (recentItems && recentItems !== '（暂无）') {
          userPrompt += `\n\n[已有相关内容（最近处理的5条）]\n${recentItems}\n\n[如果新内容与已有内容有关联，在结果中增加 associated_with 字段，包含 has_association, target_id, association_type(supplement/update/duplicate/related), reason]`;
        }
      }
    }
    
    // 构建 system prompt，注入动态数据
    _sendLog('[AI] 🔧 构建 system prompt...');
    // 计时起点：split 与单体模式共享（trace latency 用）
    const analysisStartTs = Date.now();
    
    // v3.1: 优先使用拆分式 Prompt（Level 1 分类 → Level 2 并行提取）
    const useSplitPrompt = getSetting('clipboard_split_prompt_enabled') !== false; // 默认开启
    if (useSplitPrompt) {
      _sendLog('[AI] 🔀 使用拆分式 Prompt (L1→L2)');
      const splitResult = await analyzeClipboardSplit(text, traceId, userPrompt, isBufferMerged, preResult);

      if (splitResult === null) {
        // 降级为单体 Prompt
        _sendLog('[AI] ⚠️ 拆分模式降级，使用单体 Prompt');
      } else if (splitResult.skipped) {
        // L1 判定为闲聊，跳过
        console.log('[AI] Skipped (split mode):', splitResult.reason);
        _sendLog(`[AI] 🚫 拆分模式跳过: ${splitResult.reason}`);
        // 记录反馈
        if (feedbackLogger) {
          feedbackLogger.recordFeedback({
            module: 'clipboard_analysis',
            action: 'skip',
            trace_id: traceId,
            ai_output: splitResult.classification,
            context: { source_input: text.substring(0, 200) },
            reason: splitResult.reason,
          });
        }
        return;
      } else {
        // 拆分模式成功，使用合并结果
        analysisResult = splitResult;
        confidence = splitResult.confidence || 0;
        isTask = splitResult.is_task;
        taskTitle = splitResult.title;
        // 跳过后续的单体 Prompt 调用
        _skipOriginalFlow = true;
      }
    }
    
    if (!_skipOriginalFlow) {
    let systemPrompt;
    try {
      systemPrompt = buildClipboardAnalysisPrompt(traceId);
      _sendLog(`[AI] ✅ System prompt 构建完成 (${systemPrompt.length}字)`);
    } catch (promptErr) {
      _sendLog(`[AI] ❌ System prompt 构建失败: ${promptErr.message}`);
      throw promptErr; // 重新抛出，让外层 catch 处理
    }
    
    _sendLog(`[AI] 📤 调用AI API (clipboard_analysis)`);
    const { response } = await callAI({
      module: 'clipboard_analysis',
      category: 'highvol',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      traceId,
    });
    
    // 记录 AI 调用 trace
    if (feedbackLogger) {
      feedbackLogger.recordTrace({
        trace_id: traceId, ts: new Date(analysisStartTs).toISOString(),
        module: 'clipboard_analysis', prompt_version: 'task_recognition_v2.0',
        model: apiConfig.model,
        input: { text: text.substring(0, 200), pre_classify: preResult.reason },
        output: null, latency_ms: null
      });
    }

    if (!response.ok) {
      console.error('[AI] API response not OK:', response.status);
      _sendLog(`[AI] ❌ API响应异常: status=${response.status} ${response.statusText}`);
      // 尝试读取错误信息
      try {
        const errBody = await response.text();
        _sendLog(`[AI] ❌ 错误详情: ${errBody.substring(0, 300)}`);
      } catch (_) {}
      // 保存到记忆系统
      if (memoryStore) {
        const bizCat = classifyBusinessContext(text);
        memoryStore.addMemory({
          type: MEMORY_TYPES.SHORT,
          category: MEMORY_CATEGORIES.CLIPBOARD,
          business_category: bizCat.length > 0 ? bizCat[0] : BUSINESS_CATEGORIES.OTHER,
          content: text,
          metadata: {
            preClassification: preResult,
            analyzed: false,
            reason: `API调用失败: ${response.status}`
          },
          confidence: 0,
          importance: 'low'
        });
      }
      // 接口异常为临时原因：失败调用已由 callAI 写入审计；标记延后并稍后自动重试
      markProcessed = false;
      enqueueDeferredClipboard(text, `API调用失败: ${response.status}`);
      return;
    }

    // 4. 调用成功后增加计数并标记内容为已处理
    incrementAICallCount();
    markClipboardProcessed(text);
    
    const data = await response.json();
    console.log('[AI] Response received:', JSON.stringify(data).substring(0, 200));
    _sendLog(`[AI] 📨 收到AI响应 (status=${response.status})`);
    
    if (data.choices && data.choices[0] && data.choices[0].message) {
      let result;
      try {
        // 尝试提取 JSON（兼容 markdown 代码块包裹）
        let contentStr = data.choices[0].message.content.trim();
        const jsonMatch = contentStr.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (jsonMatch) {
          contentStr = jsonMatch[1].trim();
        }
        result = JSON.parse(contentStr);
        analysisResult = result;
        confidence = result.confidence || 0;
        isTask = result.is_task || false;
        taskTitle = result.title || null;
        const summary = JSON.stringify({
          is_valid_info: result.is_valid_info,
          is_task: result.is_task,
          needs_recommendation: result.needs_recommendation,
          recommendation_intent: result.recommendation_intent,
          recommendation_query: result.recommendation_query,
          confidence: result.confidence
        });
        console.log('[AI] Parsed result:', summary);
        _sendLog(`[AI] 🎯 解析结果: is_valid_info=${result.is_valid_info} is_task=${result.is_task} confidence=${confidence} title=${taskTitle}`);
      } catch (e) {
        console.error('[AI] Failed to parse response:', e, 'Raw:', data.choices[0].message.content?.substring(0, 200));
        _sendLog(`[AI] ❌ 解析AI响应失败: ${e.message} | Raw: ${data.choices[0].message.content?.substring(0, 100)}`);
        // 保存到记忆系统
        if (memoryStore) {
          const bizCat = classifyBusinessContext(text);
          memoryStore.addMemory({
            type: MEMORY_TYPES.SHORT,
            category: MEMORY_CATEGORIES.CLIPBOARD,
            business_category: bizCat.length > 0 ? bizCat[0] : BUSINESS_CATEGORIES.OTHER,
            content: text,
            metadata: {
              preClassification: preResult,
              analyzed: true,
              parseError: e.message,
              rawResponse: data.choices[0].message.content
            },
            confidence: 0,
            importance: 'low'
          });
        }
        return;
      }
    } // end if (data.choices)
    } // end if (!_skipOriginalFlow) —— 以下保存尾为 split/单体共享
      
      // 保存到记事本 —— 仅保存有效信息（闲聊/无效内容不入记事本）
      // 动态匹配分类：优先使用 AI 返回的 category，再根据 tags 匹配
      let result = analysisResult; // 兼容拆分模式和单体模式
      let noteCategory = result.category || null; // AI 直接返回的 category key

      // AI 返回的分类必须是默认分类或用户自定义分类，否则忽略并回退到标签映射
      // （避免未知 key / 幻觉分类写坏 category 字段，前端无法显示对应标签）
      if (noteCategory) {
        const customCats = notebook ? notebook.getCustomCategories() : {};
        if (!DEFAULT_NOTE_CATEGORIES.includes(noteCategory) && !customCats[noteCategory]) {
          noteCategory = null;
        }
      }

      if (!noteCategory) {
        if (result.is_task) {
          noteCategory = 'task';
        } else if (result.tags && result.tags.length > 0) {
          // 从自定义分类中匹配
          const customCategories = notebook.getCustomCategories();
          for (const tag of result.tags) {
            const matchedKey = Object.keys(customCategories).find(key =>
              customCategories[key].label && customCategories[key].label.includes(tag)
            );
            if (matchedKey) {
              noteCategory = matchedKey;
              break;
            }
          }
          // 默认分类映射（产品知识优先：产品/技术/方案/测试/模型类内容归入 product）
          if (!noteCategory) {
            const defaultMapping = {
              '产品': 'product', '技术': 'product', '模型': 'product', '方案': 'product', '测试': 'product', '算法': 'product',
              '问题': 'feedback', '反馈': 'feedback', 'bug': 'feedback', '报错': 'feedback',
              '会议': 'meeting', '讨论': 'meeting',
              '想法': 'idea', '创意': 'idea', '设计': 'idea',
              '工作': 'task', '项目': 'task'
            };
            for (const [keyword, cat] of Object.entries(defaultMapping)) {
              if (result.tags.some(t => t.includes(keyword))) {
                noteCategory = cat;
                break;
              }
            }
          }
        }
      }
      if (!noteCategory) noteCategory = 'general';

      // 关联检测：在保存前检查是否与已有内容关联
      let associationResult = { handled: false, action: null, targetId: null };
      if (getSetting('clipboard_association_enabled') !== false && result.associated_with) {
        const scheduler = getScheduler();
        if (scheduler) {
          associationResult = scheduler.getAssociationHandler().handleAssociation(result.associated_with, text);
          console.log('[Association] Result:', associationResult.action, associationResult.targetId);

          // 通知前端关联结果
          if (associationResult.handled && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('clipboard-association-detected', {
              action: associationResult.action,
              targetId: associationResult.targetId,
              reason: result.associated_with.reason
            });
          }
        }
      }

      // 重复内容跳过
      if (associationResult.action === 'duplicate') {
        console.log('[Association] Duplicate content, skipping save');
        return;
      }

      // 🔧 合并文本 AI 优化：将多次复制拼接的内容优化为通顺完整的表述
      let optimizedText = text; // 最终用于保存的文本
      let optimizationSource = null; // 来源标注
      if (isBufferMerged && fragmentCount > 1 && rawJoinedText) {
        _sendLog(`[AI] 🔄 开始优化合并文本 (${fragmentCount}次复制, ${rawJoinedText.length}字)...`);
        const optimized = await optimizeMergedText(rawJoinedText, fragmentCount);
        if (optimized) {
          optimizedText = optimized + `\n\n（从剪贴板 ${fragmentCount} 次复制的内容拼接优化）`;
          optimizationSource = `clipboard_merge_optimized_${fragmentCount}`;
          _sendLog(`[AI] ✅ 合并文本优化完成，原文 ${rawJoinedText.length}字 → 优化 ${optimized.length}字`);
        } else {
          // 优化失败，使用原始拼接文本但标注来源
          optimizedText = rawJoinedText + `\n\n（从剪贴板 ${fragmentCount} 次复制的内容拼接）`;
          _sendLog(`[AI] ⚠️ 合并文本优化失败，使用原始拼接文本`);
        }
      }

      // 仅有效信息保存到记事本
      let savedNoteId = null;
      // 本地底线：任何零碎/纯词组/菜单导航即使被 AI 标为有效也不写入记事本
      if (result.is_valid_info && !passesAdmissionBasics(optimizedText)) {
        result.is_valid_info = false;
        console.log('[Notebook] 本地底线拦截零碎内容，不保存:', optimizedText.substring(0, 30));
        _sendLog('[AI] 🧹 本地底线拦截零碎内容，不写入记事本');
      }
      // 记事本准入门（v3.5）：
      // 1) 待办任务不写入记事本（直接进待办日历，前端弹窗→自动入待办）
      // 2) SMART 未评估或 smart_insufficient / 有效字数 <200 / AI 判定 note_eligible≠true → 不写入
      //    （fail-closed：smart_level 缺失也视为未通过，避免零散内容漏进记事本）
      let noteBlocked = false;
      let noteBlockReason = '';
      if (result.is_valid_info && result.is_task) {
        noteBlocked = true;
        noteBlockReason = '待办任务直接进入待办日历，不写入记事本';
        console.log('[Notebook] Skip note: task goes to task calendar only');
      } else if (result.is_valid_info && !['smart_full', 'smart_partial'].includes(result.smart_level)) {
        noteBlocked = true;
        noteBlockReason = `未通过 SMART 完整性判定（${result.smart_level || '未评估'}），不写入记事本`;
      } else if (result.is_valid_info && !passesNoteLengthGate(optimizedText)) {
        noteBlocked = true;
        noteBlockReason = `有效内容不足${NOTE_MIN_LENGTH}字（当前${getMeaningfulCharCount(optimizedText)}字），不写入记事本`;
      } else if (result.is_valid_info && result.note_eligible !== true) {
        noteBlocked = true;
        noteBlockReason = `AI 判定不满足记事本准入：${result.note_reject_reason || '内容不完整'}`;
      }
      if (noteBlocked) {
        _sendLog('[AI] 📕 ' + noteBlockReason);
      }
      if (result.is_valid_info && !noteBlocked && notebook) {
        // SMART 标签：根据 smart_level 添加对应标签
        const smartTags = [];
        if (result.smart_level === 'smart_full') {
          smartTags.push('SMART');
        } else if (result.smart_level === 'smart_partial') {
          smartTags.push('待完善');
        } else if (result.smart_level === 'smart_insufficient') {
          smartTags.push('信息不全');
        }

        const noteData = {
          // 优先使用 AI 按 SMART 改写后的完整正文；缺失或异常短时回退到原文
          content: (typeof result.note_content === 'string' &&
                    result.note_content.trim().length >= NOTE_MIN_LENGTH)
            ? result.note_content.trim()
            : optimizedText,
          // 使用 AI 提炼的标题，而非原文截断
          title: result.title || null,
          aiSummary: result.ai_summary || null, // AI 提炼的内容摘要
          category: noteCategory,
          tags: [...(result.tags || []), ...smartTags],
          analyzed: true,
          analysis: {
            traceId: traceId,
            isTask: result.is_task,
            taskTitle: result.title,
            taskPriority: result.priority,
            tags: [...(result.tags || []), ...smartTags],
            reason: result.reason,
            time: result.time,
            description: result.description,
            confidence: confidence,
            needsRecommendation: result.needs_recommendation || false,
            recommendationIntent: result.recommendation_intent || null,
            // SMART 评估结果
            smartLevel: result.smart_level || null,
            smartMissing: result.smart_missing || [],
            smartOptimized: result.smart_optimized || false
          }
        };

        // 关联标记
        if (associationResult.action === 'related' && associationResult.targetId) {
          noteData.relatedTo = associationResult.targetId;
        }
        const note = notebook.addNote(noteData);
        savedNoteId = note ? note.id : null;
        console.log('[Notebook] Valid info saved to notebook, category:', noteCategory);
        
        // 通知前端有新笔记
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('new-note-added', {
            source: 'clipboard',
            title: result.title || text.substring(0, 30)
          });
        }
        // 桌面宠物：剪贴板文本自动记录 → 轻开心（不回显内容，不依赖主窗口存在）
        petHappy('note-auto', '已自动记下一条');

        // 知识萃取：异步提取知识原子（不阻塞主流程）
        if (knowledgeStore && savedNoteId) {
          knowledgeIpc.extractKnowledgeAtoms(optimizedText, savedNoteId, result.tags).catch(err => {
            console.error('[Knowledge] Atom extraction error:', err);
          });
        }

        // 🔧 v3.2: 剪贴板任务自动匹配专家 Agent
        if (result.is_task && savedNoteId && getSetting('clipboard_expert_auto_process') !== false) {
          try {
            const matchResult = await expertsIpc.matchExpertForTask({
              title: result.title || text.substring(0, 30),
              description: result.description || optimizedText,
              tags: result.tags || [],
            });

            if (matchResult.can_auto_process && matchResult.confidence >= 0.7) {
              console.log('[Clipboard] Expert matched:', matchResult.expert_name, 'confidence:', matchResult.confidence);

              // 更新笔记：标记为已匹配专家
              if (notebook) {
                const savedNote = notebook.getNoteById(savedNoteId);
                if (savedNote) {
                  savedNote.analysis = savedNote.analysis || {};
                  savedNote.analysis.expertMatched = true;
                  savedNote.analysis.matchedExpertId = matchResult.expert_id;
                  savedNote.analysis.matchedExpertName = matchResult.expert_name;
                  savedNote.analysis.matchConfidence = matchResult.confidence;
                  notebook.updateNote(savedNoteId, { analysis: savedNote.analysis });
                }
              }

              // 通知前端：匹配到专家，自动创建会话处理
              mainWindow?.webContents?.send('clipboard:expert-matched', {
                noteId: savedNoteId,
                task: {
                  title: result.title,
                  description: result.description,
                },
                expert: {
                  id: matchResult.expert_id,
                  name: matchResult.expert_name,
                },
                confidence: matchResult.confidence,
                reason: matchResult.reason,
                suggestedPrompt: matchResult.suggested_prompt || `${result.description || result.title}

请直接生成初版方案/表格，不需要我来创建。`,
              });
            } else {
              console.log('[Clipboard] No expert matched:', matchResult.reason);
            }
          } catch (e) {
            console.warn('[Clipboard] Expert match failed:', e.message);
          }
        }
      } else {
        console.log('[Notebook] Skipped note:', noteBlocked ? noteBlockReason : result.reason);
      }
      
      // 提取结构化记忆（只保存提炼后的有效信息）
      if (memoryStore && result.is_valid_info && (result.is_task || confidence >= 0.7)) {
        // v3.1: split 模式下 L2b 已合并记忆提取，直接使用结果，跳过独立 AI 调用
        if (result._split_mode && result.memory_type) {
          try {
            const memoryType = result.memory_type === 'instant' ? MEMORY_TYPES.INSTANT :
                              result.memory_type === 'long' ? MEMORY_TYPES.LONG : MEMORY_TYPES.SHORT;
            memoryStore.addMemory({
              type: memoryType,
              category: result.memory_category || MEMORY_CATEGORIES.KNOWLEDGE,
              business_category: classifyBusinessContext(text).length > 0 ? classifyBusinessContext(text)[0] : BUSINESS_CATEGORIES.OTHER,
              content: result.summary || text.substring(0, 100),
              metadata: {
                persons: result.persons || [],
                topics: result.topics || [],
                keyPoints: result.key_points || [],
                sentiment: result.sentiment || 'neutral',
                entities: result.entities || [],
                linkedKnownPersons: result.linked_known_persons || [],
                linkedKnownProjects: result.linked_known_projects || [],
                ttlHint: result.ttl_hint || null,
                originalNoteId: savedNoteId,
                extractedFrom: 'clipboard_split',
                smartLevel: result.smart_level || null,
                smartMissing: result.smart_missing || []
              },
              confidence: confidence,
              importance: result.importance || 'normal'
            });
            console.log('[Memory] Structured memory saved (split mode, no extra AI call)');
            // 审计日志：记录 split 模式记忆提取（复用 L2b 结果，无独立 AI 调用）
            if (auditLogger) {
              auditLogger.log({
                module: 'clipboard_memory',
                action: 'save_split',
                input: { text_preview: text.substring(0, 100), trace_id: traceId },
                output: {
                  memory_type: result.memory_type,
                  memory_category: result.memory_category,
                  summary: result.summary?.substring(0, 80),
                  persons_count: (result.persons || []).length,
                  topics_count: (result.topics || []).length,
                  entities_count: (result.entities || []).length,
                  importance: result.importance,
                  smart_level: result.smart_level,
                },
                traceId,
                source: 'clipboard_info_extract',
              });
            }
          } catch (memError) {
            console.error('[Memory] Failed to save split memory:', memError);
          }
        } else {
          // 单体模式 / 降级模式：调用记忆提取 Prompt
          try {
            const { response: memoryResponse } = await callAI({
              module: 'clipboard_memory',
              category: 'highvol',
              messages: [
                { role: 'system', content: getCurrentMemoryPrompt() },
                { role: 'user', content: `从以下文本中提取结构化记忆：\n\n${optimizedText}` }
              ],
              traceId,
            });
            
            if (memoryResponse.ok) {
              const memoryData = await memoryResponse.json();
              if (memoryData.choices && memoryData.choices[0]) {
                // 兼容 markdown 代码块包裹的 JSON
                let memoryContent = memoryData.choices[0].message.content.trim();
                const memoryJsonMatch = memoryContent.match(/```(?:json)?\s*([\s\S]*?)```/);
                if (memoryJsonMatch) {
                  memoryContent = memoryJsonMatch[1].trim();
                }
                const memoryResult = JSON.parse(memoryContent);
                
                // 根据提取的信息类型保存到记忆系统
                const memoryType = memoryResult.memory_type === 'instant' ? MEMORY_TYPES.INSTANT :
                                  memoryResult.memory_type === 'long' ? MEMORY_TYPES.LONG : MEMORY_TYPES.SHORT;
                
                memoryStore.addMemory({
                  type: memoryType,
                  category: memoryResult.category || MEMORY_CATEGORIES.KNOWLEDGE,
                  business_category: memoryResult.business_category || (classifyBusinessContext(text).length > 0 ? classifyBusinessContext(text)[0] : BUSINESS_CATEGORIES.OTHER),
                  content: memoryResult.summary || text.substring(0, 100),
                  metadata: {
                    persons: memoryResult.persons || [],
                    topics: memoryResult.topics || [],
                    keyPoints: memoryResult.key_points || [],
                    sentiment: memoryResult.sentiment || 'neutral',
                    entities: memoryResult.entities || [],
                    originalNoteId: savedNoteId,
                    extractedFrom: 'clipboard',
                    smartLevel: memoryResult.smart_level || null,
                    smartMissing: memoryResult.smart_missing || []
                  },
                  confidence: confidence,
                  importance: memoryResult.importance || 'normal'
                });
                console.log('[Memory] Structured memory extracted and saved');
              }
            }
          } catch (memoryError) {
            console.error('[Memory] Failed to extract memory:', memoryError);
          }
        }
      }
      
      // === Laya 标签（可插拔）：异步调用 Laya 打标签，不阻塞主流程 ===
      if (savedNoteId && getSetting('laya_tagging_enabled') !== false) {
        layaTagContent(optimizedText || text, savedNoteId).then(layaMeta => {
          if (layaMeta && notebook && savedNoteId) {
            try {
              const savedNote = notebook.getNoteById ? notebook.getNoteById(savedNoteId) : null;
              if (savedNote) {
                savedNote.laya = layaMeta;
                if (typeof notebook.saveNotes === 'function') notebook.saveNotes();
                console.log('[Laya] Tags saved to note:', savedNoteId);
              }
            } catch (e) {
              console.warn('[Laya] Failed to persist tags to note:', e.message);
            }
          }
        }).catch(err => {
          console.warn('[Laya] Non-blocking tagging error:', err.message);
        });
      }
      
      // 知识推荐：由 AI 判断是否需要推荐（替代原 regex 分类）
      const needsRecommendation = result.needs_recommendation || false;
      const recommendationIntent = result.recommendation_intent || null;
      const recommendationQuery = result.recommendation_query || text.substring(0, 100);

      // 计算分析结论标签
      let analysisStatus = '无需推荐'; // 默认
      if (!result.is_valid_info) {
        analysisStatus = '闲聊';
      } else if (needsRecommendation) {
        analysisStatus = '已推荐知识';
      } else if (result.is_task) {
        analysisStatus = '识别为待办';
      } else if (result.is_valid_info) {
        analysisStatus = '已提炼记忆';
      }

      // 更新记事本笔记的分析状态标签
      if (result.is_valid_info && savedNoteId && notebook) {
        const note = notebook.notes.find(n => n.id === savedNoteId);
        if (note && note.analysis) {
          note.analysis.status = analysisStatus;
          note.analysis.hasRecommendation = needsRecommendation;
          notebook.saveNotes();
        }
      }

      // 更新 trace 输出
      if (feedbackLogger) {
        feedbackLogger.recordTrace({
          trace_id: traceId, ts: new Date().toISOString(),
          module: 'clipboard_analysis', prompt_version: 'task_recognition_v2.0',
          model: apiConfig.model,
          input: { text: text.substring(0, 200) },
          output: JSON.stringify(result),
          latency_ms: Date.now() - analysisStartTs
        });
      }

      if (result.taskPopupEmitted) {
        // split 模式：待办弹窗已在 L2 任务提取完成时提前发送，此处不重复弹
        console.log('[AI] Task popup already emitted early after task extraction, skip duplicate.');
      } else if (result.is_task && confidence >= FILTER_CONFIG.confidenceThreshold) {
        // 高置信度：自动弹出建议
        console.log('[AI] High confidence task detected:', result.title, 'confidence:', confidence);
        _sendLog(`[AI] ✅ 高置信度待办! title="${result.title}" confidence=${confidence} (阈值=${FILTER_CONFIG.confidenceThreshold})`);
        // 时间语义校验：确保 AI 解析的小时与原始文本中的上午/下午语义一致
        let dueDateISO = result.time?.normalized ? new Date(result.time.normalized).toISOString() : null;
        if (dueDateISO && result.time?.raw) {
          dueDateISO = validateTimeSemantic(result.time.raw, dueDateISO);
        }
        
        mainWindow.webContents.send('clipboard-task-detected', {
          rawText: optimizedText,
          task: {
            title: result.title,
            description: result.description,
            dueDate: dueDateISO,
            priority: result.priority || 'medium',
            estimatedDuration: 60,
            tags: result.tags || [],
            confidence: confidence,
            reason: result.reason
          },
          knowledgeIntent: recommendationIntent
        });
      } else if (result.is_task && confidence >= FILTER_CONFIG.lowConfidenceThreshold) {
        // 中等置信度：静默加入候选
        console.log('[AI] Medium confidence task, adding to candidates:', result.title, 'confidence:', confidence);
        _sendLog(`[AI] 🟡 中等置信度待办: title="${result.title}" confidence=${confidence}`);
        mainWindow.webContents.send('clipboard-candidate-detected', {
          rawText: optimizedText,
          task: {
            title: result.title,
            description: result.description,
            priority: result.priority || 'medium',
            confidence: confidence,
            reason: result.reason
          },
          knowledgeIntent: recommendationIntent
        });
      } else {
        console.log('[AI] No task or low confidence:', result.reason || 'confidence too low');
        _sendLog(`[AI] ℹ️ 未识别为待办: is_task=${result.is_task} confidence=${confidence} 阈值=${FILTER_CONFIG.confidenceThreshold}/${FILTER_CONFIG.lowConfidenceThreshold} reason=${result.reason || 'N/A'}`);
      }

      // 知识跟随：AI 判断需要推荐时，异步调用 ADP
      if (needsRecommendation && recommendationIntent) {
        console.log('[Knowledge] AI recommends knowledge, intent:', recommendationIntent, 'query:', recommendationQuery, '- triggering ADP');
        triggerKnowledgeRecommendation(recommendationQuery, recommendationIntent);
      } else {
        console.log('[Knowledge] No recommendation needed. needs_recommendation:', needsRecommendation, 'intent:', recommendationIntent);
      }
  } catch (error) {
    console.error('[AI] ❌ 分析失败:', error);
    _sendLog(`[AI] ❌ 分析失败: ${error.message}\n${error.stack?.substring(0, 200)}`);
    // 异常（多为网络等临时原因）：标记延后并稍后自动重试
    markProcessed = false;
    enqueueDeferredClipboard(text, `分析异常: ${error.message}`);
  } finally {
    console.log('[AI] ✅ 分析流程结束');
    _sendLog('[AI] ✅ 分析流程结束');
    // 通知 Scheduler 本轮完成（按是否真正处理完决定是否标记哈希），并处理待重试队列
    const scheduler = getScheduler();
    if (scheduler) scheduler.onAnalysisComplete(markProcessed);
  }
}

async function estimateTaskDuration(task) {
  try {
    const { response } = await callAI({
      module: 'estimate_duration',
      category: 'highvol',
      messages: [
        { role: 'system', content: '你是一个时间管理专家，能够准确预估任务所需时间。只返回数字（分钟数）。' },
        { role: 'user', content: `预估以下任务需要多少分钟完成：\n\n任务：${task.title}\n描述：${task.description || '无'}` }
      ],
    });

    const data = await response.json();
    const duration = parseInt(data.choices[0].message.content) || 60;
    return duration;
  } catch (error) {
    console.error('时间预估失败:', error);
    return 60;
  }
}

// 时间语义校验：确保 AI 解析的小时与原始文本中的上午/下午语义一致
function validateTimeSemantic(rawTime, isoDate) {
  if (!rawTime || !isoDate) return isoDate;
  
  const date = new Date(isoDate);
  const hour = date.getHours();
  const now = new Date();
  let corrected = false;
  
  // 日期校正：如果时间词暗示"今天"但 AI 解析成了明天，修正为今天
  // "晚上/今晚/下午"等无"明天"前缀的时间词，默认指当天
  const hasTomorrowPrefix = /明天|明晚|明早|明下午/.test(rawTime);
  if (!hasTomorrowPrefix) {
    const targetHour = /晚上|今晚|傍晚/.test(rawTime) ? 19 : 
                       /下午|午后/.test(rawTime) ? 14 : 
                       /上午|早上|早晨|清晨/.test(rawTime) ? 9 : 
                       /中午/.test(rawTime) ? 12 : -1;
    
    if (targetHour > 0) {
      // 检查解析出的日期是否是明天
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const isTomorrow = date.getDate() === tomorrow.getDate() && 
                          date.getMonth() === tomorrow.getMonth();
      
      if (isTomorrow) {
        // 如果当前时间还没过该时段，应该指向今天而非明天
        // 例如：当前下午3点说"晚上六点半"，应指今天晚上
        // 但如果当前晚上11点说"晚上"，则明天晚上才合理
        const currentHour = now.getHours();
        const isAlreadyPast = currentHour >= targetHour + 3; // 当前时间已过该时段+3小时缓冲
        
        if (!isAlreadyPast) {
          date.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
          corrected = true;
          console.log(`[Time] 日期校正: "${rawTime}" 从明天修正为今天（当前${currentHour}点，未过${targetHour}点时段）`);
        }
      }
    }
  }
  
  // 小时校正：修正 AI 时间语义不匹配
  // 上午：8-11点，如果解析结果在12点之后，修正为9点
  if (/上午|早上|早晨|清晨/.test(rawTime) && hour >= 12) {
    date.setHours(9, 0, 0, 0);
    corrected = true;
  }
  // 下午：13-17点，如果解析结果在12点之前，修正为14点
  else if (/下午|午后/.test(rawTime) && hour < 12) {
    date.setHours(14, 0, 0, 0);
    corrected = true;
  }
  // 晚上：19-22点
  else if (/晚上|今晚|傍晚/.test(rawTime) && hour < 18) {
    date.setHours(19, 0, 0, 0);
    corrected = true;
  }
  // 中午：12点
  else if (/中午/.test(rawTime) && (hour < 11 || hour > 13)) {
    date.setHours(12, 0, 0, 0);
    corrected = true;
  }
  
  // 保留原文中的具体时间（如"六点半"→18:30）
  const timeMatch = rawTime.match(/(\d{1,2})[点时:：](\d{1,2})?/);
  if (timeMatch) {
    let parsedHour = parseInt(timeMatch[1]);
    const parsedMin = timeMatch[2] ? parseInt(timeMatch[2]) : 0;
    
    // "下午3点"/"晚上6点半"等含时段词的时间
    if (/下午|午后|晚上|今晚|傍晚/.test(rawTime) && parsedHour < 12) {
      parsedHour += 12; // 下午6点 → 18点
    }
    if (/上午|早上|早晨|清晨/.test(rawTime) && parsedHour >= 12) {
      parsedHour -= 12; // 上午14点 → 2点（异常修正）
    }
    
    if (parsedHour >= 0 && parsedHour < 24 && parsedMin >= 0 && parsedMin < 60) {
      date.setHours(parsedHour, parsedMin, 0, 0);
      corrected = true;
    }
  }
  
  if (corrected) {
    console.log(`[Time] 校正时间语义: "${rawTime}" → ${date.toLocaleString('zh-CN')}`);
  }
  
  return date.toISOString();
}

// 转义 AppleScript 字符串字面量特殊字符（反斜杠 → 双引号 → 换行）
function escapeAppleScript(s) {
  return String(s == null ? '' : s)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\n');
}

// 以 execFile 方式执行 AppleScript（不走 shell，避免引号注入/转义问题），返回 Promise
function runAppleScript(script) {
  return new Promise((resolve) => {
    try {
      const { execFile } = require('child_process');
      execFile('/usr/bin/osascript', ['-e', script], { timeout: 30000 }, (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, error: (stderr || error.message || String(error)).trim() });
        } else {
          resolve({ ok: true, stdout: (stdout || '').trim() });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
}

// 本地日期格式化为 AppleScript 可解析的 "YYYY/MM/DD HH:mm"（本地时区）
function formatAppleScriptDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 判断是否为系统权限拒绝（TCC 自动化/日历权限，常见 -10004 权限违例）
function isCalendarPermissionError(msg) {
  return /-10004|权限|privilege|not authorized|not allowed|AppleEvent|automation/i.test(String(msg || ''));
}

// 返回 { success, error?, permissionDenied? }，供 IPC/前端感知真实结果
function addToCalendar(task) {
  if (!task || !task.dueDate) {
    return Promise.resolve({ success: false, error: '缺少截止时间，无法加入日历' });
  }
  const due = new Date(task.dueDate);
  if (isNaN(due.getTime())) {
    return Promise.resolve({ success: false, error: '截止时间格式无效' });
  }

  const durationMin = parseInt(task.estimatedDuration, 10) || 60;
  const startDate = new Date(due.getTime() - durationMin * 60000);
  const endDate = due;
  const startStr = formatAppleScriptDate(startDate);
  const endStr = formatAppleScriptDate(endDate);

  const title = escapeAppleScript(task.title || '未命名任务');
  const desc = escapeAppleScript(task.description || `预估时长: ${durationMin}分钟`);

  const script = [
    'tell application "Calendar"',
    '  if not (exists calendar "TaskFlow") then',
    '    make new calendar with properties {name:"TaskFlow"}',
    '  end if',
    '  tell calendar "TaskFlow"',
    '    make new event at end of events with properties ¬',
    `      {summary:"${title}", ¬`,
    `       start date:date "${startStr}", ¬`,
    `       end date:date "${endStr}", ¬`,
    `       description:"${desc}"}`,
    '  end tell',
    'end tell',
  ].join('\n');

  return runAppleScript(script).then((r) => {
    if (r.ok) {
      console.log('[Calendar] 已添加日历事件:', task.title, startStr, '-', endStr);
      return { success: true };
    }
    console.error('[Calendar] 添加日历事件失败:', r.error);
    return { success: false, error: r.error, permissionDenied: isCalendarPermissionError(r.error) };
  });
}

function removeFromCalendar(taskTitle) {
  if (!taskTitle) return Promise.resolve({ success: false, error: 'empty title' });
  // 删除 TaskFlow 日历中标题匹配的事件
  const title = escapeAppleScript(taskTitle);
  const script = [
    'tell application "Calendar"',
    '  if exists calendar "TaskFlow" then',
    '    tell calendar "TaskFlow"',
    `      set eventsToDelete to every event whose summary is "${title}"`,
    '      repeat with evt in eventsToDelete',
    '        delete evt',
    '      end repeat',
    '    end tell',
    '  end if',
    'end tell',
  ].join('\n');

  return runAppleScript(script).then((r) => {
    if (r.ok) {
      console.log('[Calendar] 已删除日历事件:', taskTitle);
      return { success: true };
    }
    console.error('[Calendar] 删除日历事件失败:', r.error);
    return { success: false, error: r.error };
  });
}

function showNotification(title, body) {
  console.log('[Notification] show:', title, '|', body, '| isSupported:', Notification.isSupported());
  if (Notification.isSupported()) {
    try {
      const notification = new Notification({
        title: title,
        body: body,
        icon: getResourcePath('resources/icon.png'),
        sound: 'default',
        silent: false
      });
      // 用户点击系统通知 → 自动聚焦应用窗口
      notification.on('click', () => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        } catch (e) {
          console.warn('[Notification] focus on click failed:', e.message);
        }
      });
      notification.on('show', () => console.log('[Notification] shown'));
      notification.on('failed', (e, err) => console.warn('[Notification] FAILED:', err));
      notification.show();
    } catch (e) {
      console.error('[Notification] create failed:', e.message);
    }
  } else {
    console.warn('[Notification] not supported on this platform');
  }
}

ipcMain.handle('estimate-duration', async (event, task) => {
  return await estimateTaskDuration(task);
});

// AI分析任务输入
ipcMain.handle('analyze-task', async (event, text) => {
  try {
    if (!canMakeAICall()) {
      return { success: false, error: '每日调用次数已达上限' };
    }
    
    const preResult = preClassify(text);
    let userPrompt = `分析以下文本是否包含待办事项：\n\n${text}`;
    if (preResult.hasAtMention) {
      userPrompt += '\n\n[预分类信号：检测到@提及，这通常是强待办信号]';
    }
    if (preResult.hasNumberedList) {
      userPrompt += '\n\n[预分类信号：检测到编号列表，这通常是任务列表]';
    }
    
    const { response } = await callAI({
      module: 'analyze_task',
      category: 'highvol',
      messages: [
        { role: 'system', content: getCurrentAIPrompt() },
        { role: 'user', content: userPrompt }
      ],
    });
    
    if (!response.ok) {
      return { success: false, error: 'API调用失败' };
    }
    
    incrementAICallCount();
    
    const data = await response.json();
    if (data.choices && data.choices[0] && data.choices[0].message) {
      // 兼容模型用 ```json 代码围栏包裹、或在 JSON 前后夹带说明文字的情况
      let result = _extractJson(data.choices[0].message.content);

      return {
        success: true,
        task: {
          title: result.title || '',
          description: result.description || '',
          dueDate: result.time?.normalized ? new Date(result.time.normalized).toISOString() : null,
          priority: result.priority || 'medium',
          estimatedDuration: result.is_task ? 60 : 30,
          confidence: result.confidence || 0,
          isAllDay: result.time?.is_all_day || false,
          tags: result.tags || [],
          reason: result.reason || '',
          // v2.1: AI 分析增强 — 识别周期性任务和 AI 小助手任务
          taskType: result.task_type || 'manual',
          recurrence: result.recurrence || null,
          // v3.1: SMART 评估
          smartLevel: result.smart_level || null,
          smartMissing: result.smart_missing || [],
          smartOptimized: result.smart_optimized || false
        }
      };
    }
  } catch (error) {
    console.error('[AI] Task analysis failed:', error);
    return { success: false, error: error.message };
  }
  
  return { success: false, error: '分析失败' };
});

// AI 续写（Tab 补全）
ipcMain.handle('ai-continue-writing', async (event, context) => {
  try {
    if (!canMakeAICall()) {
      return { success: false, error: '每日AI调用次数已达上限，请明天再试' };
    }

    // structured: true（默认）走 LLM 路径，不走 ADP，保证续写文本可靠性
    const { response } = await callAI({
      module: 'continue_writing',
      category: 'highvol',
      messages: [
        { role: 'system', content: '你是一个写作助手。根据用户已写的内容，续写一句话（约15-30字），保持风格和语境一致。只输出续写的那一句话，不要输出任何解释、前缀或标点包裹。不要重复用户已有的内容。' },
        { role: 'user', content: `请根据以下内容续写一句话：\n\n${context}` }
      ],
    });

    if (!response || !response.ok) {
      const errMsg = response?._errorDetail || 'AI服务暂不可用';
      console.error('[AI Continue] Response not ok:', response?.status, errMsg);
      return { success: false, error: errMsg };
    }

    let continuation = '';
    if (response._fullContent) {
      continuation = response._fullContent.trim();
    } else {
      try {
        const data = await response.json();
        continuation = (data.choices?.[0]?.message?.content || '').trim();
      } catch (e) {
        const text = await response.text().catch(() => '');
        continuation = text.trim();
      }
    }

    incrementAICallCount();

    // 清理可能的多余包裹
    continuation = continuation.replace(/^["「『]|["」』]$/g, '').trim();

    if (!continuation) {
      console.warn('[AI Continue] Empty continuation received');
      return { success: false, error: 'AI未返回续写内容' };
    }

    return { success: true, continuation };
  } catch (error) {
    console.error('[AI Continue] Error:', error);
    return { success: false, error: error.message || '续写出错' };
  }
});

ipcMain.handle('analyze-clipboard', async (event, text) => {
  try {
    if (!canMakeAICall()) {
      return { success: false, error: '每日调用次数已达上限' };
    }
    
    const clipboardPrompt = `你是一个**待办事项与有效信息识别AI**，用户：**朱从坤（英文名 Dean）**。

## 一、总体任务
接收用户粘贴的文本，同时做两件事：
1. **识别是否为待办任务（未来要执行的事项）**
2. **识别是否为有效信息（需要保存到记事本）**

## 二、有效信息判定（保存到记事本）
满足任一条件即为**有效信息**，需要保存：
- 文本中包含 **@朱从坤 或 @Dean**（视为分配给我的待办/关注事项）
- 完整描述了**问题、技术特性、产品特性**
- 完整描述了**产品、客户、商机、项目、需求**等业务信息
- 内容语义完整、信息明确、有保存价值

**不保存**（无效信息）：
- 单纯 URL 链接、纯代码片段
- 语义不完整、碎片化、无实质内容的短句
- 普通聊天、感慨、纯新闻资讯、广告、灌水内容

## 三、待办任务判定（is_task=true）

满足以下**任一强信号**即可判定为待办：
- **@提及 + 行动要求**：如"@Dean 你收集一下"、"@XX 安排" → **强制 is_task=true**
- **编号列表 + 行动描述**：如"1）报价审批流程太重... 2）标前评审..." → **强制 is_task=true**

或**同时满足**以下条件：
1. 有**明确或隐含行动动词**：发送、完成、回复、处理、联系、准备、提交、修复、跟进、收集、反馈、整理、梳理、简化、评审、确认、讨论、沟通、优化、推动、落实、执行、部署、汇总、调研、安排等
2. 有**未来时间 / 隐含待办**（明天、下周、周五之前、后续、需要、记得、看看怎么、想想怎么等）
3. 属于**需要执行/跟进/提醒**的事项

**间接待办识别**（重要！）：
- "我们需要整理" → 是待办（隐含"要去做"）
- "大家有问题反馈到XX这里" → 是待办（隐含行动指令）
- "看看怎么简化" → 是待办（隐含需要做简化这件事）
- "找大家收集" → 是待办（明确行动动词+对象）

**不视为任务**：
- 普通聊天、文章段落、感慨评论、新闻资讯
- 纯代码、纯链接、无行动的陈述、纯知识/说明

## 四、输出格式（严格 JSON，无其他文字）

### 1）是任务（且为有效信息）
\`\`\`json
{
  "is_task": true,
  "confidence": 0.0~1.0,
  "title": "≤20字，简短明确",
  "description": "完整描述内容",
  "time": {
    "raw": "原文时间，无则null",
    "normalized": "仅在明确绝对日期时写YYYY-MM-DD HH:MM:SS，否则null",
    "is_all_day": true/false
  },
  "priority": "high/medium/low",
  "tags": ["工作/技术/客户/商机/待办"等],
  "is_valid_info": true,
  "reason": "同时说明：为什么是任务 + 为什么有效"
}
\`\`\`

### 2）不是任务，但属于有效信息
\`\`\`json
{
  "is_task": false,
  "confidence": 0.0~1.0,
  "title": "≤20字，简短概括",
  "description": "完整描述内容",
  "time": {
    "raw": null,
    "normalized": null,
    "is_all_day": false
  },
  "priority": "medium",
  "tags": ["工作/产品/客户/商机"等],
  "is_valid_info": true,
  "reason": "不是任务，但属于有效信息（如包含@朱从坤/@Dean、完整业务/技术描述）"
}
\`\`\`

### 3）既不是任务，也不是有效信息
\`\`\`json
{
  "is_task": false,
  "confidence": 0.0~1.0,
  "title": null,
  "description": null,
  "time": {
    "raw": null,
    "normalized": null,
    "is_all_day": false
  },
  "priority": null,
  "tags": [],
  "is_valid_info": false,
  "reason": "普通聊天/新闻/纯链接/语义不完整/无保存价值"
}
\`\`\`

## 五、硬性规则（必须遵守）
- **只输出纯 JSON**，不要解释、不要 markdown、不要多余文字
- **title 严格 ≤20 字**，能短则短
- **时间不绝对明确时，normalized 强制为 null，禁止编造**
- confidence 必须在 **0–1** 之间，保留 2 位小数
- 遇到 **@朱从坤 / @Dean** → **is_valid_info=true**，并优先视为待办
- 遇到 **@任何人 + 行动要求** → **is_task=true, confidence >= 0.9**
- 遇到 **编号列表（1）2）3）等）+ 行动描述** → **is_task=true, confidence >= 0.85**`;

    const { response } = await callAI({
      module: 'analyze_clipboard',
      category: 'lowvol',
      messages: [
        { role: 'system', content: clipboardPrompt },
        { role: 'user', content: text }
      ],
      fetchOptions: { temperature: 0.3 },
    });
    
    if (!response.ok) {
      return { success: false, error: 'API调用失败' };
    }
    
    incrementAICallCount();
    
    const data = await response.json();
    if (data.choices && data.choices[0] && data.choices[0].message) {
      let result = JSON.parse(data.choices[0].message.content);
      
      // 适配新的prompt返回格式
      return {
        success: true,
        analysis: {
          is_task: result.is_task || false,
          is_valid_info: result.is_valid_info || false,
          confidence: result.confidence || 0,
          reason: result.reason || '',
          title: result.title || null,
          description: result.description || null,
          time: result.time || { raw: null, normalized: null, is_all_day: false },
          priority: result.priority || 'medium',
          tags: result.tags || []
        }
      };
    }
  } catch (error) {
    console.error('[AI] Clipboard analysis failed:', error);
    return { success: false, error: error.message };
  }
  
  return { success: false, error: '分析失败' };
});

// 本地上下文注入：意图分类（Phase 1）
ipcMain.handle('context:classify-intent', async (event, messageText) => {
  try {
    if (!canMakeAICall()) {
      console.log('[Context] AI call limit reached, using fallback');
      return { success: true, classification: null }; // 兜底策略由渲染进程处理
    }

    const classifyPromptPath = path.join(__dirname, 'prompts', 'context-classify.md');
    let classifyPrompt = '';
    try {
      classifyPrompt = fs.readFileSync(classifyPromptPath, 'utf8');
    } catch (e) {
      console.error('[Context] Failed to read classify prompt:', e);
      return { success: true, classification: null };
    }

    // 3 秒超时
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    const { response } = await callAI({
      module: 'context_classify',
      category: 'highvol',
      messages: [
        { role: 'system', content: classifyPrompt },
        { role: 'user', content: messageText }
      ],
      fetchOptions: { temperature: 0.1, signal: controller.signal },
    });

    clearTimeout(timeout);

    if (!response.ok) {
      console.warn('[Context] LLM classify failed, status:', response.status);
      return { success: true, classification: null };
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content || '';

    // 提取 JSON（可能被 markdown 代码块包裹）
    let jsonStr = content;
    const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) jsonStr = jsonMatch[1].trim();

    try {
      const classification = JSON.parse(jsonStr);
      incrementAICallCount();
      console.log('[Context] Intent classified:', classification.intent_summary);
      return { success: true, classification };
    } catch (parseErr) {
      console.warn('[Context] JSON parse failed, content:', content.substring(0, 100));
      incrementAICallCount();
      return { success: true, classification: null };
    }
  } catch (error) {
    if (error.name === 'AbortError') {
      console.warn('[Context] Classify timed out (3s), using fallback');
      return { success: true, classification: null };
    }
    console.error('[Context] Classify error:', error);
    return { success: true, classification: null };
  }
});

ipcMain.handle('optimize-clipboard-prompt', async (event, feedback) => {
  try {
    const currentPrompt = getSetting('clipboard_prompt') || '';
    
    const optimizePrompt = `你是一个Prompt优化专家。根据用户的反馈，优化以下剪切板识别Prompt：

当前Prompt：
${currentPrompt}

用户反馈：
${feedback}

请返回优化后的完整Prompt，保持原有格式和结构，但根据反馈调整判断逻辑。`;

    if (!canMakeAICall()) {
      return { success: false, error: '每日调用次数已达上限' };
    }
    
    const { response } = await callAI({
      module: 'optimize_prompt',
      category: 'lowvol',
      messages: [
        { role: 'user', content: optimizePrompt }
      ],
      fetchOptions: { temperature: 0.5 },
    });
    
    if (!response.ok) {
      return { success: false, error: 'API调用失败' };
    }
    
    incrementAICallCount();
    
    const data = await response.json();
    if (data.choices && data.choices[0] && data.choices[0].message) {
      const optimizedPrompt = data.choices[0].message.content;
      setSetting('clipboard_prompt', optimizedPrompt);
      
      return { success: true, prompt: optimizedPrompt };
    }
  } catch (error) {
    console.error('[AI] Prompt optimization failed:', error);
    return { success: false, error: error.message };
  }
  
  return { success: false, error: '优化失败' };
});

ipcMain.handle('add-to-calendar', async (event, task) => {
  try {
    return await addToCalendar(task);
  } catch (e) {
    console.error('[Calendar] add-to-calendar 异常:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('remove-from-calendar', async (event, taskTitle) => {
  try {
    return await removeFromCalendar(taskTitle);
  } catch (e) {
    console.error('[Calendar] remove-from-calendar 异常:', e);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('show-notification', async (event, title, body) => {
  showNotification(title, body);
  // 桌面宠物只读订阅：白名单识别日历/到期提醒与番茄钟完成（不读正文，只取短标题）
  try {
    const text = `${title || ''} ${body || ''}`;
    if (/到期|逾期|即将|日历|提醒/.test(text)) {
      petNotify('reminder', String(title || '有一条提醒'));
    } else if (/番茄钟/.test(text) && /完成/.test(text)) {
      petHappy('pomodoro-complete', '番茄钟完成，休息一下吧');
    }
  } catch (_) {}
  return { success: true };
});

// 查询窗口是否聚焦/可见（用于 AI 完成提醒决策）
ipcMain.handle('window:get-focus-state', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { focused: false, visible: false, minimized: false, appFocused: false };
  }
  // 对 macOS 特别处理：app.isFocused() 比 window.isFocused() 更可靠
  // 当应用本身没有聚焦（用户切到其他 App），是真的"切走"了
  let appFocused = true;
  try {
    if (process.platform === 'darwin' && app.isHidden) {
      appFocused = !app.isHidden();
    }
    // 检查应用级 focused 状态
    const focusedWindow = require('electron').BrowserWindow.getFocusedWindow();
    appFocused = !!focusedWindow;
  } catch {}
  return {
    focused: mainWindow.isFocused(),
    visible: mainWindow.isVisible(),
    minimized: mainWindow.isMinimized(),
    appFocused: appFocused
  };
});

// 闪烁应用图标 / Dock 弹跳（点击系统通知后立即聚焦窗口）
ipcMain.handle('window:flash-attention', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false };
  try {
    if (process.platform === 'darwin') {
      // macOS: dock bounce
      app.dock?.bounce?.('informational');
    } else if (process.platform === 'win32') {
      // Windows: 任务栏闪烁
      mainWindow.flashFrame(true);
      setTimeout(() => mainWindow?.flashFrame?.(false), 5000);
    }
    return { success: true };
  } catch (e) {
    console.warn('[Window] flash-attention failed:', e.message);
    return { success: false, error: e.message };
  }
});

// 用户点击系统通知 → 聚焦窗口
ipcMain.handle('window:focus', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false };
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return { success: true };
});

ipcMain.handle('get-clipboard-text', async () => {
  return clipboard.readText();
});

ipcMain.handle('write-clipboard-text', async (event, text) => {
  clipboard.writeText(text);
  return true;
});

// 获取AI每日调用统计
ipcMain.handle('get-ai-stats', async () => {
  initAICallCount();
  const count = parseInt(getSetting(AI_CALLS_KEY) || '0');
  const today = new Date().toISOString().split('T')[0];
  return {
    count,
    limit: AI_DAILY_LIMIT,
    date: today
  };
});

// 获取AI Prompt配置
ipcMain.handle('get-ai-prompt', async () => {
  return getSetting('ai_prompt') || DEFAULT_AI_PROMPT;
});

// 设置AI Prompt配置
ipcMain.handle('set-ai-prompt', async (event, prompt) => {
  setSetting('ai_prompt', prompt);
  return { success: true };
});

// 重置AI Prompt为默认
ipcMain.handle('reset-ai-prompt', async () => {
  setSetting('ai_prompt', '');
  return { success: true, prompt: DEFAULT_AI_PROMPT };
});

// 设置AI每日调用限制
ipcMain.handle('set-ai-daily-limit', async (event, limit) => {
  setAIDailyLimit(limit);
  return { success: true, limit: AI_DAILY_LIMIT };
});

// API配置相关
ipcMain.handle('get-api-config', async () => {
  const config = getAPIConfig();
  const highVolConfig = getHighVolLLMConfig();
  return {
    baseUrl: config.baseUrl,
    model: config.model,
    dailyLimit: config.dailyLimit,
    isCustomKey: config.isCustomKey,
    fromServer: authState.isLoggedIn && !!remoteConfig?.api && !authState.forceLocalConfig,
    forceLocalConfig: authState.forceLocalConfig || false,
    // 大用量 LLM 配置
    highvolBaseUrl: highVolConfig.baseUrl,
    highvolModel: highVolConfig.model,
    highvolApiKeySet: !!highVolConfig.apiKey,
    // 全局 AI 模式
    globalAIMode: getGlobalAIMode(),
  };
});

ipcMain.handle('set-api-config', async (event, config) => {
  if (config.apiKey !== undefined) {
    setSetting('api_key', config.apiKey || '');
  }
  if (config.baseUrl !== undefined) {
    setSetting('api_base_url', config.baseUrl || '');
  }
  if (config.model !== undefined) {
    setSetting('api_model', config.model || '');
  }
  if (config.dailyLimit) {
    setSetting('api_daily_limit', config.dailyLimit.toString());
  }
  // 大用量 LLM 配置（支持清空：空字符串也写入，让 getHighVolLLMConfig 正确回退）
  if (config.highvolApiKey !== undefined) {
    setSetting('highvol_api_key', config.highvolApiKey || '');
  }
  if (config.highvolBaseUrl !== undefined) {
    setSetting('highvol_base_url', config.highvolBaseUrl || '');
  }
  if (config.highvolModel !== undefined) {
    setSetting('highvol_model', config.highvolModel || '');
  }
  // LLM 配置是 dsh key/model/baseURL 的退阶来源：保存后同步重启 dsh 运行态（防抖）
  await dshConfigSync.applyConfigChange();
  return { success: true };
});

// 全局 AI 模式控制
ipcMain.handle('get-global-ai-mode', async () => {
  return { mode: getGlobalAIMode() };
});

ipcMain.handle('set-global-ai-mode', async (event, mode) => {
  const result = setGlobalAIMode(mode);
  if (result) {
    // 通知所有窗口模式已更新
    if (mainWindow) {
      mainWindow.webContents.send('global-ai-mode-changed', mode);
    }
  }
  return { success: result, mode: getGlobalAIMode() };
});

// ============ Claude Code 模式（v2.7）============

// 获取 CC 配置（合并默认值与用户设置）
function getCCConfig() {
  const userDataPath = app.getPath('userData');
  let envVars = [];
  try {
    envVars = JSON.parse(getSetting('cc_env_vars') || '[]');
  } catch (_) { envVars = []; }
  return {
    baseUrl: getSetting('cc_base_url') || DEFAULT_CC_CONFIG.baseUrl,
    authToken: getSetting('cc_auth_token') || DEFAULT_CC_CONFIG.authToken,
    model: getSetting('cc_model') || DEFAULT_CC_CONFIG.model,
    allowedTools: (() => {
      let tools = getSetting('cc_allowed_tools') || DEFAULT_CC_CONFIG.allowedTools;
      // 迁移：确保 Bash/Write/Edit 在允许列表中
      const toolsList = tools.split(',').map(t => t.trim()).filter(Boolean);
      for (const t of ['Bash', 'Write', 'Edit']) {
        if (!toolsList.includes(t)) toolsList.push(t);
      }
      const migrated = toolsList.join(',');
      if (migrated !== tools) {
        setSetting('cc_allowed_tools', migrated);
        console.log(`[CC] Migrated allowedTools: ${tools} → ${migrated}`);
      }
      return migrated;
    })(),
    permissionMode: getSetting('cc_permission_mode') || DEFAULT_CC_CONFIG.permissionMode,
    maxTurns: parseInt(getSetting('cc_max_turns')) || DEFAULT_CC_CONFIG.maxTurns,
    defaultWorkdir: getSetting('cc_default_workdir') || path.join(userDataPath, 'cc-workspace'),
    envVars,
    // OpenRouter 配置
    openRouterApiKey: getSetting('cc_openrouter_api_key') || '',
    openRouterBaseUrl: getSetting('cc_openrouter_base_url') || 'https://openrouter.ai/api/v1',
    openRouterDefaultModel: getSetting('cc_openrouter_default_model') || '',
  };
}

// CC 流式调用状态
let ccAbortController = null;
let ccCurrentSessionId = null;
let ccHasText = false; // 是否收到过文本增量
let ccMemorySyncTimer = null; // 记忆定时同步定时器

/**
 * 生成 CLAUDE.md 内容（从 memora 记忆库提取摘要）
 * CC SDK 子进程启动时会自动读取 cwd/CLAUDE.md 作为跨 session 记忆
 */
function generateCLAUDEMd() {
  if (!memoryStore) return '';

  const memories = memoryStore.getMemories({ limit: 100 });
  if (memories.length === 0) return '';

  // 按类型和业务分类分组
  const grouped = {};
  for (const m of memories) {
    const bizCat = m.business_category || 'other';
    const type = m.type || 'short';
    const key = `${bizCat}/${type}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(m.content);
  }

  // 构建分类摘要
  const categoryLabels = {
    'work/short': '💼 工作短期记忆',
    'work/long': '💼 工作长期记忆',
    'personal/short': '🏠 个人短期记忆',
    'personal/long': '🏠 个人长期记忆',
    'study/short': '📚 学习短期记忆',
    'study/long': '📚 学习长期记忆',
    'other/short': '📝 其他短期记忆',
    'other/long': '📝 其他长期记忆',
  };

  let sections = [];
  for (const [key, contents] of Object.entries(grouped)) {
    const label = categoryLabels[key] || key;
    // 每类最多保留 15 条，避免 CLAUDE.md 过长
    const items = contents.slice(0, 15).map((c, i) => `${i + 1}. ${c}`).join('\n');
    sections.push(`### ${label}\n${items}`);
  }

  const stats = memoryStore.getStats();
  const now = new Date().toLocaleString('zh-CN');

  return `# Memora 记忆上下文

> 本文件由 Memora 自动生成，为 Claude Code 提供跨会话记忆。
> 最后更新：${now} | 记忆总数：${stats.total || memories.length}

## 用户记忆摘要

${sections.join('\n\n')}

## 指导原则

- 以上记忆来自用户日常使用 Memora 的积累，请在对话中参考这些上下文
- 当用户提到相关信息时，主动关联记忆中的内容
- 如果对话中产生新的重要信息，请在回复末尾用 \`[MEMORY: 记忆内容]\` 标记，Memora 会自动提取保存
`;
}

/**
 * 将 CLAUDE.md 写入 CC 工作目录
 */
function syncCLAUDEMdToCC(workdir) {
  try {
    const config = getCCConfig();
    const ccWorkdir = workdir || config.defaultWorkdir;
    const claudeMdPath = path.join(ccWorkdir, 'CLAUDE.md');
    const content = generateCLAUDEMd();
    if (content) {
      fs.writeFileSync(claudeMdPath, content, 'utf-8');
      console.log(`[CC] CLAUDE.md synced to ${claudeMdPath} (${content.length} chars)`);
    }
  } catch (e) {
    console.error('[CC] Failed to sync CLAUDE.md:', e.message);
  }
}

/**
 * 从 CC 对话结果中提取记忆标记 [MEMORY: ...] 并存入 memora 记忆库
 */
function extractMemoryFromCCResult(resultText) {
  if (!resultText || !memoryStore) return [];

  const memoryRegex = /\[MEMORY:\s*([^\]]+)\]/g;
  const extracted = [];
  let match;
  while ((match = memoryRegex.exec(resultText)) !== null) {
    const content = match[1].trim();
    if (content) {
      const memory = memoryStore.addMemory({
        content,
        type: 'short',
        business_category: 'other',
        source: 'claude_code',
      });
      extracted.push(memory);
      console.log(`[CC] Memory extracted from CC result: ${content.substring(0, 50)}...`);
    }
  }
  return extracted;
}

/**
 * 启动定时记忆同步（每天晚上 22 点 + 每次 CC 对话前）
 * 注：凌晨 4 点用户可能已关闭客户端，改为晚上 22 点（用户通常在使用）
 */
function startCCMemorySync() {
  if (ccMemorySyncTimer) clearInterval(ccMemorySyncTimer);
  // 每 30 分钟检查一次，晚上 22 点执行整理
  ccMemorySyncTimer = setInterval(() => {
    const now = new Date();
    if (now.getHours() === 22 && now.getMinutes() < 30) {
      console.log('[CC] Daily memory sync triggered (22:00)');
      syncCLAUDEMdToCC();
    }
  }, 30 * 60 * 1000);
}

ipcMain.handle('cc:get-config', async () => {
  const config = getCCConfig();
  // 确保迁移已执行
  migrateOldCCConfig();
  return {
    baseUrl: config.baseUrl,
    model: config.model,
    allowedTools: config.allowedTools,
    permissionMode: config.permissionMode,
    maxTurns: config.maxTurns,
    defaultWorkdir: config.defaultWorkdir,
    envVars: config.envVars,
    authTokenConfigured: !!config.authToken,
    // OpenRouter
    openRouterApiKey: config.openRouterApiKey ? '***configured***' : '',
    openRouterBaseUrl: config.openRouterBaseUrl,
    openRouterDefaultModel: config.openRouterDefaultModel,
    openRouterProxyPort: anthropicProxyPort,
    // 供应商列表 — 返回所有供应商（含未配置），设置面板需要显示全部
    providers: Object.values(PROVIDER_REGISTRY).map(p => {
      const providerConfig = getProviderConfig(p.id);
      const fields = p.fields.map(f => {
        const fieldData = {
          ...f,
          value: providerConfig[f.key] || f.default || '',
        };
        // 模型字段：如果有 AI 解析保存的模型列表，用它覆盖默认 options
        if (f.key === 'model') {
          const savedModels = getSetting(`cc_provider_${p.id}_models`);
          if (savedModels) {
            try {
              const parsed = JSON.parse(savedModels);
              if (Array.isArray(parsed) && parsed.length > 0) {
                fieldData.options = parsed;
              }
            } catch (_) {}
          }
        }
        return fieldData;
      });
      return {
        id: p.id,
        name: p.name,
        shortName: p.shortName,
        region: p.region,
        type: p.type,
        icon: p.icon,
        configured: isProviderConfigured(p.id),
        config: providerConfig,
        fields,
      };
    }),
    activeProvider: getSetting('cc_active_provider') || 'volcano',
  };
});

ipcMain.handle('cc:set-config', async (event, config) => {
  if (config.baseUrl !== undefined) setSetting('cc_base_url', config.baseUrl);
  if (config.authToken !== undefined) setSetting('cc_auth_token', config.authToken);
  if (config.model !== undefined) setSetting('cc_model', config.model);
  if (config.allowedTools !== undefined) setSetting('cc_allowed_tools', config.allowedTools);
  if (config.permissionMode !== undefined) setSetting('cc_permission_mode', config.permissionMode);
  if (config.maxTurns !== undefined) setSetting('cc_max_turns', config.maxTurns);
  if (config.defaultWorkdir !== undefined) setSetting('cc_default_workdir', config.defaultWorkdir);
  if (config.envVars !== undefined) setSetting('cc_env_vars', JSON.stringify(config.envVars));
  // OpenRouter 配置
  if (config.openRouterApiKey !== undefined) setSetting('cc_openrouter_api_key', config.openRouterApiKey);
  if (config.openRouterBaseUrl !== undefined) setSetting('cc_openrouter_base_url', config.openRouterBaseUrl);
  if (config.openRouterDefaultModel !== undefined) setSetting('cc_openrouter_default_model', config.openRouterDefaultModel);
  // 供应商配置
  if (config.providers) {
    for (const [providerId, providerConfig] of Object.entries(config.providers)) {
      const provider = PROVIDER_REGISTRY[providerId];
      if (!provider) continue;
      for (const field of provider.fields) {
        if (providerConfig[field.key] !== undefined) {
          setSetting(`cc_provider_${providerId}_${field.key}`, providerConfig[field.key]);
        }
      }
      if (providerConfig.enabled !== undefined) {
        setSetting(`cc_provider_${providerId}_enabled`, providerConfig.enabled ? 'true' : 'false');
      }
    }
  }
  if (config.activeProvider !== undefined) {
    setSetting('cc_active_provider', config.activeProvider);
  }
  return { success: true };
});

// ─── 供应商管理 IPC ───

ipcMain.handle('cc:get-providers', async () => {
  migrateOldCCConfig();
  return {
    providers: getAvailableProviders().map(p => ({
      id: p.id,
      name: p.name,
      shortName: p.shortName,
      region: p.region,
      type: p.type,
      icon: p.icon,
      fields: p.fields.map(f => {
        const fieldData = {
          ...f,
          value: getSetting(`cc_provider_${p.id}_${f.key}`) || f.default || '',
        };
        // 模型字段：如果有 AI 解析保存的模型列表，用它覆盖默认 options
        if (f.key === 'model') {
          const savedModels = getSetting(`cc_provider_${p.id}_models`);
          if (savedModels) {
            try {
              const parsed = JSON.parse(savedModels);
              if (Array.isArray(parsed) && parsed.length > 0) {
                fieldData.options = parsed;
              }
            } catch (_) {}
          }
        }
        return fieldData;
      }),
      configured: isProviderConfigured(p.id),
      enabled: getSetting(`cc_provider_${p.id}_enabled`) === 'true',
    })),
    activeProvider: getSetting('cc_active_provider') || 'volcano',
  };
});

// AI 解析模型列表 — 用户粘贴模型说明文本，AI 提取为 [{value, label}]
ipcMain.handle('cc:parse-models', async (event, { providerId, text }) => {
  if (!text || !text.trim()) {
    return { success: false, error: '请先粘贴模型列表文本' };
  }

  const parsePrompt = `你是一个模型列表解析助手。用户会粘贴大模型平台提供的模型说明文本（可能包含模型名称、描述、注意事项等）。
请从中提取每个模型的信息，生成 JSON 数组，每个元素格式为：
{"value": "模型ID", "label": "模型名称（简短描述）"}

规则：
1. value 使用小写+连字符格式（如 doubao-seed-2.0-code）
2. label 包含模型名称和简短特征描述（如 "Doubao-Seed-2.0-Code（代码+多模态）"）
3. 如果文本中提到"即将下线"或类似表述，在 label 中标注
4. 如果文本中提到"额度消耗快"或类似注意事项，在 label 中标注
5. 忽略纯说明性文字（如"说明"、"注意"开头的段落），只提取模型条目
6. 只输出纯 JSON 数组，不要解释、不要 markdown 代码块

示例输入：
Auto
默认选择。智能调度模型。
Doubao-Seed-2.0-Code
支持多模态视觉理解。代码能力强化。

示例输出：
[{"value":"auto","label":"Auto（智能调度）"},{"value":"doubao-seed-2.0-code","label":"Doubao-Seed-2.0-Code（代码+多模态）"}]`;

  try {
    const { response } = await callAI({
      module: 'parse_models',
      category: 'lowvol',
      messages: [
        { role: 'system', content: parsePrompt },
        { role: 'user', content: text },
      ],
      fetchOptions: { temperature: 0.1 },
    });

    if (!response || !response.ok) {
      return { success: false, error: 'AI 解析失败，请检查 LLM 配置' };
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content || '';

    // 提取 JSON 数组（容错：可能被 markdown 包裹）
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      return { success: false, error: 'AI 未返回有效的模型列表' };
    }

    let models;
    try {
      models = JSON.parse(jsonMatch[0]);
    } catch (e) {
      return { success: false, error: 'AI 返回的 JSON 格式无效' };
    }

    if (!Array.isArray(models) || models.length === 0) {
      return { success: false, error: '未解析到任何模型' };
    }

    // 校验格式
    for (const m of models) {
      if (!m.value || !m.label) {
        return { success: false, error: '模型格式不正确，缺少 value 或 label' };
      }
    }

    // 保存解析结果
    setSetting(`cc_provider_${providerId}_models`, JSON.stringify(models));
    console.log(`[CC] Parsed ${models.length} models for provider ${providerId}`);

    return { success: true, models };
  } catch (e) {
    console.error('[CC] Parse models error:', e);
    return { success: false, error: `解析失败: ${e.message}` };
  }
});

ipcMain.handle('cc:test-provider', async (event, { providerId }) => {
  const provider = PROVIDER_REGISTRY[providerId];
  if (!provider) return { success: false, error: '未知的供应商' };

  const config = getProviderConfig(providerId);
  if (!isProviderConfigured(providerId)) {
    return { success: false, error: `${provider.name} 尚未配置完成` };
  }

  try {
    if (provider.type === 'direct') {
      // 直连模式：发一个简单的 Anthropic Messages API 请求测试
      const baseUrl = config.baseUrl.replace(/\/+$/, '');
      const authToken = config.authToken || config.apiKey;
      const model = config.model;

      const resp = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': authToken,
          'anthropic-version': '2023-06-01',
          'Authorization': `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 10,
          messages: [{ role: 'user', content: 'Hi' }],
        }),
      });

      if (resp.ok) {
        return { success: true, message: `${provider.name} 连接成功 ✓` };
      } else {
        const errText = await resp.text();
        return { success: false, error: `HTTP ${resp.status}: ${errText.substring(0, 200)}` };
      }
    } else if (provider.type === 'proxy') {
      // 代理模式：测试 OpenAI 兼容端点
      const baseUrl = config.baseUrl.replace(/\/+$/, '');
      const apiKey = config.apiKey;
      const resp = await fetch(`${baseUrl}/models`, {
        headers: { 'Authorization': `Bearer ${apiKey}` },
      });
      if (resp.ok) {
        return { success: true, message: `${provider.name} 连接成功 ✓` };
      } else {
        return { success: false, error: `HTTP ${resp.status}` };
      }
    }
  } catch (e) {
    return { success: false, error: e.message };
  }
  return { success: false, error: '未知错误' };
});

// CC 选择工作目录（系统目录选择器）
ipcMain.handle('cc:pick-directory', async () => {
  try {
    const { dialog } = require('electron');
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择 Claude Code 工作目录',
    });
    if (result.canceled || !result.filePaths.length) {
      return { success: false, canceled: true };
    }
    const dirPath = result.filePaths[0];
    return { success: true, path: dirPath, name: path.basename(dirPath) };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ============ CC 环境检测 ============

/**
 * 检测 CC 工作目录的运行时环境
 * 检查 Python/Node/Java/Go/Rust/git 等常见工具是否可用，返回版本和路径
 */
ipcMain.handle('cc:check-env', async (_event, workdir) => {
  const { execFile } = require('child_process');
  const config = getCCConfig();
  const ccWorkdir = workdir || config.defaultWorkdir;

  const tools = [
    { name: 'Python3', cmd: 'python3', args: ['--version'], category: 'python', install: { brew: 'python@3.12', desc: 'Python 3 解释器' } },
    { name: 'Python', cmd: 'python', args: ['--version'], category: 'python', install: null },
    { name: 'pip3', cmd: 'pip3', args: ['--version'], category: 'python', install: { brew: 'python@3.12', desc: 'pip3 随 Python 3 安装' } },
    { name: 'pip', cmd: 'pip', args: ['--version'], category: 'python', install: null },
    { name: 'uv', cmd: 'uv', args: ['--version'], category: 'python', install: { brew: 'uv', desc: '极速 Python 包管理器' } },
    { name: 'conda', cmd: 'conda', args: ['--version'], category: 'python', install: { brew: '--cask miniconda', desc: 'Conda 环境管理器' } },
    { name: 'Node.js', cmd: 'node', args: ['--version'], category: 'node', install: { brew: 'node', desc: 'Node.js 运行时' } },
    { name: 'npm', cmd: 'npm', args: ['--version'], category: 'node', install: { brew: 'node', desc: 'npm 随 Node.js 安装' } },
    { name: 'pnpm', cmd: 'pnpm', args: ['--version'], category: 'node', install: { brew: 'pnpm', desc: '快速磁盘节省型包管理器' } },
    { name: 'yarn', cmd: 'yarn', args: ['--version'], category: 'node', install: { brew: 'yarn', desc: 'Yarn 包管理器' } },
    { name: 'bun', cmd: 'bun', args: ['--version'], category: 'node', install: { brew: 'oven-sh/bun/bun', desc: 'Bun 全栈运行时' } },
    { name: 'Java', cmd: 'java', args: ['-version'], category: 'java', install: { brew: 'openjdk@21', desc: 'OpenJDK 21' } },
    { name: 'Go', cmd: 'go', args: ['version'], category: 'go', install: { brew: 'go', desc: 'Go 语言工具链' } },
    { name: 'Rust (cargo)', cmd: 'cargo', args: ['--version'], category: 'rust', install: { brew: 'rustup', desc: 'Rust 工具链管理器' } },
    { name: 'Git', cmd: 'git', args: ['--version'], category: 'vcs', install: { brew: 'git', desc: '版本控制系统' } },
    { name: 'curl', cmd: 'curl', args: ['--version'], category: 'net', install: { brew: 'curl', desc: 'HTTP 请求工具' } },
    { name: 'jq', cmd: 'jq', args: ['--version'], category: 'util', install: { brew: 'jq', desc: '命令行 JSON 处理器' } },
    { name: 'sqlite3', cmd: 'sqlite3', args: ['--version'], category: 'db', install: { brew: 'sqlite', desc: 'SQLite 数据库' } },
    { name: 'make', cmd: 'make', args: ['--version'], category: 'build', install: { brew: 'make', desc: '构建工具' } },
    { name: 'gcc', cmd: 'gcc', args: ['--version'], category: 'build', install: { brew: 'gcc', desc: 'GNU 编译器' } },
  ];

  function checkTool(tool) {
    return new Promise((resolve) => {
      execFile(tool.cmd, tool.args, { cwd: ccWorkdir, timeout: 5000, env: process.env }, (err, stdout, stderr) => {
        if (err) {
          resolve({ ...tool, available: false, version: '', path: '' });
        } else {
          // java -version 输出到 stderr
          const output = (stdout + stderr).trim().split('\n')[0];
          resolve({ ...tool, available: true, version: output, path: '' });
        }
      });
    });
  }

  // 并行检测所有工具
  const results = await Promise.all(tools.map(checkTool));

  // 按类别分组
  const grouped = {};
  for (const r of results) {
    if (!grouped[r.category]) grouped[r.category] = [];
    grouped[r.category].push(r);
  }

  // 检测重要环境变量
  const envVars = {};
  const importantVars = [
    'PYTHONPATH', 'VIRTUAL_ENV', 'PIP_INDEX_URL',
    'NODE_PATH', 'npm_config_registry', 'NVM_DIR',
    'JAVA_HOME', 'GOPATH', 'GOROOT',
    'CARGO_HOME', 'RUSTUP_HOME',
    'PKG_CONFIG_PATH', 'LIBRARY_PATH', 'DYLD_LIBRARY_PATH',
    'SHELL', 'TMPDIR', 'LANG', 'TERM',
  ];
  for (const key of importantVars) {
    if (process.env[key]) envVars[key] = process.env[key];
  }

  return {
    success: true,
    workdir: ccWorkdir,
    tools: results,
    grouped,
    envVars,
    platform: process.platform,
  };
});

/**
 * 一键安装缺失工具（macOS 用 Homebrew，Linux 用 apt）
 * 通过 SSE 流式推送安装进度到前端
 */
ipcMain.handle('cc:install-tool', async (event, { toolName, brewPackage, workdir }) => {
  const platform = process.platform;
  const ccWorkdir = workdir || getCCConfig().defaultWorkdir;

  // 检查 Homebrew 是否安装（macOS）
  let hasBrew = false;
  if (platform === 'darwin') {
    try {
      require('child_process').execSync('which brew', { timeout: 3000 });
      hasBrew = true;
    } catch (_) {}
  }

  let cmd, args, env;
  if (platform === 'darwin' && hasBrew) {
    // macOS: 使用 Homebrew
    cmd = 'brew';
    args = ['install', ...brewPackage.split(' ')];
    env = process.env;
  } else if (platform === 'darwin' && !hasBrew) {
    // macOS 无 brew：先安装 Homebrew
    return {
      success: false,
      error: '未检测到 Homebrew。请先安装 Homebrew：在终端运行 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"',
      needBrew: true,
    };
  } else if (platform === 'linux') {
    // Linux: 使用 apt（Ubuntu/Debian）
    const aptMap = {
      'python@3.12': 'python3 python3-pip',
      'python@3.11': 'python3 python3-pip',
      'uv': 'python3-pip',
      'node': 'nodejs npm',
      'pnpm': 'npm',
      'yarn': 'npm',
      'openjdk@21': 'default-jdk',
      'go': 'golang',
      'rustup': 'rustc cargo',
      'git': 'git',
      'jq': 'jq',
      'sqlite': 'sqlite3',
      'make': 'make',
      'gcc': 'gcc',
    };
    const aptPackage = aptMap[brewPackage] || brewPackage;
    cmd = 'sudo';
    args = ['apt-get', 'install', '-y', ...aptPackage.split(' ')];
    env = process.env;
  } else {
    return {
      success: false,
      error: `暂不支持平台 ${platform} 的一键安装，请手动安装 ${toolName}`,
    };
  }

  // 流式执行安装命令
  const { spawn } = require('child_process');
  const child = spawn(cmd, args, { cwd: ccWorkdir, env, shell: false });

  let stdoutBuf = '';
  let stderrBuf = '';

  child.stdout.on('data', (data) => {
    const text = data.toString();
    stdoutBuf += text;
    // 推送安装进度到前端
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cc:install-progress', { toolName, stream: 'stdout', data: text });
    }
  });

  child.stderr.on('data', (data) => {
    const text = data.toString();
    stderrBuf += text;
    // brew/apt 进度信息走 stderr
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('cc:install-progress', { toolName, stream: 'stderr', data: text });
    }
  });

  return new Promise((resolve) => {
    child.on('close', (code) => {
      const success = code === 0;
      resolve({
        success,
        toolName,
        exitCode: code,
        stdout: stdoutBuf.slice(-2000),
        stderr: stderrBuf.slice(-2000),
        message: success ? `${toolName} 安装成功` : `${toolName} 安装失败 (exit ${code})`,
      });
    });

    child.on('error', (err) => {
      resolve({
        success: false,
        toolName,
        error: err.message,
        message: `${toolName} 安装异常: ${err.message}`,
      });
    });
  });
});

// ============ MCP 连接器管理 ============

// 危险命令黑名单（stdio 类型连接器）
const DANGEROUS_COMMANDS = ['rm', 'mv', 'dd', 'mkfs', 'fdisk', 'shred', 'chmod', 'chown', 'kill', 'killall'];

function getConnectors() {
  try {
    return JSON.parse(getSetting('mcp_connectors') || '[]');
  } catch (_) { return []; }
}

function saveConnectors(connectors) {
  setSetting('mcp_connectors', JSON.stringify(connectors));
}

function validateConnector(conn) {
  if (!conn.name || !conn.name.trim()) return '连接器名称不能为空';
  if (!['stdio', 'sse', 'http'].includes(conn.type)) return '类型必须是 stdio / sse / http';
  if (conn.type === 'stdio') {
    if (!conn.config?.command?.trim()) return 'stdio 类型必须填写 command';
    const cmd = conn.config.command.trim();
    const baseCmd = cmd.split(/\s+/)[0];
    if (DANGEROUS_COMMANDS.includes(baseCmd)) return `禁止的危险命令: ${baseCmd}`;
  } else {
    if (!conn.config?.url?.trim()) return `${conn.type} 类型必须填写 URL`;
    try { new URL(conn.config.url); } catch { return 'URL 格式无效'; }
  }
  return null;
}

// 连接器列表
ipcMain.handle('connector:list', async (event, params) => {
  const connectors = getConnectors();
  if (params?.enabledOnly) return connectors.filter(c => c.enabled);
  return connectors;
});

// 添加或更新连接器
ipcMain.handle('connector:save', async (event, connector) => {
  const err = validateConnector(connector);
  if (err) return { success: false, error: err };

  const connectors = getConnectors();
  if (connector.id) {
    // 更新
    const idx = connectors.findIndex(c => c.id === connector.id);
    if (idx === -1) return { success: false, error: '连接器不存在' };
    connectors[idx] = { ...connectors[idx], ...connector, updated_at: new Date().toISOString() };
  } else {
    // 新增
    connector.id = `conn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    connector.created_at = new Date().toISOString();
    connector.updated_at = connector.created_at;
    connectors.push(connector);
  }
  saveConnectors(connectors);
  return { success: true, connector: connector.id ? connectors.find(c => c.id === connector.id) : connector };
});

// 删除连接器
ipcMain.handle('connector:delete', async (event, { id }) => {
  const connectors = getConnectors();
  const filtered = connectors.filter(c => c.id !== id);
  if (filtered.length === connectors.length) return { success: false, error: '连接器不存在' };
  saveConnectors(filtered);
  return { success: true };
});

// 启用/禁用连接器
ipcMain.handle('connector:toggle', async (event, { id, enabled }) => {
  const connectors = getConnectors();
  const conn = connectors.find(c => c.id === id);
  if (!conn) return { success: false, error: '连接器不存在' };
  conn.enabled = enabled;
  conn.updated_at = new Date().toISOString();
  saveConnectors(connectors);
  return { success: true };
});

// Agent Plan AFP 用量查询
ipcMain.handle('ark:get-afp-usage', async (event, providerId) => {
  const pid = providerId || 'volcano_agent';
  const config = getProviderConfig(pid);
  if (!config.authToken) return { success: false, error: 'API Key 未配置' };

  try {
    // 火山方舟用量查询 API（具体 endpoint 购买后确认）
    const url = config.baseUrl.replace(/\/+$/, '') + '/usage';
    const resp = await fetch(url, {
      headers: {
        'x-api-key': config.authToken,
        'anthropic-version': '2023-06-01',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (resp.ok) {
      const data = await resp.json();
      return {
        success: true,
        plan: data.plan || 'unknown',
        totalAFP: data.total_afp || 0,
        usedAFP: data.used_afp || 0,
        remainingAFP: data.remaining_afp || 0,
        resetDate: data.reset_date || '',
      };
    }
    return { success: false, error: `HTTP ${resp.status}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('cc:new-session', async () => {
  ccCurrentSessionId = null;
  return { success: true };
});

// 手动同步 CC 记忆（生成 CLAUDE.md）
ipcMain.handle('cc:sync-memory', async () => {
  try {
    syncCLAUDEMdToCC();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('cc:stop', async () => {
  if (ccAbortController) {
    ccAbortController.abort();
    ccAbortController = null;
  }
  // v3.1: 同时清理任务控制器
  for (const [id, ctrl] of taskControllers) {
    try { ctrl.abort(); } catch (_) {}
  }
  taskControllers.clear();
  return { success: true };
});

// 测试 CC 连接（轻量请求验证 endpoint + key + model）
ipcMain.handle('cc:test-connection', async (event, params) => {
  const config = getCCConfig();
  const baseUrl = params?.baseUrl || config.baseUrl;
  const authToken = params?.authToken || config.authToken;
  const model = params?.model || config.model;

  if (!baseUrl || !authToken || !model) {
    return { ok: false, error: '缺少必要参数：Base URL、Auth Token、模型名称' };
  }

  const startTime = Date.now();
  try {
    // Coding Plan 兼容 Anthropic Messages API
    const url = baseUrl.replace(/\/+$/, '') + '/v1/messages';
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': authToken,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 5,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    const latency = Date.now() - startTime;
    if (response.ok) {
      const data = await response.json();
      const content = data.content?.[0]?.text || '';
      return { ok: true, latency, model: data.model || model, content: content.substring(0, 50) };
    } else {
      const errText = await response.text().catch(() => '');
      let errorMsg = `HTTP ${response.status}`;
      try {
        const errJson = JSON.parse(errText);
        errorMsg = errJson.error?.message || errJson.message || errorMsg;
      } catch (_) {
        errorMsg += `: ${errText.substring(0, 200)}`;
      }
      return { ok: false, error: errorMsg, latency, httpStatus: response.status };
    }
  } catch (err) {
    return { ok: false, error: err.message, latency: Date.now() - startTime };
  }
});

// CC 流式调用（核心）
// OpenRouter: 获取模型列表
ipcMain.handle('cc:openrouter-get-models', async () => {
  const apiKey = getSetting('cc_openrouter_api_key');
  const baseUrl = getSetting('cc_openrouter_base_url') || 'https://openrouter.ai/api/v1';
  if (!apiKey) {
    return { success: false, error: 'OpenRouter API Key 未配置' };
  }
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { 'Authorization': `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return { success: false, error: `HTTP ${response.status}: ${errText.substring(0, 200)}` };
    }
    const data = await response.json();
    const models = (data.data || []).map(m => ({
      id: m.id,
      name: m.name || m.id,
      pricing: m.pricing || null,
      context_length: m.context_length || null,
    }));
    return { success: true, models };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// OpenRouter: 测试连接
ipcMain.handle('cc:openrouter-test', async (event, params) => {
  const apiKey = params?.apiKey || getSetting('cc_openrouter_api_key');
  const baseUrl = params?.baseUrl || getSetting('cc_openrouter_base_url') || 'https://openrouter.ai/api/v1';
  if (!apiKey) {
    return { ok: false, error: 'OpenRouter API Key 未配置' };
  }
  const startTime = Date.now();
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { 'Authorization': `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10000),
    });
    const latency = Date.now() - startTime;
    if (response.ok) {
      const data = await response.json();
      const count = data.data?.length || 0;
      return { ok: true, latency, modelCount: count };
    } else {
      const errText = await response.text().catch(() => '');
      return { ok: false, error: `HTTP ${response.status}: ${errText.substring(0, 100)}`, latency };
    }
  } catch (err) {
    return { ok: false, error: err.message, latency: Date.now() - startTime };
  }
});

// OpenRouter: 停止代理
ipcMain.handle('cc:openrouter-stop-proxy', async () => {
  if (anthropicProxy) {
    anthropicProxy.stop();
    anthropicProxy = null;
    anthropicProxyPort = null;
  }
  return { success: true };
});

ipcMain.handle('cc:invoke', async (event, { message, attachments, sessionId, systemRole, workdir, skill, connectorIds, openRouterModel, providerId, taskId, content: multimodalContent }) => {
  let sendWarningImageFiltered = false;
  const sdk = await loadClaudeAgentSDK();
  if (!sdk) {
    return { success: false, error: 'Claude Agent SDK 未加载，请检查依赖安装' };
  }
  const config = getCCConfig();

  // ─── 供应商路由 ───
  // 优先级：providerId > openRouterModel (旧兼容) > 默认 Coding Plan
  let activeProviderId = providerId || getSetting('cc_active_provider') || 'volcano';
  let providerEnv = null; // { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_MODEL }
  let useOpenRouter = false;

  // 兼容旧 OpenRouter 路由
  if (!providerId && openRouterModel && config.openRouterApiKey) {
    activeProviderId = 'openrouter';
    useOpenRouter = true;
  }

  const activeProvider = PROVIDER_REGISTRY[activeProviderId];

  if (activeProvider && activeProvider.type === 'direct') {
    // 直连模式（火山引擎/DeepSeek/腾讯云）
    const providerConfig = getProviderConfig(activeProviderId);
    const authToken = providerConfig.authToken || providerConfig.apiKey;
    if (!authToken) {
      return { success: false, error: `${activeProvider.name} 尚未配置认证信息` };
    }
    // 对话栏下拉框选择的模型优先于设置面板保存的配置
    if (openRouterModel) {
      providerConfig.model = openRouterModel;
    }
    providerEnv = activeProvider.envMap(providerConfig);
    console.log(`[CC] Provider: ${activeProvider.name} | baseUrl: ${providerEnv.ANTHROPIC_BASE_URL} | model: ${providerEnv.ANTHROPIC_MODEL}`);
  } else if ((activeProvider && activeProvider.type === 'proxy') || useOpenRouter) {
    // 代理模式（OpenRouter 或其他 OpenAI 兼容服务）
    useOpenRouter = true;
    if (!anthropicProxy) {
      // 确定代理上游
      let proxyApiKey, proxyBaseUrl;
      if (activeProviderId === 'openrouter' || !providerId) {
        proxyApiKey = getSetting('cc_openrouter_api_key') || getProviderConfig('openrouter').apiKey;
        proxyBaseUrl = getSetting('cc_openrouter_base_url') || getProviderConfig('openrouter').baseUrl;
      } else {
        const pc = getProviderConfig(activeProviderId);
        proxyApiKey = pc.apiKey;
        proxyBaseUrl = pc.baseUrl;
      }

      if (!proxyApiKey) {
        return { success: false, error: '代理供应商 API Key 未配置' };
      }

      anthropicProxy = createAnthropicProxy({
        getApiKey: () => proxyApiKey,
        getBaseUrl: () => proxyBaseUrl,
        getPort: () => 3999,
      });
      try {
        anthropicProxyPort = await anthropicProxy.start();
        console.log(`[Proxy] Started for ${activeProvider?.name || 'OpenRouter'} on port ${anthropicProxyPort}`);
      } catch (e) {
        return { success: false, error: `代理启动失败: ${e.message}` };
      }
    }
  } else {
    // 默认 Coding Plan
    if (!config.authToken) {
      return { success: false, error: 'Claude Code Auth Token 未配置' };
    }
  }

  const { query } = sdk;

  // 附件处理：文本类拼入 prompt，图片类构建多模态 content blocks
  let prompt = message;
  if (attachments && attachments.length > 0) {
    // Agent Plan 供应商 + 图片附件 → 多模态 content blocks
    const imageAttachments = attachments.filter(a => a.type === 'image' && a.base64);
    if (imageAttachments.length > 0 && activeProviderId === 'volcano_agent') {
      const content = [];
      // 图片 → image content block
      for (const img of imageAttachments.slice(0, 5)) { // 最多 5 张
        content.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: img.mimeType || 'image/png',
            data: img.base64,
          }
        });
      }
      // 文本附件 → text content block
      for (const att of attachments.filter(a => a.type !== 'image' && a.textContent)) {
        content.push({ type: 'text', text: `[文件: ${att.name}]\n${att.textContent}` });
      }
      // 用户消息
      content.push({ type: 'text', text: message });
      prompt = content; // SDK query() 接受 string 或 content blocks 数组
    } else {
      // 纯文本模式（现有逻辑）
      // Coding Plan 供应商 + 图片 → 过滤图片并提示
      if (imageAttachments.length > 0 && activeProviderId !== 'volcano_agent') {
        sendWarningImageFiltered = true;
      }
      const fileTextParts = attachments
        .filter(a => a.textContent)
        .map(a => `[文件: ${a.name}]\n${a.textContent}`);
      if (fileTextParts.length > 0) {
        prompt = fileTextParts.join('\n\n') + '\n\n' + message;
      }
    }
  }

  // 构建 SDK options
  const allowedTools = config.allowedTools.split(',').map(t => t.trim()).filter(Boolean);
  // 危险工具黑名单：根据权限模式动态调整
  // - bypassPermissions：仅拦截 Agent（防止递归派生），允许 Bash/Write/Edit
  // - acceptEdits：拦截 Monitor + Agent，允许 Bash/Write/Edit（Edit 自动批准，Bash 需确认）
  // - default/plan：拦截 Monitor + Agent，允许 Bash/Write/Edit（均需用户确认）
  let disallowedTools;
  if (config.permissionMode === 'bypassPermissions') {
    disallowedTools = ['Agent'];
  } else if (config.permissionMode === 'acceptEdits') {
    disallowedTools = ['Monitor', 'Agent'];
  } else {
    disallowedTools = ['Monitor', 'Agent'];
  }
  // 工作目录：优先用调用方指定的（对话级），否则用默认（设置级）
  const ccWorkdir = workdir || config.defaultWorkdir;
  try { fs.mkdirSync(ccWorkdir, { recursive: true }); } catch (_) {}

  // 如果选用了 Skill，确认它已安装到 CC 工作目录（用户应先在 Skill 管理中安装）
  // skill 参数仅用于日志记录，实际加载由 CC SDK 扫描 cwd/.claude/skills/ 完成
  if (skill) {
    const skillLinkPath = path.join(ccWorkdir, '.claude', 'skills', skill);
    if (!fs.existsSync(skillLinkPath)) {
      console.warn(`[CC] Skill "${skill}" not installed in workdir, auto-installing...`);
      // 自动安装（兼容用户未在 Skill 管理中点"安装到CC"的情况）
      const skillsDir = skillIpc.getSkillsDir();
      const skillSrcPath = path.join(skillsDir, skill);
      if (fs.existsSync(skillSrcPath)) {
        const claudeSkillsDir = path.join(ccWorkdir, '.claude', 'skills');
        fs.mkdirSync(claudeSkillsDir, { recursive: true });
        try {
          fs.symlinkSync(skillSrcPath, skillLinkPath);
        } catch (e) {
          fs.cpSync(skillSrcPath, skillLinkPath, { recursive: true });
        }
        console.log(`[CC] Skill "${skill}" auto-installed`);
      }
    }
  }

  // 打包后 Claude Agent SDK 无法通过 import.meta.url 正确定位原生 claude 二进制
  // （路径穿过 app.asar 文件，spawn 返回 ENOTDIR），需显式指定解包后的路径
  let pathToClaudeCodeExecutable = undefined;
  if (app.isPackaged) {
    const platformArch = `${process.platform}-${process.arch}`;
    const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const unpackedPath = path.join(
      process.resourcesPath, 'app.asar.unpacked', 'node_modules',
      '@anthropic-ai', `claude-agent-sdk-${platformArch}`, binaryName
    );
    if (fs.existsSync(unpackedPath)) {
      pathToClaudeCodeExecutable = unpackedPath;
      try { fs.chmodSync(unpackedPath, 0o755); } catch (_) {}
      console.log(`[CC] pathToClaudeCodeExecutable: ${unpackedPath}`);
    }
  }

  // 构建系统提示词（合并传入的 systemRole 和默认约束）
  const defaultSystemRole = `你是一个集成在 Memora 应用中的 AI 编程助手。

## 环境约束
- 你运行在 Claude Agent SDK 内，不是独立的 CLI 工具
- **禁止使用 \`claude\` CLI 命令**（如 \`claude skill install\`、\claude config\` 等），因为 \`claude\` 二进制不在 PATH 中
- 如需安装 Skill，引导用户在 Memora 的"文档 → Skill 管理"中操作
- 如需修改配置，引导用户在 Memora 的设置面板中操作
- 可以使用 Bash/Read/Write/Edit/Glob/Grep/WebSearch 等工具完成编程任务
- Bash 工具可用：可执行 git、npm、npx 等命令
- 工作目录是 CC 的工作区，可在其中创建和修改文件

## 内置 Memora MCP 工具
你可以直接调用以下内置工具来操作 Memora 应用的数据：

- **待办任务** (memora-tasks): 获取/创建/更新/删除任务、标记完成、任务统计
- **记事本** (memora-notebook): 获取/创建/更新/删除笔记、搜索笔记、分类管理
- **设置** (memora-settings): 读写配置项、获取 AI/认证状态

## 使用示例
当用户说"标记所有待办为已完成"，你应该调用 \`complete_all_tasks\` 工具
当用户说"创建一个待办任务：明天开会"，你应该调用 \`create_task\` 工具
当用户说"搜索所有关于项目的笔记"，你应该调用 \`search_notes\` 工具

## 图片处理注意事项
- 当前模型仅支持文本输入，**不支持图片理解**
- 如果任务涉及图片生成（如截图、绘图），完成后只需报告文件路径，不要尝试"查看"或"分析"图片内容
- 图片文件生成后，直接总结任务完成情况，不需要读取或描述图片内容
- 如果遇到"Model only support text input"错误，请立即停止尝试处理图片，转为纯文本总结`;

  const finalSystemRole = systemRole
    ? `${defaultSystemRole}\n\n## 用户附加指令\n${systemRole}`
    : defaultSystemRole;

  const options = {
    allowedTools: allowedTools.length > 0 ? allowedTools : undefined,
    disallowedTools,
    permissionMode: config.permissionMode,
    maxTurns: config.maxTurns,
    cwd: ccWorkdir,
    systemPrompt: finalSystemRole,
    ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
    // 只加载项目级配置，不污染用户全局 ~/.claude/settings.json
    settingSources: ['project'],
    // 捕获子进程 stderr，转发到 UI 便于调试
    stderr: (data) => {
      const text = data.toString().trim();
      if (text) {
        console.error('[CC:stderr]', text);
        if (mainWindow) {
          mainWindow.webContents.send('cc:stream', { event: 'info', level: 'warning', content: `[stderr] ${text.substring(0, 500)}` });
        }
      }
    },
    // 传递完整开发环境（确保 Python/Node/Java 等工具链可用）
    // 先展开系统环境，再用 CC 专用变量覆盖
    env: {
      // ── 基础系统变量（继承宿主机完整环境）──
      ...process.env,
      // ── 供应商路由：直连用 provider env，代理用 localhost，默认用 Coding Plan ──
      ANTHROPIC_BASE_URL: providerEnv?.ANTHROPIC_BASE_URL || (useOpenRouter ? `http://127.0.0.1:${anthropicProxyPort}` : config.baseUrl),
      ANTHROPIC_AUTH_TOKEN: providerEnv?.ANTHROPIC_AUTH_TOKEN || (useOpenRouter ? 'dummy-proxy-not-used' : config.authToken),
      ANTHROPIC_MODEL: providerEnv?.ANTHROPIC_MODEL || (useOpenRouter ? (openRouterModel || getProviderConfig('openrouter').defaultModel) : config.model),
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: 'ANTHROPIC_API_KEY',
      ANTHROPIC_API_KEY: '',
      // ── 注入用户配置的 Skill 环境变量 / API Key（最高优先级）──
      ...Object.fromEntries((config.envVars || []).filter(v => v.key).map(v => [v.key, v.value || ''])),
    },
    // 恢复会话（resume 需要首次 init 返回的 session_id）
    ...(sessionId ? { resume: sessionId } : {}),
  };

  // 构建 MCP Servers（连接器）
  const allConnectors = getConnectors();
  const selectedConnectors = allConnectors.filter(c => {
    if (connectorIds && Array.isArray(connectorIds)) {
      // 用户在对话栏明确选择了连接器
      return connectorIds.includes(c.id);
    }
    // 没有传入 connectorIds 时，使用默认启用的
    return c.enabled;
  });

  if (selectedConnectors.length > 0) {
    const mcpServers = selectedConnectors.map(c => {
      const serverConfig = { type: c.type };
      if (c.type === 'stdio') {
        serverConfig.command = c.config.command;
        if (c.config.args && c.config.args.length > 0) serverConfig.args = c.config.args;
        if (c.config.env && Object.keys(c.config.env).length > 0) serverConfig.env = c.config.env;
      } else {
        serverConfig.url = c.config.url;
        if (c.config.headers && Object.keys(c.config.headers).length > 0) serverConfig.headers = c.config.headers;
      }
      return { [c.name]: serverConfig };
    });
    options.mcpServers = mcpServers;
    console.log(`[CC] MCP servers: ${selectedConnectors.map(c => c.name).join(', ')}`);
  }

  // v4.0: 内置统一 MCP Server（网关代理模式）
  // 说明：原 task/notebook/settings 三个直读写 JSON 文件的 MCP server 与主进程
  // 存在并发覆盖丢数据 + notebook 路径分裂问题，统一替换为网关代理版 memora server
  const userDataPath = app.getPath('userData');
  const builtinMcpServers = [
    {
      'memora': {
        type: 'stdio',
        command: 'node',
        args: [path.join(__dirname, 'src', 'mcp', 'memora-server.js')],
        env: { MEMORA_USER_DATA: userDataPath }
      }
    }
  ];
  options.mcpServers = [...(options.mcpServers || []), ...builtinMcpServers];
  console.log(`[CC] Built-in MCP servers injected: ${builtinMcpServers.map(s => Object.keys(s)[0]).join(', ')}`);

  // Agent Plan 专属 MCP Server 自动注入（豆包搜索 + 多模态生成）
  if (activeProviderId === 'volcano_agent') {
    const providerConfig = getProviderConfig('volcano_agent');
    const arkApiKey = providerConfig.authToken;
    const arkBaseUrl = providerConfig.baseUrl;
    if (arkApiKey) {
      const agentMcpServers = [];
      // 豆包搜索 Harness
      if (providerConfig.enableDoubaoSearch !== 'false') {
        agentMcpServers.push({
          'doubao-search': {
            type: 'stdio',
            command: 'node',
            args: [path.join(__dirname, 'src', 'mcp', 'doubao-search-server.js')],
            env: { ARK_API_KEY: arkApiKey, ARK_BASE_URL: arkBaseUrl }
          }
        });
      }
      // 多模态生成工具（图片/视频）
      agentMcpServers.push({
        'ark-multimodal': {
          type: 'stdio',
          command: 'node',
          args: [path.join(__dirname, 'src', 'mcp', 'ark-multimodal-server.js')],
          env: {
            ARK_API_KEY: arkApiKey,
            ARK_BASE_URL: arkBaseUrl,
            IMAGE_MODEL: providerConfig.imageGenModel || 'doubao-seedream-3-0',
            VIDEO_MODEL: providerConfig.videoGenModel || 'seedance-2-0',
          }
        }
      });
      options.mcpServers = [...(options.mcpServers || []), ...agentMcpServers];
      console.log(`[CC] Agent Plan MCP servers injected: ${agentMcpServers.map(s => Object.keys(s)[0]).join(', ')}`);
    }
  }

  // Coding Plan 供应商 + 图片附件 → 提示用户
  if (sendWarningImageFiltered) {
    if (mainWindow) {
      mainWindow.webContents.send('cc:stream', { event: 'info', level: 'warning', content: '当前供应商不支持图片输入，已自动过滤。切换到 Agent Plan 可启用多模态。' });
    }
  }

  const promptLogStr = typeof prompt === 'string' ? prompt.substring(0, 50) : `[multimodal: ${Array.isArray(prompt) ? prompt.length : 0} blocks]`;
  console.log(`[CC] Invoke | prompt: "${promptLogStr}..." | sessionId(resume): ${sessionId || 'null(新会话)'} | workdir: ${ccWorkdir} | provider: ${activeProvider?.name || activeProviderId} | route: ${useOpenRouter ? 'proxy' : (providerEnv ? 'direct' : 'default')}`);

  // v3.1: 统一上下文层 — CC 模式精准注入（替代全量 CLAUDE.md）
  let _ccVectorSources = [];
  let _ccVectorMeta = null;
  if (unifiedContextLayer && message) {
    try {
      const ctxResult = await unifiedContextLayer.retrieve(message, {
        mode: 'cc',
        topK: 5,
        tokenBudget: 1000,
        sources: ['memories', 'notes'],
      });
      if (ctxResult.context && typeof prompt === 'string') {
        prompt = `${ctxResult.context}\n\n---\n\n${prompt}`;
        _ccVectorSources = ctxResult.sources || [];
        _ccVectorMeta = ctxResult.retrieval_meta || null;
        event.sender.send('context:sources', { sources: _ccVectorSources, meta: ctxResult.retrieval_meta });
      }
    } catch (e) {
      console.warn('[Vector] CC context injection failed:', e.message);
    }
  }

  // 每次对话前刷新 CLAUDE.md（将 memora 最新记忆同步到 CC 工作目录）
  syncCLAUDEMdToCC(ccWorkdir);

  // ─── canUseTool 权限回调 ───
  // 当 permissionMode 非 bypassPermissions 时，SDK 需要此回调来向用户请求工具执行权限。
  // 没有此回调，SDK 在 'default' 模式下无法弹出权限请求，导致 Write/Bash 等操作被静默拒绝。
  if (config.permissionMode !== 'bypassPermissions') {
    // 内存缓存：用户选择"总是允许"的工具列表
    if (!global._ccAllowedToolsCache) global._ccAllowedToolsCache = new Set();

    options.canUseTool = async (toolName, input, opts) => {
      // 如果用户之前选了"总是允许"该工具，直接放行
      if (global._ccAllowedToolsCache.has(toolName)) {
        return { behavior: 'allow' };
      }

      // signal 已 abort 时直接拒绝
      if (opts?.signal?.aborted) {
        return { behavior: 'deny', message: '操作已取消' };
      }

      const requestId = `perm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      console.log(`[CC] Permission request: ${toolName} | input: ${JSON.stringify(input).substring(0, 200)} | requestId: ${requestId}`);

      // 通知 UI 显示权限请求弹窗
      const targetWindow = taskId ? null : mainWindow;
      if (targetWindow) {
        targetWindow.webContents.send('cc:permission-request', {
          requestId,
          toolName,
          input,
        });
      } else if (taskId) {
        // 子任务模式：通过 task:stream 通道发送
        mainWindow?.webContents.send('task:stream', {
          taskId,
          event: 'permission-request',
          requestId,
          toolName,
          input,
        });
      }

      // 桌面宠物：等待用户授权 → asking（仅前台主对话，后台子任务不打扰）
      if (!taskId) petAsking(true);

      // 等待渲染进程的响应（超时 120 秒自动拒绝）
      return new Promise((resolve) => {
        let settled = false;
        const settleAsk = (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (!taskId) petAsking(false);
          resolve(val);
        };

        const timeout = setTimeout(() => {
          console.warn(`[CC] Permission request ${requestId} timed out`);
          settleAsk({ behavior: 'deny', message: '权限请求超时（120秒未响应）' });
        }, 120000);

        // 监听 abort
        const onAbort = () => {
          settleAsk({ behavior: 'deny', message: '操作已取消' });
        };
        if (opts?.signal) {
          opts.signal.addEventListener('abort', onAbort, { once: true });
        }

        const channel = `cc:permission-response:${requestId}`;
        ipcMain.once(channel, (event, response) => {
          if (settled) return;
          if (opts?.signal) {
            opts.signal.removeEventListener('abort', onAbort);
          }
          console.log(`[CC] Permission response for ${requestId}: ${response?.behavior || 'deny'}`);
          if (response?.behavior === 'allow' && response?.alwaysAllow) {
            global._ccAllowedToolsCache.add(toolName);
          }
          settleAsk(response?.behavior === 'allow'
            ? { behavior: 'allow' }
            : { behavior: 'deny', message: response?.message || '用户拒绝了操作' }
          );
        });
      });
    };
  }

  // v3.1: 支持 per-task 控制器
  const _ccController = new AbortController();
  if (taskId) { taskControllers.set(taskId, _ccController); } else { ccAbortController = _ccController; }
  options.abortController = _ccController;
  ccHasText = false; // 重置文本标志

  let newSessionId = sessionId || null;

  // 外层 timeout：防止 maxTurns 内跑飞（默认 30 分钟，复杂任务可能需要很长时间）
  const CC_TIMEOUT_MS = 30 * 60 * 1000;
  let ccTimeoutHandle = setTimeout(() => {
    console.warn('[CC] Query timeout, aborting...');
    _ccController?.abort();
  }, CC_TIMEOUT_MS);

  // 异步消费流，逐消息推送到渲染进程
  const _ccAuditStart = Date.now();
  let _ccAuditFullText = '';
  let _ccAuditModel = providerEnv?.ANTHROPIC_MODEL || (useOpenRouter ? (openRouterModel || 'openrouter') : config.model);
  let _ccAuditProvider = activeProvider?.name || activeProviderId || 'coding_plan';
  const _ccTraceId = _ccVectorMeta?.trace_id || `cc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  (async () => {
    // v3.1: 多任务事件路由
    const send = (data) => {
      if (!mainWindow) return;
      if (taskId) {
        mainWindow.webContents.send('task:stream', { taskId, event: data.event, ...data });
      } else {
        mainWindow.webContents.send('cc:stream', data);
      }
    };
    try {
      const messageStream = query({ prompt, options });

      for await (const msg of messageStream) {
        if (_ccController?.signal.aborted) break;

        // 全量日志（便于调试）
        console.log('[CC] msg:', msg.type, msg.subtype || '', msg.event?.type || '');

        // SystemMessage(init) 携带 session_id
        if (msg.type === 'system' && msg.subtype === 'init') {
          newSessionId = msg.session_id;
          ccCurrentSessionId = newSessionId;
          console.log(`[CC] Session init | new session_id: ${newSessionId} | resumed from: ${sessionId || 'null'}`);
          send({ event: 'session', sessionId: newSessionId });
          continue;
        }

        // 系统通知类消息（informational / notification / plugin_install / status）
        if (msg.type === 'system' && msg.subtype !== 'init') {
          // 过滤噪音消息：thinking_tokens / commands_changed / session_state_changed 等内部状态不需要展示
          const noiseSubtypes = ['thinking_tokens', 'commands_changed', 'session_state_changed', 'worker_shutting_down', 'files_persisted', 'auth_status'];
          if (noiseSubtypes.includes(msg.subtype)) {
            continue; // 静默忽略
          }
          if (msg.subtype === 'informational') {
            // 显示所有级别的信息消息（包括 info），让用户看到执行过程
            send({ event: 'info', level: msg.level || 'info', content: msg.content });
          } else if (msg.subtype === 'notification') {
            send({ event: 'info', level: 'notice', content: msg.text });
          } else if (msg.subtype === 'plugin_install') {
            const statusMap = { started: '🔄 开始安装', installed: '✅ 已安装', failed: '❌ 安装失败', completed: '✅ 安装完成' };
            const statusText = statusMap[msg.status] || msg.status;
            send({ event: 'info', level: msg.status === 'failed' ? 'warning' : 'notice', content: `Skill ${statusText}${msg.name ? ': ' + msg.name : ''}${msg.error ? ' (' + msg.error + ')' : ''}` });
          } else if (msg.subtype === 'status') {
            if (msg.compact_result) {
              send({ event: 'info', level: 'notice', content: msg.compact_result === 'success' ? '🔄 上下文已压缩' : `⚠️ 上下文压缩失败: ${msg.compact_error || ''}` });
            }
          } else if (msg.subtype === 'permission_denied') {
            send({ event: 'info', level: 'warning', content: `⚠️ 工具被拒绝: ${msg.tool_name} - ${msg.message || ''}` });
          } else {
            // 其他系统消息不展示，避免噪音
          }
          continue;
        }

        // 流式增量（文本 / tool_use 参数片段）
        if (msg.type === 'stream_event' && msg.event) {
          const evt = msg.event;
          if (evt.type === 'content_block_delta') {
            if (evt.delta?.type === 'text_delta' && evt.delta.text) {
              ccHasText = true;
              send({ event: 'delta', content: evt.delta.text });
            } else if (evt.delta?.type === 'thinking_delta' && evt.delta.thinking) {
              send({ event: 'thinking', content: evt.delta.thinking });
            }
          } else if (evt.type === 'content_block_start') {
            if (evt.content_block?.type === 'tool_use') {
              send({ event: 'tool_use', name: evt.content_block.name || 'tool', id: evt.content_block.id });
            }
          }
          continue;
        }

        // 工具执行进度
        if (msg.type === 'tool_progress') {
          send({ event: 'tool_progress', name: msg.tool_name, elapsed: msg.elapsed_time_seconds });
          continue;
        }

        // 工具调用摘要
        if (msg.type === 'tool_use_summary') {
          send({ event: 'tool_summary', content: msg.summary });
          continue;
        }

        // 完整 assistant turn — 提取 thinking / text / tool_use 并推送
        if (msg.type === 'assistant' && msg.message?.content) {
          for (const block of msg.message.content) {
            if (block.type === 'thinking' && block.thinking) {
              // thinking 不走 stream_event，需要在这里发送
              if (!ccHasText) {
                send({ event: 'thinking', content: block.thinking });
              }
            } else if (block.type === 'text' && block.text) {
              // 🔧 修复重复：如果 text 已通过 stream_event 增量发送（ccHasText=true），
              // 不再从 assistant 完整消息中重复发送
              if (!ccHasText) {
                send({ event: 'delta', content: block.text });
                ccHasText = true;
              }
            } else if (block.type === 'tool_use') {
              // 先推送 tool_use（添加进度步骤），再推送 tool_result（标记完成）
              const toolName = block.name || 'tool';
              const toolInput = typeof block.input === 'string' ? block.input : JSON.stringify(block.input);
              send({ event: 'tool_use', name: toolName, id: block.id });
              send({ event: 'tool_result', name: toolName, content: toolInput });
            }
          }
          continue;
        }

        // user turn — 工具执行结果返回（展示完成状态）
        if (msg.type === 'user' && msg.message?.content) {
          for (const block of msg.message.content) {
            if (block.type === 'tool_result') {
              const resultContent = typeof block.content === 'string'
                ? block.content
                : (Array.isArray(block.content)
                    ? block.content.map(c => c.text || '').join('')
                    : JSON.stringify(block.content || ''));
              // 截取摘要
              const summary = resultContent.length > 300
                ? resultContent.substring(0, 300) + '...'
                : resultContent;
              send({ event: 'info', level: 'info', content: `📋 工具结果: ${summary}` });
            }
          }
          continue;
        }

        // 最终结果
        if (msg.type === 'result') {
          const cost = msg.total_cost_usd || 0;
          const usage = msg.usage || {};
          console.log(`[CC] Result: subtype=${msg.subtype} | session: ${msg.session_id} | turns: ${msg.num_turns} | cost: $${cost.toFixed(4)} | is_error: ${msg.is_error} | api_error_status: ${msg.api_error_status}`);

          if (msg.subtype === 'success' && !msg.is_error) {
            // 成本告警
            if (cost > 1.0) {
              console.warn(`[CC] ⚠️ High cost query: $${cost.toFixed(4)}`);
            }
            // 检查是否有实际内容
            const resultText = msg.result || '';
            // 从 CC 结果中提取记忆标记 [MEMORY: ...] 存入 memora
            if (resultText) {
              const extracted = extractMemoryFromCCResult(resultText);
              if (extracted.length > 0) {
                // 有新记忆提取，刷新 CLAUDE.md
                syncCLAUDEMdToCC(ccWorkdir);
              }
            }
            if (!resultText && !ccHasText) {
              // 无内容响应
              send({ event: 'error', error: 'CC 返回了空结果，可能是 API 调用失败。请检查网络和配置后重试。' });
            } else {
              _ccAuditFullText = resultText || '';
              send({
                event: 'done',
                sessionId: msg.session_id || newSessionId,
                usage: msg.usage,
                result: resultText,
                cost,
              });

              // ─── 子任务检测 ───
              // CC query 完成后，检查结果中是否包含异步任务 ID
              // 如果有，启动 SubTaskPoller 轮询后台任务状态
              if (resultText) {
                const taskIds = extractTaskIds(resultText);
                if (taskIds.length > 0) {
                  console.log(`[CC] Detected sub-task IDs (${taskIds.length}): ${taskIds.map(t => `${t.id}(${t.confidence.toFixed(2)},${t.source})`).join(', ')}`);

                  // 构建供应商配置用于轮询 API 调用
                  const pollProviderConfig = activeProvider?.type === 'direct'
                    ? {
                        type: activeProviderId === 'volcano' ? 'volcano' : (activeProviderId === 'tencent' ? 'tencent' : 'custom'),
                        baseUrl: providerEnv?.ANTHROPIC_BASE_URL || config.baseUrl,
                        apiKey: providerEnv?.ANTHROPIC_AUTH_TOKEN || config.authToken,
                      }
                    : {
                        type: activeProviderId === 'tencent' ? 'tencent' : 'volcano',
                        baseUrl: providerEnv?.ANTHROPIC_BASE_URL || config.baseUrl,
                        apiKey: providerEnv?.ANTHROPIC_AUTH_TOKEN || config.authToken,
                      };

                  // 启动子任务轮询 — 轮询所有候选 ID（最多5个）
                  // 先命中的会推送结果，其余的发现 notFound 后自动停止
                  const sessionId = msg.session_id || newSessionId;
                  const maxPoll = Math.min(taskIds.length, 5);
                  for (let i = 0; i < maxPoll; i++) {
                    const task = taskIds[i];
                    const startMsg = i === 0
                      ? `检测到 ${taskIds.length} 个候选任务ID，开始并行监控`
                      : `候选 ${i + 1}: ${task.id}`;
                    console.log(`[CC] Starting poll ${i + 1}/${maxPoll}: ${task.id} (confidence: ${task.confidence.toFixed(2)})`);
                    subTaskPoller.start(
                      task.id,
                      sessionId,
                      pollProviderConfig
                    );
                  }
                }
              }
            }
          } else {
            // 错误结果
            let errMsg = msg.result || '';
            if (msg.api_error_status) {
              errMsg = `API 错误 (${msg.api_error_status}): ${errMsg}`;
            }
            if (!errMsg) errMsg = 'CC 查询失败，请查看控制台日志';
            console.error('[CC] Result error:', errMsg);

            // v3.2: 处理 "Model only support text input" 错误 — 自动重试纯文本总结
            if (errMsg.includes('Model only support text input') || errMsg.includes('only support text input')) {
              console.warn('[CC] Model does not support image input, retrying with text-only summary...');
              send({ event: 'info', level: 'warning', content: '⚠️ 当前模型不支持图片输入，正在尝试纯文本总结...' });
              
              // 发送纯文本总结请求
              const textOnlyOptions = { ...options };
              textOnlyOptions.systemPrompt = `${defaultSystemRole}\n\n## 紧急指令\n任务已完成，请直接用纯文本总结任务结果，不要尝试查看或分析任何图片文件。`;
              
              try {
                const retryStream = query({ prompt: '总结已完成的任务，不要查看任何图片文件', options: textOnlyOptions });
                for await (const retryMsg of retryStream) {
                  if (_ccController?.signal.aborted) break;
                  if (retryMsg.type === 'stream_event' && retryMsg.event?.type === 'content_block_delta') {
                    if (retryMsg.event.delta?.type === 'text_delta' && retryMsg.event.delta.text) {
                      send({ event: 'delta', content: retryMsg.event.delta.text });
                    }
                  } else if (retryMsg.type === 'result' && retryMsg.subtype === 'success') {
                    send({ event: 'done', sessionId: retryMsg.session_id || newSessionId, result: retryMsg.result });
                    break;
                  }
                }
              } catch (retryErr) {
                console.error('[CC] Retry failed:', retryErr.message);
                // 如果重试也失败，至少返回已完成的信息
                send({ event: 'done', sessionId: newSessionId, result: '任务已完成，但模型不支持图片输入，无法生成详细总结。请手动查看生成的文件。' });
              }
            } else {
              // 审计日志：CC 结果错误
              if (auditLogger) {
                auditLogger.record({
                  module: 'cc_chat',
                  model: _ccAuditModel,
                  skill: skill || null,
                  baseUrl: providerEnv?.ANTHROPIC_BASE_URL || config.baseUrl || '',
                  input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
                  output: { status: msg.api_error_status || 500, contentLen: 0, content: '', finishReason: 'error' },
                  tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
                  latencyMs: Date.now() - _ccAuditStart,
                  error: errMsg,
                  traceId: _ccTraceId,
                  vectorSources: _ccVectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
                });
              }
              send({ event: 'error', error: errMsg });
            }
          }
          break;
        }
      }

      // 流正常结束但未收到 result 事件 — 检查是否有内容
      if (!newSessionId) {
        send({ event: 'error', error: 'CC 会话启动失败，请检查 Claude Code SDK 是否正确安装' });
      } else if (!ccHasText) {
        send({ event: 'error', error: 'CC 未返回任何内容。请检查 API 配置和网络连接。' });
      } else {
        // 审计日志：CC 完成
        if (auditLogger) {
          auditLogger.record({
            module: 'cc_chat',
            model: _ccAuditModel,
            skill: skill || null,
            baseUrl: providerEnv?.ANTHROPIC_BASE_URL || config.baseUrl || '',
            input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
            output: { status: 200, contentLen: _ccAuditFullText.length, content: _ccAuditFullText, finishReason: 'completed' },
            tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            latencyMs: Date.now() - _ccAuditStart,
            traceId: _ccTraceId,
            vectorSources: _ccVectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
            vectorMeta: _ccVectorMeta,
          });
        }
        send({ event: 'done', sessionId: newSessionId });
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('[CC] Stream error:', e);
        // 审计日志：CC 异常
        if (auditLogger) {
          auditLogger.record({
            module: 'cc_chat',
            model: _ccAuditModel,
            skill: skill || null,
            baseUrl: providerEnv?.ANTHROPIC_BASE_URL || config.baseUrl || '',
            input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
            output: { status: 500, contentLen: 0, content: '', finishReason: null },
            tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            latencyMs: Date.now() - _ccAuditStart,
            error: e.message,
            traceId: _ccTraceId,
            vectorSources: _ccVectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
          });
        }
        send({ event: 'error', error: e.message });
      } else {
        // 审计日志：CC 被用户中止
        if (auditLogger) {
          auditLogger.record({
            module: 'cc_chat',
            model: _ccAuditModel,
            skill: skill || null,
            baseUrl: providerEnv?.ANTHROPIC_BASE_URL || config.baseUrl || '',
            input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
            output: { status: 200, contentLen: _ccAuditFullText.length, content: _ccAuditFullText, finishReason: 'aborted' },
            tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            latencyMs: Date.now() - _ccAuditStart,
            traceId: _ccTraceId,
            vectorSources: _ccVectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
          });
        }
        send({ event: 'done', sessionId: newSessionId, aborted: true });
      }
    } finally {
      clearTimeout(ccTimeoutHandle);
      if (taskId) { taskControllers.delete(taskId); } else { ccAbortController = null; }
    }
  })();

  return { success: true, streaming: true, sessionId: newSessionId };
});

// CC 模式：在对话中直接执行命令
ipcMain.handle('cc:execute-command', async (event, { command, workdir }) => {
  // 安全检查：阻止危险命令
  const dangerousPatterns = [
    /rm\s+-rf\s+\/(?!\w)/,  // rm -rf /（但不阻止 rm -rf /home/user/project 这种）
    /mkfs/,
    /dd\s+if=.*of=\/dev\//,
    /:\(\)\s*\{\s*:\|:&\s*\}\s*;/,  // fork bomb
    /shutdown/,
    /reboot/,
    /halt\b/,
  ];
  const cmdLower = command.toLowerCase().trim();
  for (const pattern of dangerousPatterns) {
    if (pattern.test(cmdLower)) {
      return { success: false, error: '命令被安全策略拦截：包含危险操作', exitCode: -1 };
    }
  }

  // 友好提示：claude CLI 不可用
  if (/^\s*claude\b/.test(cmdLower)) {
    return {
      success: false,
      error: 'claude CLI 不在 PATH 中。Memora 通过 Claude Agent SDK 运行，不支持 claude CLI 命令。请在"文档 → Skill 管理"中安装/管理 Skill。',
      exitCode: 127,
      stdout: '',
      stderr: '/bin/sh: claude: command not found',
    };
  }

  try {
    const { exec } = require('child_process');
    const result = await new Promise((resolve) => {
      const child = exec(command, {
        cwd: workdir || undefined,
        timeout: 30000,
        maxBuffer: 1024 * 1024 * 2, // 2MB
        env: { ...process.env },
      }, (err, stdout, stderr) => {
        resolve({
          success: !err || err.code !== null,
          stdout: stdout || '',
          stderr: stderr || '',
          exitCode: err ? (err.code || 1) : 0,
        });
      });
    });
    return result;
  } catch (err) {
    return { success: false, error: err.message, exitCode: -1, stdout: '', stderr: '' };
  }
});

// ============ DSH 模式（DeepSeek Harness，v4.0）============

// DSH 默认配置 / provider 预设定义在 main-process/dsh/provider-presets.js（装配层仅注入）

// 豆包搜索额度：火山引擎主账号每月 500 次免费（每月 1 日重置），超出后按量后付费。
// Memora 按本应用调用计数，达到上限自动停用，避免产生付费调用。
const BYTED_SEARCH_MONTHLY_LIMIT = 500;
function dshSearchUsageKey() {
  const d = new Date();
  return `dsh_search_usage_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function getDshSearchUsage() {
  return {
    month: dshSearchUsageKey().replace('dsh_search_usage_', ''),
    used: parseInt(getSetting(dshSearchUsageKey()) || '0', 10) || 0,
    limit: BYTED_SEARCH_MONTHLY_LIMIT,
  };
}
function incrDshSearchUsage() {
  const used = (parseInt(getSetting(dshSearchUsageKey()) || '0', 10) || 0) + 1;
  setSetting(dshSearchUsageKey(), used);
  return used;
}

// 路由写入已迁至 main-process/dsh/provider-route.js（同时写 settings.yaml 与 profile patch）
const dshProviderRoute = createProviderRoute({
  presets: DSH_PROVIDER_PRESETS,
  knownModels: ARK_AGENTPLAN_MODELS,
  log: console,
});

/** 确保 dsh 当前 provider 路由在 settings.yaml 与各 profile 的 patch 中保持一致 */
function ensureDshProviderRoute(dshHome, config) {
  dshProviderRoute.ensureProviderRoute(dshHome, config);
}

/**
 * 确保指定 profile 已安装 dsh-mcp-client 插件（缺失时同步安装，pnpm 在 PATH 时生效）。
 * 安装失败只告警不阻塞：failOnStartupError=false 保证 dsh 照常启动。
 * @param {string} dshHome
 * @param {string} profile - profile 名（sdk / web）
 */
function ensureDshMcpClientPlugin(dshHome, profile) {
  const profileName = profile || 'sdk';
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const pluginDir = path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-mcp-client');
  if (fs.existsSync(path.join(pluginDir, 'package.json'))) return true;

  // 必须使用 resolveDshBin()：打包后它优先返回 app.asar.unpacked 路径，
  // 独立 Node 无法读取 app.asar 内的文件
  const dshBin = resolveDshBin();
  if (!dshBin) {
    console.warn('[DSH] 未找到 dsh 可执行文件，跳过 mcp-client 插件安装');
    return false;
  }
  const { command, extraEnv } = resolveNodeCommand();
  try {
    fs.mkdirSync(profileDir, { recursive: true });
    const r = require('child_process').spawnSync(command, [dshBin, 'plugin', '--profile', profileName, 'add', '@deepseek-ai/dsh-mcp-client'], {
      cwd: profileDir,
      env: { ...process.env, ...extraEnv, DSH_HOME: dshHome },
      timeout: 120000,
      encoding: 'utf8',
    });
    if (r.status === 0) {
      console.log(`[DSH] dsh-mcp-client 插件安装完成 (profile=${profileName})`);
      return true;
    }
    console.warn(`[DSH] dsh-mcp-client 插件安装失败 (profile=${profileName}，下次启动重试):`, (r.stderr || '').slice(-300));
    return false;
  } catch (e) {
    console.warn('[DSH] dsh-mcp-client 插件安装异常:', e.message);
    return false;
  }
}

// ================= dsh Skills（随包分发的 ai-agent-team 技能集） =================

/**
 * 随包 skill 源根目录。
 * 开发态：<app>/vendor/skills；打包态：vendor 已在 asarUnpack，独立 Node 只能读
 * app.asar.unpacked 下的实体文件。
 */
function getBundledSkillsRoot() {
  if (app.isPackaged && /app\.asar/.test(__dirname)) {
    const unpacked = __dirname.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1');
    const candidate = path.join(unpacked, 'vendor', 'skills');
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, 'vendor', 'skills');
}

/** 读取 SKILL.md frontmatter 中的 name（dsh 仅接受 kebab-case 名称） */
function readSkillFrontmatterName(skillMdPath) {
  try {
    const txt = fs.readFileSync(skillMdPath, 'utf8');
    const m = txt.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return null;
    const n = m[1].match(/^name:\s*['"]?([a-z0-9][a-z0-9-]*)['"]?\s*$/m);
    return n ? n[1] : null;
  } catch (_) {
    return null;
  }
}

/** 源 skill 树签名（相对路径+大小+mtime），作为幂等同步依据 */
function skillTreeSignature(dir) {
  const crypto = require('crypto');
  const h = crypto.createHash('sha1');
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(d, ent.name);
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, r);
      } else if (ent.isFile()) {
        const st = fs.statSync(full);
        h.update(`${r}:${st.size}:${Math.floor(st.mtimeMs)}\n`);
      }
    }
  };
  walk(dir, '');
  return h.digest('hex');
}

/**
 * 把 vendor/skills 下全部合法 skill（含 SKILL.md）幂等同步到 {dshHome}/skills/。
 * dsh 的 dsh-skill-filesystem 会自动扫描该目录（source=user-dsh），无需改 dsh 配置。
 * 注意：只做文件复制，绝不安装 npm 依赖（依赖按需由 ensureSkillDeps 安装）；
 * 覆盖复制时保留目标目录中已有的 node_modules。
 */
function ensureDshSkills(dshHome) {
  const srcRoot = getBundledSkillsRoot();
  if (!fs.existsSync(srcRoot)) return { copied: [], skills: [] };
  const skillsRoot = path.join(dshHome, 'skills');
  fs.mkdirSync(skillsRoot, { recursive: true });
  const copied = [];
  const names = [];
  for (const ent of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name === 'node_modules') continue;
    const srcDir = path.join(srcRoot, ent.name);
    if (!fs.existsSync(path.join(srcDir, 'SKILL.md'))) continue;
    const fmName = readSkillFrontmatterName(path.join(srcDir, 'SKILL.md'));
    if (fmName) names.push(fmName);
    const dstDir = path.join(skillsRoot, ent.name);
    const sigFile = path.join(dstDir, '.memora-sig');
    let sig = '';
    try { sig = fs.readFileSync(sigFile, 'utf8').trim(); } catch (_) {}
    const newSig = skillTreeSignature(srcDir);
    try {
      if (sig === newSig && fs.existsSync(path.join(dstDir, 'SKILL.md'))) continue;
      fs.mkdirSync(dstDir, { recursive: true });
      fs.cpSync(srcDir, dstDir, {
        recursive: true,
        force: true,
        filter: (s) => !/(?:^|\/)node_modules(?:\/|$)/.test(s) && !/(?:^|\/)\.git(?:\/|$)/.test(s),
      });
      try { fs.writeFileSync(sigFile, newSig); } catch (_) {}
      copied.push(ent.name);
    } catch (e) {
      console.warn(`[DSH] skill ${ent.name} 同步失败:`, e.message);
    }
  }
  if (copied.length) console.log('[DSH] skills 已同步:', copied.join(', '));
  return { copied, skills: names };
}

/** 需要额外 npm 依赖的随包 skill 清单 */
const DSH_BUNDLED_SKILL_DEPS = {
  tidymydesktop: { kind: 'npm' },
  drawnote: { kind: 'playwright' },
};
const dshSkillDepsInflight = {};

/** 运行子进程并把 stdout/stderr 行实时回调（超时 SIGKILL） */
function runChildProcessLines(bin, args, opts, onLine) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = require('child_process').spawn(bin, args, {
        cwd: opts.cwd,
        env: opts.env || process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: !!opts.shell,
      });
    } catch (e) { reject(e); return; }
    let tail = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, opts.timeoutMs || 10 * 60 * 1000);
    const handle = (buf) => {
      const text = buf.toString();
      tail = (tail + text).slice(-6000);
      text.split(/\r?\n/).forEach((line) => {
        const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (clean && onLine) onLine(clean.slice(0, 500));
      });
    };
    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error((killed ? '安装超时（已终止）' : `进程退出码 ${code}`) + (tail ? `: ${tail.slice(-400)}` : '')));
    });
  });
}

/**
 * 按需为 skill 安装 npm 依赖（幂等 + 并发去重）。
 * - tidymydesktop：fs-extra/glob/semver/commander（纯 JS，体积小）
 * - drawnote：playwright 包 + Chromium 浏览器（约 150MB，仅首次，显式安装）
 * 用 .memora-deps-ok 戳记（含 package.json 哈希与 registry）避免重复安装。
 */
async function ensureSkillDeps(skillName, dshHome, onLog) {
  if (dshSkillDepsInflight[skillName]) return dshSkillDepsInflight[skillName];
  const job = (async () => {
    if (!DSH_BUNDLED_SKILL_DEPS[skillName]) return { skillDir: path.join(dshHome, 'skills', skillName), cached: true };
    const skillDir = path.join(dshHome, 'skills', skillName);
    if (!fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
      throw new Error(`skill 未安装: ${skillName}（请先重启应用触发同步）`);
    }
    const { command, extraEnv } = resolveNodeCommand();
    const npmCli = resolveNpmCli(command);
    const isWin = process.platform === 'win32';
    const npmBin = npmCli ? command : (isWin ? 'npm.cmd' : 'npm');
    const npmPrefix = npmCli ? [npmCli] : [];
    const registry = getDshRegistry();
    const crypto = require('crypto');
    const pkgFile = path.join(skillDir, 'package.json');
    const pkgHash = fs.existsSync(pkgFile)
      ? crypto.createHash('sha1').update(fs.readFileSync(pkgFile)).digest('hex') : '';
    const stampFile = path.join(skillDir, '.memora-deps-ok');
    const stampValue = `memora-skill-deps-v1\n${skillName}\n${pkgHash}\n${registry}`;

    const markerReady = () => {
      if (skillName === 'drawnote') {
        return fs.existsSync(path.join(skillDir, 'node_modules', 'playwright', 'package.json'));
      }
      if (skillName === 'tidymydesktop') {
        return fs.existsSync(path.join(skillDir, 'node_modules', 'fs-extra', 'package.json'));
      }
      return true;
    };
    let prevStamp = '';
    try { prevStamp = fs.readFileSync(stampFile, 'utf8'); } catch (_) {}
    if (markerReady() && prevStamp === stampValue) {
      onLog?.('依赖已就绪，跳过安装');
      return { skillDir, cached: true };
    }

    onLog?.(`正在为 ${skillName} 安装 npm 依赖（${registry}）…`);
    const installEnv = { ...process.env, ...extraEnv };
    // DrawNote 自带的 postinstall 用 detached npx 且不等待，行为不可控，统一关闭后显式装浏览器
    installEnv.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1';
    await runChildProcessLines(
      npmBin,
      [...npmPrefix, 'install', '--no-audit', '--no-fund', '--ignore-scripts', '--registry', registry],
      { cwd: skillDir, env: installEnv, timeoutMs: 5 * 60 * 1000 },
      onLog
    );

    if (skillName === 'drawnote') {
      const cli = path.join(skillDir, 'node_modules', 'playwright', 'cli.js');
      if (!fs.existsSync(cli)) throw new Error('playwright 安装不完整：缺少 cli.js');
      onLog?.('正在下载 Playwright Chromium（约 150MB，仅首次需要）…');
      const browserEnv = { ...process.env, ...extraEnv };
      if (/npmmirror/.test(registry)) {
        browserEnv.PLAYWRIGHT_DOWNLOAD_HOST = 'https://cdn.npmmirror.com/binaries/playwright';
      }
      await runChildProcessLines(
        command, [cli, 'install', 'chromium'],
        { cwd: skillDir, env: browserEnv, timeoutMs: 15 * 60 * 1000 },
        onLog
      );
    }

    try { fs.writeFileSync(stampFile, stampValue); } catch (_) {}
    onLog?.('依赖安装完成');
    return { skillDir, cached: false };
  })().finally(() => { delete dshSkillDepsInflight[skillName]; });
  dshSkillDepsInflight[skillName] = job;
  return job;
}

ipcMain.handle('dsh:ensure-skills', async () => {
  try {
    const dshHome = path.join(app.getPath('userData'), 'dsh-home');
    return { ok: true, ...ensureDshSkills(dshHome) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('dsh:skill-status', async (_event, payload) => {
  const skill = String((payload && payload.skill) || '').trim();
  if (!DSH_BUNDLED_SKILL_DEPS[skill]) return { ok: false, ready: false };
  const skillDir = path.join(app.getPath('userData'), 'dsh-home', 'skills', skill);
  const installed = fs.existsSync(path.join(skillDir, 'SKILL.md'));
  let ready = false;
  if (installed) {
    ready = skill === 'drawnote'
      ? fs.existsSync(path.join(skillDir, 'node_modules', 'playwright', 'package.json'))
      : fs.existsSync(path.join(skillDir, 'node_modules', 'fs-extra', 'package.json'));
  }
  return { ok: true, installed, ready, skillDir };
});

ipcMain.handle('dsh:prepare-skill', async (event, payload) => {
  const skill = String((payload && payload.skill) || '').trim();
  if (!DSH_BUNDLED_SKILL_DEPS[skill]) return { ok: false, error: `不支持的 skill: ${skill}` };
  const dshHome = path.join(app.getPath('userData'), 'dsh-home');
  try {
    ensureDshSkills(dshHome);
  } catch (e) {
    return { ok: false, error: `skill 同步失败: ${e.message}` };
  }
  const sendLog = (line) => {
    try { event.sender.send('dsh:skill-log', { skill, line: String(line) }); } catch (_) {}
  };
  try {
    const r = await ensureSkillDeps(skill, dshHome, sendLog);
    const workdir = skill === 'drawnote'
      ? path.join(app.getPath('userData'), 'dsh-workspace', 'drawnote')
      : '';
    return { ok: true, skillDir: r.skillDir, cached: r.cached, workdir };
  } catch (e) {
    console.warn(`[DSH] skill ${skill} 依赖准备失败:`, e.message);
    return { ok: false, error: e.message };
  }
});

/** 在 workdir（限 userData 内）查找最新产物文件（drawnote_*.png 等） */
ipcMain.handle('dsh:find-output', async (_event, payload) => {
  try {
    const dir = path.resolve(String(payload?.workdir || ''));
    const prefix = String(payload?.prefix || '');
    const ext = String(payload?.ext || '');
    const sinceMs = Number(payload?.sinceMs || 0);
    const userData = path.resolve(app.getPath('userData'));
    if (!dir.startsWith(userData)) return { ok: false, error: '目录不在应用数据范围内' };
    if (!fs.existsSync(dir)) return { ok: false, error: '目录不存在' };
    let best = null;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      if (prefix && !ent.name.startsWith(prefix)) continue;
      if (ext && !ent.name.toLowerCase().endsWith(ext.toLowerCase())) continue;
      const full = path.join(dir, ent.name);
      const st = fs.statSync(full);
      if (sinceMs && st.mtimeMs + 5000 < sinceMs) continue;
      if (!best || st.mtimeMs > best.mtimeMs) best = { name: ent.name, path: full, mtimeMs: st.mtimeMs, size: st.size };
    }
    return { ok: true, file: best };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/** 读取 userData 内图片为 dataUrl（DrawNote 产物预览） */
ipcMain.handle('dsh:read-image', async (_event, payload) => {
  try {
    const fp = path.resolve(String(payload?.filePath || ''));
    const userData = path.resolve(app.getPath('userData'));
    if (!fp.startsWith(userData)) return { success: false, error: '路径不被允许' };
    if (!/\.(png|jpe?g|webp)$/i.test(fp)) return { success: false, error: '仅支持 png/jpg/webp 图片' };
    const buf = fs.readFileSync(fp);
    const ext = path.extname(fp).slice(1).toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return { success: true, dataUrl: `data:image/${mime};base64,${buf.toString('base64')}`, path: fp };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

/** 在访达中定位 userData 内的产物文件 */
ipcMain.handle('dsh:reveal-output', async (_event, payload) => {
  try {
    const fp = path.resolve(String(payload?.filePath || ''));
    const userData = path.resolve(app.getPath('userData'));
    if (!fp.startsWith(userData) || !fs.existsSync(fp)) return { ok: false, error: '文件不存在或路径不被允许' };
    require('electron').shell.showItemInFolder(fp);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/**
 * 确保 {dshHome}/cordis.patch.yml 中豆包搜索 Harness 条目与配置一致。
 * 火山 provider + 开关开启 → 写入 mcp-byted-search 条目；否则移除。
 * 用带标记块管理，不覆盖用户手写的其它 patch 条目。
 */
function ensureDshHarness(dshHome, config) {
  const patchPath = path.join(dshHome, 'cordis.patch.yml');
  const beginMark = '# >>> memora-dsh-harness (managed-by-memora)';
  const endMark = '# <<< memora-dsh-harness';
  const enabled = config.provider === 'volcano-ark' && config.searchHarness !== false;

  fs.mkdirSync(dshHome, { recursive: true });
  let existing = '';
  try { existing = fs.readFileSync(patchPath, 'utf8'); } catch (_) {}

  let block = '';
  if (enabled) {
    block = [
      '# >>> memora-dsh-harness (managed-by-memora)',
      '# 火山 AgentPlan Harness —— 豆包搜索（联网搜索，每月 500 次免费额度）',
      '# 凭据经 ASK_ECHO_SEARCH_INFINITY_API_KEY 注入 Agent Plan 专属 Key',
      '- insert:',
      '    - id: mcp-byted-search',
      "      name: '@deepseek-ai/dsh-mcp-client'",
      '      config:',
      '        serverName: byted-search',
      '        transport: stdio',
      '        command: uvx',
      '        args:',
      "          - '--from'",
      "          - 'git+https://github.com/volcengine/mcp-server#subdirectory=server/mcp_server_askecho_search_infinity'",
      "          - 'mcp-server-askecho-search-infinity'",
      '        env:',
      '          ASK_ECHO_SEARCH_INFINITY_API_KEY: !!js process.env.MEMORA_DSH_ROUTE_KEY',
      '        failOnStartupError: false',
      '# <<< memora-dsh-harness',
      '',
    ].join('\n');
  }

  const beginIdx = existing.indexOf(beginMark);
  let next = '';
  if (beginIdx >= 0) {
    const endIdx = existing.indexOf(endMark, beginIdx);
    if (endIdx >= 0) {
      next = existing.slice(0, beginIdx) + block + existing.slice(endIdx + endMark.length + 1);
    } else {
      next = existing + '\n' + block;
    }
  } else if (block) {
    next = existing + (existing && !existing.endsWith('\n') ? '\n' : '') + block;
  } else {
    return; // 无条目也无需移除
  }

  if (next !== existing) {
    fs.writeFileSync(patchPath, next);
    console.log(enabled ? '[DSH] 豆包搜索 Harness 已启用（cordis.patch.yml）' : '[DSH] 豆包搜索 Harness 已关闭');
  }

  if (enabled) ensureDshMcpClientPlugin(dshHome);
}

/**
 * Memora 自己的 MCP server 入口路径。
 * 打包后独立 Node（vendor / 系统）无法读取 app.asar 内部，src/mcp/** 已加入 asarUnpack，
 * 因此打包环境优先使用 app.asar.unpacked 下的实体文件；开发态直接用源码路径。
 */
function getMemoraMcpEntry() {
  if (app.isPackaged && /app\.asar/.test(__dirname)) {
    const unpackedRoot = __dirname.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1');
    const candidate = path.join(unpackedRoot, 'src', 'mcp', 'memora-server.js');
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, 'src', 'mcp', 'memora-server.js');
}

/**
 * 把 Memora MCP（待办/笔记/记忆/知识/画像/公开配置/文件/日程，33 个工具）
 * 写入 {dshHome}/cordis.patch.yml 的受管块，使 dsh 智能体可直接访问 Memora 数据。
 * marker: # >>> memora-mcp（与搜索 harness 块相互独立，可共存）。
 * 独立受管块幂等覆写；命令使用 resolveNodeCommand() 解析的随包/系统 Node，
 * 网关地址与 Token 直接经 env 注入，子进程无需自行读 gateway.json。
 */
function ensureDshMemoraMcp(dshHome) {
  const patchPath = path.join(dshHome, 'cordis.patch.yml');
  const beginMark = '# >>> memora-mcp (managed-by-memora)';
  const endMark = '# <<< memora-mcp';

  const { command, extraEnv } = resolveNodeCommand();
  const entry = getMemoraMcpEntry();
  let gw = {};
  try { gw = require('./src/gateway/server').getGatewayInfo() || {}; } catch (_) {}
  const yamlQ = (s) => `'${String(s).replace(/'/g, "''")}'`;

  const envLines = [
    `          MEMORA_USER_DATA: ${yamlQ(app.getPath('userData'))}`,
  ];
  if (gw.port && gw.token) {
    envLines.push(`          MEMORA_GATEWAY_URL: ${yamlQ(`http://127.0.0.1:${gw.port}`)}`);
    envLines.push(`          MEMORA_TOKEN: ${yamlQ(gw.token)}`);
  }
  if (extraEnv && extraEnv.ELECTRON_RUN_AS_NODE) {
    envLines.push("          ELECTRON_RUN_AS_NODE: '1'");
  }

  const block = [
    beginMark,
    '# Memora 个人数据 MCP —— 待办/笔记/记忆/知识/画像/配置/文件/日程（经本地网关 Bearer 鉴权）',
    '- insert:',
    '    - id: mcp-memora',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: memora',
    '        transport: stdio',
    `        command: ${yamlQ(command)}`,
    '        args:',
    `          - ${yamlQ(entry)}`,
    '        env:',
    ...envLines,
    '        failOnStartupError: false',
    endMark,
    '',
  ].join('\n');

  fs.mkdirSync(dshHome, { recursive: true });
  let existing = '';
  try { existing = fs.readFileSync(patchPath, 'utf8'); } catch (_) {}
  const beginIdx = existing.indexOf(beginMark);
  let next = '';
  if (beginIdx >= 0) {
    const endIdx = existing.indexOf(endMark, beginIdx);
    if (endIdx >= 0) {
      next = existing.slice(0, beginIdx) + block + existing.slice(endIdx + endMark.length + 1);
    } else {
      next = existing + '\n' + block;
    }
  } else {
    next = existing + (existing && !existing.endsWith('\n') ? '\n' : '') + block;
  }
  if (next !== existing) {
    fs.writeFileSync(patchPath, next);
    console.log('[DSH] Memora MCP 已挂接（cordis.patch.yml → memora，33 工具）');
  }
}

/**
 * 确保 {dshHome}/settings.yaml 中 dsh Web 的 ui-theme 与 Memora 当前主题一致。
 * 用带标记块管理（命名空间 ui-theme，字段 preference/fontSize）：
 *   - 首帧由 dsh 首页内联引导脚本读取，写入 dark 可避免暗色主题闪白；
 *   - 运行时 webview 内仍会用 insertCSS + body 属性做实时切换，此块保证重启后首帧正确；
 *   - Memora 是主题权威方，每次 web 启动前以本块幂等覆写。
 */
function ensureDshWebTheme(dshHome, options) {
  const dark = !!(options && options.dark);
  const settingsPath = path.join(dshHome, 'settings.yaml');
  const beginMark = '# >>> memora-dsh-ui-theme (managed-by-memora)';
  const endMark = '# <<< memora-dsh-ui-theme';
  const block = [
    beginMark,
    'ui-theme:',
    `  preference: ${dark ? 'dark' : 'light'}`,
    '  fontSize: 14',
    endMark,
  ].join('\n') + '\n';

  fs.mkdirSync(dshHome, { recursive: true });
  let existing = '';
  try { existing = fs.readFileSync(settingsPath, 'utf8'); } catch (_) {}
  const beginIdx = existing.indexOf(beginMark);
  let next = '';
  if (beginIdx >= 0) {
    const endIdx = existing.indexOf(endMark, beginIdx);
    if (endIdx >= 0) {
      next = existing.slice(0, beginIdx) + block + existing.slice(endIdx + endMark.length + 1);
    } else {
      next = existing + '\n' + block;
    }
  } else {
    next = existing + (existing && !existing.endsWith('\n') ? '\n' : '') + block;
  }
  if (next !== existing) {
    fs.writeFileSync(settingsPath, next);
    console.log(`[DSH] ui-theme 已同步: ${dark ? 'dark' : 'light'}`);
  }
}

// DSH 运行时单例（进程生命周期内复用；配置变更时在 invoke 内检测并重启）
let dshRuntime = null;

// ─── DSH 轮次服务（机械搬迁自原 dsh:invoke 内联逻辑）───
// 主窗口对话 / 小忆面板对话 / 待办执行共用同一实现；DshRuntime 仍由本文件持有单一实例。
let dshTurnService = null;

/** 把轮次服务的状态回调映射到桌面宠物状态总线 */
function mapPetTurnState(kind, active) {
  switch (kind) {
    case 'connecting': petConnecting(active); break;
    case 'thinking': petThinking(active, 'dsh'); break;
    case 'working': petWorking(active); break;
    case 'speaking': petSpeaking(active); break;
    case 'subagent': petSubagent(active); break;
    case 'error': petError(active); break;
    case 'reset': if (active) petDshReset(); break;
    default: break;
  }
}

function ensureDshTurn() {
  if (!dshTurnService) {
    dshTurnService = createTurnService({
      getConfig: getDSHConfig,
      getSetting,
      setSetting,
      getRuntime: () => dshRuntime,
      setRuntime: (rt) => { dshRuntime = rt; },
      ensureProviderRoute: ensureDshProviderRoute,
      ensureHarness: ensureDshHarness,
      ensureMemoraMcp: ensureDshMemoraMcp,
      ensureDoubaoMcp: ensureDshDoubaoMcp,
      ensureMcpClientPlugin: ensureDshMcpClientPlugin,
      ensureSkills: ensureDshSkills,
      searchUsage: {
        incr: incrDshSearchUsage,
        key: dshSearchUsageKey,
        limit: () => BYTED_SEARCH_MONTHLY_LIMIT,
      },
      getProviderEnv: dshProviderEnvFallback,
      log: console,
    });
  }
  return dshTurnService;
}

/** 待办写作意图的 LLM 兜底分类器（结构化输出，供 pet-agent 注入） */
async function classifyTaskIntentLLM(prompt) {
  const result = await callAI({
    module: 'pet_task_intent',
    category: 'lowvol',
    messages: [
      { role: 'system', content: '你是任务分类器，只输出 JSON，不要解释。' },
      { role: 'user', content: prompt },
    ],
    structured: true,
  });
  const resp = result && result.response;
  if (!resp) return '';
  let data;
  try { data = await resp.json(); } catch (_) { return ''; }
  const choice = data && data.choices && data.choices[0];
  const content = choice && choice.message && choice.message.content;
  return typeof content === 'string' ? content : '';
}

/** 面板「快速问答」：直连 LLM（不走 DSH/ADP），流式返回翻译/术语/润色等短答 */
const petQuickChat = createQuickChat({
  request: ({ messages, signal }) => auditedDeepSeekCall({
    module: 'pet_quick_chat',
    apiConfig: getAPIConfig(),
    messages,
    fetchOptions: { stream: true, temperature: 0.6 },
    signal,
  }),
  log: console,
});

/** 助理豆姐排班：一次非流式 LLM 调用，返回 JSON 文本（业务解析在 expert-team/daily-plan.js） */
async function callExpertTeamLLM({ messages }) {
  const { response } = await auditedDeepSeekCall({
    module: 'expert_team_plan',
    apiConfig: getAPIConfig(),
    messages,
    fetchOptions: { temperature: 0.3 },
  });
  if (!response || !response.ok) {
    throw new Error(`LLM HTTP ${response ? response.status : 'NO_RESPONSE'}`);
  }
  if (response._fullContent) return response._fullContent;
  try {
    const data = await response.json();
    return data?.choices?.[0]?.message?.content || '';
  } catch (_) {
    return '';
  }
}

// 设置（LLM / dsh 任一面板）保存后，把最新解析配置同步到 dsh SDK 运行时与 Web 工作台。
// 单例经 getter 实时获取，闭包不捕获；防抖合并同一轮设置保存中的多次写入。
const { createDshConfigSync } = require('./main-process/dsh-config-sync');
const dshConfigSync = createDshConfigSync({
  getRuntime: () => dshRuntime,
  setRuntime: (rt) => { dshRuntime = rt; },
  getWebServer: () => dshWebServer,
  restartWeb: async () => {
    if (dshWebServer) await dshWebServer.stop();
    return startDshWeb();
  },
  onWarn: (msg) => console.warn(msg),
});

// 获取 DSH 配置（合并默认值与用户设置）
function getDSHConfig() {
  const userDataPath = app.getPath('userData');
  const provider = getSetting('dsh_provider') || DEFAULT_DSH_CONFIG.provider;
  const preset = DSH_PROVIDER_PRESETS[provider] || {};

  // Key 回退链：DSH 专属 key → provider 内置 key（随包初始化配置）
  // → Memora LLM「生效配置」（组织云端 / 用户填写 / 内置默认 key）→ 环境变量（仅官方 provider）。
  // 语义（用户确认）：以 dsh 设置项为默认值；未单独配置时退阶复用 LLM 配置。
  const dshKey = getSetting('dsh_api_key');
  // 仅当存储的 key 属于当前 provider 时复用；属于其他 provider 时走预设 key / LLM 配置
  const keyProvider = getSetting('dsh_api_key_provider');
  const dshKeyForProvider = !keyProvider || keyProvider === provider ? dshKey : '';
  const llm = getAPIConfig();
  let apiKey = dshKeyForProvider || preset.apiKey || llm.apiKey || '';
  if (!apiKey && provider === 'deepseek-official') {
    apiKey = process.env.DEEPSEEK_API_KEY || '';
  }
  // 模型回退链：DSH 专属模型 → LLM 生效模型 → 默认模型
  let model = getSetting('dsh_model') || llm.model || '';

  // baseURL：默认用 dsh provider 预设；仅在该预设无内置 key、退阶复用 LLM 配置时
  // 跟随 LLM 端点，保证 key 与端点同体系。
  let baseUrl = preset.baseUrl || '';
  if (!dshKeyForProvider && !preset.apiKey && llm.baseUrl) baseUrl = llm.baseUrl;

  return {
    apiKey: apiKey || '',
    provider,
    baseUrl,
    searchHarness: getSetting('dsh_search_harness') !== 'false' && getSetting('dsh_search_harness') !== false,
    // 自动升级：缺省（未设置）视为开启
    autoUpgrade: getSetting('dsh_auto_upgrade') !== false && getSetting('dsh_auto_upgrade') !== 'false',
    searchUsage: getDshSearchUsage(),
    model: model || DEFAULT_DSH_CONFIG.model,
    defaultWorkdir: getSetting('dsh_default_workdir') || path.join(userDataPath, 'dsh-workspace'),
    // 运行环境信息（供 UI 提示）
    nodeInfo: (() => {
      const { command, warning } = resolveNodeCommand();
      return { command, warning };
    })(),
  };
}

/**
 * DSH 自定义 provider 的 key 兜底注入。
 * 用户在 dsh 模型设置里可能自建 provider（apiKeyEnv 指向 VOCL_API_KEY / GEMINI_API_KEY 等），
 * dsh 只从进程环境或自己的凭据库解析；升级/重装/清凭据后这些 ref 会丢，表现为「生成失败」。
 * 这里用 Memora 已有的同体系 key 兜底（外部已设置的env优先，不覆盖）。
 */
function dshProviderEnvFallback() {
  const env = {};
  const llm = getAPIConfig();
  if (!process.env.VOCL_API_KEY && llm.apiKey && /volces\.com/i.test(llm.baseUrl || '')) {
    env.VOCL_API_KEY = llm.apiKey;
  }
  const geminiPreset = DSH_PROVIDER_PRESETS['gemini-gateway'];
  if (!process.env.GEMINI_API_KEY && geminiPreset && geminiPreset.apiKey) {
    env.GEMINI_API_KEY = geminiPreset.apiKey;
  }
  return env;
}

ipcMain.handle('dsh:get-config', async () => getDSHConfig());

ipcMain.handle('dsh:set-config', async (event, config) => {
  if (!config) return { success: false, error: '参数错误' };
  if (config.apiKey !== undefined) {
    setSetting('dsh_api_key', config.apiKey);
    setSetting('dsh_api_key_provider', config.provider || getSetting('dsh_provider') || DEFAULT_DSH_CONFIG.provider);
  }
  if (config.provider !== undefined) setSetting('dsh_provider', config.provider);
  if (config.model !== undefined) setSetting('dsh_model', config.model);
  if (config.searchHarness !== undefined) setSetting('dsh_search_harness', config.searchHarness);
  if (config.autoUpgrade !== undefined) setSetting('dsh_auto_upgrade', !!config.autoUpgrade);
  if (config.defaultWorkdir !== undefined) setSetting('dsh_default_workdir', config.defaultWorkdir);
  // 配置变更后同步到 dsh：关闭 SDK 运行时（下次 invoke 懒启动），Web 工作台运行中则重拉。
  // 防抖：与同轮 LLM 配置保存（set-api-config）合并为一次重启。
  await dshConfigSync.applyConfigChange();
  return { success: true };
});

ipcMain.handle('dsh:new-session', async () => {
  ensureDshTurn().resetSession();
  return { success: true };
});

ipcMain.handle('dsh:pick-directory', async () => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    message: '选择 DSH 工作目录',
  });
  if (result.canceled || result.filePaths.length === 0) return { success: false };
  return { success: true, path: result.filePaths[0] };
});

// 测试 DSH 连接（验证 Node 环境 + API Key 有效性，按 provider 路由端点）
ipcMain.handle('dsh:test-connection', async () => {
  const config = getDSHConfig();
  if (!config.apiKey) {
    return { ok: false, error: 'API Key 未配置，请先在 DSH 设置中填写' };
  }
  if (config.nodeInfo.warning) {
    return { ok: false, error: config.nodeInfo.warning };
  }
  const preset = DSH_PROVIDER_PRESETS[config.provider] || {};
  const baseUrl = (config.baseUrl || preset.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const testModel = config.model || preset.model || 'deepseek-v4-flash';
  const startTime = Date.now();
  try {
    // 直接调用对应 provider 的 OpenAI 兼容端点验证 key 有效性
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: testModel,
        max_tokens: 5,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    const latency = Date.now() - startTime;
    if (response.ok) {
      return { ok: true, latency, model: testModel };
    }
    const errText = await response.text().catch(() => '');
    let errorMsg = `HTTP ${response.status}`;
    try {
      const errJson = JSON.parse(errText);
      errorMsg = errJson.error?.message || errJson.message || errorMsg;
    } catch (_) {
      errorMsg += `: ${errText.substring(0, 200)}`;
    }
    return { ok: false, error: errorMsg, latency, httpStatus: response.status };
  } catch (err) {
    return { ok: false, error: err.message, latency: Date.now() - startTime };
  }
});

ipcMain.handle('dsh:stop', async () => {
  // dsh 协议无 mid-turn cancel：停掉整个运行时（下次 invoke 会重新拉起）
  // abortTurn 会向当前轮的 sink 补发 done；无活动轮次时仍向主窗口补一发，保持原有行为
  const { active } = await ensureDshTurn().abortTurn();
  if (!active) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('dsh:stream', { event: 'done', aborted: true, result: '' });
    }
    petThinking(false, 'dsh'); // 桌面宠物：取消会话，退出思考态
  }
  return { success: true };
});

// DSH 流式调用（核心）—— 实现已搬迁至 main-process/dsh/turn-service.js
// 此处仅做装配：主窗口 sink + 宠物状态映射，返回结构保持 { success, ... }
ipcMain.handle('dsh:invoke', async (event, payload) => {
  const p = payload || {};
  return ensureDshTurn().runTurn({
    message: p.message,
    attachments: p.attachments,
    sessionId: p.sessionId,
    systemRole: p.systemRole,
    workdir: p.workdir,
    sink: (data) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('dsh:stream', data);
    },
    onState: mapPetTurnState,
  });
});

// ============ 原生 dsh Web 工作台（嵌入 AI 助手区域）============

const DSH_REGISTRY_NPMMIRROR = 'https://registry.npmmirror.com';
const DSH_REGISTRY_OFFICIAL = 'https://registry.npmjs.org';
const DSH_LATEST_TTL_MS = 60 * 60 * 1000; // npm view 结果缓存 1 小时

let dshWebServer = null;
let dshThemeDark = false;
let dshUpgradeRunning = false;
let dshLatestCache = { version: null, registry: null, at: 0 };

function getDshRegistry() {
  const r = (getSetting('dsh_registry') || DSH_REGISTRY_NPMMIRROR).trim();
  return r || DSH_REGISTRY_NPMMIRROR;
}

function getDshOverlayRoot() {
  return path.join(app.getPath('userData'), 'dsh-runtime');
}

/** 读取 dsh-runtime.old 备份树中的 dsh 版本号（供「还原最近版本」展示），无备份返回 null */
function getDshPreviousVersion() {
  try {
    const p = path.join(`${getDshOverlayRoot()}.old`, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    if (!fs.existsSync(p)) return null;
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    return m.version || null;
  } catch (_) {
    return null;
  }
}

/** 初始化 web server 单例：注入 overlay、接线状态广播与日志（幂等） */
function initDshWebServer() {
  if (dshWebServer) return dshWebServer;
  setDshOverlayDir(getDshOverlayRoot());
  dshWebServer = new DshWebServer();
  dshWebServer.onStatus((s) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('dsh-web:status', s);
    }
  });
  dshWebServer.onLog((level, msg) => {
    if (level === 'error') console.error('[DSH-WEB]', msg);
    else if (level === 'warn') console.warn('[DSH-WEB]', msg);
    else console.log('[DSH-WEB]', msg);
  });
  return dshWebServer;
}

/** web 启动前的配置就绪：provider 路由 / 搜索 harness / web 主题 / web profile 插件 */
function prepareDshWeb() {
  const config = getDSHConfig();
  const dshHome = path.join(app.getPath('userData'), 'dsh-home');

  // 豆包搜索月度额度重置（与 dsh:invoke 路径同一逻辑）
  try {
    const disabledMonth = getSetting('dsh_search_disabled_month');
    const curMonth = dshSearchUsageKey().replace('dsh_search_usage_', '');
    if (disabledMonth && disabledMonth !== curMonth && getSetting('dsh_search_harness') === false) {
      setSetting('dsh_search_harness', true);
      setSetting('dsh_search_disabled_month', '');
      config.searchHarness = true;
      console.log('[DSH] 豆包搜索月度额度已重置，自动恢复联网搜索');
    }
  } catch (_) {}

  try { ensureDshProviderRoute(dshHome, config); } catch (e) { console.warn('[DSH] 写入 settings.yaml 路由失败:', e.message); }
  try { ensureDshHarness(dshHome, config); } catch (e) { console.warn('[DSH] 配置豆包搜索 Harness 失败:', e.message); }
  try { ensureDshWebTheme(dshHome, { dark: dshThemeDark }); } catch (e) { console.warn('[DSH] 同步 ui-theme 失败:', e.message); }
  // Memora 自己的 MCP（33 工具）始终挂接，与搜索 harness 开关无关
  try { ensureDshMemoraMcp(dshHome); } catch (e) { console.warn('[DSH] 挂接 Memora MCP 失败:', e.message); }
  // 豆包 CLI 执行 MCP（独立受管块）
  try { ensureDshDoubaoMcp(dshHome); } catch (e) { console.warn('[DSH] 挂接豆包 CLI MCP 失败:', e.message); }
  // mcp-client 插件：Memora MCP 必需；搜索 harness 同样依赖
  try { ensureDshMcpClientPlugin(dshHome, 'web'); } catch (e) { console.warn('[DSH] web profile 插件安装失败:', e.message); }
  // 随包 skills 同步（web 工作台启动前，dsh 启动时一次性扫描 skills 目录）
  try { ensureDshSkills(dshHome); } catch (e) { console.warn('[DSH] skills 同步失败:', e.message); }

  return {
    config,
    options: {
      dshHome,
      cwd: config.defaultWorkdir,
      nodeEnv: {
        DEEPSEEK_API_KEY: config.apiKey || '',
        MEMORA_DSH_ROUTE_KEY: config.apiKey || '',
        ...dshProviderEnvFallback(),
      },
    },
  };
}

/** 启动（或复用）web 工作台，返回渲染层所需的加载信息 */
async function startDshWeb() {
  initDshWebServer();
  const prep = prepareDshWeb();
  const url = await dshWebServer.start(prep.options);
  return {
    ok: true,
    url,
    hasKey: !!prep.config.apiKey,
    nodeWarning: prep.config.nodeInfo.warning || null,
    state: dshWebServer.state,
  };
}

/** 解析与系统 Node 同发行版的 npm-cli.js（避免 Windows .cmd / shell 依赖） */
function resolveNpmCli(nodeCommand) {
  if (nodeCommand === process.execPath) return null;
  const candidates = [];
  if (nodeCommand && path.isAbsolute(nodeCommand)) {
    let real = nodeCommand;
    try { real = fs.realpathSync(nodeCommand); } catch (_) {}
    candidates.push(path.join(path.dirname(real), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    candidates.push(path.join(path.dirname(nodeCommand), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  // 随包 npm 兜底：vendor/lib 与 vendor/<platform-arch>/node 同级打包（见 extraResources）
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'vendor', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  try {
    candidates.push(path.join(app.getAppPath(), 'vendor', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  } catch (_) {}
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return null;
}

ipcMain.handle('dsh-web:start', async () => {
  try {
    return await startDshWeb();
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('dsh-web:stop', async () => {
  if (!dshWebServer) return { ok: true };
  try { await dshWebServer.stop(); } catch (_) {}
  return { ok: true };
});

ipcMain.handle('dsh-web:restart', async () => {
  try {
    if (dshWebServer) await dshWebServer.stop();
    return await startDshWeb();
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('dsh-web:status', async () => {
  return dshWebServer ? dshWebServer.getStatus() : { state: 'idle', url: null };
});

// 渲染层主题变更：仅缓存明暗并更新持久块（实时切换由 webview 端 executeJavaScript/insertCSS 完成）
ipcMain.handle('dsh:theme-sync', async (_event, payload) => {
  dshThemeDark = !!(payload && payload.dark);
  try {
    const dshHome = path.join(app.getPath('userData'), 'dsh-home');
    ensureDshWebTheme(dshHome, { dark: dshThemeDark });
  } catch (_) {}
  return { ok: true };
});

// 版本信息：内置 / 当前生效（overlay 优先）/ 最新（缓存）
ipcMain.handle('dsh:version-info', async () => {
  initDshWebServer();
  const info = getDshVersionInfo();
  return {
    ...info,
    previousVersion: getDshPreviousVersion(),
    latest: dshLatestCache.version,
    latestCheckedAt: dshLatestCache.at || null,
    registry: getDshRegistry(),
    upgrading: dshUpgradeRunning,
  };
});

ipcMain.handle('dsh:set-registry', async (_event, registry) => {
  const r = (registry || '').trim();
  if (!r) return { ok: false, error: 'registry 不能为空' };
  setSetting('dsh_registry', r);
  dshLatestCache = { version: null, registry: null, at: 0 };
  return { ok: true, registry: r };
});

// 检查更新：registry HTTP 查询（15s 超时；1 小时缓存，force 绕过）。
// 抽成命名函数：IPC 与自动升级巡检调度共用同一条链路与缓存。
async function checkDshUpdate(opts) {
  opts = opts || {};
  const registry = opts.registry || getDshRegistry();
  const force = !!(opts && opts.force);
  const now = Date.now();
  if (!force && dshLatestCache.version && dshLatestCache.registry === registry && now - dshLatestCache.at < DSH_LATEST_TTL_MS) {
    return { ok: true, version: dshLatestCache.version, cached: true };
  }

  // 1) 直连 registry 的 dist-tag 端点：不依赖系统 npm。
  //    打包版使用随包 Node（vendor/<platform>/node，目录内没有 npm），
  //    且 GUI 启动拿不到 shell PATH，spawn('npm') 会 ENOENT。
  try {
    const url = `${registry.replace(/\/+$/, '')}/@deepseek-ai/dsh/latest`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const meta = await res.json();
      const version = String((meta && meta.version) || '').trim();
      if (/^\d+\.\d+\.\d+/.test(version)) {
        dshLatestCache = { version, registry, at: now };
        return { ok: true, version, cached: false };
      }
    }
  } catch (_) { /* 网络异常时回退 npm view */ }

  // 2) 回退：npm view（系统 npm 可用时，兼容自定义私有 registry 场景）
  try {
    const { command, extraEnv } = resolveNodeCommand();
    const npmCli = resolveNpmCli(command);
    const isWin = process.platform === 'win32';
    const bin = npmCli ? command : (isWin ? 'npm.cmd' : 'npm');
    const args = npmCli
      ? [npmCli, 'view', '@deepseek-ai/dsh', 'version', '--registry', registry]
      : ['view', '@deepseek-ai/dsh', 'version', '--registry', registry];
    const r = require('child_process').spawnSync(bin, args, {
      env: { ...process.env, ...extraEnv },
      timeout: 15000,
      encoding: 'utf8',
      shell: !npmCli && isWin,
    });
    if (r.status !== 0) {
      return { ok: false, error: `npm view 失败: ${(r.stderr || r.error?.message || '').slice(-300)}` };
    }
    const version = (r.stdout || '').trim().split('\n').pop().trim();
    if (!/^\d+\.\d+\.\d+/.test(version)) {
      return { ok: false, error: `无法解析版本号: ${(r.stdout || '').slice(-100)}` };
    }
    dshLatestCache = { version, registry, at: now };
    return { ok: true, version, cached: false };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
ipcMain.handle('dsh:check-update', (_event, opts) => checkDshUpdate(opts));

/**
 * dsh 语义版本比较：取 x.y.z 数值段比较；同为三段时正式版 > 预发布版（rc/beta 等）。
 * @returns 1(a>b) / -1(a<b) / 0（相等或无法解析时按相等处理）
 */
function compareDshVersions(a, b) {
  const parse = (v) => {
    const m = String(v || '').trim().match(/^(\d+)\.(\d+)\.(\d+)(?:[-_.]?(.*))?$/);
    if (!m) return null;
    return { nums: [+m[1], +m[2], +m[3]], pre: m[4] || '' };
  };
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

// 升级忙碌守卫：web/sdk 任一在运行且未 force 时，先让前端二次确认
function dshRuntimeBusy() {
  const web = dshWebServer && (dshWebServer.state === 'running' || dshWebServer.state === 'starting');
  const sdk = dshRuntime && dshRuntime.running;
  return !!(web || sdk);
}

/**
 * 一键升级：userData/dsh-runtime 内安装自包含 dsh 运行树。
 * 先装到 dsh-runtime.new，校验通过后与现网目录原子改名；失败保留旧版本，内置副本永远兜底。
 * 抽成命名函数：IPC 手动升级与自动升级巡检共用。
 */
async function performDshUpgrade(opts) {
  opts = opts || {};
  if (dshUpgradeRunning) return { ok: false, error: '已有升级任务进行中' };
  const target = (opts && (opts.version || 'latest') || 'latest').trim() || 'latest';
  const registry = ((opts && opts.registry) || getDshRegistry()).trim();
  const force = !!(opts && opts.force);

  if (dshRuntimeBusy() && !force) {
    return { ok: false, busy: true, error: 'dsh 工作台正在运行，升级将重启服务并中断当前会话，请确认后继续' };
  }

  dshUpgradeRunning = true;
  const send = (p) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('dsh:upgrade-progress', p);
  };

  const overlayRoot = getDshOverlayRoot();
  const staging = `${overlayRoot}.new`;
  const backup = `${overlayRoot}.old`;

  try {
    // 1. 停服（web + sdk）
    send({ phase: 'stopping', message: '正在停止 dsh 服务…' });
    if (dshWebServer) { try { await dshWebServer.stop(); } catch (_) {} }
    if (dshRuntime) { try { await dshRuntime.shutdown(); } catch (_) {} dshRuntime = null; }

    // 2. 准备暂存目录与最小 package.json
    await fs.promises.rm(staging, { recursive: true, force: true });
    await fs.promises.mkdir(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify({
      name: 'memora-dsh-runtime',
      private: true,
      dependencies: { '@deepseek-ai/dsh': target },
    }, null, 2) + '\n');

    // 3. npm install（行级进度推送）
    const { command, extraEnv, warning } = resolveNodeCommand();
    const npmCli = resolveNpmCli(command);
    const nodeVersion = (() => {
      try {
        return require('child_process').execFileSync(command, ['--version'], {
          timeout: 5000, encoding: 'utf8', env: { ...process.env, ...extraEnv },
        }).trim();
      } catch (_) { return 'unknown'; }
    })();
    const diagnostics = `node=${command} (${nodeVersion}), npm=${npmCli || 'PATH 中的 npm'}, registry=${registry}`;
    if (warning) throw new Error(`${warning}（${diagnostics}）`);
    const isWin = process.platform === 'win32';
    const bin = npmCli ? command : (isWin ? 'npm.cmd' : 'npm');
    const args = npmCli
      ? [npmCli, 'install', '--no-audit', '--no-fund', '--registry', registry]
      : ['install', '--no-audit', '--no-fund', '--registry', registry];

    send({ phase: 'installing', message: `正在从 ${registry} 下载 dsh ${target === 'latest' ? '最新版' : target}…` });
    await new Promise((resolve, reject) => {
      let tail = '';
      let child;
      try {
        child = require('child_process').spawn(bin, args, {
          cwd: staging,
          env: { ...process.env, ...extraEnv },
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: !npmCli && isWin,
        });
      } catch (e) { reject(e); return; }
      const onData = (buf) => {
        const text = buf.toString();
        tail = (tail + text).slice(-4000);
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim();
          if (t) send({ phase: 'installing', message: t.slice(0, 200) });
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.stdout.on('error', (e) => console.warn('[DSH-UPGRADE] stdout:', e.message));
      child.stderr.on('error', () => {});
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`npm install 退出码 ${code}（${diagnostics}）${tail ? `: ${tail.slice(-300)}` : ''}`));
      });
    });

    // 4. 校验安装树完整可运行
    const installedPkg = path.join(staging, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    if (!fs.existsSync(installedPkg)) throw new Error('安装完成但未找到 @deepseek-ai/dsh，请检查 registry 或网络后重试');
    const installedVersion = JSON.parse(fs.readFileSync(installedPkg, 'utf8')).version;
    // Node 版本兼容提示：新版 dsh 可能声明更高的 engines.node（仅警告，不阻塞）
    let engineWarning = '';
    try {
      const engines = JSON.parse(fs.readFileSync(installedPkg, 'utf8')).engines || {};
      const required = String(engines.node || '');
      const needMajor = parseInt((required.match(/(\d+)/) || [])[1], 10);
      const haveMajor = parseInt(String(nodeVersion).replace(/^v/, ''), 10);
      if (Number.isFinite(needMajor) && Number.isFinite(haveMajor) && haveMajor < needMajor) {
        engineWarning = `dsh ${installedVersion} 声明需要 Node ${required}，当前 ${nodeVersion}。如遇异常请恢复内置版本。`;
        send({ phase: 'installing', message: engineWarning });
      }
    } catch (_) {}
    const prevOverlayDir = require('./dsh/dshClient').getDshOverlayDir();
    setDshOverlayDir(staging);
    if (!resolveDshBin()) {
      setDshOverlayDir(prevOverlayDir);
      throw new Error(`dsh ${installedVersion} 安装树缺少可执行入口，已拒绝启用`);
    }
    setDshOverlayDir(overlayRoot);

    // 5. 原子切换：staging → 正式；现网 overlay 改名为 .old 保留（仅留一份上一版本，
    //    供「还原最近版本」在相邻两版间互换；从未升级过（无 overlay）则不产生 .old）
    send({ phase: 'activating', message: `正在启用 dsh ${installedVersion}…` });
    await fs.promises.rm(backup, { recursive: true, force: true });
    const hadOverlay = fs.existsSync(overlayRoot);
    if (hadOverlay) await fs.promises.rename(overlayRoot, backup);
    try {
      await fs.promises.rename(staging, overlayRoot);
    } catch (e) {
      // 正式目录改名失败：尽力把 .old 还原回现网，保持服务可启动
      if (hadOverlay && fs.existsSync(backup) && !fs.existsSync(overlayRoot)) {
        await fs.promises.rename(backup, overlayRoot).catch(() => {});
      }
      throw e;
    }
    setDshOverlayDir(overlayRoot);

    // 6. 重启 web 工作台（silent 自动升级时工作台本就空闲，不主动拉起；下次打开即用新版）
    let url = null;
    if (!opts.silent) {
      send({ phase: 'restarting', message: '正在重启 dsh 工作台…' });
      try {
        const r = await startDshWeb();
        url = r.url;
      } catch (e) {
        // 新版本启动失败：回滚到上一版本（无旧版则删除 overlay，回落到内置副本），避免留下不可用运行时
        send({ phase: 'restart-failed', message: `新版本启动失败：${e.message}，正在回滚…` });
        let rollbackNote = '已回滚到内置版本';
        try {
          await fs.promises.rm(overlayRoot, { recursive: true, force: true });
          if (fs.existsSync(backup)) {
            await fs.promises.rename(backup, overlayRoot);
            rollbackNote = '已回滚到上一版本';
          }
          setDshOverlayDir(overlayRoot);
          await startDshWeb();
        } catch (rollbackErr) {
          rollbackNote = `回滚未完全成功：${rollbackErr.message}`;
        }
        send({ phase: 'error', message: `dsh ${installedVersion} 启动失败，${rollbackNote}` });
        return {
          ok: false,
          error: `dsh ${installedVersion} 启动失败: ${e.message}（${rollbackNote}）`,
          version: installedVersion,
          restartFailed: true,
          warning: engineWarning || undefined,
        };
      }
    }

    dshLatestCache = { version: installedVersion, registry, at: Date.now() };
    send({ phase: 'done', version: installedVersion, url });
    return { ok: true, version: installedVersion, url, warning: engineWarning || undefined };
  } catch (e) {
    send({ phase: 'error', message: e.message });
    // 失败清理暂存目录（现网 overlay 未动）
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
    setDshOverlayDir(overlayRoot);
    // 尝试用旧版本恢复服务（silent 时工作台未运行，不必拉起）
    if (!opts.silent) { try { await startDshWeb(); } catch (_) {} }
    return { ok: false, error: e.message };
  } finally {
    dshUpgradeRunning = false;
  }
}
ipcMain.handle('dsh:upgrade', (_event, opts) => performDshUpgrade(opts));

// ============ dsh 自动升级巡检（开关缺省视为开启；每日最多自动执行一次）============

let _dshAutoUpgradeTimer = null;

function dshAutoUpgradeEnabled() {
  const v = getSetting('dsh_auto_upgrade');
  return v !== false && v !== 'false';
}

async function dshAutoUpgradeTick(reason) {
  try {
    if (!dshAutoUpgradeEnabled()) return;
    if (dshUpgradeRunning) return;
    // 自动安装动作每天最多一次（检查本身走 1 小时缓存，不会打满 npm view）
    const today = new Date().toISOString().slice(0, 10);
    if (getSetting('dsh_auto_upgrade_last_date') === today) return;

    const res = await checkDshUpdate({});
    if (!res || !res.ok || !res.version) return;

    const info = getDshVersionInfo();
    const active = info.activeVersion || '';
    if (active && compareDshVersions(res.version, active) <= 0) return;

    // 工作台/SDK 正在运行时升级会中断会话：顺延到下一次巡检（多发生在用户尚未打开工作台时）
    if (dshRuntimeBusy()) {
      console.log('[DSH-UPGRADE] 发现新版本', res.version, '，工作台运行中，本次自动升级顺延');
      return;
    }
    console.log(`[DSH-UPGRADE] 自动升级开始（${reason}）:`, active || 'builtin', '→', res.version);
    const r = await performDshUpgrade({ version: 'latest', registry: getDshRegistry(), force: true, silent: true });
    if (r && r.ok) {
      setSetting('dsh_auto_upgrade_last_date', today);
      console.log('[DSH-UPGRADE] 自动升级完成:', r.version);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('dsh:upgrade-progress', { phase: 'auto-done', version: r.version });
      }
    } else if (r && r.error) {
      console.warn('[DSH-UPGRADE] 自动升级失败:', r.error);
    }
  } catch (e) {
    console.warn('[DSH-UPGRADE] 自动巡检异常:', e.message);
  }
}

function initDshAutoUpgradeScheduler() {
  if (_dshAutoUpgradeTimer) return;
  const STARTUP_DELAY_MS = 45 * 1000;        // 启动 45s 后首检，避开启动高峰
  const PERIOD_MS = 12 * 60 * 60 * 1000;    // 每 12 小时巡检一次
  setTimeout(() => { dshAutoUpgradeTick('startup').catch(() => {}); }, STARTUP_DELAY_MS);
  _dshAutoUpgradeTimer = setInterval(() => { dshAutoUpgradeTick('periodic').catch(() => {}); }, PERIOD_MS);
  if (_dshAutoUpgradeTimer.unref) _dshAutoUpgradeTimer.unref();
}

/**
 * 还原运行时（通道名保持 dsh:restore-builtin 以兼容前端）：
 * - 存在 .old 上一版本备份：在 当前升级版 ↔ 上一版本 之间原子互换（可来回切换）；
 * - 无 .old 但存在 overlay：删除升级版，回退随包内置版本；
 * - 两者皆无：当前已是内置版本，返回 already。
 */
ipcMain.handle('dsh:restore-builtin', async (_event, opts) => {
  const force = !!(opts && opts.force);
  const overlayRoot = getDshOverlayRoot();
  const backup = `${overlayRoot}.old`;
  const swap = `${overlayRoot}.swap`;
  const readTreeVersion = (root) => {
    try {
      const p = path.join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
      if (!fs.existsSync(p)) return null;
      const m = JSON.parse(fs.readFileSync(p, 'utf8'));
      return m.version || null;
    } catch (_) {
      return null;
    }
  };
  const hasOverlay = !!readTreeVersion(overlayRoot);
  const previousVersion = readTreeVersion(backup);

  // 当前即内置、且无上一版本可还原：无事可做（服务未起则顺手拉起）
  if (!hasOverlay && !previousVersion) {
    if (dshWebServer && dshWebServer.state !== 'running') {
      try { return { ok: true, already: true, mode: 'builtin', ...(await startDshWeb()) }; }
      catch (e) { return { ok: false, error: e.message }; }
    }
    return { ok: true, already: true, mode: 'builtin' };
  }

  if (dshRuntimeBusy() && !force) {
    return {
      ok: false,
      busy: true,
      error: previousVersion
        ? 'dsh 工作台正在运行，还原到上一版本将重启服务并中断当前会话，请确认后继续'
        : 'dsh 工作台正在运行，恢复内置版本将重启服务，请确认后继续',
    };
  }
  try {
    if (dshWebServer) { try { await dshWebServer.stop(); } catch (_) {} }
    if (dshRuntime) { try { await dshRuntime.shutdown(); } catch (_) {} dshRuntime = null; }

    let mode;
    if (hasOverlay && previousVersion) {
      // 相邻两版互换：overlay → .swap，.old → overlay，.swap → .old
      await fs.promises.rm(swap, { recursive: true, force: true });
      await fs.promises.rename(overlayRoot, swap);
      await fs.promises.rename(backup, overlayRoot);
      await fs.promises.rename(swap, backup);
      mode = 'previous';
    } else if (hasOverlay) {
      // 无上一版本备份：删除升级版，resolveDshBin 自动回退内置
      await fs.promises.rm(overlayRoot, { recursive: true, force: true });
      mode = 'builtin';
    } else {
      // 异常态兜底：仅存在 .old（overlay 缺失）→ 直接启用备份版本
      await fs.promises.rename(backup, overlayRoot);
      mode = 'previous';
    }
    setDshOverlayDir(overlayRoot);
    const r = await startDshWeb();
    const info = getDshVersionInfo();
    return {
      ok: true,
      ...r,
      mode,
      version: info.activeVersion || null,
      previousVersion: getDshPreviousVersion(),
    };
  } catch (e) {
    setDshOverlayDir(overlayRoot);
    try { await startDshWeb(); } catch (_) {}
    return { ok: false, error: e.message };
  }
});

// 应用退出前清理 dsh 运行时（sdk + web）
app.on('before-quit', () => {
  if (dshRuntime) {
    dshRuntime.shutdown().catch(() => {});
  }
  if (dshWebServer) {
    dshWebServer.stop().catch(() => {});
  }
});


ipcMain.handle('clear-api-key', async () => {
  setSetting('api_key', '');
  setSetting('api_base_url', '');
  setSetting('api_model', '');
  setSetting('api_daily_limit', '');
  // 同时清空大用量 LLM 配置
  setSetting('highvol_api_key', '');
  setSetting('highvol_base_url', '');
  setSetting('highvol_model', '');
  return { success: true };
});

// 重置 LLM 配置为内置默认：恢复内置密钥/Base URL（来自打包 app-config.json 的 seedSettings），
// 清除用户自定义模型、每日限制与大用量配置，使 getAPIConfig() 回到出厂回退逻辑。
ipcMain.handle('reset-api-config', async () => {
  const seeds = loadBundledSeedSettings();
  setSetting('api_key', seeds.api_key || DEFAULT_API_KEY || '');
  setSetting('api_base_url', seeds.api_base_url || DEFAULT_BASE_URL);
  setSetting('api_model', '');
  setSetting('api_daily_limit', '');
  setSetting('highvol_api_key', '');
  setSetting('highvol_base_url', '');
  setSetting('highvol_model', '');
  // 重置后的内置 LLM key 同样是 dsh 的退阶来源，同步重启 dsh 运行态（防抖）
  await dshConfigSync.applyConfigChange();
  const config = getAPIConfig();
  const highVolConfig = getHighVolLLMConfig();
  return {
    success: true,
    baseUrl: config.baseUrl,
    model: config.model,
    dailyLimit: config.dailyLimit,
    isCustomKey: config.isCustomKey,
    highvolBaseUrl: highVolConfig.baseUrl,
    highvolModel: highVolConfig.model,
  };
});

// 测试 LLM API 连通性（验证 URL + Key + Model 是否配对正确）
ipcMain.handle('test-llm-connection', async (event, { baseUrl, apiKey, model }) => {
  // 如果前端未传 apiKey，尝试使用已保存的配置
  if (!apiKey && baseUrl && model) {
    const savedConfig = getAPIConfig();
    if (savedConfig.apiKey) apiKey = savedConfig.apiKey;
  }
  if (!baseUrl || !apiKey || !model) {
    return { ok: false, error: '缺少必要参数：Base URL、API Key、模型名称均不能为空' };
  }
  const startTime = Date.now();
  try {
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 5,
      }),
      signal: AbortSignal.timeout(15000), // 15s 超时
    });
    const latency = Date.now() - startTime;
    if (response.ok) {
      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || '';
      return { ok: true, latency, model: data.model || model, content: content.substring(0, 50) };
    } else {
      const errText = await response.text().catch(() => '');
      let errorMsg = `HTTP ${response.status}`;
      try {
        const errJson = JSON.parse(errText);
        errorMsg = errJson.error?.message || errJson.message || errJson.msg || errorMsg;
      } catch (_) {
        errorMsg += `: ${errText.substring(0, 200)}`;
      }
      return { ok: false, error: errorMsg, latency, httpStatus: response.status };
    }
  } catch (err) {
    return { ok: false, error: err.message, latency: Date.now() - startTime };
  }
});

// ===== v4.0 火山引擎版本：腾讯云 ADP 配置已注释，后续替换为火山引擎智能体引擎 =====
// TODO(v4.0): 确认火山引擎智能体引擎后，替换以下 AppKey 和 URL
// --- 腾讯云 ADP 配置（已注释，保留以供参考）---
// const DEFAULT_ADP_APP_KEY = process.env.ADP_APP_KEY || '';
// const DEFAULT_ADP_KNOWLEDGE_APP_KEY = process.env.ADP_KNOWLEDGE_APP_KEY || '';
// const DEFAULT_ADP_CLUSTERING_APP_KEY = process.env.ADP_CLUSTERING_APP_KEY || '';
// const DEFAULT_ADP_ACTIVATION_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
// const DEFAULT_ADP_EVOLUTION_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
// const DEFAULT_ADP_CONFLICT_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
// --- 腾讯云 ADP 配置结束 ---
const DEFAULT_ADP_APP_KEY = '';
const DEFAULT_ADP_KNOWLEDGE_APP_KEY = '';
const DEFAULT_ADP_CLUSTERING_APP_KEY = '';
const DEFAULT_ADP_ACTIVATION_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
const DEFAULT_ADP_EVOLUTION_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
const DEFAULT_ADP_CONFLICT_APP_KEY = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
// ===== 火山引擎版本 ADP 配置注释结束 =====
// File Share 服务默认 API Key
const DEFAULT_FILE_SHARE_API_KEY = process.env.FILE_SHARE_API_KEY || '';

// ===== ADP 文件上传到 COS（官方规范流程）=====
// 参考文档：https://cloud.tencent.com/document/product/1759/108903
// 流程：DescribeStorageCredential → PUT 文件到 COS → (可选) docParse 获取 DocId → 传入 FileInfo

/**
 * TC3-HMAC-SHA256 签名算法（腾讯云 API 3.0 鉴权）
 */
function signTC3(secretId, secretKey, payload, action, region = 'ap-guangzhou') {
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().split('T')[0];

  const httpRequestMethod = 'POST';
  const canonicalUri = '/';
  const canonicalQueryString = '';
  const contentType = 'application/json; charset=utf-8';
  const canonicalHeaders = `content-type:${contentType}\nhost:lke.tencentcloudapi.com\n`;
  const signedHeaders = 'content-type;host';
  const hashedRequestPayload = crypto.createHash('sha256').update(payload).digest('hex');
  const canonicalRequest = [
    httpRequestMethod, canonicalUri, canonicalQueryString,
    canonicalHeaders, signedHeaders, hashedRequestPayload
  ].join('\n');

  const algorithm = 'TC3-HMAC-SHA256';
  const service = 'lke';
  const credentialScope = `${date}/${service}/tc3_request`;
  const hashedCanonicalRequest = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
  const stringToSign = [algorithm, timestamp, credentialScope, hashedCanonicalRequest].join('\n');

  const secretDate = crypto.createHmac('sha256', `TC3${secretKey}`).update(date).digest();
  const secretService = crypto.createHmac('sha256', secretDate).update(service).digest();
  const secretSigning = crypto.createHmac('sha256', secretService).update('tc3_request').digest();
  const signature = crypto.createHmac('sha256', secretSigning).update(stringToSign).digest('hex');

  const authorization = `${algorithm} Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { authorization, timestamp, contentType };
}

/**
 * 获取 ADP 文件上传凭证（DescribeStorageCredential）
 * 🔧 按 Python SDK：返回 Credentials(临时密钥) + UploadPath + Bucket + Region + Type
 * 兼容旧版：如果 API 也返回了 UploadUrl/FileUrl，也会透传
 */
async function getADPUploadCredential(fileType, botBizId, secretId, secretKey, isPublic = false, typeKey = 'realtime') {
  const body = JSON.stringify({
    BotBizId: botBizId,
    FileType: fileType,
    IsPublic: isPublic,
    TypeKey: typeKey,
  });

  const { authorization, timestamp, contentType } = signTC3(secretId, secretKey, body, 'DescribeStorageCredential');

  console.log('[ADP Upload] Getting upload credential for:', fileType, 'typeKey:', typeKey, 'isPublic:', isPublic);

  const res = await fetch('https://lke.tencentcloudapi.com', {
    method: 'POST',
    headers: {
      'Host': 'lke.tencentcloudapi.com',
      'Content-Type': contentType,
      'X-TC-Action': 'DescribeStorageCredential',
      'X-TC-Version': '2023-11-30',
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Region': 'ap-guangzhou',
      'Authorization': authorization,
    },
    body,
    signal: AbortSignal.timeout(15000),
  });

  const data = await res.json();
  if (data.Response?.Error) {
    const errMsg = `DescribeStorageCredential failed: ${data.Response.Error.Message} (${data.Response.Error.Code})`;
    console.error('[ADP Upload] ❌ Credential error:', errMsg, '| SecretId:', secretId ? secretId.substring(0, 8) + '...' : 'EMPTY', '| BotBizId:', botBizId || 'EMPTY');
    throw new Error(errMsg);
  }

  const resp = data.Response;
  
  // 🔧 按 Python SDK：核心字段是 Credentials + UploadPath + Bucket + Region + Type
  // 兼容旧版：UploadUrl/FileUrl 可能也存在
  const hasCredentials = resp.Credentials?.TmpSecretId && resp.Credentials?.TmpSecretKey && resp.Credentials?.Token;
  const hasUploadUrl = !!resp.UploadUrl;
  
  if (!hasCredentials && !hasUploadUrl) {
    throw new Error('DescribeStorageCredential: response missing both Credentials and UploadUrl');
  }

  console.log('[ADP Upload] Got credential - Bucket:', resp.Bucket, 'Region:', resp.Region,
    'Type:', resp.Type, 'HasCredentials:', hasCredentials, 'HasUploadUrl:', hasUploadUrl,
    'FileUrl:', resp.FileUrl?.substring(0, 80) + '...',
    'UploadPath:', resp.UploadPath?.substring(0, 40) + '...');
  return resp;
}

/**
 * 上传文件到 ADP COS（使用 DescribeStorageCredential 返回的 UploadUrl）
 * 返回 { fileUrl, cosHash, eTag }
 */
async function uploadFileToADPCOS(fileBuffer, fileName, fileType, fileSize, botBizId, secretId, secretKey) {
  // Step 1: 获取上传凭证
  // 🔧 按 Python SDK 示例：图片 is_public=true，文件 is_public=false
  const isImage = ['jpg', 'jpeg', 'png', 'bmp'].includes(fileType.toLowerCase());
  const cred = await getADPUploadCredential(fileType, botBizId, secretId, secretKey, isImage, 'realtime');

  let cosHash = '';
  let eTag = '';

  // Step 2: 上传文件到 COS
  // 🔧 修复：图片必须用正确的 MIME Type（如 image/png），否则 COS 存储为 application/octet-stream
  // ADP 服务端根据 Content-Type 判断文件类型，application/octet-stream 的图片无法显示
  const mimeTypeMap = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    bmp: 'image/bmp', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
    pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  };
  const contentType = mimeTypeMap[fileType.toLowerCase()] || 'application/octet-stream';

  if (cred.UploadUrl) {
    // 方式 A：使用 DescribeStorageCredential 返回的 UploadUrl（预签名 URL）直接 PUT
    console.log('[ADP Upload] Uploading file via UploadUrl:', fileName, 'size:', fileSize, 'contentType:', contentType);
    const uploadRes = await fetch(cred.UploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
      },
      body: fileBuffer,
      signal: AbortSignal.timeout(60000),
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => '');
      throw new Error(`COS PUT (UploadUrl) failed: HTTP ${uploadRes.status} ${errText}`);
    }

    cosHash = uploadRes.headers.get('x-cos-hash-crc64ecma') || '';
    eTag = uploadRes.headers.get('etag') || '';
  } else if (cred.Credentials) {
    // 方式 B：使用临时密钥 + COS SDK 上传（Python SDK 方式，更可靠）
    console.log('[ADP Upload] Uploading file via COS SDK + temp credentials:', fileName, 'size:', fileSize);
    const COS = require('cos-nodejs-sdk-v5');
    const cosClient = new COS({
      SecretId: cred.Credentials.TmpSecretId,
      SecretKey: cred.Credentials.TmpSecretKey,
      XCosSecurityToken: cred.Credentials.Token,
    });

    const uploadResult = await new Promise((resolve, reject) => {
      cosClient.putObject({
        Bucket: cred.Bucket,
        Region: cred.Region,
        Key: cred.UploadPath,
        Body: Buffer.isBuffer(fileBuffer) ? fileBuffer : Buffer.from(fileBuffer),
        ContentLength: fileSize,
        ContentType: contentType,  // 🔧 修复：设置正确的 MIME Type，否则 COS 默认 application/octet-stream
      }, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });

    eTag = uploadResult.ETag || '';
    cosHash = uploadResult.headers?.['x-cos-hash-crc64ecma'] || '';
    console.log('[ADP Upload] COS SDK upload OK, ETag:', eTag ? 'yes' : 'no', 'cosHash:', cosHash ? 'yes' : 'no');
  } else {
    throw new Error('No upload method available: missing both UploadUrl and Credentials');
  }

  // Step 3: 构造 FileUrl（按 Python SDK 方式自己拼接）
  // Python SDK: https://{Bucket}.{Type}.{Region}.myqcloud.com{UploadPath}
  const fileUrl = cred.FileUrl ||
    `https://${cred.Bucket}.${cred.Type || 'cos'}.${cred.Region}.myqcloud.com${cred.UploadPath}`;

  console.log('[ADP Upload] COS upload OK - FileUrl:', fileUrl.substring(0, 80) + '...',
    'cosHash:', cosHash ? 'yes' : 'no', 'eTag:', eTag ? 'yes' : 'no');

  return {
    fileUrl,
    bucket: cred.Bucket,
    region: cred.Region,
    type: cred.Type || 'cos',
    uploadPath: cred.UploadPath,
    cosHash,
    eTag,
  };
}

/**
 * 调用 ADP 实时文档解析接口获取 DocId
 * 返回 docId（标准模式文件对话必填）
 */
async function parseADPDocument(appKey, _botBizId, fileName, fileType, fileSize, cosResult, conversationId) {
  // 🔧 关键：docParse 的 session_id 必须和后续 chat 请求的 ConversationId 保持一致！
  // 参考 Python SDK 示例注释
  const sessionId = conversationId || Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

  // 🔧 关键修复：严格对照官方 Python SDK！docParse 的 cos_url 用 UploadPath（仅路径，如 /xxx.md）
  // 官方 SDK (main.py:307): "cos_url": credentials['UploadPath']   ← 仅路径！
  // 之前误传完整 URL 导致 docParse 报 Invalid-URL / AccessDenied（COS 鉴权失败）
  // 注意：V2 Chat 的 File.FileUrl 才用完整 URL（cos_final_url），两者不同，不能混用！
  const cosPath = cosResult.uploadPath ||
    (cosResult.fileUrl ? new URL(cosResult.fileUrl).pathname : '');

  const body = JSON.stringify({
    session_id: sessionId,
    bot_app_key: appKey,
    request_id: sessionId,  // Python SDK 中 request_id = session_id
    cos_bucket: cosResult.bucket,
    file_type: fileType,
    file_name: fileName,
    cos_url: cosPath,       // ✅ 官方 SDK：用 UploadPath（仅路径），不是完整 URL
    cos_hash: cosResult.cosHash || '',
    e_tag: cosResult.eTag || '',
    size: String(fileSize),
  });

  console.log('[ADP Upload] Parsing document:', fileName, 'fileType:', fileType,
    'cosPath(UploadPath):', cosPath,
    'sessionId:', sessionId.substring(0, 16) + '...',
    'cosHash:', cosResult.cosHash ? 'yes' : 'no',
    'eTag:', cosResult.eTag ? 'yes' : 'no');

  // 🔧 关键修复：docParse 是 SSE 流式接口，绝不能用 res.text()！
  // res.text() 会一直等到整个连接关闭才返回，但服务端发完 is_final 后通常不立即关连接，
  // 导致请求一直挂起直到 120s 超时被 abort（错误：The operation was aborted due to timeout）。
  // 官方 Python SDK 用 sseclient 逐事件处理、拿到 is_final 立即 break。这里改用流式增量读取。
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), 120000);

  let res;
  try {
    res = await fetch('https://wss.lke.cloud.tencent.com/v1/qbot/chat/docParse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
      body,
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timeoutTimer);
    throw e;
  }

  if (!res.ok) {
    clearTimeout(timeoutTimer);
    const errText = await res.text().catch(() => '');
    console.error('[ADP Upload] ❌ docParse HTTP error:', res.status, errText.substring(0, 200));
    throw new Error(`docParse HTTP error: ${res.status} ${errText.substring(0, 100)}`);
  }

  // 🔧 修复：按 Python SDK 示例，docParse 响应格式是 { payload: { doc_id, status, error_message, is_final } }
  let docId = null;
  let lastPayload = null;
  let lineCount = 0;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;

  try {
    while (!done) {
      const { done: streamDone, value } = await reader.read();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      // 跨 chunk 安全：按行切分，最后一行可能不完整，留在 buffer 里
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        lineCount++;
        try {
          const data = JSON.parse(line.substring(5).trim());
          const payload = data.payload || data;  // 兼容两种格式
          lastPayload = payload;
          if (payload.is_final) {
            if (payload.status === 'FAILED') {
              console.error('[ADP Upload] ❌ docParse FAILED:', payload.error_message || 'unknown error');
              throw new Error(`docParse failed: ${payload.error_message || 'unknown error'}`);
            }
            docId = payload.doc_id;
            done = true;  // 拿到最终结果，立即结束读取
            break;
          }
        } catch (e) {
          if (e.message && e.message.startsWith('docParse failed')) throw e;
          /* ignore parse errors */
        }
      }
    }
  } finally {
    clearTimeout(timeoutTimer);
    try { await reader.cancel(); } catch (_) { /* ignore */ }
  }

  if (!docId) {
    console.warn('[ADP Upload] ⚠️ docParse completed but no doc_id found.',
      'Last payload status:', lastPayload?.status || 'none',
      'Error:', lastPayload?.error_message || 'none',
      'Response data lines:', lineCount);
  } else {
    console.log('[ADP Upload] ✅ Got DocId:', docId);
  }

  return {
    docId,
    sessionId,
    status: lastPayload?.status || 'UNKNOWN',
    errorMessage: lastPayload?.error_message || '',
  };
}

ipcMain.handle('get-adp-config', async () => {
  // v2.0: 登录状态优先使用服务器配置（除非用户强制使用本地配置）
  console.log('[ADP Config] get-adp-config called, isLoggedIn:', authState.isLoggedIn, 'remoteConfig exists:', !!remoteConfig, 'forceLocal:', authState.forceLocalConfig);
  if (remoteConfig) {
    console.log('[ADP Config] remoteConfig keys:', Object.keys(remoteConfig));
    console.log('[ADP Config] tencent_cloud:', remoteConfig.tencent_cloud ? JSON.stringify({...remoteConfig.tencent_cloud, secret_key: remoteConfig.tencent_cloud.secret_key ? '***' : ''}) : 'NOT FOUND');
  }
  if (authState.isLoggedIn && remoteConfig?.adp && !authState.forceLocalConfig) {
    const serverAppKey = remoteConfig.adp.app_key || '';
    const serverKnowledgeAppKey = remoteConfig.adp.knowledge_app_key || '';
    const serverSearchAppKey = remoteConfig.adp.search_app_key || '';
    const serverClusteringAppKey = remoteConfig.adp.clustering_app_key || '';
    const serverGraphAppKey = remoteConfig.adp.graph_app_key || '';
    const serverActivationAppKey = remoteConfig.adp.activation_app_key || '';
    const serverEvolutionAppKey = remoteConfig.adp.evolution_app_key || '';
    const serverConflictAppKey = remoteConfig.adp.conflict_app_key || '';
    return {
      appKey: serverAppKey || DEFAULT_ADP_APP_KEY,
      url: remoteConfig.adp.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat',
      agentName: remoteConfig.adp.agent_name || '我的AI助手',
      knowledgeAppKey: serverKnowledgeAppKey || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
      searchAppKey: serverSearchAppKey || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
      clusteringAppKey: serverClusteringAppKey || DEFAULT_ADP_CLUSTERING_APP_KEY,
      graphAppKey: serverGraphAppKey || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
      activationAppKey: serverActivationAppKey || DEFAULT_ADP_ACTIVATION_APP_KEY,
      evolutionAppKey: serverEvolutionAppKey || DEFAULT_ADP_EVOLUTION_APP_KEY,
      conflictAppKey: serverConflictAppKey || DEFAULT_ADP_CONFLICT_APP_KEY,
      fileShareApiKey: remoteConfig?.file_share?.api_key || DEFAULT_FILE_SHARE_API_KEY,
      tcSecretId: remoteConfig?.tencent_cloud?.secret_id || getSetting('adp_tc_secret_id') || '',
      tcSecretKey: (remoteConfig?.tencent_cloud?.secret_key || getSetting('adp_tc_secret_key')) ? '••••••••' : '',  // 不返回明文，但显示是否已配置
      tcSecretKeyConfigured: !!(remoteConfig?.tencent_cloud?.secret_key || getSetting('adp_tc_secret_key')),  // 明确标记是否已配置
      botBizId: remoteConfig?.tencent_cloud?.bot_biz_id || getSetting('adp_bot_biz_id') || '',
      fromServer: true,
      configSource: {
        appKey: serverAppKey ? 'server' : 'default',
        knowledgeAppKey: serverKnowledgeAppKey ? 'server' : 'default',
        searchAppKey: serverSearchAppKey ? 'server' : 'default',
        clusteringAppKey: serverClusteringAppKey ? 'server' : 'default',
        graphAppKey: serverGraphAppKey ? 'server' : 'default',
        activationAppKey: serverActivationAppKey ? 'server' : 'default',
        evolutionAppKey: serverEvolutionAppKey ? 'server' : 'default',
        conflictAppKey: serverConflictAppKey ? 'server' : 'default',
        fileShareApiKey: remoteConfig?.file_share?.api_key ? 'server' : 'default',
        tcSecretId: remoteConfig?.tencent_cloud?.secret_id ? 'server' : 'local',
        tcSecretKey: remoteConfig?.tencent_cloud?.secret_key ? 'server' : 'local',
        botBizId: remoteConfig?.tencent_cloud?.bot_biz_id ? 'server' : 'local',
      }
    };
  }

  const localAppKey = getSetting('adp_app_key') || '';
  const localKnowledgeAppKey = getSetting('adp_knowledge_app_key') || '';
  const localSearchAppKey = getSetting('adp_search_app_key') || '';
  const localClusteringAppKey = getSetting('adp_clustering_app_key') || '';
  const localGraphAppKey = getSetting('adp_graph_app_key') || '';
  const localActivationAppKey = getSetting('adp_activation_app_key') || '';
  const localEvolutionAppKey = getSetting('adp_evolution_app_key') || '';
  const localConflictAppKey = getSetting('adp_conflict_app_key') || '';
  return {
    appKey: localAppKey || DEFAULT_ADP_APP_KEY,
    url: getSetting('adp_url') || 'https://wss.lke.cloud.tencent.com/adp/v2/chat',
    agentName: getSetting('adp_agent_name') || '我的AI助手',
    knowledgeAppKey: localKnowledgeAppKey || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
    searchAppKey: localSearchAppKey || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
    clusteringAppKey: localClusteringAppKey || DEFAULT_ADP_CLUSTERING_APP_KEY,
    graphAppKey: localGraphAppKey || DEFAULT_ADP_KNOWLEDGE_APP_KEY,
    activationAppKey: localActivationAppKey || DEFAULT_ADP_ACTIVATION_APP_KEY,
    evolutionAppKey: localEvolutionAppKey || DEFAULT_ADP_EVOLUTION_APP_KEY,
    conflictAppKey: localConflictAppKey || DEFAULT_ADP_CONFLICT_APP_KEY,
    fileShareApiKey: getSetting('file_share_api_key') || DEFAULT_FILE_SHARE_API_KEY,
    tcSecretId: getSetting('adp_tc_secret_id') || '',
    tcSecretKey: getSetting('adp_tc_secret_key') ? '••••••••' : '',  // 不返回明文，但显示是否已配置
    tcSecretKeyConfigured: !!getSetting('adp_tc_secret_key'),  // 明确标记是否已配置
    botBizId: getSetting('adp_bot_biz_id') || '',
    fromServer: false,
    configSource: {
      appKey: localAppKey ? 'custom' : 'default',
      knowledgeAppKey: localKnowledgeAppKey ? 'custom' : 'default',
      searchAppKey: localSearchAppKey ? 'custom' : 'default',
      clusteringAppKey: localClusteringAppKey ? 'custom' : 'default',
      graphAppKey: localGraphAppKey ? 'custom' : 'default',
      activationAppKey: localActivationAppKey ? 'custom' : 'default',
      evolutionAppKey: localEvolutionAppKey ? 'custom' : 'default',
      conflictAppKey: localConflictAppKey ? 'custom' : 'default',
      fileShareApiKey: getSetting('file_share_api_key') ? 'custom' : 'default',
    }
  };
});

ipcMain.handle('set-adp-config', async (event, config) => {
  if (config.appKey) {
    setSetting('adp_app_key', config.appKey);
  }
  if (config.url) {
    setSetting('adp_url', config.url);
  }
  if (config.agentName) {
    setSetting('adp_agent_name', config.agentName);
  }
  if (config.knowledgeAppKey !== undefined) {
    setSetting('adp_knowledge_app_key', config.knowledgeAppKey);
  }
  if (config.searchAppKey !== undefined) {
    setSetting('adp_search_app_key', config.searchAppKey);
  }
  if (config.clusteringAppKey !== undefined) {
    setSetting('adp_clustering_app_key', config.clusteringAppKey);
  }
  if (config.graphAppKey !== undefined) {
    setSetting('adp_graph_app_key', config.graphAppKey);
  }
  if (config.activationAppKey !== undefined) {
    setSetting('adp_activation_app_key', config.activationAppKey);
  }
  if (config.evolutionAppKey !== undefined) {
    setSetting('adp_evolution_app_key', config.evolutionAppKey);
  }
  if (config.conflictAppKey !== undefined) {
    setSetting('adp_conflict_app_key', config.conflictAppKey);
  }
  if (config.fileShareApiKey !== undefined) {
    setSetting('file_share_api_key', config.fileShareApiKey);
  }
  if (config.tcSecretId !== undefined) {
    setSetting('adp_tc_secret_id', config.tcSecretId);
  }
  if (config.tcSecretKey !== undefined && config.tcSecretKey !== '••••••••') {
    setSetting('adp_tc_secret_key', config.tcSecretKey);
  }
  if (config.botBizId !== undefined) {
    setSetting('adp_bot_biz_id', config.botBizId);
  }
  return { success: true };
});

ipcMain.handle('clear-adp-config', async () => {
  setSetting('adp_app_key', '');
  setSetting('adp_url', '');
  setSetting('adp_agent_name', '');
  setSetting('adp_knowledge_app_key', '');
  setSetting('adp_search_app_key', '');
  setSetting('adp_clustering_app_key', '');
  setSetting('adp_graph_app_key', '');
  setSetting('adp_activation_app_key', '');
  setSetting('adp_evolution_app_key', '');
  setSetting('adp_conflict_app_key', '');
  setSetting('file_share_api_key', '');
  setSetting('adp_tc_secret_id', '');
  setSetting('adp_tc_secret_key', '');
  setSetting('adp_bot_biz_id', '');
  return { success: true };
});

// ===== v2.0 认证与远程配置 IPC =====

// 拉取远程配置到内存（不写磁盘）
async function fetchRemoteConfig() {
  if (!authState.isLoggedIn || !authState.token) return;

  const server = getAuthServer();
  try {
    const res = await fetch(`${server.configUrl}${server.configPath}`, {
      headers: {
        'Authorization': `Bearer ${authState.token}`,
        'X-Auth-Server': getAuthUrlForAuth(),  // 传递 ADPToolkit 地址，供 config-server 同步配置使用
      }
    });

    if (res.ok) {
      const data = await res.json();
      // 仅存内存，不写磁盘，退出登录即消失
      remoteConfig = data;
      _lastConfigUpdatedAt = data._meta?.updated_at || null;
      console.log('[Auth] Remote config fetched, keys:', Object.keys(data));
      console.log('[Auth] tencent_cloud in remoteConfig:', data.tencent_cloud ? `secret_id=${data.tencent_cloud.secret_id ? '✅' : '❌'} secret_key=${data.tencent_cloud.secret_key ? '✅' : '❌'} bot_biz_id=${data.tencent_cloud.bot_biz_id ? '✅' : '❌'}` : 'NOT FOUND');
      // 校验 ADP 专用 Key：如果服务器返回的 knowledge_app_key / search_app_key 与 app_key 相同，
      // 说明 org_config 未正确配置，使用本地默认值
      if (remoteConfig.adp) {
        const adp = remoteConfig.adp;
        if (!adp.knowledge_app_key || adp.knowledge_app_key === adp.app_key) {
          console.log('[Auth] knowledge_app_key 未配置或与 app_key 相同，使用本地默认值');
          adp.knowledge_app_key = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
        }
        if (!adp.search_app_key || adp.search_app_key === adp.app_key) {
          console.log('[Auth] search_app_key 未配置或与 app_key 相同，使用本地默认值');
          adp.search_app_key = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
        }
        if (!adp.clustering_app_key || adp.clustering_app_key === adp.app_key) {
          console.log('[Auth] clustering_app_key 未配置或与 app_key 相同，使用本地默认值');
          adp.clustering_app_key = DEFAULT_ADP_CLUSTERING_APP_KEY;
        }
        if (!adp.graph_app_key || adp.graph_app_key === adp.app_key) {
          console.log('[Auth] graph_app_key 未配置或与 app_key 相同，使用本地默认值');
          adp.graph_app_key = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
        }
      }
      console.log('[Auth] ADP config - app_key:', (data.adp?.app_key || '').substring(0, 10) + '...',
        '| knowledge_app_key:', (data.adp?.knowledge_app_key || '').substring(0, 10) + '...',
        '| search_app_key:', (data.adp?.search_app_key || '').substring(0, 10) + '...',
        '| clustering_app_key:', (data.adp?.clustering_app_key || '').substring(0, 10) + '...',
        '| graph_app_key:', (data.adp?.graph_app_key || '').substring(0, 10) + '...');
    } else if (res.status === 401) {
      // token 失效，自动退出
      console.log('[Auth] Token expired, auto logout');
      await handleLogout();
    } else {
      console.error('[Auth] Fetch config failed:', res.status);
    }
  } catch (err) {
    console.error('[Auth] Fetch config error:', err.message);
    // 网络不可用，不清空，使用上次缓存（如果有）
  }
}

// 退出登录处理
async function handleLogout(clearToken = true) {
  const env = authState.env;  // 保留环境选择
  // 退出前先上报登出活动
  if (authState.isLoggedIn && authState.token) {
    await reportLogoutActivity();
  }
  // 停止通知轮询
  stopNotificationPolling();
  // 停止配置轮询
  stopConfigPolling();
  authState = { isLoggedIn: false, provider: null, token: null, user: null, env, forceLocalConfig: false };
  remoteConfig = null;  // 清空内存中的服务器配置（ADP/LLM key 等随 remoteConfig 一起清空）

  if (clearToken) {
    // 清除持久化的 token
    deleteSetting('auth_token');
    deleteSetting('auth_user');
    deleteSetting('auth_remember_me');
    deleteSetting('auth_provider');
  }

  // 通知渲染进程：配置已清空（让设置页面不再显示云端 key）
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auth:changed', { isLoggedIn: false, provider: null });
    mainWindow.webContents.send('config:updated', {
      api: null,
      adp: null,
      forceLocalConfig: false,
      reason: 'logout'
    });
  }
}

// ===== 本地会话建立 / 注销（与远端字段完全隔离） =====
async function establishLocalSession(user, rememberMe) {
  const env = authState.env;
  stopNotificationPolling();
  stopConfigPolling();
  remoteConfig = null;
  authState = { isLoggedIn: true, provider: 'local', token: null, user, env, forceLocalConfig: false };
  setSetting('auth_provider', 'local');
  setSetting('local_user_id', user.id);
  setSetting('local_remember_me', rememberMe ? '1' : '0');
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auth:changed', { isLoggedIn: true, provider: 'local', user });
  }
}

async function handleLocalLogout() {
  const env = authState.env;
  authState = { isLoggedIn: false, provider: null, token: null, user: null, env, forceLocalConfig: false };
  deleteSetting('auth_provider');
  deleteSetting('local_user_id');
  deleteSetting('local_remember_me');
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auth:changed', { isLoggedIn: false, provider: null });
  }
}

// 配置定期同步：每 5 分钟拉取一次云端配置，检测是否有更新
let _lastConfigUpdatedAt = null;  // 上次同步时服务端的 updated_at

function startConfigPolling(intervalMs = 5 * 60 * 1000) {
  stopConfigPolling();
  configPollTimer = setInterval(async () => {
    if (!authState.isLoggedIn || authState.forceLocalConfig) return;
    try {
      const oldUpdatedAt = _lastConfigUpdatedAt;
      await fetchRemoteConfig();
      // 如果 updated_at 变了，说明云端配置有更新
      if (remoteConfig?._meta?.updated_at && remoteConfig._meta.updated_at !== oldUpdatedAt) {
        console.log('[Auth] Cloud config updated:', oldUpdatedAt, '->', remoteConfig._meta.updated_at);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('config:updated', {
            api: remoteConfig?.api || null,
            adp: remoteConfig?.adp || null,
            forceLocalConfig: authState.forceLocalConfig,
            reason: 'cloud_updated'
          });
        }
      }
    } catch (err) {
      console.error('[Auth] Config poll error:', err.message);
    }
  }, intervalMs);
  console.log('[Auth] Config polling started, interval:', intervalMs / 1000, 's');
}

function stopConfigPolling() {
  if (configPollTimer) {
    clearInterval(configPollTimer);
    configPollTimer = null;
  }
}

// 启动时自动登录
async function autoLogin() {
  // 本地会话分支（仅在功能开关打开时）：无网络，按 id 恢复
  if (FEATURE_FLAGS.localAuth && getSetting('auth_provider') === 'local') {
    const remember = getSetting('local_remember_me') === '1';
    if (!remember) {
      deleteSetting('auth_provider');
      deleteSetting('local_user_id');
      deleteSetting('local_remember_me');
      console.log('[Auth] Local remember me disabled, locked');
      return;
    }
    const id = getSetting('local_user_id');
    const user = id ? localAuthStore.getById(id) : null;
    if (user) {
      authState = { isLoggedIn: true, provider: 'local', token: null, user, env: authState.env, forceLocalConfig: false };
      console.log('[Auth] Local auto login:', user.username);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('auth:changed', { isLoggedIn: true, provider: 'local', user });
      }
    } else {
      deleteSetting('auth_provider');
      deleteSetting('local_user_id');
      deleteSetting('local_remember_me');
      console.log('[Auth] Local user missing, locked');
    }
    return;
  }

  const token = getSetting('auth_token');
  const userStr = getSetting('auth_user');
  const savedEnv = getSetting('auth_env') || 'beta';
  const savedForceLocal = getSetting('auth_force_local') === '1';
  const rememberMe = getSetting('auth_remember_me') !== '0';  // 默认 true

  // 如果用户未勾选记住登录，清除 token 不自动登录
  if (!rememberMe && token) {
    deleteSetting('auth_token');
    deleteSetting('auth_user');
    deleteSetting('auth_remember_me');
    console.log('[Auth] Remember me disabled, cleared token');
    return;
  }

  if (!token || !userStr) return;

  authState.env = savedEnv;
  authState.forceLocalConfig = savedForceLocal;
  const server = getAuthServer();
  const authUrl = getAuthUrlForAuth();

  try {
    const res = await fetch(`${authUrl}${server.validatePath}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (res.ok) {
      const data = await res.json();
      authState.isLoggedIn = true;
      authState.token = token;
      authState.user = data.user || data;
      await fetchRemoteConfig();
      console.log('[Auth] Auto login success:', authState.user?.email || authState.user?.username);
      // 通知渲染进程配置已更新（确保设置页面等刷新）
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('config:updated', {
          api: remoteConfig?.api || null,
          adp: remoteConfig?.adp || null,
          forceLocalConfig: authState.forceLocalConfig
        });
      }
      // 自动登录成功通知
      showNotification('Memora Vault', `欢迎回来，${authState.user?.name || authState.user?.email || ''}！`);
      // 上报自动登录活动
      await reportLoginActivity(!!remoteConfig);
      // 拉取服务端通知并显示
      const serverNotifs = await fetchServerNotifications();
      if (serverNotifs.length > 0) {
        const unread = serverNotifs.filter(n => !n.read);
        if (unread.length > 0) {
          showNotification('Memora Vault', `你有 ${unread.length} 条未读通知`);
        }
        // 通知渲染进程
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('notifications:updated', { notifications: serverNotifs, unreadCount: unread.length });
        }
      }
      // 启动通知轮询
      startNotificationPolling();
      // 检查更新
      const updateInfo = await checkForUpdate();
      if (updateInfo.has_update && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:available', updateInfo);
      }
    } else {
      // token 失效，清理
      deleteSetting('auth_token');
      deleteSetting('auth_user');
      console.log('[Auth] Auto login failed: token expired');
    }
  } catch (err) {
    console.log('[Auth] Auto login failed: network error, will use local config');
    // 网络不可用，不清理 token，下次启动重试，本次用本地配置
  }
}

// 登录 — 走 ADPToolkit 认证服务器（与注册一致，用户数据在 ADPToolkit）
ipcMain.handle('auth:login', async (event, { account, password, env, rememberMe }) => {
  // 设置环境
  authState.env = env || 'beta';
  const server = getAuthServer();
  const authUrl = getAuthUrlForAuth();

  // ADPToolkit 使用 username 字段，Config Server 使用 email
  const loginBody = server.loginField === 'username'
    ? { username: account, password }  // ADPToolkit 登录（字段名 username）
    : { email: account, password };  // Config Server 自建认证用 email

  const loginUrl = `${authUrl}${server.loginPath}`;
  console.log('[Auth] Login attempt:', {
    env: authState.env,
    fullUrl: loginUrl,
    loginField: server.loginField,
    account: loginBody.username || loginBody.email
  });

  // 登录请求（带超时）
  let res;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    res = await fetch(loginUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(loginBody),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
  } catch (fetchErr) {
    console.error('[Auth] Login fetch error:', fetchErr.message, '| code:', fetchErr.code, '| cause:', fetchErr.cause?.message);
    const errMsg = fetchErr.name === 'AbortError' ? '连接超时，请检查网络'
      : fetchErr.code === 'ECONNREFUSED' ? '连接被拒绝，服务器可能未启动'
      : fetchErr.code === 'ENOTFOUND' ? '域名解析失败'
      : fetchErr.code === 'ETIMEDOUT' || fetchErr.code === 'UND_ERR_CONNECT_TIMEOUT' ? '连接超时'
      : fetchErr.message?.includes('fetch failed') ? `网络连接失败 (${fetchErr.cause?.message || fetchErr.code || 'unknown'})`
      : `网络错误: ${fetchErr.message}`;
    return { success: false, error: errMsg };
  }

  let data;
  try {
    data = await res.json();
  } catch (jsonErr) {
    console.error('[Auth] Login response JSON parse error:', jsonErr.message, '| HTTP status:', res.status);
    return { success: false, error: `服务器响应异常 (HTTP ${res.status})` };
  }

  if (!res.ok) {
    console.error('[Auth] Login failed: HTTP', res.status, data);
    return { success: false, error: data.message || data.error || `登录失败 (HTTP ${res.status})` };
  }

  // 登录成功 —— 保存状态
  authState.isLoggedIn = true;
  authState.provider = 'remote';
  authState.token = data.token;
  authState.user = data.user;
  authState.forceLocalConfig = false;

  setSetting('auth_token', data.token);
  setSetting('auth_user', JSON.stringify(data.user));
  setSetting('auth_provider', 'remote');
  setSetting('auth_env', authState.env);
  setSetting('auth_force_local', '0');
  setSetting('auth_remember_me', rememberMe !== false ? '1' : '0');

  console.log('[Auth] Login success:', data.user?.username || data.user?.email, 'env:', authState.env);

  // 后续操作独立 try-catch，不阻塞登录结果
  (async () => {
    try {
      await fetchRemoteConfig();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('config:updated', {
          api: remoteConfig?.api || null,
          adp: remoteConfig?.adp || null,
          forceLocalConfig: authState.forceLocalConfig
        });
      }
    } catch (e) { console.error('[Auth] Post-login fetchRemoteConfig error:', e.message); }

    try {
      await reportLoginActivity(!!remoteConfig);
    } catch (e) { console.error('[Auth] Post-login reportLoginActivity error:', e.message); }

    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('auth:changed', { isLoggedIn: true, provider: 'remote', user: data.user, env: authState.env });
      }
    } catch (e) { /* ignore */ }

    try {
      const serverNotifs = await fetchServerNotifications();
      if (serverNotifs.length > 0) {
        const unread = serverNotifs.filter(n => !n.read);
        if (unread.length > 0) {
          showNotification('Memora Vault', `你有 ${unread.length} 条未读通知`);
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('notifications:updated', { notifications: serverNotifs, unreadCount: unread.length });
        }
      }
    } catch (e) { console.error('[Auth] Post-login fetchServerNotifications error:', e.message); }

    try { startNotificationPolling(); } catch (e) { /* ignore */ }

    try {
      const updateInfo = await checkForUpdate();
      if (updateInfo.has_update && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:available', updateInfo);
      }
    } catch (e) { console.error('[Auth] Post-login checkForUpdate error:', e.message); }
  })();

  return { success: true, user: data.user, env: authState.env };
});

// 退出登录
ipcMain.handle('auth:logout', async () => {
  await handleLogout();
  return { success: true };
});

// 发送验证码 — 始终走 ADPToolkit 认证服务器（只有 ADPToolkit 有完整认证接口）
ipcMain.handle('auth:send-code', async (event, { mobile }) => {
  const authUrl = getAuthUrlForAuth();
  const sendCodeUrl = `${authUrl}/api/auth/send-code`;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(sendCodeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    const data = await res.json();
    console.log('[Auth] Send-code response:', { ok: res.ok, data });
    if (!res.ok) {
      return { success: false, error: data.error || data.message || '发送失败' };
    }
    return { success: true, ...data };
  } catch (err) {
    console.error('[Auth] Send code error:', err.message);
    return { success: false, error: `网络错误: ${err.message}` };
  }
});

// 注册 — 始终走 ADPToolkit 认证服务器
ipcMain.handle('auth:register', async (event, { username, mobile, sms_code, name, password, nickname, email, env }) => {
  authState.env = env || 'production';
  const authUrl = getAuthUrlForAuth();
  const registerUrl = `${authUrl}/api/auth/register`;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(registerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, mobile, sms_code, name: name || username, password, nickname: nickname || '', email: email || '', organization: '注册用户' }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    const data = await res.json();
    if (!res.ok) {
      return { success: false, error: data.error || data.message || '注册失败' };
    }

    // 注册成功——自动登录
    if (data.token && data.user) {
      authState.isLoggedIn = true;
      authState.token = data.token;
      authState.user = data.user;
      authState.forceLocalConfig = false;

      setSetting('auth_token', data.token);
      setSetting('auth_user', JSON.stringify(data.user));
      setSetting('auth_env', authState.env);
      setSetting('auth_force_local', '0');
      setSetting('auth_remember_me', '1');

      // 后续操作
      (async () => {
        try { await fetchRemoteConfig(); } catch (e) { /* ignore */ }
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('config:updated', {
              api: remoteConfig?.api || null,
              adp: remoteConfig?.adp || null,
              forceLocalConfig: false
            });
            mainWindow.webContents.send('auth:changed', { isLoggedIn: true, provider: 'remote', user: data.user, env: authState.env });
          }
        } catch (e) { /* ignore */ }
        try { await reportLoginActivity(!!remoteConfig); } catch (e) { /* ignore */ }
      })();
    }

    return { success: true, user: data.user, env: authState.env };
  } catch (err) {
    console.error('[Auth] Register error:', err.message);
    return { success: false, error: `网络错误: ${err.message}` };
  }
});

// 更新个人信息
ipcMain.handle('auth:update-profile', async (event, profileData) => {
  if (!authState.isLoggedIn || !authState.token) {
    return { success: false, error: '未登录' };
  }
  const authUrl = getAuthUrlForAuth();
  try {
    const updateUrl = `${authUrl}/api/auth/profile`;
    
    // 支持的15个可修改字段
    const allowedFields = ['name', 'nickname', 'email', 'mobile', 'avatar', 'gender', 'birth_date', 'country_code', 'profession', 'address', 'locale', 'timezone', 'region', 'industry', 'organization'];
    const updateData = {};
    for (const key of allowedFields) {
      if (profileData[key] !== undefined && profileData[key] !== null) {
        updateData[key] = profileData[key];
      }
    }
    
    const res = await fetch(updateUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${authState.token}`,
      },
      body: JSON.stringify(updateData),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json();
    if (!res.ok) {
      return { success: false, error: data.error || data.message || '更新失败' };
    }
    // 更新本地缓存的用户信息
    if (data.user) {
      authState.user = { ...authState.user, ...data.user };
    }
    return { success: true, user: authState.user };
  } catch (err) {
    console.error('[Auth] Update profile error:', err.message);
    return { success: false, error: `网络错误: ${err.message}` };
  }
});

// 获取当前认证状态
ipcMain.handle('auth:get-state', async () => {
  const server = getAuthServer();
  return {
    isLoggedIn: authState.isLoggedIn,
    provider: authState.provider || null,
    localAuthEnabled: FEATURE_FLAGS.localAuth === true,
    // 已注册本地用户时，渲染层启动必须先通过本地登录
    hasLocalUsers: FEATURE_FLAGS.localAuth === true && localAuthStore.hasUsers(),
    token: authState.token || null,
    user: authState.user,
    env: authState.env || 'beta',
    forceLocalConfig: authState.forceLocalConfig || false,
    rememberMe: getSetting('auth_remember_me') !== '0',
    serverName: server.name,
    authUrl: server.authUrl,
    configUrl: server.configUrl,
    toolkitUrl: server.toolkitUrl || server.authUrl
  };
});

// 获取所有环境的服务器地址
ipcMain.handle('auth:get-server-urls', async () => {
  const result = {};
  for (const env of ['beta', 'production']) {
    result[env] = {
      authUrl: AUTH_SERVERS[env].authUrl,
      configUrl: AUTH_SERVERS[env].configUrl,
      defaultAuthUrl: DEFAULT_AUTH_SERVERS[env].authUrl,
      defaultConfigUrl: DEFAULT_AUTH_SERVERS[env].configUrl,
      name: AUTH_SERVERS[env].name,
      isCustom: AUTH_SERVERS[env].authUrl !== DEFAULT_AUTH_SERVERS[env].authUrl ||
                AUTH_SERVERS[env].configUrl !== DEFAULT_AUTH_SERVERS[env].configUrl
    };
  }
  return result;
});

// 验证并保存服务器地址
ipcMain.handle('auth:set-server-urls', async (event, { urls }) => {
  try {
    // 格式校验
    const urlPattern = /^https?:\/\/.+/;
    const errors = [];

    for (const env of ['beta', 'production']) {
      if (!urls[env]) continue;
      if (urls[env].authUrl && !urlPattern.test(urls[env].authUrl)) {
        errors.push(`${env} 认证地址格式不正确（需 http:// 或 https:// 开头）`);
      }
      if (urls[env].configUrl && !urlPattern.test(urls[env].configUrl)) {
        errors.push(`${env} 配置地址格式不正确（需 http:// 或 https:// 开头）`);
      }
    }
    if (errors.length > 0) {
      return { success: false, error: errors.join('; ') };
    }

    // 连通性验证：先测试新地址，不修改运行时配置
    const testResults = [];
    for (const env of ['beta', 'production']) {
      if (!urls[env]) continue;
      const authUrl = urls[env].authUrl || AUTH_SERVERS[env].authUrl;
      const configUrl = urls[env].configUrl || AUTH_SERVERS[env].configUrl;
      const result = await validateServerUrl(authUrl, configUrl);
      testResults.push({ env, ...result });
    }

    const failedTests = testResults.filter(r => !r.valid);
    if (failedTests.length > 0) {
      const failMsg = failedTests.map(r => `${r.env}: ${r.error}`).join('; ');
      return { success: false, error: `验证失败 - ${failMsg}` };
    }

    // 验证通过，更新运行时配置并持久化
    const customUrls = {};
    for (const env of ['beta', 'production']) {
      if (!urls[env]) continue;
      if (urls[env].authUrl) AUTH_SERVERS[env].authUrl = urls[env].authUrl;
      if (urls[env].configUrl) AUTH_SERVERS[env].configUrl = urls[env].configUrl;
      customUrls[env] = {
        authUrl: AUTH_SERVERS[env].authUrl,
        configUrl: AUTH_SERVERS[env].configUrl
      };
    }
    saveCustomServerUrls(customUrls);
    console.log('[Auth] Server URLs updated and saved:', JSON.stringify(customUrls));

    return { success: true };
  } catch (err) {
    console.error('[Auth] Set server URLs error:', err);
    return { success: false, error: `保存失败: ${err.message}` };
  }
});

// 重置服务器地址为默认值
ipcMain.handle('auth:reset-server-urls', async (event, { env }) => {
  try {
    if (env && env !== 'all') {
      AUTH_SERVERS[env] = structuredClone(DEFAULT_AUTH_SERVERS[env]);
    } else {
      AUTH_SERVERS = structuredClone(DEFAULT_AUTH_SERVERS);
    }
    // 更新持久化存储
    if (env && env !== 'all') {
      const custom = getSetting('custom_server_urls');
      const parsed = custom ? JSON.parse(custom) : {};
      delete parsed[env];
      if (Object.keys(parsed).length > 0) {
        setSetting('custom_server_urls', JSON.stringify(parsed));
      } else {
        setSetting('custom_server_urls', '');
      }
    } else {
      setSetting('custom_server_urls', '');
    }
    console.log('[Auth] Server URLs reset to default:', env || 'all');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// 配置源切换（云端/本地）
ipcMain.handle('config:set-source', async (event, { forceLocal }) => {
  authState.forceLocalConfig = !!forceLocal;
  setSetting('auth_force_local', authState.forceLocalConfig ? '1' : '0');
  console.log('[Auth] Config source set to:', authState.forceLocalConfig ? 'local' : 'cloud');
  return { success: true, forceLocalConfig: authState.forceLocalConfig };
});

ipcMain.handle('config:get-source', async () => {
  return {
    forceLocalConfig: authState.forceLocalConfig || false,
    isLoggedIn: authState.isLoggedIn,
    hasRemoteConfig: !!remoteConfig
  };
});

// 通知相关 IPC
ipcMain.handle('notifications:fetch', async () => {
  return await fetchServerNotifications();
});

ipcMain.handle('notifications:unread-count', async () => {
  return await fetchUnreadNotificationCount();
});

ipcMain.handle('notifications:mark-read', async (event, notificationId) => {
  return await markNotificationRead(notificationId);
});

ipcMain.handle('notifications:mark-all-read', async () => {
  return await markAllNotificationsRead();
});

// ===== 版本更新 =====

// 检查更新（公开接口，无需登录）
async function checkForUpdate() {
  const server = getAuthServer();
  const baseUrl = server.configUrl || server.authUrl;
  try {
    const url = `${baseUrl}/memora/updates/check?version=${APP_VERSION}&platform=${process.platform}&arch=${process.arch}`;
    const res = await fetch(url);
    if (res.ok) {
      return await res.json();
    }
    return { has_update: false };
  } catch (err) {
    console.error('[Updates] Check error:', err.message);
    return { has_update: false, error: err.message };
  }
}

// 通知轮询定时器
let notificationPollTimer = null;
let notificationSSEController = null; // SSE AbortController

function startNotificationPolling(intervalMs = 60 * 1000) {
  stopNotificationPolling();
  // 立即拉取一次
  fetchAndNotifyNotifications();
  notificationPollTimer = setInterval(fetchAndNotifyNotifications, intervalMs);
  console.log('[Notifications] Polling started, interval:', intervalMs / 1000, 's');
  // 同时启动 SSE 实时订阅
  startNotificationSSE();
}

function stopNotificationPolling() {
  if (notificationPollTimer) {
    clearInterval(notificationPollTimer);
    notificationPollTimer = null;
  }
  stopNotificationSSE();
}

// SSE 实时通知订阅
function startNotificationSSE() {
  stopNotificationSSE();
  if (!authState.isLoggedIn || !authState.token) return;
  const server = getAuthServer();
  const baseUrl = server.configUrl || server.authUrl;
  const sseUrl = `${baseUrl}/memora/notifications/stream`;

  const controller = new AbortController();
  notificationSSEController = controller;

  console.log('[Notifications SSE] Connecting to', sseUrl);

  fetch(sseUrl, {
    headers: { 'Authorization': `Bearer ${authState.token}` },
    signal: controller.signal
  }).then(response => {
    if (!response.ok) {
      console.warn('[Notifications SSE] Connection failed:', response.status);
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    function read() {
      reader.read().then(({ done, value }) => {
        if (done) {
          console.log('[Notifications SSE] Stream ended, reconnecting in 5s...');
          setTimeout(startNotificationSSE, 5000);
          return;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // 保留不完整的行

        let currentEvent = '';
        let currentData = '';

        for (const line of lines) {
          if (line.startsWith('event: ')) {
            currentEvent = line.substring(7).trim();
          } else if (line.startsWith('data: ')) {
            currentData = line.substring(6);
          } else if (line === '' && currentEvent && currentData) {
            // 空行表示事件结束
            if (currentEvent === 'notification') {
              try {
                const notif = JSON.parse(currentData);
                console.log('[Notifications SSE] Received:', notif.title);
                // 立即拉取完整通知列表刷新 UI
                fetchAndNotifyNotifications();
                // 系统通知
                if (mainWindow && !mainWindow.isDestroyed()) {
                  showNotification('Memora Vault', notif.title + (notif.content ? ': ' + notif.content : ''));
                }
              } catch (e) {
                console.error('[Notifications SSE] Parse error:', e.message);
              }
            } else if (currentEvent === 'connected') {
              console.log('[Notifications SSE] Connected successfully');
            }
            currentEvent = '';
            currentData = '';
          } else if (line.startsWith(': ')) {
            // 心跳注释，忽略
          }
        }
        read();
      }).catch(err => {
        if (err.name !== 'AbortError') {
          console.error('[Notifications SSE] Read error:', err.message);
          setTimeout(startNotificationSSE, 5000);
        }
      });
    }
    read();
  }).catch(err => {
    if (err.name !== 'AbortError') {
      console.warn('[Notifications SSE] Connection error:', err.message);
      // SSE 连接失败不影响轮询，5秒后重试
      setTimeout(startNotificationSSE, 5000);
    }
  });
}

function stopNotificationSSE() {
  if (notificationSSEController) {
    notificationSSEController.abort();
    notificationSSEController = null;
  }
}

async function fetchAndNotifyNotifications() {
  if (!authState.isLoggedIn || !authState.token) return;
  const serverNotifs = await fetchServerNotifications();
  const unread = serverNotifs.filter(n => !n.read);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('notifications:updated', { notifications: serverNotifs, unreadCount: unread.length });
  }
}

ipcMain.handle('updates:check', async () => {
  return await checkForUpdate();
});

// 手动同步配置
ipcMain.handle('config:sync', async () => {
  if (!authState.isLoggedIn) return { success: false, error: '未登录' };
  await fetchRemoteConfig();
  // 通知渲染进程配置已更新
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('config:updated', {
      api: remoteConfig?.api || null,
      adp: remoteConfig?.adp || null,
      forceLocalConfig: authState.forceLocalConfig
    });
  }
  return { success: true };
});

// ADP消息发送（流式SSE推送，参考 knowledge:search-adp 架构）
let activeChatADPController = null;
let currentADPConversationId = null; // 持久化会话ID，同一对话内复用

// v3.1 多任务并发：per-task AbortController 映射
const taskControllers = new Map(); // taskId → AbortController

// 修复 ADP URL：config-server 可能只返回域名无路径，自动补全 ADP V2 端点
function normalizeADPUrl(url) {
  if (!url) return 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
  if (!url.includes('/adp/v2/chat') && !url.includes('/v1/qbot/chat')) {
    return url.replace(/\/+$/, '') + '/adp/v2/chat';
  }
  return url;
}

function generateConversationId() {
  return Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
}

// 新建对话：重置会话ID
ipcMain.handle('adp:new-chat', async () => {
  currentADPConversationId = null;
  console.log('[ADP Chat] New conversation started, convId reset');
  return { success: true };
});

// 设置特定会话的 ConversationId（用于切换对话时恢复上下文）
ipcMain.handle('adp:set-conversation-id', async (event, convId) => {
  if (convId && typeof convId === 'string') {
    currentADPConversationId = convId;
    console.log('[ADP Chat] ConversationId restored to:', convId);
  } else {
    currentADPConversationId = null;
    console.log('[ADP Chat] ConversationId cleared');
  }
  return { success: true };
});

ipcMain.handle('send-adp-message', async (event, data) => {
  // 支持两种调用方式：
  // 1. 旧方式：data 是纯文本字符串
  // 2. 新方式：data = { message, attachments } — 附件信息结构化传递给 ADP V2 Contents 数组
  // 3. v2.6 专家模式：data = { message, appKey, adpUrl, _expertMode } — 专家级配置覆盖
  // 4. v2.7 本地上下文注入：data = { message, ..., systemRole } — 意图分类后的本地上下文
  let message, attachments, expertAppKey, expertAdpUrl, localSystemRole;
  let _skillHint = '', _modelHint = '', _providerHint = '';
  if (typeof data === 'string') {
    message = data;
    attachments = [];
  } else {
    message = data.message || '';
    attachments = data.attachments || [];
    expertAppKey = data.appKey || '';   // v2.6: 专家级 AppKey
    expertAdpUrl = data.adpUrl || '';   // v2.6: 专家级 URL
    localSystemRole = data.systemRole || '';  // v2.7: 本地上下文注入
    _skillHint = data.skillHint || '';    // 🔧 用户选择的 Skill
    _modelHint = data.modelHint || '';    // 🔧 用户选择的模型
    _providerHint = data.providerHint || '';  // 🔧 用户选择的供应商
  }

  // v2.6: 专家模式优先使用专家配置的 appKey/url
  let appKey, url, configSource = 'default';
  if (expertAppKey) {
    // 专家模式：使用专家配置的 appKey
    appKey = expertAppKey;
    url = expertAdpUrl ? normalizeADPUrl(expertAdpUrl) : 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
    configSource = 'expert';
  } else if (authState.isLoggedIn && remoteConfig?.adp && !authState.forceLocalConfig) {
    // v2.0: 登录状态优先使用服务器配置（除非用户强制使用本地配置）
    appKey = remoteConfig.adp.app_key;
    url = remoteConfig.adp.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
    configSource = appKey ? 'cloud' : 'default';
  } else {
    appKey = getSetting('adp_app_key');
    url = getSetting('adp_url') || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
    configSource = appKey ? 'local' : 'default';
  }
  
  // AppKey 回退
  if (!appKey || appKey.trim() === '') {
    appKey = DEFAULT_ADP_APP_KEY;
    configSource = 'default';
  }
  
  // 修复：config-server 可能只返回域名无路径，自动补全 ADP V2 端点路径
  url = normalizeADPUrl(url);
  
  console.log('[ADP Chat] send-adp-message called, configSource:', configSource, 'url:', url, 'appKey:', appKey?.substring(0, 8) + '...', 'attachments:', attachments.length);
  
  // 记录当前使用的 appKey 用于审计（脱敏）
  const _adpChatAppKey = appKey;
  const _adpChatModel = `adp_v2${configSource !== 'default' ? `(${configSource})` : ''}${_skillHint ? `+skill:${_skillHint}` : ''}${_modelHint ? `+model:${_modelHint}` : ''}`;
  
  // v3.1 多任务并发支持：提取 taskId，创建事件路由辅助函数
  const _taskId = data?.taskId || null;
  const _sendEvent = (payload) => {
    if (_taskId) {
      mainWindow?.webContents?.send('task:stream', { taskId: _taskId, ...payload });
    } else {
      mainWindow?.webContents?.send('adp:sse-event', payload);
    }
  };
  const _clearCtrl = () => {
    if (_taskId) { taskControllers.delete(_taskId); }
    else { activeChatADPController = null; }
  };
  
  // 复用同一会话的 ConversationId，保持上下文连续性
  // 🔧 关键修复：当同一对话中上次文件上传失败（ADP 误解为图片/没收到文档），
  // 用户再次发文件时，需要创建新对话避免旧上下文污染。
  // 策略：仅在有文件附件且当前对话已有消息时新建对话（首次发文件不强制新建）
  // 这样用户第一次发文件能正常工作，如果失败后重新发会自动切换到新对话
  const hasFileAttachment = attachments.some(a => {
    const e = (a.name.split('.').pop() || '').toLowerCase();
    return !['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'heic', 'heif'].includes(e);
  });
  // 注意：不在这里强制新建对话，因为同一对话中发多轮文件可能是有意的。
  // 用户可以通过前端"新对话"按钮手动重置。

  if (!currentADPConversationId) {
    currentADPConversationId = generateConversationId();
    console.log('[ADP Chat] New conversationId generated:', currentADPConversationId);
  } else {
    console.log('[ADP Chat] Reusing conversationId:', currentADPConversationId);
  }
  const convId = currentADPConversationId;
  const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

  // 构建 Contents 数组（ADP V2 格式）
  const contents = [];

  // 文件上传配置：ADP COS 上传（官方规范）或 File Share 上传（降级方案）
  // 优先使用云端配置，回退到本地配置
  const tcSecretId = remoteConfig?.tencent_cloud?.secret_id || getSetting('adp_tc_secret_id') || '';
  const tcSecretKey = remoteConfig?.tencent_cloud?.secret_key || getSetting('adp_tc_secret_key') || '';
  const botBizId = remoteConfig?.tencent_cloud?.bot_biz_id || getSetting('adp_bot_biz_id') || '';
  const hasADPCOSCreds = !!(tcSecretId && tcSecretKey && botBizId);

  // 🔧 文档上传/解析进度回传：解析发生在本 IPC handler 内部（在返回 streaming 之前），
  // 前端在调用 sendADPMessage 之前已注册 adp:upload-progress 监听，可实时显示"正在解析文档"。
  const sendUploadProgress = (payload) => {
    try { mainWindow?.webContents?.send('adp:upload-progress', payload); } catch (_) { /* ignore */ }
  };
  // 需要走 COS 上传 + docParse 的文档（排除图片与可直接注入的纯文本）
  const IMG_EXTS_FOR_COUNT = ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'heic', 'heif'];
  const TEXT_EXTS_FOR_COUNT = ['txt', 'md', 'markdown', 'csv', 'log', 'json', 'yaml', 'yml'];
  const docAttachments = attachments.filter(a => {
    const e = (a.name.split('.').pop() || '').toLowerCase();
    const isInlineText = TEXT_EXTS_FOR_COUNT.includes(e) && a.textContent && a.textContent.trim();
    return !IMG_EXTS_FOR_COUNT.includes(e) && !isInlineText;
  });
  let _docProcessed = 0;

  if (attachments.length > 0) {
    console.log('[ADP Chat] Processing', attachments.length, 'attachments, ADP COS upload:', hasADPCOSCreds ? 'available' : 'unavailable (no TC credentials)');
    if (docAttachments.length > 0) {
      sendUploadProgress({ phase: 'start', total: docAttachments.length, message: `准备处理 ${docAttachments.length} 个文档…` });
    }
  }

  // 1. 处理所有附件
  for (const att of attachments) {
    // 调试日志：追踪 IPC 传输后 buffer 的实际类型和长度
    console.log('[ADP Chat] Attachment:', att.name, 'type:', att.type, 'size:', att.size,
      'buffer type:', typeof att.buffer, Array.isArray(att.buffer) ? `Array[${att.buffer.length}]` :
        att.buffer instanceof ArrayBuffer ? `ArrayBuffer[${att.buffer.byteLength}]` :
        att.buffer ? `other(${Object.keys(att.buffer).length} keys)` : 'null/undefined',
      'has textContent:', !!att.textContent, 'has base64:', !!att.base64);

    const ext = att.name.split('.').pop().toLowerCase();
    // 🔧 修复：图片公网直传（is_public=true）只支持 jpg/jpeg/png/bmp（与官方 SDK 一致）
    // gif/webp/heic 等会被 DescribeStorageCredential 当作私有文件上传到 /private/ 路径，
    // 用 Type:'image' 发送会因 ADP 无法访问私有 URL 而失败 → 这些格式按普通文件处理
    const IMAGE_PUBLIC_EXTS = ['png', 'jpg', 'jpeg', 'bmp'];
    const isImage = (att.type === 'image' && IMAGE_PUBLIC_EXTS.includes(ext)) || IMAGE_PUBLIC_EXTS.includes(ext);
    const fileTypeMap = {
      pdf: 'pdf', doc: 'doc', docx: 'docx', ppt: 'ppt', pptx: 'pptx',
      xls: 'xls', xlsx: 'xlsx', txt: 'txt', md: 'md', csv: 'csv',
      png: 'png', jpg: 'jpg', jpeg: 'jpeg', gif: 'gif', bmp: 'bmp', webp: 'webp', heic: 'heic', heif: 'heif',
    };
    const adpFileType = fileTypeMap[ext] || ext;

    // ===== 方案 0：纯文本文件直接注入文本内容（最稳妥，绕过 COS 上传）=====
    // 对于 txt/md/csv 等纯文本，claw 模式下直接把内容拼进对话，
    // 完全规避 COS 上传 + docParse 的权限问题（AccessDenied）。
    // 仅当文本不太长时使用（避免超出输入长度），否则走 COS 上传走文档解析。
    const TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'log', 'json', 'yaml', 'yml'];
    const isPlainText = (att.type === 'text' || TEXT_EXTS.includes(ext)) && !isImage;
    if (isPlainText && att.textContent && att.textContent.trim()) {
      const textContent = att.textContent;
      // ADP 输入长度有限，纯文本 ≤ 50000 字符直接注入（约等于 docParse 的处理范围内）
      if (textContent.length <= 50000) {
        contents.push({
          Type: 'text',
          Text: `【附件文件：${att.name}】\n\`\`\`\n${textContent}\n\`\`\``
        });
        console.log('[ADP Chat] ✅ 纯文本文件直接注入内容（绕过 COS）:', att.name, '长度:', textContent.length);
        continue; // 文本已注入，无需 COS 上传
      }
      console.log('[ADP Chat] 文本文件过长，转走 COS 上传:', att.name, '长度:', textContent.length);
    }

    // ===== 方案 A：ADP COS 上传（官方规范流程）=====
    if (hasADPCOSCreds && att.buffer) {
      try {
        let fileBuffer;
        // 优先处理普通数组（渲染进程通过 IPC 传来的 buffer 现在是 Array 而非 ArrayBuffer）
        if (Array.isArray(att.buffer)) {
          fileBuffer = Buffer.from(att.buffer);
        } else if (att.buffer instanceof ArrayBuffer || (att.buffer?.buffer instanceof ArrayBuffer)) {
          fileBuffer = Buffer.from(att.buffer instanceof ArrayBuffer ? att.buffer : att.buffer.buffer);
        } else if (att.buffer?.length > 0) {
          // 兜底：可能是被序列化后的类数组对象
          fileBuffer = Buffer.from(att.buffer);
        } else {
          console.warn('[ADP Chat] Attachment buffer is empty or invalid:', att.name, 'typeof:', typeof att.buffer);
          throw new Error(`Empty buffer for ${att.name}`);
        }

        if (fileBuffer.length === 0) {
          throw new Error(`Zero-length buffer for ${att.name}`);
        }

        if (!isImage) {
          _docProcessed++;
          sendUploadProgress({ phase: 'uploading', index: _docProcessed, total: docAttachments.length, fileName: att.name, message: `正在上传文档（${_docProcessed}/${docAttachments.length}）：${att.name}` });
        }

        // Step 1+2: 获取凭证 + 上传到 COS
        const cosResult = await uploadFileToADPCOS(fileBuffer, att.name, adpFileType, att.size, botBizId, tcSecretId, tcSecretKey);

        // 🔧 关键修复：Claw 模式 vs 标准模式的文件传递方式完全不同！
        // 标准模式：Type:file + DocId（需 docParse）
        // Claw 模式：Markdown 链接嵌入 Type:text（不需要 docParse！）
        // 参考：https://cloud.tencent.com/document/product/1759/107908
        // Claw 模式示例：Contents: [{ Type: "text", Text: "[致橡树.txt](https://...cos.../致橡树.txt)请阅读上传的文档" }]
        // Claw 模式图片：Contents: [{ Type: "text", Text: "![](图片URL)描述图片内容" }]

        const fileUrl = cosResult.fileUrl ||
          `https://${cosResult.bucket}.${cosResult.type || 'cos'}.${cosResult.region}.myqcloud.com${cosResult.uploadPath}`;

        if (isImage) {
          // Claw 模式：图片用 Markdown 格式 ![](url) 嵌入 Text
          // 标准模式用 Type: 'image' + Image.Url，但 Claw 模式不支持
          contents.push({
            Type: 'text',
            Text: `![](${fileUrl})`
          });
          console.log('[ADP Chat] ✅ Added image as Markdown (Claw mode):', att.name, 'URL:', fileUrl.substring(0, 80) + '...');
        } else {
          // Claw 模式：文档用 Markdown 链接 [文件名](url) 嵌入 Text
          // 不需要 docParse！不需要 DocId！不需要等待！
          const fileNameNoExt = att.name.replace(/\.[^.]+$/, '');
          contents.push({
            Type: 'text',
            Text: `[${att.name}](${fileUrl})\n\n请阅读以上文档链接中的内容并据此回答。`
          });
          console.log('[ADP Chat] ✅ Added file as Markdown link (Claw mode):', att.name, 'URL:', fileUrl.substring(0, 80) + '...');
        }
        continue; // COS 上传成功，跳过降级方案
      } catch (cosErr) {
        console.warn('[ADP Chat] ADP COS upload failed, falling back:', cosErr.message,
          '| tcSecretId:', tcSecretId ? tcSecretId.substring(0, 8) + '...' : 'EMPTY',
          '| tcSecretKey:', tcSecretKey ? '✅已配置' : '❌空',
          '| botBizId:', botBizId || 'EMPTY');
        // 继续执行降级方案
      }
    }

    // ===== 方案 B：File Share 服务上传（COS 未配置时的降级方案）=====
    const fileShareBaseUrl = getAuthServer()?.toolkitUrl;
    const fileShareApiKey = remoteConfig?.file_share?.api_key
      || getSetting('file_share_api_key')
      || DEFAULT_FILE_SHARE_API_KEY;

    let fileUrl = null;
    if (fileShareBaseUrl && fileShareApiKey && att.buffer) {
      try {
        console.log('[ADP Chat] Uploading file to File Share (fallback):', att.name, 'size:', att.size);
        const FormData = require('form-data');
        const form = new FormData();
        let fileBuffer;
        // 优先处理普通数组（IPC 传输后的格式）
        if (Array.isArray(att.buffer)) {
          fileBuffer = Buffer.from(att.buffer);
        } else if (att.buffer instanceof ArrayBuffer || (att.buffer?.buffer instanceof ArrayBuffer)) {
          fileBuffer = Buffer.from(att.buffer instanceof ArrayBuffer ? att.buffer : att.buffer.buffer);
        } else if (att.buffer?.length > 0) {
          fileBuffer = Buffer.from(att.buffer);
        } else {
          console.warn('[ADP Chat] File Share: buffer empty for', att.name);
          throw new Error(`Empty buffer for ${att.name}`);
        }

        if (fileBuffer.length === 0) {
          throw new Error(`Zero-length buffer for ${att.name}`);
        }
        form.append('file', fileBuffer, {
          filename: att.name,
          contentType: att.mimeType || 'application/octet-stream'
        });
        form.append('description', `Memora 客户端上传 - ${att.name}`);
        form.append('expire_days', '1');

        const uploadRes = await fetch(`${fileShareBaseUrl}/api/file-share/upload`, {
          method: 'POST',
          headers: {
            'X-API-Key': fileShareApiKey,
            ...form.getHeaders()
          },
          body: form,
          signal: AbortSignal.timeout(30000)
        });

        if (uploadRes.ok) {
          const uploadData = await uploadRes.json();
          if (uploadData.success && uploadData.data?.download_url) {
            fileUrl = uploadData.data.download_url;
            console.log('[ADP Chat] File Share upload OK:', att.name, '->', fileUrl);
          } else {
            console.warn('[ADP Chat] File Share upload response not successful:', uploadData.error || 'unknown');
          }
        } else {
          console.warn('[ADP Chat] File Share upload HTTP error:', uploadRes.status);
        }
      } catch (uploadErr) {
        console.warn('[ADP Chat] File Share upload failed:', att.name, uploadErr.message);
      }
    }

    if (fileUrl) {
      // File Share 上传成功 — Claw 模式统一用 Markdown 格式
      if (isImage) {
        contents.push({
          Type: 'text',
          Text: `![](${fileUrl})`
        });
        console.log('[ADP Chat] ✅ Added image as Markdown (Claw mode, File Share):', att.name);
        continue;
      } else {
        contents.push({
          Type: 'text',
          Text: `[${att.name}](${fileUrl})\n\n请阅读以上文档链接中的内容并据此回答。`
        });
        console.log('[ADP Chat] ✅ Added file as Markdown link (Claw mode, File Share):', att.name);
        continue;
      }
    }

    // ===== 方案 C：图片 base64 内联（File Share 也不可用时的最后降级）=====
    if (isImage && att.base64) {
      contents.push({
        Type: 'image',
        Image: { Url: `data:${att.mimeType};base64,${att.base64}` }
      });
      console.log('[ADP Chat] Added image (base64 inline):', att.name, att.mimeType);
      continue;
    }
    if (isImage) continue; // 图片无 base64 也无任何上传方式，跳过

    // 所有上传方式都失败：文件无法传给 ADP
    // 🔧 修复：不能将文件二进制内容当文本发送给 ADP（会导致 InvalidRequest）
    // 降级策略 1：如果有 textContent，直接注入文本（适用于 PDF 等可提取文本的文件）
    if (att.textContent && att.textContent.trim()) {
      const maxLen = 50000;
      const textContent = att.textContent.length > maxLen
        ? att.textContent.substring(0, maxLen) + '\n...（文件过长，已截断）'
        : att.textContent;
      contents.push({
        Type: 'text',
        Text: `【附件文件：${att.name}】\n\`\`\`\n${textContent}\n\`\`\``
      });
      console.log('[ADP Chat] ✅ Fallback: injected file text content (upload failed):', att.name, 'length:', textContent.length);
      continue;
    }

    // 降级策略 2：告知用户文件未上传成功
    console.warn('[ADP Chat] All upload methods failed for file:', att.name,
      '- COS creds:', hasADPCOSCreds ? 'available' : 'NOT configured',
      '- File Share:', fileUrl ? 'ok' : 'failed');
    
    if (isImage) continue; // 图片跳过
    
    // 文件：添加提示文本，告知用户文件未上传
    contents.push({
      Type: 'text',
      Text: `[系统提示：文件 "${att.name}" 未能上传到 ADP。${!hasADPCOSCreds ? '请在设置中配置腾讯云 SecretId/SecretKey/BotBizId 以启用文件上传功能。' : '文件上传服务暂时不可用，请稍后重试。'}]`
    });
  }

  // 文档处理结束，通知前端收起上传/解析状态
  if (docAttachments.length > 0) {
    sendUploadProgress({ phase: 'complete', total: docAttachments.length, message: '文档处理完成，正在请求智能体…' });
  }

  // 3. 添加用户消息文本
  contents.push({ Type: 'text', Text: message });

  // 🔧 诊断：发送前校验 Contents 结构（Claw 模式：所有文件/图片都走 Markdown 链接嵌入 Type:text）
  const _diagFileCount = contents.filter(c => c.Type === 'file').length;
  const _diagImageCount = contents.filter(c => c.Type === 'image').length;
  const _diagTextCount = contents.filter(c => c.Type === 'text').length;
  const _diagMarkdownLinks = contents.filter(c => c.Type === 'text' && c.Text?.match(/\[.*\]\(https?:\/\/.*\)/)).length;
  const _diagMarkdownImages = contents.filter(c => c.Type === 'text' && c.Text?.match(/!\[.*\]\(https?:\/\/.*\)/)).length;
  console.log(`[ADP Chat] 📊 Contents summary (Claw mode): ${_diagFileCount} files, ${_diagImageCount} images, ${_diagTextCount} texts (incl. ${_diagMarkdownLinks} md-links, ${_diagMarkdownImages} md-images)`);
  for (const c of contents) {
    if (c.Type === 'file') {
      console.log(`[ADP Chat] 📎 File: "${c.File?.FileName}" FileType=${c.File?.FileType} DocId=${c.File?.DocId || 'NONE'}`);
    } else if (c.Type === 'image') {
      console.log(`[ADP Chat] 🖼 Image URL: ${(c.Image?.Url || '').substring(0, 80)}...`);
    } else if (c.Type === 'text' && c.Text?.match(/!\[.*\]\(https?:\/\/.*\)/)) {
      console.log(`[ADP Chat] 🖼 Markdown Image: ${c.Text.substring(0, 80)}...`);
    } else if (c.Type === 'text' && c.Text?.match(/\[.*\]\(https?:\/\/.*\)/)) {
      console.log(`[ADP Chat] 📎 Markdown Link: ${c.Text.substring(0, 80)}...`);
    }
  }

  // v3.1: 统一上下文层 — 自动向量检索并注入（非专家模式）
  let _vectorSources = [];
  let _adpVectorMeta = null;
  if (unifiedContextLayer && message && !expertAppKey) {
    try {
      const ctxResult = await unifiedContextLayer.retrieve(message, { mode: 'adp' });
      if (ctxResult.context) {
        localSystemRole = localSystemRole
          ? `${localSystemRole}\n\n${ctxResult.context}`
          : ctxResult.context;
        _vectorSources = ctxResult.sources || [];
        _adpVectorMeta = ctxResult.retrieval_meta || null;
        // v3.1: 更新记忆活跃度
        const memoryIds = _vectorSources.filter(s => s.source_type === 'memory').map(s => s.source_id);
        if (memoryIds.length > 0 && memoryActivation) {
          memoryActivation.onRetrievalHit(memoryIds, message);
        }
        // 通知前端展示引用来源
        event.sender.send('context:sources', { sources: _vectorSources, meta: ctxResult.retrieval_meta });
      }
    } catch (e) {
      console.warn('[Vector] ADP context injection failed:', e.message);
    }
  }
  const _adpTraceId = _adpVectorMeta?.trace_id || `adp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const requestBody = {
    RequestId: requestId,
    ConversationId: convId,
    AppKey: appKey.trim(),
    VisitorId: getDeviceFingerprint(),  // 🔧 ADP V2 对话接口官方字段名是 VisitorId
    VisitorBizId: getDeviceFingerprint(),  // 🔧 官方 Python SDK 文件对话示例用 VisitorBizId，双字段兼容
    Contents: contents,
    Incremental: true,
    Stream: 'enable',
    StreamingThrottle: 5,
    ...(localSystemRole ? { SystemRole: localSystemRole } : {}),  // v2.7: 本地上下文注入
  };

  // 调试：打印完整请求体结构（脱敏 AppKey，文件 URL 截断）
  console.log('[ADP Chat] >>> Request body:', JSON.stringify({
    ...requestBody,
    AppKey: requestBody.AppKey.substring(0, 8) + '...',
    Contents: requestBody.Contents.map(c => {
      if (c.Type === 'file') return { Type: 'file', File: { ...c.File, FileUrl: (c.File.FileUrl || '').substring(0, 60) + '...' } };
      if (c.Type === 'image') return { Type: 'image', Image: { Url: (c.Image?.Url || '').substring(0, 60) + '...' } };
      if (c.Type === 'text') return { Type: 'text', Text: (c.Text || '').substring(0, 50) };
      return c;
    }),
  }));

  try {
    const httpUrl = normalizeADPUrl(url).replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://');

    const controller = new AbortController();
    if (_taskId) { taskControllers.set(_taskId, controller); } else { activeChatADPController = controller; }

    const response = await fetch(httpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });

    if (!response.ok) {
      _clearCtrl();
      // 读取错误体，检测会话过期错误
      let errBody = '';
      try { errBody = await response.clone().text(); } catch {}
      
      // 审计日志：HTTP 错误
      if (auditLogger) {
        auditLogger.record({
          module: 'adp_chat',
          model: _adpChatModel,
          skill: _skillHint || null,
          baseUrl: httpUrl,
          adpAppKey: _adpChatAppKey,
          input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
          output: { status: response.status, contentLen: 0, content: '', finishReason: null },
          tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          latencyMs: Date.now(),
          error: `HTTP ${response.status}: ${errBody.substring(0, 200)}`,
          traceId: _adpTraceId,
          vectorSources: _vectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
        });
      }
      
      // 检测会话过期错误，清除旧会话 ID
      if (errBody.includes('460919') || errBody.includes('会话ID已存在')) {
        currentADPConversationId = null;
        console.log('[ADP Chat] Session expired (460919), cleared conversationId for retry');
      }
      
      return { success: false, error: `ADP请求失败: HTTP ${response.status}${errBody ? ' ' + errBody.substring(0, 200) : ''}`, configSource };
    }

    // 立即返回成功，后续通过 IPC 事件流式推送每个 SSE event
    // 异步处理 SSE 流
    const _adpChatStartTime = Date.now();
    let _adpChatFullText = '';
    let _firstDeltaLogged = false;  // 🔧 首个 text.delta 诊断日志（便于排查文件对话是否生效）
    let _firstErrorLogged = false;  // 🔧 首个 error 事件诊断日志
    (async () => {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';
      let currentData = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const trimmed = line.replace(/\r$/, '');
            if (trimmed.startsWith(':')) continue; // 心跳注释
            else if (trimmed.startsWith('event:')) {
              currentEvent = trimmed.substring(6).trim();
            }
            else if (trimmed.startsWith('data:')) {
              currentData += trimmed.substring(5).trim();
            }
            else if (trimmed === '') {
              // SSE 事件边界
              if (currentData) {
                if (currentData === '[DONE]') {
                  // 审计日志：ADP 聊天完成
                  if (auditLogger) {
                    auditLogger.record({
                      module: 'adp_chat',
                      model: _adpChatModel,
                      skill: _skillHint || null,
                      baseUrl: httpUrl,
                      adpAppKey: _adpChatAppKey,
                      input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
                      output: { status: 200, contentLen: _adpChatFullText.length, content: _adpChatFullText, finishReason: 'completed' },
                      tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
                      latencyMs: Date.now() - _adpChatStartTime,
                      traceId: _adpTraceId,
                      vectorSources: _vectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
                    });
                  }
                  _sendEvent({ event: 'done', data: null, configSource });
                  _clearCtrl();
                  return;
                }
                try {
                  const parsed = JSON.parse(currentData);
                  // 累积完整文本用于审计日志
                  const deltaText = parsed.Text || parsed.Content?.[0]?.Text || parsed.payload?.content?.[0]?.text || '';
                  if (deltaText && (currentEvent === 'text.delta' || currentEvent === 'message.added' || currentEvent === 'content.added')) {
                    // 增量检测：如果新文本以已累积文本为前缀，说明是累积模式，替换而非追加
                    if (_adpChatFullText && deltaText.startsWith(_adpChatFullText)) {
                      _adpChatFullText = deltaText;
                    } else {
                      _adpChatFullText += deltaText;
                    }
                    // 🔧 诊断日志：首个 text.delta（判断 ADP 是否正确读取了文档）
                    if (!_firstDeltaLogged) {
                      _firstDeltaLogged = true;
                      console.log('[ADP Chat] 🔤 First text.delta:', deltaText.substring(0, 120), '| event:', currentEvent);
                    }
                  }
                  // 🔧 诊断日志：首个 error 事件
                  if (currentEvent === 'error' && !_firstErrorLogged) {
                    _firstErrorLogged = true;
                    console.error('[ADP Chat] ❌ First error event:', JSON.stringify(parsed).substring(0, 300));
                  }
                  // 推送完整的 {event, data} 给前端，让前端处理渲染
                  _sendEvent({
                    event: currentEvent || parsed.Type || '',
                    data: parsed,
                    configSource
                  });
                } catch (e) {
                  // 非 JSON 忽略
                }
                currentEvent = '';
                currentData = '';
              }
            }
          }
        }

        // 流结束，发送兜底 done
        if (currentData && currentData !== '[DONE]') {
          try {
            const parsed = JSON.parse(currentData);
            _sendEvent({
              event: currentEvent || parsed.Type || '',
              data: parsed,
              configSource
            });
          } catch (e) {}
        }
        // 审计日志：流自然结束（非 [DONE]）
        if (_adpChatFullText && auditLogger) {
          auditLogger.record({
            module: 'adp_chat',
            model: _adpChatModel,
            skill: _skillHint || null,
            baseUrl: httpUrl,
            adpAppKey: _adpChatAppKey,
            input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
            output: { status: 200, contentLen: _adpChatFullText.length, content: _adpChatFullText, finishReason: 'stream_end' },
            tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            latencyMs: Date.now() - _adpChatStartTime,
            traceId: _adpTraceId,
            vectorSources: _vectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
          });
        }
        _sendEvent({ event: 'done', data: null, configSource });
      } catch (e) {
        if (e.name === 'AbortError') {
          // 审计日志：用户中止
          if (auditLogger) {
            auditLogger.record({
              module: 'adp_chat',
              model: _adpChatModel,
              skill: _skillHint || null,
              baseUrl: httpUrl,
              adpAppKey: _adpChatAppKey,
              input: { systemPromptLen: 0, userPromptLen: message.length, userPrompt: message },
              output: { status: 200, contentLen: _adpChatFullText.length, content: _adpChatFullText, finishReason: 'aborted' },
              tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
              latencyMs: Date.now() - _adpChatStartTime,
              traceId: _adpTraceId,
              vectorSources: _vectorSources.map(s => ({ source_type: s.source_type, source_id: s.source_id, title: s.title, score: s.score })),
            });
          }
          _sendEvent({ event: 'done', data: null, configSource, aborted: true });
        } else {
          _sendEvent({ event: 'error', data: { Error: { Message: e.message } }, configSource });
        }
      }
      _clearCtrl();
    })();

    return { success: true, streaming: true, configSource, conversationId: convId };
  } catch (error) {
    _clearCtrl();
    if (error.name === 'AbortError') {
      return { success: false, error: '请求超时', configSource };
    }
    return { success: false, error: error.message || '连接失败', configSource };
  }
});

// 停止 ADP 聊天流
ipcMain.handle('adp:stop-message', async () => {
  if (activeChatADPController) {
    activeChatADPController.abort();
    activeChatADPController = null;
    return { success: true };
  }
  return { success: false, error: '没有进行中的请求' };
});

// v3.1 多任务并发：停止指定任务
ipcMain.handle('task:stop', async (event, { taskId }) => {
  if (!taskId) return { success: false, error: '缺少 taskId' };
  const controller = taskControllers.get(taskId);
  if (controller) {
    controller.abort();
    taskControllers.delete(taskId);
    return { success: true };
  }
  return { success: false, error: '任务不存在或已完成' };
});

// v3.1 多任务并发：列出活跃任务
ipcMain.handle('task:list', async (event, { sessionId }) => {
  const tasks = [];
  for (const [taskId, controller] of taskControllers) {
    if (!controller.signal.aborted) {
      tasks.push({ taskId, aborted: false });
    }
  }
  return { success: true, tasks };
});

// 记忆系统相关
ipcMain.handle('get-memories', async (event, options) => {
  if (!memoryStore) return { memories: [] };
  return { memories: memoryStore.getMemories(options || {}) };
});

ipcMain.handle('add-memory', async (event, memory) => {
  if (!memoryStore) return { success: false };
  const result = memoryStore.addMemory(memory);
  // v3.1: 异步向量化
  if (result) vectorQueue?.enqueue('upsert', 'memories', result);
  return { success: true, memory: result };
});

ipcMain.handle('update-memory', async (event, id, updates) => {
  if (!memoryStore) return { success: false };
  const result = memoryStore.updateMemory(id, updates);
  // v3.1: 异步向量化更新
  if (result) vectorQueue?.enqueue('upsert', 'memories', result);
  return { success: true, memory: result };
});

ipcMain.handle('delete-memory', async (event, id) => {
  if (!memoryStore) return { success: false };
  memoryStore.deleteMemory(id);
  // v3.1: 异步删除向量
  vectorQueue?.enqueue('delete', 'memories', { id });
  return { success: true };
});

// 清空所有记忆
ipcMain.handle('clear-all-memories', async () => {
  if (!memoryStore) return { success: false };
  memoryStore.clearAll();
  return { success: true };
});

ipcMain.handle('get-memory-stats', async () => {
  if (!memoryStore) return {};
  return memoryStore.getStats();
});

ipcMain.handle('get-entity-graph', async () => {
  if (!memoryStore) return {};
  return memoryStore.getEntityGraph();
});

ipcMain.handle('search-related-memories', async (event, content) => {
  if (!memoryStore) return { memories: [] };
  return { memories: memoryStore.searchRelated(content) };
});

// === AI 整理单条记忆 ===
ipcMain.handle('memory:ai-organize', async (event, content) => {
  try {
    if (!canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };

    // 获取相关历史记忆做参照
    const relatedMemories = memoryStore ? memoryStore.searchRelated(content, 5) : [];
    const relatedText = relatedMemories.length > 0
      ? relatedMemories.map(m => `- [${m.type}/${m.business_category || 'other'}] ${m.content}`).join('\n')
      : '无';

    const systemPrompt = `你是忆境 Memora 的记忆整理 AI。整理用户输入的记忆，输出严格 JSON：
{
  "organized_content": "整理后的简洁摘要",
  "memory_type": "instant|short|long",
  "business_category": "product|project|case|work|bidding|consulting|solution|problem|badcase|requirement|customer|personal|other",
  "category": "knowledge|preference|fact|skill|experience",
  "confidence": 0.0-1.0,
  "related_actions": {
    "should_merge_with": "需合并的历史记忆内容或null",
    "should_replace": "需覆盖的历史记忆内容或null",
    "should_link_to": ["需关联的记忆内容"],
    "action_reason": "原因或null"
  },
  "tags": ["标签"],
  "key_points": ["要点"]
}
分类：instant=临时, short=近期, long=长期有价值。只输出JSON。`;

    const { response } = await callAI({
      module: 'memory_extract',
      category: 'highvol',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `记忆内容：${content}\n\n相关历史记忆：\n${relatedText}` }
      ],
      fetchOptions: { temperature: 0.1, max_tokens: 4096 },
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      return { success: false, error: `AI 请求失败: ${response.status} ${errBody.substring(0, 200)}` };
    }
    incrementAICallCount();

    const data = await response.json();
    let aiContent = data.choices?.[0]?.message?.content || '';
    
    // 检查是否被截断
    const finishReason = data.choices?.[0]?.finish_reason;
    if (finishReason === 'length') {
      return { success: false, error: 'AI 输出被截断，请缩短记忆内容后重试' };
    }
    
    aiContent = aiContent.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(aiContent);
    } catch (e) {
      // 尝试提取 JSON 对象
      const jsonMatch = aiContent.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          parsed = JSON.parse(jsonMatch[0]);
        } catch (e2) {
          return { success: false, error: `AI 返回 JSON 解析失败，原始内容前200字符: ${aiContent.substring(0, 200)}` };
        }
      } else {
        return { success: false, error: `AI 未返回有效 JSON，原始内容前200字符: ${aiContent.substring(0, 200)}` };
      }
    }

    // 执行关联操作
    if (memoryStore && parsed.related_actions) {
      const actions = parsed.related_actions;

      // 如果需要覆盖旧记忆
      if (actions.should_replace) {
        const oldMemories = memoryStore.searchRelated(actions.should_replace, 1);
        if (oldMemories.length > 0) {
          memoryStore.updateMemory(oldMemories[0].id, {
            content: parsed.organized_content,
            type: parsed.memory_type,
            business_category: parsed.business_category,
            category: parsed.category,
            confidence: parsed.confidence,
            metadata: { ...oldMemories[0].metadata, tags: parsed.tags, key_points: parsed.key_points, reorganized_at: new Date().toISOString() }
          });
          return { success: true, organized: parsed, action: 'replaced', replaced_id: oldMemories[0].id };
        }
      }

      // 如果需要合并旧记忆
      if (actions.should_merge_with) {
        const oldMemories = memoryStore.searchRelated(actions.should_merge_with, 1);
        if (oldMemories.length > 0) {
          const mergedContent = oldMemories[0].content + '；' + parsed.organized_content;
          memoryStore.updateMemory(oldMemories[0].id, {
            content: mergedContent,
            type: parsed.memory_type,
            business_category: parsed.business_category,
            confidence: Math.max(oldMemories[0].confidence || 0.5, parsed.confidence),
            metadata: { ...oldMemories[0].metadata, tags: parsed.tags, key_points: parsed.key_points, merged_at: new Date().toISOString() }
          });
          return { success: true, organized: parsed, action: 'merged', merged_id: oldMemories[0].id };
        }
      }
    }

    // 无需覆盖/合并，直接作为新记忆添加
    return { success: true, organized: parsed, action: 'new' };

  } catch (error) {
    console.error('[Memory] AI organize failed:', error);
    return { success: false, error: error.message };
  }
});

// === AI 批量整理记忆 ===
ipcMain.handle('memory:ai-batch-organize', async () => {
  try {
    if (!canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };
    if (!canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };

    if (!memoryStore) return { success: false, error: '记忆系统未初始化' };

    // 取最近的记忆
    const memories = memoryStore.getMemories({ limit: 30 });
    if (memories.length === 0) return { success: false, error: '没有记忆可以整理' };

    const memoriesText = memories.map((m, i) =>
      `[${i+1}] (${m.type}/${m.business_category || 'other'}) ${m.content}`
    ).join('\n');

    const systemPrompt = `你是忆境 Memora 的记忆批量整理 AI。分析用户提供的记忆条目，输出整理建议JSON：
{
  "merge_groups": [{"indices":[1,3],"merged_content":"合并后内容","type":"short|long","business_category":"...","reason":"原因"}],
  "replacements": [{"old_index":2,"new_content":"更新内容","reason":"原因"}],
  "reclassify": [{"index":5,"old_type":"short","new_type":"long","old_biz":"other","new_biz":"work","reason":"原因"}],
  "associations": [{"from_index":1,"to_index":4,"relation":"关联描述"}],
  "summary": "分析总结"
}
规则：合并保留最完整信息；覆盖仅在新信息完全取代旧信息时用；只输出JSON。`;

    const { response } = await callAI({
      module: 'memory_organize',
      category: 'highvol',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: memoriesText }
      ],
      fetchOptions: { temperature: 0.1, max_tokens: 4096 },
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      return { success: false, error: `AI 请求失败: ${response.status} ${errBody.substring(0, 200)}` };
    }
    incrementAICallCount();

    const data = await response.json();
    let aiContent = data.choices?.[0]?.message?.content || '';
    
    // 检查是否被截断
    const finishReason = data.choices?.[0]?.finish_reason;
    if (finishReason === 'length') {
      return { success: false, error: 'AI 输出被截断（记忆太多），请减少记忆数量后重试' };
    }
    
    aiContent = aiContent.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(aiContent);
    } catch (e) {
      // 尝试提取 JSON 对象
      const jsonMatch = aiContent.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          parsed = JSON.parse(jsonMatch[0]);
        } catch (e2) {
          return { success: false, error: `AI 返回 JSON 解析失败，原始内容前200字符: ${aiContent.substring(0, 200)}` };
        }
      } else {
        return { success: false, error: `AI 未返回有效 JSON，原始内容前200字符: ${aiContent.substring(0, 200)}` };
      }
    }

    // 将 index 映射回 memory id
    const indexMap = memories.map((m, i) => ({ index: i + 1, id: m.id, content: m.content }));

    const mergeGroups = (parsed.merge_groups || []).map(g => ({
      ...g,
      memoryIds: g.indices.map(idx => indexMap.find(m => m.index === idx)?.id).filter(Boolean)
    }));

    const replacements = (parsed.replacements || []).map(r => ({
      ...r,
      memoryId: indexMap.find(m => m.index === r.old_index)?.id
    })).filter(r => r.memoryId);

    const reclassify = (parsed.reclassify || []).map(r => ({
      ...r,
      memoryId: indexMap.find(m => m.index === r.index)?.id
    })).filter(r => r.memoryId);

    return {
      success: true,
      result: {
        merge_groups: mergeGroups,
        replacements: replacements,
        reclassify: reclassify,
        associations: parsed.associations || [],
        summary: parsed.summary || '',
        total_analyzed: memories.length
      }
    };

  } catch (error) {
    console.error('[Memory] AI batch organize failed:', error);
    return { success: false, error: error.message };
  }
});

// 清空已处理的剪切板哈希记录（用于测试）
ipcMain.handle('clear-clipboard-hashes', async () => {
  processedClipboardHashes.clear();
  // 同时清除 scheduler 的 lastClipboardText，允许重新检测
  const scheduler = getScheduler();
  if (scheduler) {
    scheduler.lastClipboardText = '';
    scheduler.clearProcessedHashes();
  }
  console.log('[Clipboard] Hashes cleared (包括 scheduler 缓存)');
  return { success: true };
});

// 获取已处理的剪切板数量
ipcMain.handle('get-clipboard-hash-count', async () => {
  return processedClipboardHashes.size;
});

// 获取剪贴板监控配置
ipcMain.handle('clipboard:get-config', async () => {
  return {
    buffer_enabled: getSetting('clipboard_buffer_enabled') !== false,
    freq_enabled: getSetting('clipboard_freq_enabled') !== false,
    association_enabled: getSetting('clipboard_association_enabled') !== false,
    split_prompt_enabled: getSetting('clipboard_split_prompt_enabled') !== false,
    expert_auto_process: getSetting('clipboard_expert_auto_process') !== false,
    pause_on_lock: getSetting('clipboard_pause_on_lock') !== false,
    laya_tagging_enabled: getSetting('laya_tagging_enabled') !== false,
    stable_timeout_normal: parseInt(getSetting('clipboard_stable_timeout_normal')) || 3000,
    stable_timeout_highfreq: parseInt(getSetting('clipboard_stable_timeout_highfreq')) || 5000,
    stable_timeout_ultrafreq: parseInt(getSetting('clipboard_stable_timeout_ultrafreq')) || 8000,
    max_fragments: parseInt(getSetting('clipboard_max_fragments')) || 20,
    max_total_length: parseInt(getSetting('clipboard_max_total_length')) || 3000,
    // 频率配置
    freq_active: parseInt(getSetting('clipboard_freq_active')) || 200,
    freq_normal: parseInt(getSetting('clipboard_freq_normal')) || 800,
    freq_idle: parseInt(getSetting('clipboard_freq_idle')) || 15000,
    freq_disabled: parseInt(getSetting('clipboard_freq_disabled')) || 10000,
    active_threshold: parseInt(getSetting('clipboard_active_threshold')) || 10000,
    idle_threshold: parseInt(getSetting('clipboard_idle_threshold')) || 60000,
  };
});

// 剪贴板配置写入（IPC 与对话配置服务共用，保持同一份白名单与实时生效逻辑）
const CLIPBOARD_CONFIG_KEYS = [
  'clipboard_buffer_enabled', 'clipboard_freq_enabled', 'clipboard_association_enabled',
  'clipboard_split_prompt_enabled', 'clipboard_expert_auto_process', 'clipboard_pause_on_lock',
  'laya_tagging_enabled',
  'clipboard_stable_timeout_normal', 'clipboard_stable_timeout_highfreq',
  'clipboard_stable_timeout_ultrafreq', 'clipboard_max_fragments', 'clipboard_max_total_length',
  'clipboard_freq_active', 'clipboard_freq_normal', 'clipboard_freq_idle', 'clipboard_freq_disabled',
  'clipboard_active_threshold', 'clipboard_idle_threshold'
];

function applyClipboardConfig(config) {
  for (const [key, value] of Object.entries(config || {})) {
    if (CLIPBOARD_CONFIG_KEYS.includes(key)) {
      setSetting(key, value);
    }
  }
  // 通知 scheduler 更新频率配置（实时生效，无需重启）
  const scheduler = getScheduler();
  if (scheduler && scheduler.updateFreqConfig) {
    scheduler.updateFreqConfig();
  }
}

// 更新剪贴板监控配置
ipcMain.handle('clipboard:update-config', async (event, config) => {
  applyClipboardConfig(config);
  console.log('[Clipboard] Config updated:', config);
  return { success: true };
});

// 从模型输出中提取 JSON（兼容代码块包裹与多余文本）
// 共享 helper：ai/router（下方 3429 行区域）与 main-process/ipc/recsummary.js 均在使用
function _extractJson(text) {
  if (!text) throw new Error('模型未返回内容');
  let t = text.trim();
  t = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s !== -1 && e > s) t = t.slice(s, e + 1);
  return JSON.parse(t);
}

// 🔧 剪贴板自诊断命令（DevTools 中调用: await window.electronAPI.clipboardDiagnostic()）
ipcMain.handle('clipboard:diagnostic', async () => {
  const diag = {
    timestamp: new Date().toISOString(),
    scheduler: null,
    clipboard: null,
    apiConfig: null,
    aiCalls: null,
    settings: null
  };

  // 1. Scheduler 状态
  const scheduler = getScheduler();
  if (scheduler) {
    diag.scheduler = {
      isRunning: scheduler.isRunning,
      isAnalyzing: scheduler.isAnalyzing,
      lastClipboardText: scheduler.lastClipboardText?.substring(0, 80),
      processedHashesCount: scheduler.processedHashes.size,
      pendingAnalysisCount: scheduler.pendingAnalysis.length,
      bufferFragments: scheduler.buffer.fragmentCount,
      bufferTotalLength: scheduler.buffer.totalLength,
      bufferIsStable: scheduler.buffer.isStable,
      stateDetectorPaused: scheduler.stateDetector.isPaused,
      freqControllerActive: scheduler.freqController.isActive(),
      computedInterval: scheduler.freqController.computeInterval(),
      bufferEnabled: scheduler._isEnabled('clipboard_buffer_enabled'),
      freqEnabled: scheduler._isEnabled('clipboard_freq_enabled'),
    };
  } else {
    diag.scheduler = '❌ Scheduler 不存在！initClipboardWatcher 可能失败了';
  }

  // 2. 当前剪贴板内容
  try {
    const currentText = clipboard.readText();
    diag.clipboard = {
      currentText: currentText?.substring(0, 100) || '(空)',
      length: currentText?.length || 0,
      hash: currentText ? getClipboardHash(currentText) : null,
      isProcessed: currentText ? processedClipboardHashes.has(getClipboardHash(currentText)) : null,
    };
  } catch (e) {
    diag.clipboard = `❌ 读取失败: ${e.message}`;
  }

  // 3. API 配置
  try {
    const config = getAPIConfig();
    diag.apiConfig = {
      baseUrl: config.baseUrl,
      model: config.model,
      hasApiKey: !!config.apiKey,
      isCustomKey: config.isCustomKey,
      dailyLimit: config.dailyLimit,
    };
  } catch (e) {
    diag.apiConfig = `❌ 获取失败: ${e.message}`;
  }

  // 4. AI 调用计数
  initAICallCount();
  diag.aiCalls = {
    count: parseInt(getSetting(AI_CALLS_KEY) || '0'),
    date: getSetting(AI_CALLS_DATE_KEY),
    canCall: canMakeAICall(),
  };

  // 4.5 聚类调用统计
  diag.clusteringCalls = knowledgeIpc.getClusteringCallStats();

  // 5. 关键设置
  diag.settings = {
    clipboard_buffer_enabled: getSetting('clipboard_buffer_enabled'),
    clipboard_freq_enabled: getSetting('clipboard_freq_enabled'),
    clipboard_association_enabled: getSetting('clipboard_association_enabled'),
    api_key: getSetting('api_key') ? '(已设置)' : '(未设置)',
    api_base_url: getSetting('api_base_url'),
    api_model: getSetting('api_model'),
  };

  console.log('[Diagnostic] 🔍 完整诊断结果:', JSON.stringify(diag, null, 2));
  return diag;
});

// 🔧 强制分析当前剪贴板内容（绕过所有缓存和去重）
ipcMain.handle('clipboard:force-analyze', async () => {
  const text = clipboard.readText();
  if (!text) return { error: '剪贴板为空' };
  
  // 清除所有缓存
  processedClipboardHashes.clear();
  const scheduler = getScheduler();
  if (scheduler) {
    scheduler.lastClipboardText = '';
    scheduler.clearProcessedHashes();
    scheduler.isAnalyzing = false;
  }
  
  console.log(`[Diagnostic] 🔨 强制分析: "${text.substring(0, 80)}..." (${text.length}字)`);
  
  // 直接调用分析
  try {
    await analyzeClipboardText(text);
    return { success: true, textLength: text.length };
  } catch (e) {
    return { error: e.message };
  }
});

// ========== AI 审计日志 IPC ==========

ipcMain.handle('audit:query', async (event, options) => {
  if (!auditLogger) return { records: [], total: 0, page: 1, pageSize: 20, totalPages: 0, stats: null };
  return auditLogger.query(options);
});

ipcMain.handle('audit:modules', async () => {
  if (!auditLogger) return [];
  return auditLogger.getModules();
});

ipcMain.handle('audit:daily-stats', async (event, days) => {
  if (!auditLogger) return [];
  return auditLogger.getDailyStats(days || 7);
});

ipcMain.handle('audit:cleanup', async () => {
  if (!auditLogger) return;
  auditLogger.cleanup();
  return { success: true };
});

// v3.1: 记忆利用率统计
ipcMain.handle('memory:utilization', async () => {
  if (!memoryActivation) return { success: false };
  return { success: true, ...memoryActivation.getUtilizationStats() };
});

// v3.1: 记忆晋升检查（手动触发）
ipcMain.handle('memory:check-promotion', async () => {
  if (!memoryActivation) return { success: false };
  const result = await memoryActivation.checkPromotion();
  return { success: true, ...result };
});

// v3.1: 记忆遗忘检查（手动触发）
ipcMain.handle('memory:check-forgetting', async () => {
  if (!memoryActivation) return { success: false };
  const result = await memoryActivation.checkForgetting();
  return { success: true, ...result };
});

// v3.1: Prompt 优化器审计日志
ipcMain.handle('audit:log-prompt-optimization', async (event, data) => {
  if (!auditLogger) return { success: false };
  try {
    auditLogger.log({
      module: 'prompt_optimization',
      action: 'optimize',
      input: {
        prompt_module: data.module,
        old_version: data.old_version,
        bad_cases_count: data.bad_cases_count,
        old_pass_rate: data.old_pass_rate,
      },
      output: {
        new_version: data.new_version,
        new_pass_rate: data.new_pass_rate,
        improvement: data.improvement,
        failure_patterns: data.failure_patterns,
        improvements: data.improvements,
        applied: data.applied,
      },
      timestamp: new Date().toISOString(),
    });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});


// 渲染进程同步日志（用于在崩溃前精确定位位置）
ipcMain.on('sync-log', (event, msg) => {
  console.log('[Renderer]', msg);
});

// 获取 userData 路径（供渲染进程构造本地文件路径）
ipcMain.handle('get-user-data-path', async () => {
  return app.getPath('userData');
});

// ============= 飞书云文档 / 豆包输出物（知识资产管理）=============

const DOUBAO_CHATS_DIR_DEFAULT = path.join(require('os').homedir(), 'Doubao', 'chats');
const DOUBAO_DIR_CONFIG = () => path.join(app.getPath('userData'), 'doubao-dir.json');

function getDoubaoChatsDir() {
  try { return JSON.parse(fs.readFileSync(DOUBAO_DIR_CONFIG(), 'utf8')).path || DOUBAO_CHATS_DIR_DEFAULT; } catch (_) { return DOUBAO_CHATS_DIR_DEFAULT; }
}
function setDoubaoChatsDir(dirPath) {
  fs.writeFileSync(DOUBAO_DIR_CONFIG(), JSON.stringify({ path: dirPath }));
}
const FEISHU_DOCS_STORE = () => path.join(app.getPath('userData'), 'feishu-docs.json');
const DOUBAO_OUTPUTS_STORE = () => path.join(app.getPath('userData'), 'doubao-outputs.json');

/** 执行 lark-cli 命令（异步 Promise 包装，不阻塞主线程，返回 { ok, data, error }） */
function runLarkCli(args, timeoutMs = 30000) {
  const { exec } = require('child_process');
  const larkBin = (() => {
    const { execSync } = require('child_process');
    const candidates = [
      execSync('which lark-cli', { encoding: 'utf8' }).trim(),
      path.join(require('os').homedir(), '.local', 'bin', 'lark-cli'),
    ].filter(Boolean);
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) return c; } catch (_) {}
    }
    return null;
  })();
  if (!larkBin) {
    return Promise.resolve({ ok: false, error: '未找到 lark-cli，请先执行：npm install -g @larksuiteoapi/cli 或 brew 安装' });
  }
  return new Promise((resolve) => {
    const cmd = `"${larkBin}" ${args.map(a => `"${a}"`).join(' ')}`;
    exec(cmd, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.killed) return resolve({ ok: false, error: 'lark-cli 执行超时' });
        if (err.code !== 0) return resolve({ ok: false, error: (stderr || stdout || '').slice(0, 500) });
        return resolve({ ok: false, error: `lark-cli 执行失败: ${err.message}` });
      }
      try {
        return resolve({ ok: true, data: JSON.parse(stdout) });
      } catch (_) {
        return resolve({ ok: false, error: 'lark-cli 返回数据解析失败' });
      }
    });
  });
}

/** 从豆包会话文件中提取飞书文档 URL（白名单来源，与 doubaofilemanager 逻辑一致） */
function extractFeishuUrlsFromDoubaoChats() {
  const urls = new Set();
  const pattern = /https:\/\/[a-zA-Z0-9.-]*larkoffice\.com\/[a-zA-Z0-9/_?=&-]+/g;
  const textExts = new Set(['.txt', '.md', '.json', '.html', '.xml']);
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(p, depth + 1);
      } else if (textExts.has(path.extname(e.name).toLowerCase()) && e.name.toLowerCase() !== '.ds_store') {
        try {
          const content = fs.readFileSync(p, 'utf8');
          const found = content.match(pattern);
          if (found) for (const u of found) urls.add(u.replace(/[)】\]"']+$/, ''));
        } catch (_) {}
      }
    }
  };
  const dDir = getDoubaoChatsDir();
  if (fs.existsSync(dDir)) walk(dDir, 0);
  return urls;
}

/** 读取飞书文档缓存 */
function readFeishuDocs() {
  try { return JSON.parse(fs.readFileSync(FEISHU_DOCS_STORE(), 'utf8')); } catch (_) { return []; }
}

/** 读取豆包输出物缓存 */
function readDoubaoOutputs() {
  try { return JSON.parse(fs.readFileSync(DOUBAO_OUTPUTS_STORE(), 'utf8')); } catch (_) { return []; }
}

// 飞书授权：检查状态（search:docs:read scope 是否有效）
ipcMain.handle('feishu:auth-status', async () => {
  const r = await runLarkCli(['docs', '+search', '--query', 'a', '--page-size', '1', '--as', 'user', '--json']);
  if (r.ok) return { ok: true, authorized: true };
  const msg = r.error || '';
  if (msg.includes('token_missing') || msg.includes('need_user_authorization')) {
    return { ok: true, authorized: false };
  }
  return { ok: true, authorized: false, error: msg };
});

// 飞书授权：发起（返回 verification_url + device_code）
ipcMain.handle('feishu:auth-start', async () => {
  const r = await runLarkCli(['auth', 'login', '--scope', 'search:docs:read', '--no-wait', '--json']);
  if (!r.ok) return { ok: false, error: r.error };
  const d = r.data?.data || r.data || {};
  const verificationUrl = d.verification_url || d.verification_uri || '';
  const deviceCode = d.device_code || '';
  if (!verificationUrl || !deviceCode) {
    return { ok: false, error: '未获取到授权链接', raw: JSON.stringify(r.data).slice(0, 300) };
  }
  return { ok: true, verificationUrl, deviceCode };
});

// 飞书授权：完成（用户浏览器确认后调用）
// 注意：auth login --device-code 会阻塞等待浏览器授权（最长 10 分钟），
// 即使超时飞书侧可能已发放 token，需二次验证
ipcMain.handle('feishu:auth-finish', async (event, { deviceCode }) => {
  // 使用较短的超时（60s），避免长时间阻塞
  const r = await runLarkCli(['auth', 'login', '--device-code', deviceCode], 60000);
  // 无论 auth login 是否返回 ok，都检查实际授权状态
  const statusCheck = await runLarkCli(['docs', '+search', '--query', 'a', '--page-size', '1', '--as', 'user', '--json']);
  if (statusCheck.ok) {
    console.log('[Feishu] 授权完成（token 已就绪）');
    return { ok: true };
  }
  // 既没拿到 token，auth login 也失败了
  if (!r.ok) return { ok: false, error: (r.error || '').slice(0, 200) };
  return { ok: true };
});

// 飞书同步：lark-cli 分页拉取全部飞书文档 → feishu-docs.json
ipcMain.handle('feishu:sync', async (event, { maxPages = 20 } = {}) => {
  let pageToken = null;
  let added = 0, updated = 0, pages = 0;
  const existing = readFeishuDocs();

  while (pages < maxPages) {
    const args = ['docs', '+search', '--query', '', '--page-size', '20', '--as', 'user', '--json'];
    if (pageToken) args.push('--page-token', pageToken);
    const r = await runLarkCli(args, 45000);
    if (!r.ok) {
      if (pages === 0) return { ok: false, error: r.error };
      break;
    }
    const items = r.data?.data?.results || [];
    for (const item of items) {
      const meta = item.result_meta || item.meta || {};
      const title = item.title_highlighted || item.title || meta.title || '未命名文档';
      const docType = (meta.doc_types || meta.doc_type || '').toLowerCase();
      const url = meta.url || '';
      if (!url) continue;

      const doc = existing.find((d) => d.url === url);
      const record = {
        title, doc_type: docType, url, token: meta.token || '',
        update_time: meta.update_time_iso || meta.update_time || '',
      };
      if (doc) {
        Object.assign(doc, record, { synced_at: new Date().toISOString() });
        updated++;
      } else {
        existing.push({ id: `feishu-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ...record, synced_at: new Date().toISOString() });
        added++;
      }
    }
    pages++;
    pageToken = r.data?.data?.page_token || '';
    if (!pageToken) break;
  }

  fs.writeFileSync(FEISHU_DOCS_STORE(), JSON.stringify(existing, null, 2));

  console.log(`[Feishu] 同步完成: +${added} ~${updated} (共 ${existing.length} 条，${pages} 页)`);
  return { ok: true, added, updated, total: existing.length, pages };
});

// 飞书列表（支持关键词过滤）
ipcMain.handle('feishu:list', async (event, { keyword = '' } = {}) => {
  let docs = readFeishuDocs();
  if (keyword) {
    const kw = keyword.toLowerCase();
    docs = docs.filter((d) => (d.title || '').toLowerCase().includes(kw) || (d.doc_type || '').toLowerCase().includes(kw));
  }
  docs.sort((a, b) => (b.synced_at || '').localeCompare(a.synced_at || ''));
  return { docs, total: docs.length };
});

// 打开飞书文档
ipcMain.handle('feishu:open', async (event, { url }) => {
  try {
    if (!/^https:\/\/[a-zA-Z0-9.-]*larkoffice\.com\//.test(url)) return { ok: false, error: '非法 URL' };
    await require('electron').shell.openExternal(url);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 豆包输出物扫描：按会话目录聚合 <自定义目录>/<日期>/<会话>
ipcMain.handle('doubao:scan', async () => {
  const dDir = getDoubaoChatsDir();
  if (!fs.existsSync(dDir)) {
    return { ok: false, error: `未找到豆包会话目录: ${dDir}` };
  }
  const SKIP_FILES = new Set(['.ds_store']);
  const outputs = [];

  let dates;
  try { dates = fs.readdirSync(dDir, { withFileTypes: true }); } catch (err) {
    return { ok: false, error: err.message };
  }
  for (const dateEntry of dates) {
    if (!dateEntry.isDirectory() || dateEntry.name.startsWith('.')) continue;
    const dateDir = path.join(dDir, dateEntry.name);
    let sessions;
    try { sessions = fs.readdirSync(dateDir, { withFileTypes: true }); } catch (_) { continue; }
    for (const sessEntry of sessions) {
      if (!sessEntry.isDirectory() || sessEntry.name.startsWith('.')) continue;
      const sessDir = path.join(dateDir, sessEntry.name);
      const files = [];
      let latestMtime = 0;
      const walk = (dir, depth) => {
        if (depth > 3) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const e of entries) {
          if (SKIP_FILES.has(e.name.toLowerCase())) continue;
          const p = path.join(dir, e.name);
          if (e.isDirectory()) {
            walk(p, depth + 1);
          } else {
            try {
              const stat = fs.statSync(p);
              files.push({ name: e.name, path: p, ext: path.extname(e.name).slice(1).toLowerCase(), size: stat.size });
              latestMtime = Math.max(latestMtime, stat.mtimeMs);
            } catch (_) {}
          }
        }
      };
      walk(sessDir, 0);
      if (files.length === 0) continue;
      const types = [...new Set(files.map((f) => f.ext).filter(Boolean))];
      outputs.push({
        id: sessDir,
        date: dateEntry.name,
        session: sessEntry.name,
        title: `${dateEntry.name} · ${sessEntry.name}`,
        file_count: files.length,
        types,
        modified_at: new Date(latestMtime || Date.now()).toISOString(),
        files,
      });
    }
  }

  outputs.sort((a, b) => b.modified_at.localeCompare(a.modified_at));
  fs.writeFileSync(DOUBAO_OUTPUTS_STORE(), JSON.stringify(outputs, null, 2));
  console.log(`[Doubao] 扫描完成: ${outputs.length} 个会话产物`);
  return { ok: true, count: outputs.length };
});

// 豆包输出物列表（支持关键词过滤）
ipcMain.handle('doubao:list', async (event, { keyword = '', type = '' } = {}) => {
  let outputs = readDoubaoOutputs();
  if (keyword) {
    const kw = keyword.toLowerCase();
    outputs = outputs.filter((o) => o.title.toLowerCase().includes(kw)
      || o.files.some((f) => f.name.toLowerCase().includes(kw)));
  }
  if (type) outputs = outputs.filter((o) => o.types.includes(type));
  return { outputs, total: outputs.length };
});

// 在 Finder 中显示豆包输出物
ipcMain.handle('doubao:reveal', async (event, { dirPath }) => {
  try {
    const resolved = path.resolve(dirPath);
    const dDir = getDoubaoChatsDir();
    if (!resolved.startsWith(dDir)) return { ok: false, error: '非法路径' };
    require('electron').shell.showItemInFolder(resolved);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 打开豆包输出物文件
ipcMain.handle('doubao:open', async (event, { filePath }) => {
  try {
    const resolved = path.resolve(filePath);
    const dDir = getDoubaoChatsDir();
    if (!resolved.startsWith(dDir)) return { ok: false, error: '非法路径' };
    await require('electron').shell.openPath(resolved);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 豆包工作目录管理
ipcMain.handle('doubao:get-dir', async () => {
  return { ok: true, path: getDoubaoChatsDir(), defaultPath: DOUBAO_CHATS_DIR_DEFAULT };
});

ipcMain.handle('doubao:set-dir', async (event, { dirPath }) => {
  try {
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved)) return { ok: false, error: `目录不存在: ${resolved}` };
    if (!fs.statSync(resolved).isDirectory()) return { ok: false, error: '路径不是目录' };
    setDoubaoChatsDir(resolved);
    console.log(`[Doubao] 工作目录已设置为: ${resolved}`);
    return { ok: true, path: resolved };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('doubao:pick-dir', async () => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    title: '选择豆包会话目录',
    defaultPath: getDoubaoChatsDir(),
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, error: '取消选择' };
  const dirPath = result.filePaths[0];
  setDoubaoChatsDir(dirPath);
  console.log(`[Doubao] 工作目录已设置为: ${dirPath}`);
  return { ok: true, path: dirPath };
});


// ============= 会话导出/导入功能 =============

const AdmZip = require('adm-zip');

// 导出会话为 .ora 文件
ipcMain.handle('session:export', async (event, { sessionData }) => {
  try {
    const os = require('os');
    const { dialog, shell } = require('electron');
    
    // 创建临时目录
    const tempDir = path.join(os.tmpdir(), `memora-export-${Date.now()}`);
    fs.mkdirSync(tempDir, { recursive: true });
    
    // 1. 写入 session.json
    const sessionJsonPath = path.join(tempDir, 'session.json');
    fs.writeFileSync(sessionJsonPath, JSON.stringify(sessionData, null, 2), 'utf8');
    
    // 2. 写入 messages.html（如果存在）
    if (sessionData.messagesHtml) {
      const messagesHtmlPath = path.join(tempDir, 'messages.html');
      fs.writeFileSync(messagesHtmlPath, sessionData.messagesHtml, 'utf8');
    }
    
    // 3. 主进程收集并复制 artifacts 文件
    const basePath = artifactsIpc.getArtifactsBasePath();
    const artifactsDir = path.join(tempDir, 'artifacts');
    fs.mkdirSync(artifactsDir, { recursive: true });
    
    // 根据会话日期收集 artifacts
    const sessionDate = new Date(sessionData.updatedAt || sessionData.createdAt).toISOString().split('T')[0];
    const recentDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    
    let artifactCount = 0;
    
    // 扫描最近 7 天的日期目录
    for (let i = 0; i < 7; i++) {
      const date = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
      const dateStr = date.toISOString().split('T')[0];
      const dateDir = path.join(basePath, dateStr);
      
      if (fs.existsSync(dateDir)) {
        try {
          const files = fs.readdirSync(dateDir);
          for (const file of files) {
            if (file.startsWith('.')) continue;
            const filePath = path.join(dateDir, file);
            try {
              const stat = fs.statSync(filePath);
              if (stat.isFile() && stat.mtime >= recentDate) {
                // 复制到临时目录
                const destDir = path.join(artifactsDir, dateStr);
                if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
                fs.copyFileSync(filePath, path.join(destDir, file));
                artifactCount++;
              }
            } catch {}
          }
        } catch {}
      }
    }
    
    console.log(`[SessionExport] Collected ${artifactCount} artifacts`);
    
    // 4. 打包为 ZIP
    const oraFileName = `${sessionData.title || 'session'}.ora`;
    const oraFileNameSafe = oraFileName.replace(/[<>:"/\\|?*]/g, '_');
    const outputPath = path.join(os.tmpdir(), oraFileNameSafe);
    
    const zip = new AdmZip();
    addDirectoryToZip(zip, tempDir, '');
    zip.writeZip(outputPath);
    
    // 5. 清理临时目录
    fs.rmSync(tempDir, { recursive: true, force: true });
    
    // 6. 弹出保存对话框让用户选择保存位置
    const saveResult = await dialog.showSaveDialog(mainWindow, {
      title: '保存会话文件',
      defaultPath: oraFileNameSafe,
      filters: [{ name: 'Memora 会话', extensions: ['ora'] }],
    });
    
    if (saveResult.canceled || !saveResult.filePath) {
      // 用户取消，删除临时文件
      try { fs.unlinkSync(outputPath); } catch {}
      return { success: false, error: '用户取消保存' };
    }
    
    // 7. 复制到用户选择的位置
    fs.copyFileSync(outputPath, saveResult.filePath);
    try { fs.unlinkSync(outputPath); } catch {} // 删除临时文件
    
    // 8. 在 Finder 中显示文件
    shell.showItemInFolder(saveResult.filePath);
    
    console.log('[SessionExport] Saved to:', saveResult.filePath);
    return { success: true, filePath: saveResult.filePath };
  } catch (err) {
    console.error('[SessionExport] Error:', err);
    return { success: false, error: err.message };
  }
});

// 递归添加目录到 ZIP
function addDirectoryToZip(zip, dirPath, prefix) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      addDirectoryToZip(zip, entryPath, path.join(prefix, entry.name));
    } else {
      zip.addLocalFile(entryPath, prefix);
    }
  }
}

// 导入 .ora 文件
ipcMain.handle('session:import', async (event, { filePath }) => {
  try {
    const os = require('os');
    const { dialog } = require('electron');
    
    // 解压 .ora 文件到临时目录
    const tempDir = path.join(os.tmpdir(), `memora-import-${Date.now()}`);
    fs.mkdirSync(tempDir, { recursive: true });
    
    const zip = new AdmZip(filePath);
    zip.extractAllTo(tempDir, true);
    
    // 读取 session.json
    const sessionJsonPath = path.join(tempDir, 'session.json');
    if (!fs.existsSync(sessionJsonPath)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return { success: false, error: '无效的 .ora 文件：缺少 session.json' };
    }
    
    const sessionData = JSON.parse(fs.readFileSync(sessionJsonPath, 'utf8'));
    
    // 验证格式版本
    if (!sessionData.formatVersion || sessionData.formatVersion !== '1.0') {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return { success: false, error: '不支持的 .ora 格式版本' };
    }
    
    // 返回导入数据（由渲染进程处理会话创建）
    return { 
      success: true, 
      sessionData,
      tempDir,
    };
  } catch (err) {
    console.error('[SessionImport] Error:', err);
    return { success: false, error: err.message };
  }
});

// 打开文件选择对话框
ipcMain.handle('dialog:open', async (event, { title, filters }) => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow, {
    title: title || '选择文件',
    filters: filters || [],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { success: false, filePath: null };
  }
  return { success: true, filePath: result.filePaths[0] };
});

// 读取 src/data/ 目录下的数据文件（供渲染进程加载图谱数据）
ipcMain.handle('read-data-file', async (event, fileName) => {
  try {
    const dataPath = path.join(__dirname, 'src', 'data', fileName);
    if (fs.existsSync(dataPath)) {
      const content = fs.readFileSync(dataPath, 'utf-8');
      return content;
    }
    return null;
  } catch (e) {
    console.error('[read-data-file] Error:', e.message);
    return null;
  }
});

/**
 * 对外（MCP / 网关）暴露的非敏感公开配置。
 * 铁律：只放主题、语言、dsh 连接信息与功能开关；严禁输出 api_key / token / 密码等凭据。
 */
function _getPublicConfig() {
  let locale = 'zh-CN';
  try { locale = db.getSettings().locale || 'zh-CN'; } catch (_) {}
  const boolSetting = (key, def) => {
    const v = getSetting(key);
    if (v === undefined || v === null || v === '') return def;
    return v !== false && v !== 'false';
  };
  const dsh = getDSHConfig();
  return {
    app: { name: 'Memora Vault', version: app.getVersion() },
    locale,
    platform: process.platform,
    dsh: {
      provider: dsh.provider,
      baseUrl: dsh.baseUrl,
      model: dsh.model,
      configured: !!dsh.apiKey,
      searchHarness: dsh.searchHarness,
      autoUpgrade: boolSetting('dsh_auto_upgrade', true),
      defaultWorkdir: dsh.defaultWorkdir,
    },
    features: {
      clipboardAutoCapture: boolSetting('clipboard_buffer_enabled', true),
      clipboardAssociation: boolSetting('clipboard_association_enabled', true),
      splitPrompt: boolSetting('clipboard_split_prompt_enabled', true),
      expertAutoProcess: boolSetting('clipboard_expert_auto_process', true),
      pet: boolSetting('pet.enabled', true),
    },
  };
}

ipcMain.handle('get-memory-prompt', async () => {
  return getCurrentMemoryPrompt();
});

ipcMain.handle('set-memory-prompt', async (event, prompt) => {
  setSetting('memory_prompt', prompt);
  return { success: true };
});

ipcMain.handle('reset-memory-prompt', async () => {
  deleteSetting('memory_prompt');
  return { success: true, prompt: DEFAULT_MEMORY_EXTRACTION_PROMPT };
});

// 提炼记忆
ipcMain.handle('extract-memory', async (event, content) => {
  try {
    const apiConfig = getAPIConfig();
    console.log('[Memory] API Config:', {
      baseUrl: apiConfig.baseUrl,
      model: apiConfig.model,
      hasApiKey: !!apiConfig.apiKey
    });
    
    if (!canMakeAICall()) {
      return { success: false, error: '每日调用次数已达上限' };
    }
    
    const prompt = getCurrentMemoryPrompt();
    
    console.log('[Memory] Calling API with content length:', content.length);
    
    const { response } = await callAI({
      module: 'memory_extract_ipc',
      category: 'highvol',
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: content }
      ],
    });

    console.log('[Memory] API Response status:', response.status);
    
    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Memory] API Error response:', errorText);
      return { success: false, error: `API调用失败 (${response.status}): ${errorText}` };
    }
    
    incrementAICallCount();
    
    const data = await response.json();
    console.log('[Memory] API Response data:', data);
    
    if (data.choices && data.choices[0] && data.choices[0].message) {
      let result = JSON.parse(data.choices[0].message.content);
      
      console.log('[Memory] AI result:', result);
      
      // 添加到记忆系统
      if (memoryStore) {
        const bizCat = classifyBusinessContext(content);
        memoryStore.addMemory({
          type: result.memory_type || 'short',
          category: result.category || 'knowledge',
          business_category: result.business_category || (bizCat.length > 0 ? bizCat[0] : BUSINESS_CATEGORIES.OTHER),
          content: result.summary || content.substring(0, 100),
          metadata: {
            persons: result.persons || [],
            topics: result.topics || [],
            entities: result.entities || []
          },
          confidence: 0.8
        });
      }
      
      return { success: true, memory: result };
    } else {
      console.error('[Memory] Invalid API response format:', data);
      return { success: false, error: 'API返回格式错误' };
    }
  } catch (error) {
    console.error('[Memory] Extraction failed:', error);
    return { success: false, error: error.message };
  }
  
  return { success: false, error: '提炼失败' };
});

// 记录用户反馈（用于持续优化）
let feedbackStore = [];

ipcMain.handle('record-feedback', async (event, feedback) => {
  feedbackStore.push({
    ...feedback,
    id: Date.now().toString() + '-' + Math.random().toString(36).substr(2, 9)
  });
  
  // 限制反馈存储数量
  if (feedbackStore.length > 100) {
    feedbackStore = feedbackStore.slice(-100);
  }
  
  // 自动触发优化（每收集10条反馈自动优化一次）
  if (feedbackStore.length % 10 === 0) {
    optimizePrompts();
  }
  
  return { success: true };
});

// 优化Prompt
async function optimizePrompts() {
  if (feedbackStore.length < 5) return;
  
  try {
    if (!canMakeAICall()) return;

    const feedbackSummary = feedbackStore.slice(-20).map(f => ({
      type: f.type,
      content: f.content.substring(0, 100) + (f.content.length > 100 ? '...' : ''),
      manual: f.manual || false
    }));
    
    const optimizationPrompt = `
      你是一个Prompt优化专家。请根据以下用户反馈记录，优化任务识别和记忆提炼的Prompt。
      
      当前任务识别Prompt存在的问题：
      1. 可能误识别或漏识别某些类型的内容
      2. 需要更好地区分待办任务和普通笔记
      
      当前记忆提炼Prompt存在的问题：
      1. 可能没有正确提取关键实体
      2. 记忆分类可能不准确
      
      用户反馈记录：
      ${JSON.stringify(feedbackSummary, null, 2)}
      
      请分析这些反馈，给出优化建议：
      1. 任务识别Prompt的优化建议
      2. 记忆提炼Prompt的优化建议
      3. 识别规则的改进建议
      
      请以JSON格式输出：
      {
        "task_prompt_suggestions": ["建议1", "建议2", ...],
        "memory_prompt_suggestions": ["建议1", "建议2", ...],
        "rules_improvements": ["规则1", "规则2", ...]
      }
    `;
    
    const { response } = await callAI({
      module: 'optimize_prompts',
      category: 'lowvol',
      messages: [
        { role: 'system', content: '你是一个AI助手，擅长优化Prompt和识别规则。' },
        { role: 'user', content: optimizationPrompt }
      ],
    });
    
    if (response.ok) {
      const data = await response.json();
      if (data.choices && data.choices[0] && data.choices[0].message) {
        try {
          const suggestions = JSON.parse(data.choices[0].message.content);
          console.log('[AI] Prompt优化建议:', suggestions);
          
          // 可以根据建议自动更新Prompt，或者记录下来供用户参考
          if (suggestions.task_prompt_suggestions && suggestions.task_prompt_suggestions.length > 0) {
            const currentPrompt = getSetting('ai_prompt', DEFAULT_TASK_ANALYSIS_PROMPT);
            let newPrompt = currentPrompt;
            
            // 简单的自动优化：添加用户反馈中常见的模式
            suggestions.task_prompt_suggestions.forEach(suggestion => {
              if (!currentPrompt.includes(suggestion.substring(0, 20))) {
                newPrompt += '\n\n优化建议: ' + suggestion;
              }
            });
            
            if (newPrompt !== currentPrompt) {
              setSetting('ai_prompt', newPrompt);
              console.log('[AI] 任务识别Prompt已优化');
            }
          }
        } catch (e) {
          console.error('[AI] 解析优化建议失败:', e);
        }
      }
    }
    
    incrementAICallCount();
  } catch (error) {
    console.error('[AI] Prompt优化失败:', error);
  }
}

ipcMain.handle('optimize-prompts', async () => {
  await optimizePrompts();
  return { success: true };
});

ipcMain.on('window-minimize', () => {
  mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('window-close', () => {
  mainWindow.hide();
});

// 当第二个实例尝试启动时，聚焦已有窗口
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  console.log('[App] Starting 忆境 Memora...');


  // 启动清扫：回收崩溃/被杀残留的保险箱临时明文会话
  try {
    const sweep = cleanupStaleSessions();
    if (sweep.removed) console.log('[Vault] stale temp sessions removed:', sweep.removed);
  } catch (e) { /* non-fatal */ }

  // 注册保险库 IPC（vault:*）
  try { vaultIPC.register(); } catch (e) { console.error('[Vault] IPC register error:', e); }

  // 注册系统壳能力 IPC（system:*）
  try { systemIpc.register(); } catch (e) { console.error('[System] IPC register error:', e); }

  // 注册 Agent 产物系统 IPC（artifacts:*）
  try {
    artifactsIpc.register({
      getSetting,
      setSetting,
      getMainWindow: () => mainWindow
    });
  } catch (e) { console.error('[Artifacts] IPC register error:', e); }

  // 注册关系人脉图谱 IPC（relationship:*）
  try {
    relationshipIpc.register({
      callAI,
      incrementAICallCount,
      loadProfile,
      getAuthState: () => authState
    });
  } catch (e) { console.error('[Relationship] IPC register error:', e); }

  // 注册 v2.3 洞察模块 IPC（insight:*；须先于 multimodal 注册，后者复用其共享 helper）
  try {
    insightIpc.register({
      getSetting,
      normalizeADPUrl,
      getGlobalAIMode,
      callAI,
      getAuthState: () => authState,
      getRemoteConfig: () => remoteConfig,
      getAuditLogger: () => auditLogger
    });
  } catch (e) { console.error('[Insight] IPC register error:', e); }

  // 注册 v2.3 多模态知识库 IPC（multimodal:*）
  try {
    multimodalIpc.register({
      getAuthState: () => authState,
      getKnowledgeStore: () => knowledgeStore,
      getMemoryStore: () => memoryStore
    });
  } catch (e) { console.error('[Multimodal] IPC register error:', e); }

  // 注册语音 ASR 实时识别 IPC（asr:*）
  try {
    asrIpc.register({
      getSetting,
      setSetting,
      petThinking
    });
  } catch (e) { console.error('[ASR] IPC register error:', e); }

  // 注册 ASR 逐句时间戳旁车存储 IPC（audio-segments:*）
  try {
    audioSegmentsIpc.register();
  } catch (e) { console.error('[AudioSegments] IPC register error:', e); }

  // 注册 DSH 只读状态 IPC（知识跟随排队判断）
  try {
    dshStatusIpc.register({
      getTurnService: ensureDshTurn,
      getSearchUsage: getDshSearchUsage
    });
  } catch (e) { console.error('[DshStatus] IPC register error:', e); }

  // 注册录音摘要总结 IPC（recsummary:*）
  try {
    recsummaryIpc.register({
      getSetting,
      setSetting,
      canMakeAICall,
      incrementAICallCount,
      callAI,
      extractJson: _extractJson
    });
  } catch (e) { console.error('[RecSummary] IPC register error:', e); }

  // 注册语音工作台 IPC（audio:waveform / audio:export / audio:clip / audio:analyze / audio:translate）
  try {
    audioStudioIpc.register({
      canMakeAICall,
      incrementAICallCount,
      callAI,
      extractJson: _extractJson,
      getNotebook: () => notebook
    });
  } catch (e) { console.error('[AudioStudio] IPC register error:', e); }

  // 注册记事本 IPC（notebook*；notebook/vectorQueue/feedbackLogger 均在下方延迟初始化，经 getter 取实时实例）
  try {
    notebookIpc.register({
      getNotebook: () => notebook,
      getVectorQueue: () => vectorQueue,
      petHappy,
      getFeedbackLogger: () => feedbackLogger,
      getAuthState: () => authState,
      isServerImagePath: syncIpc.isServerImagePath,
      serverPathToLocalFilename: syncIpc.serverPathToLocalFilename,
      getAuthServer,
      syncApiRequest: syncIpc.syncApiRequest,
      deleteNoteImage: syncIpc.deleteNoteImage,
      getMainWindow: () => mainWindow
    });
  } catch (e) { console.error('[Notebook] IPC register error:', e); }

  // 注册 Prompt 文件管理/变量预览/优化器 IPC（prompt:* + optimizer:*）
  try {
    promptIpc.register({
      getPromptDir: () => PROMPT_DIR,
      loadProfile,
      getAPIConfig,
      getScriptPath
    });
  } catch (e) { console.error('[Prompt] IPC register error:', e); }

  // 注册专家系统/专家团群聊 IPC（experts:* + expert-groups:* + expert-chat:*）
  try {
    expertsIpc.register({
      getSetting,
      normalizeADPUrl,
      callAI,
      getAuthServer,
      uploadFileToADPCOS,
      getMainWindow: () => mainWindow,
      getAuthState: () => authState,
      getRemoteConfig: () => remoteConfig
    });
  } catch (e) { console.error('[Experts] IPC register error:', e); }

  // 注册 SkillHub 市场 IPC（skillhub:*；无外部依赖，先注册以提供 execAsync 给 skill 域）
  try {
    skillhubIpc.register();
  } catch (e) { console.error('[SkillHub] IPC register error:', e); }

  // 注册 Skill 管理 IPC（skill:*；getCCConfig 属 cc 域，execAsync 由 skillhub 域导出）
  try {
    skillIpc.register({
      getCCConfig,
      execAsync: skillhubIpc.execAsync
    });
  } catch (e) { console.error('[Skill] IPC register error:', e); }

  // 注册向量数据库 IPC（vector:*；所有依赖为运行态单例 getter，在 init 后取值）
  try {
    vectorIpc.register({
      getVectorIndex: () => vectorIndex,
      getUnifiedContextLayer: () => unifiedContextLayer,
      getVectorQueue: () => vectorQueue,
      getNotebook: () => notebook,
      getMemoryStore: () => memoryStore,
      getDb: () => db,
      getEmbeddingService: () => embeddingService
    });
  } catch (e) { console.error('[Vector] IPC register error:', e); }

  // 注册知识萃取 IPC（knowledge:*；服务函数与聚类运行态收敛模块内，store 经 getter 取延迟实例）
  try {
    knowledgeIpc.register({
      getSetting,
      setSetting,
      callAI,
      getGlobalAIMode,
      getDeviceFingerprint,
      normalizeADPUrl,
      getAuthState: () => authState,
      getRemoteConfig: () => remoteConfig,
      getAuditLogger: () => auditLogger,
      getKnowledgeStore: () => knowledgeStore,
      getNotebook: () => notebook,
      getMainWindow: () => mainWindow,
      getPromptDir: () => PROMPT_DIR
    });
  } catch (e) { console.error('[Knowledge] IPC register error:', e); }

  // 注册知识图谱 / GraphRAG IPC（graph:*；graphDb/knowledgeStore/memoryStore 均为延迟单例 getter）
  try {
    graphIpc.register({
      callAI,
      getAPIConfig,
      getADPConfigInternal,
      getGlobalAIMode,
      getDeviceFingerprint,
      normalizeADPUrl,
      getSetting,
      setSetting,
      getAuthState: () => authState,
      getRemoteConfig: () => remoteConfig,
      getAuditLogger: () => auditLogger,
      getGraphDb: () => graphDb,
      getKnowledgeStore: () => knowledgeStore,
      getMemoryStore: () => memoryStore
    });
  } catch (e) { console.error('[Graph] IPC register error:', e); }

  // 注册云端同步 IPC（sync:*；notebook/db/memoryStore 均为延迟单例 getter；authState 经 Proxy 桥）
  try {
    syncIpc.register({
      getAuthState: () => authState,
      getAuthServer,
      getDeviceFingerprint,
      getNotebook: () => notebook,
      getDb: () => db,
      getMemoryStore: () => memoryStore
    });
  } catch (e) { console.error('[Sync] IPC register error:', e); }

  // 设置麦克风/摄像头权限处理器（getUserMedia 需要）
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media') {
      callback(true);
    } else {
      callback(false);
    }
  });
  session.defaultSession.setPermissionCheckHandler(() => true);

  // 设置应用名（影响 macOS 系统通知显示的标题归属）
  app.setName('Memora Vault');
  // Windows 通知需要 AppUserModelId
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.memora.app');
  }
  console.log('[App] Notification supported:', Notification.isSupported());

  // 加载持久化设置（auth_token, custom_server_urls 等）
  loadSettings();
  console.log('[Settings] Loaded from disk');
  // 首次运行：把打包预置的 ASR / LLM 配置补入（开箱即可语音与 AI，无需手动填 Key）
  applyBundledSeedSettings();

  // dsh 运行时：注入用户目录 overlay（一键升级安装树，优先于内置副本），并实例化 web server
  try { initDshWebServer(); } catch (e) { console.error('[DSH-WEB] init error:', e.message); }
  
  // 初始化数据库层（同步）
  db = new Database(app.getPath('userData'));
  db.init();
  console.log('[Database] Database initialized');

  // 初始化 AI 审计日志
  auditLogger = new AIAuditLogger(app.getPath('userData'));
  auditLogger.cleanup(); // 清理过期日志
  console.log('[Audit] AI audit logger initialized');
  
  // 初始化 prompts 目录（从内置目录复制到 userData，确保可写）
  initPrompts();
  console.log('[Prompts] Prompt directory initialized:', PROMPT_DIR);
  
  // 初始化 memory/notebook 数据目录（打包后需要从 ASAR 内迁移已有数据到 userData）
  initDataDirectories();
  console.log('[Data] Data directories initialized');
  
  // 初始化 i18n
  const savedLocale = db.getSettings().locale || 'zh-CN';
  I18n.init(savedLocale);
  console.log('[i18n] Locale set to:', savedLocale);
  
  // 初始化记忆系统
  memoryStore = new MemoryStore();
  console.log('[Memory] Memory store initialized');
  
  // 初始化记事本系统
  notebook = new Notebook();
  console.log('[Notebook] Notebook initialized');

  // v4.1 研发库 / 工程中心：数据层 + IPC + 闲置锁定（getter 延迟取运行态实例）
  let engStore = null, engDocs = null, projectSecrets = null, vaultAccess = null, engScanner = null, globalPasswords = null;
  try {
    engStore = engineeringStoreMod.createEngineeringStore({ userDataPath: app.getPath('userData') });
    engDocs = engineeringDocsMod.createEngineeringDocs({ getStore: () => engStore, userDataPath: app.getPath('userData') });
    projectSecrets = projectSecretsStoreMod.createProjectSecretsStore({ getSecureStore: () => vaultIPC.getSecureStore(), audit: engStore.audit });
    globalPasswords = globalPasswordsStoreMod.createGlobalPasswordsStore({ getSecureStore: () => vaultIPC.getSecureStore(), audit: engStore.audit });
    vaultAccess = vaultAccessMod.createVaultAccess({ getSecureEngine: () => vaultIPC.getSecureEngine(), audit: engStore.audit });
    engScanner = engineeringScannerMod.createEngineeringScanner({
      getStore: () => engStore,
      getProjectSecrets: () => projectSecrets,
      getVaultLockState: () => !!(vaultAccess && vaultAccess.isUnlocked()),
    });
    engineeringIpc.register({
      getStore: () => engStore,
      docs: engDocs,
      getProjectSecrets: () => projectSecrets,
      getVaultLockState: () => !!(vaultAccess && vaultAccess.isUnlocked()),
      scanner: engScanner,
    });
    projectSecretsIpc.register({ getVaultAccess: () => vaultAccess, projectSecrets, getStore: () => engStore });
    globalPasswordsIpc.register({ globalPasswords });
    vaultIdleLock.startIdleLock({ getSecureStore: () => vaultIPC.getSecureStore(), audit: engStore.audit });
  } catch (e) { console.error('[Engineering] init error:', e.message); }

  // 注册记事本扩展 IPC（附件 + 文件夹）
  try { notebookExtrasIPC.register({ getNotebook: () => notebook }); } catch (e) { console.error('[Notebook] extras IPC register error:', e); }

  // 注册文档库（普通文档库）IPC
  try { doclibIPC.register({ getNotebook: () => notebook, callAI }); } catch (e) { console.error('[Doclib] IPC register error:', e); }

  // 豆包 CLI 任务归档 → 文档库索引（监听 MCP 子进程写入的队列）
  try {
    doubaoCliArchive.start({
      getStore: () => doclibIPC.getStoreInstance(),
      log: console,
    });
  } catch (e) { console.warn('[DoubaoCLI] archive watcher start error:', e.message); }

  // 定时扫描调度器（每日多时段；变更走系统通知）
  try { doclibScheduler.start(); } catch (e) { console.error('[Doclib] scheduler start error:', e); }

  // 启动时修复被错误设为服务端路径的 imagePath（上传成功后本地笔记 imagePath 不应改为服务端路径）
  _fixCorruptedImagePaths();

  // 初始化知识萃取系统
  const { KnowledgeStore } = require('./src/scripts/knowledgeStore');
  knowledgeStore = new KnowledgeStore();
  console.log('[KnowledgeStore] Knowledge distillation store initialized');

  // v3.6: 对话配置服务（注册表 + 适配器 + 审计）——网关 / MCP / 界面共用同一条写入口
  let configService = null;
  try {
    const configRegistry = require('./main-process/config/registry');
    const { createAdapters } = require('./main-process/config/adapters');
    const { createConfigAudit } = require('./main-process/config/audit');
    const { createConfigService } = require('./main-process/config/service');
    const { registerConfigIPC } = require('./main-process/config/ipc');
    const configAdapters = createAdapters({
      getSetting,
      setSetting,
      updatePetSetting: (key, value) => {
        if (key === 'pet.mode' && expertTeam) {
          expertTeam.setMode(value === 'team' ? 'team' : 'pet');
          return;
        }
        if (!petManager) throw new Error('桌面宠物未启动，无法修改该设置');
        petManager.updateSetting(key, value);
      },
      updateClipboard: applyClipboardConfig,
    });
    configService = createConfigService({
      registry: configRegistry,
      adapters: configAdapters,
      audit: createConfigAudit(app.getPath('userData')),
      broadcast: (payload) => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('config:changed', payload);
        } catch (_) {}
      },
      reloadDsh: () => dshConfigSync.applyConfigChange(),
    });
    registerConfigIPC({ ipcMain, getService: () => configService });
  } catch (e) {
    console.error('[Config] service init failed:', e.message);
  }

  // v4.0: 启动本地业务网关（CLI / MCP / 豆包等外部接入的唯一数据通道）
  const { startGateway } = require('./src/gateway/server');
  startGateway({
    db, notebook, memoryStore, knowledgeStore,
    userDataPath: app.getPath('userData'),
    getMainWindow: () => mainWindow,
    getProfile: () => { try { return loadProfile(); } catch (e) { return {}; } },
    getDoclib: () => {
      try { return doclibIPC.getStoreInstance(); }
      catch (e) { console.warn('[Gateway] doclib unavailable:', e.message); return null; }
    },
    getPublicConfig: () => _getPublicConfig(),
    configService,
    projectStore: engStore,
    docs: engDocs,
    projectSecrets,
    getVaultLockState: () => !!(vaultAccess && vaultAccess.isUnlocked()),
    scanner: engScanner,
  });

  // dsh 自动升级巡检（启动延迟首检 + 每 12 小时巡检；开关缺省视为开启）
  try { initDshAutoUpgradeScheduler(); } catch (e) { console.warn('[DSH-UPGRADE] scheduler init failed:', e.message); }

  // v4.0: 向「关于」面板提供本地网关地址 / Token / MCP·CLI 入口（本地可访问 URL）
  const { getGatewayInfo } = require('./src/gateway/server');
  ipcMain.handle('gateway:info', () => {
    const info = getGatewayInfo() || {};
    const host = '127.0.0.1';
    const port = info.port || 3747;
    const appRoot = __dirname;
    return {
      host,
      port,
      url: `http://${host}:${port}`,
      token: info.token || '',
      execPath: process.execPath,
      // 打包后优先 app.asar.unpacked 实体路径：外部/独立 Node 无法读取 app.asar 内部
      mcpEntry: getMemoraMcpEntry(),
      cliEntry: path.join(appRoot, 'bin', 'memora.js'),
      appVersion: app.getVersion(),
    };
  });

  // 初始化知识图谱数据库
  const { GraphDB } = require('./src/scripts/graph/graphDb');
  graphDb = new GraphDB(app.getPath('userData'));
  global.graphDb = graphDb;
  graphDb.init().then(() => {
    console.log('[GraphDB] Knowledge graph database initialized');
  }).catch(err => {
    console.error('[GraphDB] Initialization failed:', err);
  });

  // 初始化反馈系统
  feedbackLogger = new FeedbackLogger();
  console.log('[Feedback] Feedback logger initialized');
  
  // v3.1: 初始化向量数据库服务
  const EmbeddingService = require('./src/services/embeddingService');
  const VectorIndexManager = require('./src/services/vectorIndexManager');
  const VectorizationQueue = require('./src/services/vectorQueue');
  const UnifiedContextLayer = require('./src/services/unifiedContextLayer');
  
  embeddingService = new EmbeddingService();
  vectorIndex = new VectorIndexManager(embeddingService);
  vectorQueue = new VectorizationQueue(vectorIndex, embeddingService);
  
  // 异步初始化（不阻塞应用启动）
  (async () => {
    try {
      await embeddingService.init();
      const ok = await vectorIndex.init(app.getPath('userData'));
      if (ok) {
        unifiedContextLayer = new UnifiedContextLayer(vectorIndex, embeddingService);
        const MemoryActivationService = require('./src/services/memoryActivation');
        memoryActivation = new MemoryActivationService(memoryStore, vectorIndex);
        console.log('[Vector] Vector database services initialized');
        // 启动时一致性检查
        vectorIpc.checkVectorConsistency();
      } else {
        console.warn('[Vector] Vector database init failed, vector search disabled');
      }
    } catch (e) {
      console.error('[Vector] Init error:', e.message);
    }
  })();
  
  createWindow();
  console.log('[App] Window created');
  // Set mainWindow for SubTaskPoller
  subTaskPoller.setMainWindow(mainWindow);
  // Run config migration
  migrateOldCCConfig();
  createTray();
  console.log('[App] Tray created');
  initClipboardWatcher();
  console.log('[App] Clipboard watcher started');

  // 一次性迁移：旧版右键「退出小忆」/ 托盘隐藏会把 pet.enabled 持久化为 false，
  // 新版语义为「启动默认自启，仅设置开关可持久关闭」。迁移一次后即尊重用户在新版的选择。
  try {
    if (!getSetting('pet.enabled_migrated_v1')) {
      const curPetEnabled = getSetting('pet.enabled');
      if (curPetEnabled === false || curPetEnabled === 'false') {
        setSetting('pet.enabled', true);
        console.log('[Pet] Migrated legacy pet.enabled=false → true (session-hide semantics)');
      }
      setSetting('pet.enabled_migrated_v1', true);
    }
  } catch (e) {
    console.warn('[Pet] enabled migration failed:', e.message);
  }

  // 桌面宠物：独立模块，pet.enabled !== false 时启动；异常不影响主程序
  try {
    petPower = createPetPower({
      getSetting,
      setSetting,
      bubble: (text) => { try { petManager && petManager.bus.notify('power', text); } catch (_) {} },
    });
    petManager = initPet({
      getSetting,
      setSetting,
      getMainWindow: () => mainWindow,
      ensureMainWindow: () => {
        if (!mainWindow) {
          createWindow();
        } else {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        return mainWindow;
      },
      getPower: () => petPower,
      onConfigChange: () => refreshTrayPetItem(),
      onVisibilityChange: () => refreshTrayPetItem(),
      toggleTeam: () => (expertTeam ? expertTeam.toggleMode() : null),
      // 快捷操作：入口统一延迟到装配完成后取用（面板未就绪时返回空）
      openPanel: (tab) => (agentPanelWindow ? agentPanelWindow.open(tab) : { ok: false }),
      closeFolderWindows: () => (agentCloseFolders ? agentCloseFolders() : null),
    });
    console.log('[Pet] Desktop pet initialized');
  } catch (e) {
    console.error('[Pet] Init error:', e);
  }

  // 桌宠团（3.8）：每日 8 位技能豆姐 + 点名呼唤；业务全部在 main-process/expert-team/*
  try {
    expertTeam = createExpertTeam({
      getSetting,
      setSetting,
      getPet: () => petManager,
      getMainWindow: () => mainWindow,
      ensureMainWindow: () => {
        if (!mainWindow) {
          createWindow();
        } else {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        return mainWindow;
      },
      callLLM: callExpertTeamLLM,
      getTasks: () => (db ? db.getTasks() : []),
      onModeChange: () => refreshTrayPetItem(),
      onCardsChange: () => refreshTrayPetItem(),
      log: console,
    });
    registerExpertTeamIPC(expertTeam);
    expertTeam.init();
    console.log('[ExpertTeam] Initialized');
  } catch (e) {
    console.error('[ExpertTeam] Init error:', e);
  }

  // 桌宠右键「整理今日网址 → 记事本」：注入记事本与渲染层新增笔记通知
  try {
    initUrlDigest({
      getNotebook: () => notebook,
      notifyPet: (text) => petNotify('url-digest', text),
      notifyNoteAdded: (note) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('new-note-added', {
            source: 'url-digest',
            title: note.title,
            noteId: note.id,
          });
        }
      },
    });
    console.log('[UrlDigest] Ready');
  } catch (e) {
    console.warn('[UrlDigest] Init error:', e.message);
  }

  // 桌宠 × 豆包工作：CDP 只读采样 → 任务完成提醒 + 当天笔记 upsert（业务全部在 main-process/doubao/*）
  try {
    doubaoPet = initDoubaoPet({
      getSetting,
      setSetting,
      getBus: () => (petManager ? petManager.bus : null),
      sendChip: (payload) => {
        try { if (petManager) petManager.send('pet:task-chip', payload); } catch (_) {}
      },
      getNotebook: () => notebook,
      notifyRefresh: (payload) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        // 任务完成即自动写入/更新当天笔记（无需手动）；这里复用已有的 new-note-added 通道：
        // 记事本视图激活时立即刷新列表，否则累加角标提示有新内容。
        mainWindow.webContents.send('notes:refresh', payload);
        mainWindow.webContents.send('new-note-added', {
          source: 'doubao',
          title: payload && payload.title,
          noteId: payload && payload.noteId,
        });
      },
      getMainWindow: () => mainWindow,
    });
    registerDoubaoIPC({ getService: () => doubaoPet });
    console.log('[DoubaoPet] Ready');

    // 启动后自动尝试连接豆包工作：仅当客户端已在运行且调试端口不可用时触发，
    // 需要重启客户端会先弹确认框（用户确认后才重启）。
    const autoConnect = setTimeout(() => {
      try {
        const s = doubaoPet && doubaoPet.getStatus();
        if (!s || !s.installed || !s.running || s.connected) return;
        doubaoPet.requestConnect().catch(() => {});
      } catch (_) {}
    }, 8000);
    if (autoConnect.unref) autoConnect.unref();
  } catch (e) {
    console.warn('[DoubaoPet] Init error:', e.message);
  }

  // 桌宠 × Trae 任务：只读 rollout 增量采样 → 完成气泡提醒（业务在 main-process/trae/*）
  try {
    traePet.init({
      getSetting,
      setSetting,
      getBus: () => (petManager ? petManager.bus : null),
    });
    console.log('[TraePet] Ready');
  } catch (e) {
    console.warn('[TraePet] Init error:', e.message);
  }

  // ─── 小忆能力扩展装配（P1 面板 / P2 待办执行 / P3 文件检索）───
  // 仅装配与依赖注入；业务全部在 main-process/pet-agent/* 与 dsh/turn-service.js
  try {
    agentPanelWindow = createPetPanelWindow({
      getSetting,
      setSetting,
      getMainWindow: () => mainWindow,
      getPetAnchor: () => {
        try {
          const w = petManager && petManager.win;
          if (w && !w.isDestroyed()) return w.getBounds();
        } catch (_) {}
        return null;
      },
    });

    const agentQueue = createSessionQueue();
    const agentChatStore = createChatStore({
      filePath: path.join(app.getPath('userData'), 'pet-agent', 'chat-sessions.json'),
      log: console,
    });
    const taskIntent = createTaskIntent({ getSetting, classifyLLM: classifyTaskIntentLLM, log: console });
    const dshSessionIndex = createDshSessionIndex({
      getDshHome: () => path.join(app.getPath('userData'), 'dsh-home'),
      log: console,
    });

    const pushAgentChanged = (taskId, agent) => {
      const payload = { taskId, agent: agent || null };
      try {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:task:changed', payload);
      } catch (_) {}
      try { agentPanelWindow.send('agent:task:changed', payload); } catch (_) {}
    };

    const taskRunner = createTaskRunner({
      getDb: () => db,
      getSetting,
      queue: agentQueue,
      getTurnService: ensureDshTurn,
      onAgentChange: pushAgentChanged,
      emit: (ev) => { try { agentPanelWindow.send('agent:chat:stream', ev); } catch (_) {} },
      onState: mapPetTurnState,
      notify: (text) => petNotify('task-agent', text),
      log: console,
    });

    const fileSearch = createFileSearch({
      getSetting,
      getAuthorizedRoots: () => {
        try { return doclibIPC.getStoreInstance().getAuthorizedRoots() || []; } catch (_) { return []; }
      },
      // 文档库已建索引：内存匹配，优先于 Spotlight / 全盘扫描
      getIndexedDocs: () => {
        try { return doclibIPC.getStoreInstance().listDocs('') || []; } catch (_) { return []; }
      },
    });

    // 右键菜单用：关窗后统一回一条气泡（IPC 路径由 ipc/agent.js 自行提示，避免重复）
    agentCloseFolders = async () => {
      const r = await systemActions.closeFolderWindows();
      try {
        const text = r.closed
          ? (r.count ? `已关闭 ${r.count} 个文件夹窗口` : '没有可关闭的文件夹窗口')
          : '关闭失败：请检查自动化权限';
        petNotify('system', text);
      } catch (_) {}
      return r;
    };

    registerAgentIPC({
      panelWindow: agentPanelWindow,
      chatStore: agentChatStore,
      dshSessionIndex,
      queue: agentQueue,
      taskIntent,
      taskRunner,
      fileSearch,
      systemActions,
      getDb: () => db,
      getMainWindow: () => mainWindow,
      getPetManager: () => petManager,
      getTurnService: ensureDshTurn,
      onTurnState: mapPetTurnState,
      quickChat: petQuickChat,
    });
    console.log('[PetAgent] Panel + agent IPC initialized');
  } catch (e) {
    console.error('[PetAgent] Init error:', e);
  }

  // ─── 豆包 CLI 任务 IPC（面板列表 / 桌宠提醒 / 跨进程巡检）───
  // 仅接线；执行/档案/归档全部在 main-process/doubao-cli/*，运行态依赖经 getter 取用
  try {
    registerDoubaoCliIPC({
      getService: () => doubaoPet,
      getPetManager: () => petManager,
      getPanelWindow: () => agentPanelWindow,
      getDoclibStore: () => doclibIPC.getStoreInstance(),
    });
    console.log('[DoubaoCli] IPC initialized');
  } catch (e) {
    console.error('[DoubaoCli] IPC init error:', e);
  }

  // ─── DeckCraft IPC（模板库 / 生成任务 / 进度广播）───
  // 队列与 CLI 执行常驻主进程，切换视图或离开页面不中断任务
  try {
    registerDeck({
      getMainWindow: () => mainWindow,
      getWindows: () => BrowserWindow.getAllWindows(),
      getUserData: () => app.getPath('userData'),
      getNotebook: () => notebook
    });
    console.log('[Deck] IPC initialized');
  } catch (e) {
    console.error('[Deck] IPC init error:', e);
  }

  // ─── 多媒体视频 IPC（项目数据 / 进度广播；业务在 main-process/video/*）───
  try {
    registerVideo({
      getMainWindow: () => mainWindow,
      getWindows: () => BrowserWindow.getAllWindows(),
      getUserData: () => app.getPath('userData'),
      callAI,
      getProviderConfig,
      getBuiltinApiConfig: getAPIConfig,
      runMaterialTurn: createVideoMaterialRunner({ getTurnService: ensureDshTurn, log: console }),
      log: console
    });
    console.log('[Video] IPC initialized');
  } catch (e) {
    console.error('[Video] IPC init error:', e);
  }

  // ─── 小忆速记 IPC（知识跟随走豆包 CLI）───
  try {
    registerKnowledgeIPC({ log: console });
    console.log('[Knowledge] IPC initialized');
  } catch (e) {
    console.error('[Knowledge] IPC init error:', e);
  }

  // v2.0: 加载自定义服务器地址，然后自动登录
  loadCustomServerUrls();
  // 本地账号 IPC（仅在功能开关打开时挂载；关闭时渲染层也看不到入口）
  if (FEATURE_FLAGS.localAuth) {
    registerLocalAuthIPC({
      ipcMain,
      localStore: localAuthStore,
      establish: establishLocalSession,
      logout: handleLocalLogout,
    });
  }
  autoLogin().then(() => {
    console.log('[Auth] Auto login process completed');
    // 登录成功后启动配置定期同步
    startConfigPolling();
  }).catch(err => {
    console.error('[Auth] Auto login error:', err);
  });
  
  // 自动备份（每天凌晨3点）
  startAutoBackup();
  console.log('[App] Auto backup scheduled');

  // Phase 3: 每周优化器检查
  checkWeeklyOptimizer();
  // 每小时检查一次是否需要运行优化器
  weeklyOptimizerTimer = setInterval(checkWeeklyOptimizer, 60 * 60 * 1000);

  app.on('activate', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
  // v4.0: 停止本地业务网关
  try {
    const { stopGateway } = require('./src/gateway/server');
    stopGateway();
  } catch (_) {}
  // 使用新的剪贴板调度器停止方法
  stopClipboardWatcher();
  // 销毁桌面宠物窗口并注销其 IPC（随主程序退出，不留孤儿窗口）
  try { petManager && petManager.destroy(); } catch (_) {}
  petManager = null;
  try { petPower && petPower.destroy(); } catch (_) {}
  petPower = null;
  // 清理 CC 子进程（避免僵尸进程）
  if (ccAbortController) {
    try { ccAbortController.abort(); } catch (_) {}
    ccAbortController = null;
  }
  // v3.1: 清理所有多任务控制器
  for (const [id, ctrl] of taskControllers) {
    try { ctrl.abort(); } catch (_) {}
  }
  taskControllers.clear();
  // 清理 OpenRouter 代理
  if (anthropicProxy) {
    anthropicProxy.stop();
    anthropicProxy = null;
  }
  // 清理子任务轮询器
  subTaskPoller.stopAll();
  if (ccMemorySyncTimer) {
    clearInterval(ccMemorySyncTimer);
    ccMemorySyncTimer = null;
  }
  if (autoBackupTimer) {
    clearInterval(autoBackupTimer);
  }
  if (weeklyOptimizerTimer) {
    clearInterval(weeklyOptimizerTimer);
  }
  if (widgetSyncTimer) {
    clearInterval(widgetSyncTimer);
  }
  // 清理配置轮询和通知轮询定时器
  stopConfigPolling();
  stopNotificationPolling();
  // 保存数据库
  if (db) {
    try { db.save(); } catch (e) { console.error('[Database] Save on quit failed:', e); }
  }
  // 退出应用时：上报登出活动
  if (authState.isLoggedIn && authState.token) {
    reportLogoutActivity();
  }
  // 退出应用时：如果未勾选"记住登录"，清除 token
  if (getSetting('auth_remember_me') === '0' && authState.isLoggedIn) {
    console.log('[Auth] App quitting, remember me disabled - clearing token');
    deleteSetting('auth_token');
    deleteSetting('auth_user');
  }
});

// ========== 自动备份 ==========
function startAutoBackup() {
  // 每天凌晨3点执行备份（检查间隔30分钟）
  autoBackupTimer = setInterval(async () => {
    const now = new Date();
    if (now.getHours() === 3 && now.getMinutes() < 30) {
      if (db) {
        const result = await db.createBackup();
        console.log('[Backup] Auto backup result:', result.success ? 'success' : result.error);
      }
    }
  }, 30 * 60 * 1000);
  // 启动 CC 记忆定时同步
  startCCMemorySync();
  // 启动时立即同步一次 CLAUDE.md
  syncCLAUDEMdToCC();
}

// ========== 数据库 IPC 处理器 ==========
ipcMain.handle('db-get-tasks', async () => {
  if (!db) return [];
  return db.getTasks();
});

ipcMain.handle('db-save-tasks', async (event, tasks) => {
  if (!db) return { success: false };
  // v3.1: 检测任务变更，异步向量化
  const oldTaskIds = new Set((db.data?.tasks || []).map(t => t.id));
  const newTaskIds = new Set(tasks.map(t => t.id));
  // 新增/更新的任务
  for (const task of tasks) {
    if (!oldTaskIds.has(task.id) || JSON.stringify(task) !== JSON.stringify(db.data.tasks.find(t => t.id === task.id))) {
      vectorQueue?.enqueue('upsert', 'tasks', task);
    }
  }
  // 删除的任务
  for (const oldId of oldTaskIds) {
    if (!newTaskIds.has(oldId)) {
      vectorQueue?.enqueue('delete', 'tasks', { id: oldId });
    }
  }
  // 桌面宠物的「新待办 / 待办完成」即时反馈改由渲染层在用户操作当下通过
  // IPC `pet:task-event` 直接上报（见 app.js completeTask / saveTask）。
  // 此处的 db-save-tasks 由每 5 分钟一次的批量同步触发，无法保证即时性，
  // 故不再在此做 diff 提醒，以免延迟/重复弹窗。
  db.data.tasks = tasks;
  db.save();
  return { success: true };
});

ipcMain.handle('db-get-stats', async () => {
  if (!db) return {};
  return db.getStats();
});

ipcMain.handle('db-create-backup', async () => {
  if (!db) return { success: false, error: 'Database not initialized' };
  return db.createBackup();
});

ipcMain.handle('db-list-backups', async () => {
  if (!db) return [];
  return db.listBackups();
});

ipcMain.handle('db-restore-backup', async (event, backupPath) => {
  if (!db) return { success: false, error: 'Database not initialized' };
  return db.restoreBackup(backupPath);
});

ipcMain.handle('db-export-data', async () => {
  if (!db) return '';
  return db.exportData();
});

ipcMain.handle('db-import-data', async (event, jsonString) => {
  if (!db) return { success: false, error: 'Database not initialized' };
  return db.importData(jsonString);
});

// ========== 多窗口支持 ==========
let childWindows = new Map();

function createChildWindow(type, options = {}) {
  const iconPath = getResourcePath('resources/icon.png');
  let icon;
  try {
    icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) icon = nativeImage.createEmpty();
  } catch (e) {
    icon = nativeImage.createEmpty();
  }

  const titles = {
    notebook: I18n.t('nav.notebook'),
    calendar: I18n.t('nav.month'),
    pomodoro: I18n.t('pomodoro.title')
  };

  const sizes = {
    notebook: { width: 800, height: 600 },
    calendar: { width: 900, height: 700 },
    pomodoro: { width: 400, height: 500 }
  };

  const size = sizes[type] || { width: 800, height: 600 };

  const childWindow = new BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: 400,
    minHeight: 300,
    title: titles[type] || 'Memora',
    parent: mainWindow,
    backgroundColor: '#f5f5f7',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    },
    icon: icon
  });

  // 链接跳转防护：子窗口同样不得被网页导航顶掉
  navigationGuard.harden(childWindow.webContents);

  // 加载对应的页面视图
  childWindow.loadFile(path.join(__dirname, 'src', 'index.html'), {
    hash: type
  });

  childWindow.on('closed', () => {
    childWindows.delete(type);
  });

  childWindows.set(type, childWindow);
  return childWindow;
}

ipcMain.handle('open-child-window', async (event, type) => {
  const existing = childWindows.get(type);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return { success: true };
  }
  createChildWindow(type);
  return { success: true };
});

// ========== i18n IPC 处理器 ==========
ipcMain.handle('i18n-get-locale', async () => {
  return I18n.getLocale();
});

ipcMain.handle('i18n-set-locale', async (event, locale) => {
  const result = I18n.setLocale(locale);
  if (result && db) {
    const settings = db.getSettings();
    settings.locale = locale;
    db.saveSettings(settings);
    await db.save();
  }
  return { success: result };
});

ipcMain.handle('i18n-get-translations', async () => {
  return I18n.translations;
});

ipcMain.handle('i18n-t', async (event, key, params) => {
  return I18n.t(key, params);
});

// === v1.1 Feedback + Profile + Agent IPC ===
ipcMain.handle('ai:newTraceId', () => feedbackLogger.newTraceId());
ipcMain.handle('ai:recordTrace', (_, trace) => { feedbackLogger.recordTrace(trace); return true; });
ipcMain.handle('feedback:record', (_, feedback) => feedbackLogger.recordFeedback(feedback));
ipcMain.handle('feedback:query', (_, options) => feedbackLogger.queryFeedback(options || {}));

ipcMain.handle('profile:get', () => {
  const profilePath = path.join(app.getPath('userData'), 'profile.json');
  try {
    if (fs.existsSync(profilePath)) return JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  } catch (e) {}
  return getDefaultProfile();
});

ipcMain.handle('profile:update', (_, updates) => {
  const profilePath = path.join(app.getPath('userData'), 'profile.json');
  let profile = getDefaultProfile();
  try {
    if (fs.existsSync(profilePath)) profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  } catch (e) {}
  profile = { ...profile, ...updates, updatedAt: new Date().toISOString() };
  fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), 'utf8');
  return profile;
});

ipcMain.handle('agent:invoke', async (event, { query, agentType, attachments, model: userSelectedModel }) => {
  try {
    let apiConfig = getAPIConfig();
    // 🔧 如果用户在 UI 选择了特定模型，覆盖默认配置
    if (userSelectedModel) {
      apiConfig = { ...apiConfig, model: userSelectedModel };
      console.log('[Agent] User selected model override:', userSelectedModel);
    }
    if (!canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };

    const profile = loadProfile();
    let intent = agentType || classifyIntent(query);
    const context = await retrieveContext(query, intent, profile);

    // v3.1: 统一上下文层 — 向量检索增强（叠加在现有 retrieveContext 之上）
    let _agentVectorSources = [];
    if (unifiedContextLayer && query) {
      try {
        const ctxResult = await unifiedContextLayer.retrieve(query, { mode: 'llm', intent: { need_notebook: true, need_memory: true, need_tasks: true } });
        if (ctxResult.context) {
          // 向量检索结果追加到现有 context
          context.vector_context = ctxResult.context;
          _agentVectorSources = ctxResult.sources || [];
          event.sender.send('context:sources', { sources: _agentVectorSources, meta: ctxResult.retrieval_meta });
        }
      } catch (e) {
        console.warn('[Vector] Agent context injection failed:', e.message);
      }
    }

    const positiveExamples = getFeedbackExamples(intent, 'accept', 3);
    const negativeExamples = getFeedbackExamples(intent, 'reject', 2);

    const traceId = feedbackLogger.newTraceId();
    const systemPrompt = buildAgentPrompt(intent, profile, context, positiveExamples, negativeExamples, traceId);

    // Build user message content - support attachments
    let userContent = query;
    if (attachments && attachments.length > 0) {
      const hasImages = attachments.some(a => a.type === 'image');
      if (hasImages && !query.toLowerCase().includes('图片') && !query.toLowerCase().includes('image')) {
        // If images attached but user didn't mention them, adjust intent
      }
      // Build text portion with file info
      const fileTextParts = [];
      for (const att of attachments) {
        if (att.type === 'image' && att.base64) {
          fileTextParts.push(`[图片: ${att.name}]`);
        } else if (att.textContent) {
          fileTextParts.push(`[文件: ${att.name}]\n${att.textContent}`);
        } else {
          fileTextParts.push(`[文件: ${att.name}, 类型: ${att.mimeType}, 大小: ${att.size}]`);
        }
      }
      userContent = fileTextParts.join('\n\n') + '\n\n' + query;
    }

    // Build messages array - support multimodal for images
    const messages = [{ role: 'system', content: systemPrompt }];
    
    if (attachments && attachments.some(a => a.type === 'image' && a.base64)) {
      // Multimodal message format for images
      const content = [];
      // Add text content first
      content.push({ type: 'text', text: userContent });
      // Add images
      for (const att of attachments) {
        if (att.type === 'image' && att.base64) {
          content.push({ type: 'image_url', image_url: { url: `data:${att.mimeType};base64,${att.base64}` } });
        }
      }
      messages.push({ role: 'user', content });
    } else {
      messages.push({ role: 'user', content: userContent });
    }

    const startTs = Date.now();
    console.log('[Agent] Invoke (streaming) - intent:', intent, 'mode:', getGlobalAIMode(), 'model:', apiConfig.model, 'baseUrl:', apiConfig.baseUrl);
    const { response } = await auditedDeepSeekCall({
      module: 'agent',
      apiConfig,
      messages,
      fetchOptions: {
        temperature: 0.5, stream: true,
        ...(intent === 'chat' ? {} : (attachments?.length ? {} : { response_format: { type: 'json_object' } }))
      },
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.error('[Agent] API error:', response.status, errText);
      return { success: false, error: `AI调用失败(${response.status}): ${errText.substring(0, 200)}` };
    }
    incrementAICallCount();

    // 流式读取 SSE，逐块推送给渲染进程
    let fullContent = '';
    let usage = null;

    (async () => {
      try {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data:')) continue;
            const dataStr = trimmed.slice(5).trim();
            if (dataStr === '[DONE]') {
              // 流结束
              mainWindow.webContents.send('agent:stream', { event: 'done', agentType: intent, traceId, fullContent, usage });
              break;
            }
            try {
              const parsed = JSON.parse(dataStr);
              const delta = parsed.choices?.[0]?.delta;
              if (delta?.content) {
                fullContent += delta.content;
                mainWindow.webContents.send('agent:stream', {
                  event: 'delta',
                  content: delta.content,
                  agentType: intent,
                  fullContent
                });
              }
              if (parsed.usage) usage = parsed.usage;
              // 处理推理内容（如 deepseek-r1 思考过程）
              if (delta?.reasoning_content) {
                mainWindow.webContents.send('agent:stream', {
                  event: 'reasoning',
                  content: delta.reasoning_content,
                  agentType: intent
                });
              }
            } catch (e) {
              // 忽略解析错误
            }
          }
        }

        // 流结束时确保发送 done（防止 [DONE] 未被解析到的情况）
        mainWindow.webContents.send('agent:stream', { event: 'done', agentType: intent, traceId, fullContent, usage });

        // 记录反馈追踪
        feedbackLogger.recordTrace({
          trace_id: traceId, ts: new Date(startTs).toISOString(),
          module: `agent_${intent}`, prompt_version: `${intent}_v2.0`,
          model: apiConfig.model,
          input: { text: query, attachments: attachments ? attachments.map(a => ({ name: a.name, type: a.type, size: a.size })) : [], injected_vars: { positive_ids: positiveExamples.map(p => p.fb_id), negative_ids: negativeExamples.map(n => n.fb_id) } },
          output: fullContent, latency_ms: Date.now() - startTs,
          tokens: usage
        });
        console.log('[Agent] Stream done - length:', fullContent.length, 'latency:', Date.now() - startTs, 'ms');
      } catch (e) {
        console.error('[Agent] Stream error:', e.message);
        mainWindow.webContents.send('agent:stream', { event: 'error', error: e.message, agentType: intent, fullContent });
      }
    })();

    // 立即返回，后续通过 agent:stream 事件推送
    return { success: true, streaming: true, agentType: intent, traceId };
  } catch (error) { return { success: false, error: error.message }; }
});

// === 加载用户画像 ===
function loadProfile() {
  const profilePath = path.join(app.getPath('userData'), 'profile.json');
  try {
    if (fs.existsSync(profilePath)) return JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  } catch (e) {}
  return getDefaultProfile();
}

// === 增强意图识别（关键词加权评分） ===
function classifyIntent(query) {
  const q = query.toLowerCase();
  const scores = { priority: 0, knowledge: 0, memory: 0, report: 0, chat: 0 };

  // 优先级规划关键词
  const priorityKW = { '今天': 2, '今日': 2, '重点': 3, '优先': 3, '排程': 3, '日程': 2, '先做': 3, '重要': 2, '紧急': 2, '安排': 1, '做什么': 2 };
  // 知识梳理关键词
  const knowledgeKW = { '整理': 2, '梳理': 3, '归类': 3, '合并': 2, '笔记': 2, '知识': 2, '聚类': 3, '主题': 1, '分类': 2 };
  // 记忆整理关键词
  const memoryKW = { '记忆': 3, '记住': 2, '忘了': 2, '回忆': 2, '提取': 2, '保留': 2, '过期': 2, '晋升': 2, '降级': 2 };
  // 日报/周报关键词
  const reportKW = { '日报': 3, '周报': 3, '总结': 2, '汇报': 2, '完成情况': 2, '进度': 1, '工作汇报': 3 };

  for (const [kw, score] of Object.entries(priorityKW)) { if (q.includes(kw)) scores.priority += score; }
  for (const [kw, score] of Object.entries(knowledgeKW)) { if (q.includes(kw)) scores.knowledge += score; }
  for (const [kw, score] of Object.entries(memoryKW)) { if (q.includes(kw)) scores.memory += score; }
  for (const [kw, score] of Object.entries(reportKW)) { if (q.includes(kw)) scores.report += score; }

  const maxScore = Math.max(...Object.values(scores));
  if (maxScore < 2) return 'chat';
  return Object.entries(scores).find(([_, s]) => s === maxScore)[0];
}

// === 业务分类自动检测 ===
function classifyBusinessContext(query) {
  const q = query.toLowerCase();
  const scores = {};

  for (const [bizCat, keywords] of Object.entries(BUSINESS_KEYWORDS)) {
    scores[bizCat] = 0;
    for (const kw of keywords) {
      if (q.includes(kw.toLowerCase())) {
        scores[bizCat] += (kw.length >= 3 ? 2 : 1); // 长关键词权重更高
      }
    }
  }

  // 返回得分 >= 2 的所有业务分类
  const matched = Object.entries(scores)
    .filter(([_, s]) => s >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([cat, _]) => cat);

  return matched;
}

// === 增强 RAG 检索 ===
async function retrieveContext(query, intent, profile) {
  const ctx = { tasks: null, memories: [], notes: [], entities: [] };

  try {
    if (db?.data?.tasks) {
      const t = db.data.tasks;
      ctx.tasks = {
        pending: t.filter(x => x.status !== 'completed').slice(0, 20).map(t => ({
          id: t.id, title: t.title, priority: t.priority,
          due: t.dueDate ? new Date(t.dueDate).toLocaleString('zh-CN') : '无',
          dueDate: t.dueDate, duration: t.estimatedDuration || 60,
          linked_persons: [], linked_projects: []
        })),
        completed: t.filter(x => x.status === 'completed').slice(0, 10).map(t => ({
          id: t.id, title: t.title, priority: t.priority,
          completed_at: t.completedAt ? new Date(t.completedAt).toLocaleString('zh-CN') : ''
        })),
        total: t.length
      };
    }
  } catch (e) {}

  try {
    if (memoryStore) {
      // 检测查询中的业务分类
      const bizCategories = classifyBusinessContext(query);
      const bizCatLabels = {
        product: '产品', project: '项目', case: '案例', work: '工作',
        bidding: '投标', consulting: '咨询', solution: '方案', problem: '问题',
        badcase: 'badcase', requirement: '需求', customer: '客户情况',
        personal: '个人情况', other: '其他'
      };
      const limit = intent === 'memory' ? 20 : 5;
      ctx.memories = memoryStore.searchRelated(query, limit, bizCategories).map(m => ({
        content: m.content, type: m.type, type_label: { instant: '瞬时', short: '短期', long: '长期' }[m.type] || m.type,
        category: m.category, business_category: m.business_category || 'other',
        business_category_label: bizCatLabels[m.business_category || 'other'] || '其他',
        importance: m.importance || 'normal',
        created_at: m.createdAt, last_accessed: m.lastAccessed || m.createdAt
      }));

      // 如果检测到业务分类，额外补充该分类下的记忆
      if (bizCategories.length > 0) {
        const existingIds = new Set(ctx.memories.map(m => m.content));
        for (const bizCat of bizCategories.slice(0, 2)) { // 最多取前2个业务分类
          const bizMemories = memoryStore.getMemories({ business_category: bizCat, limit: 3 });
          for (const m of bizMemories) {
            if (!existingIds.has(m.content)) {
              ctx.memories.push({
                content: m.content, type: m.type, type_label: { instant: '瞬时', short: '短期', long: '长期' }[m.type] || m.type,
                category: m.category, business_category: m.business_category || 'other',
                business_category_label: bizCatLabels[m.business_category || 'other'] || '其他',
                importance: m.importance || 'normal',
                created_at: m.createdAt, last_accessed: m.lastAccessed || m.createdAt
              });
              existingIds.add(m.content);
            }
          }
        }
      }

      // 附加实体图谱
      const graph = memoryStore.getEntityGraph();
      ctx.entities = Object.entries(graph || {}).slice(0, 20).map(([name, info]) => ({
        name, type: info.type, count: info.count, last_seen: info.lastSeen
      }));
    }
  } catch (e) {}

  try {
    if (notebook) {
      const noteLimit = intent === 'knowledge' ? 20 : 5;
      ctx.notes = notebook.searchNotes(query).slice(0, noteLimit).map(n => ({
        title: n.title, content: (n.content || '').substring(0, 300), category: n.category
      }));
    }
  } catch (e) {}

  return ctx;
}

// === 获取反馈样本（正/负） ===
function getFeedbackExamples(module, action, limit) {
  try {
    return feedbackLogger.queryFeedback({ module: `agent_${module}`, action, limit }) || [];
  } catch { return []; }
}

// === 用 PromptEngine 模板渲染 Agent Prompt ===
function buildAgentPrompt(intent, profile, ctx, positiveExamples, negativeExamples, traceId) {
  const templateMap = {
    priority: 'priority_agent',
    knowledge: 'knowledge_agent',
    memory: 'memory_agent',
    report: 'report_agent',
    chat: 'chat_agent'
  };

  const templateName = templateMap[intent] || 'chat_agent';
  const templatePath = path.join(PROMPT_DIR, `${templateName}.md`);

  // 如果模板文件存在，使用模板引擎渲染
  if (fs.existsSync(templatePath)) {
    try {
      const templateText = fs.readFileSync(templatePath, 'utf8');
      const vars = buildTemplateVars(intent, profile, ctx, positiveExamples, negativeExamples);
      let rendered = promptEngine.render(templateText, vars);
      rendered = rendered.replace(/__TRACE_ID__/g, traceId);
      return rendered;
    } catch (e) {
      console.error('[Agent] Template render error:', e);
      // fallback 到内联 prompt
    }
  }

  // Fallback：内联 prompt
  return buildInlinePrompt(intent, profile, ctx);
}

// === 构建模板变量 ===
function buildTemplateVars(intent, profile, ctx, positiveExamples, negativeExamples) {
  const vars = {
    user_profile: profile.user || {},
    frequent_persons: profile.frequent_persons || [],
    active_projects: profile.active_projects || [],
    priority_signals: profile.preferences?.priority_signals || [],
    low_priority_signals: profile.preferences?.low_priority_signals || [],
    current_time: new Date().toLocaleString('zh-CN'),
    positive_examples: positiveExamples.map(p => ({
      input_text: p.context?.source_input || '',
      user_final: typeof p.user_final === 'string' ? p.user_final : JSON.stringify(p.user_final),
      note: p.reason || ''
    })),
    negative_examples: negativeExamples.map(n => ({
      input_text: n.context?.source_input || '',
      ai_output: typeof n.ai_output === 'string' ? n.ai_output : JSON.stringify(n.ai_output),
      reject_reason: n.reason || ''
    }))
  };

  // v3.1: 向量检索增强上下文
  if (ctx.vector_context) {
    vars.vector_context = ctx.vector_context;
  }

  // 根据意图注入特定变量
  switch (intent) {
    case 'priority':
      vars.tasks = (ctx.tasks?.pending || []).map((t, i) => ({
        id: t.id || i + 1, title: t.title, priority: t.priority,
        due: t.due || '无', linked_persons: (t.linked_persons || []).join(', '),
        duration: t.duration || 60
      }));
      vars.tasks_count = (ctx.tasks?.pending || []).length;
      vars.user_profile.work_patterns = profile.work_patterns || {};
      vars.memories = ctx.memories || [];
      break;
    case 'knowledge':
      vars.notes = (ctx.notes || []).map((n, i) => ({
        index: i, category: n.category, title: n.title, content: n.content
      }));
      vars.memories = ctx.memories || [];
      vars.known_entities = ctx.entities || [];
      break;
    case 'memory':
      vars.memories = (ctx.memories || []).map((m, i) => ({
        index: i, type: m.type, type_label: m.type_label, category: m.category,
        content: m.content, created_at: m.created_at, last_accessed: m.last_accessed,
        importance: m.importance
      }));
      vars.entities = ctx.entities || [];
      break;
    case 'report':
      vars.report_type = '日报';
      vars.completed_tasks = ctx.tasks?.completed || [];
      vars.completed_count = (ctx.tasks?.completed || []).length;
      vars.pending_tasks = ctx.tasks?.pending || [];
      vars.pending_count = (ctx.tasks?.pending || []).length;
      vars.new_memories = ctx.memories || [];
      vars.new_memories_count = (ctx.memories || []).length;
      vars.feedback_entries = [];
      vars.weekly_completed = 0;
      vars.pomodoro_count = 0;
      vars.ai_calls = 0;
      break;
    case 'chat':
      vars.memories = (ctx.memories || []).slice(0, 5);
      vars.pending_tasks = (ctx.tasks?.pending || []).slice(0, 10).map(t => ({
        title: t.title, priority: t.priority, due_date: t.due || '无'
      }));
      vars.pending_count = (ctx.tasks?.pending || []).length;
      vars.notes = (ctx.notes || []).slice(0, 5);
      break;
  }

  return vars;
}

// === Fallback 内联 Prompt ===
function buildInlinePrompt(intent, profile, ctx) {
  const name = profile.user?.name || '用户';
  switch (intent) {
    case 'priority': {
      const tasks = ctx.tasks?.pending || [];
      return `你是${name}的优先级规划Agent。\n时间：${new Date().toLocaleString('zh-CN')}\n# 待排程(${tasks.length}条)\n${tasks.slice(0,20).map((t,i) => `[${i+1}] ${t.title}|${t.priority}|截止:${t.due||'无'}`).join('\n')||'暂无'}\n输出JSON：{today_top5:[{task_id:"...",scheduled_at:"09:30-10:30",reason:"..."}],highlight:"...",deferred:[],tips:["..."]}`;
    }
    case 'knowledge': {
      return `你是${name}的知识梳理Agent。\n# 近期笔记\n${(ctx.notes||[]).map((n,i)=>`[${i+1}][${n.category}]${n.title}:${n.content}`).join('\n')||'暂无'}\n输出JSON：{clusters:[{theme:"...",note_indices:[],summary:"..."}],duplicates:[],insights:["..."],actions:[]}`;
    }
    case 'memory': {
      return `你是${name}的记忆整理Agent。\n# 相关记忆\n${(ctx.memories||[]).map((m,i)=>`[${i+1}][${m.type}]${m.content}`).join('\n')||'暂无'}\n输出JSON：{promote:[{memory_index:0,from:"short",to:"long",reason:"..."}],demote:[],expire:[],merge:[],insights:["..."]}`;
    }
    case 'report': {
      const c = ctx.tasks?.completed||[], p = ctx.tasks?.pending||[];
      return `你是${name}的日报Agent。\n已完成(${c.length}): ${c.slice(0,10).map(t=>t.title).join('、')||'无'}\n待办(${p.length}): ${p.slice(0,10).map(t=>t.title+'('+t.priority+')').join('、')||'无'}\n输出JSON：{title:"📅 日报",completed_section:{items:[...]},pending_section:{items:[...]},insights:{items:[...]},tomorrow_plan:{items:[...]},summary:"..."}`;
    }
    default: {
      let extra = '';
      if (ctx.memories?.length) extra += `\n# 相关记忆\n${ctx.memories.map(m => `- [${m.type}] ${m.content}`).join('\n')}`;
      if (ctx.tasks?.pending?.length) extra += `\n# 待办(${ctx.tasks.pending.length}条)\n${ctx.tasks.pending.slice(0,10).map(t => `- ${t.title}(${t.priority})`).join('\n')}`;
      return `你是「忆境 Memora」AI助手，服务${name}。简洁实用、可操作、中文回答。\n\n## 行为准则\n1. 用自然语言回复，支持简单 markdown 格式（如加粗、列表）\n2. 不要输出 JSON 格式\n3. 优先引用上述记忆/任务中的信息\n4. 主动发现问题并提建议\n5. 如果不确定，说明情况\n${extra}`;
    }
  }
}

// ========== 知识跟随模块 ==========

// 知识项数据存储
const KNOWLEDGE_DIR = path.join(app.getPath('userData'), 'knowledge');
if (!fs.existsSync(KNOWLEDGE_DIR)) {
  fs.mkdirSync(KNOWLEDGE_DIR, { recursive: true });
}

const KNOWLEDGE_ITEMS_FILE = path.join(KNOWLEDGE_DIR, 'knowledge-items.json');
const KNOWLEDGE_RECOMMENDATIONS_FILE = path.join(KNOWLEDGE_DIR, 'recommendations.json');

function loadKnowledgeItems() {
  try {
    if (fs.existsSync(KNOWLEDGE_ITEMS_FILE)) {
      return JSON.parse(fs.readFileSync(KNOWLEDGE_ITEMS_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('[Knowledge] Load items error:', e);
  }
  return [];
}

function saveKnowledgeItems(items) {
  try {
    fs.writeFileSync(KNOWLEDGE_ITEMS_FILE, JSON.stringify(items, null, 2));
  } catch (e) {
    console.error('[Knowledge] Save items error:', e);
  }
}

function loadKnowledgeRecommendations() {
  try {
    if (fs.existsSync(KNOWLEDGE_RECOMMENDATIONS_FILE)) {
      return JSON.parse(fs.readFileSync(KNOWLEDGE_RECOMMENDATIONS_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('[Knowledge] Load recommendations error:', e);
  }
  return [];
}

function saveKnowledgeRecommendations(recs) {
  try {
    fs.writeFileSync(KNOWLEDGE_RECOMMENDATIONS_FILE, JSON.stringify(recs, null, 2));
  } catch (e) {
    console.error('[Knowledge] Save recommendations error:', e);
  }
}

// 设备指纹
let cachedDeviceFingerprint = null;
function getDeviceFingerprint() {
  if (cachedDeviceFingerprint) return cachedDeviceFingerprint;

  let mac = 'unknown';
  let ip = 'unknown';

  try {
    const os = require('os');
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.mac && iface.mac !== '00:00:00:00:00:00' && !iface.internal) {
          mac = iface.mac;
          break;
        }
      }
      if (mac !== 'unknown') break;
    }
    // 获取本机IP
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          ip = iface.address;
          break;
        }
      }
      if (ip !== 'unknown') break;
    }
  } catch (e) {
    console.error('[Knowledge] Device fingerprint error:', e);
  }

  const hash = crypto.createHash('sha256').update(`${mac}_${ip}`).digest('hex').substring(0, 16);
  cachedDeviceFingerprint = `mac_${hash.substring(0, 8)}_ip_${hash.substring(8, 16)}`;
  return cachedDeviceFingerprint;
}

// 构建剪贴板分析的 system prompt（注入动态数据 + 反馈样本）
function buildClipboardAnalysisPrompt(traceId) {
  const templatePath = path.join(PROMPT_DIR, 'task_recognition_v2.0.md');
  if (!fs.existsSync(templatePath)) {
    return getCurrentAIPrompt(); // 回退
  }
  
  let template = fs.readFileSync(templatePath, 'utf8');
  const profile = loadProfile();
  
  // 获取最近的正负样本
  const positiveExamples = (feedbackLogger ? feedbackLogger.queryFeedback({ module: 'clipboard_analysis', action: 'accept', limit: 3 }) : [])
    .map(p => ({
      input_text: p.context?.source_input || '',
      user_final: typeof p.user_final === 'string' ? p.user_final : JSON.stringify(p.user_final),
      note: p.reason || ''
    }));
  const negativeExamples = (feedbackLogger ? feedbackLogger.queryFeedback({ module: 'clipboard_analysis', action: 'reject', limit: 3 }) : [])
    .map(n => ({
      input_text: n.context?.source_input || '',
      ai_output: typeof n.ai_output === 'string' ? n.ai_output : JSON.stringify(n.ai_output),
      reject_reason: n.reason || ''
    }));
  
  // 获取自定义分类
  const customCategories = notebook ? notebook.getCustomCategories() : {};
  
  const vars = {
    'user_profile.name': profile.user?.name || '用户',
    'user_profile.english_name': profile.user?.english_name || '',
    'user_profile.role': profile.user?.role || '',
    'user_profile.industries': profile.user?.industries || [],
    current_time: (() => {
      const now = new Date();
      const dow = ['日','一','二','三','四','五','六'][now.getDay()];
      const h = now.getHours();
      const period = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 18 ? '下午' : '晚上';
      return `${now.toLocaleString('zh-CN')} 周${dow} ${period}`;
    })(),
    source_meta: { app: 'clipboard', type: '其他' },
    frequent_persons: profile.frequent_persons || [],
    active_projects: profile.active_projects || [],
    priority_signals: profile.preferences?.priority_signals || [],
    low_priority_signals: profile.preferences?.low_priority_signals || [],
    positive_examples: positiveExamples,
    negative_examples: negativeExamples,
    custom_categories: customCategories,
    input_text: '' // 由 user message 提供
  };
  
  let rendered = promptEngine.render(template, vars);
  // 注入 trace_id
  rendered = rendered.replace(/__TRACE_ID__/g, traceId);
  
  return rendered;
}

// ===== v3.1: 拆分 Prompt 构建函数 =====

function _getCurrentTimeStr() {
  const now = new Date();
  const dow = ['日','一','二','三','四','五','六'][now.getDay()];
  const h = now.getHours();
  const period = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 18 ? '下午' : '晚上';
  return `${now.toLocaleString('zh-CN')} 周${dow} ${period}`;
}

function _getProfileVars() {
  const profile = loadProfile();
  return {
    profile,
    frequent_persons: profile.frequent_persons || [],
    active_projects: profile.active_projects || [],
    priority_signals: profile.preferences?.priority_signals || [],
    low_priority_signals: profile.preferences?.low_priority_signals || [],
    custom_categories: notebook ? notebook.getCustomCategories() : {},
    frequent_persons_names: (profile.frequent_persons || []).map(p => p.name).join(', '),
  };
}

function _getFeedbackExamples(module, limit = 3) {
  if (!feedbackLogger) return { positive: [], negative: [] };
  return {
    positive: feedbackLogger.queryFeedback({ module, action: 'accept', limit })
      .map(p => ({
        input_text: p.context?.source_input || '',
        user_final: typeof p.user_final === 'string' ? p.user_final : JSON.stringify(p.user_final),
        note: p.reason || ''
      })),
    negative: feedbackLogger.queryFeedback({ module, action: 'reject', limit })
      .map(n => ({
        input_text: n.context?.source_input || '',
        ai_output: typeof n.ai_output === 'string' ? n.ai_output : JSON.stringify(n.ai_output),
        reject_reason: n.reason || ''
      })),
  };
}

// Level 1: 轻量意图分类
function buildClassifyPrompt(traceId) {
  const templatePath = path.join(PROMPT_DIR, 'clipboard_classify.md');
  if (!fs.existsSync(templatePath)) return null;
  const template = fs.readFileSync(templatePath, 'utf8');
  const { profile, frequent_persons_names } = _getProfileVars();
  const vars = {
    'user_profile.name': profile.user?.name || '用户',
    'user_profile.english_name': profile.user?.english_name || '',
    current_time: _getCurrentTimeStr(),
    frequent_persons_names: frequent_persons_names || '（无）',
    input_text: '',
  };
  let rendered = promptEngine.render(template, vars);
  return rendered.replace(/__TRACE_ID__/g, traceId);
}

// Level 2a: 任务创建
function buildTaskCreatePrompt(traceId) {
  const templatePath = path.join(PROMPT_DIR, 'clipboard_task_create.md');
  if (!fs.existsSync(templatePath)) return null;
  const template = fs.readFileSync(templatePath, 'utf8');
  const { profile, frequent_persons, active_projects, priority_signals, low_priority_signals, custom_categories } = _getProfileVars();
  const examples = _getFeedbackExamples('clipboard_analysis', 3);
  const vars = {
    'user_profile.name': profile.user?.name || '用户',
    'user_profile.english_name': profile.user?.english_name || '',
    'user_profile.role': profile.user?.role || '',
    current_time: _getCurrentTimeStr(),
    frequent_persons,
    active_projects,
    priority_signals,
    low_priority_signals,
    custom_categories,
    positive_examples: examples.positive,
    negative_examples: examples.negative,
    input_text: '',
  };
  let rendered = promptEngine.render(template, vars);
  return rendered.replace(/__TRACE_ID__/g, traceId);
}

// Level 2b: 信息提取 + 记忆提炼（合并 memory_extraction_v2.0 功能）
function buildInfoExtractPrompt(traceId) {
  const templatePath = path.join(PROMPT_DIR, 'clipboard_info_extract.md');
  if (!fs.existsSync(templatePath)) return null;
  const template = fs.readFileSync(templatePath, 'utf8');
  const { profile, frequent_persons, active_projects, custom_categories } = _getProfileVars();
  const examples = _getFeedbackExamples('clipboard_analysis', 3);

  // 加载已知实体库（从 entity-graph.json）
  let known_entities = [];
  try {
    if (memoryStore) {
      const graph = memoryStore.getEntityGraph();
      known_entities = Object.entries(graph || {})
        .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
        .slice(0, 30)
        .map(([name, info]) => ({ id: name, name, type: info.type || 'unknown' }));
    }
  } catch (_) {}

  const vars = {
    'user_profile.name': profile.user?.name || '用户',
    'user_profile.english_name': profile.user?.english_name || '',
    'user_profile.role': profile.user?.role || '',
    current_time: _getCurrentTimeStr(),
    frequent_persons,
    active_projects,
    known_entities,
    custom_categories,
    positive_examples: examples.positive,
    negative_examples: examples.negative,
    input_text: '',
  };
  let rendered = promptEngine.render(template, vars);
  return rendered.replace(/__TRACE_ID__/g, traceId);
}

// Level 2c: 推荐分类
function buildRecommendPrompt(traceId) {
  const templatePath = path.join(PROMPT_DIR, 'clipboard_recommend.md');
  if (!fs.existsSync(templatePath)) return null;
  const template = fs.readFileSync(templatePath, 'utf8');
  const vars = { input_text: '' };
  let rendered = promptEngine.render(template, vars);
  return rendered.replace(/__TRACE_ID__/g, traceId);
}

/**
 * v3.1: 拆分式剪贴板分析
 * Level 1 分类 → Level 2 并行提取 → 合并结果
 * 降级：Level 1 失败或低置信度时回退到单体 Prompt
 */
async function analyzeClipboardSplit(text, traceId, userPrompt, isBufferMerged, preResult) {
  // Level 1: 轻量意图分类
  const classifyPrompt = buildClassifyPrompt(traceId);
  if (!classifyPrompt) {
    _sendLog('[AI] ⚠️ classify prompt 不存在，降级为单体 Prompt');
    return null; // 降级信号
  }

  const classifyStartTime = Date.now();
  let classification;
  try {
    const { response } = await callAI({
      module: 'clipboard_classify',
      category: 'highvol',
      messages: [
        { role: 'system', content: classifyPrompt },
        { role: 'user', content: text }
      ],
      fetchOptions: { temperature: 0.1, max_tokens: 200 },
      traceId,
      structured: true,
    });

    if (!response.ok) {
      _sendLog('[AI] ⚠️ Level 1 分类失败，降级为单体 Prompt');
      return null;
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content || '';
    incrementAICallCount();

    // 解析 JSON
    let jsonStr = content;
    const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) jsonStr = jsonMatch[1].trim();
    classification = JSON.parse(jsonStr);

    const classifyDuration = Date.now() - classifyStartTime;
    _sendLog(`[AI] 🏷️ L1 分类: intent=${classification.intent} confidence=${classification.confidence} (${classifyDuration}ms)`);

    // 审计日志
    if (auditLogger) {
      auditLogger.log({
        module: 'clipboard_classify',
        action: 'classify',
        input: { text_preview: text.substring(0, 100), text_length: text.length },
        output: classification,
        latencyMs: classifyDuration,
        traceId,
      });
    }
  } catch (e) {
    _sendLog(`[AI] ⚠️ Level 1 解析失败: ${e.message}，降级为单体 Prompt`);
    return null;
  }

  // 🔒 严格采纳门控：模型明确 admit=false（零碎片段/UI文案/半截话/无上下文）→ 直接丢弃
  if (classification.admit === false) {
    const why = classification.reject_reason || classification.quick_reason || '未通过严格采纳门控';
    _sendLog('[AI] 🚫 L1 严格门控拒绝：' + why + '，不入记事本');
    return {
      skipped: true,
      reason: 'strict_gate:' + why,
      classification,
      is_task: false,
      is_valid_info: false,
      needs_recommendation: false,
    };
  }

  // 高置信度闲聊 → 直接丢弃，不调后续 AI
  if (classification.intent === 'chat' && classification.confidence > 0.85) {
    _sendLog('[AI] 🚫 L1 判定为闲聊 (confidence>' + classification.confidence + ')，跳过后续分析');
    return {
      skipped: true,
      reason: 'chat',
      classification,
      is_task: false,
      is_valid_info: false,
      needs_recommendation: false,
    };
  }

  // 判断需要哪些 Level 2
  const needTask = classification.is_task;
  const needInfo = classification.is_valid_info;
  const needRecommend = classification.needs_recommendation;

  // 如果全为 false 且置信度不高 → 降级
  if (!needTask && !needInfo && !needRecommend) {
    if (classification.confidence < 0.85) {
      _sendLog('[AI] ⚠️ L1 全 false 且低置信度，降级为单体 Prompt');
      return null;
    }
    // 高置信度全 false → 当作闲聊
    return {
      skipped: true,
      reason: 'all_false_high_confidence',
      classification,
      is_task: false,
      is_valid_info: false,
      needs_recommendation: false,
    };
  }

  // Level 2: 并行调用
  _sendLog(`[AI] 🔀 L2 路由: task=${needTask} info=${needInfo} recommend=${needRecommend}`);
  const level2Promises = [];
  let taskL2Promise = null; // 单独持有任务提取 Promise，用于尽早弹待办弹窗

  if (needTask) {
    const taskPrompt = buildTaskCreatePrompt(traceId);
    if (taskPrompt) {
      taskL2Promise =
        callAI({
          module: 'clipboard_task_create',
          category: 'highvol',
          messages: [
            { role: 'system', content: taskPrompt },
            { role: 'user', content: userPrompt }
          ],
          fetchOptions: { temperature: 0.1 },
          traceId,
          structured: true,
        }).then(({ response }) => response.ok ? response.json() : null).then(data => {
          if (!data) return null;
          const content = data.choices?.[0]?.message?.content || '';
          let jsonStr = content;
          const m = content.match(/```(?:json)?\s*([\s\S]*?)```/);
          if (m) jsonStr = m[1].trim();
          try { return { type: 'task', data: JSON.parse(jsonStr) }; }
          catch { return { type: 'task', data: null, error: 'parse_failed' }; }
        }).catch(e => ({ type: 'task', data: null, error: e.message }));
      level2Promises.push(taskL2Promise);
      incrementAICallCount();
    }
  }

  if (needInfo) {
    const infoPrompt = buildInfoExtractPrompt(traceId);
    if (infoPrompt) {
      level2Promises.push(
        callAI({
          module: 'clipboard_info_extract',
          category: 'highvol',
          messages: [
            { role: 'system', content: infoPrompt },
            { role: 'user', content: text }
          ],
          fetchOptions: { temperature: 0.1 },
          traceId,
          structured: true,
        }).then(({ response }) => response.ok ? response.json() : null).then(data => {
          if (!data) return null;
          const content = data.choices?.[0]?.message?.content || '';
          let jsonStr = content;
          const m = content.match(/```(?:json)?\s*([\s\S]*?)```/);
          if (m) jsonStr = m[1].trim();
          try { return { type: 'info', data: JSON.parse(jsonStr) }; }
          catch { return { type: 'info', data: null, error: 'parse_failed' }; }
        }).catch(e => ({ type: 'info', data: null, error: e.message }))
      );
      incrementAICallCount();
    }
  }

  if (needRecommend) {
    const recommendPrompt = buildRecommendPrompt(traceId);
    if (recommendPrompt) {
      level2Promises.push(
        callAI({
          module: 'clipboard_recommend',
          category: 'highvol',
          messages: [
            { role: 'system', content: recommendPrompt },
            { role: 'user', content: text }
          ],
          fetchOptions: { temperature: 0.1, max_tokens: 200 },
          traceId,
          structured: true,
        }).then(({ response }) => response.ok ? response.json() : null).then(data => {
          if (!data) return null;
          const content = data.choices?.[0]?.message?.content || '';
          let jsonStr = content;
          const m = content.match(/```(?:json)?\s*([\s\S]*?)```/);
          if (m) jsonStr = m[1].trim();
          try { return { type: 'recommend', data: JSON.parse(jsonStr) }; }
          catch { return { type: 'recommend', data: null, error: 'parse_failed' }; }
        }).catch(e => ({ type: 'recommend', data: null, error: e.message }))
      );
      incrementAICallCount();
    }
  }

  // 高/中置信待办：任务字段一旦解析出来就立刻通知前端弹窗，
  // 不必等待 info 记忆提取 / recommend 等更慢的 L2 调用（笔记仍在下方照常保存）。
  let taskPopupEmitted = false;
  if (taskL2Promise) {
    taskL2Promise.then(r => {
      try {
        const d = r && r.data;
        if (!d || !mainWindow || mainWindow.isDestroyed()) return;
        const conf = classification.confidence || 0;
        if (conf < FILTER_CONFIG.lowConfidenceThreshold) return;
        let dueDateISO = d.time?.normalized ? new Date(d.time.normalized).toISOString() : null;
        if (dueDateISO && d.time?.raw) dueDateISO = validateTimeSemantic(d.time.raw, dueDateISO);
        const baseTask = {
          title: d.title,
          description: d.description,
          dueDate: dueDateISO,
          priority: d.priority || 'medium',
          estimatedDuration: 60,
          tags: d.tags || [],
          confidence: conf,
          reason: d.reason || classification.quick_reason || '',
        };
        if (conf >= FILTER_CONFIG.confidenceThreshold) {
          taskPopupEmitted = true;
          _sendLog(`[AI] ⚡ 待办提前弹窗(不等L2其余): title="${d.title}" confidence=${conf}`);
          mainWindow.webContents.send('clipboard-task-detected', { rawText: text, task: baseTask, knowledgeIntent: null });
        } else {
          taskPopupEmitted = true;
          _sendLog(`[AI] 🟡 候选待办提前提示: title="${d.title}" confidence=${conf}`);
          mainWindow.webContents.send('clipboard-candidate-detected', { rawText: text, task: baseTask, knowledgeIntent: null });
        }
      } catch (e) {
        console.warn('[AI] early task popup failed:', e.message);
      }
    }).catch(() => {});
  }

  // 等待所有 Level 2 完成
  const level2Results = await Promise.all(level2Promises);

  // 合并结果为与原单体 Prompt 兼容的格式（含记忆提取字段）
  const merged = {
    trace_id: traceId,
    is_task: false,
    is_valid_info: false,
    needs_recommendation: false,
    confidence: classification.confidence,
    title: null,
    description: null,
    time: { raw: null, normalized: null, is_all_day: false },
    priority: null,
    task_type: 'manual',
    recurrence: null,
    tags: [],
    linked_persons: [],
    linked_projects: [],
    recommendation_intent: null,
    recommendation_query: null,
    category: null,
    smart_level: null,
    smart_missing: [],
    smart_optimized: false,
    // 记事本准入门控（由 L2b 提供；null 表示该路径未评估，交给代码硬门兜底）
    note_eligible: null,
    note_content: null,
    note_reject_reason: null,
    // 记忆提取字段（由 L2b 合并提供，覆盖 memory_extraction_v2.0 功能）
    memory_type: null,
    memory_category: null,
    summary: null,
    persons: [],
    topics: [],
    key_points: [],
    sentiment: 'neutral',
    importance: 'medium',
    entities: [],
    linked_known_persons: [],
    linked_known_projects: [],
    ttl_hint: null,
    reason: classification.quick_reason || '',
    reasoning_steps: [`L1: intent=${classification.intent} (${classification.confidence})`],
    _split_mode: true,
  };

  let allFailed = true;
  for (const result of level2Results) {
    if (!result || !result.data) continue;
    allFailed = false;

    if (result.type === 'task' && result.data) {
      merged.is_task = true;
      merged.title = result.data.title || merged.title;
      merged.description = result.data.description || merged.description;
      merged.time = result.data.time || merged.time;
      merged.priority = result.data.priority || 'medium';
      merged.task_type = result.data.task_type || 'manual';
      merged.recurrence = result.data.recurrence || null;
      merged.tags = result.data.tags || merged.tags;
      merged.linked_persons = result.data.linked_persons || merged.linked_persons;
      merged.linked_projects = result.data.linked_projects || merged.linked_projects;
      merged.category = result.data.category || merged.category;
      merged.smart_level = result.data.smart_level || merged.smart_level;
      merged.smart_missing = result.data.smart_missing || merged.smart_missing;
      merged.smart_optimized = result.data.smart_optimized || merged.smart_optimized;
      merged.reasoning_steps.push('L2a: task extracted');
    }

    if (result.type === 'info' && result.data) {
      merged.is_valid_info = true;
      if (!merged.title) merged.title = result.data.title;
      if (!merged.description) merged.description = result.data.description;
      merged.tags = [...new Set([...merged.tags, ...(result.data.tags || [])])];
      merged.linked_persons = [...new Set([...merged.linked_persons, ...(result.data.linked_persons || [])])];
      merged.linked_projects = [...new Set([...merged.linked_projects, ...(result.data.linked_projects || [])])];
      if (!merged.category) merged.category = result.data.category;
      if (!merged.smart_level) merged.smart_level = result.data.smart_level;
      if (!merged.smart_missing?.length) merged.smart_missing = result.data.smart_missing || [];
      merged.smart_optimized = merged.smart_optimized || result.data.smart_optimized;
      // 记事本准入（≥200字 + SMART 完整性）与 AI 改写正文
      if (typeof result.data.note_eligible === 'boolean') merged.note_eligible = result.data.note_eligible;
      if (typeof result.data.note_content === 'string' && result.data.note_content.trim()) {
        merged.note_content = result.data.note_content;
      }
      if (result.data.note_reject_reason) merged.note_reject_reason = result.data.note_reject_reason;
      // 记忆提取字段（L2b 合并了 memory_extraction_v2.0 功能）
      merged.memory_type = result.data.memory_type || null;
      merged.memory_category = result.data.memory_category || null;
      merged.summary = result.data.summary || null;
      merged.persons = [...new Set([...merged.persons, ...(result.data.persons || [])])];
      merged.topics = [...new Set([...merged.topics, ...(result.data.topics || [])])];
      merged.key_points = [...new Set([...merged.key_points, ...(result.data.key_points || [])])];
      merged.sentiment = result.data.sentiment || 'neutral';
      merged.importance = result.data.importance || 'medium';
      merged.entities = [...merged.entities, ...(result.data.entities || [])];
      merged.linked_known_persons = [...new Set([...merged.linked_known_persons, ...(result.data.linked_known_persons || [])])];
      merged.linked_known_projects = [...new Set([...merged.linked_known_projects, ...(result.data.linked_known_projects || [])])];
      merged.ttl_hint = result.data.ttl_hint || null;
      merged.reasoning_steps.push('L2b: info + memory extracted');
    }

    if (result.type === 'recommend' && result.data) {
      merged.needs_recommendation = true;
      merged.recommendation_intent = result.data.recommendation_intent || null;
      merged.recommendation_query = result.data.recommendation_query || null;
      merged.reasoning_steps.push('L2c: recommend classified');
    }
  }

  // 如果所有 L2 都失败 → 降级
  if (allFailed) {
    _sendLog('[AI] ⚠️ 所有 L2 调用失败，降级为单体 Prompt');
    return null;
  }

  // 如果 task 或 info 任一成功，标记 is_valid_info
  if (merged.is_task && !merged.is_valid_info) {
    merged.is_valid_info = true; // task 同时也是有效信息
  }

  // 带回“待办弹窗是否已提前发送”，供调用方保存尾去重（避免二次弹窗）
  merged.taskPopupEmitted = taskPopupEmitted;

  _sendLog(`[AI] ✅ 拆分分析完成: task=${merged.is_task} info=${merged.is_valid_info} recommend=${merged.needs_recommendation}`);
  return merged;
}

function classifyClipboardIntent(text, aiResult) {
  if (!text || text.trim().length === 0) return null;

  const intentPatterns = {
    search_knowledge: [
      /搜索|查找|寻找|什么是|how to|了解|学习|研究|看看.*是什么/i,
      /怎么用|如何使用|怎么操作|教程|指南|入门/i
    ],
    get_document: [
      /API文档|使用手册|开发指南|参考文档|SDK文档/i,
      /在哪找|哪里有|下载地址|仓库地址|官方文档/i
    ],
    query_question: [
      // 故障/报错类
      /为什么|怎么解决|报错|error|异常|failed|问题/i,
      /为什么.*不|怎么.*不行|无法|不能|失败/i,
      // 中文疑问词（核心扩展）
      /是否有|有没有|能不能|会不会|可不可以|是不是/i,
      /能否|可否|是否支持|是否可以|是否能够/i,
      /怎么.*？|如何.*？|什么.*？|哪里.*？/i,
      // 疑问语气词
      /[吗呢吧嘛啊呀]？\s*$/i,
      // 计划/打算类疑问
      /是否有.*计划|是否有.*打算|后续.*是否|将来.*是否/i,
      // 差异/比较类疑问
      /有什么区别|有什么不同|哪个更好|怎么选择/i,
      // 原因/方案类疑问
      /原因是什么|怎么办|如何处理|怎么应对/i
    ],
    doubt: [
      /不确定|好像|似乎|应该.*吧/i,
      /\?{2,}/,
      /还是说|或者说|不太确定|不太清楚/i
    ]
  };

  const scores = {};
  for (const [intent, patterns] of Object.entries(intentPatterns)) {
    scores[intent] = 0;
    for (const pattern of patterns) {
      if (pattern.test(text)) scores[intent] += 1;
    }
  }

  // 通用疑问句检测：文本以问号结尾，给 query_question 额外加分
  const trimmed = text.trim();
  if (/[？?]\s*$/.test(trimmed)) {
    scores.query_question += 0.5;
    // 如果文本超过15字且以问号结尾，大概率是正式问题而非随意闲聊
    if (trimmed.length > 15) {
      scores.query_question += 0.5;
    }
  }

  // 如果 AI 分析结果中有 is_valid_info，增加推荐倾向
  if (aiResult && aiResult.is_valid_info) {
    // 不管是不是任务，有效信息都可能需要知识推荐
    if (!aiResult.is_task) {
      scores.query_question += 1;
    } else {
      // 即使是任务，如果是关于技术/产品的提问，也值得推荐
      scores.query_question += 0.3;
    }
  }
  // 如果 AI 分析的 tags 中包含问题相关标签
  if (aiResult && aiResult.tags) {
    const questionTags = ['问题', '反馈', '技术', '需求', '方案', '设计', '架构', '配置', '部署', '调试', '优化', '安全', '性能', '存储', '计划', '支持'];
    for (const tag of aiResult.tags) {
      if (questionTags.some(qt => tag.includes(qt))) {
        scores.query_question += 0.5;
        break;
      }
    }
  }

  // 意图优先级调整：当 query_question 与其他意图同分时，问题类优先
  // 因为"文档中出现的问题"更可能是提问而非单纯找文档
  const maxScore = Math.max(...Object.values(scores));
  if (maxScore === 0) return null;

  // 如果 query_question 和其他意图同分，优先返回 query_question
  const maxIntents = Object.entries(scores).filter(([_, s]) => s === maxScore);
  if (maxIntents.length > 1 && scores.query_question === maxScore) {
    return 'query_question';
  }
  return maxIntents[0][0];
}

// 知识跟随：基于剪贴板意图异步触发 ADP 推荐搜索
async function triggerKnowledgeRecommendation(text, intent) {
  try {
    // v2.0: 登录状态优先使用服务器配置（除非用户强制使用本地配置）
    let searchAppKey, knowledgeAppKey, generalAppKey, url;
    if (authState.isLoggedIn && remoteConfig?.adp && !authState.forceLocalConfig) {
      searchAppKey = remoteConfig.adp.search_app_key || '';
      knowledgeAppKey = remoteConfig.adp.knowledge_app_key || '';
      generalAppKey = remoteConfig.adp.app_key || '';
      url = remoteConfig.adp.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
    } else {
      searchAppKey = getSetting('adp_search_app_key');
      knowledgeAppKey = getSetting('adp_knowledge_app_key');
      generalAppKey = getSetting('adp_app_key');
      url = getSetting('adp_url') || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
    }
    // 优先级：knowledgeAppKey > searchAppKey > generalAppKey > default（推荐功能用 knowledgeKey）
    let appKeySource = 'default';
    let appKey = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
    if (knowledgeAppKey && knowledgeAppKey.trim()) { appKey = knowledgeAppKey.trim(); appKeySource = 'knowledge'; }
    else if (searchAppKey && searchAppKey.trim()) { appKey = searchAppKey.trim(); appKeySource = 'search'; }
    else if (generalAppKey && generalAppKey.trim()) { appKey = generalAppKey.trim(); appKeySource = 'general'; }

    console.log('[Knowledge] 推荐触发 - AppKey来源:', appKeySource,
      '| knowledge:', (knowledgeAppKey || '').substring(0, 10) + '...',
      '| search:', (searchAppKey || '').substring(0, 10) + '...',
      '| general:', (generalAppKey || '').substring(0, 10) + '...',
      '| 最终使用:', appKey.substring(0, 10) + '...',
      '| isLoggedIn:', authState.isLoggedIn,
      '| forceLocal:', authState.forceLocalConfig);

    const convId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
    const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

    // 根据意图构建不同的搜索 query
    let query = text.substring(0, 200);
    if (intent === 'search_knowledge') {
      query = `请搜索相关知识：${text.substring(0, 100)}`;
    } else if (intent === 'get_document') {
      query = `请提供相关文档链接和摘要：${text.substring(0, 100)}`;
    } else if (intent === 'query_question') {
      query = `请回答以下问题：${text.substring(0, 100)}`;
    } else if (intent === 'doubt') {
      query = `请解释澄清：${text.substring(0, 100)}`;
    }

    const requestBody = {
      RequestId: requestId,
      ConversationId: convId,
      AppKey: appKey.trim(),
      VisitorId: getDeviceFingerprint(),
      Contents: [{ Type: 'text', Text: query }],
      Incremental: true,
      Stream: 'enable',
      StreamingThrottle: 5
    };

    const httpUrl = normalizeADPUrl(url).replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://');

    console.log('[Knowledge] Calling ADP for recommendation, url:', httpUrl, 'appKey source:', appKeySource, 'appKey:', appKey.substring(0, 10) + '...', 'query:', query.substring(0, 60));

    const _recStartTime = Date.now();
    const response = await fetch(httpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      console.error('[Knowledge] Recommendation ADP failed:', response.status, await response.text().catch(() => ''));
      return;
    }

    console.log('[Knowledge] ADP response OK, reading SSE stream...');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let currentEvent = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.substring(6).trim();
          continue;
        }

        if (line.startsWith('data:')) {
          const data = line.substring(5).trim();
          if (data === '[DONE]') break;
          try {
            const parsed = JSON.parse(data);
            const eventName = currentEvent || parsed.event || '';

            // ADP V2 文本提取：兼容两种数据结构
            // 格式1（嵌套）：{ payload: { content: { text: "..." } } }
            // 格式2（扁平）：{ Text: "..." }  ← ADP V2 实际格式
            let deltaText = '';
            if (eventName === 'text.delta') {
              deltaText = parsed.Text || parsed.payload?.content?.[0]?.text || parsed.payload?.content?.text || parsed.content?.text || parsed.payload?.text || '';
            } else if (eventName === 'message.added' || eventName === 'content.added') {
              deltaText = parsed.Content?.[0]?.Text || parsed.Text || parsed.payload?.content?.[0]?.text || parsed.payload?.content?.text || parsed.content?.text || '';
            } else if (eventName === 'message.done') {
              // message.done 可能包含完整消息文本
              const doneText = parsed.Message?.Content?.[0]?.Text || parsed.Text || '';
              if (doneText && !fullText) {
                fullText = doneText;
              }
              break;
            } else if (eventName === 'response.completed') {
              break;
            } else if (eventName === 'error' || parsed.error) {
              console.error('[Knowledge] Recommendation ADP error:', parsed.error || parsed);
              return;
            }
            
            if (deltaText) {
              fullText += deltaText;
            }
          } catch (e) {
            // 非 JSON 数据，跳过
          }
        }

        if (line.trim() === '') {
          currentEvent = '';
        }
      }
    }

    // 保存推荐结果并通知前端
    console.log('[Knowledge] ADP recommendation completed, fullText length:', fullText.length, 'preview:', fullText.substring(0, 100));
    if (fullText) {
      const recs = loadKnowledgeRecommendations();
      const newRec = {
        id: 'kr_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex'),
        device_fingerprint: getDeviceFingerprint(),
        clipboard_hash: crypto.createHash('md5').update(text).digest('hex'),
        clipboard_preview: text.substring(0, 50),
        title: text.substring(0, 50),
        content: fullText,
        source: 'adp_recommend',
        intent: intent,
        is_read: false,
        is_saved: false,
        created_at: new Date().toISOString()
      };
      recs.unshift(newRec);
      if (recs.length > 100) recs.length = 100;
      saveKnowledgeRecommendations(recs);

      // 通知前端有新推荐
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('knowledge:recommendation-new', { recommendation: newRec });
      }
      console.log('[Knowledge] Recommendation saved and pushed to frontend');
    }

    // 审计日志：知识推荐完成
    if (auditLogger) {
      auditLogger.record({
        module: 'knowledge_recommend',
        model: 'adp',
        baseUrl: httpUrl,
        adpAppKey: appKey,
        input: { systemPromptLen: 0, userPromptLen: query.length, userPrompt: query },
        output: { status: 200, contentLen: fullText.length, content: fullText, finishReason: 'completed' },
        tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        latencyMs: Date.now() - _recStartTime,
      });
    }
  } catch (e) {
    console.error('[Knowledge] triggerKnowledgeRecommendation error:', e);
  }
}

// ADP SSE 流式请求管理
let activeADPController = null;

// 打开外部链接
ipcMain.handle('open-external', async (event, url) => {
  const { shell } = require('electron');
  try {
    await shell.openExternal(url);
    return { success: true };
  } catch (e) {
    console.error('[App] openExternal error:', e);
    return { success: false, error: e.message };
  }
});

// 知识跟随：ADP 搜索（SSE 流式）
// v2.3: LLM 模式下改用 LLM 流式替代
ipcMain.handle('knowledge:search-adp', async (event, { query, intent, conversationId }) => {
  // v2.3: LLM 模式下走 LLM 流式
  if (getGlobalAIMode() === 'llm') {
    return await _knowledgeSearchLLM(event, { query, intent, conversationId });
  }

  // v2.0: 登录状态优先使用服务器配置（除非用户强制使用本地配置）
  let searchAppKey, knowledgeAppKey, generalAppKey, url;
  if (authState.isLoggedIn && remoteConfig?.adp && !authState.forceLocalConfig) {
    searchAppKey = remoteConfig.adp.search_app_key || '';
    knowledgeAppKey = remoteConfig.adp.knowledge_app_key || '';
    generalAppKey = remoteConfig.adp.app_key || '';
    url = remoteConfig.adp.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
  } else {
    searchAppKey = getSetting('adp_search_app_key');
    knowledgeAppKey = getSetting('adp_knowledge_app_key');
    generalAppKey = getSetting('adp_app_key');
    url = getSetting('adp_url') || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
  }
  const appKey = (searchAppKey && searchAppKey.trim()) || (knowledgeAppKey && knowledgeAppKey.trim()) || (generalAppKey && generalAppKey.trim()) || DEFAULT_ADP_KNOWLEDGE_APP_KEY;
  const appKeySource = (searchAppKey && searchAppKey.trim()) ? 'search' : (knowledgeAppKey && knowledgeAppKey.trim()) ? 'knowledge' : (generalAppKey && generalAppKey.trim()) ? 'general' : 'default';

  console.log('[Knowledge] 搜索触发 - AppKey来源:', appKeySource,
    '| search:', (searchAppKey || '').substring(0, 10) + '...',
    '| knowledge:', (knowledgeAppKey || '').substring(0, 10) + '...',
    '| general:', (generalAppKey || '').substring(0, 10) + '...',
    '| 最终使用:', appKey.substring(0, 10) + '...',
    '| isLoggedIn:', authState.isLoggedIn,
    '| forceLocal:', authState.forceLocalConfig);

  const convId = conversationId || Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

  const requestBody = {
    RequestId: requestId,
    ConversationId: convId,
    AppKey: appKey.trim(),
    VisitorId: getDeviceFingerprint(),
    Contents: [{ Type: 'text', Text: query }],
    Incremental: true,
    Stream: 'enable',
    StreamingThrottle: 5
  };

  // 创建 AbortController 用于取消请求
  const controller = new AbortController();
  activeADPController = controller;
  const _searchStartTime = Date.now();

  try {
    const https = require('https');
    const httpUrl = normalizeADPUrl(url).replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://');

    const response = await fetch(httpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });

    if (!response.ok) {
      // 审计日志：HTTP 错误
      if (auditLogger) {
        auditLogger.record({
          module: 'knowledge_search',
          model: 'adp',
          baseUrl: httpUrl,
          adpAppKey: appKey,
          input: { systemPromptLen: 0, userPromptLen: query.length, userPrompt: query },
          output: { status: response.status, contentLen: 0, content: '', finishReason: null },
          tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          latencyMs: Date.now() - _searchStartTime,
          error: `HTTP ${response.status}`,
        });
      }
      return { success: false, error: `ADP请求失败: ${response.status}`, conversationId: convId };
    }

    // 异步处理 SSE 流
    (async () => {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let currentEvent = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || ''; // 保留不完整的行

          for (const line of lines) {
            // 解析 SSE event: 行
            if (line.startsWith('event:')) {
              currentEvent = line.substring(6).trim();
              continue;
            }

            // 解析 SSE data: 行
            if (line.startsWith('data:')) {
              const data = line.substring(5).trim();
              if (data === '[DONE]') {
                if (mainWindow && !mainWindow.isDestroyed()) {
                  mainWindow.webContents.send('knowledge:adp-chunk', { text: '', done: true, conversationId: convId });
                }
                currentEvent = '';
                break;
              }

              try {
                const parsed = JSON.parse(data);
                // V2 API: 事件名来自 event: 行 或 data 中的 Type 字段
                const eventName = currentEvent || parsed.Type || parsed.event || '';
                let text = '';

                // V2 text.delta: { Type: "text.delta", MessageId, ContentIndex, Text }
                if (eventName === 'text.delta') {
                  text = parsed.Text || parsed.payload?.content?.text || parsed.content?.text || '';
                }
                // V2 content.added: { Type: "content.added", Content: { Type: "text", Text: "..." } }
                else if (eventName === 'content.added') {
                  text = parsed.Content?.Text || parsed.payload?.content?.text || '';
                }
                // V2 text.replace: { Type: "text.replace", Text: "完整替换文本" }
                else if (eventName === 'text.replace') {
                  const replaceText = parsed.Text || parsed.payload?.content?.text || '';
                  if (replaceText) {
                    fullText = replaceText;
                    if (mainWindow && !mainWindow.isDestroyed()) {
                      mainWindow.webContents.send('knowledge:adp-chunk', { text: '', done: false, replace: true, fullText: fullText, conversationId: convId });
                    }
                  }
                  currentEvent = '';
                  continue;
                }
                // V2 message.done / response.completed: 流结束
                else if (eventName === 'response.completed' || eventName === 'message.done') {
                  if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('knowledge:adp-chunk', { text: '', done: true, conversationId: convId });
                  }
                  currentEvent = '';
                  break;
                }
                // V2 error: { Type: "error", Error: { Code, Message } }
                else if (eventName === 'error' || parsed.Error || parsed.error) {
                  const errMsg = parsed.Error?.Message || parsed.error?.message || (typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.Error || parsed.error));
                  if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('knowledge:adp-chunk', { text: '', done: true, error: errMsg, conversationId: convId });
                  }
                  currentEvent = '';
                  break;
                }

                if (text) {
                  fullText += text;
                  if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('knowledge:adp-chunk', { text, done: false, conversationId: convId });
                  }
                }
              } catch (parseErr) {
                // 非 JSON 数据，忽略
              }
            }

            // 空行重置 event
            if (line.trim() === '') {
              currentEvent = '';
            }
          }
        }

        // 流结束，如果没有发送过 done 信号则发送
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('knowledge:adp-chunk', { text: '', done: true, conversationId: convId });
        }

        // 保存搜索结果到推荐列表
        if (fullText) {
          const recs = loadKnowledgeRecommendations();
          const newRec = {
            id: 'kr_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex'),
            device_fingerprint: getDeviceFingerprint(),
            clipboard_hash: '',
            clipboard_preview: query.substring(0, 50),
            title: query.substring(0, 50),
            content: fullText,
            source: 'adp_search',
            intent: intent || 'search_knowledge',
            is_read: false,
            is_saved: false,
            created_at: new Date().toISOString()
          };
          recs.unshift(newRec);
          if (recs.length > 100) recs.length = 100; // 限制数量
          saveKnowledgeRecommendations(recs);
        }

        // 审计日志：知识搜索完成
        if (auditLogger) {
          auditLogger.record({
            module: 'knowledge_search',
            model: 'adp',
            baseUrl: httpUrl,
            adpAppKey: appKey,
            input: { systemPromptLen: 0, userPromptLen: query.length, userPrompt: query },
            output: { status: 200, contentLen: fullText.length, content: fullText, finishReason: 'completed' },
            tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            latencyMs: Date.now() - _searchStartTime,
          });
        }
      } catch (readErr) {
        if (readErr.name !== 'AbortError') {
          console.error('[Knowledge] SSE read error:', readErr);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('knowledge:adp-chunk', { text: '', done: true, error: readErr.message, conversationId: convId });
          }
        }
      }
    })();

    return { success: true, conversationId: convId };
  } catch (error) {
    if (error.name === 'AbortError') {
      return { success: false, error: '请求已取消', conversationId: convId };
    }
    console.error('[Knowledge] ADP fetch error:', error);
    // 审计日志：异常
    if (auditLogger) {
      auditLogger.record({
        module: 'knowledge_search',
        model: 'adp',
        baseUrl: url,
        adpAppKey: appKey,
        input: { systemPromptLen: 0, userPromptLen: query.length, userPrompt: query },
        output: { status: null, contentLen: 0, content: '', finishReason: null },
        tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        latencyMs: Date.now() - _searchStartTime,
        error: error.message,
      });
    }
    return { success: false, error: error.message, conversationId: convId };
  }
});

// LLM 模式下的知识搜索（替代 ADP SSE）
async function _knowledgeSearchLLM(event, { query, intent, conversationId }) {
  try {
    const apiConfig = getHighVolLLMConfig(); // 搜索可能频繁，使用大用量配置
    const systemPrompt = '你是一个知识助手，帮助用户搜索和整理知识。根据用户的查询，提供相关知识和深入分析。';
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: query },
    ];

    const { response } = await auditedDeepSeekCall({
      module: 'knowledge_search_llm',
      apiConfig,
      messages,
      fetchOptions: { temperature: 0.5, stream: true },
    });

    if (!response.ok) {
      return { success: false, error: `LLM 调用失败 (${response.status})` };
    }

    // 流式读取并推送
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') {
          mainWindow.webContents.send('knowledge:adp-chunk', {
            event: 'done', content: fullContent, isFinal: true,
          });
          break;
        }
        try {
          const parsed = JSON.parse(dataStr);
          const delta = parsed.choices?.[0]?.delta?.content || '';
          if (delta) {
            fullContent += delta;
            mainWindow.webContents.send('knowledge:adp-chunk', {
              event: 'text.delta', content: delta, isFinal: false,
            });
          }
        } catch (_) {}
      }
    }

    return { success: true, streaming: true, source: 'llm' };
  } catch (e) {
    console.error('[Knowledge] LLM search error:', e);
    return { success: false, error: e.message };
  }
}

// 停止 ADP 流式输出
ipcMain.handle('knowledge:stop-adp', async () => {
  if (activeADPController) {
    activeADPController.abort();
    activeADPController = null;
  }
  return { success: true };
});

// 知识跟随：本地搜索
ipcMain.handle('knowledge:search-local', async (event, { query, limit }) => {
  const results = [];

  // 搜索记忆
  if (memoryStore) {
    const memories = memoryStore.searchRelated(query, 20);
    memories.forEach(m => {
      const score = calculateLocalRelevance(query, m.content);
      results.push({
        type: 'memory',
        id: m.id,
        title: m.content.substring(0, 50),
        content: m.content,
        category: m.category,
        memoryType: m.type,
        createdAt: m.createdAt,
        score,
        source: 'local_memory'
      });
    });
  }

  // 搜索笔记
  if (notebook) {
    const notes = notebook.searchNotes(query);
    notes.forEach(n => {
      const score = calculateLocalRelevance(query, n.content || n.title || '');
      results.push({
        type: 'notebook',
        id: n.id,
        title: n.title || n.content.substring(0, 30),
        content: n.content,
        category: n.category,
        createdAt: n.createdAt,
        score,
        source: 'local_notebook'
      });
    });
  }

  return { results: results.sort((a, b) => b.score - a.score).slice(0, limit || 3) };
});

function calculateLocalRelevance(query, content) {
  if (!query || !content) return 0;
  const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 1);
  if (keywords.length === 0) return 0;
  const lower = content.toLowerCase();
  let score = 0;
  keywords.forEach(kw => {
    if (lower.includes(kw)) score += 1;
    const regex = new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const matches = lower.match(regex);
    if (matches) score += matches.length * 0.3;
  });
  return Math.min(score / keywords.length, 1.0);
}

// 知识跟随：保存知识项
ipcMain.handle('knowledge:save-item', async (event, item) => {
  const items = loadKnowledgeItems();

  if (item.id) {
    // 更新已有项的保存状态
    const idx = items.findIndex(i => i.id === item.id);
    if (idx !== -1) {
      items[idx].is_saved = true;
      items[idx].updated_at = new Date().toISOString();
      saveKnowledgeItems(items);
      return { success: true, item: items[idx] };
    }

    // 可能是推荐项的 ID
    const recs = loadKnowledgeRecommendations();
    const recIdx = recs.findIndex(r => r.id === item.id);
    if (recIdx !== -1) {
      recs[recIdx].is_saved = true;
      saveKnowledgeRecommendations(recs);
    }
  }

  // 创建新知识项
  const newItem = {
    id: 'ki_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex'),
    title: item.title || '知识项',
    content: item.content || '',
    source: item.source || 'manual',
    source_id: item.source_id || null,
    query: item.query || '',
    intent: item.intent || null,
    device_fingerprint: getDeviceFingerprint(),
    tags: item.tags || [],
    is_saved: true,
    adp_conversation_id: item.adpConversationId || null,
    relevance_score: item.relevanceScore || 0,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  items.unshift(newItem);
  if (items.length > 500) items.length = 500;
  saveKnowledgeItems(items);

  return { success: true, item: newItem };
});

// 知识跟随：删除知识项
ipcMain.handle('knowledge:delete-item', async (event, { id }) => {
  let items = loadKnowledgeItems();
  items = items.filter(i => i.id !== id);
  saveKnowledgeItems(items);

  // 同时从推荐列表删除
  let recs = loadKnowledgeRecommendations();
  recs = recs.filter(r => r.id !== id);
  saveKnowledgeRecommendations(recs);

  return { success: true };
});

// 知识跟随：获取推荐列表
ipcMain.handle('knowledge:get-recommendations', async (event, { deviceFingerprint }) => {
  const recs = loadKnowledgeRecommendations();
  const fingerprint = deviceFingerprint || getDeviceFingerprint();
  const filtered = recs.filter(r => !deviceFingerprint || r.device_fingerprint === fingerprint);
  return { recommendations: filtered.slice(0, 20) };
});

// 知识跟随：获取搜索历史
ipcMain.handle('knowledge:get-history', async (event, { limit, offset }) => {
  const items = loadKnowledgeItems();
  return {
    items: items.slice(offset || 0, (offset || 0) + (limit || 20)),
    total: items.length
  };
});

// 知识跟随：AI 提炼搜索关键词（语义→关键词，用于本地搜索和公开API搜索）
ipcMain.handle('knowledge:extract-keywords', async (event, { query }) => {
  if (!query || query.trim().length === 0) return { keywords: query };

  try {
    // v2.0: 登录状态优先使用服务器配置（与 getAPIConfig() 逻辑一致）
    let apiKey, baseUrl, model;
    if (authState.isLoggedIn && remoteConfig?.api && !authState.forceLocalConfig) {
      apiKey = remoteConfig.api.api_key;
      baseUrl = remoteConfig.api.base_url;
      model = remoteConfig.api.model;
    } else {
      apiKey = getSetting('api_key') || DEFAULT_API_KEY;
      baseUrl = getSetting('api_base_url') || DEFAULT_BASE_URL;
      model = getSetting('api_model') || DEFAULT_MODEL;
    }

    const { response } = await callAI({
      module: 'search_keyword',
      category: 'highvol',
      messages: [
        { role: 'system', content: '你是一个关键词提取专家。从用户的语义化搜索语句中提取出唯一的核心关键词。只输出1个核心关键词，不超过7个字，不要有其他内容。去除虚词、语气词和修饰语，保留最能代表搜索意图的核心词。例如："如何优化数据库查询性能" → "数据库"，"最近在研究的前端框架有什么推荐" → "前端框架"，"React中useState的使用方法" → "useState"，"机器学习中的梯度下降算法" → "梯度下降"' },
        { role: 'user', content: query }
      ],
      fetchOptions: { max_tokens: 100, temperature: 0.1 },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      console.warn('[Knowledge] Keyword extraction API failed:', response.status);
      return { keywords: query };
    }

    const data = await response.json();
    const keywords = data.choices?.[0]?.message?.content?.trim() || query;
    console.log('[Knowledge] Extracted keywords:', query, '→', keywords);
    return { keywords };
  } catch (error) {
    console.warn('[Knowledge] Keyword extraction failed:', error.message);
    return { keywords: query };
  }
});

// 知识跟随：剪贴板意图分类
ipcMain.handle('knowledge:classify-intent', async (event, { text }) => {
  const intent = classifyClipboardIntent(text);
  return { intent };
});

// 知识跟随：获取设备指纹
ipcMain.handle('knowledge:get-device-fingerprint', async () => {
  return { fingerprint: getDeviceFingerprint() };
});

// === Phase 3: 用户画像更新建议 ===
ipcMain.handle('profile:suggestions', async () => {
  try {
    const profile = loadProfile();
    const suggestions = [];

    // 从记忆和任务中提取可能遗漏的人物
    if (memoryStore) {
      const graph = memoryStore.getEntityGraph();
      const knownPersons = (profile.frequent_persons || []).map(p => p.name);
      for (const [name, info] of Object.entries(graph || {})) {
        if (info.type === 'person' && !knownPersons.includes(name) && info.count >= 3) {
          suggestions.push({ type: 'add_person', name, count: info.count, reason: `实体图中出现${info.count}次，建议添加为高频人物` });
        }
      }
    }

    // 从任务中提取可能遗漏的项目
    if (db?.data?.tasks) {
      const tasks = db.data.tasks;
      const projectKeywords = {};
      tasks.forEach(t => {
        if (t.tags) t.tags.forEach(tag => {
          if (['工作', '客户', '技术', '生活'].includes(tag)) return;
          projectKeywords[tag] = (projectKeywords[tag] || 0) + 1;
        });
      });
      const knownProjects = (profile.active_projects || []).map(p => p.name);
      for (const [keyword, count] of Object.entries(projectKeywords)) {
        if (count >= 3 && !knownProjects.some(p => keyword.includes(p) || p.includes(keyword))) {
          suggestions.push({ type: 'add_project', name: keyword, count, reason: `任务标签中出现${count}次，可能是活跃项目` });
        }
      }
    }

    // 检查优先级触发词覆盖度
    const recentFeedback = feedbackLogger.queryFeedback({ action: 'reject', limit: 10 });
    const commonRejectReasons = {};
    recentFeedback.forEach(f => {
      if (f.reason) { const r = f.reason.substring(0, 20); commonRejectReasons[r] = (commonRejectReasons[r] || 0) + 1; }
    });
    for (const [reason, count] of Object.entries(commonRejectReasons)) {
      if (count >= 3) {
        suggestions.push({ type: 'add_priority_signal', reason, count, suggestion: `多次出现拒绝原因"${reason}"，建议调整优先级触发词` });
      }
    }

    return { suggestions, generatedAt: new Date().toISOString() };
  } catch (error) { return { suggestions: [], error: error.message }; }
});

// === AI 批量导入画像 ===
ipcMain.handle('profile:import-ai', async (event, text) => {
  try {
    if (!canMakeAICall()) return { success: false, error: '每日调用次数已达上限' };

    const profile = loadProfile();
    const systemPrompt = `你是忆境 Memora 的画像解析 AI。从用户文本中提取结构化信息，输出严格JSON：
{
  "persons": [{"name":"姓名","relation":"关系","company":"公司","responsibilities":"职责"}],
  "projects": [{"name":"项目名","alias":["别名"],"status":"active/paused/completed","description":"描述"}],
  "industries": ["行业"],
  "regions": ["区域"]
}
规则：提取所有人物并推断关系(领导/同事/下属/客户/合作伙伴)；项目状态根据描述推断；只输出JSON，不输出markdown。内容尽量精简，name和description要简短。`;

    const { response } = await callAI({
      module: 'profile_import',
      category: 'lowvol',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text }
      ],
      fetchOptions: { temperature: 0.1, max_tokens: 8192 },
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      return { success: false, error: `AI 请求失败: ${response.status} ${errBody.substring(0, 200)}` };
    }

    const data = await response.json();
    let content = data.choices?.[0]?.message?.content || '';
    
    // 检查是否因 max_tokens 被截断
    const finishReason = data.choices?.[0]?.finish_reason;
    if (finishReason === 'length') {
      return { success: false, error: 'AI 输出被截断（内容太长），请缩短输入文本后重试' };
    }
    
    content = content.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      // 尝试提取 JSON 对象（处理前后有多余文字的情况）
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          parsed = JSON.parse(jsonMatch[0]);
        } catch (e2) {
          return { success: false, error: `AI 返回 JSON 解析失败，原始内容前200字符: ${content.substring(0, 200)}` };
        }
      } else {
        return { success: false, error: `AI 未返回有效 JSON，原始内容前200字符: ${content.substring(0, 200)}` };
      }
    }

    // 合并到现有画像（不覆盖，只追加新项）
    const existingPersons = profile.frequent_persons || [];
    const existingProjects = profile.active_projects || [];
    const existingIndustries = profile.user?.industries || [];

    const newPersons = (parsed.persons || []).filter(np =>
      !existingPersons.some(ep => ep.name === np.name)
    ).map(np => ({
      name: np.name,
      relation: np.relation || '',
      company: np.company || '',
      responsibilities: np.responsibilities || '',
      freq: 1
    }));

    const newProjects = (parsed.projects || []).filter(np =>
      !existingProjects.some(ep => ep.name === np.name)
    ).map(np => ({
      name: np.name,
      alias: np.alias || [],
      status: np.status || 'active',
      description: np.description || ''
    }));

    const newIndustries = (parsed.industries || []).filter(ni =>
      !existingIndustries.includes(ni)
    );

    return {
      success: true,
      preview: {
        persons: newPersons,
        projects: newProjects,
        industries: newIndustries,
        regions: parsed.regions || []
      },
      stats: {
        personsAdded: newPersons.length,
        projectsAdded: newProjects.length,
        industriesAdded: newIndustries.length,
        personsSkipped: (parsed.persons || []).length - newPersons.length,
        projectsSkipped: (parsed.projects || []).length - newProjects.length
      }
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// 确认导入画像预览数据
ipcMain.handle('profile:import-confirm', async (event, previewData) => {
  try {
    const profilePath = path.join(app.getPath('userData'), 'profile.json');
    let profile = getDefaultProfile();
    try {
      if (fs.existsSync(profilePath)) profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
    } catch (e) {}

    // 追加人物
    if (previewData.persons?.length) {
      profile.frequent_persons = [...(profile.frequent_persons || []), ...previewData.persons];
    }
    // 追加项目
    if (previewData.projects?.length) {
      profile.active_projects = [...(profile.active_projects || []), ...previewData.projects];
    }
    // 追加行业
    if (previewData.industries?.length) {
      profile.user = profile.user || {};
      const existing = profile.user.industries || [];
      profile.user.industries = [...new Set([...existing, ...previewData.industries])];
    }

    profile.updatedAt = new Date().toISOString();
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), 'utf8');
    return { success: true, profile };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// === Phase 3: 每周定时优化（cron 替代方案：启动时检查） ===
let lastOptimizerRun = null;
function checkWeeklyOptimizer() {
  const now = new Date();
  // 每周日 03:00 执行（或启动时如果上次运行超过7天）
  if (lastOptimizerRun && (now - new Date(lastOptimizerRun)) < 7 * 24 * 60 * 60 * 1000) return;
  if (now.getDay() !== 0 && now.getHours() !== 3) {
    // 不是周日3点，但如果是首次运行或超7天，也执行
    if (lastOptimizerRun) return;
  }
  console.log('[Optimizer] Weekly check triggered');
  lastOptimizerRun = now.toISOString();

  // 异步运行，不阻塞
  const apiKey = getAPIConfig().apiKey;
  if (!apiKey) return;
  const { spawn } = require('child_process');
  // 使用 ELECTRON_RUN_AS_NODE=1 让 Electron 以 Node.js 模式运行，避免启动新窗口
  const nodeBin = process.execPath;
  const scriptPath = getScriptPath('scripts/prompt_optimizer.js');
  const proc = spawn(nodeBin, [
    scriptPath,
    '--module', 'task_recognition', '--bad-cases', '30'
  ], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1',
      DEEPSEEK_API_KEY: apiKey,
      MEMORA_DATA_DIR: path.join(app.getPath('userData'), 'feedback'),
      MEMORA_PROMPT_DIR: PROMPT_DIR },
    stdio: 'ignore', detached: true
  });
  proc.unref();
}

// ===== 本地文件索引服务 =====
const LOCAL_INDEX_PATH = path.join(app.getPath('userData'), 'local-file-index.json');
const CUSTOM_DIRS_PATH = path.join(app.getPath('userData'), 'custom-dirs.json');
// 安全获取系统路径，不支持的名称返回 null
function getSafeSystemPath(name) {
  try { return app.getPath(name); } catch { return null; }
}

// macOS/Linux 影片目录：home 下的 Movies 或 Videos
function getMoviesPath() {
  const p = getSafeSystemPath('movies');
  if (p) return p;
  const home = getSafeSystemPath('home');
  if (!home) return null;
  // macOS: Movies, Linux: Videos
  for (const dir of ['Movies', 'Videos']) {
    const candidate = path.join(home, dir);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const DIRECTORY_MAP = {
  desktop: { label: '🖥 桌面', path: () => getSafeSystemPath('desktop') },
  downloads: { label: '📥 下载', path: () => getSafeSystemPath('downloads') },
  documents: { label: '📝 文档', path: () => getSafeSystemPath('documents') },
  pictures: { label: '🖼 图片', path: () => getSafeSystemPath('pictures') },
  movies: { label: '🎬 影片', path: () => getMoviesPath() },
  home: { label: '🏠 主目录', path: () => getSafeSystemPath('home') },
};

/** 加载自定义目录列表 */
function loadCustomDirs() {
  try {
    if (fs.existsSync(CUSTOM_DIRS_PATH)) {
      return JSON.parse(fs.readFileSync(CUSTOM_DIRS_PATH, 'utf-8'));
    }
  } catch (e) {
    console.error('[LocalFiles] Failed to load custom dirs:', e);
  }
  return [];
}

/** 保存自定义目录列表 */
function saveCustomDirs(dirs) {
  try {
    fs.writeFileSync(CUSTOM_DIRS_PATH, JSON.stringify(dirs, null, 2), 'utf-8');
  } catch (e) {
    console.error('[LocalFiles] Failed to save custom dirs:', e);
  }
}

const FILE_TYPE_MAP = {
  document: { label: '文档', icon: '📄', exts: ['pdf','doc','docx','txt','rtf','odt','pages','md'] },
  spreadsheet: { label: '表格', icon: '📊', exts: ['xls','xlsx','csv','numbers'] },
  presentation: { label: '演示', icon: '📑', exts: ['ppt','pptx','key'] },
  image: { label: '图片', icon: '🖼', exts: ['jpg','jpeg','png','gif','webp','svg','heic','bmp','tiff'] },
  video: { label: '影片', icon: '🎬', exts: ['mp4','mov','avi','mkv','wmv','flv'] },
  code: { label: '代码', icon: '💻', exts: ['js','ts','py','java','go','html','css','json','xml','yaml','yml','sh','rb','c','cpp','h','rs','swift','kt'] },
  archive: { label: '压缩包', icon: '📦', exts: ['zip','rar','7z','tar','gz','bz2','dmg'] },
  audio: { label: '音频', icon: '🎵', exts: ['mp3','wav','aac','flac','m4a','ogg'] },
};

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', '__pycache__', '.Trash', '.cache',
  'Library', '.npm', '.cache', '.vscode', '.idea', 'dist', 'build',
  '.next', '.nuxt', 'coverage', '.DS_Store', 'target', 'vendor',
  'Applications', '.local', '.docker', '.cursor', '.cursor-tutor',
  '.gradle', '.m2', '.cargo', '.rustup', '.pub-cache', '.yarn',
  'VirtualBox VMs', 'Android', '.android', '.nuget', '.dotnet',
  '.tooling', 'go', '.conda', '.pyenv', '.jenv', '.sdkman',
  '.cache', '.iterm2', '.putty', '.ssh', '.gnupg', '.config'
]);

// home 目录下只扫描这些子目录（避免扫描整个 home 导致超时和重复索引）
const HOME_SCAN_SUBDIRS = new Set([
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music',
  'Videos' // Linux 下影片目录
]);

let localFileIndex = null; // 内存缓存

function getFileType(ext) {
  ext = ext.toLowerCase().replace(/^\./, '');
  for (const [type, config] of Object.entries(FILE_TYPE_MAP)) {
    if (config.exts.includes(ext)) return type;
  }
  return 'other';
}

function loadLocalFileIndex() {
  if (localFileIndex) return localFileIndex;
  try {
    if (fs.existsSync(LOCAL_INDEX_PATH)) {
      localFileIndex = JSON.parse(fs.readFileSync(LOCAL_INDEX_PATH, 'utf-8'));
      return localFileIndex;
    }
  } catch (e) {
    console.error('[LocalFiles] Failed to load index:', e);
  }
  localFileIndex = { version: 1, lastUpdated: null, directories: {}, files: [] };
  return localFileIndex;
}

function saveLocalFileIndex() {
  try {
    fs.writeFileSync(LOCAL_INDEX_PATH, JSON.stringify(localFileIndex, null, 2), 'utf-8');
  } catch (e) {
    console.error('[LocalFiles] Failed to save index:', e);
  }
}

function scanDirectory(dirPath, maxDepth = 3, currentDepth = 0, maxFiles = 5000, isHome = false) {
  const files = [];
  if (currentDepth > maxDepth) return files;

  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.name.startsWith('.') || IGNORE_DIRS.has(entry.name) || entry.name.startsWith('~$')) continue;

      // home 目录根层只扫描指定子目录，跳过其他目录避免扫描量爆炸
      if (isHome && currentDepth === 0 && entry.isDirectory() && !HOME_SCAN_SUBDIRS.has(entry.name)) {
        continue;
      }

      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        files.push(...scanDirectory(fullPath, maxDepth, currentDepth + 1, maxFiles - files.length, isHome));
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size === 0) continue;
          const ext = path.extname(entry.name).replace(/^\./, '');
          files.push({
            path: fullPath,
            name: entry.name,
            ext: ext,
            size: stat.size,
            createdAt: stat.birthtime ? stat.birthtime.toISOString() : stat.mtime.toISOString(),
            modifiedAt: stat.mtime.toISOString(),
            type: getFileType(ext)
          });
        } catch (e) { /* skip inaccessible files */ }
      }
    }
  } catch (e) { /* skip inaccessible dirs */ }
  return files;
}

ipcMain.handle('local-files:index', async (event, { directories, forceRebuild }) => {
  try {
    const index = loadLocalFileIndex();
    const dirsToScan = directories || Object.keys(DIRECTORY_MAP);
    let newFiles = [];
    let scannedCount = 0;

    // 先扫描非 home 目录，再扫描 home（home 可能包含重复）
    const sortedDirs = dirsToScan.filter(d => d !== 'home').concat(dirsToScan.filter(d => d === 'home'));

    for (const dirKey of sortedDirs) {
      const dirConfig = DIRECTORY_MAP[dirKey];
      if (!dirConfig) {
        // 自定义目录：key 格式为 custom:<absPath>
        if (dirKey.startsWith('custom:')) {
          const dirPath = dirKey.slice(7);
          if (!dirPath || !fs.existsSync(dirPath)) continue;

          const dirMeta = index.directories[dirKey];
          if (!forceRebuild && dirMeta && dirMeta.lastScanned) continue;

          const files = scanDirectory(dirPath, 3, 0, 5000, false);
          files.forEach(f => f.directory = dirKey);
          newFiles = newFiles.concat(files);
          scannedCount += files.length;

          index.files = index.files.filter(f => f.directory !== dirKey);
          index.directories[dirKey] = {
            lastScanned: new Date().toISOString(),
            fileCount: files.length
          };
        }
        continue;
      }
      const dirPath = dirConfig.path();
      if (!dirPath || !fs.existsSync(dirPath)) continue;

      const dirMeta = index.directories[dirKey];
      // 增量索引：如果目录已索引且不强制重建，跳过
      if (!forceRebuild && dirMeta && dirMeta.lastScanned) {
        continue;
      }

      // home 目录标记 isHome，限制扫描范围
      const isHome = dirKey === 'home';
      const files = scanDirectory(dirPath, isHome ? 2 : 3, 0, 5000, isHome);
      // 给文件标记归属目录
      files.forEach(f => f.directory = dirKey);
      newFiles = newFiles.concat(files);
      scannedCount += files.length;

      // 从总索引中移除该目录旧文件，加入新文件
      index.files = index.files.filter(f => f.directory !== dirKey);
      index.directories[dirKey] = {
        lastScanned: new Date().toISOString(),
        fileCount: files.length
      };
    }

    // 去重：home 目录可能与其他目录重复，保留非 home 的记录
    const pathSet = new Set();
    const dedupedFiles = [];
    // 先放非 home 的文件
    for (const f of index.files) {
      if (f.directory !== 'home') {
        pathSet.add(f.path);
        dedupedFiles.push(f);
      }
    }
    // 再放 home 的文件（跳过已存在的路径）
    for (const f of index.files) {
      if (f.directory === 'home' && !pathSet.has(f.path)) {
        pathSet.add(f.path);
        dedupedFiles.push(f);
      }
    }
    index.files = dedupedFiles.concat(newFiles.filter(f => !pathSet.has(f.path)));
    index.lastUpdated = new Date().toISOString();
    saveLocalFileIndex();

    return {
      success: true,
      totalFiles: index.files.length,
      newScanned: scannedCount,
      directories: index.directories
    };
  } catch (e) {
    console.error('[LocalFiles] Index failed:', e);
    return { success: false, error: e.message || String(e) };
  }
});

ipcMain.handle('local-files:search', async (event, { keyword, directory, timeRange, fileType, page, pageSize }) => {
  const index = loadLocalFileIndex();
  let results = [...index.files];

  // 目录筛选
  if (directory && directory !== 'all') {
    results = results.filter(f => f.directory === directory);
  }

  // 文件类型筛选
  if (fileType && fileType !== 'all') {
    results = results.filter(f => f.type === fileType);
  }

  // 时间筛选
  if (timeRange && timeRange !== 'all') {
    const now = new Date();
    let cutoff;
    switch (timeRange) {
      case 'today':
        cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        break;
      case 'week':
        cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'month':
        cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
    }
    if (cutoff) results = results.filter(f => new Date(f.modifiedAt) >= cutoff);
  }

  // 关键词搜索（文件名匹配）
  if (keyword && keyword.trim()) {
    const kw = keyword.toLowerCase().trim();
    results = results.filter(f =>
      f.name.toLowerCase().includes(kw) ||
      f.path.toLowerCase().includes(kw)
    );
  }

  // 按修改时间倒序
  results.sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));

  // 分页
  const p = page || 1;
  const ps = pageSize || 50;
  const total = results.length;
  const start = (p - 1) * ps;
  const paginated = results.slice(start, start + ps);

  return {
    success: true,
    files: paginated,
    total,
    page: p,
    pageSize: ps,
    hasMore: start + ps < total
  };
});

ipcMain.handle('local-files:index-status', async () => {
  const index = loadLocalFileIndex();
  return {
    success: true,
    totalFiles: index.files.length,
    lastUpdated: index.lastUpdated,
    directories: index.directories
  };
});

ipcMain.handle('local-files:open', async (event, filePath) => {
  try {
    const { shell } = require('electron');
    await shell.openPath(filePath);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('local-files:reveal', async (event, filePath) => {
  try {
    const { shell } = require('electron');
    shell.showItemInFolder(filePath);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// 选择文件夹对话框
ipcMain.handle('local-files:select-directory', async () => {
  try {
    const { dialog } = require('electron');
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: '选择文件夹'
    });
    if (result.canceled || !result.filePaths.length) {
      return { success: false, canceled: true };
    }
    const dirPath = result.filePaths[0];
    const dirName = path.basename(dirPath);
    return { success: true, path: dirPath, name: dirName };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// 获取自定义目录列表
ipcMain.handle('local-files:get-custom-dirs', async () => {
  return { success: true, dirs: loadCustomDirs() };
});

// 添加自定义目录
ipcMain.handle('local-files:add-custom-dir', async (event, { dirPath, dirName }) => {
  const dirs = loadCustomDirs();
  const key = 'custom:' + dirPath;
  // 检查是否已存在
  if (dirs.some(d => d.path === dirPath)) {
    return { success: false, error: '该文件夹已添加' };
  }
  const newDir = { key, path: dirPath, name: dirName || path.basename(dirPath) };
  dirs.push(newDir);
  saveCustomDirs(dirs);
  // 立即索引该目录
  localFileIndex = null; // 清缓存，强制重新加载
  return { success: true, dir: newDir };
});

// 删除自定义目录
ipcMain.handle('local-files:remove-custom-dir', async (event, { dirPath }) => {
  let dirs = loadCustomDirs();
  const key = 'custom:' + dirPath;
  dirs = dirs.filter(d => d.path !== dirPath);
  saveCustomDirs(dirs);
  // 从索引中移除该目录的文件
  const index = loadLocalFileIndex();
  const removedCount = index.files.filter(f => f.directory === key).length;
  index.files = index.files.filter(f => f.directory !== key);
  delete index.directories[key];
  try {
    fs.writeFileSync(LOCAL_INDEX_PATH, JSON.stringify(index, null, 2), 'utf-8');
  } catch (e) { /* ignore */ }
  localFileIndex = null;
  return { success: true, removedCount };
});

// === 数据导出/导入（加密） ===

/**
 * 从密码派生 AES-256 密钥（PBKDF2 + 固定 salt）
 * 使用固定 salt 保证同一密码能解密（牺牲了一定安全性，但对本地数据迁移足够）
 */
function deriveKeyFromPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha512');
}

/**
 * AES-256-GCM 加密
 */
function encryptData(data, password) {
  const salt = crypto.randomBytes(16);
  const key = deriveKeyFromPassword(password, salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // 格式: salt(16) + iv(12) + authTag(16) + encrypted
  return Buffer.concat([salt, iv, authTag, encrypted]);
}

/**
 * AES-256-GCM 解密
 */
function decryptData(encryptedBuffer, password) {
  const salt = encryptedBuffer.subarray(0, 16);
  const iv = encryptedBuffer.subarray(16, 28);
  const authTag = encryptedBuffer.subarray(28, 44);
  const encrypted = encryptedBuffer.subarray(44);
  const key = deriveKeyFromPassword(password, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted) + decipher.final('utf8');
}

/**
 * 收集所有需要导出的数据
 */
function collectExportData() {
  const userDataPath = app.getPath('userData');
  const exportData = {
    _meta: {
      version: '2.4.0',
      exportedAt: new Date().toISOString(),
      app: 'Memora',
      checksum: '' // 后面填充
    }
  };

  // 辅助：安全读取 JSON 文件
  function safeReadJSON(relativePath) {
    const fullPath = path.join(userDataPath, relativePath);
    try {
      if (fs.existsSync(fullPath)) {
        return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      }
    } catch (e) {
      console.warn(`[Export] Failed to read ${relativePath}:`, e.message);
    }
    return null;
  }

  // 辅助：安全读取目录下所有文件
  function safeReadDir(relativeDirPath, extensions) {
    const dirPath = path.join(userDataPath, relativeDirPath);
    const result = {};
    try {
      if (!fs.existsSync(dirPath)) return result;
      const files = fs.readdirSync(dirPath);
      for (const file of files) {
        const fullPath = path.join(dirPath, file);
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          if (extensions && !extensions.some(ext => file.endsWith(ext))) continue;
          result[file] = fs.readFileSync(fullPath, 'utf8');
        }
      }
    } catch (e) {
      console.warn(`[Export] Failed to read dir ${relativeDirPath}:`, e.message);
    }
    return result;
  }

  // 1. 核心数据
  exportData.core = {
    'memora-data.json': safeReadJSON('memora-data.json'),       // 任务+设置+番茄钟
    'settings.json': safeReadJSON('settings.json'),              // API/ADP配置
    'profile.json': safeReadJSON('profile.json'),                // 用户画像
    'local-file-index.json': safeReadJSON('local-file-index.json') // 本地文件索引
  };

  // 2. 记忆系统
  exportData.memory = {
    'memories.json': safeReadJSON('memory/memories.json'),
    'entity-graph.json': safeReadJSON('memory/entity-graph.json')
  };

  // 3. 记事本
  exportData.notebook = {
    'notes.json': safeReadJSON('notebook/notes.json'),
    'categories.json': safeReadJSON('notebook/categories.json')
  };

  // 4. 知识图谱
  exportData.knowledge = {
    'atoms.json': safeReadJSON('knowledge/atoms.json'),
    'clusters.json': safeReadJSON('knowledge/clusters.json'),
    'articles-index.json': safeReadJSON('knowledge/articles/articles.json'),
    'knowledge-items.json': safeReadJSON('knowledge/knowledge-items.json'),
    'recommendations.json': safeReadJSON('knowledge/recommendations.json'),
    'articles': safeReadDir('knowledge/articles', ['.md'])
  };

  // 5. Prompt 模板（可选，用户可能自定义了）
  exportData.prompts = {
    templates: safeReadDir('prompts', ['.md']),
    backups: safeReadDir('prompts/backups', ['.md']),
    candidates: safeReadDir('prompts/candidates', ['.md'])
  };

  // 6. 反馈日志（可选）
  exportData.feedback = {};
  const feedbackDir = path.join(userDataPath, 'feedback');
  if (fs.existsSync(feedbackDir)) {
    try {
      for (const file of fs.readdirSync(feedbackDir)) {
        if (file.endsWith('.jsonl')) {
          exportData.feedback[file] = fs.readFileSync(path.join(feedbackDir, file), 'utf8');
        }
      }
    } catch (e) {}
  }

  // 计算校验和（先临时移除 checksum 字段，计算后再填充，保证导出和导入的校验逻辑一致）
  const metaForChecksum = { ...exportData._meta };
  delete exportData._meta;
  const dataString = JSON.stringify(exportData);
  const checksum = crypto.createHash('sha256').update(dataString).digest('hex');
  exportData._meta = { ...metaForChecksum, checksum };

  return exportData;
}

ipcMain.handle('data:export', async (event, { password }) => {
  try {
    if (!password || password.length < 4) {
      return { success: false, error: '密码至少4位' };
    }

    const exportData = collectExportData();

    // 统计数据量
    const stats = {
      tasks: exportData.core?.['memora-data.json']?.tasks?.length || 0,
      memories: exportData.memory?.['memories.json']?.length || 0,
      notes: exportData.notebook?.['notes.json']?.length || 0,
      atoms: exportData.knowledge?.['atoms.json']?.length || 0,
      clusters: exportData.knowledge?.['clusters.json']?.length || 0,
      articles: Object.keys(exportData.knowledge?.articles || {}).length,
      persons: exportData.core?.['profile.json']?.frequent_persons?.length || 0,
      projects: exportData.core?.['profile.json']?.active_projects?.length || 0
    };

    // 加密
    const jsonString = JSON.stringify(exportData);
    const encrypted = encryptData(jsonString, password);

    // 让用户选择保存路径
    const { dialog } = require('electron');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 Memora 数据',
      defaultPath: `memora-backup-${new Date().toISOString().slice(0,10)}.memora`,
      filters: [{ name: 'Memora 备份文件', extensions: ['memora'] }]
    });

    if (result.canceled) return { success: false, error: '用户取消' };

    fs.writeFileSync(result.filePath, encrypted);
    const fileSizeMB = (encrypted.length / 1024 / 1024).toFixed(2);

    return {
      success: true,
      filePath: result.filePath,
      fileSize: fileSizeMB + ' MB',
      stats
    };
  } catch (error) {
    console.error('[Export] Failed:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('data:import', async (event, { password, filePath }) => {
  try {
    if (!password || password.length < 4) {
      return { success: false, error: '密码至少4位' };
    }

    if (!filePath) {
      // 让用户选择文件
      const { dialog } = require('electron');
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入 Memora 数据',
        filters: [{ name: 'Memora 备份文件', extensions: ['memora'] }],
        properties: ['openFile']
      });
      if (result.canceled) return { success: false, error: '用户取消' };
      filePath = result.filePaths[0];
    }

    // 读取加密文件
    const encrypted = fs.readFileSync(filePath);

    // 解密
    let jsonString;
    try {
      jsonString = decryptData(encrypted, password);
    } catch (e) {
      return { success: false, error: '密码错误或文件已损坏' };
    }

    // 解析
    let importData;
    try {
      importData = JSON.parse(jsonString);
    } catch (e) {
      return { success: false, error: '数据格式异常，文件可能已损坏' };
    }

    // 验证
    if (!importData._meta || importData._meta.app !== 'Memora') {
      return { success: false, error: '不是有效的 Memora 备份文件' };
    }

    // 校验 checksum（与导出时一致：先移除 _meta 再计算）
    const savedChecksum = importData._meta?.checksum;
    const metaBackup = importData._meta;
    delete importData._meta;
    const currentChecksum = crypto.createHash('sha256').update(JSON.stringify(importData)).digest('hex');
    importData._meta = metaBackup;
    if (savedChecksum && savedChecksum !== currentChecksum) {
      return { success: false, error: '数据校验失败，文件可能已被篡改或损坏' };
    }

    // 统计将要导入的数据
    const stats = {
      tasks: importData.core?.['memora-data.json']?.tasks?.length || 0,
      memories: importData.memory?.['memories.json']?.length || 0,
      notes: importData.notebook?.['notes.json']?.length || 0,
      atoms: importData.knowledge?.['atoms.json']?.length || 0,
      clusters: importData.knowledge?.['clusters.json']?.length || 0,
      articles: Object.keys(importData.knowledge?.articles || {}).length,
      persons: importData.core?.['profile.json']?.frequent_persons?.length || 0,
      projects: importData.core?.['profile.json']?.active_projects?.length || 0,
      exportedAt: importData._meta?.exportedAt || '未知'
    };

    return { success: true, importData, stats };
  } catch (error) {
    console.error('[Import] Failed:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('data:import-confirm', async (event, { importData, mergeMode }) => {
  try {
    const userDataPath = app.getPath('userData');

    // 辅助：安全写 JSON
    function safeWriteJSON(relativePath, data) {
      const fullPath = path.join(userDataPath, relativePath);
      const dir = path.dirname(fullPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fullPath, JSON.stringify(data, null, 2), 'utf8');
    }

    // 辅助：安全写文本
    function safeWriteText(relativePath, content) {
      const fullPath = path.join(userDataPath, relativePath);
      const dir = path.dirname(fullPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }

    if (mergeMode === 'replace') {
      // === 全量替换模式 ===

      // 1. 核心数据
      if (importData.core) {
        if (importData.core['memora-data.json']) safeWriteJSON('memora-data.json', importData.core['memora-data.json']);
        if (importData.core['settings.json']) safeWriteJSON('settings.json', importData.core['settings.json']);
        if (importData.core['profile.json']) safeWriteJSON('profile.json', importData.core['profile.json']);
        if (importData.core['local-file-index.json']) safeWriteJSON('local-file-index.json', importData.core['local-file-index.json']);
      }

      // 2. 记忆系统
      if (importData.memory) {
        if (importData.memory['memories.json'] !== null) safeWriteJSON('memory/memories.json', importData.memory['memories.json']);
        if (importData.memory['entity-graph.json'] !== null) safeWriteJSON('memory/entity-graph.json', importData.memory['entity-graph.json']);
      }

      // 3. 记事本
      if (importData.notebook) {
        if (importData.notebook['notes.json'] !== null) safeWriteJSON('notebook/notes.json', importData.notebook['notes.json']);
        if (importData.notebook['categories.json'] !== null) safeWriteJSON('notebook/categories.json', importData.notebook['categories.json']);
      }

      // 4. 知识图谱
      if (importData.knowledge) {
        if (importData.knowledge['atoms.json'] !== null) safeWriteJSON('knowledge/atoms.json', importData.knowledge['atoms.json']);
        if (importData.knowledge['clusters.json'] !== null) safeWriteJSON('knowledge/clusters.json', importData.knowledge['clusters.json']);
        if (importData.knowledge['articles-index.json'] !== null) safeWriteJSON('knowledge/articles/articles.json', importData.knowledge['articles-index.json']);
        if (importData.knowledge['knowledge-items.json'] !== null) safeWriteJSON('knowledge/knowledge-items.json', importData.knowledge['knowledge-items.json']);
        if (importData.knowledge['recommendations.json'] !== null) safeWriteJSON('knowledge/recommendations.json', importData.knowledge['recommendations.json']);
        // 文章 Markdown 文件
        if (importData.knowledge.articles) {
          for (const [filename, content] of Object.entries(importData.knowledge.articles)) {
            if (filename.endsWith('.md')) {
              safeWriteText(`knowledge/articles/${filename}`, content);
            }
          }
        }
      }

      // 5. Prompt 模板
      if (importData.prompts) {
        if (importData.prompts.templates) {
          for (const [filename, content] of Object.entries(importData.prompts.templates)) {
            safeWriteText(`prompts/${filename}`, content);
          }
        }
        if (importData.prompts.backups) {
          for (const [filename, content] of Object.entries(importData.prompts.backups)) {
            safeWriteText(`prompts/backups/${filename}`, content);
          }
        }
        if (importData.prompts.candidates) {
          for (const [filename, content] of Object.entries(importData.prompts.candidates)) {
            safeWriteText(`prompts/candidates/${filename}`, content);
          }
        }
      }

      // 6. 反馈日志
      if (importData.feedback) {
        for (const [filename, content] of Object.entries(importData.feedback)) {
          safeWriteText(`feedback/${filename}`, content);
        }
      }

    } else {
      // === 合并模式（追加，不覆盖已有数据） ===
      const userDataPath2 = app.getPath('userData');

      function readLocalJSON(relPath) {
        try {
          const p = path.join(userDataPath2, relPath);
          if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch (e) {}
        return null;
      }

      // 辅助：确保值为数组
      const ensureArray = (val) => Array.isArray(val) ? val : [];

      // 记忆：追加（按 id 去重）
      if (importData.memory?.['memories.json']) {
        const importArr = ensureArray(importData.memory['memories.json']);
        const existing = ensureArray(readLocalJSON('memory/memories.json'));
        const existingIds = new Set(existing.map(m => m.id));
        const newMemories = importArr.filter(m => !existingIds.has(m.id));
        safeWriteJSON('memory/memories.json', [...existing, ...newMemories]);
      }

      // 实体图谱：合并
      if (importData.memory?.['entity-graph.json']) {
        const existing = readLocalJSON('memory/entity-graph.json') || {};
        const imported = importData.memory['entity-graph.json'];
        const merged = typeof imported === 'object' && !Array.isArray(imported)
          ? { ...imported, ...existing }
          : existing;
        safeWriteJSON('memory/entity-graph.json', merged);
      }

      // 笔记：追加（按 id 去重）
      if (importData.notebook?.['notes.json']) {
        const importArr = ensureArray(importData.notebook['notes.json']);
        const existing = ensureArray(readLocalJSON('notebook/notes.json'));
        const existingIds = new Set(existing.map(n => n.id));
        const newNotes = importArr.filter(n => !existingIds.has(n.id));
        safeWriteJSON('notebook/notes.json', [...existing, ...newNotes]);
      }

      // 笔记分类：合并（categories.json 是对象格式 {key: {label: ...}}）
      if (importData.notebook?.['categories.json']) {
        const imported = importData.notebook['categories.json'];
        const existing = readLocalJSON('notebook/categories.json') || {};
        // 两者都是对象，按键合并（导入的覆盖同名键）
        if (typeof imported === 'object' && !Array.isArray(imported)) {
          safeWriteJSON('notebook/categories.json', { ...existing, ...imported });
        } else if (Array.isArray(imported)) {
          // 兼容旧格式：如果是数组，转为对象后合并
          const importedObj = {};
          imported.forEach(c => {
            if (c && c.key) importedObj[c.key] = { label: c.label || c.key };
          });
          safeWriteJSON('notebook/categories.json', { ...existing, ...importedObj });
        }
      }

      // 知识原子：追加
      if (importData.knowledge?.['atoms.json']) {
        const importArr = ensureArray(importData.knowledge['atoms.json']);
        const existing = ensureArray(readLocalJSON('knowledge/atoms.json'));
        const existingIds = new Set(existing.map(a => a.id));
        const newAtoms = importArr.filter(a => !existingIds.has(a.id));
        safeWriteJSON('knowledge/atoms.json', [...existing, ...newAtoms]);
      }

      // 知识簇：追加
      if (importData.knowledge?.['clusters.json']) {
        const importArr = ensureArray(importData.knowledge['clusters.json']);
        const existing = ensureArray(readLocalJSON('knowledge/clusters.json'));
        const existingIds = new Set(existing.map(c => c.id));
        const newClusters = importArr.filter(c => !existingIds.has(c.id));
        safeWriteJSON('knowledge/clusters.json', [...existing, ...newClusters]);
      }

      // 知识文章索引：追加
      if (importData.knowledge?.['articles-index.json']) {
        const importArr = ensureArray(importData.knowledge['articles-index.json']);
        const existing = ensureArray(readLocalJSON('knowledge/articles/articles.json'));
        const existingIds = new Set(existing.map(a => a.id));
        const newArticles = importArr.filter(a => !existingIds.has(a.id));
        safeWriteJSON('knowledge/articles/articles.json', [...existing, ...newArticles]);
        // 写入文章 MD 文件
        if (importData.knowledge.articles) {
          for (const [filename, content] of Object.entries(importData.knowledge.articles)) {
            const fullPath = path.join(userDataPath2, 'knowledge/articles', filename);
            if (!fs.existsSync(fullPath)) {
              safeWriteText(`knowledge/articles/${filename}`, content);
            }
          }
        }
      }

      // 知识项：追加
      if (importData.knowledge?.['knowledge-items.json']) {
        const importArr = ensureArray(importData.knowledge['knowledge-items.json']);
        const existing = ensureArray(readLocalJSON('knowledge/knowledge-items.json'));
        const existingIds = new Set(existing.map(i => i.id));
        const newItems = importArr.filter(i => !existingIds.has(i.id));
        safeWriteJSON('knowledge/knowledge-items.json', [...existing, ...newItems]);
      }

      // 推荐记录：追加
      if (importData.knowledge?.['recommendations.json']) {
        const importArr = ensureArray(importData.knowledge['recommendations.json']);
        const existing = ensureArray(readLocalJSON('knowledge/recommendations.json'));
        const existingIds = new Set(existing.map(r => r.id));
        const newRecs = importArr.filter(r => !existingIds.has(r.id));
        safeWriteJSON('knowledge/recommendations.json', [...existing, ...newRecs]);
      }

      // 设置：不覆盖（合并模式保留本地设置）
      // 本地文件索引：追加（按路径去重）
      if (importData.core?.['local-file-index.json']) {
        const localIndex = readLocalJSON('local-file-index.json') || {};
        const importIndex = importData.core['local-file-index.json'] || {};
        // 合并，本地优先
        for (const [key, val] of Object.entries(importIndex)) {
          if (!localIndex[key]) localIndex[key] = val;
        }
        safeWriteJSON('local-file-index.json', localIndex);
      }

      // 任务：追加
      if (importData.core?.['memora-data.json']?.tasks) {
        const localData = readLocalJSON('memora-data.json') || { tasks: [], settings: {}, pomodoro: {} };
        const importTasks = ensureArray(importData.core['memora-data.json'].tasks);
        const existingIds = new Set((localData.tasks || []).map(t => t.id));
        const newTasks = importTasks.filter(t => !existingIds.has(t.id));
        localData.tasks = [...(localData.tasks || []), ...newTasks];
        safeWriteJSON('memora-data.json', localData);
      }

      // 画像：合并人物和项目
      if (importData.core?.['profile.json']) {
        const localProfile = readLocalJSON('profile.json') || {};
        const importProfile = importData.core['profile.json'];
        // 追加人物（去重 by name）
        if (importProfile.frequent_persons) {
          const localPersonNames = new Set((localProfile.frequent_persons || []).map(p => p.name));
          const newPersons = importProfile.frequent_persons.filter(p => !localPersonNames.has(p.name));
          localProfile.frequent_persons = [...(localProfile.frequent_persons || []), ...newPersons];
        }
        // 追加项目
        if (importProfile.active_projects) {
          const localProjectNames = new Set((localProfile.active_projects || []).map(p => p.name));
          const newProjects = importProfile.active_projects.filter(p => !localProjectNames.has(p.name));
          localProfile.active_projects = [...(localProfile.active_projects || []), ...newProjects];
        }
        // 合并行业
        if (importProfile.user?.industries) {
          const localIndustries = new Set(localProfile.user?.industries || []);
          importProfile.user.industries.forEach(i => localIndustries.add(i));
          if (!localProfile.user) localProfile.user = {};
          localProfile.user.industries = [...localIndustries];
        }
        safeWriteJSON('profile.json', localProfile);
      }
    }

    // 重新加载内存中的数据
    if (memoryStore) {
      try {
        const { MemoryStore } = require('./src/scripts/memory');
        memoryStore = new MemoryStore();
      } catch (e) {
        console.warn('[Import] Failed to reload MemoryStore:', e.message);
      }
    }
    if (knowledgeStore) {
      try {
        const { KnowledgeStore } = require('./src/scripts/knowledgeStore');
        knowledgeStore = new KnowledgeStore();
      } catch (e) {
        console.warn('[Import] Failed to reload KnowledgeStore:', e.message);
      }
    }
    if (notebook) {
      try {
        const { Notebook } = require('./src/scripts/notebook');
        notebook = new Notebook();
      } catch (e) {
        console.warn('[Import] Failed to reload Notebook:', e.message);
      }
    }
    if (db) {
      try {
        db = new Database(userDataPath);
      } catch (e) {
        console.warn('[Import] Failed to reload Database:', e.message);
      }
    }

    return { success: true, mergeMode };
  } catch (error) {
    console.error('[Import Confirm] Failed:', error);
    return { success: false, error: error.message };
  }
});

// === v2.5 macOS Widget 数据同步 ===
// 将任务和番茄钟状态写入共享目录，供 WidgetKit 读取

const WIDGET_SYNC_INTERVAL = 5 * 60 * 1000; // 5 分钟
let widgetSyncTimer = null;

/** 同步 Widget 数据到共享文件 */
function syncWidgetData() {
  try {
    const userDataPath = app.getPath('userData');
    const tasks = db?.data?.tasks || [];
    
    // 今日待办 Top 3（未完成 + 按优先级排序）
    const today = new Date().toISOString().split('T')[0];
    const pendingTasks = tasks
      .filter(t => !t.completed && (!t.dueDate || t.dueDate <= today || t.dueDate === today))
      .sort((a, b) => {
        const pOrder = { high: 0, medium: 1, low: 2 };
        return (pOrder[a.priority] || 2) - (pOrder[b.priority] || 2);
      })
      .slice(0, 3)
      .map(t => ({
        id: t.id || String(Math.random()),
        title: (t.title || '').substring(0, 40),
        priority: t.priority || 'medium',
        dueDate: t.dueDate || null,
        isCompleted: !!t.completed
      }));
    
    // 番茄钟状态
    const pomodoroStatePath = path.join(userDataPath, 'pomodoro-state.json');
    let pomodoro = null;
    if (fs.existsSync(pomodoroStatePath)) {
      try {
        const pomoData = JSON.parse(fs.readFileSync(pomodoroStatePath, 'utf8'));
        if (pomoData.isRunning) {
          pomodoro = {
            isRunning: true,
            remainingSeconds: Math.max(0, Math.floor(((pomoData.endTime || 0) - Date.now()) / 1000)),
            currentTask: pomoData.taskTitle || null
          };
        }
      } catch (_) {}
    }
    
    const widgetData = {
      tasks: pendingTasks,
      pomodoro,
      lastUpdated: new Date().toISOString()
    };
    
    // 写入 App Group 共享目录
    // macOS: ~/Library/Group Containers/group.com.memora.app/
    const appGroupID = 'group.com.memora.app';
    const groupPath = path.join(process.env.HOME || '/tmp', 'Library', 'Group Containers', appGroupID);
    if (!fs.existsSync(groupPath)) {
      try { fs.mkdirSync(groupPath, { recursive: true }); } catch (_) {}
    }
    
    const widgetDataPath = path.join(groupPath, 'widgetData.json');
    fs.writeFileSync(widgetDataPath, JSON.stringify(widgetData, null, 2));
    
    console.log(`[Widget] Synced: ${pendingTasks.length} tasks, pomodoro=${pomodoro?.isRunning ? 'running' : 'idle'}`);
  } catch (err) {
    console.warn('[Widget] Sync error:', err.message);
  }
}

/** 启动 Widget 定时同步 */
function startWidgetSync() {
  if (widgetSyncTimer) return;
  syncWidgetData(); // 立即同步一次
  widgetSyncTimer = setInterval(syncWidgetData, WIDGET_SYNC_INTERVAL);
  console.log('[Widget] Sync started (interval: 5min)');
}

// 应用就绪后启动 Widget 同步
app.whenReady().then(() => {
  setTimeout(startWidgetSync, 5000);
});