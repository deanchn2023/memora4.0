# 语音记事本「实时新建」与「知识跟随」设计方案

- 版本：v1.0（设计稿，仅设计不实现）
- 日期：2026-11-19
- 范围：侧栏话筒入口、实时语音采集工作台、语音笔记落盘、知识跟随（自动 / 手动）、转写区双击 / 右键交互调整
- 关联文档：`docs/design/voice-notebook-enhancement.md`（语音工作台 P0/P1 已落地）
- 目标读者：产品、设计、前端、Electron 主进程研发

---

## 1. 背景与目标

### 1.1 背景

已有两条录音链路，但都不是「妙记式实时创建」：

| 入口 | 当前行为 | 代码位置 |
|---|---|---|
| 侧栏话筒 | 打开「新建待办」弹窗并开始录音，转写进入待办描述，保存走 `saveAIToNote()` | `src/index.html` L177、`src/scripts/app.js` L479 / L6913 / L18697 |
| 记事本编辑器内录音 | 记录到当前笔记正文 + 音频附件，不生成独立语音笔记 | `src/scripts/notes/noteCompose.js` L1012-L1208 |

语音详情页（`AudioWorkspace`）已具备双栏、说话人、播放跟随、章节、摘要、导出、旁车 v2 等能力，但缺少**一场对话从 0 到 1 的采集入口**，也缺少**多人对话中即时问答**的能力。

### 1.2 两个需求

**F1 新增语音记事本（实时创建）**

用户点击「+ 新建待办」右侧话筒，直接进入实时录音 + 实时转写工作台；停止后自动保存为「会议记录」类语音笔记，并打开语音工作台详情。交互对齐飞书妙记的「实时创建」。

**F2 知识跟随**

多人对话过程中识别到问题后，实时推送答案；带开关，默认关闭。关闭时，用户可双击某一句转写，结合上文 + 当前问题 + 记事本知识，调用 DSH 解答。双击原本是编辑，改为右键编辑。

### 1.3 设计目标

1. 点话筒 2 秒内进入采集状态，说话 3 秒内可见稳定文字。
2. 停止后 5 秒内落盘为语音笔记，并进入可回放的语音工作台。
3. 任意一句转写都能「就地提问」，答案流式返回且可追溯到原句。
4. 自动知识跟随可控（开关 + 冷却 + 单场上限），不打断会议、不制造骚扰。
5. 全部能力继续遵守「单文件 ≤500 行、入口文件不堆业务」的硬规则。

### 1.4 非目标

- 不做多人协同编辑、评论、@ 提醒。
- 不做声纹跨录音身份识别（沿用单场说话人）。
- 不做云端同步与移动端。
- 不对已保存录音做「播放中自动跟随答题」，详情页只支持手动提问（见 5.7）。
- 不在本期实现真正的「物理暂停录音并释放麦克风」（见 4.4）。

---

## 2. 现状盘点

### 2.1 可复用能力

| 能力 | 现状 | 代码位置 |
|---|---|---|
| 音频采集 | `MediaRecorder` webm/opus，500ms 切片，`onChunk` 实时外发 | `src/scripts/voice-recorder.js` |
| 实时 ASR | `asrStart/asrStop` + `asr:result` 流式；`asr:stop` 返回 `{ text, utterances }` | `preload.js` L739-L758、`main-process/ipc/asr.js` L126-L221 |
| 逐句时间戳 | `engine.getUtterances()`，停止时一次性取回 | `main-process/ipc/asr.js` L216 |
| 旁车 v2 | `{ version, language, durationMs, speakers, utterances, chapters }`，本期扩展 `answers` | `main-process/audio/segmentsStore.js` L139-L180 |
| 音频落盘 | `notebookSaveAudio({ bytes, ext })` → 绝对路径 | `preload.js` L375、`main-process/ipc/notebook.js` L77-L93 |
| 笔记落盘 | `notebookAddNote({ content, htmlContent, category, audioPath, audioDuration })` | `preload.js` L374、`src/scripts/notebook.js` L86-L148 |
| 语音工作台 | `AudioWorkspace.open(noteId)`，`App.openAudioKnowledge` 优先委托 | `src/scripts/audio/audioWorkspace.js` L28-L63、`app.js` L17637-L17640 |
| 全文检索 | `notebookSearch(query)` → `notebook.searchNotes`（标题 / 正文 / 标签子串匹配） | `preload.js` L376、`src/scripts/notebook.js` L211-L220 |
| 语义检索 | `vectorSearchNotes({ query, limit })`，索引未初始化时返回失败 | `preload.js` L397、`main-process/ipc/vector.js` L70-L80 |
| DSH | `dshInvoke({ message, sessionId, systemRole })` + `onDSHStream`（`session/delta/thinking/tool_use/info/error/done`） | `preload.js` L46-L98、`main-process/dsh/turn-service.js` |
| 设置持久化 | `Store.getSettings()/saveSettings()`，深合并保留未知键 | `src/scripts/store.js` L61-L72 / L283-L301 |
| 设置页语音面板 | `#voicePanel`（ASR 配置） | `src/index.html` L3226-L3308 |
| 转写双击编辑 | `_onDblClick` → `_startEdit` | `src/scripts/audio/audioTranscript.js` L239-L277 |

