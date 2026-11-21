// ============================================================
// classifier.js - 零拷贝归档分类规则引擎（主进程，纯函数、可单测）
//
// 输入：待整理文件（含名称/大小/类型，可选 hash）、已知客户（来自目标库目录）、
//       已在库文档（按 hash 去重用）、config（libraryRoot / taxonomy）。
// 输出：归档计划（不落盘）：
//   - primary：最佳归类（轴 axis、相对路径段 segments、置信度、命中原因）
//   - links ：其他同样成立的归类（apply 时建 symlink，不复制）
//   - status：move（需移动主文件）/ link-only（库内已存在同 hash，仅补链接）/
//             unmatched（信号不足，进入待分类，默认不勾选）
//
// 设计原则：只给“建议 + 置信度 + 原因”，由用户在评审页确认/改目标，绝不盲移。
// ============================================================

const DEFAULT_CONFIG = {
  libraryRoot: '',          // 目标库（已分类），例如 ~/Documents/客户
  sourceRoot: '',           // 待整理的散乱文件夹（归档引擎源）
  linkMode: 'symlink',      // symlink | hardlink | alias
  sourceAction: 'move',     // move | link-keep | move-backup
  authorizedRoots: [],      // NP2: 授权目录集合（libraryRoot 运行时自动纳入）
  blockDirs: [],            // 用户自定义“拦截目录”绝对路径（遍历剪枝、绝不处理）
  pruneDirNames: [],        // 用户自定义“剪枝目录名”（同名目录遍历时跳过）
  folderModeThreshold: 12,  // 目录下“不可见名知意”文件超过该数量 → 按文件夹整体处理
  schedule: { enabled: true, mode: 'daily', times: ['09:00', '12:00', '15:00', '18:00'] },
  taxonomy: {
    // 项目阶段轴
    projectStages: ['售前', '售中', '交付', '售后', '方案', '需求', '代码', '报价', 'SOW', 'Proposal', '会议素材'],
    // 产品轴文档类型
    productStages: ['需求', '设计', '产品开发计划', '帮助手册', '数据字典'],
    // 方案/通用资产轴（root + 分类）
    solutionRoot: '通用资产',
    solutionCategories: ['方案库', '产品资料', '报价', '商务', '营销素材', '会议素材', '待分类'],
  },
};

// 已知客户目录名 → 额外英文/别名关键词（目录本身也会参与匹配）
const CUSTOMER_ALIAS_EXTRA = {
  '宝马': ['bmw'],
  '沃尔沃': ['volvo'],
  '一汽大众': ['faw-vw', 'fawvw'],
  '东风日产': ['nissan', 'dongfeng nissan'],
  '东风集团': ['dongfeng'],
};

// 项目阶段规则（有序，先命中优先）
const STAGE_RULES = [
  { stage: '售前', kw: ['proposal', 'pre-sale', 'presale', '售前', 'workshop', 'clevel', 'c-level', '客户旅程'] },
  { stage: 'SOW', kw: ['sow', '工作说明书'] },
  { stage: '报价', kw: ['price', 'quote', 'quotation', '报价', '价格'] },
  { stage: '需求', kw: ['requirement', 'prd', '需求', 'lca', '数据收集', 'data collect', 'datasheet'] },
  { stage: '方案', kw: ['方案', 'architecture', '架构', '中台', 'solution', '整体介绍'] },
  { stage: '会议素材', kw: ['录屏', '录音', '截屏', '截图', 'screenshot', 'screen recording', '会议', 'meeting'] },
  { stage: '商务', kw: ['发票', 'invoice', '申请', '合同', 'contract'] },
];

// 产品识别：产品名关键词
const PRODUCT_RULES = [
  { product: 'iDA', kw: ['ida', 'data agent', 'dataagent'] },
];

// 产品轴文档类型
const PRODUCT_STAGE_RULES = [
  { stage: '需求', kw: ['需求', 'prd', 'requirement', '数据收集', 'lca'] },
  { stage: '设计', kw: ['设计', 'design'] },
  { stage: '产品开发计划', kw: ['计划', 'plan', 'roadmap'] },
  { stage: '帮助手册', kw: ['手册', 'help', 'guide'] },
  { stage: '数据字典', kw: ['数据字典', 'dictionary', '字段'] },
  { stage: '方案', kw: ['方案', '介绍', '架构', '矩阵', '关系'] },
  { stage: '报价', kw: ['价格', '报价', 'price', 'quote'] },
];

// 通用资产 / 方案轴分类规则（有序）
const SOLUTION_RULES = [
  { cat: '方案库', kw: ['方案', 'proposal', 'solution', '架构', '中台', '知识运营', '营销全场景', '全链路', '整体介绍', '介绍'] },
  { cat: '产品资料', kw: ['产品', 'ida', 'data agent', '矩阵'] },
  { cat: '报价', kw: ['价格', '报价', 'price', 'quote'] },
  { cat: '商务', kw: ['发票', '申请', 'invoice', '合同'] },
  { cat: '营销素材', kw: ['一客一策', '配音', '海报', '营销素材', '音乐'] },
  { cat: '会议素材', kw: ['录屏', '录音', '截屏', '截图', 'screenshot', '录屏'] },
];

function lower(s) { return String(s || '').toLowerCase(); }

function firstMatch(name, rules) {
  for (const r of rules) {
    const hit = r.kw.find(k => name.includes(lower(k)));
    if (hit) return { value: r.stage || r.cat || r.product, hit };
  }
  return null;
}

function allMatches(name, rules) {
  const out = [];
  for (const r of rules) {
    for (const k of r.kw) {
      if (name.includes(lower(k))) { out.push(r.stage || r.cat || r.product); break; }
    }
  }
  return [...new Set(out)];
}

