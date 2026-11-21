// ============================================================
// graph.js - 知识图谱 / GraphRAG IPC 收敛层（主进程）
//
// graph:* IPC（文件导入 / AI 建图 / 实体提取 / GraphRAG 语义检索流式 SSE，
// 以及图谱构建 / 查询 / 缺口 / 冲突 / 体检 / 过时复审 / 统计）统一在此注册；
// 构建 prompt 组装、每日限流、知识快照、ADP/LLM 构建调用等 helper 一并收敛。
// 依赖通过 register(ctx) 注入：
//   { callAI, getAPIConfig, getADPConfigInternal, getGlobalAIMode,
//     getDeviceFingerprint, normalizeADPUrl, getSetting, setSetting,
//     getAuthState, getRemoteConfig, getAuditLogger,
//     getGraphDb, getKnowledgeStore, getMemoryStore }
// 注意：
//   1. graphDb / knowledgeStore / memoryStore / auditLogger 均为运行态单例，
//      经 getter 取实时实例，禁止快照。
//   2. 出厂 prompt（graph_build / graph_gap / graph_conflict）位于应用目录
//      prompts/，相对本模块为两级深度 ../../prompts。
//   3. graph:semantic-search 仅经 event.sender 推送 graph:sse-event。
//   4. _getPublicConfig 属网关域，保留在 main.js。
// ============================================================
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

let ctx = {};

// 与 main.js 保持一致的本地常量（main.js 主定义保留）
const DEFAULT_ADP_KNOWLEDGE_APP_KEY = '';

// 实时登录态桥（authState 在 main.js 中会被登录/注销重新赋值）
const authState = new Proxy({}, {
  get: (_, prop) => {
    const s = ctx.getAuthState && ctx.getAuthState();
    return s ? s[prop] : undefined;
  }
});
// 实时远程配置桥（仅内存，退出登录即清空）
const remoteConfig = new Proxy({}, {
  get: (_, prop) => {
    const r = ctx.getRemoteConfig && ctx.getRemoteConfig();
    return r ? r[prop] : undefined;
  }
});

function callAI(options) { return ctx.callAI(options); }
function getAPIConfig() { return ctx.getAPIConfig(); }
async function getADPConfigInternal() { return ctx.getADPConfigInternal(); }
function getGlobalAIMode() { return ctx.getGlobalAIMode(); }
function getDeviceFingerprint() { return ctx.getDeviceFingerprint(); }
function normalizeADPUrl(url) { return ctx.normalizeADPUrl(url); }
function getSetting(key) { return ctx.getSetting(key); }
function setSetting(key, value) { return ctx.setSetting(key, value); }

function _buildGraphSummary() {
  const knowledgeStore = ctx.getKnowledgeStore();
  const memoryStore = ctx.getMemoryStore();
  const summary = {
    domains: {},
    clusters: [],
    topEntities: [],
    personSummary: [],
    questionList: [],
    outdatedAtoms: [],
    profileProjects: [],
    atomCount: knowledgeStore.atoms.length,
    memoryCount: memoryStore?.memories?.length || 0,
    clusterCount: knowledgeStore.clusters.length
  };

  // 领域分布
  knowledgeStore.atoms.forEach(a => {
    const d = a.domain || '未分类';
    if (!summary.domains[d]) summary.domains[d] = { atomCount: 0, clusterCount: 0, atomTypes: {} };
    summary.domains[d].atomCount++;
    summary.domains[d].atomTypes[a.type] = (summary.domains[d].atomTypes[a.type] || 0) + 1;
  });
  knowledgeStore.clusters.forEach(c => {
    const d = c.domain || '未分类';
    if (!summary.domains[d]) summary.domains[d] = { atomCount: 0, clusterCount: 0, atomTypes: {} };
    summary.domains[d].clusterCount++;
  });

  // 知识簇摘要
  summary.clusters = knowledgeStore.clusters.map(c => ({
    id: c.id, name: c.name, domain: c.domain,
    atomCount: c.atom_ids?.length || 0,
    status: c.status, keywords: c.keywords,
    daysSinceUpdate: Math.floor((Date.now() - new Date(c.updated_at).getTime()) / 86400000)
  }));

  // 高频实体
  if (memoryStore?.entityGraph) {
    summary.topEntities = Object.entries(memoryStore.entityGraph)
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 50)
      .map(([name, info]) => ({ name, type: info.type, count: info.count, related: (info.related || []).slice(0, 5) }));
    summary.personSummary = Object.entries(memoryStore.entityGraph)
      .filter(([_, info]) => info.type === 'person' || info.count >= 3)
      .slice(0, 30)
      .map(([name, info]) => ({ name, count: info.count, related: (info.related || []).slice(0, 5) }));
  }

  // 问题
  summary.questionList = knowledgeStore.atoms
    .filter(a => a.type === 'question' || a.type === 'problem')
    .map(a => ({ id: a.id, content: a.content.substring(0, 100), domain: a.domain }));

  // 过时检测
  const ninetyDaysAgo = Date.now() - 90 * 86400000;
  summary.outdatedAtoms = knowledgeStore.atoms
    .filter(a => new Date(a.updated_at).getTime() < ninetyDaysAgo)
    .map(a => ({ id: a.id, content: a.content.substring(0, 80), domain: a.domain, daysSince: Math.floor((Date.now() - new Date(a.updated_at).getTime()) / 86400000) }));

  // 画像
  const profile = _loadProfile();
  summary.profileProjects = (profile.active_projects || []).map(p => typeof p === 'string' ? p : p.name);

  return summary;
}

