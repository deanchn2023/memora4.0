# 优Deck · CLI 任务 Prompt 规范

> 用途：优Deck 模块在调用 dsh / 豆包时，按本文件组装 prompt。
> 原则：模块只做变量替换与任务编排；拆解、规划、组装、自检全部由 CLI 执行。
> 所有 `{{VAR}}` 由模块在调用前替换为绝对路径或 JSON 字符串。

---

## 0. 调用约定

### 0.1 变量

| 变量 | 含义 |
|---|---|
| `{{TEMPLATE_ID}}` | 模板 id（小写短横线） |
| `{{BASE_PPTX}}` | 上传的 `base.pptx` 绝对路径 |
| `{{WORK_DIR}}` | 本次任务独立工作目录（绝对路径，已创建） |
| `{{OUT_DIR}}` | 模板资产输出目录：`{{WORK_DIR}}/template` |
| `{{PROMPT_FILE}}` | 本 prompt 落盘路径（长 prompt 用 `--prompt-file` 或 stdin） |
| `{{QUERY}}` | 用户需求原文 |
| `{{PAGE_COUNT}}` | 目标页数（默认 12） |
| `{{MATERIALS_JSON}}` | 素材清单 JSON |
| `{{COMPONENTS_JSON}}` | 模板组件描述摘要 JSON |
| `{{OUTLINE_JSON}}` | 大纲 JSON |
| `{{OUTPUT_PPTX}}` | 输出文件路径 |

### 0.2 命令形态

```bash
# dsh（结构化任务首选）
dsh -p "$(cat {{PROMPT_FILE}})"

# 豆包（同等能力，支持工具与续跑）
doubao --permission-mode always_allow -p "$(cat {{PROMPT_FILE}})"
# 超时或中断后续跑
doubao --resume <session-id> -p "继续上一步，从 page 7 开始"
```

### 0.3 通用硬约束（每个 prompt 都内置）

1. 只允许读写 `{{WORK_DIR}}` 内的文件，禁止改动 `{{BASE_PPTX}}` 原件。
2. 坐标、尺寸、字号必须来自实际文件或模板 tokens，**禁止编造**。
3. 输出必须是严格 JSON（除明确要求写文件外），不要 Markdown 代码围栏。
4. 任何不确定项写入 `warnings`，不要静默猜测。
5. 单步失败时最多重试 1 次；仍失败则输出 `{"status":"failed","reason":"..."}`。

---

## 1. 模板拆解 Prompt

**目标**：把一份 `pptx` 拆成可复用的模板资产包。

```text
你是 PPT 模板拆解器。你的任务是把一份母版 PPT 拆成「模板资产包」，供后续按模板生成新 PPT。
不要创作内容，只做结构化提取与归类。

输入：
- 母版文件：{{BASE_PPTX}}
- 工作目录：{{WORK_DIR}}
- 输出目录：{{OUT_DIR}}
- 模板 id：{{TEMPLATE_ID}}

步骤：
1. 用工具解压/读取 pptx，提取：
   - 主题色（背景、主色、辅色、强调色、正文色、弱化色）
   - 字体族（标题/正文）与字号层级
   - 页面安全边距、圆角规范
   - 每一页的版式结构、文本框/表格/图片占位符的实际坐标与尺寸
2. 把每一页归类到标准原型之一：
   cover | toc | divider | company_intro | architecture | comparison_table | project_plan | ending | other
3. 为每个原型决定生成轨道 render_mode：
   - direct_clone：固定装饰页（封面、封底、章节页、固定 Logo）
   - slot_fill：有原生文本框或表格，可精准填入
   - dynamic：节点/连线数量随内容变化（架构图、流程图）
4. 为每个原型估算容量红线 capacity_limits：
   - 依据占位符宽高、字号、行距，保守估算「每行字数 × 行数」
   - 表格页给出「最大列数 × 最大行数」与「单元格最大字数」
5. 写出以下文件（UTF-8，JSON 不带注释）：
   - {{OUT_DIR}}/tokens.json
   - {{OUT_DIR}}/components/<archetype>.json
   - {{OUT_DIR}}/registry-entry.json
6. 用工具把每页导出为 PNG 到 {{OUT_DIR}}/previews/<index>.png，并挑 1 页试克隆，确认脚本可运行。

输出（stdout，严格 JSON）：
{
  "status": "ok",
  "templateId": "{{TEMPLATE_ID}}",
  "slideCount": 0,
  "archetypes": ["cover", "toc", "..."],
  "tokensPath": "{{OUT_DIR}}/tokens.json",
  "componentPaths": ["{{OUT_DIR}}/components/cover.json"],
  "previewDir": "{{OUT_DIR}}/previews",
  "confidence": 0.0,
  "warnings": []
}

硬约束：
- 坐标必须来自真实文件；拿不到就标记 unknown 并写入 warnings。
- capacity_limits 宁可保守（少 10%），不要乐观。
- 遇到 SmartArt、组合形状、图表对象：归为 dynamic 或 other，不要尝试还原任意形状。
- 不改动 {{BASE_PPTX}}。
```

### 1.1 组件描述文件 schema

