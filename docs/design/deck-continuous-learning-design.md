# DeckCraft 持续学习与模板学习方向设计方案

> 版本：v1 · 2026-12-01
> 范围：结果区「提交反馈」位置新增持续学习；模板解析新增学习方向（版式 / 故事线 / 知识）
> 关联：`deck-workbench-interaction-design.md`（工作台交互）、`jobs.js`（任务队列）、`finalize.js`（产物入库）、`snippets.js`（需求片段）、`notebook.js`（记事本）
> 状态：待确认，未开始开发

---

## 1. 目标

1. **持续学习**：用户上传一份「人工纠正后的片子」作为目标，豆包以当前成品为起点，反复「生成 → 对比评估 → 吸收偏差 → 再生成」，直到豆包判定两份达到统一水准，再把学习结论沉淀为可复用的豆包技能。
2. **模板解析学习方向**：拆解模板时可选择学习方向：
   - 版式（默认，始终执行）→ 模板资产包（现有画像）；
   - 故事线（可选）→ 自动写入「需求管理」为可编辑需求片段；
   - 知识（可选）→ 自动写入「记事本」为模板知识笔记。

---

## 2. 现状与约束

| 现状 | 影响 |
|---|---|
| 一个 Deck 一个 job：大纲 → 生成 → 精修都在同一 job 内 | 持续学习也应挂在该 job 上，不能为学习新建任务行 |
| 技能列表来自扫描本机豆包 skill 目录（`skills.js`） | 沉淀产物必须是标准的 `SKILL.md` 目录，写完后刷新即可出现在下拉 |
| 需求管理 = `userData/deck/snippets.json`，支持 save（按 id 覆盖） | 故事线学习可直接写入片段，重复学习按 id 覆盖而非新增 |
| 记事本 = `src/scripts/notebook.js` 的 `notes.json`，主进程实例经 getter 注入 | 主进程 Deck 需注入 `getNotebook`，用 `addNote/updateNote` 落库 |
| 模板拆解任务 `type=analyze` 产出 `registry-entry.json` | 扩展产物 `storyline.json` / `knowledge.json`，在 finalize 分发 |
| 拆解入口：首页上传/拖入 + 模板详情「重新拆解」 | 两个入口共用「学习方向」选择弹窗 |

硬约束：新增逻辑一律落到新模块（`learn*.js`、`learnTargets` UI），单个手写文件 ≤ 500 行；`jobs.js` 已 500 行，不再追加业务，只做必要接线。

---

## 3. 功能一：持续学习（结果区反馈位置）

### 3.1 入口与交互

位置：工作台结果区「评分反馈」卡片下方，新增折叠区块「持续学习」。

```
┌ 持续学习 ────────────────────────────────────────────────┐
│ 用一份人工纠正后的片子作为目标，豆包反复对比、生成，       │
│ 达到统一水准后沉淀为技能。                                 │
│                                                          │
│ 目标片子： [上传 PPTX] [从历史版本选择 ▾]                  │
│           设计终稿-v3.pptx                                │
│ 学习写回： [viking-ppt-studio            ]                │
│           默认写回生成该 PPT 的技能；输入新名称则创建新技能 │
│ 轮次上限： [3 ▾]    目标评分： [95% ▾]                    │
│                                                          │
│ [开始持续学习]                                            │
└──────────────────────────────────────────────────────────┘
```

运行中（同一位置替换为进度卡）：

```
● 持续学习 · 第 2 / 3 轮 · 豆包评估中
  对齐度 78 → 目标 95%     [取消]
  轮次记录：R1 62 · R2 78
```

每轮评估后默认暂停，等用户判断与补充指导：

```
◐ 第 1 轮评估完成 · 对齐度 62（目标 95%）
  ✓ 已学到              ✗ 未学到
  · 封面版式结构        · 对比页列宽与行数
  · 章节标题层级        · 图表配色与模板不一致
  · 每页容量上限        · 缺少数据来源注脚

  补充学习要求（可选）：
  [重点补对比表格页，列宽不超过 4 列…            ]
  [ ] 下一轮不再暂停
  [继续第 2 轮] [停止学习并保留当前结果]
```

成功：

