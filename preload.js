const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  estimateDuration: (task) => ipcRenderer.invoke('estimate-duration', task),
  addToCalendar: (task) => ipcRenderer.invoke('add-to-calendar', task),
  removeFromCalendar: (taskTitle) => ipcRenderer.invoke('remove-from-calendar', taskTitle),
  showNotification: (title, body) => ipcRenderer.invoke('show-notification', title, body),
  getWindowFocusState: () => ipcRenderer.invoke('window:get-focus-state'),
  flashWindowAttention: () => ipcRenderer.invoke('window:flash-attention'),
  focusWindow: () => ipcRenderer.invoke('window:focus'),
  getClipboardText: () => ipcRenderer.invoke('get-clipboard-text'),
  writeClipboardText: (text) => ipcRenderer.invoke('write-clipboard-text', text),
  
  // AI统计和配置
  getAIStats: () => ipcRenderer.invoke('get-ai-stats'),
  setAIDailyLimit: (limit) => ipcRenderer.invoke('set-ai-daily-limit', limit),
  getAIPrompt: () => ipcRenderer.invoke('get-ai-prompt'),
  setAIPrompt: (prompt) => ipcRenderer.invoke('set-ai-prompt', prompt),
  resetAIPrompt: () => ipcRenderer.invoke('reset-ai-prompt'),
  
  // API配置
  getAPIConfig: () => ipcRenderer.invoke('get-api-config'),
  setAPIConfig: (config) => ipcRenderer.invoke('set-api-config', config),
  clearAPIKey: () => ipcRenderer.invoke('clear-api-key'),
  resetAPIConfig: () => ipcRenderer.invoke('reset-api-config'),
  testLLMConnection: (params) => ipcRenderer.invoke('test-llm-connection', params),
  
  // 全局 AI 模式控制（v2.3）
  getGlobalAIMode: () => ipcRenderer.invoke('get-global-ai-mode'),
  setGlobalAIMode: (mode) => ipcRenderer.invoke('set-global-ai-mode', mode),
  onGlobalAIModeChanged: (callback) => {
    ipcRenderer.on('global-ai-mode-changed', (event, mode) => callback(mode));
  },

  // Claude Code 模式（v2.7）
  ccInvoke: (data) => ipcRenderer.invoke('cc:invoke', data),
  ccStop: () => ipcRenderer.invoke('cc:stop'),
  ccNewSession: () => ipcRenderer.invoke('cc:new-session'),
  ccTestConnection: (params) => ipcRenderer.invoke('cc:test-connection', params),
  ccGetConfig: () => ipcRenderer.invoke('cc:get-config'),
  ccSetConfig: (config) => ipcRenderer.invoke('cc:set-config', config),
  ccPickDirectory: () => ipcRenderer.invoke('cc:pick-directory'),
  ccCheckEnv: (workdir) => ipcRenderer.invoke('cc:check-env', workdir),
  ccInstallTool: (params) => ipcRenderer.invoke('cc:install-tool', params),
  // DSH 模式（DeepSeek Harness，v4.0）
  dshInvoke: (data) => ipcRenderer.invoke('dsh:invoke', data),
  dshGetStatus: () => ipcRenderer.invoke('dsh:get-status'),
  dshStop: () => ipcRenderer.invoke('dsh:stop'),
  dshNewSession: () => ipcRenderer.invoke('dsh:new-session'),
  dshTestConnection: () => ipcRenderer.invoke('dsh:test-connection'),
  dshGetConfig: () => ipcRenderer.invoke('dsh:get-config'),
  dshSetConfig: (config) => ipcRenderer.invoke('dsh:set-config', config),
  dshPickDirectory: () => ipcRenderer.invoke('dsh:pick-directory'),
  // 小忆速记：知识跟随（豆包 CLI 低推理引擎）
  knowledgeAskDoubao: (payload) => ipcRenderer.invoke('knowledge:ask-doubao', payload || {}),
  onDSHStream: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('dsh:stream', handler);
    // 返回退订函数（skill 编排按会话监听，结束即注销；旧调用方可忽略返回值）
    return () => ipcRenderer.removeListener('dsh:stream', handler);
  },
  removeDSHListeners: () => {
    ipcRenderer.removeAllListeners('dsh:stream');
  },
  // 原生 dsh Web 工作台（<webview> 嵌入）
  dshWeb: {
    start: () => ipcRenderer.invoke('dsh-web:start'),
    stop: () => ipcRenderer.invoke('dsh-web:stop'),
    restart: () => ipcRenderer.invoke('dsh-web:restart'),
    status: () => ipcRenderer.invoke('dsh-web:status'),
    syncTheme: (dark) => ipcRenderer.invoke('dsh:theme-sync', { dark: !!dark }),
    onStatus: (callback) => {
      const handler = (_event, status) => callback(status);
      ipcRenderer.on('dsh-web:status', handler);
      return () => ipcRenderer.removeListener('dsh-web:status', handler);
    },
  },
  // dsh 运行时版本与一键升级
  dshVersionInfo: () => ipcRenderer.invoke('dsh:version-info'),
  dshCheckUpdate: (opts) => ipcRenderer.invoke('dsh:check-update', opts || {}),
  dshUpgrade: (opts) => ipcRenderer.invoke('dsh:upgrade', opts || {}),
  dshRestoreBuiltin: (opts) => ipcRenderer.invoke('dsh:restore-builtin', opts || {}),
  dshSetRegistry: (registry) => ipcRenderer.invoke('dsh:set-registry', registry),
  onDshUpgradeProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('dsh:upgrade-progress', handler);
    return () => ipcRenderer.removeListener('dsh:upgrade-progress', handler);
  },
  // dsh 随包 skills（tidymydesktop / drawnote）
  dshEnsureSkills: () => ipcRenderer.invoke('dsh:ensure-skills'),
  dshSkillStatus: (payload) => ipcRenderer.invoke('dsh:skill-status', payload || {}),
  dshPrepareSkill: (payload) => ipcRenderer.invoke('dsh:prepare-skill', payload || {}),
  dshFindOutput: (payload) => ipcRenderer.invoke('dsh:find-output', payload || {}),
  dshReadImage: (payload) => ipcRenderer.invoke('dsh:read-image', payload || {}),
  dshRevealOutput: (payload) => ipcRenderer.invoke('dsh:reveal-output', payload || {}),
  onDshSkillLog: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('dsh:skill-log', handler);
    return () => ipcRenderer.removeListener('dsh:skill-log', handler);
  },
  // 桌面宠物「小忆」：动作唤起路由（dsh / new-note / voice-note）
  petOnOpen: (callback) => {
    ipcRenderer.on('pet:open', (event, data) => callback(data));
  },
  // 桌面宠物：设置面板（显隐 / 名称 / 大小 / 初始位置 / 定时睡眠）
  petGetConfig: () => ipcRenderer.invoke('pet:get-config'),
  petSetEnabled: (enabled) => ipcRenderer.invoke('pet:set-enabled', !!enabled),
  petSetOption: (key, value) => ipcRenderer.invoke('pet:set-option', { key, value }),
  petGetPosition: () => ipcRenderer.invoke('pet:get-position'),
  petSetInitialPosition: () => ipcRenderer.invoke('pet:set-initial-position'),
  petResetPosition: () => ipcRenderer.invoke('pet:reset-position'),
  petPowerStatus: () => ipcRenderer.invoke('pet:power-status'),
  petPowerSleep: (minutes) => ipcRenderer.invoke('pet:power-sleep', minutes),
  petPowerCancel: () => ipcRenderer.invoke('pet:power-cancel'),
  // 桌宠团（3.8）：每日 8 位技能豆姐 + 点名呼唤
  expertTeamGetState: () => ipcRenderer.invoke('expert-team:get-state'),
  expertTeamRefreshPlan: () => ipcRenderer.invoke('expert-team:refresh-plan'),
  expertTeamSetMode: (mode) => ipcRenderer.invoke('expert-team:set-mode', { mode }),
  expertTeamSummon: (text) => ipcRenderer.invoke('expert-team:summon', { text }),
  expertTeamOnStateChanged: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('expert-team:state-changed', handler);
    return () => ipcRenderer.removeListener('expert-team:state-changed', handler);
  },
  // 桌面宠物：番茄钟运行态上报（渲染层 localStorage 是唯一真实来源，事件驱动）
  petPomodoroState: (state) => ipcRenderer.send('pet:pomodoro-state', state),
  // 桌面宠物：待办新增/完成即时事件（{type:'add'|'done', title?, bubble?}）
  petTaskEvent: (payload) => ipcRenderer.send('pet:task-event', payload),
  // 小忆面板：打开指定 Tab（chat / search / queue），可选 seed 预填
  petPanelOpen: (payload) => ipcRenderer.invoke('pet:panel-open', payload || {}),
  // 小忆能力：待办写作意图判定 / 执行 / 主进程回写通知
  agentTaskIntent: (payload) => ipcRenderer.invoke('agent:task:intent', payload || {}),
  agentTaskPreview: (payload) => ipcRenderer.invoke('agent:task:preview', payload || {}),
  agentTaskRun: (payload) => ipcRenderer.invoke('agent:task:run', payload || {}),
  agentTaskCancel: (payload) => ipcRenderer.invoke('agent:task:cancel', payload || {}),
  agentTaskList: () => ipcRenderer.invoke('agent:task:list'),
  onAgentTaskChanged: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('agent:task:changed', handler);
    return () => ipcRenderer.removeListener('agent:task:changed', handler);
  },
  // 供应商管理（v3.0 多供应商）
  ccGetProviders: () => ipcRenderer.invoke('cc:get-providers'),
  ccTestProvider: (params) => ipcRenderer.invoke('cc:test-provider', params),
  ccParseModels: (params) => ipcRenderer.invoke('cc:parse-models', params),
  // Skill 管理（v2.7 CC 模式）
  skillUpload: (data) => ipcRenderer.invoke('skill:upload', data),
  skillList: () => ipcRenderer.invoke('skill:list'),
  skillListWithStatus: (data) => ipcRenderer.invoke('skill:list-with-status', data),
  skillDelete: (data) => ipcRenderer.invoke('skill:delete', data),
  skillInstallToCC: (data) => ipcRenderer.invoke('skill:install-to-cc', data),
  skillUninstallFromCC: (data) => ipcRenderer.invoke('skill:uninstall-from-cc', data),
  skillImportFromWorkdir: (data) => ipcRenderer.invoke('skill:import-from-workdir', data),
  skillDeleteFromWorkdir: (data) => ipcRenderer.invoke('skill:delete-from-workdir', data),
  // SkillHub 市场（v2.8）
  skillhubCheck: () => ipcRenderer.invoke('skillhub:check'),
  skillhubInstallCli: () => ipcRenderer.invoke('skillhub:install-cli'),
  skillhubSearch: (data) => ipcRenderer.invoke('skillhub:search', data),
  skillhubInstall: (data) => ipcRenderer.invoke('skillhub:install', data),
  skillhubList: (data) => ipcRenderer.invoke('skillhub:list', data),
  skillhubUninstall: (data) => ipcRenderer.invoke('skillhub:uninstall', data),
  // CC 记忆同步
  ccSyncMemory: () => ipcRenderer.invoke('cc:sync-memory'),
  // OpenRouter 集成
  ccOpenRouterGetModels: () => ipcRenderer.invoke('cc:openrouter-get-models'),
  ccOpenRouterTest: (params) => ipcRenderer.invoke('cc:openrouter-test', params),
  ccOpenRouterStopProxy: () => ipcRenderer.invoke('cc:openrouter-stop-proxy'),
  // Agent Plan AFP 用量查询
  arkGetAFPUsage: (providerId) => ipcRenderer.invoke('ark:get-afp-usage', providerId),
  // Skill 详情（完整 SKILL.md）
  skillDetail: (data) => ipcRenderer.invoke('skill:detail', data),
  // MCP 连接器管理
  connectorList: (params) => ipcRenderer.invoke('connector:list', params),
  connectorSave: (data) => ipcRenderer.invoke('connector:save', data),
  connectorDelete: (data) => ipcRenderer.invoke('connector:delete', data),
  connectorToggle: (data) => ipcRenderer.invoke('connector:toggle', data),
  onCCStream: (callback) => {
    ipcRenderer.on('cc:stream', (event, data) => callback(data));
  },
  onContextSources: (callback) => {
    ipcRenderer.on('context:sources', (event, data) => callback(data));
  },
  removeCCListeners: () => {
    ipcRenderer.removeAllListeners('cc:stream');
  },
  // 子任务事件（独立通道，不受 cc:stream 生命周期影响）
  onCCSubTask: (callback) => {
    ipcRenderer.on('cc:subtask', (event, data) => callback(data));
  },
  removeCCSubTaskListeners: () => {
    ipcRenderer.removeAllListeners('cc:subtask');
  },
  // 工具安装进度
  onCCInstallProgress: (callback) => {
    ipcRenderer.on('cc:install-progress', (event, data) => callback(data));
  },
  removeCCInstallProgressListeners: () => {
    ipcRenderer.removeAllListeners('cc:install-progress');
  },
  // CC 权限请求（canUseTool 回调）
  onCCPermissionRequest: (callback) => {
    ipcRenderer.on('cc:permission-request', (event, data) => callback(data));
  },
  removeCCPermissionRequestListeners: () => {
    ipcRenderer.removeAllListeners('cc:permission-request');
  },
  ccPermissionResponse: (requestId, response) => {
    ipcRenderer.send(`cc:permission-response:${requestId}`, response);
  },
  
  // ADP配置
  getADPConfig: () => ipcRenderer.invoke('get-adp-config'),
  setADPConfig: (config) => ipcRenderer.invoke('set-adp-config', config),
  sendADPMessage: (data) => ipcRenderer.invoke('send-adp-message', data),
  stopADPMessage: () => ipcRenderer.invoke('adp:stop-message'),
  newADPChat: () => ipcRenderer.invoke('adp:new-chat'),
  setADPConversationId: (convId) => ipcRenderer.invoke('adp:set-conversation-id', convId),
  clearADPConfig: () => ipcRenderer.invoke('clear-adp-config'),
  // 专家系统
  expertsGetAll: () => ipcRenderer.invoke('experts:get-all'),
  expertsSave: (expert) => ipcRenderer.invoke('experts:save', expert),
  expertsDelete: (expertId) => ipcRenderer.invoke('experts:delete', expertId),
  expertsReorder: (orderedIds) => ipcRenderer.invoke('experts:reorder', orderedIds),
  expertGroupsGetAll: () => ipcRenderer.invoke('expert-groups:get-all'),
  expertGroupsSave: (group) => ipcRenderer.invoke('expert-groups:save', group),
  expertGroupsDelete: (groupId) => ipcRenderer.invoke('expert-groups:delete', groupId),
  expertGroupsReorder: (orderedIds) => ipcRenderer.invoke('expert-groups:reorder', orderedIds),
  // v2.6.1 群聊后台执行
  expertChatStart: (data) => ipcRenderer.invoke('expert-chat:start', data),
  expertChatGetStatus: (data) => ipcRenderer.invoke('expert-chat:get-status', data),
  expertChatCancel: (data) => ipcRenderer.invoke('expert-chat:cancel', data),
  expertChatSaveRecord: (data) => ipcRenderer.invoke('expert-chat:save-record', data),
  expertChatGetRecords: (data) => ipcRenderer.invoke('expert-chat:get-records', data),
  expertChatDeleteRecord: (data) => ipcRenderer.invoke('expert-chat:delete-record', data),
  expertsOptimizeHostPrompt: (data) => ipcRenderer.invoke('experts:optimize-host-prompt', data),
  expertsImportXlsx: () => ipcRenderer.invoke('experts:import-xlsx'),
  expertsExportXlsx: (experts) => ipcRenderer.invoke('experts:export-xlsx', experts),
  onExpertChatEvent: (callback) => {
    ipcRenderer.on('expert-chat:event', (event, data) => callback(data));
  },
  removeExpertChatListeners: () => {
    ipcRenderer.removeAllListeners('expert-chat:event');
  },
  onADPSSEEvent: (callback) => {
    ipcRenderer.on('adp:sse-event', (event, data) => callback(data));
  },
  removeADPListeners: () => {
    ipcRenderer.removeAllListeners('adp:sse-event');
  },
  // 文档上传/解析进度（在 sendADPMessage 返回前由主进程推送）
  onADPUploadProgress: (callback) => {
    ipcRenderer.on('adp:upload-progress', (event, data) => callback(data));
  },
  removeADPUploadListeners: () => {
    ipcRenderer.removeAllListeners('adp:upload-progress');
  },

  // v2.0 认证与远程配置
  // 同步读取功能开关（渲染层守卫需尽早据此安装）
  featureFlags: () => ipcRenderer.sendSync('app:get-feature-flags'),
  authLogin: (account, password, env, rememberMe) => ipcRenderer.invoke('auth:login', { account, password, env, rememberMe }),
  authLogout: () => ipcRenderer.invoke('auth:logout'),
  authGetState: () => ipcRenderer.invoke('auth:get-state'),
  authSendCode: (mobile) => ipcRenderer.invoke('auth:send-code', { mobile }),
  authRegister: (data) => ipcRenderer.invoke('auth:register', data),
  authUpdateProfile: (data) => ipcRenderer.invoke('auth:update-profile', data),
  authGetServerUrls: () => ipcRenderer.invoke('auth:get-server-urls'),
  authSetServerUrls: (urls) => ipcRenderer.invoke('auth:set-server-urls', { urls }),
  authResetServerUrls: (env) => ipcRenderer.invoke('auth:reset-server-urls', { env }),
  // 本地账号（仅在功能开关打开时后端才挂载对应 handler）
  localAuthRegister: (data) => ipcRenderer.invoke('local-auth:register', data),
  localAuthLogin: (data) => ipcRenderer.invoke('local-auth:login', data),
  localAuthResetCode: (data) => ipcRenderer.invoke('local-auth:reset-code', data),
  localAuthResetPassword: (data) => ipcRenderer.invoke('local-auth:reset-password', data),
  localAuthLogout: () => ipcRenderer.invoke('local-auth:logout'),
  configSync: () => ipcRenderer.invoke('config:sync'),
  configSetSource: (forceLocal) => ipcRenderer.invoke('config:set-source', { forceLocal }),
  configGetSource: () => ipcRenderer.invoke('config:get-source'),
  notificationsFetch: () => ipcRenderer.invoke('notifications:fetch'),
  notificationsUnreadCount: () => ipcRenderer.invoke('notifications:unread-count'),
  notificationsMarkRead: (id) => ipcRenderer.invoke('notifications:mark-read', id),
  notificationsMarkAllRead: () => ipcRenderer.invoke('notifications:mark-all-read'),
  updatesCheck: () => ipcRenderer.invoke('updates:check'),
  onAuthChanged: (callback) => {
    ipcRenderer.on('auth:changed', (_, data) => callback(data));
  },
  onConfigUpdated: (callback) => {
    ipcRenderer.on('config:updated', (_, data) => callback(data));
  },
  onNotificationsUpdated: (callback) => {
    ipcRenderer.on('notifications:updated', (_, data) => callback(data));
  },
  onUpdateAvailable: (callback) => {
    ipcRenderer.on('update:available', (_, data) => callback(data));
  },

  // 知识跟随
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  // 系统壳能力：在 Finder 中显示本地文件（不直接打开文件）
  openInFinder: (p) => ipcRenderer.invoke('system:reveal-path', p),
  knowledgeSearchADP: (params) => ipcRenderer.invoke('knowledge:search-adp', params),
  knowledgeStopADP: () => ipcRenderer.invoke('knowledge:stop-adp'),
  knowledgeSearchLocal: (params) => ipcRenderer.invoke('knowledge:search-local', params),
  knowledgeExtractKeywords: (params) => ipcRenderer.invoke('knowledge:extract-keywords', params),
  knowledgeSaveItem: (item) => ipcRenderer.invoke('knowledge:save-item', item),
  knowledgeDeleteItem: (params) => ipcRenderer.invoke('knowledge:delete-item', params),
  knowledgeGetRecommendations: (params) => ipcRenderer.invoke('knowledge:get-recommendations', params),
  knowledgeGetHistory: (params) => ipcRenderer.invoke('knowledge:get-history', params),
  knowledgeClassifyIntent: (params) => ipcRenderer.invoke('knowledge:classify-intent', params),
  knowledgeGetDeviceFingerprint: () => ipcRenderer.invoke('knowledge:get-device-fingerprint'),
  onKnowledgeADPChunk: (callback) => {
    ipcRenderer.on('knowledge:adp-chunk', (event, data) => callback(data));
  },
  onKnowledgeRecommendation: (callback) => {
    ipcRenderer.on('knowledge:recommendation-new', (event, data) => callback(data));
  },
  
  // 知识萃取系统
  knowledgeGetAtoms: (filter) => ipcRenderer.invoke('knowledge:get-atoms', filter),
  knowledgeGetAtomById: (id) => ipcRenderer.invoke('knowledge:get-atom-by-id', id),
  knowledgeAddAtom: (atom) => ipcRenderer.invoke('knowledge:add-atom', atom),
  knowledgeDeleteAtom: (id) => ipcRenderer.invoke('knowledge:delete-atom', id),
  knowledgeUpdateAtom: (id, updates) => ipcRenderer.invoke('knowledge:update-atom', id, updates),
  knowledgeGetClusters: (filter) => ipcRenderer.invoke('knowledge:get-clusters', filter),
  knowledgeGetClusterById: (id) => ipcRenderer.invoke('knowledge:get-cluster-by-id', id),
  knowledgeCreateCluster: (cluster) => ipcRenderer.invoke('knowledge:create-cluster', cluster),
  knowledgeUpdateCluster: (id, updates) => ipcRenderer.invoke('knowledge:update-cluster', id, updates),
  knowledgeDeleteCluster: (id, atomAction) => ipcRenderer.invoke('knowledge:delete-cluster', id, atomAction),
  knowledgeClusterAtom: (atomId, clusterId) => ipcRenderer.invoke('knowledge:cluster-atom', atomId, clusterId),
  knowledgeAutoCluster: () => ipcRenderer.invoke('knowledge:auto-cluster'),
  knowledgeCancelClustering: () => ipcRenderer.invoke('knowledge:cancel-clustering'),
  knowledgeGetArticles: (filter) => ipcRenderer.invoke('knowledge:get-articles', filter),
  knowledgeGetArticle: (id) => ipcRenderer.invoke('knowledge:get-article', id),
  knowledgeGenerateArticle: (clusterId) => ipcRenderer.invoke('knowledge:generate-article', clusterId),
  knowledgeUpdateArticle: (id, updates) => ipcRenderer.invoke('knowledge:update-article', id, updates),
  knowledgeDeleteArticle: (id) => ipcRenderer.invoke('knowledge:delete-article', id),
  knowledgeGetStats: () => ipcRenderer.invoke('knowledge:get-stats'),
  knowledgeGetDomains: () => ipcRenderer.invoke('knowledge:get-domains'),
  knowledgeDistillAll: () => ipcRenderer.invoke('knowledge:distill-all'),
  knowledgeClusteringStats: () => ipcRenderer.invoke('knowledge:clustering-stats'),
  knowledgeExtractAtoms: (noteId) => ipcRenderer.invoke('knowledge:extract-atoms', noteId),
  onKnowledgeAtomsUpdated: (callback) => {
    ipcRenderer.on('knowledge:atoms-updated', (event, data) => callback(data));
  },
  onKnowledgeClustersUpdated: (callback) => {
    ipcRenderer.on('knowledge:clusters-updated', (event, data) => callback(data));
  },
  onKnowledgeClusteringProgress: (callback) => {
    ipcRenderer.on('knowledge:clustering-progress', (event, data) => callback(data));
  },
  removeKnowledgeClusteringProgressListeners: () => {
    ipcRenderer.removeAllListeners('knowledge:clustering-progress');
  },
  onKnowledgeClusteringComplete: (callback) => {
    ipcRenderer.on('knowledge:clustering-complete', (event, data) => callback(data));
  },
  removeKnowledgeClusteringCompleteListeners: () => {
    ipcRenderer.removeAllListeners('knowledge:clustering-complete');
  },
  onKnowledgeArticleGenerated: (callback) => {
    ipcRenderer.on('knowledge:article-generated', (event, data) => callback(data));
  },
  
  // 记忆系统
  getMemories: (options) => ipcRenderer.invoke('get-memories', options),
  addMemory: (memory) => ipcRenderer.invoke('add-memory', memory),
  updateMemory: (id, updates) => ipcRenderer.invoke('update-memory', id, updates),
  deleteMemory: (id) => ipcRenderer.invoke('delete-memory', id),
  clearAllMemories: () => ipcRenderer.invoke('clear-all-memories'),
  getMemoryStats: () => ipcRenderer.invoke('get-memory-stats'),
  getEntityGraph: () => ipcRenderer.invoke('get-entity-graph'),
  searchRelatedMemories: (content) => ipcRenderer.invoke('search-related-memories', content),
  getMemoryPrompt: () => ipcRenderer.invoke('get-memory-prompt'),
  setMemoryPrompt: (prompt) => ipcRenderer.invoke('set-memory-prompt', prompt),
  resetMemoryPrompt: () => ipcRenderer.invoke('reset-memory-prompt'),
  extractMemory: (content) => ipcRenderer.invoke('extract-memory', content),
  aiOrganizeMemory: (content) => ipcRenderer.invoke('memory:ai-organize', content),
  aiBatchOrganizeMemories: () => ipcRenderer.invoke('memory:ai-batch-organize'),
  analyzeTask: (text) => ipcRenderer.invoke('analyze-task', text),
  analyzeClipboard: (text) => ipcRenderer.invoke('analyze-clipboard', text),
  optimizeClipboardPrompt: (feedback) => ipcRenderer.invoke('optimize-clipboard-prompt', feedback),
  // 本地上下文注入
  contextClassifyIntent: (messageText) => ipcRenderer.invoke('context:classify-intent', messageText),
  aiContinueWrite: (context) => ipcRenderer.invoke('ai-continue-writing', context),
  
  // 记事本系统
  notebookAddNote: (note) => ipcRenderer.invoke('notebook-add-note', note),
  notebookSaveAudio: (payload) => ipcRenderer.invoke('notebook:save-audio', payload),
  notebookSearch: (query) => ipcRenderer.invoke('notebook-search', query),
  notebookGetNotes: (category) => ipcRenderer.invoke('notebook-get-notes', category),
  notebookGetImage: (imagePath) => ipcRenderer.invoke('notebook:get-image', imagePath),
  notebookGetNote: (id) => ipcRenderer.invoke('notebook-get-note', id),
  notebookUpdateNote: (id, updates) => ipcRenderer.invoke('notebook-update-note', id, updates),
  notebookDeleteNote: (id, reason) => ipcRenderer.invoke('notebook-delete-note', id, reason),
  notebookGetRelated: (noteId, limit) => ipcRenderer.invoke('notebook-get-related', noteId, limit),
  getUserDataPath: () => ipcRenderer.invoke('get-user-data-path'),
  notebookDeleteNotesByCategory: (category) => ipcRenderer.invoke('notebook-delete-notes-by-category', category),
  notebookGetStats: () => ipcRenderer.invoke('notebook-get-stats'),
  notebookGetCategories: () => ipcRenderer.invoke('notebook-get-categories'),

  // 录音摘要总结（LLM 多模板）
  recsummaryGetConfig: () => ipcRenderer.invoke('recsummary:get-config'),
  recsummarySetConfig: (config) => ipcRenderer.invoke('recsummary:set-config', config),
  recsummaryGenerate: (payload) => ipcRenderer.invoke('recsummary:generate', payload),
  notebookSaveCategories: (categories) => ipcRenderer.invoke('notebook-save-categories', categories),
  notebookExportMarkdown: (data) => ipcRenderer.invoke('notebook-export-markdown', data),

  // v3.1: 向量数据库
  vectorSearch: (params) => ipcRenderer.invoke('vector:search', params),
  vectorSearchNotes: (params) => ipcRenderer.invoke('vector:search-notes', params),
  vectorRetrieveRAG: (params) => ipcRenderer.invoke('vector:retrieve-rag', params),
  vectorRetrieveCC: (params) => ipcRenderer.invoke('vector:retrieve-cc', params),
  vectorRebuild: () => ipcRenderer.invoke('vector:rebuild'),
  vectorStatus: () => ipcRenderer.invoke('vector:status'),
  vectorQueueStatus: () => ipcRenderer.invoke('vector:queue-status'),
  vectorBrowse: (params) => ipcRenderer.invoke('vector:browse', params),
  vectorDebugSearch: (params) => ipcRenderer.invoke('vector:debug-search', params),
  vectorDiagnoseContext: (params) => ipcRenderer.invoke('vector:diagnose-context', params),
  memoryUtilization: () => ipcRenderer.invoke('memory:utilization'),
  memoryCheckPromotion: () => ipcRenderer.invoke('memory:check-promotion'),
  memoryCheckForgetting: () => ipcRenderer.invoke('memory:check-forgetting'),
  auditLogPromptOptimization: (data) => ipcRenderer.invoke('audit:log-prompt-optimization', data),

  // Agent 产物系统
  artifactsGetBasePath: () => ipcRenderer.invoke('artifacts:get-base-path'),
  artifactsChangeDir: () => ipcRenderer.invoke('artifacts:change-dir'),
  artifactsOpenDir: () => ipcRenderer.invoke('artifacts:open-dir'),
  artifactsList: () => ipcRenderer.invoke('artifacts:list'),
  artifactsRead: (filePath) => ipcRenderer.invoke('artifacts:read', { filePath }),
  artifactsDelete: (filePath) => ipcRenderer.invoke('artifacts:delete', { filePath }),
  artifactsShowInFolder: (filePath) => ipcRenderer.invoke('artifacts:show-in-folder', { filePath }),
  artifactsSave: (data) => ipcRenderer.invoke('artifacts:save', data),
  artifactsDownloadAndSave: (data) => ipcRenderer.invoke('artifacts:download-and-save', data),
  ccExecuteCommand: (data) => ipcRenderer.invoke('cc:execute-command', data),

  // 飞书云文档（知识资产）
  feishuAuthStatus: () => ipcRenderer.invoke('feishu:auth-status'),
  feishuAuthStart: () => ipcRenderer.invoke('feishu:auth-start'),
  feishuAuthFinish: (data) => ipcRenderer.invoke('feishu:auth-finish', data),
  feishuSync: (data) => ipcRenderer.invoke('feishu:sync', data || {}),
  feishuList: (data) => ipcRenderer.invoke('feishu:list', data || {}),
  feishuOpen: (data) => ipcRenderer.invoke('feishu:open', data),

  // 豆包输出物（知识资产）
  doubaoScan: () => ipcRenderer.invoke('doubao:scan'),
  doubaoList: (data) => ipcRenderer.invoke('doubao:list', data || {}),
  doubaoReveal: (data) => ipcRenderer.invoke('doubao:reveal', data),
  doubaoOpen: (data) => ipcRenderer.invoke('doubao:open', data),
  doubaoGetDir: () => ipcRenderer.invoke('doubao:get-dir'),
  doubaoSetDir: (data) => ipcRenderer.invoke('doubao:set-dir', data),
  doubaoPickDir: () => ipcRenderer.invoke('doubao:pick-dir'),

  // 会话导出/导入
  sessionExport: (data) => ipcRenderer.invoke('session:export', data),
  sessionImport: (data) => ipcRenderer.invoke('session:import', data),
  dialogOpen: (data) => ipcRenderer.invoke('dialog:open', data),
  
  // 读取 src/data/ 目录下的数据文件
  readDataFile: (fileName) => ipcRenderer.invoke('read-data-file', fileName),
  
  // 图谱语义检索 (GraphRAG)
  graphExtractEntities: (query) => ipcRenderer.invoke('graph:extract-entities', query),
  graphSemanticSearch: (data) => ipcRenderer.invoke('graph:semantic-search', data),
  graphReadFile: (filePath) => ipcRenderer.invoke('graph:read-file', filePath),
  graphGenerateFromText: (data) => ipcRenderer.invoke('graph:generate-from-text', data),
  onGraphSSEEvent: (callback) => {
    ipcRenderer.on('graph:sse-event', (event, data) => callback(data));
  },
  removeGraphSSEListeners: () => {
    ipcRenderer.removeAllListeners('graph:sse-event');
  },
  
  // 反馈系统（用于持续优化）
  recordFeedback: (feedback) => ipcRenderer.invoke('record-feedback', feedback),
  optimizePrompts: () => ipcRenderer.invoke('optimize-prompts'),
  
  // v1.1 Feedback 系统
  feedback: {
    newTraceId: () => ipcRenderer.invoke('ai:newTraceId'),
    recordTrace: (trace) => ipcRenderer.invoke('ai:recordTrace', trace),
    record: (feedback) => ipcRenderer.invoke('feedback:record', feedback),
    query: (options) => ipcRenderer.invoke('feedback:query', options),
    accept: (traceId, finalOutput) =>
      ipcRenderer.invoke('feedback:record', { trace_id: traceId, action: 'accept', user_final: finalOutput }),
    reject: (traceId, reason) =>
      ipcRenderer.invoke('feedback:record', { trace_id: traceId, action: 'reject', reason }),
    edit: (traceId, before, after, reason) =>
      ipcRenderer.invoke('feedback:record', { trace_id: traceId, action: 'edit', ai_output: before, user_final: after, reason }),
  },

  // v1.1 Profile 系统
  profile: {
    get: () => ipcRenderer.invoke('profile:get'),
    update: (updates) => ipcRenderer.invoke('profile:update', updates),
    importAI: (text) => ipcRenderer.invoke('profile:import-ai', text),
    importConfirm: (previewData) => ipcRenderer.invoke('profile:import-confirm', previewData),
  },

  // v1.1 Agent 智能助手
  agent: {
    invoke: (query, agentType, attachments, model) => ipcRenderer.invoke('agent:invoke', { query, agentType, attachments, model }),
    stop: () => ipcRenderer.invoke('agent:stop'),
  },
  onAgentStream: (callback) => {
    ipcRenderer.on('agent:stream', (event, data) => callback(data));
  },
  removeAgentListeners: () => {
    ipcRenderer.removeAllListeners('agent:stream');
  },

  // v1.2 Phase 3: Prompt 优化器 + 历史记录
  optimizer: {
    listCandidates: () => ipcRenderer.invoke('optimizer:list-candidates'),
    applyCandidate: (filename) => ipcRenderer.invoke('optimizer:apply-candidate', filename),
    run: (options) => ipcRenderer.invoke('optimizer:run', options),
    history: () => ipcRenderer.invoke('optimizer:history'),
    readReport: (filename) => ipcRenderer.invoke('optimizer:read-report', filename),
    readCandidate: (filename) => ipcRenderer.invoke('optimizer:read-candidate', filename),
    applyToMain: (filename) => ipcRenderer.invoke('optimizer:apply-to-main', filename),
  },

  // Prompt 文件管理
  promptFiles: {
    list: () => ipcRenderer.invoke('prompt:list-files'),
    read: (filename) => ipcRenderer.invoke('prompt:read-file', filename),
    write: (filename, content) => ipcRenderer.invoke('prompt:write-file', filename, content),
    reset: (filename) => ipcRenderer.invoke('prompt:reset-file', filename),
    download: (filename) => ipcRenderer.invoke('prompt:download-file', filename),
    upload: (filename, content) => ipcRenderer.invoke('prompt:upload-file', filename, content),
    getVariables: (filename) => ipcRenderer.invoke('prompt:get-variables', filename),
    listBackups: (filename) => ipcRenderer.invoke('prompt:list-backups', filename),
    restoreBackup: (filename, backupFilename) => ipcRenderer.invoke('prompt:restore-backup', filename, backupFilename),
    resetToBuiltin: (filename) => ipcRenderer.invoke('prompt:reset-to-builtin', filename),
  },

  // v1.2 Phase 3: 用户画像建议
  profileSuggestions: () => ipcRenderer.invoke('profile:suggestions'),
  
  // 剪切板去重管理
  clearClipboardHashes: () => ipcRenderer.invoke('clear-clipboard-hashes'),
  getClipboardHashCount: () => ipcRenderer.invoke('get-clipboard-hash-count'),
  clipboardGetConfig: () => ipcRenderer.invoke('clipboard:get-config'),
  clipboardUpdateConfig: (config) => ipcRenderer.invoke('clipboard:update-config', config),
  clipboardDiagnostic: () => ipcRenderer.invoke('clipboard:diagnostic'),
  clipboardForceAnalyze: () => ipcRenderer.invoke('clipboard:force-analyze'),
  
  // AI 审计日志
  auditQuery: (options) => ipcRenderer.invoke('audit:query', options),
  auditModules: () => ipcRenderer.invoke('audit:modules'),
  auditDailyStats: (days) => ipcRenderer.invoke('audit:daily-stats', days),
  auditCleanup: () => ipcRenderer.invoke('audit:cleanup'),
  
  // 知识图谱
  graphBuild: (params) => ipcRenderer.invoke('graph:build', params),
  graphBuildLimit: () => ipcRenderer.invoke('graph:build-limit'),
  graphGetNodes: (filter) => ipcRenderer.invoke('graph:get-nodes', filter),
  graphGetEdges: (filter) => ipcRenderer.invoke('graph:get-edges', filter),
  graphSearch: (params) => ipcRenderer.invoke('graph:search', params),
  graphNeighbors: (params) => ipcRenderer.invoke('graph:neighbors', params),
  graphSubgraph: (params) => ipcRenderer.invoke('graph:subgraph', params),
  graphGapDetail: (params) => ipcRenderer.invoke('graph:gap-detail', params),
  graphConflictResolve: (params) => ipcRenderer.invoke('graph:conflict-resolve', params),
  graphConflictArbitrate: (params) => ipcRenderer.invoke('graph:conflict-arbitrate', params),
  graphHealthReport: () => ipcRenderer.invoke('graph:health-report'),
  graphOutdatedReview: (params) => ipcRenderer.invoke('graph:outdated-review', params),
  graphStats: () => ipcRenderer.invoke('graph:stats'),
  
  // 事件监听
  onClipboardLog: (callback) => {
    ipcRenderer.on('clipboard-log', (event, msg) => callback(msg));
  },
  onClipboardTaskDetected: (callback) => {
    ipcRenderer.on('clipboard-task-detected', (event, data) => callback(data));
  },
  onClipboardCandidateDetected: (callback) => {
    ipcRenderer.on('clipboard-candidate-detected', (event, data) => callback(data));
  },
  onClipboardBufferStatus: (callback) => {
    ipcRenderer.on('clipboard-buffer-status', (event, data) => callback(data));
  },
  onClipboardAssociationDetected: (callback) => {
    ipcRenderer.on('clipboard-association-detected', (event, data) => callback(data));
  },
  removeClipboardCandidateListeners: () => {
    ipcRenderer.removeAllListeners('clipboard-candidate-detected');
  },
  removeClipboardBufferStatusListeners: () => {
    ipcRenderer.removeAllListeners('clipboard-buffer-status');
  },
  removeClipboardAssociationListeners: () => {
    ipcRenderer.removeAllListeners('clipboard-association-detected');
  },
  
  onStartPomodoro: (callback) => {
    ipcRenderer.on('start-pomodoro', () => callback());
  },
  
  onNewNoteAdded: (callback) => {
    ipcRenderer.on('new-note-added', (event, data) => callback(data));
  },

  // v3.2: 剪贴板任务匹配到专家
  onClipboardExpertMatched: (callback) => {
    ipcRenderer.on('clipboard:expert-matched', (event, data) => callback(data));
  },
  removeClipboardExpertMatchedListeners: () => {
    ipcRenderer.removeAllListeners('clipboard:expert-matched');
  },

  // 窗口控制
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  maximizeWindow: () => ipcRenderer.send('window-maximize'),
  closeWindow: () => ipcRenderer.send('window-close'),
  
  // 数据库操作
  dbGetTasks: () => ipcRenderer.invoke('db-get-tasks'),
  dbSaveTasks: (tasks) => ipcRenderer.invoke('db-save-tasks', tasks),
  dbGetStats: () => ipcRenderer.invoke('db-get-stats'),
  dbCreateBackup: () => ipcRenderer.invoke('db-create-backup'),
  dbListBackups: () => ipcRenderer.invoke('db-list-backups'),
  dbRestoreBackup: (backupPath) => ipcRenderer.invoke('db-restore-backup', backupPath),
  dbExportData: () => ipcRenderer.invoke('db-export-data'),
  dbImportData: (jsonString) => ipcRenderer.invoke('db-import-data', jsonString),
  
  // 多窗口
  openChildWindow: (type) => ipcRenderer.invoke('open-child-window', type),
  
  // i18n
  i18nGetLocale: () => ipcRenderer.invoke('i18n-get-locale'),
  i18nSetLocale: (locale) => ipcRenderer.invoke('i18n-set-locale', locale),
  i18nGetTranslations: () => ipcRenderer.invoke('i18n-get-translations'),
  i18nT: (key, params) => ipcRenderer.invoke('i18n-t', key, params),

  // 本地文件索引
  localFilesIndex: (params) => ipcRenderer.invoke('local-files:index', params),
  localFilesSearch: (params) => ipcRenderer.invoke('local-files:search', params),
  localFilesIndexStatus: () => ipcRenderer.invoke('local-files:index-status'),
  localFilesOpen: (filePath) => ipcRenderer.invoke('local-files:open', filePath),
  localFilesReveal: (filePath) => ipcRenderer.invoke('local-files:reveal', filePath),
  localFilesSelectDirectory: () => ipcRenderer.invoke('local-files:select-directory'),
  localFilesGetCustomDirs: () => ipcRenderer.invoke('local-files:get-custom-dirs'),
  localFilesAddCustomDir: (data) => ipcRenderer.invoke('local-files:add-custom-dir', data),
  localFilesRemoveCustomDir: (data) => ipcRenderer.invoke('local-files:remove-custom-dir', data),

  // v2.3 洞察模块（异步任务模式）
  insightGetActivations: () => ipcRenderer.invoke('insight:get-activations'),
  insightAnalyzeGaps: () => ipcRenderer.invoke('insight:analyze-gaps'),
  insightGetEvolutions: () => ipcRenderer.invoke('insight:get-evolutions'),
  insightGetConflicts: () => ipcRenderer.invoke('insight:get-conflicts'),
  insightDetectConflicts: () => ipcRenderer.invoke('insight:detect-conflicts'),
  insightResolveConflict: (data) => ipcRenderer.invoke('insight:resolve-conflict', data),
  // 异步任务：发起后立即返回 taskId，完成后通过 IPC 推送
  insightStartTask: (taskType) => ipcRenderer.invoke('insight:start-task', { taskType }),
  insightGetCachedResult: (taskType) => ipcRenderer.invoke('insight:get-cached-result', { taskType }),
  insightGetTaskStatus: (taskType) => ipcRenderer.invoke('insight:get-task-status', { taskType }),
  insightInjectTestData: (data) => ipcRenderer.invoke('insight:inject-test-data', data),
  onInsightTaskComplete: (callback) => {
    ipcRenderer.on('insight:task-complete', (event, data) => callback(data));
  },
  onInsightTaskProgress: (callback) => {
    ipcRenderer.on('insight:task-progress', (event, data) => callback(data));
  },

  // v2.3 多模态知识库
  multimodalImport: (options) => ipcRenderer.invoke('multimodal:import', options),
  multimodalSaveUrl: (options) => ipcRenderer.invoke('multimodal:save-url', options),
  multimodalSaveMeeting: (options) => ipcRenderer.invoke('multimodal:save-meeting', options),
  multimodalList: (options) => ipcRenderer.invoke('multimodal:list', options),
  multimodalGet: (id) => ipcRenderer.invoke('multimodal:get', id),
  multimodalDelete: (id) => ipcRenderer.invoke('multimodal:delete', id),
  multimodalUpdate: (id, updates) => ipcRenderer.invoke('multimodal:update', id, updates),
  multimodalStats: () => ipcRenderer.invoke('multimodal:stats'),
  multimodalProcess: (id) => ipcRenderer.invoke('multimodal:process', id),
  multimodalGenerateBook: (options) => ipcRenderer.invoke('multimodal:generate-book', options),
  multimodalGetBooks: () => ipcRenderer.invoke('multimodal:get-books'),
  multimodalOpenFile: (id) => ipcRenderer.invoke('multimodal:open-file', id),
  multimodalPickFiles: () => ipcRenderer.invoke('multimodal:pick-files'),
  multimodalImportBuffer: (options) => ipcRenderer.invoke('multimodal:import-buffer', options),

  // v2.5 关系人脉图谱
  relationshipGetAll: () => ipcRenderer.invoke('relationship:get-all'),
  relationshipAiAnalyze: () => ipcRenderer.invoke('relationship:ai-analyze'),
  relationshipAiSuggest: (personName) => ipcRenderer.invoke('relationship:ai-suggest', { personName }),
  relationshipAiInferRelations: () => ipcRenderer.invoke('relationship:ai-infer-relations'),
  relationshipImportText: (data) => ipcRenderer.invoke('relationship:import-text', data),
  relationshipMergeImported: (data) => ipcRenderer.invoke('relationship:merge-imported', data),
  relationshipClear: () => ipcRenderer.invoke('relationship:clear'),

  // 数据导出/导入
  dataExport: (password) => ipcRenderer.invoke('data:export', { password }),
  dataImport: (password, filePath) => ipcRenderer.invoke('data:import', { password, filePath }),
  dataImportConfirm: (importData, mergeMode) => ipcRenderer.invoke('data:import-confirm', { importData, mergeMode }),

  // v2.1 云端同步
  sync: {
    registerDevice: (data) => ipcRenderer.invoke('sync:register-device', data),
    getDeviceList: () => ipcRenderer.invoke('sync:get-device-list'),
    deactivateDevice: (data) => ipcRenderer.invoke('sync:deactivate-device', data),
    full: (data) => ipcRenderer.invoke('sync:full', data),
    push: (data) => ipcRenderer.invoke('sync:push', data),
    pull: (data) => ipcRenderer.invoke('sync:pull', data),
    resolve: (data) => ipcRenderer.invoke('sync:resolve', data),
    getStatus: () => ipcRenderer.invoke('sync:get-status'),
    // 图片同步
    uploadNoteImage: (localPath) => ipcRenderer.invoke('sync:upload-note-image', localPath),
    downloadNoteImage: (imageId, savePath) => ipcRenderer.invoke('sync:download-note-image', imageId, savePath),
    deleteNoteImage: (imageId) => ipcRenderer.invoke('sync:delete-note-image', imageId),
    pullNoteImages: (deviceId, sinceRevision) => ipcRenderer.invoke('sync:pull-note-images', deviceId, sinceRevision),
    batchNoteImageMeta: (imageIds) => ipcRenderer.invoke('sync:batch-note-image-meta', imageIds),
    listNoteImages: (options) => ipcRenderer.invoke('sync:list-note-images', options),
    bindNoteImage: (imageId, noteId) => ipcRenderer.invoke('sync:bind-note-image', imageId, noteId),
  },
  // 兼容旧调用方式（App.js 中使用 window.electronAPI.syncXxx）
  syncRegisterDevice: (data) => ipcRenderer.invoke('sync:register-device', data),
  syncGetDeviceList: () => ipcRenderer.invoke('sync:get-device-list'),
  syncDeactivateDevice: (data) => ipcRenderer.invoke('sync:deactivate-device', data),
  syncFull: (data) => ipcRenderer.invoke('sync:full', data),
  syncPush: (data) => ipcRenderer.invoke('sync:push', data),
  syncPull: (data) => ipcRenderer.invoke('sync:pull', data),
  syncResolve: (data) => ipcRenderer.invoke('sync:resolve', data),
  syncGetStatus: () => ipcRenderer.invoke('sync:get-status'),
  // 图片同步专属 API
  syncUploadNoteImage: (localPath) => ipcRenderer.invoke('sync:upload-note-image', localPath),
  syncDownloadNoteImage: (imageId, savePath) => ipcRenderer.invoke('sync:download-note-image', imageId, savePath),
  syncDeleteNoteImage: (imageId) => ipcRenderer.invoke('sync:delete-note-image', imageId),
  syncPullNoteImages: (deviceId, sinceRevision) => ipcRenderer.invoke('sync:pull-note-images', deviceId, sinceRevision),
  syncBatchNoteImageMeta: (imageIds) => ipcRenderer.invoke('sync:batch-note-image-meta', imageIds),
  syncListNoteImages: (options) => ipcRenderer.invoke('sync:list-note-images', options),
  syncBindNoteImage: (imageId, noteId) => ipcRenderer.invoke('sync:bind-note-image', imageId, noteId),
  // 助手会话专属 API
  syncConversations: (options) => ipcRenderer.invoke('sync:conversations', options),
  syncConversationDetail: (convId) => ipcRenderer.invoke('sync:conversation-detail', convId),
  syncConversationMessages: (convId, options) => ipcRenderer.invoke('sync:conversation-messages', convId, options),
  syncConversationAppendMessage: (convId, message) => ipcRenderer.invoke('sync:conversation-append-message', convId, message),
  syncConversationUpdate: (convId, updates) => ipcRenderer.invoke('sync:conversation-update', convId, updates),
  syncConversationDelete: (convId) => ipcRenderer.invoke('sync:conversation-delete', convId),
  onSyncStatusChanged: (callback) => {
    ipcRenderer.on('sync:status-changed', (event, data) => callback(data));
  },
  // 主进程触发的即时推送（如剪贴板图片保存后）
  onSyncTriggerPush: (callback) => {
    ipcRenderer.on('sync:trigger-push', (event, data) => callback(data));
  },

  // 渲染进程同步日志（用于崩溃前定位）
  syncLog: (msg) => ipcRenderer.send('sync-log', msg),

  // v3.1 语音 ASR 实时识别
  asrGetConfig: () => ipcRenderer.invoke('asr:get-config'),
  asrSetConfig: (config) => ipcRenderer.invoke('asr:set-config', config),
  asrCheckMicPermission: () => ipcRenderer.invoke('asr:check-mic-permission'),
  asrStart: (params) => ipcRenderer.invoke('asr:start', params),
  asrStop: () => ipcRenderer.invoke('asr:stop'),
  asrAudioChunk: (data) => ipcRenderer.invoke('asr:audio-chunk', data),
  onASRResult: (callback) => {
    ipcRenderer.on('asr:result', (event, data) => callback(data));
  },
  onASRError: (callback) => {
    ipcRenderer.on('asr:error', (event, data) => callback(data));
  },
  onASRStart: (callback) => {
    ipcRenderer.on('asr:started', (event, data) => callback(data));
  },
  removeASRListeners: () => {
    ipcRenderer.removeAllListeners('asr:result');
    ipcRenderer.removeAllListeners('asr:error');
    ipcRenderer.removeAllListeners('asr:started');
  },

  // ASR 逐句时间戳旁车（按录音文件路径存取，不进入记事本正文）
  audioSegmentsSave: (payload) => ipcRenderer.invoke('audio-segments:save', payload),
  audioSegmentsGet: (audioPath) => ipcRenderer.invoke('audio-segments:get', audioPath),
  audioSegmentsDelete: (audioPath) => ipcRenderer.invoke('audio-segments:delete', audioPath),
  // 知识跟随问答：按 id upsert / 删除（旁车 answers 字段）
  audioSegmentsAppendAnswer: (payload) => ipcRenderer.invoke('audio-segments:append-answer', payload),
  audioSegmentsDeleteAnswer: (payload) => ipcRenderer.invoke('audio-segments:delete-answer', payload),
  // 会议结束：问题清单 + 统一答复
  audioSegmentsSetDigest: (payload) => ipcRenderer.invoke('audio-segments:set-digest', payload),
  // 单句译文持久化（{ audioPath, translations: { utteranceId: 译文 } }）
  audioSegmentsSetTranslations: (payload) => ipcRenderer.invoke('audio-segments:set-translations', payload),

  // 语音工作台（波形 / 导出 / 片段 / AI 章节关键词 / 翻译）
  audioWaveform: (payload) => ipcRenderer.invoke('audio:waveform', payload),
  audioExport: (payload) => ipcRenderer.invoke('audio:export', payload),
  audioClip: (payload) => ipcRenderer.invoke('audio:clip', payload),
  audioAnalyze: (payload) => ipcRenderer.invoke('audio:analyze', payload),
  audioTranslate: (payload) => ipcRenderer.invoke('audio:translate', payload),
  audioTranslateOne: (payload) => ipcRenderer.invoke('audio:translate-one', payload),

  // ===== v3.1 多任务并发 =====
  // 任务生命周期管理
  taskStart: (data) => ipcRenderer.invoke('task:start', data),
  taskStop: (taskId) => ipcRenderer.invoke('task:stop', { taskId }),
  taskList: (sessionId) => ipcRenderer.invoke('task:list', { sessionId }),
  // 任务流式事件（带 taskId 路由）
  onTaskStream: (callback) => {
    ipcRenderer.on('task:stream', (event, data) => callback(data));
  },
  removeTaskStreamListeners: () => {
    ipcRenderer.removeAllListeners('task:stream');
  },

  // ===== v3.4 保险库（私密区域） =====
  vault: {
    status: () => ipcRenderer.invoke('vault:status'),
    setup: (password) => ipcRenderer.invoke('vault:setup', { password }),
    unlock: (payload) => ipcRenderer.invoke('vault:unlock', payload),
    lock: () => ipcRenderer.invoke('vault:lock'),
    changePassword: (newPassword) => ipcRenderer.invoke('vault:change-password', { newPassword }),
    list: (search) => ipcRenderer.invoke('vault:list', { search }),
    get: (id) => ipcRenderer.invoke('vault:get', { id }),
    saveNote: (data) => ipcRenderer.invoke('vault:save-note', data),
    importNote: (data) => ipcRenderer.invoke('vault:import-note', data || {}),
    updateNote: (data) => ipcRenderer.invoke('vault:update-note', data || {}),
    delete: (id) => ipcRenderer.invoke('vault:delete', { id }),
    setEncrypted: (ids, encrypted) => ipcRenderer.invoke('vault:set-encrypted', { ids, encrypted }),
    importFiles: (data) => ipcRenderer.invoke('vault:import-files', data || {}),
    openFile: (id) => ipcRenderer.invoke('vault:open-file', { id }),
    exportEntry: (data) => ipcRenderer.invoke('vault:export-entry', data),
    logs: (limit) => ipcRenderer.invoke('vault:logs', { limit }),
    engine: () => ipcRenderer.invoke('vault:engine'),
    setMode: (mode) => ipcRenderer.invoke('vault:set-mode', { mode }),
    chooseSecureRoot: () => ipcRenderer.invoke('vault:choose-secure-root'),
    migrate: (data) => ipcRenderer.invoke('vault:migrate', data),
    migrationState: () => ipcRenderer.invoke('vault:migration-state'),
    exportAll: (data) => ipcRenderer.invoke('vault:export-all', data),
    onMigrationProgress: (cb) => {
      const f = (_e, p) => cb(p);
      ipcRenderer.on('vault:migration-progress', f);
      return () => ipcRenderer.removeListener('vault:migration-progress', f);
    },
    onExportProgress: (cb) => {
      const f = (_e, p) => cb(p);
      ipcRenderer.on('vault:export-progress', f);
      return () => ipcRenderer.removeListener('vault:export-progress', f);
    },
    onImportProgress: (cb) => {
      const f = (_e, p) => cb(p);
      ipcRenderer.on('vault:import-progress', f);
      return () => ipcRenderer.removeListener('vault:import-progress', f);
    }
  },
  // ===== v4.1 研发库 / 工程中心 =====
  engineering: {
    projects: {
      list: () => ipcRenderer.invoke('engineering:projects:list'),
      add: (data) => ipcRenderer.invoke('engineering:projects:add', data || {}),
      remove: (data) => ipcRenderer.invoke('engineering:projects:remove', data || {}),
      clear: () => ipcRenderer.invoke('engineering:projects:clear'),
      pickFolder: () => ipcRenderer.invoke('engineering:projects:pick-folder'),
      scan: (data) => ipcRenderer.invoke('engineering:projects:scan', data || {}),
      scanEnv: () => ipcRenderer.invoke('engineering:projects:scan-env'),
      resolve: (data) => ipcRenderer.invoke('engineering:projects:resolve', data || {}),
      update: (data) => ipcRenderer.invoke('engineering:projects:update', data || {})
    },
    releases: {
      list: (data) => ipcRenderer.invoke('engineering:releases:list', data || {}),
      get: (data) => ipcRenderer.invoke('engineering:releases:get', data || {}),
      save: (data) => ipcRenderer.invoke('engineering:releases:save', data || {})
    },
    docs: {
      list: (data) => ipcRenderer.invoke('engineering:docs:list', data || {}),
      import: (data) => ipcRenderer.invoke('engineering:docs:import', data || {}),
      read: (data) => ipcRenderer.invoke('engineering:docs:read', data || {}),
      open: (data) => ipcRenderer.invoke('engineering:docs:open', data || {}),
      reveal: (data) => ipcRenderer.invoke('engineering:docs:reveal', data || {}),
      remove: (data) => ipcRenderer.invoke('engineering:docs:remove', data || {})
    },
    secrets: {
      status: () => ipcRenderer.invoke('engineering:secrets:status'),
      setup: (data) => ipcRenderer.invoke('engineering:secrets:setup', data || {}),
      unlock: (data) => ipcRenderer.invoke('engineering:secrets:unlock', data || {}),
      touchid: () => ipcRenderer.invoke('engineering:secrets:touchid'),
      lock: () => ipcRenderer.invoke('engineering:secrets:lock'),
      list: (data) => ipcRenderer.invoke('engineering:secrets:list', data || {}),
      get: (data) => ipcRenderer.invoke('engineering:secrets:get', data || {}),
      save: (data) => ipcRenderer.invoke('engineering:secrets:save', data || {}),
      overview: () => ipcRenderer.invoke('engineering:secrets:overview'),
      update: (data) => ipcRenderer.invoke('engineering:secrets:update', data || {}),
      import: (data) => ipcRenderer.invoke('engineering:secrets:import', data || {}),
      remove: (data) => ipcRenderer.invoke('engineering:secrets:delete', data || {}),
      exportJson: (data) => ipcRenderer.invoke('engineering:secrets:export-json', data || {}),
      audit: (data) => ipcRenderer.invoke('engineering:secrets:audit', data || {})
    },
    passwords: {
      list: () => ipcRenderer.invoke('engineering:passwords:list'),
      preview: (data) => ipcRenderer.invoke('engineering:passwords:preview', data || {}),
      import: (data) => ipcRenderer.invoke('engineering:passwords:import', data || {}),
      remove: (data) => ipcRenderer.invoke('engineering:passwords:remove', data || {}),
      pickCsv: () => ipcRenderer.invoke('engineering:passwords:pick-csv'),
      exportCsv: () => ipcRenderer.invoke('engineering:passwords:export-csv'),
      audit: (data) => ipcRenderer.invoke('engineering:passwords:audit', data || {})
    },
    audit: {
      list: (data) => ipcRenderer.invoke('engineering:audit:list', data || {})
    }
  },
  deck: {
    status: () => ipcRenderer.invoke('deck:status'),
    listTemplates: () => ipcRenderer.invoke('deck:list-templates'),
    getTemplate: (id) => ipcRenderer.invoke('deck:get-template', { id }),
    importTemplate: (learnTargets) => ipcRenderer.invoke('deck:import-template', { learnTargets: Array.isArray(learnTargets) ? learnTargets : [] }),
    importTemplatePath: (path, learnTargets) => ipcRenderer.invoke('deck:import-template-from-path', { path, learnTargets: Array.isArray(learnTargets) ? learnTargets : [] }),
    deleteTemplate: (id) => ipcRenderer.invoke('deck:delete-template', { id }),
    reanalyzeTemplate: (id, learnTargets) => ipcRenderer.invoke('deck:reanalyze-template', { id, learnTargets: Array.isArray(learnTargets) ? learnTargets : [] }),
    pickMaterials: () => ipcRenderer.invoke('deck:pick-materials'),
    addMaterials: (paths) => ipcRenderer.invoke('deck:add-materials', { paths: Array.isArray(paths) ? paths : [] }),
    listSkills: (refresh) => ipcRenderer.invoke('deck:list-skills', { refresh: !!refresh }),
    saveFeedback: (jobId, text, rating, includeDeck) => ipcRenderer.invoke('deck:save-feedback', { jobId, text, rating, includeDeck: !!includeDeck }),
    pickLearningTarget: () => ipcRenderer.invoke('deck:pick-learning-target'),
    startLearning: (payload) => ipcRenderer.invoke('deck:start-learning', payload || {}),
    continueLearning: (payload) => ipcRenderer.invoke('deck:continue-learning', payload || {}),
    stopLearning: (jobId) => ipcRenderer.invoke('deck:stop-learning', { jobId }),
    openLearningLog: (jobId) => ipcRenderer.invoke('deck:open-learning-log', { jobId }),
    setFinalVersion: (id) => ipcRenderer.invoke('deck:set-final-version', { id }),
    generate: (payload) => ipcRenderer.invoke('deck:generate', payload || {}),
    createOutline: (payload) => ipcRenderer.invoke('deck:create-outline', payload || {}),
    confirmOutline: (id, outline, illustration) => ipcRenderer.invoke('deck:confirm-outline', { id, outline, illustration }),
    optimizeQuery: (query, templateId, illustration) => ipcRenderer.invoke('deck:optimize-query', { query, templateId, illustration }),
    suggestThemes: (payload) => ipcRenderer.invoke('deck:suggest-themes', payload || {}),
    listJobs: (params) => ipcRenderer.invoke('deck:list-jobs', params && typeof params === 'object' ? params : { limit: params }),
    getJob: (id) => ipcRenderer.invoke('deck:get-job', { id }),
    cancelJob: (id) => ipcRenderer.invoke('deck:cancel-job', { id }),
    openOutput: (id, reveal, version) => ipcRenderer.invoke('deck:open-output', { id, reveal: !!reveal, version: version || '' }),
    openInDoubao: (id) => ipcRenderer.invoke('deck:open-in-doubao', { id }),
    regeneratePages: (payload) => ipcRenderer.invoke('deck:regenerate-pages', payload || {}),
    listSnippets: () => ipcRenderer.invoke('deck:list-snippets'),
    seedSnippets: (entries) => ipcRenderer.invoke('deck:seed-snippets', { entries: entries || [] }),
    saveSnippet: (payload) => ipcRenderer.invoke('deck:save-snippet', payload || {}),
    updateTemplate: (payload) => ipcRenderer.invoke('deck:update-template', payload || {}),
    adaptQuery: (query, templateId) => ipcRenderer.invoke('deck:adapt-query', { query, templateId }),
    deleteSnippet: (id) => ipcRenderer.invoke('deck:delete-snippet', { id }),
    getBrand: () => ipcRenderer.invoke('deck:get-brand'),
    saveBrand: (payload) => ipcRenderer.invoke('deck:save-brand', payload || {}),
    templatePreview: (id, index) => ipcRenderer.invoke('deck:template-preview', { id, index: index || 0 }),
    openTemplateDir: (id) => ipcRenderer.invoke('deck:open-template-dir', { id }),
    onJobProgress: (cb) => {
      const f = (_e, p) => cb(p);
      ipcRenderer.on('deck:job-progress', f);
      return () => ipcRenderer.removeListener('deck:job-progress', f);
    }
  },
  doclib: {
    status: () => ipcRenderer.invoke('doclib:status'),
    addRoot: (payload) => ipcRenderer.invoke('doclib:add-root', payload || {}),
    removeRoot: (key) => ipcRenderer.invoke('doclib:remove-root', { key }),
    scan: () => ipcRenderer.invoke('doclib:scan'),
    list: (search) => ipcRenderer.invoke('doclib:list', { search }),
    edges: () => ipcRenderer.invoke('doclib:edges'),
    impact: (id, depth) => ipcRenderer.invoke('doclib:impact', { id, depth }),
    removePath: (docId, p) => ipcRenderer.invoke('doclib:remove-path', { docId, path: p }),
    openPath: (p) => ipcRenderer.invoke('doclib:open-path', { path: p }),
    toSecure: (docId, p) => ipcRenderer.invoke('doclib:to-secure', { docId, path: p }),
    getConfig: () => ipcRenderer.invoke('doclib:get-config'),
    setConfig: (patch) => ipcRenderer.invoke('doclib:set-config', patch || {}),
    resetConfig: () => ipcRenderer.invoke('doclib:reset-config'),
    customers: () => ipcRenderer.invoke('doclib:customers'),
    chooseDir: () => ipcRenderer.invoke('doclib:choose-dir'),
    authorizedRoots: (payload) => ipcRenderer.invoke('doclib:authorized-roots', payload || {}),
    plan: (payload) => ipcRenderer.invoke('doclib:plan', payload || {}),
    applyPlan: (items, sourceRoot) => ipcRenderer.invoke('doclib:apply-plan', { items, sourceRoot }),
    placements: () => ipcRenderer.invoke('doclib:placements'),
    changes: () => ipcRenderer.invoke('doclib:changes'),
    dedup: () => ipcRenderer.invoke('doclib:dedup'),
    setPrimary: (payload) => ipcRenderer.invoke('doclib:set-primary', payload || {}),
    cleanupDuplicates: (payload) => ipcRenderer.invoke('doclib:cleanup-duplicates', payload || {}),
    brokenLinks: () => ipcRenderer.invoke('doclib:broken-links'),
    healBroken: () => ipcRenderer.invoke('doclib:heal-broken'),
    auditList: () => ipcRenderer.invoke('doclib:audit-list'),
    undoBatch: (batchId) => ipcRenderer.invoke('doclib:undo-batch', { batchId }),
    restoreBatch: (payload) => ipcRenderer.invoke('doclib:restore-batch', payload || {}),
    syncRefs: (payload) => ipcRenderer.invoke('doclib:sync-refs', payload || {}),
    pickFiles: () => ipcRenderer.invoke('doclib:pick-files'),
    hashFiles: (paths) => ipcRenderer.invoke('doclib:hash-files', { paths }),
    clipboardPaths: () => ipcRenderer.invoke('doclib:clipboard-paths'),
    mediaBytes: (filePath) => ipcRenderer.invoke('doclib:media-bytes', { filePath }),
    classifyNote: (payload) => ipcRenderer.invoke('doclib:classify-note', payload || {}),
    resolveUrl: (url) => ipcRenderer.invoke('doclib:resolve-url', { url }),
    schedulerTick: () => ipcRenderer.invoke('doclib:scheduler-tick'),
    schedulerStatus: () => ipcRenderer.invoke('doclib:scheduler-status'),
    search: (payload) => ipcRenderer.invoke('doclib:search', payload || {}),
    searchStatus: () => ipcRenderer.invoke('doclib:search-status'),
    desktopPath: () => ipcRenderer.invoke('doclib:desktop-path'),
    managedRoots: (payload) => ipcRenderer.invoke('doclib:managed-roots', payload || {}),
    getOrganizeRules: () => ipcRenderer.invoke('doclib:organize-rules-get'),
    setOrganizeRules: (payload) => ipcRenderer.invoke('doclib:organize-rules-set', payload || {}),
    organizePreview: (payload) => ipcRenderer.invoke('doclib:organize-preview', payload || {}),
    organizeApply: (payload) => ipcRenderer.invoke('doclib:organize-apply', payload || {}),
    versions: (payload) => ipcRenderer.invoke('doclib:versions', payload || {}),
    versionSetPrimary: (payload) => ipcRenderer.invoke('doclib:version-set-primary', payload || {}),
    dupScan: (payload) => ipcRenderer.invoke('doclib:dup-scan', payload || {}),
    dupApply: (payload) => ipcRenderer.invoke('doclib:dup-apply', payload || {}),
    dupUndo: (payload) => ipcRenderer.invoke('doclib:dup-undo', payload || {}),
    trashList: (payload) => ipcRenderer.invoke('doclib:trash-list', payload || {}),
    trashRestore: (payload) => ipcRenderer.invoke('doclib:trash-restore', payload || {}),
    trashPurge: (payload) => ipcRenderer.invoke('doclib:trash-purge', payload || {})
  },
  notebookExtras: {
    saveAttachment: (payload) => ipcRenderer.invoke('notebook:save-attachment', payload),
    exportNote: (payload) => ipcRenderer.invoke('notebook:export-note', payload),
    openAttachment: (id) => ipcRenderer.invoke('notebook:open-attachment', { id }),
    attachmentDataUrl: (id) => ipcRenderer.invoke('notebook:attachment-dataurl', { id }),
    attachmentBytes: (id) => ipcRenderer.invoke('notebook:attachment-bytes', { id }),
    deleteAttachment: (id) => ipcRenderer.invoke('notebook:delete-attachment', { id }),
    listFolders: () => ipcRenderer.invoke('notebook:folders-list'),
    createFolder: (payload) => ipcRenderer.invoke('notebook:folder-create', payload),
    addNotesToFolder: (payload) => ipcRenderer.invoke('notebook:folder-add-notes', payload),
    removeNoteFromFolder: (payload) => ipcRenderer.invoke('notebook:folder-remove-note', payload),
    renameFolder: (payload) => ipcRenderer.invoke('notebook:folder-rename', payload),
    deleteFolder: (id) => ipcRenderer.invoke('notebook:folder-delete', { folderId: id })
  },
  // 多媒体视频（项目数据；生成任务在后续版本接入）
  video: {
    status: () => ipcRenderer.invoke('video:status'),
    listProjects: (params) => ipcRenderer.invoke('video:list-projects', params || {}),
    getProject: (id) => ipcRenderer.invoke('video:get-project', { id }),
    createProject: (title) => ipcRenderer.invoke('video:create-project', { title }),
    updateProject: (id, patch) => ipcRenderer.invoke('video:update-project', { id, patch: patch || {} }),
    deleteProject: (id) => ipcRenderer.invoke('video:delete-project', { id }),
    pickCode: (mode) => ipcRenderer.invoke('video:pick-code', { mode: mode || 'dir' }),
    scanCode: (paths) => ipcRenderer.invoke('video:scan-code', { paths: paths || [] }),
    pickMaterials: (id) => ipcRenderer.invoke('video:pick-materials', { id }),
    pickRevisionDocs: () => ipcRenderer.invoke('video:pick-revision-docs'),
    addMaterialPaths: (id, paths) => ipcRenderer.invoke('video:add-material-paths', { id, paths: paths || [] }),
    parseMaterials: (id) => ipcRenderer.invoke('video:parse-materials', { id }),
    generateConcepts: (id) => ipcRenderer.invoke('video:generate-concepts', { id }),
    generateRequirement: (id, payload) => ipcRenderer.invoke('video:generate-requirement', Object.assign({ id }, payload || {})),
    generateSample: (id, conceptId) => ipcRenderer.invoke('video:generate-sample', { id, conceptId }),
    confirmSample: (id) => ipcRenderer.invoke('video:confirm-sample', { id }),
    generateStoryboard: (id) => ipcRenderer.invoke('video:generate-storyboard', { id }),
    regenerateScene: (id, sceneId, note) => ipcRenderer.invoke('video:regenerate-scene', { id, sceneId, note }),
    confirmStoryboard: (id) => ipcRenderer.invoke('video:confirm-storyboard', { id }),
    startProduction: (id) => ipcRenderer.invoke('video:start-production', { id }),
    stopTracking: (id) => ipcRenderer.invoke('video:stop-tracking', { id }),
    resumeTracking: (id) => ipcRenderer.invoke('video:resume-tracking', { id }),
    retryCreate: (id, confirm) => ipcRenderer.invoke('video:retry-create', { id, confirm: confirm === true }),
    replyRemote: (id, text) => ipcRenderer.invoke('video:reply-remote', { id, text }),
    downloadOutput: (id, url) => ipcRenderer.invoke('video:download-output', { id, url: url || '' }),
    exportOutput: (id, version) => ipcRenderer.invoke('video:export-output', { id, version }),
    openOutput: (id, reveal) => ipcRenderer.invoke('video:open-output', { id, reveal: !!reveal }),
    runQa: (id) => ipcRenderer.invoke('video:run-qa', { id }),
    newVersion: (id, note) => ipcRenderer.invoke('video:new-version', { id, note: note == null ? '' : String(note) }),
    onJobProgress: (cb) => {
      const f = (_e, p) => cb(p);
      ipcRenderer.on('video:job-progress', f);
      return () => ipcRenderer.removeListener('video:job-progress', f);
    }
  },
  gateway: {
    info: () => ipcRenderer.invoke('gateway:info')
  },
  // 对话配置（与网关/MCP 共用主进程 configService；secret 只写不回显）
  config: {
    listSchema: (opts) => ipcRenderer.invoke('config:list-schema', opts || {}),
    getValues: (opts) => ipcRenderer.invoke('config:get-values', opts || {}),
    setValues: (opts) => ipcRenderer.invoke('config:set-values', opts || {}),
    resetValues: (opts) => ipcRenderer.invoke('config:reset-values', opts || {}),
    audit: (limit) => ipcRenderer.invoke('config:audit', { limit }),
    onChanged: (callback) => {
      ipcRenderer.on('config:changed', (event, payload) => callback(payload));
    }
  }
});