### 2.2 关键约束（设计必须正面处理）

1. **DSH 单轮串行**：`turn-service.js` L44 `isBusy()`，同一运行时同一时刻只应跑一轮；`dsh:invoke` 当前没有忙判断，并发会互相覆盖 `activeFinish`。
2. **DSH 月度搜索额度**：`searchUsage` 计数，超限自动关闭联网搜索并终止本轮。
3. **ASR 无暂停 API**：只有 `asrStart/asrStop`，暂停需要客户端方案。
4. **实时 ASR 无逐句事件**：`asr:result` 只给 `accumulatedText / preview`，逐句时间戳在 `asr:stop` 才返回。
5. **笔记全局去重**：`Notebook.addNote` 对正文做 SHA-256 去重（`src/scripts/notebook.js` L97），同内容第二次保存会被丢弃。
6. **旁车是转写唯一真源**：采集页展示文本不能直接当最终数据，落盘必须以 `asrStop().utterances` 为准。
7. **入口文件纪律**：`app.js` 已经超万行，本次只允许改 1 行事件绑定 + 1 行注入，业务全部落新模块。

---

## 3. 总体方案

```
侧栏话筒 #voiceInputBtn
        │
        ▼
┌──────────────────────────────────────────────┐
│ VoiceCapture 实时采集工作台（新）            │
│  ┌────────────────────┬───────────────────┐  │
│  │ 实时转写流         │ 知识跟随答案流    │  │
│  │ （稳定句 + partial）│ （开关开启时）    │  │
│  └────────────────────┴───────────────────┘  │
│  计时 / 暂停 / 标记 / 完成 / 取消            │
└──────────────────────────────────────────────┘
        │ 完成
        ▼
notebookSaveAudio → notebookAddNote(会议记录)
        → audioSegmentsSave(旁车 v2) → AudioWorkspace.open
        │
        ├─ 录音中：问题句 → 检索记事本 → DSH → 答案卡片（自动，需开关）
        └─ 详情页：双击句子 → 检索记事本 → DSH → 答案抽屉（手动，恒可用）
```

- F1 与 F2 共用一个「知识跟随」内核（问题识别 / 检索 / DSH 队列 / 卡片渲染），只是宿主不同：采集页为右栏，详情页为抽屉。
- 采集页的转写展示用客户端分句；保存时用 `asrStop` 的权威 utterances 覆盖，保证时间轴准确。
- 所有新能力落独立模块，`app.js`、`main.js` 只做装配。

---

## 4. F1：新增语音记事本（实时创建）

### 4.1 入口与形态

- 入口：侧栏 `.task-add-row` 内的 `#voiceInputBtn`（`src/index.html` L177）。
- 改动：把 `app.js` L479 的绑定从 `this._toggleMainVoiceInput()` 改为 `window.VoiceCapture?.open()`；`_toggleMainVoiceInput` 保留给「新建待办」弹窗内的话筒使用，互不影响。
- 形态：全屏覆盖层 `#voiceCaptureRoot`（`position: fixed`，复用应用主背景与卡片规范），不跳转路由，关闭即回到原视图。
- 点击话筒 = 明确意图，直接请求麦克风并开始录音；顶部提供醒目的「完成 / 取消」，降低误触成本（已确认，见第 11 节）。

### 4.2 界面结构

```
┌ 返回   语音记录 11-19 15:04 ✎        00:12:34  ● 录音中     [知识跟随 ◯]   [完成] ┐
├──────────────────────────────────────────────┬───────────────────────────────┤
│ 说话人 A  09:41                              │ 知识跟随                      │
│ 这个季度的增长主要来自哪里？                 │  ┌─────────────────────────┐  │
│                                              │  │ Q：增长来自哪里？        │  │
│ 说话人 B  09:47                              │  │ A：主要来自……（流式）    │  │
│ 主要来自华东区的续费……                       │  │ 来源：Q3 复盘（片段）    │  │
│                                              │  │ [存笔记] [转待办] [定位] │  │
│ ▌标记 1  09:52                               │  └─────────────────────────┘  │
│                                              │  ……（答案按时间倒序）        │
│ 说话人 A  09:55 （灰色 partial：那我们下一…）│                              │
├──────────────────────────────────────────────┴───────────────────────────────┤
│ ▁▃▅▇▆▄▂▁  [暂停]  [标记]  [取消]                             已识别 128 句  │
└──────────────────────────────────────────────────────────────────────────────┘
```