function _buildGraphPrompt(summary) {
  const template = fs.readFileSync(path.join(__dirname, '..', '..', 'prompts', 'graph_build.md'), 'utf8');
  return template.replace('{{summary_json}}', JSON.stringify(summary, null, 2));
}

// ========== 图谱构建限制 & 增量构建 ==========

const GRAPH_BUILD_DAILY_LIMIT = 1; // 每天最多全量构建 1 次

function _checkGraphBuildLimit() {
  const today = new Date().toISOString().split('T')[0];
  const stored = getSetting('graph_build_date');
  const count = parseInt(getSetting('graph_build_count') || '0', 10);

  if (stored === today && count >= GRAPH_BUILD_DAILY_LIMIT) {
    return { allowed: false, reason: `今日全量构建已使用 ${count}/${GRAPH_BUILD_DAILY_LIMIT} 次，明天再来吧` };
  }
  return { allowed: true };
}

function _recordGraphBuild() {
  const today = new Date().toISOString().split('T')[0];
  const stored = getSetting('graph_build_date');
  let count = parseInt(getSetting('graph_build_count') || '0', 10);

  if (stored !== today) {
    count = 1;
  } else {
    count++;
  }

  setSetting('graph_build_date', today);
  setSetting('graph_build_count', String(count));
  console.log('[Graph] Build recorded: date=' + today + ' count=' + count);
}

function _saveBuiltKnowledgeSnapshot(summary) {
  const knowledgeStore = ctx.getKnowledgeStore();
  // 记录本次构建涉及的知识 ID，用于后续增量构建
  const snapshot = {
    built_at: new Date().toISOString(),
    atom_ids: (knowledgeStore?.atoms || []).map(a => a.id),
    cluster_ids: (knowledgeStore?.clusters || []).map(c => c.id),
    atom_count: summary.atomCount,
    cluster_count: summary.clusterCount,
    domain_count: Object.keys(summary.domains).length,
  };
  setSetting('graph_build_snapshot', JSON.stringify(snapshot));
}

