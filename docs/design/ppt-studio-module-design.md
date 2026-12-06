# 「优Deck」模块设计方案（PPT Studio）

> 目标模块：Memora `memoravault` 的「保险箱」视图 → 替换为「优Deck」PPT 生成模块
> 参考实现：OpenDesign（`design-templates/`、`skills/pptx*`、`skills/ppt-keynote`、`skills/pptx-html-fidelity-audit`）
> 文档状态：设计稿 v2 · 2026-11-29
> v2 变更：吸收「模板驱动混合生成」架构（克隆 / 填槽 / 动态三轨）；拆解与生成全部交给 dsh / 豆包执行，模块侧不写解析与排版算法。

---

## 1. 一句话定义

用户上传一份 PPT 模板，由 dsh 或豆包把它拆解成「模板资产包」；用户再上传素材、写下 query，系统调用同一个 CLI 按模板资产包组装出一份新的 PPTX。

**优Deck 本质是一个 Skill 资产包 + 一个任务运行时，不是自研的 PPT 引擎。**

---

## 2. 模块命名

**已定：优Deck**（内部标识 `deck`，i18n key `nav.deck`，英文 "YouDeck"）。

- 优点：品牌感强、容易记，不与「文档库」混淆。
- 注意：导航栏其他项都是 2 个汉字，「优Deck」视觉上会宽一些。接受这种"主推模块更突出"的效果；若后续觉得拥挤，导航可只写「Deck」，模块标题仍用「优Deck」。

---

## 3. 现状与替换策略

现状（`memoravault`）：

- 视图切换：`src/index.html` 的 `.view-tabs` → `data-view="vault"`，i18n `nav.safe`
- 视图容器：`#vaultView`，结构为 `.vault-topbar` + `.vault-body` + `.vault-list`
- 样式：`src/styles/vault.css`，进入保险箱时 `body.vault-mode` 会隐藏知识/资产/洞察三个 tab
- 数据：保险箱内有用户加密笔记与文件，**不能删**

替换策略（关键决策）：

1. 导航项「保险箱」改为「优Deck」，`data-view` 从 `vault` 改为 `deck`。
2. **保险箱暂时隐藏，不提供新入口**——用户确认该功能没有用起来。`#vaultView`、`vault.css`、加密数据与 IPC 全部保留但不可达，后续需要恢复时只需把导航项加回来。
3. `body.vault-mode` 的"隐藏探索类 tab"行为**不要**复制到 `deck-mode`，优Deck 与知识/资产是并列关系。
4. 新增 `src/styles/deck.css`，从 `vault.css` 继承顶栏、卡片、滚动容器的写法，保证视觉一致。

---

## 4. 设计原则

1. **模板驱动，不从零画。**先有模板资产，再谈生成；禁止让模型自由发挥整页排版。
2. **静态克隆优先。**封面、封底、章节页、固定 Logo 直接复制原页，只替换文本。
3. **填槽优先于生成。**有原生文本框/表格的页，按槽位写入，不重新绘制。
4. **容量红线前置。**大纲阶段就按 `capacity_limits` 判断，超限直接拆页，不等到渲染后补救。
5. **Agent 负责理解与编排，确定性工具负责落地。**拆解、路由、生成全部由 dsh / 豆包执行；模块代码不写 PPT 解析器、布局引擎或坐标算法。

> 对「不要写代码处理」的落地解释：模块业务代码只做 IPC、任务状态、存储、UI。
> 克隆页、填槽、导出图片这类确定性动作，作为 **Skill 内的工具脚本**由 agent 调用，属于"给 agent 的工具"，不是模块自研算法。

---

## 5. 信息架构

```
优Deck（deck）
├── 模板库（默认页）
│   ├── 内置模板（Builtin，只读）
│   └── 我的模板（Uploaded，可删/可重拆）
│       └── 点击卡片 → 模板详情（P0）
├── 生成工作台
│   ├── 步骤 1 选模板
│   ├── 步骤 2 传素材（图片/文档/表格，可多选）
│   ├── 步骤 3 写 query（页数、受众、语气、必须包含的要点）
│   └── 步骤 4 生成 → 进度 → 预览/下载
└── 任务历史（最近 20 条，可重试/复制参数）
```