- 顶部：返回 / 标题（可编辑，默认「语音记录 MM-DD HH:mm」）/ 计时 / 状态胶囊（连接中·录音中·已暂停·识别中）/ 知识跟随开关 / 完成。
- 主区：左 60% 实时转写，右 40% 答案流（开关关闭时收起为一条提示条「知识跟随已关闭 · 双击句子可手动提问」）。
- 底部：音量条、暂停/继续、标记、取消；右侧显示已识别句数。
- 交互：自动滚动到底部；用户主动滚动后 5 秒内不抢滚动（沿用 `audioTranscript` 的策略）；`Esc` 在未录音时关闭，录音中需二次确认。

### 4.3 采集状态机

```
idle → starting → recording ⇄ paused → stopping → saving → done
                      │                                  └→ error（可重试保存）
                      └─ error（ASR/麦克风异常，降级为仅录音）
```

- `starting`：麦克风权限检查（`asrCheckMicPermission`）→ `asrGetConfig` → `asrStart({})` → 绑定 `onASRResult/onASRError` → `voiceRecorder.onChunk` → `asrAudioChunk` → `voiceRecorder.start()`。
- `recording`：计时、实时分句、音量条、问题识别（若开关开）。
- `stopping`：`voiceRecorder.stop()` 取完整 Blob → `asrStop()` 取 `{ text, utterances }` → 移除 ASR 监听。
- `saving`：走 4.5 的落盘流水线。
- ASR 启动失败但麦克风正常：允许「仅录音」，提示「转写不可用，录音仍会保存」；保存时旁车为空，详情页按正文估算时间轴（现有降级能力）。

### 4.4 暂停与标记

**暂停（P0 软暂停）**

- `MediaStreamTrack.enabled = false`，计时冻结，状态改为「已暂停」。
- 音频流继续产生静音帧，ASR 连接不断，webm 保持单文件连续，避免多段拼接导致的时长与时间轴错乱。
- 恢复：`track.enabled = true`，计时继续。
- 已知限制：macOS 麦克风指示灯在暂停期间仍亮。若需要彻底释放麦克风，走 P1「分段续录 + 时间轴偏移」方案，本期不做。

**异常兜底**：暂停超过 90 秒导致 ASR 断开时，恢复时重新 `asrStart`，记录 `asrOffsetMs = 当前已录制时长`，新 utterances 的时间统一加偏移；旁车仍是单文件。

**标记**

- 点击「标记」记录 `{ atMs, label }`，在转写流中插入一条标记行。
- 保存时映射为旁车 `chapters` 初值：`{ title: '标记 N', startMs, endMs }`，其中 `endMs` 取下一个标记时间或录音总时长（`cleanChapters` 要求 `endMs > startMs`，缺失会被丢弃），详情页章节面板可直接编辑 / 重新生成。

### 4.5 保存与落盘

严格按「音频先落盘 → 笔记 → 旁车」顺序，任何一步失败都不丢录音：

```js
// 1) 音频落盘（主进程写 userData/notebook/audio）
const saved = await window.electronAPI.notebookSaveAudio({ bytes, ext: 'webm' });

// 2) 建语音笔记（会议记录分类）
const res = await window.electronAPI.notebookAddNote({
  title,                                  // 顶部标题；默认「语音记录 MM-DD HH:mm」
  content: transcript,                    // asrStop().text，去首尾空白
  category: 'meeting',                    // notebookCategories: meeting → 会议记录
  audioPath: saved.path,
  audioDuration: durationSec
});

// 3) 旁车 v2：权威逐句 + 标记转章节 + 本场问答
await window.electronAPI.audioSegmentsSave({
  audioPath: saved.path,
  utterances,                             // asrStop().utterances
  durationMs: Math.round(durationSec * 1000),
  chapters: toChapters(markers, durationSec * 1000),  // 每项含 startMs / endMs
  answers,                                // 本场知识跟随问答（见 6.2）
  isNew: true
});

// 4) 进入语音工作台
await window.App.openAudioKnowledge(res.note.id);
```

**去重兜底**：`notebookAddNote` 命中全局内容去重时返回 `{ duplicate: true, note: null }`。处理：用 `content + '\n\n[' + title + ']'` 重试一次；仍重复则提示「内容重复，已保留录音文件」并在工作台打开失败时给出文件路径。

**空转写**：`transcript` 为空但有录音时，`content` 用 `[语音记录 MM-DD HH:mm]` 占位，保证笔记可建、音频可播。

**取消**：直接丢弃 Blob，不写任何文件；若已调用 `notebookSaveAudio` 但后续失败，删除刚写入的音频文件（主进程新增删除入口或复用现有音频删除逻辑）。

### 4.6 与旧入口的关系

| 入口 | 调整后行为 |
|---|---|
| 侧栏话筒 `#voiceInputBtn` | 打开 `VoiceCapture` 实时采集工作台（新） |
| 新建待办弹窗内 `#aiVoiceInputBtn` | 保持原逻辑：录音回填待办描述 |
| 记事本编辑器 `#neRecordBtn` | 保持原逻辑：录音进当前笔记正文 + 附件 |
| 语音工作台「追加录音」 | 保持原逻辑：新建子录音并挂父音频 |