```
✓ 已沉淀到技能 viking-ppt-studio（学习附录已更新）
  [查看技能目录] [查看学习记录]
```

失败（达到轮次上限仍未统一）：

```
✗ 未达统一水准（第 3 轮对齐度 74）
  [重试] [查看差异报告] [仍然沉淀]
```

- 目标片子来源：文件选择器上传（`.pptx`），或从当前 job 的历史版本中选择一份。
- 学习期间沿用当前 job 的模板 / 需求 / 素材 / 品牌 / 技能；不新建任务行。
- 学习完成后，结果区版本 chips 增加带 `学习` 标记的版本。
- 轮次上限默认 3、可设 1–10；目标评分默认 95%（60–100 可选）。

### 3.2 执行模型：同一 job 内的「学习阶段」

```
generate job（已完成，产出 vN）
  └─ 开始持续学习 → job.phase = learn，status = running
       R1：当前成品 vs 目标 → 评估 → 暂停（默认）→ 用户确认/补充指导
       R2：按学习结论 + 用户补充指导重新生成 → 评估 → 暂停
       R3：…
       达统一水准 → 写技能 → 产出学习版本 vN+1 → status = done
```

- `job.type` 仍为 `generate`，新增 `job.learning` 快照，避免任务列表出现第二条记录。
- 每轮重新生成复用现有生成链路（同一 `workDir`、同一 `doubaoSessionId`，CLI `--resume` 延续上下文）。
- 每轮产出 `output-round<N>.pptx`；学习结束把**评分最高**的一轮复制为正式 `output.pptx` 并 `recordVersion`，`job.versions` 备注「学习 R<N>」。
- 每轮评估完成后默认进入 `waiting`（等待用户确认），用户可查看「已学到 / 未学到」并填写补充要求；勾选「下一轮不再暂停」后自动连续执行。等待期间不超时、不占队列。
- 任一轮失败/取消：job 回到 `done`（保留上一版成品），`learning.status = failed/canceled`，不写技能。

### 3.3 学习轮次算法

主进程 `learn.js` 编排，每轮两次 CLI 调用：

1. **评估调用**
   - 输入：`target.pptx`、`student-round<N>.pptx`（R1 用当前成品，R2+ 用上一轮重生成结果）、模板画像、历史学习结论 `learnings.md`。
   - 要求 CLI 用 python-pptx 提取两份片子（版式结构、字号/颜色/容量、故事线、页面信息密度、知识要点），写入 `learn-eval-r<N>.json`，并追加到 `learning/log.md`：
     ```json
     {
       "unified": false,
       "overall": 78,
       "dimensions": {
         "layout": 80, "visual": 76, "storyline": 74, "knowledge": 82, "density": 79
       },
       "learned": ["封面版式结构已对齐", "章节标题层级一致"],
       "notLearned": ["对比页列宽与行数", "图表配色不一致", "缺少数据来源注脚"],
       "gaps": ["第 3 页信息密度偏低", "缺少对比表格页"],
       "learnings": ["对比类内容优先用两列表格，行数≤5"],
       "summary": "…"
     }
     ```
   - `learned` = 本轮已达标的点；`notLearned` = 仍未掌握的点，下一轮 prompt 优先强化；两者都会展示在 UI 的轮次记录中。
   - 评估完成后无论是否继续，都把本轮记录写入 `job.learning.history` 与 `learning/log.md`，用户可随时查看。
   - 「统一水准」判定（满足任一即可）：
     - `unified === true`；
     - `overall >= 目标评分`（默认 95，可在界面调整到 60–100）。
2. **重生成调用**（未达标且还有轮次时）
   - 复用 `buildGeneratePrompt`，追加「学习结论」段落：历史 `learned` / `notLearned` / `learnings` + **用户补充学习要求**（最高优先级）；页数/模板/品牌约束不变。
   - 产物 `student-round<N>.pptx`，提取逐页进度写入同一 `deck-progress.json`，UI 进度卡展示「第 N 轮 · 生成中 x/y」。
   - 用户补充要求写入 `job.learning.history[].guidance`，同时记入 `learning/log.md`，便于回溯每轮为何这样改。

轮次上限默认 3、可设 1–10；单轮超时沿用 job 超时。