入口：顶栏右侧主按钮「＋ 新建演示」，模板卡片 hover 出现「用此模板生成」。

---

## 6. UI 设计（与 Memora 保持一致）

### 6.1 视觉基线

直接复用 Memora 现有令牌，不引入新色板：

| 用途 | 变量 | 说明 |
|---|---|---|
| 页面底 | `--bg-secondary` | 与 vault 视图一致 |
| 顶栏 | `--bg-glass` + `backdrop-filter: blur(20px) saturate(180%)` | 与 vault 顶栏一致 |
| 卡片 | `--bg-card`、`--radius-md`、`--shadow-xs` | 模板卡片 |
| 悬浮 | `--shadow-sm` / `--shadow-md` | 卡片 hover |
| 文本 | `--text-primary` / `--text-secondary` | 标题/副标题 |
| 描边 | `--border-light` | 0.5px 分割线 |

字体、圆角、间距全部沿用 `.vault-*` 与 `.btn` 的既有值，不新增字号档位。

### 6.2 模板库（默认页）

```
┌──────────────────────────────────────────────────────────────────┐
│ 优Deck                                    [搜索模板]  [＋ 新建演示] │  ← 毛玻璃顶栏
├──────────────────────────────────────────────────────────────────┤
│ 内置模板                                                          │
│ ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐                      │
│ │ 缩略图  │ │ 缩略图  │ │ 缩略图  │ │ 缩略图  │   ← 16:9 卡片      │
│ │ 商务提案 │ │ 产品发布 │ │ 学术汇报 │ │ 极简黑白 │                  │
│ │ 12 页   │ │ 10 页   │ │ 18 页   │ │ 8 页    │                  │
│ └────────┘ └────────┘ └────────┘ └────────┘                      │
│                                                                  │
│ 我的模板                                        [上传 PPTX 生成]   │
│ ┌────────┐ ┌────────┐ ┌────────┐                                 │
│ │ + 上传  │ │ 我的模板1│ │ 我的模板2│                                │
│ └────────┘ └────────┘ └────────┘                                 │
└──────────────────────────────────────────────────────────────────┘
```

- 卡片：`aspect-ratio: 16/9` 缩略图 + 名称 + 页数 + 风格标签（2 个）。
- 整卡可点击 → 模板详情；hover 上浮 2px + `--shadow-sm`。
- 空态（我的模板为空）：虚线卡片「上传一份 PPT，拆解成你的模板」。
- 加载态：骨架卡片，不转圈。
- 拆解失败：卡片进入"待修复"态，副文案给出原因（文件加密/母版缺失）。

### 6.3 模板详情（P0，点击查看）

- 顶部：模板名 + 来源标签（内置/我上传）+ 操作（用此生成 / 重新拆解 / 删除）。
- 主体：大图预览（16:9）+ 底部缩略图条，左右方向键翻页。
- 右侧信息栏（240px）：
  - 页型清单：封面/目录/章节/两栏/图文/对比表/架构图/结尾
  - 每类页型标注生成轨道：克隆 / 填槽 / 动态
  - 主题色 5 个色块、字体对、栅格列数
  - 容量红线摘要（如"对比表最多 4 列 × 5 行"）
- 内置模板不显示「删除」「重新拆解」。

### 6.4 生成工作台

单页四段式，不跳页：

```
┌─────────────────────────────────────────────────────────────┐
│ ← 返回模板库        用「商务提案」生成            [生成 PPT]  │
├─────────────────────────────────────────────────────────────┤
│ ① 模板       [缩略图 120×68] 商务提案 · 12 页 · 可换          │
│ ② 素材       [＋ 上传图片/文档/表格]  已选 3 个 · 可拖拽排序   │
│ ③ 需求       ┌───────────────────────────────────────────┐  │
│              │ 给谁看、多少页、想讲什么、必须包含哪些数据   │  │
│              └───────────────────────────────────────────┘  │
│ ④ 预览       生成后逐页缩略图 + 单页大图；[下载 PPTX] [重新生成]│
└─────────────────────────────────────────────────────────────┘
```