### 4.7 文件落点（新增，均 ≤500 行）

| 文件 | 行数预估 | 职责 |
|---|---|---|
| `src/scripts/voice/voiceCapture.js` | ~280 | 编排：打开/关闭、状态机、与保存/知识跟随衔接 |
| `src/scripts/voice/voiceCaptureDom.js` | ~150 | 静态骨架模板，不持状态 |
| `src/scripts/voice/voiceCaptureSession.js` | ~260 | 录音 + ASR + 计时 + 暂停 + 标记 + 客户端分句 |
| `src/scripts/voice/voiceCaptureSave.js` | ~120 | 落盘流水线、去重兜底、失败清理 |
| `src/styles/voice-capture.css` | ~260 | 采集工作台样式（覆盖层、双栏、状态胶囊） |

修改点（最小接线）：

- `src/index.html`：新增 5 个资源引用；`#voiceInputBtn` 的 `title` / i18n 文案改为「小忆速记」。
- `src/scripts/app.js`：L479 一行改为委托 `VoiceCapture.open()`。
- `src/scripts/notebookCategories.js`：无需改，`meeting` 已存在。

---

## 5. F2：知识跟随

### 5.1 开关与默认值

- 存储：`Store.getSettings().knowledgeFollow`，在 `store.js` 的 `defaultSettings` 中新增，**默认 `false`**。
- 入口一：采集工作台顶栏开关（即时生效，持久化）。
- 入口二：设置 → 语音面板 `#voicePanel` 新增「知识跟随」小节（说明文案 + 开关）。
- 语义：
  - **开**：录音过程中自动识别问题并推送答案；同时保留手动双击提问。
  - **关**：不自动答题；用户双击句子时仍可手动提问。
  - 详情页（已保存录音）**不自动答题**，双击手动提问不受开关限制。

### 5.2 自动链路

```
稳定句闭合
   │ 开关开？
   ▼
问题识别（问号/疑问词/长度/去重/冷却）
   │
   ▼
上下文构建（前 6 句 + 会议标题）
   │
   ▼
记事本检索（关键词 notebookSearch → 向量 vectorSearchNotes → 合并 Top3）
   │
   ▼
DSH 队列（忙则等待，单轮串行）→ dshInvoke + onDSHStream
   │
   ▼
答案卡片（流式渲染 → 落定 → 来源引用 / 存笔记 / 转待办 / 定位）
```

### 5.3 问题识别规则

只在**稳定句**闭合时判断（partial 不触发）：

1. 文本长度 ≥ 6 个字符（去空白后）。
2. 满足任一：
   - 以 `？` / `?` 结尾；
   - 命中疑问词：`什么 / 为什么 / 怎么 / 如何 / 是否 / 能否 / 请问 / 多少 / 哪 / 谁 / 何时 / 多久 / 可不可以 / 有没有`。
3. 与最近 3 个已触发问题做归一化相似度比较，> 0.85 直接丢弃（去标点、去空白后按字符 bigram 计算）。
4. 同一说话人 10 秒内最多触发 1 次。
5. 全局冷却 15 秒；单场最多自动回答 12 次；队列深度 3。超出时只在答案栏提示「已达到本场自动回答上限」，不弹窗。

**噪声过滤（P1）**：若问题后 2 句内出现了明显的回答（如「是这样的」「因为」开头），可撤销该问题的自动回答；P0 不做。

### 5.4 上下文与检索

- 会议上下文：当前问题之前最多 6 句稳定转写（约 300 字）+ 会议标题。
- 记事本检索（`knowledgeRetriever.js`）：
  1. 从问题中提取 2-4 个关键词（去停用词与标点）；
  2. 对每个关键词调用 `notebookSearch(keyword)`，按 noteId 合并；
  3. 向量索引就绪时，用完整问题调用 `vectorSearchNotes({ query, limit: 5 })`，失败静默降级；
  4. 排序：关键词命中数 > 向量相似度 > 最近更新时间；取 Top3；
  5. 每篇截取 400 字，并生成「标题 + 命中片段」引用信息。
- 当前会议自身的临时转写不参与记事本检索（避免自我引用），只作为「会议上下文」。

### 5.5 DSH 调用、并发与额度