### 3.4 技能沉淀

- **默认写回生成该 PPT 的技能**（`job.skill`；为空时取当前默认技能）；界面提供技能名输入框，改成新名称时创建新技能。
- 写回规则：
  - `job.skill` 能在本机技能目录中定位且可写：在技能目录内新增/更新 `references/deckcraft-learning.md`（该模板章节），并在 `SKILL.md` 末尾维护一个稳定的「持续学习附录」指针；修改前备份 `SKILL.md`（`SKILL.md.bak`）。
  - `job.skill` 不存在（或用户输入了新名称）：在 `~/Documents/DoubaoWork/.skills/<skillName>/` 创建用户技能，`SKILL.md` 描述「在 <基础技能> 基础上叠加学习结论」，正文写入学习规则。
  - 目录不可写：学习对比仍完成，标记「未沉淀（目录不可写）」并给出路径。
- 技能名遵循 `skills.normalizeSkill` 规则（≤64 字符、安全字符集）；非法名称在启动前拦截。
- 写入后调用 `skills.list({ refresh: true })` 并广播，技能下拉无需重启即可选中。
- 学习档案按模板分章节累计，重复学习更新同一章节，不覆盖其它模板。

### 3.5 关键数据

`job.learning`：

```js
{
  targetName, targetPath, targetVersion,   // 上传文件或历史版本号
  maxRounds, targetScore, round,           // 目标评分默认 95
  status: 'running|waiting|unified|failed|canceled',
  autoContinue,                              // 用户勾选「下一轮不再暂停」
  history: [{
    round, overall, dimensions,
    learned: [], notLearned: [], gaps: [], learnings: [],
    guidance,                                // 用户该轮补充的学习要求
    studentPath, evaluatedAt
  }],
  logPath,                                   // learning/log.md
  bestOverall, bestRound,
  baseSkill,                                 // 生成该 PPT 的技能
  skillName, skillPath, skillWrite,          // appended | created | failed
  startedAt, finishedAt
}
```

### 3.6 IPC 与模块拆分

| 通道 | 说明 |
|---|---|
| `deck:pick-learning-target` | 文件选择器，返回路径/文件名/大小 |
| `deck:start-learning` | `{ jobId, targetPath, targetVersion, maxRounds, targetScore, skillName }`，挂到同一 job 并重新入队 |
| `deck:cancel-learning` | 复用现有 `deck:cancel-job`，置 `learning.status=canceled` |
| `deck:continue-learning` | `{ jobId, guidance, autoContinue }`：保存用户补充要求并进入下一轮 |
| `deck:get-learning` | 返回 job.learning + `learning/log.md` 路径（含每轮已学到/未学到） |

| 新模块 | 职责 | 预估行数 |
|---|---|---|
| `main-process/deck/learn.js` | 学习阶段编排（轮次、评估、重生成、收尾） | ~220 |
| `main-process/deck/learnPrompt.js` | 评估 prompt / 学习结论注入 | ~120 |
| `main-process/deck/learnSkill.js` | 写 `SKILL.md`、定位可写技能目录、更新章节 | ~140 |
| `src/scripts/deck/deckLearn.js` | 反馈区持续学习卡片、轮次进度、记录查看 | ~180 |
| `src/styles/deckLearn.css` | 样式 | — |

`jobs.js` 只改三处：`runJob` 识别 `job.learning.status === 'running'` 时委派 `learn.runRound(job)`；`pump` 复用队列；`finalize` 复用。`deckFeedback.js` 引入 `DeckLearn.render/bind` 一段接线。

---

## 4. 功能二：模板解析「学习方向」

### 4.1 交互

新增「学习方向」弹窗，在上传/拖入模板与「重新拆解」时弹出：

```
学习这份模板的哪些方面？
[✓ 版式（默认）]  [ 故事线 ]  [ 知识 ]
版式：拆解配色、字体、版式与容量 → 模板库
故事线：提炼叙事结构与章节节奏 → 需求管理
知识：提取事实、数据、术语与观点 → 记事本
[取消] [开始解析]
```

- 版式默认选中且不可取消（模板入库的基础）。
- 故事线、知识可多选；勾选后拆解任务携带 `learnTargets`。
- 拖拽文件：先弹方向弹窗，确认后再提交任务；上传按钮：先选文件，再弹方向弹窗。