- 生成中：顶部细进度条 + 逐页状态（"第 3/12 页 · 填槽"），可取消。
- 失败：保留已生成页，提供「从第 N 页继续」。
- 下载：`.pptx` 单一格式，不提供 PDF。

### 6.5 与 Memora 的融合点

- 顶栏结构、玻璃拟态、卡片圆角、按钮 `btn primary small` / `vault-btn ghost` 全部复用。
- 动效遵循 Memora 既有节奏：进入 200ms、退出 140ms，`cubic-bezier(0.23,1,0.32,1)`；不做整页跳转。
- 列表区域固定高度、内部滚动，不拉长页面。
- 所有文案走 `i18n.js`：新增 `nav.deck`、`deck.*` 一组 key，中英先行。

---

## 7. 技术方案

### 7.1 职责边界

| 角色 | 负责 | 不负责 |
|---|---|---|
| dsh / 豆包 CLI | 拆解模板、生成大纲、选择轨道、调用工具、渲染自检 | 不负责最终坐标计算（由工具脚本算） |
| Skill 内工具脚本 | 克隆指定页、写入槽位、导出图片、检测溢出 | 不做语义理解、不做内容创作 |
| 模块代码（Electron） | IPC、任务队列、状态推送、存储、UI | **不写** PPT 解析器、布局引擎、坐标算法 |

### 7.2 Skill 资产结构（模板资产包）

```
skills/youdeck/
├── SKILL.md                     # 总控：工作流、页面原型标准、轨道选择规则
├── templates/
│   ├── registry.json            # 模板索引：id、风格标签、适用场景、母版路径
│   └── <template-id>/
│       ├── base.pptx            # 原生母版（克隆与 Logo 复用的母体）
│       ├── tokens.json          # 主色/辅色/字体/字号层级/安全边距/圆角
│       ├── previews/*.png       # 页面缩略图
│       └── components/*.json    # 每类页面的组件描述
└── scripts/
    ├── clone_slide.py           # 克隆指定页并替换文本
    ├── fill_slots.py            # 按槽位写入文本/表格
    ├── render_preview.py        # 导出图片
    └── check_overflow.py        # 溢出与越界检测
```

- `registry.json` 只记索引，运行时只加载选中那一套，避免上下文膨胀。
- 模板资产与 OpenDesign `design-templates/<name>/` 同构，便于后续互换。

### 7.3 模板拆解流程（agent 主导）

```
上传 pptx
  → 解压到工作目录（agent 调工具）
  → dsh/豆包读取母版/版式/主题 + 页面截图
  → 产出：tokens.json + components/*.json + registry 条目
  → schema 校验 + 试克隆 1 页
  → 入库，生成缩略图
```

- 豆包：`-p` 非交互 + `--permission-mode always_allow`，可读文件、可跑脚本，支持 `--resume` 续跑。
- dsh：JSON-RPC over stdio，支持 `session/prompt` 与子代理事件，适合长步骤拆解。
- 首选 dsh（结构化强、长会话），豆包作为回退与视觉理解补充。
- **隐私提示**：模板内容会随 CLI 请求发往对应云端。公司模板需确认符合安全策略后再上传。

### 7.4 三轨生成流程（核心）

| 轨道 | 适用页型 | 执行方式 | 一致性 |
|---|---|---|---|
| `direct_clone` | 封面、封底、章节页、固定 Logo | 克隆原页，只替换标题/副标题/日期/章节名 | 最高 |
| `slot_fill` | 目录、公司介绍、对比表、项目计划 | 克隆版式页，按 `slots` 精准写入文本框/表格 | 高 |
| `dynamic` | 架构图、流程图、随方案变化的图表 | 空白内容页（保留页眉页脚/Logo）+ tokens 色板字体 + 布局约束 | 中 |