- **单场录音复用一个会话**：第一次提问不传 `sessionId`（由 DSH 新建），渲染层从首个 `{ event: 'session', sessionId }` 事件取得 sid 并记录；同一场录音（一次采集或一次详情页打开）内的后续问题都带上该 sid 复用同一会话，录音结束或页面关闭后清空，下一场重新创建。每个问题的 prompt 仍自带全部上下文，不依赖会话历史。
- **豆包 CLI 引擎同样复用**：首次运行从 `stderr.log` 的 `{"type":"session","session_id":"…"}` 解析会话 id 并记录，后续问题以 `--resume` 续聊同一会话；作用域与 DSH 一致（一场录音一个会话，重新 attach 后清空）。
- **单轮串行**：`knowledgeFollow` 内置队列（并发 1）。调用前通过新增只读 IPC `dsh:get-status` 查询 `{ busy }`；忙则每 2 秒重试，最多等 60 秒，超时卡片显示「小忆正忙」+ 重试按钮。
- **额度**：`dsh:get-status` 一并返回 `{ searchUsed, searchLimit }`；接近上限时答案卡片底部提示，不阻断回答（搜索是 DSH 内部 harness，关闭与否由主进程策略决定）。
- **超时**：单问 60 秒无 `done` 则中止并展示「回答超时」，不影响录音与转写。
- **未配置 DSH**：开关可打开，但答案栏显示「DSH 未配置，去设置」；手动提问给出同样引导。

### 5.6 会议结束后的问答整理

- **触发**：采集保存成功后把音频路径写入 `sessionStorage.memora:qaDigestPending`；工作台打开该录音时自动整理一次（删除标记，避免重复调用模型）。历史录音在问答 Tab 显示「整理本场问题」按钮，手动触发。
- **输入**：本场旁车 `answers` 最近 40 条（总量 ≤16000 字），提示词要求合并语义重复问题、统一答复口径、保留结论/数字/负责人/时间，输出 `{items:[{question,answer}]}` JSON，最多 40 条。
- **引擎**：复用当前知识跟随引擎（`KnowledgeRunner.runPrompt`），不检索资料、不带会话，超时放宽到 180 秒；失败时在问题清单区域展示错误与重试。
- **存储**：整理结果写入旁车 `qaDigest = { generatedAt, items[] }`（`audio-segments:set-digest`）；后续保存转写/说话人时保留该字段。问答 Tab 顶部渲染「问题清单 · 统一答复」；有新问答时提示「有新问答，建议重新整理」。

**Prompt 模板**（systemRole）：

```
你是会议实时知识助手。只依据【会议上下文】与【资料】回答，不得编造。
输出要求：
1. 先给结论，控制在 120 字以内；
2. 再给 1-3 条依据，每条不超过 60 字；
3. 资料不足时直接回答「资料中未提及」，并说明还需要什么信息；
4. 末尾标注引用的资料编号，如 [1][2]。
```

user 消息：

```
【会议标题】…
【会议上下文】
说话人 A：…
说话人 B：…
【资料】
[1] 《Q3 复盘》 片段：…
[2] 《客户拜访-火山》 片段：…
【当前问题】
这个季度的增长主要来自哪里？
```

### 5.6 答案卡片

字段：`id`、问题、说话人、时间点、答案（流式）、来源列表、耗时、状态（排队中 / 回答中 / 完成 / 失败）。

操作：

| 操作 | 行为 |
|---|---|
| 存为笔记 | `notebookAddNote({ content: '问：…\n答：…\n来源：…', category: 'general', tags: ['知识跟随'] })` |
| 转待办 | `Store.addTask`；详情页描述追加 `音频引用：memora-audio://<noteId>?t=<startMs>`；采集页先入 `pendingTasks`，保存拿到 noteId 后再补引用 |
| 定位 | 详情页 `AudioPlayer.seekMs(startMs, true)`；采集页高亮对应转写行 |
| 重新生成 | 重新走一次检索 + DSH（不受冷却限制），完成后覆盖原答案并同步旁车 |
| 删除 | 详情页「问答」Tab 内删除一条，调用 `audio-segments:delete-answer` |
| 收起 | 折叠卡片，保留标题行 |

**落盘（已确认：写入语音旁车）**

- 采集页：答案先记在内存，点「完成」时随 `audioSegmentsSave` 一次性写入旁车；若停止时仍有答案在流式输出，最多等待 3 秒，未完成的答案不入库。
- 详情页：手动提问在 `dsh` 事件 `done` 后调用 `audio-segments:append-answer` 立即写入；写入失败不影响界面展示，仅提示「答案未保存」。
- 上限：单场最多保留 100 条，超出丢弃最旧一条；`answer` ≤4000 字，`question` ≤1000 字，来源 ≤5 条，`cleanAnswers` 统一截断。
- 旁车写入是本地小文件追加式重写，不涉及音频，不影响播放。

### 5.7 手动提问与「双击提问 / 右键编辑」

`audioTranscript.js` 交互调整：

| 操作 | 现在 | 调整后 |
|---|---|---|
| 双击句子文本 | 行内编辑 | **提问**（打开答案抽屉并流式回答） |
| 右键句子文本 | 无 | **行内编辑**（`contextmenu` + `preventDefault`） |
| 双击说话人标签 | 重命名 | 保持重命名 |
| 单击句子 | 定位播放 | 不变 |

实现要点：