### 4.2 拆解产物扩展

`buildAnalyzePrompt` 增加「学习方向」段，并按方向要求额外写出：

- `template/storyline.json`
  ```json
  {
    "title": "…",
    "structure": "SCQA / 金字塔 / 时间线 …",
    "sections": [{ "name": "…", "purpose": "…", "keyMessage": "…", "pageRange": "3-6" }],
    "rhythm": "问题-方案-收益",
    "sampleOutline": ["封面", "背景与挑战", "…"]
  }
  ```
- `template/knowledge.json`
  ```json
  {
    "title": "…",
    "summary": "100 字以内",
    "keyPoints": ["…"],
    "facts": [{ "claim": "…", "evidence": "第 N 页" }],
    "glossary": [{ "term": "…", "meaning": "…" }]
  }
  ```

方向未勾选时不生成对应文件。

### 4.3 入库分发（finalize）

| 方向 | 落点 | 规则 |
|---|---|---|
| 版式 | `store.saveTemplate` | 现有逻辑不变 |
| 故事线 | `snippets.save` | 片段 id `tpl_story_<templateId>`，名称「模板名 · 故事线」，正文 = 结构 + 章节目的 + 节奏 + 示例大纲；重复学习按 id 覆盖 |
| 知识 | `notebook.addNote / updateNote` | 标题「模板名 · 模板知识」，标签 `DeckCraft`、`模板知识`、模板名；首存记录 `knowledgeNoteId` 到模板条目，重复学习更新同一条 |

- 模板条目新增字段：`storylineSnippetId`、`knowledgeNoteId`，供覆盖更新。
- 任一落点失败不回滚其它落点：任务 `done`，`job.learnTargetsResult = { layout:'ok', storyline:'failed', knowledge:'ok' }`，UI 提示部分成功。

### 4.4 依赖注入

`registerDeck` 增加 `getNotebook: () => notebook`（main.js 已有点位，运行时 getter，禁止加载时快照），
`ipcLibrary.js` 新增 `deck:pick-template-learn-targets` 不必要——方向弹窗纯渲染层，随
`deck:import-template-from-path` / `deck:import-template` / `deck:reanalyze-template` 参数传入
`learnTargets: ['layout','storyline','knowledge']`。

### 4.5 UI 与模块拆分

| 模块 | 职责 | 预估行数 |
|---|---|---|
| `src/scripts/deck/deckLearnTargets.js` | 方向选择弹窗（上传 / 拖入 / 重新拆解共用） | ~120 |
| `src/styles/deckLearnTargets.css` | 弹窗样式 | — |

改动点：`deckLibrary.js`（上传入口、拖入回调）、`deckDetail.js`（重新拆解）、`deckActions.js`（提交参数）、`deckApi.js` / `preload.js`（参数透传）、`deckI18n*.js`（文案）。

---

## 5. 状态与异常

| 场景 | 行为 |
|---|---|
| 学习目标与当前成品页数差异大 | 允许，评估维度按内容对齐而非逐页对照；差距写入报告 |
| 单轮评估 JSON 缺失/非法 | 重试 1 次，仍失败 → 学习失败，保留成品 |
| 达到轮次上限未统一 | `failed`，展示差异报告；允许「仍然沉淀」手工采纳当前 learnings |
| 用户取消 | `canceled`，不写技能，恢复原成品 |
| 技能目录不可写 | 学习完成但不沉淀，提示路径与权限 |
| 模板只勾选故事线/知识 | 版式仍默认执行；仅额外产物缺失时提示部分成功 |
| 重复拆解同一模板 | 故事线片段与知识笔记按 id 覆盖，不产生重复 |

---

## 6. 验收标准