运行时严格四步：

1. 选模板，只加载该模板的 `tokens.json` + `components/` 摘要。
2. 生成受约束大纲，每页显式标注 `archetype`，并遵守 `capacity_limits`；超限在大纲阶段拆页。
3. 三轨路由执行：能克隆就克隆，有槽位就填槽，只有无法固定的图形才走动态。
4. 组装后批量渲染图片自检；溢出/遮挡则自动调字号或拆页重试一次。

### 7.5 组件描述文件

每个 `components/<archetype>.json`：

| 字段 | 作用 | 示例 |
|---|---|---|
| `archetype` | 标准页面原型，供大纲匹配 | `comparison_table` |
| `render_mode` | 生成轨道 | `slot_fill` |
| `source_slide_index` | 在原 base.pptx 中的页码 | `7` |
| `when_to_use` | 语义路由依据 | 产品对比、方案优劣势、竞品分析 |
| `slots` | 可替换文本框/表格及其结构 | `title`、`col_headers`、`rows` |
| `capacity_limits` | 防溢出硬约束 | 最多 4 列 × 5 行；单元格 ≤ 20 字 |

标准原型：`cover`、`toc`、`divider`、`company_intro`、`architecture`、`comparison_table`、`project_plan`、`ending`。

### 7.6 数据模型

```ts
interface TemplateEntry {
  id: string; name: string; source: 'builtin' | 'uploaded';
  styleTags: string[]; scenarios: string[]; slideCount: number;
  basePptx: string; previews: string[]; updatedAt: number;
}

interface TemplateTokens {
  colors: { primary: string; secondary: string; accent: string; bg: string; text: string; muted: string };
  fonts: { heading: string; body: string };
  typeScale: Record<string, number>;
  safeMargin: { top: number; right: number; bottom: number; left: number };
  radius: number;
}

interface GenerationJob {
  id: string; templateId: string; query: string; materialIds: string[];
  status: 'queued' | 'running' | 'done' | 'failed';
  pages: Array<{
    index: number; archetype: string; renderMode: 'direct_clone' | 'slot_fill' | 'dynamic';
    status: 'pending' | 'done' | 'failed'; preview?: string; note?: string;
  }>;
  outputPath?: string; agent: 'dsh' | 'doubao';
  startedAt: number; finishedAt?: number; error?: string;
}
```

存储：`userData/deck/{templates,jobs,materials}/`，元数据沿用 Memora 现有 JSON 存储方式，不引入 sqlite。

### 7.7 任务与并发

- 模板拆解：同一时间 1 个，避免 CLI 与文件写冲突。
- 生成：页面分析可并行（上限 3），但写入同一 `pptx` 必须串行合并。
- 每个任务一个独立工作目录，结束后清理临时明文；失败保留现场供重试。
- CLI 进程由主进程管理，支持取消（杀进程组）与超时（默认 10 分钟）。

### 7.8 IPC 面

```
deck:list-templates      → TemplateEntry[]
deck:get-template        (id) → { entry, tokens, components }
deck:import-template     (filePath) → { jobId }
deck:template-status     (jobId) → { status, progress, error? }
deck:delete-template     (id)
deck:generate            ({ templateId, query, materialIds }) → { jobId }
deck:generate-status     (jobId) → GenerationJob
deck:cancel              (jobId)
deck:download            (jobId) → { path }
```

主进程模块（薄封装，不含算法）：

```
main-process/deck/
├── index.js        # registerDeckIPC(deps)
├── cli-runner.js   # 启动 dsh/doubao、流式解析、取消/超时
├── jobs.js         # 任务队列与状态机
└── store.js        # templates/jobs/materials 持久化
```

渲染层 `src/scripts/deck/*.js`，单文件 ≤ 500 行。

---

## 8. 可复用的 OpenDesign 资产

