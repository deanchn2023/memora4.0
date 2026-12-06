/* UI 稿演示数据：多媒体 → 视频（Code2Video 引导式制片） */

const VIDEO_STEPS = [
  { id: 1, label: '需求访谈', state: '进行中' },
  { id: 2, label: '方案提案', state: '待确认' },
  { id: 3, label: '小样确认', state: '待确认' },
  { id: 4, label: '分镜脚本', state: '待制作' },
  { id: 5, label: '素材生成', state: '待制作' },
  { id: 6, label: '合成质检', state: '待制作' },
  { id: 7, label: '成片交付', state: '待交付' }
];

const INTAKE_QUESTIONS = [
  {
    key: 'purpose', kicker: '方向', title: '这段代码主要用来讲什么？',
    hint: '先定目的，再定讲法。讲解、评审、培训的节奏完全不同。',
    options: ['讲解一个 Hook', '代码评审', '新人上手', '架构演进', '故障复盘']
  },
  {
    key: 'audience', kicker: '受众', title: '谁会是它的观众？',
    hint: '同一个主题，对非前端和对资深工程师，密度要换一套。',
    options: ['非前端工程师', '新人前端', '团队内部', '客户 / 管理层']
  },
  {
    key: 'platform', kicker: '场景', title: '发布在哪，大概多长？',
    hint: '平台决定画幅、节奏和字幕策略。',
    options: ['内部培训 · 60 秒', '视频号 · 90 秒', 'B 站 · 3 分钟', '官网 · 45 秒']
  },
  {
    key: 'style', kicker: '视觉', title: '你希望它看起来更像什么？',
    hint: '不用选具体配色，选一个感觉就行。',
    options: ['IDE 实录', '动态图解', '手绘白板', '科技感']
  },
  {
    key: 'takeaway', kicker: '记忆点', title: '如果观众只记住一句话，你希望是哪句？',
    hint: '可以点一个建议，也可以自己写。',
    options: ['依赖数组不是开关，是声明', '闭包会记住旧值', '一次渲染，一次快照'],
    free: true
  }
];

const CONCEPTS = [
  {
    id: 'A', title: '闭包拿到的，是那一次的快照',
    hook: '这段代码看起来没问题，但它拿到的是旧值。',
    why: '用一次真实渲染把「旧值」变成可看见的画面，反直觉开场最容易留住人。',
    tags: ['反直觉开场', '代码高亮', '6 镜'], cost: 0.42, runtime: 'Remotion + 代码动效'
  },
  {
    id: 'B', title: '依赖数组不是开关',
    hook: '它不是「开 / 关」，而是一份「什么时候重新执行」的声明。',
    why: '先纠正最常见的误解，再建立正确心智模型，适合团队内部培训。',
    tags: ['误区反转', '对比结构', '6 镜'], cost: 0.38, runtime: '动态图解 + 字幕'
  },
  {
    id: 'C', title: '一次竞态请求的自白',
    hook: '两个请求同时回来，为什么后发的先到，画面却错了？',
    why: '用请求视角讲竞态，故事性强，适合故障复盘和客户沟通。',
    tags: ['故事叙事', '时间线动画', '6 镜'], cost: 0.35, runtime: 'AI 图像 + Remotion'
  }
];

const SCENES = [
  { id: 1, title: '反常识开场', duration: 6, narration: '这段代码看起来没问题，但它拿到的是旧值。', visual: '代码高亮 + 计时器', type: 'Remotion', tone: 'a' },
  { id: 2, title: '一次渲染，一次快照', duration: 11, narration: '每一次渲染，都会为这一次的 props 和 state 留下一份快照。', visual: '快照时间线', type: '图解', tone: 'b' },
  { id: 3, title: '闭包如何记住旧值', duration: 13, narration: '回调函数记住的，是它被创建时那一次渲染的变量。', visual: '作用域链动画', type: 'Remotion', tone: 'c' },
  { id: 4, title: '依赖数组不是开关', duration: 10, narration: '依赖数组不是开关，它是一份重新执行的条件声明。', visual: '左右对比卡', type: '图解', tone: 'd' },
  { id: 5, title: '修复前后对比', duration: 12, narration: '把缺失的依赖补上，或者用函数式更新，让逻辑回到正确的快照。', visual: 'Diff 动画', type: '代码动效', tone: 'e' },
  { id: 6, title: '收束', duration: 6, narration: '一次渲染，一次快照。依赖数组，是声明，不是开关。', visual: '金句卡', type: 'Remotion', tone: 'f' }
];

const ASSETS = [
  { id: 'code-1', name: '开场代码高亮', type: '代码动效', cost: 0.04 },
  { id: 'diagram-1', name: '快照时间线', type: '图解', cost: 0.03 },
  { id: 'diagram-2', name: '依赖数组对比', type: '图解', cost: 0.03 },
  { id: 'diff-1', name: '修复前后 Diff', type: '代码动效', cost: 0.04 },
  { id: 'cover-1', name: '封面帧', type: '图像', cost: 0.03 },
  { id: 'tts-1', name: '中文旁白 · 晓晓', type: '配音', cost: 0.12 },
  { id: 'caption-1', name: '字幕轨', type: '字幕', cost: 0.02 },
  { id: 'music-1', name: '轻电子氛围垫乐', type: '配乐', cost: 0.10 }
];

