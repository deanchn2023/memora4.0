/**
 * DeckCraft 需求场景模板数据
 *
 * 每个场景覆盖七类约束：内容策略 / 品牌规范 / 版式密度 /
 * 数据与图表 / 输出规格 / 质量校验 / 知识范围。
 * 逻辑与渲染在 deckPresets.js，本文件只放数据。
 */
(function () {
  'use strict';

  const SCENARIOS = [
    {
      key: 'presales',
      labelKey: 'deck.preset.presales',
      zh: {
        topic: '面向客户的 AI 产品/解决方案介绍',
        pages: '12–16 页',
        audience: '客户业务负责人与决策层，兼顾技术评审',
        scene: '客户现场或线上方案介绍、产品宣讲',
        tone: '专业、可信、务实，少空话',
        structure: '问题-方案-收益（客户痛点 → 方案设计 → 价值收益）',
        bullets: 4, chars: 32,
        density: '中密度', ratio: '图 6 : 文 4', cols: 5, rows: 8, white: '25%',
        charts: '先场景图与架构图，再对比表，最后收益看板',
        file: '客户方案-产品名称-YYYYMMDD',
        knowledge: '可引用公开产品资料、行业案例与已授权客户案例',
        online: '允许联网检索公开信息，不引用未授权数据',
        must: '客户痛点、方案定位、核心能力、典型场景、客户收益、实施路径'
      },
      en: {
        topic: 'Customer-facing AI product / solution introduction',
        pages: '12–16 slides',
        audience: 'Client business owners and decision makers, plus technical reviewers',
        scene: 'On-site or online solution pitch',
        tone: 'Professional, credible, pragmatic',
        structure: 'Problem → Solution → Benefit (pain → design → value)',
        bullets: 4, chars: 28,
        density: 'Medium', ratio: '6 image : 4 text', cols: 5, rows: 8, white: '25%',
        charts: 'Scenario and architecture diagrams first, comparison table, benefit dashboard last',
        file: 'proposal-product-YYYYMMDD',
        knowledge: 'Public product materials, industry cases and authorized client cases',
        online: 'Public web search allowed; no unauthorized data',
        must: 'Pain points, positioning, core capabilities, scenarios, client value, rollout path'
      }
    },
    {
      key: 'bid',
      labelKey: 'deck.preset.bid',
      zh: {
        topic: '投标技术方案',
        pages: '20–30 页',
        audience: '评标专家与技术评审组',
        scene: '投标文件技术方案 / 现场答辩',
        tone: '严谨、规范、可核验',
        structure: '金字塔（结论先行，逐层论证）',
        bullets: 5, chars: 36,
        density: '高密度', ratio: '图 5 : 文 5', cols: 6, rows: 10, white: '18%',
        charts: '技术架构图、部署拓扑、里程碑甘特、合规对照表',
        file: '投标技术方案-项目名称-YYYYMMDD',
        knowledge: '仅使用招标文件、我方产品文档与已授权资质材料',
        online: '不联网；所有结论可追溯到招标条款或我方文档',
        must: '技术方案必须包含：需求理解、总体架构、功能清单、技术路线、实施计划、验收标准、运维保障、安全合规、同类案例'
      },
      en: {
        topic: 'Bid technical proposal',
        pages: '20–30 slides',
        audience: 'Bid evaluation experts and technical reviewers',
        scene: 'Written technical proposal / on-site defense',
        tone: 'Rigorous, compliant, verifiable',
        structure: 'Pyramid (conclusion first, layered evidence)',
        bullets: 5, chars: 32,
        density: 'High', ratio: '5 image : 5 text', cols: 6, rows: 10, white: '18%',
        charts: 'Architecture, deployment topology, milestone Gantt, compliance matrix',
        file: 'bid-technical-project-YYYYMMDD',
        knowledge: 'Only tender documents, our product docs and authorized credentials',
        online: 'Offline; every claim traceable to tender clauses or our documents',
        must: 'Technical proposal must include: requirement understanding, architecture, feature list, technical approach, implementation plan, acceptance criteria, O&M, security & compliance, similar cases'
      }
    },
    {
      key: 'project',
      labelKey: 'deck.preset.project',
      zh: {
        topic: '项目阶段沟通与进展汇报',
        pages: '8–12 页',
        audience: '项目组、业务方与协作团队',
        scene: '项目周会 / 阶段评审 / 上线沟通',
        tone: '清晰、直接、以行动项收口',
        structure: '总-分-总（总览 → 分项 → 总结与下一步）',
        bullets: 4, chars: 30,
        density: '中密度', ratio: '图 5 : 文 5', cols: 5, rows: 8, white: '25%',
        charts: '进度条、风险矩阵、问题清单表、里程碑',
        file: '项目沟通-项目名称-YYYYMMDD',
        knowledge: '使用项目文档、会议纪要与任务系统数据',
        online: '不联网；不引用未确认的进度数据',
        must: '大纲必须包含：目标与范围、当前进展、关键成果、风险与问题、下一步计划、需要支持'
      },
      en: {
        topic: 'Project phase update',
        pages: '8–12 slides',
        audience: 'Project team, business owners and partners',
        scene: 'Weekly sync / phase review / launch communication',
        tone: 'Clear, direct, action-oriented',
        structure: 'Overview → details → summary & next steps',
        bullets: 4, chars: 26,
        density: 'Medium', ratio: '5 image : 5 text', cols: 5, rows: 8, white: '25%',
        charts: 'Progress bars, risk matrix, issue table, milestones',
        file: 'project-update-name-YYYYMMDD',
        knowledge: 'Project docs, meeting notes and task-system data',
        online: 'Offline; no unconfirmed progress data',
        must: 'Outline must include: goals & scope, progress, key results, risks & issues, next steps, support needed'
      }
    },
    {
      key: 'exec',
      labelKey: 'deck.preset.exec',
      zh: {
        topic: '面向 CEO 与高管的业务汇报',
        pages: '8–10 页',
        audience: '公司 CEO、高管与董事会决策层',
        scene: '季度/年度经营汇报、董事会、立项决策',
        tone: '结论先行、克制冷峻、一页一结论',
        structure: '金字塔（结论 → 论据 → 行动）',
        bullets: 3, chars: 24,
        density: '低密度', ratio: '图 7 : 文 3', cols: 4, rows: 6, white: '35%',
        charts: 'KPI 卡片、趋势图、对比图、关键数字前瞻',
        file: '高管汇报-主题-YYYYMMDD',
        knowledge: '使用经营数据与经确认的内部口径',
        online: '不联网；敏感数字脱敏',
        must: '一页纸结论先行、少文字多图表；每页一个核心结论；给出决策建议、资源诉求与风险提示'
      },
      en: {
        topic: 'CEO / executive business review',
        pages: '8–10 slides',
        audience: 'CEO, executives and board-level decision makers',
        scene: 'Quarterly / annual review, board meeting, investment decision',
        tone: 'Conclusion-first, restrained and sharp, one message per slide',
        structure: 'Pyramid (conclusion → evidence → action)',
        bullets: 3, chars: 20,
        density: 'Low', ratio: '7 image : 3 text', cols: 4, rows: 6, white: '35%',
        charts: 'KPI cards, trends, comparisons, headline numbers',
        file: 'exec-review-topic-YYYYMMDD',
        knowledge: 'Business data and confirmed internal definitions',
        online: 'Offline; mask sensitive numbers',
        must: 'One-page conclusion first, fewer words and more charts; one key message per slide; decision, resource asks and risks'
      }
    },
    {
      key: 'launch',
      labelKey: 'deck.preset.launch',
      zh: {
        topic: '产品发布主题演讲',
        pages: '10–14 页',
        audience: '媒体、行业观众与潜在客户',
        scene: '发布会舞台、线上直播',
        tone: '有感染力、节奏强、金句收束',
        structure: '对比式（现状痛点 → 目标图景 → 实现路径）',
        bullets: 2, chars: 20,
        density: '低密度', ratio: '图 8 : 文 2', cols: 3, rows: 5, white: '40%',
        charts: '大图、场景渲染、产品截图、关键数字',
        file: '发布会-产品名称-YYYYMMDD',
        knowledge: '使用已发布的对外口径与官方素材',
        online: '不联网；不引用未发布信息',
        must: '发布会风格；核心信息一句话；品牌视觉统一；每页一个记忆点'
      },
      en: {
        topic: 'Product launch keynote',
        pages: '10–14 slides',
        audience: 'Media, industry audience and prospects',
        scene: 'Launch stage, live stream',
        tone: 'Energetic, rhythmic, memorable',
        structure: 'Before → After → Bridge (current pain → future state → path)',
        bullets: 2, chars: 18,
        density: 'Low', ratio: '8 image : 2 text', cols: 3, rows: 5, white: '40%',
        charts: 'Full-bleed images, scenario renders, product shots, hero numbers',
        file: 'launch-product-YYYYMMDD',
        knowledge: 'Published messaging and official assets only',
        online: 'Offline; no unreleased information',
        must: 'Launch style; one-line core message; consistent brand visuals; one memory point per slide'
      }
    },
    {
      key: 'expo',
      labelKey: 'deck.preset.expo',
      zh: {
        topic: '展会现场主题分享 / 展台循环演讲',
        pages: '10–14 页',
        audience: '展会观众、潜在客户、媒体与合作伙伴',
        scene: '展会展台、行业峰会分会场、大屏循环播放',
        tone: '有感染力、口语化、快速抓住注意力',
        structure: '黄金圈（为什么 → 怎么做 → 是什么）',
        bullets: 2, chars: 20,
        density: '低密度', ratio: '图 8 : 文 2', cols: 3, rows: 5, white: '40%',
        charts: '大图、场景渲染、产品实拍、关键数字',
        file: '展会演讲-产品名称-YYYYMMDD',
        knowledge: '使用已发布的对外口径与官方素材',
        online: '不联网；不引用未发布信息',
        must: '30 秒抓住注意力、一个核心记忆点、明确行动号召（展台/二维码/预约演示）'
      },
      en: {
        topic: 'Expo keynote / booth loop talk',
        pages: '10–14 slides',
        audience: 'Expo visitors, prospects, media and partners',
        scene: 'Booth stage, summit breakout room, looped on screen',
        tone: 'Energetic, conversational, attention-grabbing',
        structure: 'Golden circle (why → how → what)',
        bullets: 2, chars: 18,
        density: 'Low', ratio: '8 image : 2 text', cols: 3, rows: 5, white: '40%',
        charts: 'Full-bleed images, scenario renders, product shots, hero numbers',
        file: 'expo-talk-product-YYYYMMDD',
        knowledge: 'Published messaging and official assets only',
        online: 'Offline; no unreleased information',
        must: 'Hook within 30 seconds, one memorable point, clear call to action (booth / QR code / demo booking)'
      }
    },
    {
      key: 'consulting',
      labelKey: 'deck.preset.consulting',
      zh: {
        topic: '咨询项目提案 / 诊断与解决方案',
        pages: '18–24 页',
        audience: '客户高层与项目决策组',
        scene: '咨询提案评审、项目启动会、阶段性汇报',
        tone: '客观、结构化、以洞察驱动',
        structure: '咨询式（现状 → 洞察 → 方案 → 实施 → 收益）',
        bullets: 4, chars: 32,
        density: '中高密度', ratio: '图 5 : 文 5', cols: 6, rows: 8, white: '22%',
        charts: '问题树、MECE 拆解、对标矩阵、实施路线图',
        file: '咨询提案-项目名称-YYYYMMDD',
        knowledge: '客户访谈纪要、行业公开报告与我方方法论',
        online: '允许公开检索并标注来源；客户数据脱敏',
        must: '问题定义、关键洞察、方案选项与取舍、实施路径、价值测算、风险与假设'
      },
      en: {
        topic: 'Consulting proposal / diagnosis and solution',
        pages: '18–24 slides',
        audience: 'Client executives and project decision group',
        scene: 'Proposal review, project kickoff, phase review',
        tone: 'Objective, structured, insight-driven',
        structure: 'Consulting (current state → insight → options → implementation → value)',
        bullets: 4, chars: 28,
        density: 'Medium-high', ratio: '5 image : 5 text', cols: 6, rows: 8, white: '22%',
        charts: 'Issue tree, MECE breakdown, benchmark matrix, implementation roadmap',
        file: 'consulting-proposal-project-YYYYMMDD',
        knowledge: 'Client interview notes, public industry reports and our methodology',
        online: 'Public search allowed with sources; mask client data',
        must: 'Problem definition, key insights, options and trade-offs, implementation path, value estimate, risks and assumptions'
      }
    },
    {
      key: 'training',
      labelKey: 'deck.preset.training',
      zh: {
        topic: '内部培训 / 方法论与实操课程',
        pages: '20–30 页',
        audience: '学员、业务团队或新员工',
        scene: '线下课堂、线上直播培训、工作坊',
        tone: '通俗、循序渐进、案例与练习驱动',
        structure: '总-分-总（学习目标 → 模块讲解 → 练习与总结）',
        bullets: 4, chars: 28,
        density: '中密度', ratio: '图 5 : 文 5', cols: 5, rows: 8, white: '25%',
        charts: '流程图、步骤图、案例对照、练习页',
        file: '培训课程-主题-YYYYMMDD',
        knowledge: '内部课件、SOP 与案例库',
        online: '不联网；内部资料注意保密等级',
        must: '学习目标、知识地图、每章小结、练习与答案、课后行动清单'
      },
      en: {
        topic: 'Internal training / methodology and hands-on course',
        pages: '20–30 slides',
        audience: 'Trainees, business teams or new hires',
        scene: 'Classroom, live online training, workshop',
        tone: 'Plain, step-by-step, case and exercise driven',
        structure: 'Overview → modules → exercises & summary',
        bullets: 4, chars: 24,
        density: 'Medium', ratio: '5 image : 5 text', cols: 5, rows: 8, white: '25%',
        charts: 'Flows, step diagrams, case comparisons, exercise pages',
        file: 'training-topic-YYYYMMDD',
        knowledge: 'Internal courseware, SOPs and case library',
        online: 'Offline; respect internal confidentiality levels',
        must: 'Learning objectives, knowledge map, chapter summaries, exercises with answers, post-course action list'
      }
    },
    {
      key: 'investor',
      labelKey: 'deck.preset.investor',
      zh: {
        topic: '融资路演 / 投资人沟通',
        pages: '10–15 页',
        audience: '投资机构、FA 与战略投资人',
        scene: '路演现场、投资人一对一沟通、Demo Day',
        tone: '自信、数据驱动、增长逻辑清晰',
        structure: '金字塔（机会 → 解法 → 增长 → 团队）',
        bullets: 3, chars: 26,
        density: '中低密度', ratio: '图 6 : 文 4', cols: 4, rows: 6, white: '30%',
        charts: '市场规模、增长曲线、单位经济模型、竞争格局',
        file: '融资路演-公司名称-YYYYMMDD',
        knowledge: '经确认的财务数据与公开市场报告',
        online: '允许公开检索市场数据并标注来源',
        must: '市场机会、产品与壁垒、商业模式、增长数据、团队、融资用途'
      },
      en: {
        topic: 'Fundraising pitch / investor communication',
        pages: '10–15 slides',
        audience: 'VCs, advisors and strategic investors',
        scene: 'Pitch, one-on-one investor meeting, Demo Day',
        tone: 'Confident, data-driven, clear growth logic',
        structure: 'Pyramid (opportunity → solution → growth → team)',
        bullets: 3, chars: 22,
        density: 'Medium-low', ratio: '6 image : 4 text', cols: 4, rows: 6, white: '30%',
        charts: 'Market size, growth curve, unit economics, competitive landscape',
        file: 'fundraising-company-YYYYMMDD',
        knowledge: 'Confirmed financials and public market reports',
        online: 'Public market data allowed with sources cited',
        must: 'Market opportunity, product and moat, business model, growth metrics, team, use of funds'
      }
    },
    {
      key: 'review',
      labelKey: 'deck.preset.review',
      zh: {
        topic: '项目 / 战役复盘',
        pages: '10–14 页',
        audience: '项目组、业务负责人与管理层',
        scene: '复盘会、季度总结、经验沉淀',
        tone: '坦诚、事实导向、聚焦改进',
        structure: 'STAR（情境 → 任务 → 行动 → 结果）',
        bullets: 4, chars: 30,
        density: '中密度', ratio: '图 5 : 文 5', cols: 5, rows: 8, white: '25%',
        charts: '时间线、结果对比、问题归因、改进清单',
        file: '复盘-项目名称-YYYYMMDD',
        knowledge: '项目数据、会议纪要与用户反馈',
        online: '不联网；数据脱敏',
        must: '目标与结果对比、关键动作、做对了什么/没做好的、根因、可复用经验、改进项与负责人'
      },
      en: {
        topic: 'Project / campaign retrospective',
        pages: '10–14 slides',
        audience: 'Project team, business owners and management',
        scene: 'Retrospective, quarterly wrap-up, lessons learned',
        tone: 'Candid, fact-based, improvement-focused',
        structure: 'STAR (situation → task → action → result)',
        bullets: 4, chars: 26,
        density: 'Medium', ratio: '5 image : 5 text', cols: 5, rows: 8, white: '25%',
        charts: 'Timeline, result comparison, root-cause analysis, improvement list',
        file: 'retrospective-project-YYYYMMDD',
        knowledge: 'Project data, meeting notes and user feedback',
        online: 'Offline; mask sensitive data',
        must: 'Goals vs results, key actions, what worked / what did not, root causes, reusable lessons, owners for improvements'
      }
    },
    {
      key: 'talk',
      labelKey: 'deck.preset.talk',
      zh: {
        topic: '行业主题演讲 / 内部分享',
        pages: '15–20 页',
        audience: '行业听众、客户或内部同事',
        scene: '峰会演讲、技术分享、培训课堂',
        tone: '自然、有观点、案例驱动',
        structure: 'SCQA（提出问题 → 拆解 → 给出方法）',
        bullets: 3, chars: 28,
        density: '中密度', ratio: '图 6 : 文 4', cols: 4, rows: 7, white: '28%',
        charts: '示意图、案例图、流程图、金句页',
        file: '演讲-主题-YYYYMMDD',
        knowledge: '使用公开资料、案例与我方白皮书',
        online: '允许联网检索公开资料并标注来源',
        must: '每页一个观点；演讲者备注写完整讲稿；案例与观点一一对应'
      },
      en: {
        topic: 'Industry keynote / internal sharing',
        pages: '15–20 slides',
        audience: 'Industry audience, clients or colleagues',
        scene: 'Summit talk, tech sharing, training',
        tone: 'Natural, opinionated, case-driven',
        structure: 'SCQA (question → breakdown → method)',
        bullets: 3, chars: 24,
        density: 'Medium', ratio: '6 image : 4 text', cols: 4, rows: 7, white: '28%',
        charts: 'Diagrams, case visuals, flows, quote slides',
        file: 'talk-topic-YYYYMMDD',
        knowledge: 'Public materials, cases and our whitepapers',
        online: 'Public search allowed with sources cited',
        must: 'One idea per slide; complete speaker notes; cases mapped to ideas'
      }
    }
  ];

  window.DeckPresetsData = { SCENARIOS };
})();