```js
// init(opts) 新增 onAsk 注入
init(opts) {
  ...
  this._onAsk = opts.onAsk || function () {};
  box.addEventListener('dblclick', (e) => this._onDblClick(e));
  box.addEventListener('contextmenu', (e) => this._onContextMenu(e));
}

_onDblClick(e) {
  const row = e.target.closest('.aks-utt');
  if (!row || this._selectMode) return;
  if (e.target.closest('.aks-utt-speaker')) { /* 保持重命名 */ return; }
  if (!e.target.closest('.aks-utt-text')) return;
  const idx = this._rowIndex(row);
  const u = this._segments?.utterances?.[idx];
  if (u) this._onAsk(u, idx);
}

_onContextMenu(e) {
  const row = e.target.closest('.aks-utt');
  if (!row || this._selectMode) return;
  if (!e.target.closest('.aks-utt-text')) return;
  e.preventDefault();
  const idx = this._rowIndex(row);
  const u = this._segments?.utterances?.[idx];
  if (u) this._startEdit(row, u);
}
```

- 行 `title` 文案改为「双击提问 · 右键编辑」；说话人标签保持「双击重命名」。
- 工作台注入：

```js
window.AudioTranscript.init({
  container: ...,
  onSeek: ...,
  onEdit: ...,
  onRenameSpeaker: ...,
  onAsk: (u, idx) => window.KnowledgeFollow.ask({
    source: 'workspace',
    noteId: this._noteId,
    utterance: u,
    contextUtterances: (this._segments?.utterances || []).slice(Math.max(0, idx - 6), idx)
  })
});
```

- 详情页答案宿主：`#aksRoot` 内新增右侧抽屉 `.kf-drawer`（360px，非模态，可关闭），不改变现有双栏布局；打开时右栏内容区宽度自适应收缩。
- 采集页答案宿主：右栏 `.vc-answers`，与详情页共用 `KnowledgePanel` 渲染函数。

### 5.8 文件落点（新增，均 ≤500 行）

| 文件 | 行数预估 | 职责 |
|---|---|---|
| `src/scripts/knowledge/knowledgeFollow.js` | ~280 | 编排：开关、队列、DSH 调用、事件过滤、与两个宿主衔接 |
| `src/scripts/knowledge/knowledgeQuestion.js` | ~110 | 问句识别、归一化、相似去重、冷却与配额 |
| `src/scripts/knowledge/knowledgeRetriever.js` | ~170 | 关键词提取、`notebookSearch` + `vectorSearchNotes` 合并、Top3 截断 |
| `src/scripts/knowledge/knowledgePanel.js` | ~240 | 答案卡片 / 抽屉 DOM、流式渲染、操作按钮 |
| `src/scripts/audio/audioQaHistory.js` | ~140 | 详情页「问答」Tab 渲染、跳转原句、删除 |
| `src/styles/knowledge-follow.css` | ~240 | 卡片、抽屉、问答历史、来源引用、状态样式 |

修改点：

- `src/scripts/audio/audioTranscript.js`：新增 `onAsk` 注入、`contextmenu` 监听、双击分支调整（预计 +35 行，仍在 500 行内）。
- `src/scripts/audio/audioWorkspace.js`：`AudioTranscript.init` 增加 `onAsk` 一行；`_ensureDom` 后挂载抽屉；`switchTab` 增加 `qa` 分支并调用 `AudioQaHistory.render`（预计 +15 行，当前 472 行 → 约 487 行，仍在 500 内；若实施中超限，先把渲染逻辑外移到 `audioQaHistory`）。
- `src/scripts/audio/audioWorkspaceDom.js`：Tab 栏新增「问答」、主体新增 `#aksPanelQa`（+8 行）。
- `src/scripts/audio/audioSidecar.js`：`emptySegments/load/save` 透传 `answers`（+3 行）。
- `main-process/audio/segmentsStore.js`：新增 `cleanAnswers`，`normalize` 输出 `answers`（+35 行）。
- `main-process/ipc/audioSegments.js`：新增 `audio-segments:append-answer` / `delete-answer`（+60 行）。
- `src/index.html`：新增资源引用与设置页开关。
- `src/scripts/store.js`：`defaultSettings` 新增 `knowledgeFollow: false`。
- `preload.js`：新增 `dshGetStatus`、`audioSegmentsAppendAnswer`、`audioSegmentsDeleteAnswer` 白名单。
- `main-process/ipc/dshStatus.js`（新增 ~45 行）+ `main.js` 注册一行：只读状态 IPC。

---

## 6. 数据与接口

### 6.1 新增设置项

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `knowledgeFollow` | boolean | `false` | 录音中自动识别问题并推送答案 |

> 冷却 15 秒、单场 12 次、队列 3 个、等待 60 秒均作为模块内常量，不做成用户配置，避免设置项膨胀。

### 6.2 旁车 v2

在现有结构上**递增新增** `answers` 字段，旧旁车读取时补 `[]`，不迁移、不改版本号：