| OpenDesign 资产 | 复用方式 |
|---|---|
| `design-templates/AGENTS.md` 的模板契约 | 模板资产包按同构目录组织（`SKILL.md` + `assets/` + 示例） |
| 272 个 `html-ppt-*` 与 116 个 `design-templates` | 首发挑 6–8 套做内置；视觉签名与页型直接参考 |
| `skills/ppt-keynote` | Keynote 式一屏一卡、左右键切换的预览交互 |
| `skills/pptx-html-fidelity-audit` | 自检清单：页脚溢出、内容裁切、斜体丢失、间距节奏 |
| `skills/nanobanana-ppt` | "文档 → 大纲 → 配图" 的流程编排 |
| Deck preview navigation contract | 预览区键盘翻页（←/→/Home/End） |

注意：OpenDesign 模板是 HTML 优先，本模块是 PPTX 优先。复用**版式规则与视觉规范**，不复用其渲染管线。

---

## 9. 分期计划

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | 模板库 + 模板详情 + 6 套**占位模板** + 选模板生成（克隆/填槽为主） | 生成可打开、无溢出的 12 页 PPTX |
| P1 | 上传 PPTX → 拆解 → 入库/预览 | 5 份不同风格模板拆解成功率 ≥ 80% |
| P2 | 动态轨（架构图/流程图）+ 渲染自检 + 素材配图 | 复杂页不越界、不遮挡 Logo |
| P3 | 任务历史、从第 N 页继续 | 失败可恢复，不丢已生成页 |

P0 内置的 6 套**只提供占位符**：占位缩略图 + 页型骨架 + 空槽位，不含真实 `base.pptx`。真实模板由用户上传后经豆包拆解生成；模块只负责把设计好的 prompt 与资产路径交给 CLI。六套占位命名：商务提案、产品发布、学术汇报、极简黑白、科技深色、项目复盘。

---

## 10. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 模板/素材经 dsh/豆包处理 | 低 | 两者均走火山模型，符合公司安全策略；仍按公司规范处理敏感资料 |
| 克隆页依赖母版主题/字体 | 中 | `base.pptx` 与 tokens 一起存；生成时校验字体可用性 |
| 模型幻觉坐标 | 中 | 坐标一律由 `fill_slots.py` 计算，模型只给内容与槽位名 |
| 文字溢出/遮挡 Logo | 中 | `capacity_limits` 前置 + `check_overflow.py` 后置，失败自动拆页重试一次 |
| 系统缺 LibreOffice | 中 | 启动检测；缺失时跳过预览，只出 pptx |
| dsh/豆包 单次超时 | 中 | 分步调用（拆解/大纲/逐页）+ `--resume` 续跑 |
| 保险箱入口消失引发困惑 | 低 | 发布说明注明"保险箱暂时隐藏，数据保留" |

---

## 11. 已确认决策

1. 命名：**优Deck**。
2. 保险箱：**暂时隐藏**，不提供新入口；代码与数据保留。
3. 导出：**只出 PPTX**，不做 PDF。
4. 内置模板：**6 套占位符**，P0 不含真实 pptx；真实模板由用户上传后经豆包拆解。
5. 模板卡片**可点击查看详情**，详情页进 P0。
6. 拆解与生成**全部由 dsh / 豆包执行**，模块侧不写解析与排版算法。
7. dsh / 豆包均使用**火山模型**，不涉及数据外传。

## 11.1 仍待确认

1. 预览缩略图是否接受首次生成时惰性产出（省时间）。
2. P0 是否需要在占位模板上提供「示例页型」静态预览（不调用 CLI）。

---

## 12. 配套交付物

- CLI 任务 Prompt 规范：`docs/design/youdeck-prompts.md`（模板拆解 / 大纲 / 三轨组装 / 自检）
- 高保真 UI 原型：`docs/design/prototypes/youdeck-ui.html`（模板库 / 模板详情 / 生成工作台，可直接用浏览器打开）