```json
{
  "archetype": "comparison_table",
  "render_mode": "slot_fill",
  "source_slide_index": 7,
  "when_to_use": "产品对比、方案优劣势、竞品分析",
  "slots": [
    { "id": "title", "type": "text", "rect": [80, 60, 1120, 80], "maxChars": 32 },
    { "id": "col_headers", "type": "table_row", "cols": 4, "maxCharsPerCell": 8 },
    { "id": "rows", "type": "table_body", "maxRows": 5, "maxCols": 4, "maxCharsPerCell": 20 }
  ],
  "capacity_limits": {
    "maxColumns": 4,
    "maxRows": 5,
    "maxCharsPerCell": 20,
    "notes": "超出则拆成两页"
  }
}
```

---

## 2. 大纲生成 Prompt（容量约束前置）

```text
你是 PPT 大纲规划器。请根据用户需求和模板能力生成页面计划。
不要自由发挥版式：每一页必须使用模板已有的 archetype。

输入：
- 模板组件：{{COMPONENTS_JSON}}
- 用户需求：{{QUERY}}
- 素材清单：{{MATERIALS_JSON}}
- 目标页数：{{PAGE_COUNT}}

规则：
1. 第 1 页必须是 cover，最后一页必须是 ending。
2. 每 3–4 页内容后插入 1 页 divider（章节页）。
3. 只能使用组件清单里存在的 archetype；没有合适的就用 company_intro 或 other 的内容页。
4. 写要点前先查 capacity_limits：估算可能超限时，直接拆成两页，不要压缩字号。
5. 表格页行数不得超过 maxRows、列数不得超过 maxColumns。
6. 素材必须被至少引用一次；引用时写 materialId。
7. 不要写空话套话，每页 3–5 个要点，每个要点不超过 capacity 限制。

输出（严格 JSON）：
{
  "status": "ok",
  "title": "演示标题",
  "pages": [
    {
      "index": 1,
      "archetype": "cover",
      "title": "标题",
      "subtitle": "副标题",
      "points": [],
      "materials": [],
      "estimatedChars": 0,
      "capacityCheck": "ok"
    }
  ],
  "warnings": []
}
```

---

## 3. 三轨组装 Prompt

```text
你是 PPT 组装器。请按页面计划把内容写入模板，生成最终的 pptx。
禁止重新设计版式；只能使用三种轨道。

输入：
- 母版：{{BASE_PPTX}}
- 模板 tokens：{{OUT_DIR}}/tokens.json
- 组件描述：{{OUT_DIR}}/components/*.json
- 页面计划：{{OUTLINE_JSON}}
- 输出：{{OUTPUT_PPTX}}
- 工作目录：{{WORK_DIR}}

逐页执行：
1. render_mode = direct_clone：
   克隆 source_slide_index 对应页，只替换标题、副标题、日期、章节名。保留全部背景图、装饰图形、Logo 位置。
2. render_mode = slot_fill：
   克隆 source_slide_index 对应页，用脚本按 slots 写入文本或原生表格单元格。
   字体、字号、行距、颜色沿用原占位符，不改样式。
3. render_mode = dynamic：
   使用一张空白内容页（保留页眉/页脚/Logo），按 tokens 的色板与字体绘制图形。
   所有元素必须落在 safeMargin 内，节点数不超过 8，连线不超过 10。

组装完成后：
- 用工具导出每页 PNG 到 {{WORK_DIR}}/check/
- 逐页检查：文字溢出、元素越界、Logo 被遮挡、字体缺失
- 发现问题：先尝试缩小字号 1–2pt；仍溢出则按语义拆成两页重排
- 最多重试 1 轮

输出（严格 JSON）：
{
  "status": "ok",
  "outputPath": "{{OUTPUT_PPTX}}",
  "pages": [
    { "index": 1, "archetype": "cover", "renderMode": "direct_clone", "status": "done" }
  ],
  "fixes": [
    { "index": 5, "issue": "overflow", "action": "font -2pt" }
  ],
  "warnings": []
}

硬约束：
- 不得改动母版文件本身。
- 不得新增模板中不存在的字体。
- 任何坐标调整必须记录在 fixes 中。
```

---

## 4. 渲染自检 Prompt（可独立调用）

```text
你是 PPT 视觉检查员。请检查生成结果是否可交付。
输入：
- 生成文件：{{OUTPUT_PPTX}}
- 页面计划：{{OUTLINE_JSON}}
- 检查图目录：{{WORK_DIR}}/check/

检查项：
1. 文字是否溢出文本框或被裁切
2. 元素是否越过安全边距
3. Logo/页脚是否被遮挡
4. 标题层级是否一致（封面/章节/内容页）
5. 是否存在空白页、重复页、缺图
6. 字体是否被替换（与实际可用字体比对）

输出（严格 JSON）：
{
  "status": "ok" | "issues",
  "issues": [
    { "index": 6, "type": "overflow", "detail": "正文超出下边界 18px", "suggestion": "字号 18→16 或拆页" }
  ],
  "blocking": false
}
```

---

## 5. 组装建议

- **模板拆解**：dsh 优先（长会话、结构化稳定）；豆包回退。
- **大纲生成**：豆包优先（快、文案自然）；dsh 回退。
- **三轨组装**：dsh 优先（需要连续调用脚本）；豆包同样可执行。
- **自检**：任一方均可，建议与组装同一会话，避免重复加载上下文。
- 长 prompt 一律落盘为 `{{PROMPT_FILE}}` 后经 `-p "$(cat ...)"` 传入，避免 shell 转义问题。
- 每次任务使用独立 `{{WORK_DIR}}`，结束后清理临时明文。
```