```json
{
  "version": 2,
  "language": "zh-CN",
  "durationMs": 754000,
  "speakers": [{ "id": "spk1", "label": "说话人 A", "color": "#007aff" }],
  "utterances": [{ "id": "u1", "startMs": 0, "endMs": 3200, "text": "…", "speakerId": "spk1" }],
  "chapters": [{ "title": "标记 1", "startMs": 312000, "endMs": 360000 }],
  "answers": [
    {
      "id": "a1",
      "mode": "auto",
      "question": "这个季度的增长主要来自哪里？",
      "answer": "主要来自华东区续费……",
      "utteranceId": "u12",
      "startMs": 312000,
      "endMs": 318000,
      "speakerId": "spk1",
      "sources": [{ "noteId": "n1", "title": "Q3 复盘", "snippet": "…" }],
      "createdAt": "2026-11-19T07:12:00.000Z"
    }
  ]
}
```

- `answers` 由 `segmentsStore.cleanAnswers` 归一化：校验 `question/answer/startMs`，截断文本，来源最多 5 条，单场上限 100 条。
- 写入路径：采集页保存时随 `audioSegmentsSave` 一次写入；详情页手动提问通过 `audio-segments:append-answer` 追加。
- 旧版本 Memora 读到含 `answers` 的旁车时不会报错（未知字段被忽略）；旧版本若再次保存旁车会丢失 `answers`，升级后不再发生。新版本读旧旁车补空数组。
- 「存为笔记」仍然独立生效，与旁车答案不冲突。

### 6.3 IPC

复用：

| 通道 | 用途 |
|---|---|
| `notebook:save-audio` | 音频落盘 |
| `notebook-add-note` | 建会议记录笔记 |
| `audio-segments:save` | 写旁车 v2（含 chapters + answers） |
| `notebook-search` | 关键词检索 |
| `vector:search-notes` | 语义检索（失败降级） |
| `dsh:invoke` / `dsh:stream` | 流式问答 |

新增：

| 通道 | 入参 | 返回 |
|---|---|---|
| `dsh:get-status` | 无 | `{ success, busy, searchUsed, searchLimit }` |
| `audio-segments:append-answer` | `{ audioPath, answer }` | `{ success, count }`，读旧旁车 → 按 id upsert → 写回，不改 utterances |
| `audio-segments:delete-answer` | `{ audioPath, answerId }` | `{ success, count }` |

> `append-answer` 采用 id upsert：重新生成同一问答时传相同 `id` 即覆盖，不会产生重复条目。

装配：`main-process/ipc/dshStatus.js` 导出 `register({ getTurnService, getSearchUsage })`；`main.js` 在 DSH 装配之后调用一次；`audio-segments:append-answer` / `delete-answer` 落在既有 `main-process/ipc/audioSegments.js`。`preload.js` 白名单新增 `dshGetStatus`、`audioSegmentsAppendAnswer`、`audioSegmentsDeleteAnswer`。

### 6.4 模块契约

```
VoiceCapture.open()                     打开采集工作台
VoiceCapture.close()                    关闭并丢弃未保存录音
VoiceCapture.isActive()                 是否正在采集（防重复入口）

KnowledgeFollow.onUtterance(u)          稳定句输入（采集页调用，内部判断开关/规则）
KnowledgeFollow.ask(ctx)                手动提问 { source, noteId, utterance, contextUtterances }
KnowledgeFollow.attach({ host, mode })  挂载答案面板（mode: 'capture' | 'workspace'）
KnowledgeFollow.detach()                卸载
KnowledgeFollow.isEnabled() / setEnabled(bool)
```

所有模块以 `window.VoiceCapture` / `window.KnowledgeFollow` / `window.KnowledgePanel` 暴露，不 require 主入口，不读写父作用域。

---

## 7. 隐私、性能与成本

### 7.1 隐私

- 音频全程只存本地，不上传；只有检索到的**文本**与问题进入 DSH。
- 知识跟随默认关闭；开启时在采集页顶部常驻可见状态，关闭立即停止后续提问（在途请求允许完成）。
- 问答答案随旁车仅存本地（`answers` 字段），不进入云端；「存为笔记」才会额外写入记事本。
- 日志不打印转写正文、问答正文与 API Key；DSH 请求日志沿用现有截断策略。

### 7.2 性能

- 实时转写 DOM 只保留最近 400 行，更早内容折叠为「已折叠 N 句」，避免长会议 DOM 膨胀。
- 答案流式渲染节流 100ms，避免每个 delta 触发重排。
- 客户端分句在 `accumulatedText` 变化时增量处理，不重复解析全文。
- 1 小时 webm 约 30-60MB，`MediaRecorder` 内存累积可接受；保存后立即释放 Blob 引用。

### 7.3 成本

- 每个问题一次 DSH 轮次；冷却 15 秒 + 单场 12 次上限，最坏情况单场 12 次调用。
- 检索优先走本地 `notebookSearch`，向量检索仅在索引就绪时调用一次。
- 不自动开启联网搜索；DSH 的搜索额度策略沿用主进程现状。

---

## 8. 验收标准

### 8.1 F1