function _getBuiltKnowledgeSnapshot() {
  try {
    const raw = getSetting('graph_build_snapshot');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function _loadProfile() {
  try {
    const profilePath = path.join(app.getPath('userData'), 'profile.json');
    if (fs.existsSync(profilePath)) {
      return JSON.parse(fs.readFileSync(profilePath, 'utf8'));
    }
  } catch (e) {}
  return {};
}

async function _callADPForGraph(prompt) {
  const auditLogger = ctx.getAuditLogger();
  // v2.3: LLM 模式下改用 LLM 调用
  if (getGlobalAIMode() === 'llm') {
    return await _callLLMForGraph(prompt);
  }

  // 获取图谱专用 ADP 配置（graphAppKey）
  let graphAppKey, url;
  if (authState.isLoggedIn && remoteConfig?.adp && !authState.forceLocalConfig) {
    graphAppKey = remoteConfig.adp.graph_app_key || '';
    url = remoteConfig.adp.url || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
  } else {
    graphAppKey = getSetting('adp_graph_app_key') || '';
    url = getSetting('adp_url') || 'https://wss.lke.cloud.tencent.com/adp/v2/chat';
  }
  // 回退到 knowledge key
  if (!graphAppKey || graphAppKey.trim() === '') {
    graphAppKey = DEFAULT_ADP_KNOWLEDGE_APP_KEY;
  }

  if (!graphAppKey) {
    throw new Error('ADP Graph AppKey 未配置');
  }

  const _startTime = Date.now();

  try {
    console.log('[Graph] Calling ADP V2 for graph build, prompt length:', prompt.length,
      '| graphAppKey:', graphAppKey.substring(0, 10) + '...',
      '| url:', url);

    const convId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
    const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

    const requestBody = {
      RequestId: requestId,
      ConversationId: convId,
      AppKey: graphAppKey.trim(),
      VisitorId: getDeviceFingerprint(),
      Contents: [{ Type: 'text', Text: prompt }],
      Incremental: true,
      Stream: 'enable',
      StreamingThrottle: 5
    };

    const httpUrl = normalizeADPUrl(url).replace(/^wss:\/\//, 'https://').replace(/^ws:\/\//, 'http://');

    const response = await fetch(httpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });

    console.log('[Graph] ADP response status:', response.status, response.ok);

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.error('[Graph] ADP error response:', errText.substring(0, 300));
      throw new Error(`ADP 调用失败 (${response.status})`);
    }

    // 解析 SSE 流，收集完整文本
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

            let deltaText = '';
            if (eventName === 'text.delta') {
              deltaText = parsed.Text || parsed.payload?.content?.[0]?.text || parsed.payload?.content?.text || parsed.content?.text || parsed.payload?.text || '';
            } else if (eventName === 'message.added' || eventName === 'content.added') {
              deltaText = parsed.Content?.[0]?.Text || parsed.Text || parsed.payload?.content?.[0]?.text || parsed.payload?.content?.text || parsed.content?.text || '';
            } else if (eventName === 'message.done') {
              const doneText = parsed.Message?.Content?.[0]?.Text || parsed.Text || '';
              if (doneText && !fullText) {
                fullText = doneText;
              }
              break;
            } else if (eventName === 'response.completed') {
              break;
            } else if (eventName === 'error' || parsed.error) {
              console.error('[Graph] ADP SSE error:', parsed.error || parsed);
              throw new Error(`ADP 返回错误: ${parsed.error?.message || JSON.stringify(parsed.error || parsed)}`);
            }

            if (deltaText) {
              fullText += deltaText;
            }
          } catch (e) {
            if (e.message.startsWith('ADP 返回错误')) throw e;
            // 非 JSON 数据，跳过
          }
        }

        if (line.trim() === '') {
          currentEvent = '';
        }
      }
    }

    console.log('[Graph] ADP fullText length:', fullText.length, 'preview:', fullText.substring(0, 100));

    if (!fullText) throw new Error('ADP 返回内容为空');

    // 从 fullText 中提取 JSON
    const jsonMatch = fullText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('ADP 返回格式异常，无 JSON');

    const graphData = JSON.parse(jsonMatch[0]);
    console.log('[Graph] Parsed graph data: nodes=', graphData.nodes?.length, 'edges=', graphData.edges?.length);

    // 兼容：source/target → source_id/target_id
    if (graphData.edges) {
      graphData.edges = graphData.edges.map(e => ({
        ...e,
        source_id: e.source_id || e.source,
        target_id: e.target_id || e.target,
      }));
    }

    // 兼容：health 值映射（needs_attention → unhealthy）
    if (graphData.nodes) {
      graphData.nodes = graphData.nodes.map(n => ({
        ...n,
        health: n.health === 'needs_attention' ? 'unhealthy' : (n.health || 'healthy'),
      }));
    }

    // 异步记录审计日志
    if (auditLogger) {
      try {
        auditLogger.record({
          id: `graph_${Date.now()}`,
          module: 'graph_build',
          model: 'adp_v2',
          baseUrl: httpUrl,
          adpAppKey: graphAppKey,
          input: { userPromptLen: prompt.length },
          output: { status: response.status, contentLen: fullText.length, finishReason: 'completed' },
          tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          latencyMs: Date.now() - _startTime,
          error: null,
          timestamp: new Date().toISOString(),
        });
      } catch (_) {}
    }

    return graphData;
  } catch (e) {
    console.error('[Graph] ADP call error:', e);
    return {
      nodes: [], edges: [],
      health_report: { summary: {}, gaps: [], outdated: [], conflicts: [], duplicates: [], orphans: [] },
      overview: { totalNodes: 0, totalEdges: 0, densityDistribution: {}, healthDistribution: {}, topDomains: [], weakestAreas: [], knowledgeScore: 0 }
    };
  }
}

