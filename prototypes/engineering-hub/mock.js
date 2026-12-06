/* 演示数据：所有内容均为虚构，不含真实密钥 */
(function () {
  'use strict';

  const projects = [
    {
      id: 'prj_memora',
      name: 'Memora Vault',
      short: 'memoravault',
      rootPath: '/Users/bytedance/Documents/trae_projects/memora/memoravault',
      gitRemote: 'github.com/bytedance/memora',
      branch: 'main',
      envs: ['dev', 'staging', 'prod'],
      releaseCount: 8,
      docCount: 10,
      skillConnected: true,
      vaultStatus: 'unlocked',
      updatedAt: '刚刚'
    },
    {
      id: 'prj_traecoding',
      name: 'Trae Coding',
      short: 'traecoding',
      rootPath: '/Users/bytedance/Documents/trae_projects/traecoding',
      gitRemote: 'github.com/bytedance/traecoding',
      branch: 'main',
      envs: ['dev', 'prod'],
      releaseCount: 24,
      docCount: 4,
      skillConnected: true,
      vaultStatus: 'locked',
      updatedAt: '2 小时前'
    },
    {
      id: 'prj_hmi',
      name: '智能车机评测',
      short: 'hmi-eval',
      rootPath: '/Users/bytedance/Documents/trae_projects/hmi-eval',
      gitRemote: 'gitlab.internal/hmi/eval-platform',
      branch: 'release/2.4',
      envs: ['dev', 'staging', 'prod'],
      releaseCount: 5,
      docCount: 4,
      skillConnected: false,
      vaultStatus: 'locked',
      updatedAt: '昨天'
    },
    {
      id: 'prj_mkt',
      name: '营销内容中台',
      short: 'marketing-hub',
      rootPath: '/Users/bytedance/Documents/trae_projects/marketing-hub',
      gitRemote: 'gitlab.internal/mkt/content-hub',
      branch: 'main',
      envs: ['dev', 'prod'],
      releaseCount: 13,
      docCount: 0,
      skillConnected: false,
      vaultStatus: 'locked',
      updatedAt: '3 天前'
    }
  ];

  const envSets = {
    'prj_memora:prod': [
      { key: 'ARK_API_KEY', value: 'ark-demo-9f2a7c', classification: 'secret', source: '.env.prod', changed: false },
      { key: 'ARK_BASE_URL', value: 'https://ark.cn-beijing.volces.com/api/v3', classification: 'plain', source: '.env.prod', changed: false },
      { key: 'MYSQL_HOST', value: '10.0.12.20', classification: 'plain', source: '.env.prod', changed: false },
      { key: 'MYSQL_USER', value: 'memora_app', classification: 'plain', source: '.env.prod', changed: false },
      { key: 'MYSQL_PASSWORD', value: 'memora-demo-pass', classification: 'secret', source: '.env.prod', changed: false },
      { key: 'MYSQL_DATABASE', value: 'memora_prod', classification: 'plain', source: '手动', changed: false },
      { key: 'REDIS_URL', value: 'redis://:demo-pass@10.0.12.21:6379/0', classification: 'secret', source: '.env.prod', changed: false },
      { key: 'TOS_BUCKET', value: 'memora-prod-assets', classification: 'plain', source: '手动', changed: true },
      { key: 'TOS_ACCESS_KEY', value: 'AKLTdemoAccessKey', classification: 'secret', source: '.env.prod', changed: false },
      { key: 'TOS_SECRET_KEY', value: 'demo-secret-key', classification: 'secret', source: '.env.prod', changed: false },
      { key: 'GATEWAY_PORT', value: '3747', classification: 'plain', source: '手动', changed: false },
      { key: 'SENTRY_DSN', value: 'https://demo@sentry.example/42', classification: 'secret', source: '.env.prod', changed: false }
    ],
    'prj_memora:staging': [
      { key: 'ARK_API_KEY', value: 'ark-staging-demo', classification: 'secret', source: '.env.staging', changed: false },
      { key: 'ARK_BASE_URL', value: 'https://ark.cn-beijing.volces.com/api/v3', classification: 'plain', source: '.env.staging', changed: false },
      { key: 'MYSQL_HOST', value: '10.0.11.20', classification: 'plain', source: '.env.staging', changed: false },
      { key: 'MYSQL_PASSWORD', value: 'staging-demo', classification: 'secret', source: '.env.staging', changed: false },
      { key: 'REDIS_URL', value: 'redis://10.0.11.21:6379/0', classification: 'secret', source: '.env.staging', changed: false },
      { key: 'GATEWAY_PORT', value: '3748', classification: 'plain', source: '手动', changed: false }
    ],
    'prj_traecoding:prod': [
      { key: 'NODE_ENV', value: 'production', classification: 'plain', source: '手动', changed: false },
      { key: 'DATABASE_URL', value: 'postgres://trae:demo@10.2.0.8:5432/traecoding', classification: 'secret', source: '.env.prod', changed: false },
      { key: 'JWT_SECRET', value: 'demo-jwt-secret', classification: 'secret', source: '.env.prod', changed: false }
    ]
  };

  const targetSets = {
    'prj_memora:prod': {
      servers: [
        { name: 'memora-api-01', host: '10.0.12.8', port: 4000, role: 'app', region: 'cn-beijing', credentialRef: '研发库 · SSH', status: 'healthy' },
        { name: 'memora-web-01', host: '10.0.12.9', port: 443, role: 'web', region: 'cn-beijing', credentialRef: '研发库 · SSH', status: 'healthy' }
      ],
      databases: [
        { name: 'memora_mysql', engine: 'MySQL 8.0', host: '10.0.12.20', port: 3306, database: 'memora_prod', username: 'memora_app', credentialRef: '研发库 · DB', status: 'healthy' },
        { name: 'memora_redis', engine: 'Redis 7', host: '10.0.12.21', port: 6379, database: '0', username: '—', credentialRef: '研发库 · DB', status: 'healthy' }
      ]
    },
    'prj_memora:staging': {
      servers: [
        { name: 'memora-api-stg', host: '10.0.11.8', port: 4000, role: 'app', region: 'cn-beijing', credentialRef: '研发库 · SSH', status: 'healthy' }
      ],
      databases: [
        { name: 'memora_mysql_stg', engine: 'MySQL 8.0', host: '10.0.11.20', port: 3306, database: 'memora_staging', username: 'memora_app', credentialRef: '研发库 · DB', status: 'warning' }
      ]
    }
  };

  const releases = [
    {
      id: 'rel_001', projectId: 'prj_memora', version: 'v3.8.2', commit: 'a1b2c3d', branch: 'main',
      env: 'prod', status: 'succeeded', date: '2026-12-03', time: '11:42', duration: '4m 12s',
      operator: '我', summary: '持续学习与语音翻译上线；修复研发库入口与翻译交互。',
      envSet: 'prj_memora:prod', targetSet: 'prj_memora:prod', envKeyCount: 12,
      secretProfile: { id: 'sec_memora_prod', version: 3 },
      docs: ['doc_memora_release_382', 'doc_memora_prd', 'doc_memora_design_release'],
      resultUrl: 'https://memora.example.com'
    },
    {
      id: 'rel_002', projectId: 'prj_memora', version: 'v3.8.1', commit: '9f8e7d6', branch: 'main',
      env: 'prod', status: 'succeeded', date: '2026-12-01', time: '20:10', duration: '3m 48s',
      operator: '我', summary: 'Deck 持续学习设计、语音句内编辑与双语保存。',
      envSet: 'prj_memora:prod', targetSet: 'prj_memora:prod', envKeyCount: 12,
      secretProfile: { id: 'sec_memora_prod', version: 3 },
      docs: ['doc_memora_design_voice', 'doc_memora_spec_deck'],
      resultUrl: 'https://memora.example.com'
    },
    {
      id: 'rel_003', projectId: 'prj_memora', version: 'v3.8.0', commit: '5c4d3e2', branch: 'main',
      env: 'staging', status: 'failed', date: '2026-11-29', time: '18:05', duration: '1m 06s',
      operator: '我', summary: '预发环境数据库连接失败，未切换正式流量。',
      envSet: 'prj_memora:staging', targetSet: 'prj_memora:staging', envKeyCount: 6,
      secretProfile: { id: 'sec_memora_staging', version: 2 },
      error: 'MYSQL_AUTH_FAILED', docs: ['doc_memora_release_380']
    },
    {
      id: 'rel_004', projectId: 'prj_memora', version: 'v3.8.0', commit: '5c4d3e2', branch: 'main',
      env: 'prod', status: 'succeeded', date: '2026-11-28', time: '14:20', duration: '4m 31s',
      operator: '我', summary: '工程中心设计方案与模板解析学习方向。',
      envSet: 'prj_memora:prod', targetSet: 'prj_memora:prod', envKeyCount: 12,
      secretProfile: { id: 'sec_memora_prod', version: 2 },
      docs: ['doc_memora_prd', 'doc_memora_design_release'],
      resultUrl: 'https://memora.example.com'
    },
    {
      id: 'rel_005', projectId: 'prj_memora', version: 'v3.7.4', commit: '1a9b8c7', branch: 'main',
      env: 'prod', status: 'rolled_back', date: '2026-11-24', time: '10:30', duration: '6m 02s',
      operator: '我', summary: '网关长连接超时，回滚到 v3.7.3。',
      envSet: 'prj_memora:prod', targetSet: 'prj_memora:prod', envKeyCount: 11,
      secretProfile: { id: 'sec_memora_prod', version: 2 },
      docs: []
    },
    {
      id: 'rel_006', projectId: 'prj_memora', version: 'v3.7.3', commit: '0f1e2d3', branch: 'main',
      env: 'prod', status: 'succeeded', date: '2026-11-20', time: '16:45', duration: '3m 55s',
      operator: '我', summary: '文档库检索优化与版本分组修复。',
      envSet: 'prj_memora:prod', targetSet: 'prj_memora:prod', envKeyCount: 11,
      secretProfile: { id: 'sec_memora_prod', version: 1 },
      docs: []
    },
    {
      id: 'rel_007', projectId: 'prj_traecoding', version: 'v1.9.0', commit: 'e7f6a5b', branch: 'main',
      env: 'prod', status: 'succeeded', date: '2026-12-01', time: '09:20', duration: '7m 10s',
      operator: '我', summary: 'SpecDeck 工作台与图谱索引更新。',
      envSet: 'prj_traecoding:prod', targetSet: 'prj_memora:prod', envKeyCount: 3,
      secretProfile: { id: 'sec_traecoding_prod', version: 6 }, docs: []
    },
    {
      id: 'rel_008', projectId: 'prj_traecoding', version: 'v1.8.6', commit: 'c3d4e5f', branch: 'main',
      env: 'prod', status: 'succeeded', date: '2026-11-26', time: '19:30', duration: '5m 42s',
      operator: '我', summary: '任务依赖与验收证据展示。',
      envSet: 'prj_traecoding:prod', targetSet: 'prj_memora:prod', envKeyCount: 3,
      secretProfile: { id: 'sec_traecoding_prod', version: 5 }, docs: []
    },
    {
      id: 'rel_009', projectId: 'prj_hmi', version: 'v2.4.1', commit: 'aa11bb2', branch: 'release/2.4',
      env: 'staging', status: 'running', date: '2026-12-03', time: '10:05', duration: '—',
      operator: '我', summary: '评测指标权重配置与场景回放。',
      envSet: 'prj_memora:staging', targetSet: 'prj_memora:staging', envKeyCount: 6,
      secretProfile: { id: 'sec_hmi_staging', version: 1 }, docs: []
    }
  ];

  const docs = [
    { id: 'doc_memora_prd', projectId: 'prj_memora', title: '工程中心 PRD：发布记忆与研发库', type: 'requirement', updatedAt: '12-03 10:20', source: '记事本', noteId: 'note_1024', preview: '按工程记录发布配置，敏感值进入研发库，文档统一进记事本工程文档分类。' },
    { id: 'doc_memora_design_release', projectId: 'prj_memora', title: '发布链路设计：CLI 与 Trae Skill', type: 'design', updatedAt: '12-03 09:45', source: '本地文件', noteId: 'note_1025', preview: '发布前由 CLI 生成临时 env 文件，发布后自动记录版本、目标与结果。' },
    { id: 'doc_memora_design_vault', projectId: 'prj_memora', title: '研发库安全加固清单', type: 'design', updatedAt: '12-02 18:30', source: '记事本', noteId: 'note_1026', preview: '解锁限速、主进程锁定、列表摘要化、复制自动清空。' },
    { id: 'doc_memora_spec_deck', projectId: 'prj_memora', title: 'Spec：Deck 持续学习', type: 'spec', updatedAt: '12-01 21:10', source: '记事本', noteId: 'note_1027', preview: '目标片子、轮次、评分阈值、技能沉淀与每轮已学/未学记录。' },
    { id: 'doc_memora_arch_gateway', projectId: 'prj_memora', title: '架构：本地网关与 CLI 边界', type: 'architecture', updatedAt: '12-01 15:05', source: '本地文件', noteId: 'note_1028', preview: '网关是业务数据唯一属主，CLI 与 MCP 作为薄客户端。' },
    { id: 'doc_memora_release_382', projectId: 'prj_memora', title: '发布说明 · v3.8.2', type: 'release-notes', updatedAt: '12-03 11:44', source: '记事本', noteId: 'note_1029', preview: '新增持续学习、语音翻译、研发库入口与双语记事本保存。' },
    { id: 'doc_memora_release_380', projectId: 'prj_memora', title: '发布说明 · v3.8.0', type: 'release-notes', updatedAt: '11-28 14:22', source: '记事本', noteId: 'note_1030', preview: '工程中心设计方案、模板解析学习方向、品牌包管理。' },
    { id: 'doc_memora_design_voice', projectId: 'prj_memora', title: '设计：语音句内编辑与双语保存', type: 'design', updatedAt: '12-02 16:40', source: '记事本', noteId: 'note_1031', preview: '双击提问、右击编辑、失焦保存、记事本双语正文。' },
    { id: 'doc_memora_req_docs', projectId: 'prj_memora', title: '需求：工程文档分类', type: 'requirement', updatedAt: '11-30 11:20', source: '记事本', noteId: 'note_1032', preview: '在记事本新增工程文档分类，每个工程一个文件夹。' },
    { id: 'doc_memora_design_code', projectId: 'prj_memora', title: '设计：代码索引与检索', type: 'design', updatedAt: '11-29 17:10', source: '本地文件', noteId: 'note_1033', preview: '索引文件/符号/import/endpoint，CLI 用索引 + rg 检索。' },
    { id: 'doc_trae_spec', projectId: 'prj_traecoding', title: 'SpecDeck 工作台规格', type: 'spec', updatedAt: '12-01 09:00', source: '本地文件', noteId: 'note_2001', preview: '图谱、任务、验收证据与活动日志。' },
    { id: 'doc_trae_design', projectId: 'prj_traecoding', title: 'SpecDeck 视觉工作台设计', type: 'design', updatedAt: '11-28 14:00', source: '本地文件', noteId: 'note_2002', preview: '任务看板、依赖关系、代码节点定位。' },
    { id: 'doc_trae_req', projectId: 'prj_traecoding', title: '需求：任务依赖与验收证据', type: 'requirement', updatedAt: '11-26 10:00', source: '记事本', noteId: 'note_2003', preview: '任务依赖链与测试要求、完成证据的结构化展示。' },
    { id: 'doc_trae_release', projectId: 'prj_traecoding', title: '发布说明 · v1.9.0', type: 'release-notes', updatedAt: '12-01 09:30', source: '记事本', noteId: 'note_2004', preview: 'SpecDeck 工作台与图谱索引更新。' },
    { id: 'doc_hmi_req', projectId: 'prj_hmi', title: '需求：车机评测权重配置', type: 'requirement', updatedAt: '11-20 10:00', source: '记事本', noteId: 'note_3001', preview: '三级维度、指标权重、版本快照。' },
    { id: 'doc_hmi_design', projectId: 'prj_hmi', title: '设计：场景回放与评分', type: 'design', updatedAt: '11-22 15:00', source: '本地文件', noteId: 'note_3002', preview: '场景回放、评分卡与对比报告。' },
    { id: 'doc_hmi_spec', projectId: 'prj_hmi', title: 'Spec：评测报告导出', type: 'spec', updatedAt: '11-24 09:00', source: '记事本', noteId: 'note_3003', preview: '报告模板、指标快照与导出格式。' },
    { id: 'doc_hmi_release', projectId: 'prj_hmi', title: '发布说明 · v2.4.1', type: 'release-notes', updatedAt: '12-03 09:50', source: '记事本', noteId: 'note_3004', preview: '权重配置与场景回放优化。' }
  ];

  const vaultProfiles = [
    {
      id: 'sec_memora_prod', projectId: 'prj_memora', project: 'Memora Vault', env: 'prod', version: 3,
      varCount: 12, updatedAt: '12-03 11:40', entryId: 'vault_8f2a',
      vars: envSets['prj_memora:prod'].map((v) => ({ key: v.key, classification: v.classification, updatedAt: '12-03 11:40' })),
      audit: [
        { at: '12-03 11:42', action: '复制 ARK_API_KEY', actor: '我' },
        { at: '12-03 11:40', action: '保存新版本 v3', actor: '我' },
        { at: '12-03 11:38', action: '解锁研发库', actor: 'Touch ID' },
        { at: '12-02 18:20', action: '更新 MYSQL_PASSWORD', actor: '我' }
      ]
    },
    {
      id: 'sec_memora_staging', projectId: 'prj_memora', project: 'Memora Vault', env: 'staging', version: 2,
      varCount: 6, updatedAt: '11-29 17:50', entryId: 'vault_7c1b',
      vars: envSets['prj_memora:staging'].map((v) => ({ key: v.key, classification: v.classification, updatedAt: '11-29 17:50' })),
      audit: [{ at: '11-29 17:50', action: '保存新版本 v2', actor: '我' }]
    },
    {
      id: 'sec_traecoding_prod', projectId: 'prj_traecoding', project: 'Trae Coding', env: 'prod', version: 6,
      varCount: 28, updatedAt: '12-01 09:00', entryId: 'vault_3d9e',
      vars: envSets['prj_traecoding:prod'].map((v) => ({ key: v.key, classification: v.classification, updatedAt: '12-01 09:00' })),
      audit: [{ at: '12-01 09:00', action: '保存新版本 v6', actor: '我' }]
    },
    {
      id: 'sec_hmi_staging', projectId: 'prj_hmi', project: '智能车机评测', env: 'staging', version: 1,
      varCount: 8, updatedAt: '11-20 16:10', entryId: 'vault_6a2f',
      vars: [], audit: []
    }
  ];

  const skill = {
    name: 'memora-engineering',
    command: 'memora project resolve --path .',
    status: 'connected',
    lastUsed: '今天 11:42',
    version: 'v0.1.0'
  };

  window.Mock = { projects, releases, docs, vaultProfiles, envSets, targetSets, skill };
})();