/** 识别客户：优先目录名直接命中，其次别名表 */
function matchCustomer(name, customers) {
  for (const c of customers) {
    const names = [c.name, ...(CUSTOMER_ALIAS_EXTRA[c.name] || [])].map(lower);
    const hit = names.find(n => n && name.includes(n));
    if (hit) return { name: c.name, hit };
  }
  return null;
}

/**
 * 为单个文件生成归类建议。
 * customers: [{name}]
 * 返回 {primary, links:[{axis,segments,confidence,reasons,label}]}
 */
function suggest(file, customers) {
  const name = lower(file.name);
  const reasons = [];
  const links = [];

  const customer = matchCustomer(name, customers);
  const stage = firstMatch(name, STAGE_RULES);
  const prodRule = PRODUCT_RULES.find(p => p.kw.some(k => name.includes(lower(k))));
  const prodStage = firstMatch(name, PRODUCT_STAGE_RULES);
  const solution = firstMatch(name, SOLUTION_RULES);

  // ---- 候选 A：客户/项目阶段轴 ----
  let customerCand = null;
  if (customer) {
    reasons.push('customer:' + customer.hit);
    const segments = [customer.name];
    // Workshop 归为客户下的项目
    if (name.includes('workshop') || name.includes('clevel') || name.includes('c-level')) {
      segments.push('C-Level Workshop');
    }
    const stageVal = stage ? stage.value : '未分类';
    if (stage) reasons.push('stage:' + stage.hit);
    segments.push(stageVal);
    customerCand = {
      axis: 'customer', segments,
      confidence: stage ? 'high' : 'medium',
      reasons: ['customer:' + customer.hit].concat(stage ? ['stage:' + stage.hit] : []),
    };
  }

  // ---- 候选 B：产品轴 ----
  let productCand = null;
  if (prodRule) {
    reasons.push('product:' + prodRule.product);
    const segments = ['产品资料', prodRule.product, prodStage ? prodStage.value : '综合'];
    if (prodStage) reasons.push('pstage:' + prodStage.hit);
    productCand = {
      axis: 'product', segments,
      confidence: prodStage ? 'high' : 'medium',
      reasons: ['product:' + prodRule.product].concat(prodStage ? ['pstage:' + prodStage.hit] : []),
    };
  }

  // ---- 候选 C：通用资产 / 方案轴 ----
  let solutionCand = null;
  if (solution) {
    reasons.push('solution:' + solution.hit);
    solutionCand = {
      axis: 'solution', segments: [DEFAULT_CONFIG.taxonomy.solutionRoot, solution.value],
      confidence: 'medium', reasons: ['solution:' + solution.hit],
    };
  }

  // ---- 选主：客户轴 > 产品轴 > 方案轴；都没有则 unmatched ----
  let primary;
  if (customerCand) primary = customerCand;
  else if (productCand) primary = productCand;
  else if (solutionCand) primary = solutionCand;
  else {
    primary = {
      axis: 'unmatched',
      segments: [DEFAULT_CONFIG.taxonomy.solutionRoot, '待分类'],
      confidence: 'low', reasons: [],
    };
  }

  // ---- 多轴链接：其余成立且与主不同轴的候选都建 symlink ----
  [customerCand, productCand, solutionCand].forEach(c => {
    if (c && c.axis !== primary.axis) links.push(c);
  });
  // 客户轴主文件若同时是明确报价/产品资料，补一条通用资产链接
  if (primary.axis === 'customer' && solutionCand &&
      !links.some(l => l.axis === 'solution')) links.push(solutionCand);

  return { primary, links: dedupeLinks(links, primary), reasons: [...new Set(reasons)] };
}

function segKey(c) { return c.axis + ':' + c.segments.join('/'); }
function dedupeLinks(links, primary) {
  const seen = new Set([segKey(primary)]);
  const out = [];
  for (const l of links) {
    const k = segKey(l);
    if (seen.has(k)) continue;
    seen.add(k); out.push(l);
  }
  return out;
}

/**
 * 生成整批归档计划。
 * files: [{name,size,type,fullPath（可选）,hash（可选）}]
 * customers: [{name}]
 * docs : 已在库文档视图（需含 hash / paths / primaryPath），用于 link-only 判定
 */
function buildPlan(files, customers, docs) {
  const items = [];
  const byHash = new Map();
  (docs || []).forEach(d => { if (d.hash) byHash.set(d.hash, d); });

  for (const file of files) {
    const { primary, links, reasons } = suggest(file, customers);
    const existing = file.hash ? byHash.get(file.hash) : null;
    const unmatched = primary.axis === 'unmatched';
    const status = existing ? 'link-only' : (unmatched ? 'unmatched' : 'move');

    items.push({
      key: (file.hash || 'nohash') + '|' + (file.fullPath || file.name),
      source: file.fullPath || '',
      name: file.name, type: file.type, size: file.size || 0, hash: file.hash || '',
      existingDocId: existing ? existing.id : null,
      existingPrimary: existing ? existing.primaryPath : null,
      primary, links, status, reasons,
      selected: existing ? !!links.length : !unmatched && primary.confidence !== 'low',
    });
  }

  const summary = {
    total: items.length,
    move: items.filter(i => i.status === 'move').length,
    linkOnly: items.filter(i => i.status === 'link-only').length,
    unmatched: items.filter(i => i.status === 'unmatched').length,
    high: items.filter(i => i.primary.confidence === 'high').length,
  };
  return { items, summary };
}

module.exports = {
  DEFAULT_CONFIG,
  buildPlan,
  suggest,
  matchCustomer,
};