// LLM 模式下的图谱构建（替代 _callADPForGraph）
async function _callLLMForGraph(prompt) {
  const auditLogger = ctx.getAuditLogger();
  const startTime = Date.now();
  try {
    console.log('[Graph] Calling LLM for graph build (LLM mode), prompt length:', prompt.length);
    const { response } = await callAI({
      module: 'graph_build',
      category: 'lowvol',
      messages: [{ role: 'user', content: prompt }],
      fetchOptions: { temperature: 0.3, max_tokens: 8000 },
    });

    if (!response || !response.ok) {
      throw new Error('LLM 调用失败');
    }

    let fullText = '';
    // callAI 在 agent 模式下返回 fakeResponse，有 fullContent 属性
    if (response._fullContent) {
      fullText = response._fullContent;
    } else {
      const data = await response.json();
      fullText = data.choices?.[0]?.message?.content || '';
    }

    if (!fullText) throw new Error('LLM 返回内容为空');

    const jsonMatch = fullText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('LLM 返回格式异常，无 JSON');

    const graphData = JSON.parse(jsonMatch[0]);
    // 兼容处理（同 _callADPForGraph）
    if (graphData.edges) {
      graphData.edges = graphData.edges.map(e => ({
        ...e,
        source_id: e.source_id || e.source,
        target_id: e.target_id || e.target,
      }));
    }
    if (graphData.nodes) {
      graphData.nodes = graphData.nodes.map(n => ({
        ...n,
        health: n.health === 'needs_attention' ? 'unhealthy' : (n.health || 'healthy'),
      }));
    }

    if (auditLogger) {
      try {
        auditLogger.record({
          id: `graph_${Date.now()}`,
          module: 'graph_build_llm',
          model: getAPIConfig().model,
          baseUrl: getAPIConfig().baseUrl,
          input: { userPromptLen: prompt.length },
          output: { status: 200, contentLen: fullText.length, finishReason: 'completed' },
          tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          latencyMs: Date.now() - startTime,
          error: null,
          timestamp: new Date().toISOString(),
        });
      } catch (_) {}
    }

    return graphData;
  } catch (e) {
    console.error('[Graph] LLM call error:', e);
    return {
      nodes: [], edges: [],
      health_report: { summary: {}, gaps: [], outdated: [], conflicts: [], duplicates: [], orphans: [] },
      overview: { totalNodes: 0, totalEdges: 0, densityDistribution: {}, healthDistribution: {}, topDomains: [], weakestAreas: [], knowledgeScore: 0 }
    };
  }
}