**持续学习**
- 反馈区可见「持续学习」，可选择上传的 PPTX 或历史版本作为目标，并可设置轮次上限与目标评分后启动；任务列表**不新增**任务行。
- 启动后同一任务进度卡显示「第 N/M 轮 · 评估/生成」，轮次记录实时更新。
- 每轮评估后默认暂停，展示「已学到 / 未学到」；用户可填写补充学习要求并继续，补充要求会进入下一轮 prompt 并记录到 `learning/log.md`。
- 勾选「下一轮不再暂停」后自动连续执行；等待期间可随时取消或停止学习。
- 豆包判定统一（或 overall ≥ 目标评分）后：默认写回生成该 PPT 的技能；输入新技能名时创建新技能；技能下拉无需重启即可选中。
- 学习成功后，最高分轮次成为当前版本，版本 chips 出现「学习」标记。
- 未达标达到上限：状态 failed，成品保持原版本，技能不被写入。
- 取消后成品与版本不变。

**模板学习方向**
- 上传/拖入/重新拆解均弹出方向弹窗，版式默认选中且不可取消。
- 勾选故事线：拆解完成后「需求管理」出现「模板名 · 故事线」，可编辑；重复拆解覆盖同一条。
- 勾选知识：拆解完成后「记事本」出现「模板名 · 模板知识」笔记，标签正确；重复拆解更新同一条。
- 只选版式：行为与现在完全一致，无额外产物。

---

## 7. 持久化与升级安全

原则：**解析结果、学习结果、生成结果都以 `userData` 下的文件为权威副本**，豆包工作目录只作临时执行区；软件升级/重装不清理 `userData`，因此不会被覆盖。

| 数据 | 落盘位置（权威） | 说明 |
|---|---|---|
| 模板解析结果 | `userData/deck/templates.json` + `templates/<templateId>/`（registry、tokens、components、base.pptx、storyline.json、knowledge.json 副本） | 升级只补内置模板，不覆盖已存在模板 |
| 故事线学习结果 | `userData/deck/snippets.json` | 片段 id `tpl_story_<templateId>`，重复学习按 id 覆盖 |
| 知识学习结果 | `userData/notebook/notes.json` | 笔记 id 记录在模板条目 `knowledgeNoteId`，重复学习更新同一条 |
| 生成结果 | `userData/deck/jobs/<jobId>/output.pptx` + `versions/v<N>.pptx` | 现有机制，升级不动 |
| 学习记录 | `userData/deck/jobs.json` 的 `job.learning` + `jobs/<jobId>/learning/`（`target.pptx`、`eval-r<N>.json`、`student-r<N>.pptx`、`log.md`、`report.md`） | 即使豆包工作目录被清理，学习过程仍可回溯 |
| 技能沉淀归档 | `userData/deck/learned-skills/<skillName>/<timestamp>/SKILL.md` + `references/` | 写回豆包技能目录的同时留档；目录被重置可用归档恢复 |

写入规范：
- 所有 JSON 使用「临时文件 + rename」原子写；`jobs.json`、`snippets.json`、`notes.json` 沿用现有写法。
- 写回技能前备份原 `SKILL.md` 为 `SKILL.md.bak-<时间戳>`；只追加/更新 `references/deckcraft-learning.md` 与附录指针，不动脚本资源。
- `store.ensure()` 只在内置模板缺失时补种，禁止覆盖用户已有模板；新增字段（`learnTargets`、`storylineSnippetId`、`knowledgeNoteId`）对旧数据缺省为兼容值。
- 学习记录保留最近 50 次任务；技能归档按技能名保留最近 20 个版本，超出仅清理最旧归档，不影响 `userData` 外部目录。

## 8. 非目标

- 不做学习过程中的在线逐页人工打分；评估由豆包完成。
- 写回官方技能时只追加独立学习附录并备份原文件，不改动其脚本与资源。
- 不做跨模板的全局学习；学习档案按模板分章节累计。
- 不改变现有生成/精修/大纲的交互与队列顺序。

---

## 9. 开发前需确认的技术点

1. 豆包 CLI 是否把 `~/Documents/DoubaoWork/.skills` 作为 `/{skill}` 可解析目录；若不是，改为写当前 agent workspace 的 `.user_skills`（开发第一步做一次 5 分钟探针验证）。
2. 评估产物统一落在 `workDir/learn-eval.json`；若 CLI 无法稳定产出，可增加随包 python 对比脚本作为兜底。
3. 学习重生成是否覆盖当前成品：建议仅在学习成功后用最高分轮次生成新版本，失败不动原成品。

---

## 10. 已确认的决策（2026-12-01）