const QA_ITEMS = [
  { id: 'G1', label: '代码事实可追溯', status: 'pass' },
  { id: 'G2', label: '方案与预算已确认', status: 'pass' },
  { id: 'G3', label: '脚本字数匹配时长', status: 'pass' },
  { id: 'G4', label: '分镜完整覆盖脚本', status: 'pass' },
  { id: 'G5', label: '旁白与画面时长匹配', status: 'warn', note: '第 3 镜旁白长 1.2s' },
  { id: 'G6', label: '音画同步检查', status: 'pass' },
  { id: 'G7', label: '成片规格与画幅', status: 'pass' },
  { id: 'G8', label: '标题与发布信息', status: 'warn', note: '标题待最终确认' }
];

const DECISIONS = [
  { time: '10:42', text: '采用方案 A · 反直觉开场' },
  { time: '10:44', text: '旁白音色切换为「晓晓」' },
  { time: '10:46', text: '第 3 镜延长 1.2s，匹配旁白' },
  { time: '10:48', text: '成片规格：16:9 · 1080p' }
];

const VIDEO_PROJECTS = [
  { id: 'v1', title: 'useEffect 依赖数组', meta: 'TypeScript · src/hooks/useUser.ts', status: '生成中', progress: 62, length: '60s', ratio: '16:9', updated: '3 分钟前' },
  { id: 'v2', title: '一次竞态请求的自白', meta: 'TypeScript · src/api/request.ts', status: '已完成', length: '48s', ratio: '9:16', updated: '昨天 18:20' },
  { id: 'v3', title: '缓存穿透图解', meta: 'Go · internal/cache/lru.go', status: '草稿', length: '90s', ratio: '9:16', updated: '11 月 30 日' },
  { id: 'v4', title: '新人上手 Monorepo', meta: 'Shell · scripts/bootstrap.sh', status: '已完成', length: '3:20', ratio: '16:9', updated: '11 月 28 日' }
];

const DECK_RECENTS = [
  { title: '座舱评测体系 V2', meta: '12 页 · 苹果风 · 昨天', status: '已完成', progress: 100 },
  { title: 'AIGC 平台季度复盘', meta: '18 页 · 科技蓝 · 周一', status: '进行中', progress: 64 },
  { title: '研发库产品介绍', meta: '9 页 · 极简白 · 11 月 26 日', status: '已完成', progress: 100 }
];

const DECK_TEMPLATES = [
  { name: '产品发布', tag: '苹果风', tone: 'a' },
  { name: '季度复盘', tag: '数据叙事', tone: 'b' },
  { name: '技术方案', tag: '架构图', tone: 'c' },
  { name: '客户提案', tag: '品牌感', tone: 'd' }
];

const ASSISTANT_OPENERS = {
  1: '先别急着写脚本。回答 5 个问题，我会把方向、结构、成本摆出来，再让你拍板。',
  2: '我按代码和访谈给了 3 个方向。重点看每个方案「为什么有效」，那比标题更重要。',
  3: '这是 15 秒小样。现在改最便宜；等整片生成后再改，成本会高 3–5 倍。',
  4: '分镜是整条视频的合同。点任意一镜，可以只改这一镜，不用整片重来。',
  5: '素材会一项一项生成。每项都有成本，可以随时停，已完成的不会浪费。',
  6: '合成前我会过 8 道质量门。有警告也可以打回对应阶段修。',
  7: '成片在这里。成本、决策记录和导出都在下面，随时可以再来一版。'
};

const QUICK_REPLIES = {
  1: ['为什么要问这些问题？', '直接开始不行吗？'],
  2: ['三个方案有什么区别？', '能混搭吗？'],
  3: ['小样包含什么？', '为什么先做小样？'],
  4: ['能只改一镜吗？', '旁白太长怎么办？'],
  5: ['能暂停吗？', '为什么按项计费？'],
  6: ['质量门都查什么？', '警告要处理吗？'],
  7: ['怎么导出竖版？', '决策记录在哪？']
};

const CANNED = [
  { keys: ['为什么', '问题'], text: '这 5 个答案会直接决定脚本结构、视觉密度和成本。先问清楚，比生成三版再挑便宜。' },
  { keys: ['直接开始'], text: '可以直接出片，那就是「自动驾驶」模式。引导模式多花 1–2 分钟，但每一阶段都能改。' },
  { keys: ['区别', '方案'], text: 'A 用真实 bug 开场，留存最强；B 先纠正「依赖数组=开关」的误解；C 从请求视角讲竞态，适合复盘。' },
  { keys: ['混搭'], text: '可以。比如 A 的开场 + C 的时间线 + B 的收束句，我会把它记成一个新方案。' },
  { keys: ['小样', '包含'], text: '小样包含开场钩子、一个代表镜头、真实音色和音乐垫底，大约 15 秒，用来确认方向。' },
  { keys: ['便宜'], text: '小样只生成 2–3 个镜头，成本约是整片的 1/5。方向错了，损失也小。' },
  { keys: ['一镜'], text: '可以。每一镜都是独立资产，改旁白、换画面、调时长只重跑这一镜。' },
  { keys: ['暂停'], text: '可以。暂停后已完成的素材会保留，恢复时从下一项继续，不会重复计费。' },
  { keys: ['质量门'], text: '查 8 项：代码事实、预算、脚本时长、分镜覆盖、旁白时长、音画同步、规格、发布信息。' },
  { keys: ['警告'], text: '建议处理。警告不阻止合成，但会在成片里留下能感知的问题，比如第 3 镜旁白压画面。' },
  { keys: ['竖版', '导出'], text: '成片默认 16:9。也可以一键导出 9:16 竖版和 1:1 方版，字幕位置会自动重排。' },
  { keys: ['决策'], text: '在成片页下方。换方案、换音色、换合成方式都会留一条记录，方便回溯。' }
];

function fmtMoney(v) { return '¥' + Number(v || 0).toFixed(2); }