function register(deps) {
  ctx = deps || {};

  ipcMain.handle('graph:read-file', async (event, filePath) => {
    try {
      const path = require('path');
      const fs = require('fs');
      const ext = path.extname(filePath).toLowerCase();
      const fileName = path.basename(filePath);

      if (['.txt', '.md', '.csv', '.json'].includes(ext)) {
        const content = fs.readFileSync(filePath, 'utf-8');
        return { success: true, text: content, fileName, ext: ext.slice(1) };
      }

      if (['.xlsx', '.xls'].includes(ext)) {
        const XLSX = require('xlsx');
        const workbook = XLSX.readFile(filePath);
        const sheets = [];
        workbook.SheetNames.forEach(name => {
          const ws = workbook.Sheets[name];
          const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
          // 转为文本表格
          const text = rows.map(r => r.map(c => String(c || '')).join('\t')).join('\n');
          sheets.push(`=== 工作表: ${name} ===\n${text}`);
        });
        return { success: true, text: sheets.join('\n\n'), fileName, ext: ext.slice(1) };
      }

      if (ext === '.docx') {
        // .docx 是 zip 文件，提取 word/document.xml 中的文本
        const { execSync } = require('child_process');
        try {
          // 尝试用 unzip 提取
          const tmpXml = `/tmp/docx_extract_${Date.now()}.xml`;
          execSync(`unzip -p "${filePath}" word/document.xml > "${tmpXml}"`);
          const xml = fs.readFileSync(tmpXml, 'utf-8');
          fs.unlinkSync(tmpXml);
          // 从 XML 中提取文本节点
          const text = xml
            .replace(/<w:p[^>]*>/g, '\n')
            .replace(/<w:tab[^>]*\/>/g, '\t')
            .replace(/<[^>]+>/g, '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
          return { success: true, text, fileName, ext: 'docx' };
        } catch (extractErr) {
          return { success: false, error: `无法解析 .docx 文件: ${extractErr.message}` };
        }
      }

      if (ext === '.pdf') {
        // PDF 文本提取：尝试用 pdftotext（系统命令）
        const { execSync } = require('child_process');
        try {
          const tmpTxt = `/tmp/pdf_extract_${Date.now()}.txt`;
          execSync(`pdftotext "${filePath}" "${tmpTxt}" 2>/dev/null`, { stdio: 'pipe' });
          const text = fs.readFileSync(tmpTxt, 'utf-8');
          fs.unlinkSync(tmpTxt);
          return { success: true, text, fileName, ext: 'pdf' };
        } catch {
          return { success: false, error: 'PDF 解析需要安装 pdftotext（poppler）。请将 PDF 内容复制为文本后粘贴导入。' };
        }
      }

      if (ext === '.doc') {
        return { success: false, error: '不支持 .doc 旧格式，请另存为 .docx 或复制文本后粘贴导入。' };
      }

      // 其他格式尝试作为文本读取
      const content = fs.readFileSync(filePath, 'utf-8');
      return { success: true, text: content, fileName, ext: ext.slice(1) };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 图谱 AI 生成：从文本中提取实体和关系，返回结构化图谱数据
  ipcMain.handle('graph:generate-from-text', async (event, { text, existingContext }) => {
    try {
      // 限制输入文本长度（避免超出 Token 限制）
      const maxChars = 50000;
      const truncatedText = text.length > maxChars ? text.substring(0, maxChars) + '\n\n[... 文本已截断，仅分析前 ' + maxChars + ' 字符 ...]' : text;

      const prompt = `你是一个人脉关系图谱分析专家。请从以下文本中提取所有人物、组织、行业、区域、产品等实体，以及它们之间的关系。

  ## 已有图谱上下文（用于去重参考）
  ${existingContext || '（无已有数据）'}

  ## 文本内容
  ${truncatedText}

  ## 提取要求
  请提取以下类型的实体和关系，返回**纯JSON格式**（不要markdown代码块，不要解释文字）：

  {
    "nodes": [
      {
        "label": "实体类型（必须是以下之一：Architect, Region, Industry, Customer, Sales, Case, Product, Partner, Channel, City）",
        "name": "实体名称",
        "properties": { "该实体的其他属性，如 role/tier/industryL1/industryL2/region 等" }
      }
    ],
    "edges": [
      {
        "type": "关系类型（必须是以下之一：BELONGS_TO, COVERS, SUPPORTS, LEADS, LOCATED_IN, CROSS_REGION, COOPERATES, FOR, IN, USES, CUSTOMER_IN, CONTAINS, SOLD_BY, VIA_CHANNEL, PARTNER_WITH）",
        "source": "源实体名称（必须与 nodes 中的 name 对应）",
        "target": "目标实体名称（必须与 nodes 中的 name 对应）",
        "properties": {}
      }
    ]
  }

  ## 关系类型说明
  - BELONGS_TO: 架构师→区域（架构师属于某区域）
  - COVERS: 架构师→行业（架构师覆盖某行业）
  - SUPPORTS: 架构师→客户（架构师支持某客户）
  - LEADS: 架构师→案例（架构师主导某案例）
  - LOCATED_IN: 架构师→城市（架构师位于某城市）
  - CUSTOMER_IN: 客户→行业/区域（客户属于某行业或区域）
  - SOLD_BY: 客户→销售（客户由某销售负责）
  - VIA_CHANNEL: 客户→通路（客户通过某通路）
  - PARTNER_WITH: 客户→伙伴（客户与伙伴合作）
  - FOR: 案例→客户（案例属于某客户）
  - IN: 案例→行业（案例属于某行业）
  - USES: 案例→产品（案例使用某产品）
  - CONTAINS: 区域→城市（区域包含某城市）

  ## 注意
  1. 只提取文本中明确提到的实体和关系，不要编造
  2. 实体名称用全称，不要缩写
  3. 如果文本是表格数据（如 Excel），每一行可能代表一个客户及其属性
  4. 如果已有图谱中存在同名实体，仍然提取它（后续合并时会自动去重）
  5. 返回纯 JSON，不要有任何 markdown 格式或解释文字`;

      const { response } = await callAI({
        module: 'graph_import',
        category: 'lowvol',
        messages: [
          { role: 'system', content: '你是一个图谱数据提取专家，只输出纯JSON格式数据，不包含任何markdown或解释文字。' },
          { role: 'user', content: prompt }
        ],
        structured: true
      });

      if (!response || !response.ok) {
        return { success: false, error: 'AI 调用失败，请检查网络或 API 配置' };
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || '';
      if (!content) {
        return { success: false, error: 'AI 返回内容为空' };
      }

      // 解析 JSON（兼容 AI 可能返回 markdown 代码块的情况）
      let jsonStr = content.trim();
      const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (jsonMatch) jsonStr = jsonMatch[1].trim();
      // 移除可能的前后多余文本
      const firstBrace = jsonStr.indexOf('{');
      const lastBrace = jsonStr.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        jsonStr = jsonStr.substring(firstBrace, lastBrace + 1);
      }

      const graphData = JSON.parse(jsonStr);
      if (!graphData.nodes || !Array.isArray(graphData.nodes)) {
        return { success: false, error: 'AI 返回的数据格式不正确：缺少 nodes 数组' };
      }

      console.log(`[Graph Import] AI extracted ${graphData.nodes?.length || 0} nodes, ${graphData.edges?.length || 0} edges`);
      return { success: true, graphData };
    } catch (e) {
      console.error('[graph:generate-from-text] Error:', e);
      return { success: false, error: e.message };
    }
  });

  // 图谱实体提取 — 从自然语言查询中提取实体
  ipcMain.handle('graph:extract-entities', async (event, query) => {
    try {
      const extractPrompt = `你是一个实体提取助手。从用户的问题中提取以下实体类型，返回纯JSON格式（不要markdown，不要解释）：

  {
    "architects": ["架构师姓名，如：邱毅、马磊"],
    "regions": ["区域名称，如：华东、华北、华南"],
    "industries": ["行业名称，如：金融、教育、能源"],
    "customers": ["客户名称，如：重工集团、中国移动"],
    "intent": "问题的核心意图，简短描述"
  }

  规则：
  1. 模糊匹配：用户说"重工集团"可能指"中国重工集团"等，提取原词即可
  2. 只提取明确提到的实体，不要猜测
  3. 如果没有某类实体，对应数组为空
  4. 意图描述不超过20字

  用户问题：${query}`;

      const { response } = await callAI({
        module: 'graph_entity_extract',
        category: 'highvol',
        messages: [
          { role: 'system', content: '你是一个精确的实体提取助手，只输出纯JSON。' },
          { role: 'user', content: extractPrompt }
        ],
        fetchOptions: { temperature: 0.1, response_format: { type: 'json_object' } },
      });

      if (response && response.ok) {
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content || '{}';
        const entities = JSON.parse(content);
        return { success: true, entities };
      }
      return { success: false, error: 'LLM调用失败', entities: { architects: [], regions: [], industries: [], customers: [], intent: query } };
    } catch (e) {
      console.error('[graph:extract-entities] Error:', e);
      return { success: false, error: e.message, entities: { architects: [], regions: [], industries: [], customers: [], intent: query } };
    }
  });

  // 图谱语义检索 ADP 流式输出
  ipcMain.handle('graph:semantic-search', async (event, { query, graphContext }) => {
    try {
      // 使用统一的 ADP 配置获取
      const adpConfig = await getADPConfigInternal();
      const appKey = adpConfig.appKey;
      const url = adpConfig.url;
      const configSource = appKey ? (authState.isLoggedIn && remoteConfig?.adp ? 'cloud' : 'local') : 'default';

      const sendSSE = (payload) => {
        // 只通过 event.sender 发送（避免双通道导致前端收到重复事件）
        try { event.sender.send('graph:sse-event', payload); } catch (e) {}
      };

      if (!appKey || appKey.trim() === '') {
        console.warn('[GraphRAG] No ADP AppKey configured, returning error');
        sendSSE({ type: 'error', error: '未配置 ADP AppKey，无法进行智能分析。请在设置中配置 ADP AppKey。' });
        return { success: false, error: 'No ADP AppKey' };
      }

      const convId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
      const requestId = Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

      const systemRole = `你是一个人脉图谱分析助手。根据以下图谱数据回答用户的问题。

  ## 图谱数据
  ${graphContext}

  ## 要求
  1. 基于图谱数据中的实际信息回答，不要编造
  2. 回答使用 Markdown 格式，支持表格、列表、标题
  3. 如果数据不足以回答，明确说明"图谱中暂无相关数据"
  4. 对于客户列表、架构师列表等结构化信息，优先使用 Markdown 表格展示
  5. 回答简洁专业，突出关键信息`;

      const body = {
        AppKey: appKey,
        ConversationId: convId,
        VisitorId: 'memora_graph_user',
        Contents: [{ Type: 'text', Text: query }],
        RequestId: requestId,
        Incremental: true,
        Stream: 'enable',
        SystemRole: systemRole,
      };

      console.log(`[GraphRAG] Starting ADP stream, configSource=${configSource}, url=${url}`);

      const fetchResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!fetchResponse.ok) {
        const errText = await fetchResponse.text();
        sendSSE({ type: 'error', error: `ADP请求失败: ${fetchResponse.status} ${errText}` });
        return { success: false, error: 'ADP request failed' };
      }

      // 立即返回成功，后续通过 IPC 事件流式推送每个 SSE event（与 AI 助手相同模式）
      // 异步处理 SSE 流
      (async () => {
        const reader = fetchResponse.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = '';
        let currentData = '';
        let fullText = '';
        let firstDeltaLogged = false;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.replace(/\r$/, '');

              // 跳过 SSE 注释/心跳行
              if (trimmed.startsWith(':')) continue;

              if (trimmed.startsWith('event:')) {
                currentEvent = trimmed.substring(6).trim();
              } else if (trimmed.startsWith('data:')) {
                // 累积 data（支持多行 data: 拼接）
                currentData += trimmed.substring(5).trim();
              } else if (trimmed === '') {
                // SSE 事件边界（空行）— 完整事件处理
                if (!currentData) {
                  currentEvent = '';
                  continue;
                }

                if (currentData === '[DONE]') {
                  console.log(`[GraphRAG] Stream done [DONE], total text: ${fullText.length}`);
                  sendSSE({ type: 'done' });
                  return;
                }

                try {
                  const parsed = JSON.parse(currentData);
                  const evt = currentEvent || parsed.Type || parsed.event || '';

                  // ADP V2 文本提取（仅 PascalCase，与 AI 助手一致）
                  const extractDeltaText = (obj) => {
                    return obj.Text
                      || obj.Content?.[0]?.Text
                      || obj.payload?.content?.[0]?.text
                      || obj.content?.[0]?.text
                      || '';
                  };

                  // 完成事件
                  if (evt === 'message.done' || evt === 'response.completed' || evt === 'done') {
                    console.log(`[GraphRAG] Done event: ${evt}, total text: ${fullText.length}`);
                    sendSSE({ type: 'done' });
                    return;
                  }

                  // 错误事件
                  if (evt === 'error') {
                    const errMsg = parsed.Error?.Message || parsed.error?.message || parsed.message || 'ADP错误';
                    console.error(`[GraphRAG] Error event: ${errMsg}`);
                    sendSSE({ type: 'error', error: errMsg });
                  }
                  // text.replace 事件 — 替换全部内容
                  else if (evt === 'text.replace') {
                    const replaceText = extractDeltaText(parsed);
                    if (replaceText && !replaceText.startsWith('{"')) {
                      fullText = replaceText;
                      sendSSE({ type: 'replace', text: replaceText });
                    }
                  }
                  // 增量文本事件（仅这些事件类型包含需要追加的文本，与 AI 助手 line 6032 一致）
                  else if (evt === 'text.delta' || evt === 'content.added' || evt === 'message.added') {
                    const deltaText = extractDeltaText(parsed);
                    if (deltaText) {
                      fullText += deltaText;
                      if (!firstDeltaLogged) {
                        firstDeltaLogged = true;
                        console.log(`[GraphRAG] First text.delta: "${deltaText.substring(0, 120)}" | event: ${evt}`);
                      }
                      sendSSE({ type: 'text', text: deltaText });
                    }
                  }
                  // 其他事件（request_ack, response.created, response.processing, quote_info.added 等）不提取文本
                } catch (e) {
                  // 非 JSON，忽略
                }

                // 重置当前事件
                currentEvent = '';
                currentData = '';
              }
            }
          }

          // 流自然结束（reader done），处理残留数据
          if (currentData && currentData !== '[DONE]') {
            try {
              const parsed = JSON.parse(currentData);
              const deltaText = parsed.Text
                || parsed.Content?.[0]?.Text
                || parsed.payload?.content?.[0]?.text
                || parsed.content?.[0]?.text
                || '';
              if (deltaText && !deltaText.startsWith('{"')) {
                sendSSE({ type: 'text', text: deltaText });
                fullText += deltaText;
              }
            } catch (e) {}
          }

          console.log(`[GraphRAG] Stream ended naturally, total text: ${fullText.length}`);
          sendSSE({ type: 'done' });
        } catch (err) {
          console.error('[GraphRAG] SSE stream error:', err);
          sendSSE({ type: 'error', error: err.message });
        }
      })();

      // 立即返回（SSE 流在后台异步推送）
      return { success: true };
    } catch (e) {
      console.error('[graph:semantic-search] Error:', e);
      const sendSSE = (payload) => {
        try { event.sender.send('graph:sse-event', payload); } catch (err) {}
      };
      sendSSE({ type: 'error', error: e.message });
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('graph:build', async (event, { forceRefresh } = {}) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { stats: { nodeCount: 0 }, error: 'GraphDB 未初始化' };

    try {
      // 非强制刷新时：检查缓存
      if (!forceRefresh) {
        const stats = graphDb.getStats();
        if (stats.nodeCount > 0 && !graphDb.isStale()) {
          const builtAt = graphDb.getBuiltAt();
          if (builtAt) {
            const age = Date.now() - new Date(builtAt).getTime();
            if (age < 24 * 3600 * 1000) {
              console.log('[Graph] Using cached graph, age:', Math.floor(age/3600000), 'hours');
              return { source: 'cache', stats: { ...stats, builtAt } };
            }
          }
        }
      }

      // 检查每日构建限制
      const buildLimit = _checkGraphBuildLimit();
      if (!buildLimit.allowed) {
        return { stats: graphDb.getStats(), error: buildLimit.reason };
      }

      console.log('[Graph] Starting graph build, forceRefresh:', forceRefresh);

      // 调用 ADP 构建
      const summary = _buildGraphSummary();
      const prompt = _buildGraphPrompt(summary);
      console.log('[Graph] Summary: atoms=' + summary.atomCount + ' clusters=' + summary.clusterCount + ' domains=' + Object.keys(summary.domains).length);

      // 标记本次构建已发起（即使后续失败也算一次）
      _recordGraphBuild();

      const graphData = await _callADPForGraph(prompt);

      if (!graphData || !graphData.nodes || graphData.nodes.length === 0) {
        console.warn('[Graph] ADP returned empty data');
        return { stats: graphDb.getStats(), error: 'ADP 返回数据为空，请稍后再试' };
      }

      console.log('[Graph] Writing to DB: nodes=' + graphData.nodes.length + ' edges=' + (graphData.edges?.length || 0));

      // 写入 SQLite
      graphDb.upsertNodes(graphData.nodes);
      graphDb.upsertEdges(graphData.edges || []);

      // 保存体检报告
      if (graphData.health_report) {
        graphDb.saveHealthReport({
          report_type: 'full',
          built_at: new Date().toISOString(),
          node_count: graphData.nodes.length,
          edge_count: (graphData.edges || []).length,
          ...graphData.health_report
        });
      }

      // 保存已构建的知识源 ID（用于增量构建）
      _saveBuiltKnowledgeSnapshot(summary);

      graphDb.clearStale();
      const stats = graphDb.getStats();
      console.log('[Graph] Build complete: nodes=' + stats.nodeCount + ' edges=' + stats.edgeCount);
      return { source: 'adp', stats: { ...stats, builtAt: new Date().toISOString() } };
    } catch (e) {
      console.error('[Graph] Build error:', e);
      return { stats: graphDb.getStats(), error: e.message };
    }
  });

  // 查询构建限制
  ipcMain.handle('graph:build-limit', async () => {
    const limit = _checkGraphBuildLimit();
    const today = new Date().toISOString().split('T')[0];
    const count = parseInt(getSetting('graph_build_count') || '0', 10);
    const stored = getSetting('graph_build_date');
    return {
      allowed: limit.allowed,
      reason: limit.reason || '',
      usedToday: stored === today ? count : 0,
      dailyLimit: GRAPH_BUILD_DAILY_LIMIT,
    };
  });

  // 查询节点
  ipcMain.handle('graph:get-nodes', async (event, filter) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { nodes: [] };
    return { nodes: graphDb.getNodes(filter || {}) };
  });

  // 查询边
  ipcMain.handle('graph:get-edges', async (event, filter) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { edges: [] };
    return { edges: graphDb.getEdges(filter || {}) };
  });

  // 全文搜索
  ipcMain.handle('graph:search', async (event, { query, limit }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { nodes: [] };
    return { nodes: graphDb.searchNodes(query, limit || 20) };
  });

  // 图遍历
  ipcMain.handle('graph:neighbors', async (event, { nodeId, depth }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { nodes: [] };
    return { nodes: graphDb.getNeighbors(nodeId, depth || 1) };
  });

  // 子图
  ipcMain.handle('graph:subgraph', async (event, { nodeId }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { nodes: [], edges: [] };
    return graphDb.getSubgraph(nodeId);
  });

  // 缺口详情
  ipcMain.handle('graph:gap-detail', async (event, { gapId }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return {};
    const node = graphDb.getNodeById(gapId);
    if (!node) return {};

    const profile = _loadProfile();
    const promptText = fs.readFileSync(path.join(__dirname, '..', '..', 'prompts', 'graph_gap.md'), 'utf8')
      .replace('{{gap_detail}}', JSON.stringify(node))
      .replace('{{user_role}}', profile.role || '')
      .replace('{{industries}}', (profile.industries || []).join(','))
      .replace('{{active_projects}}', (profile.active_projects || []).join(','));

    const result = await _callADPForGraph(promptText);
    return result || {};
  });

  // 冲突解决
  ipcMain.handle('graph:conflict-resolve', async (event, { conflictId, action }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { success: false };
    // 标记相关节点健康状态
    if (action === 'keep_both') {
      // 找到冲突边并标记为场景差异
      const edges = graphDb.getEdges({ type: 'conflicts_with' });
      // 更新节点健康状态
      graphDb.updateNode(conflictId, { health: 'healthy', health_detail: { reason: '已确认：场景差异，不冲突' } });
    } else if (action === 'merge') {
      graphDb.updateNode(conflictId, { health: 'healthy', health_detail: { reason: '已合并' } });
    }
    graphDb.clearStale();
    return { success: true };
  });

  // AI 仲裁冲突
  ipcMain.handle('graph:conflict-arbitrate', async (event, { conflictId }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return {};
    const node = graphDb.getNodeById(conflictId);
    if (!node) return {};

    const promptText = fs.readFileSync(path.join(__dirname, '..', '..', 'prompts', 'graph_conflict.md'), 'utf8')
      .replace('{{conflict_detail}}', JSON.stringify(node.health_detail || node));

    const result = await _callADPForGraph(promptText);
    return { resolution: result };
  });

  // 体检报告
  ipcMain.handle('graph:health-report', async () => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { report: null };
    const report = graphDb.getLatestHealthReport();
    return { report };
  });

  // 过时知识复审
  ipcMain.handle('graph:outdated-review', async (event, { nodeId, action }) => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { success: false };
    if (action === 'ignore') {
      graphDb.updateNode(nodeId, { health: 'healthy', health_detail: { reason: '用户确认仍然有效' } });
    } else if (action === 'review') {
      graphDb.updateNode(nodeId, { health: 'healthy', health_detail: { reason: '已复审' } });
    }
    graphDb.clearStale();
    return { success: true };
  });

  // 图谱统计
  ipcMain.handle('graph:stats', async () => {
    const graphDb = ctx.getGraphDb();
    if (!graphDb) return { nodeCount: 0, edgeCount: 0 };
    const stats = graphDb.getStats();
    const builtAt = graphDb.getBuiltAt();
    return { ...stats, builtAt };
  });
}

module.exports = { register };