1. 点击侧栏话筒 2 秒内进入采集工作台并开始计时；拒绝麦克风权限时给出系统设置指引，不进入死循环。
2. 说话 3 秒内出现稳定句，未稳定部分为灰色 partial；手动滚动后 5 秒内不被自动滚动打断。
3. 暂停后计时停止、无新文本；恢复后继续同一录音，最终只有一个 webm。
4. 标记在转写流中可见；完成后详情页章节包含标记生成的条目。
5. 完成后 5 秒内生成「会议记录」分类的语音笔记，并自动打开语音工作台；双栏、说话人、播放跟随、章节正常。
6. 取消不产生笔记、不残留音频文件。
7. 连续两场内容完全相同的录音，第二场不被内容去重丢弃。
8. ASR 启动失败时仍可仅录音保存，详情页按正文估算时间轴可播放。

### 8.2 F2

1. 默认关闭；重启应用后开关状态保持。
2. 关闭时录音中不自动答题；双击句子可手动提问，右键句子进入编辑，说话人标签双击仍重命名。
3. 开启后，问句闭合 10 秒内出现答案卡片；相似问题不重复触发；超过单场上限有明确提示。
4. 答案引用记事本来源可点击跳转；资料不足时明确回答「资料中未提及」。
5. DSH 忙碌时进入队列或提示重试，录音与转写不中断。
6. 未配置 DSH 时给出设置引导，不崩溃。
7. 详情页双击提问流式返回，答案可存笔记 / 转待办 / 定位原句。
8. 采集页产生的答案在保存后写入旁车 `answers`；重新打开详情页，在「问答」Tab 可见并可按时间跳回原句。
9. 详情页手动提问完成后立即追加到旁车；删除一条后重新打开不再出现。
10. 旧版本旁车（无 `answers` 字段）打开正常，问答 Tab 显示空态。

---

## 9. 里程碑

| 阶段 | 内容 | 产出 |
|---|---|---|
| M1 | F1 采集工作台：录音、实时转写、暂停、标记、保存、打开工作台 | `voice/` 四模块 + CSS + 入口接线 |
| M2 | 转写交互改造 + 手动提问 + 问答落旁车：双击提问、右键编辑、答案面板、详情页抽屉与「问答」Tab | `knowledge/` 基础模块 + `audioQaHistory` + `audioTranscript` 改造 + 旁车 `answers` |
| M3 | 自动知识跟随：问题识别、检索增强、DSH 队列、开关持久化、设置入口 | `knowledgeFollow` 完整链路 + `dsh:get-status` |
| M4 | 打磨：i18n、空态、错误提示、验收用例回归 | 验收清单与测试记录 |

---

## 10. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 实时 ASR 只有累积全文，没有逐句事件 | 采集页分句可能与权威时间轴不一致 | 展示用客户端分句，落盘以 `asrStop().utterances` 为准 |
| ASR 无暂停 API | 暂停实现受限 | P0 软暂停（track 静音 + 连续录制）；P1 再做分段续录 |
| DSH 单轮串行，用户可能同时在对话 | 知识跟随请求排队或失败 | `dsh:get-status` + 队列 + 60 秒超时 + 重试按钮 |
| 自动答题过于频繁，干扰会议 | 体验下降、成本上升 | 15 秒冷却、单场 12 次、相似去重、同说话人 10 秒限流 |
| 记事本检索命中率低 | 答案质量差 | 关键词多路召回 + 向量检索增强 + 明确「资料中未提及」 |
| 笔记全局去重 | 第二场相同内容保存失败 | 去重时追加标题后缀重试一次 |
| 采集页长会议 DOM 膨胀 | 卡顿 | 最近 400 行窗口 + 折叠更早内容 |
| 麦克风指示灯在暂停时仍亮 | 用户误以为仍在收音 | UI 明确显示「已暂停 · 麦克风保持连接」，并在设置说明中解释 |
| 旁车新增 `answers` 字段 | 旧数据 / 旧版本兼容风险 | 字段可选、读取补空数组、不升版本号；`cleanAnswers` 统一校验与截断 |
| 问答写入失败 | 答案丢失 | 采集页随保存一次性写入；详情页写入失败仅提示「答案未保存」，界面仍可见 |

---

## 11. 已确认决策

| 决策 | 结论 |
|---|---|
| 点击话筒是否立即录音 | **立即开始**，顶部提供醒目「完成 / 取消」 |
| 暂停方案 | **软暂停**：`track.enabled = false` + 连续录制，单文件；指示灯常亮并在 UI 说明 |
| 自动跟答频率 | **冷却 15 秒 / 单场 12 次**，队列深度 3，同说话人 10 秒限流 |
| 答案落盘 | **写入语音旁车** `answers` 字段；详情页新增「问答」Tab 回看、定位与删除 |

本期不再保留其他开放问题。下一步按 M1 → M2 → M3 实施，每个阶段单独验证并回归既有语音工作台功能。