1. 目标片子：上传 PPTX + 从当前任务历史版本选择，两者都支持。
2. 技能沉淀：默认写回生成该 PPT 的技能；界面可输入技能名创建新技能。
3. 成品处理：学习成功后把最高分轮次设为当前版本并生成新版本，原版本保留。
4. 轮次与停止条件：轮次默认 3、上限 10；目标评分默认 95%（可调 60–100），达到即停止。
5. 每轮评估后默认暂停，展示「已学到 / 未学到」，用户可补充学习要求后再继续；补充内容进入下一轮并留存学习日志。
6. 解析结果、学习结果、生成结果全部以 `userData` 权威副本落盘，软件升级不覆盖；技能沉淀额外归档到 `userData/deck/learned-skills`。

确认以上设计后开始开发；开发顺序建议：技能目录探针 → 学习方向弹窗与拆解入库 → 持续学习编排 → UI 与端到端验证。

---

## 11. 实现与真实链路验证记录（2026-12-01）

实现文件（单文件均 ≤ 500 行）：

| 层 | 文件 | 职责 |
|---|---|---|
| 主进程 | `main-process/deck/learn.js` | 学习状态机：开始/轮次循环/暂停/继续/停止/达标收尾 |
| 主进程 | `main-process/deck/learnRounds.js` | 单轮生成与评估、`eval-rN` 归档、`log.md`/`report.md` |
| 主进程 | `main-process/deck/learnPrompt.js` | 学习提示词：历史结论 + 人工补充要求 + 评估 JSON 契约 |
| 主进程 | `main-process/deck/learnSkill.js` | 技能写回（按模板分节覆盖）、`SKILL.md` 备份、学习归档 |
| 主进程 | `main-process/deck/learnSink.js` | 故事线 → 需求管理片段；知识 → 记事本笔记 |
| 主进程 | `main-process/deck/learnTargets.js` | 学习方向规范化（版式必选） |
| 主进程 | `main-process/deck/progress.js` / `recover.js` | 进度读取 / 重启恢复（学习中重启标记失败可重试） |
| IPC | `main-process/deck/ipcLearn.js` | 选目标、开始/继续/停止学习、打开学习记录 |
| 渲染层 | `src/scripts/deck/deckLearn.js` | 反馈区学习卡片：目标、技能、轮次、已学到/未学到、补充指导 |
| 渲染层 | `src/scripts/deck/deckLearnTargets.js` | 模板解析学习方向弹窗 |

真实豆包 CLI 验证结果：

1. 持续学习（4 页高管汇报，目标取历史版本 v1）：
   - R1 评估 77 分，未达标 → 进入等待确认；UI 正确展示「已学到 4 条 / 未学到 5 条」。
   - 人工补充「第 3 页回到软标签+单行描述、完整注脚、留白 ≥35%」后继续；R2 生成提示词确认包含未掌握项与该补充要求。
   - R2 评估 100 分 → 统一，最高分轮次设为当前版本（`v3.pptx`），技能 `/viking-ppt-studio` 写回成功。
   - 落盘：`learning/{target,student-r1,student-r2,eval-r1.json,eval-r2.json,log.md,report.md}`；技能归档 `userData/deck/learned-skills/viking-ppt-studio/<timestamp>/`。
2. 模板拆解学习方向（勾选版式+故事线+知识）：
   - 拆解产出 `storyline.json` / `knowledge.json`，入库结果 `learnTargetsResult = {layout:"ok", storyline:"ok", knowledge:"ok"}`。
   - 故事线片段：`snippets.json` 中 id `tpl_story_<templateId>`，名称「<模板名> · 故事线」。
   - 知识笔记：`notebook/notes.json` 中标题「<模板名> · 模板知识」，标签 `DeckCraft / 模板知识 / <模板名>`，模板条目记录 `knowledgeNoteId`。

技能实际写回目录由 `skills.find` 解析：优先用户技能目录（含豆包 agent workspace 的 `.user_skills`），其次 `~/Documents/DoubaoWork/.skills`；不存在时创建后者。升级安全策略不变：写回前备份 `SKILL.md`，只维护 `references/deckcraft-learning.md` 中按模板 id 分隔的章节。
