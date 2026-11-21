# Memora 设置精简 + DSH 对话配置设计方案

> 版本：草案 v1（待确认，暂不实施）
> 日期：2026-11-15
> 适用代码：Memora Vault 3.6.12
> 目标：回答「现在能否用 DSH 对话改配置」，并给出「设置菜单精简 + 关于页配置说明 + 对话配置全量落地」的设计

---

## 0. 结论摘要

**当前不支持通过 DSH 对话修改任何 Memora 配置。**

- DSH 启动时会自动挂接 Memora MCP（`cordis.patch.yml` 受管块 `# >>> memora-mcp`），共 33 个工具，可读写任务、笔记、记忆、知识、画像，可读取文件库与日程。
- 配置相关只有 **1 个只读工具** `memora_get_config`，底层是网关 `GET /api/config`，返回版本、语言、DSH provider/model/baseUrl、功能开关等**非敏感公开配置**。
- 网关没有任何写配置路由；MCP 没有 `memora_set_config` 类工具；主进程没有「配置注册表」。
- DSH 即使能通过文件工具碰到 `settings.json`，也**不能**作为写入方案：主进程 `settingsCache` 是权威内存态，直接改磁盘会在下一次 `saveSettings()` 时被覆盖，且不会触发生效逻辑（DSH 运行时重启、主题刷新等）。

现状能力矩阵：

| 能力 | DSH 对话 | 依据 |
| --- | --- | --- |
| 读取公开配置（版本/语言/provider/model/开关） | ✅ 支持 | `memora_get_config` |
| 读取密钥类配置（API Key / Secret / Token） | ❌ 不支持（也不应回显） | `/api/config` 明确脱敏 |
| 修改任意 Memora 配置 | ❌ 不支持 | 无写路由、无写工具 |
| 修改 DSH 自身配置（provider/model/key） | ❌ 不支持（只能改 Memora 设置里的 DSH 面板） | 无对应工具 |
| 重启 DSH 运行时 / 工作台 | ❌ 对话不可触发 | 仅 UI 按钮 / 设置保存后自动同步 |

**本方案要做的事：**

1. 建立统一「配置注册表 + 读写适配器」，让所有配置项有稳定 key、类型、默认值、敏感级别、生效方式。
2. 网关新增配置读写路由，MCP 新增 4 个配置工具，DSH 即可通过对话读取、预览、确认、写入、重置配置。
3. 设置从 18 个平铺 Tab 精简为 **6 个一级分组**（组内二级导航），降低认知负担。
4. 「关于」页新增「配置总览 + 用对话配置 Memora」区块，作为配置索引与对话引导入口。

---

## 1. 现状调研

### 1.1 DSH 挂接方式（已实现）

- `main.js` → `ensureDshMemoraMcp(dshHome)`：向 `{userData}/dsh-home/cordis.patch.yml` 写入受管块，启动 `src/mcp/memora-server.js`，并注入 `MEMORA_USER_DATA` / `MEMORA_GATEWAY_URL` / `MEMORA_TOKEN`。
- MCP 是薄壳：所有工具调用经 `http://127.0.0.1:<port>` 访问应用内嵌网关（`src/gateway/server.js`），与运行中的 Memora 共享同一份数据。
- 设置变更后 `main-process/dsh-config-sync.js` 会防抖关闭 SDK 运行时、重启 Web 工作台；`provider-route.js` 每轮把 provider 路由写入 `settings.yaml` 与 profile patch。

### 1.2 配置存储现状（关键问题：来源分散）

| 存储位置 | 内容 | 权威方 | 对话可写难点 |
| --- | --- | --- | --- |
| `{userData}/settings.json`（约 72 个键） | LLM、ADP、CC、DSH、ASR、pet.*、auth、daily 计数等 | 主进程 `settingsCache` | 可写，但需按域调用既有 setter，不能裸写 |
| 渲染层 `localStorage`（`Store.SETTINGS_KEY`） | 外观、上下文注入、提醒、保险库部分开关、记事本排序 | 渲染进程 | 主进程无法直接改；需桥接或迁移 |
| `localStorage: memora_sync_settings` | 云同步开关、服务器地址、同步范围 | 渲染进程 SyncEngine | 同上 |
| 域配置（IPC 维护） | 剪贴板频率/阈值、保险库策略、向量重排 | 主进程各域模块 | 可写，但入口是各域 IPC，不是 settings.json |
| 数据文件（非配置） | `profile.json`、`experts.json`、`prompts/`、`memory/` | 各业务域 | 已有部分 MCP 工具，本次不并入配置注册表 |

> 设计原则：**对话写配置必须复用现有的 setter / IPC 生效链路**，而不是直接改 `settings.json`。否则会出现「磁盘改了、内存没改」「UI 不刷新」「DSH 不重启」三类不一致。

### 1.3 设置菜单现状（18 个 Tab 平铺）

顺序：`LLM / Agent / M-Agent / DSH / 专家 / Prompt / 画像 / 记忆 / 上下文 / 外观 / 同步 / 提醒 / 语音 / 备份 / 向量库 / 剪贴板 / 保险库 / 关于`

问题：

1. 一级入口过多，横向 Tab 在窄窗口下溢出，靠横向滚动才能看全。
2. 分组无逻辑：模型、个人数据、外观、安全混在一条线上。
3. 「关于」里已有大量集成说明，但缺少「有哪些配置、怎么改」的总览。
4. 用户要改一个配置，需要记住它藏在哪个 Tab（例如「DSH 联网搜索」在 DSH，「剪贴板自动归类」在剪贴板，「桌宠大小」在外观）。

### 1.4 本次调研的关键文件

| 文件 | 作用 |
| --- | --- |
| `src/index.html` L1771-L1799 | 设置 Tab 定义 |
| `src/index.html` L1802-L3750 | 18 个设置面板 |
| `src/index.html` L3523-L3715 | 关于页 / 与智能体集成 |
| `main.js` L2213-L2245 | `loadSettings / saveSettings / setSetting` |
| `main.js` L6472-L6532 | `getDSHConfig / dsh:set-config` |
| `main.js` L6289-L6349 | `ensureDshMemoraMcp()` |
| `main-process/dsh-config-sync.js` | 配置变更后 DSH 同步 |
| `src/gateway/server.js` L434 | 唯一配置路由 `GET /api/config` |
| `src/mcp/memora-server.js` L429-L433 | 唯一配置工具 `memora_get_config` |
| `src/scripts/store.js` L283-L301 | 渲染层 localStorage 设置 |

---

## 2. 配置项全量清单（用于注册表与关于页）

> 说明：
> - 「对话」列：✅ 本期可配置；⏳ 二期（需迁移渲染层存储）；🔒 仅 UI（涉及系统弹窗或不可持久化）。
> - 「敏感」：secret = 密钥/令牌；normal = 普通；danger = 会影响数据或需重启。
> - 「生效」：hot = 立即；dsh = DSH 运行时/工作台重载；session = 下次会话；restart = 需重启应用；manual = 操作类不自动执行。

### 2.1 分组一：模型与智能体

| 配置域 | 配置项（建议 key） | 作用 | 存储 | 敏感 | 生效 | 对话 |
| --- | --- | --- | --- | --- | --- | --- |
| LLM 对话模型 | `llm.apiKey` / `llm.baseUrl` / `llm.model` / `llm.dailyLimit` | 通用 AI 调用（笔记加工、记忆提炼等） | settings.json | secret / normal | hot | ✅ |
| LLM 大用量 | `llm.highVolume.apiKey` / `.baseUrl` / `.model` | 大上下文任务专用模型 | settings.json | secret / normal | hot | ✅ |
| ADP 智能助手 | `adp.appKey` / `adp.url` / `adp.agentName` | 豆包 ADP 助手接入 | settings.json | secret / normal | hot | ✅ |
| ADP 场景 AppKey | `adp.appKeys.knowledge/search/clustering/graph/activation/evolution/conflict` | 各 AI 能力独立鉴权 | settings.json | secret | hot | ✅ |
| ADP 腾讯云 | `adp.tencent.secretId` / `.secretKey` / `.botBizId` | 腾讯云 ASR/文档能力 | settings.json | secret | hot | ✅ |
| M-Agent（CC） | `cc.authToken` / `.baseUrl` / `.model` / `.permissionMode` / `.allowedTools` / `.maxTurns` / `.defaultWorkdir` / `.envVars` | 编码智能体运行参数 | settings.json + CC 配置 | secret / normal | session | ✅ |
| M-Agent OpenRouter | `cc.openrouter.apiKey` / `.baseUrl` / `.defaultModel` | OpenRouter 代理模型 | settings.json | secret / normal | session | ✅ |
| M-Agent 供应商 | `cc.providers.{volcano,volcanoAgent,deepseek,tencent}.{baseUrl,authToken,modelList,model}`；火山 Agent 追加图像/视频/向量模型与搜索、记忆开关 | 四类模型供应商 | settings.json | secret / normal | session | ✅ |
| DSH | `dsh.apiKey` / `dsh.provider` / `dsh.model` / `dsh.searchHarness` / `dsh.autoUpgrade` / `dsh.defaultWorkdir` / `dsh.registry` | DSH 智能体工作台 | settings.json | secret / normal | dsh | ✅ |
| 专家 | 专家、专家团（增删改、导入导出） | 业务角色配置 | `experts.json` | normal | hot | ⏳（数据域，非设置项） |
| Prompt | Prompt 文件内容、优化器模块与历史 | 提示词资产 | `prompts/` | normal | hot | ⏳（已有文件/专家工具，后续接入） |

### 2.2 分组二：个人与知识

| 配置域 | 配置项 | 作用 | 存储 | 敏感 | 生效 | 对话 |
| --- | --- | --- | --- | --- | --- | --- |
| 用户画像 | 姓名、英文名、角色、行业、联系人、项目、优先级触发词 | 个性化上下文 | `profile.json` | normal | hot | ⏳（已有 `memora_get_profile` 只读） |
| 记忆 | 手工记忆、类型/业务分类、批量整理、清空 | 长期记忆 | `memory/` | normal / danger | hot | ⏳（已有记忆 CRUD 工具） |
| 上下文注入 | `context.localEnabled` | 是否把本地上下文注入 AI | localStorage | normal | hot | ⏳ |
| 向量库 | 数据集合选择、重建、语义检索测试、`vector.rerank.enabled` | 语义检索能力 | `vector_db/` + 配置 | danger | manual | ⏳（重建/检索属操作，不自动执行） |

### 2.3 分组三：外观与交互

| 配置域 | 配置项 | 作用 | 存储 | 敏感 | 生效 | 对话 |
| --- | --- | --- | --- | --- | --- | --- |
| 外观 | `appearance.glassEffect` / `.orbEffect` / `.hoverEffect` | 视觉特效开关 | localStorage | normal | hot | ⏳ |
| 桌宠 | `pet.enabled` / `pet.name` / `pet.scale` / `pet.lookAtCursor` / `pet.initialPosition` | 小忆显隐、名称、大小、眼神跟随、位置 | settings.json + 渲染层 | normal | hot | ✅（pet.* 主进程侧） |
| 提醒 | `reminder.enoughTime` / `.nearDeadline` / `.overdue` / `.overdueInterval` / `.startupCheck` / `.notification` / `.inApp` / `.syncSystemCalendar` | 待办提醒策略 | localStorage | normal | hot | ⏳ |
| 语音 ASR | `asr.provider` / `asr.volcano.apiKey` / `asr.tencent.appId` / `.secretId` / `.secretKey` / `.engineModel` | 语音转写供应商 | settings.json | secret / normal | hot | ✅ |
| 剪贴板 | `clipboard.freqEnabled` / `.bufferEnabled` / `.associationEnabled` / `.splitPromptEnabled` / `.expertAutoProcess` / 6 个频率与阈值 | 剪贴板自动采集与处理 | 剪贴板域配置（IPC） | normal | hot | ✅（经域适配器） |

### 2.4 分组四：数据与安全

| 配置域 | 配置项 | 作用 | 存储 | 敏感 | 生效 | 对话 |
| --- | --- | --- | --- | --- | --- | --- |
| 云同步 | `sync.enabled` / `.serverUrl` / `.scope.tasks/notes/knowledge/clipboard/conversations` | 多端同步 | localStorage `memora_sync_settings` | secret（服务器地址） | hot | ⏳ |
| 备份 | 导出密码、导入解密密码 | 一次性操作 | 不持久化 | secret | manual | 🔒（必须系统文件弹窗） |
| 保险库 | `vault.autoLock` / `.idleTimeout` / `.lockOnLeave` / `.enableTouchID` / `.sensitiveSuggestion` / 修改密码 | 私密数据保护 | Store + vault 域 | normal / danger | hot | ⏳（改密码必须 UI） |

### 2.5 分组五：关于

| 内容 | 说明 | 对话 |
| --- | --- | --- |
| 版本、网关地址、MCP/CLI 集成、33 个工具 | 现有内容，保留 | 只读 |
| 配置总览（新增） | 分组展示全部配置项、当前值（脱敏）、默认值、生效方式 | 只读 |
| 用对话配置 Memora（新增） | 引导步骤 + 示例话术 + 复制按钮 + 打开 DSH 工作台 | 入口 |

---

## 3. 对话化配置架构设计

### 3.1 总体链路

```
用户在 DSH 对话
      │  "把 DSH 模型换成 doubao-seed-2.1-turbo，并关闭联网搜索"
      ▼
DSH Agent 调用 MCP 工具（stdio）
      │  memora_config_get / memora_config_set
      ▼
src/mcp/memora-config-tools.js（薄壳，仅转发）
      │  HTTP + Bearer Token
      ▼
src/gateway/config-routes.js（新增路由）
      │  校验、敏感项策略、审计
      ▼
main-process/config/service.js（配置服务，唯一写入口）
      │  按 key 查注册表 → 调用适配器
      ├─ main-setting 适配器 → 复用 setAPIConfig / ccSetConfig / dshSetConfig / setSetting
      ├─ clipboard 适配器 → 复用剪贴板 IPC 域
      ├─ vault 适配器 → 复用 vault IPC 域
      └─ pet 适配器 → 复用 pet manager
      ▼
生效 + 广播
      ├─ webContents.send('config:changed', diff) → 设置 UI / 主界面同步
      ├─ dshConfigSync.applyConfigChange() → DSH 运行时/工作台重载
      └─ restartRequired 项 → 返回提示，不自动重启
```

### 3.2 配置注册表（核心）

新增 `main-process/config/registry.js`，每个配置项一条元数据。示意：

```js
{
  key: 'dsh.model',
  group: 'agent',
  label: { zh: 'DSH 模型', en: 'DSH model' },
  description: 'DSH 智能体工作台使用的模型名称，留空时回退到 LLM 模型',
  type: 'string',
  default: '',
  sensitivity: 'normal',        // normal | secret | danger
  apply: 'dsh',                 // hot | dsh | session | restart | manual
  writable: true,
  requiresConfirm: false,       // true 时必须在对话中二次确认
  adapter: 'main-setting',      // main-setting | clipboard | vault | pet | renderer-store
  storageKey: 'dsh_model',
  validator: { maxLength: 120 },
  examples: ['把 DSH 模型换成 doubao-seed-2.1-turbo']
}
```

约定：

1. **key 稳定**：一旦发布不重命名；UI、MCP、文档统一使用 key。
2. **类型收敛**：`string | number | boolean | enum | path | secret | string[]`。
3. **敏感项**：`sensitivity: 'secret'` 的读取只返回 `{ isSet, masked }`，永不返回明文。
4. **危险项**：清空记忆、重建向量库等不放进配置注册表，继续走业务工具；配置注册表只放「设置项」。
5. **默认值**：必须来自代码默认值，不复制用户当前值。
6. **生效方式**：由注册表声明，服务层统一处理，避免每个工具各写一套。

### 3.3 网关 API

在 `src/gateway/config-routes.js` 新增，`gateway/server.js` 只做一行注册：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/config/schema?group=` | 返回配置项元数据（不含当前值） |
| GET | `/api/config/values?group=&keys=a,b` | 返回当前值，secret 脱敏 |
| PUT | `/api/config` | 预览或写入：`{ changes:[{key,value}], dryRun, confirm }` |
| POST | `/api/config/reset` | 恢复默认：`{ keys?, group?, confirm }` |
| GET | `/api/config/audit?limit=` | 最近配置变更审计（不含值） |

保留现有 `GET /api/config`（公开配置）不变，避免破坏旧客户端。

写入返回示例：

```json
{
  "ok": true,
  "data": {
    "dryRun": false,
    "applied": [
      { "key": "dsh.model", "before": "deepseek-v4-flash", "after": "doubao-seed-2.1-turbo" }
    ],
    "skipped": [],
    "restartRequired": false,
    "dshReloaded": true,
    "warnings": ["联网搜索已关闭，DSH 运行时已重载"]
  }
}
```

### 3.4 MCP 工具设计

新增 `src/mcp/memora-config-tools.js`，由 `memora-server.js` 注册（只加 4-6 行，避免文件超 500 行）。

| 工具 | 参数 | 返回 | 用途 |
| --- | --- | --- | --- |
| `memora_config_schema` | `group?` | 配置项元数据列表 | 让模型知道「有哪些配置、key 是什么、类型/范围」 |
| `memora_config_get` | `group?`, `keys?` | 当前值（secret 脱敏） | 回答「现在用的是什么模型」 |
| `memora_config_set` | `changes[]`, `dryRun=true`, `confirm=false` | 差异预览 / 写入结果 | 修改配置 |
| `memora_config_reset` | `keys?`, `group?`, `confirm=false` | 重置结果 | 恢复默认 |

两次调用协议（防止模型「顺手改」）：

1. `memora_config_set({ changes, dryRun: true })` → 返回 before/after、敏感项、需重启项、风险提示。
2. 用户确认后，模型再调 `memora_config_set({ changes, confirm: true })` → 真正写入。
3. `sensitivity: 'secret'` 的项额外要求 `confirm: true`，且返回只显示 `已更新（不回显）`。
4. 相同的 `changes` 在 5 分钟内重复提交视为幂等，不重复触发 DSH 重载。

工具描述文案（直接可用）：

> `memora_config_set`：修改 Memora 设置项。默认 `dryRun=true` 只返回变更预览，不会写入；用户明确确认后必须再调用一次并传 `confirm=true`。密钥类配置写入后不会回显明文。涉及 DSH 的配置会自动重载 DSH 运行时；标记 `restart` 的配置会提示用户重启应用。

### 3.5 生效与广播

| apply | 服务层动作 | UI 表现 |
| --- | --- | --- |
| `hot` | 调用域 setter → `saveSettings()` → 广播 `config:changed` | 设置面板/主界面即时刷新 |
| `dsh` | 同上 → `dshConfigSync.applyConfigChange()`（1200ms 防抖） | 提示「DSH 已重载」 |
| `session` | 写入配置，不重启当前会话 | 提示「下次新会话生效」 |
| `restart` | 只写入 + 标记 | 返回 `restartRequired: true`，关于页/设置页显示「需重启」 |
| `manual` | 拒绝自动执行，返回操作指引 | 提供「打开设置」入口 |

### 3.6 安全与审计

1. **边界**：网关仅监听 `127.0.0.1`，Bearer Token 鉴权；DSH 的 token 通过受管块 env 注入，与应用同信任域。
2. **白名单**：只允许注册表中的 key；未知 key 直接报错并返回可用 key 列表（帮助模型自我纠正）。
3. **密钥只写**：`GET` 永不返回明文；`set` 结果只返回 `updated: true`；日志与审计不记录值。
4. **二次确认**：`secret` 与 `danger` 项必须 `confirm: true`；UI 设置页对敏感项仍保留独立入口。
5. **审计**：`{userData}/audit/config-changes.jsonl`，字段 `{at, source:'dsh'|'ui'|'gateway', key, action, ok}`，不含 before/after 值；按大小轮转（如 2MB）。
6. **并发**：服务层用串行队列，避免同一轮多处写入互相覆盖。
7. **禁止直写**：文档与错误提示中明确「不要直接编辑 settings.json」。

### 3.7 对话体验设计

用户在 DSH 中可直接说：

- 「现在 DSH 用的是哪个模型？把联网搜索关掉。」
- 「帮我把语音转写换成腾讯云，AppID 是 xxx。」
- 「桌宠调到 120%，名字改成小墨。」
- 「把剪贴板自动归类关掉，检测频率恢复正常。」
- 「我忘了 API Key 配没配，帮我查一下。」（只返回「已配置/未配置」）
- 「把 LLM 每日调用上限改成 2000。」

Agent 行为约定（写入 MCP 工具描述 + 关于页文案）：

1. 先 `memora_config_get` 查当前值。
2. 再 `memora_config_set({ dryRun: true })` 给用户看差异。
3. 用户确认后才 `confirm: true`。
4. 密钥类配置提醒用户「只写不回显」。
5. 失败时给出可执行的下一步（打开哪个设置页 / 缺什么参数）。

---

## 4. 设置菜单精简方案

### 4.1 推荐方案：6 个一级分组 + 组内二级导航

```
设置
├─ 模型与智能体     LLM · ADP 助手 · M-Agent · DSH
├─ 专家与提示词     专家 · Prompt
├─ 个人与知识       画像 · 记忆 · 上下文 · 向量库
├─ 外观与交互       外观/桌宠 · 提醒 · 语音 · 剪贴板
├─ 数据与安全       同步 · 备份 · 保险库
└─ 关于             版本与集成 · 配置总览 · 对话配置引导
```

- 左侧为 6 个一级项，点击后在右侧顶部出现组内二级 Tab（最多 4 个，不再横向滚动）。
- 设置弹窗默认宽度不变；窄窗口下左侧可折叠为图标。
- 增加「搜索设置」输入框：按配置项名称/关键词直接跳到对应组与项（注册表可直接提供索引）。
- 记住上次停留位置（`settings.lastGroup` / `lastTab`）。

### 4.2 旧 → 新映射

| 旧 Tab | 新分组 | 新二级导航 |
| --- | --- | --- |
| LLM | 模型与智能体 | LLM |
| Agent | 模型与智能体 | ADP 助手 |
| M-Agent | 模型与智能体 | M-Agent |
| DSH | 模型与智能体 | DSH |
| 专家 | 专家与提示词 | 专家 |
| Prompt | 专家与提示词 | Prompt |
| 画像 | 个人与知识 | 画像 |
| 记忆 | 个人与知识 | 记忆 |
| 上下文 | 个人与知识 | 上下文 |
| 向量库 | 个人与知识 | 向量库 |
| 外观 | 外观与交互 | 外观/桌宠 |
| 提醒 | 外观与交互 | 提醒 |
| 语音 | 外观与交互 | 语音 |
| 剪贴板 | 外观与交互 | 剪贴板 |
| 同步 | 数据与安全 | 同步 |
| 备份 | 数据与安全 | 备份 |
| 保险库 | 数据与安全 | 保险库 |
| 关于 | 关于 | 版本与集成 / 配置总览 |

18 个二级页全部保留，功能零删除；只改变导航层级。

### 4.3 备选方案与取舍

| 方案 | 一级入口 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A（推荐） | 6 组 | 认知负担低、扩展性好、保留全部功能 | 需改导航与少量 CSS | 采用 |
| B | 5 组（合并专家/Prompt 到模型，合并向量库到记忆） | 更少 | 「专家团」「Prompt 优化器」入口过深，老用户找不到 | 不采用 |
| C | 保留 18 Tab + 搜索 | 改动最小 | 未解决菜单过多的问题 | 不采用 |

---

## 5. 「关于」页改造设计

### 5.1 页面结构（自上而下）

```
┌──────────────────────────────────────────────┐
│ Logo  Memora Vault  v3.6.12                  │
│ 一句话描述                                    │
├──────────────────────────────────────────────┤
│ 🛰️ 网关状态 / 复制地址                        │
├──────────────────────────────────────────────┤
│ 🆕 配置总览                                   │
│  [模型与智能体 12 项] [个人与知识 8 项] ...    │
│  点击分组 → 展开配置表（名称/当前值/生效方式）  │
│  每行右侧：💬 用对话修改   ⚙️ 打开设置          │
├──────────────────────────────────────────────┤
│ 🆕 用对话配置 Memora                          │
│  1. 打开小忆 / DSH 工作台                      │
│  2. 直接说需求（示例话术 chips）                │
│  3. 确认变更预览                               │
│  4. 按提示生效（立即/重载/重启）                │
│  [复制引导话术] [打开 DSH 工作台]               │
├──────────────────────────────────────────────┤
│ 🔌 与智能体集成（现有 MCP / CLI 内容保留）      │
│ 🛠️ 33 个工具一览（追加 4 个配置工具）           │
├──────────────────────────────────────────────┤
│ ✨ 核心特色 / 📋 版本说明                       │
└──────────────────────────────────────────────┘
```

### 5.2 配置总览的呈现规则

- 只展示「可对话配置」与「需重启」标记，不展示密钥明文。
- 当前值列：`已配置（脱敏）` / `未配置` / 实际值（普通项）。
- 每行提供两个动作：
  - `💬 用对话修改`：复制一条示例话术到剪贴板，并打开 DSH 工作台。
  - `⚙️ 打开设置`：跳转到新分组的对应二级页。
- 暂不支持对话配置的项（如备份密码、Touch ID）标注 `需在设置中操作`，避免误导。

### 5.3 引导文案草案

标题：**用对话配置 Memora**

> 不用逐页翻设置。打开「小忆 / DSH 工作台」，直接告诉它你想怎么改，它会先给你看变更预览，确认后才写入。

示例话术（chips，点击复制）：

1. 「现在 DSH 用的是哪个模型？把联网搜索关掉。」
2. 「把 DSH 模型换成 doubao-seed-2.1-turbo。」
3. 「语音转写换成腾讯云，AppID 是 ___。」
4. 「桌宠调到 120%，名字改成小墨。」
5. 「关闭剪贴板自动归类。」
6. 「LLM 每日调用上限改成 2000。」
7. 「查一下我的 API Key 配没配。」
8. 「把提醒改成提前 30 分钟。」

安全提示：

> 密钥类配置只写不回显，所有变更都记录在本地审计日志中；涉及重启的配置会先提示你。

### 5.4 i18n

新增 key 前缀：`settings.about.config.*`、`settings.group.*`、`settings.search.*`。
注意：`src/scripts/pet-settings.js` 内有一份独立的 i18n 文案副本，新增文案时需同步，避免中英文不一致。

---

## 6. 文件落点与改动清单（遵循单文件 ≤500 行）

### 6.1 新增文件

| 文件 | 职责 | 预估行数 |
| --- | --- | --- |
| `main-process/config/registry.js` | 配置项元数据、分组、默认值、校验 | ~420 |
| `main-process/config/adapters.js` | main-setting / clipboard / vault / pet 适配器 | ~300 |
| `main-process/config/service.js` | 统一读写、dry-run、确认、串行队列、广播 | ~300 |
| `main-process/config/audit.js` | 配置变更审计（不含值） | ~120 |
| `main-process/ipc/config.js` | `config:*` IPC 注册 | ~120 |
| `src/gateway/config-routes.js` | 5 条配置路由 | ~220 |
| `src/mcp/memora-config-tools.js` | 4 个 MCP 工具（薄壳） | ~260 |
| `src/scripts/settingsConfigOverview.js` | 关于页配置总览渲染、复制话术、跳转 | ~350 |
| `src/styles/settingsConfigOverview.css` | 总览与引导区样式 | ~300 |

### 6.2 修改文件（仅装配/挂载，不写业务）

| 文件 | 改动 | 预估增量 |
| --- | --- | --- |
| `main.js` | require + `registerConfigIPC(ctx)` + 注入 getter | +8 行 |
| `src/gateway/server.js` | 调用 `registerConfigRoutes(...)` | +6 行 |
| `src/mcp/memora-server.js` | 调用 `configTools.register(this)` | +6 行 |
| `preload.js` | 暴露 `configList/configSet/configReset`（供设置页） | +10 行 |
| `src/index.html` | 设置 Tab 分组容器；关于页插入 `<div id="aboutConfigGuide"></div>` | +25 行 |
| `src/styles/main.css` | 设置导航分组样式（或迁到新 CSS） | +80 行 |
| `src/scripts/app.js` | 设置 Tab 切换适配新分组；打开设置时定位 | +60 行（超过则拆模块） |
| `src/scripts/i18n.js` | 新文案 | +40 行 |

> 说明：`src/index.html` 已近 4000 行，本次只加容器，不把配置总览的 DOM 写死在 HTML 里，由 `settingsConfigOverview.js` 渲染，避免继续膨胀。

### 6.3 配置注册表初始范围（建议）

- **P0 只读**：全部 `main-setting` 项 + `pet.*` + ASR + DSH + CC + ADP。
- **P1 可写**：上述全部，加 `clipboard.*`。
- **P2**：`vault.*`、`renderer-store` 项（外观/提醒/同步/上下文）迁移后接入。

---

## 7. 分阶段实施计划

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| P0 骨架与只读 | 注册表、适配器（只读）、`config:list` IPC、`/api/config/schema`、`/api/config/values`、`memora_config_schema/get`、关于页「配置总览」 | DSH 能回答「有哪些配置、当前值是什么」；关于页能展开全量清单；不改任何配置 |
| P1 对话写入 | `/api/config`、`memora_config_set/reset`、dry-run + confirm、审计、`config:changed` 广播、DSH 重载 | 对话完成「改 DSH 模型 + 关搜索」，settings.json 与设置 UI 一致；密钥不回显；审计有记录 |
| P2 全量覆盖 | 剪贴板/保险库适配器；渲染层 localStorage 设置迁移到 settings.json（启动缓存 + 异步写 + 广播）；菜单 6 组重构 | 外观/提醒/上下文/同步也能对话配置；设置菜单一级入口 = 6；旧入口可搜索到 |
| P3 体验优化 | 设置搜索、最近修改、话术模板、关于页跳转联动 | 用户可在 10 秒内从关于页发起一次配置变更 |

> 每阶段独立可交付；P0/P1 不依赖菜单重构，风险可控。

### 7.1 P2 渲染层设置迁移要点（高风险，单独评审）

1. 启动时主进程读取 settings.json 的 `ui` 命名空间，经 `ipcRenderer.sendSync('config:get-ui-settings')` 注入渲染层。
2. `Store.getSettings()` 优先读内存缓存，回退 localStorage（兼容旧数据）。
3. `Store.saveSettings()` 先写 localStorage 缓存，再异步 `config:set-ui-settings` 写主进程并广播。
4. 首次启动做一次性迁移：若 settings.json 无 `ui` 块且 localStorage 有值 → 写入 `ui` 块。
5. 迁移期间保留 localStorage 只读兜底，禁止双写冲突；用一个 `uiConfigVersion` 标记。

---

## 8. 风险与待确认

| # | 问题 | 建议 | 需用户确认 |
| --- | --- | --- | --- |
| 1 | 是否允许对话写入 API Key / Secret | 允许，但必须 `confirm: true`、只写不回显、审计不含值 | ✅ |
| 2 | 外观/提醒/同步等 localStorage 设置是否迁移到 settings.json | 建议迁移，否则无法「对话配置所有内容」；迁移有一次性风险，单独做 P2 | ✅ |
| 3 | 菜单是否按 6 组精简 | 建议采用；18 个二级页全部保留 | ✅ |
| 4 | 「专家/Prompt」是否并入「模型与智能体」 | 建议独立成「专家与提示词」，避免入口过深 | ✅ |
| 5 | 关于页是否展示当前值（脱敏） | 建议展示，密钥仅显示「已配置/未配置」 | ✅ |
| 6 | 对话写入是否自动重启应用 | 不自动；返回 `restartRequired`，由用户手动重启 | 默认 |
| 7 | 是否保留旧 MCP 工具名 | 保留；只新增，不删除、不改名 | 默认 |

### 8.1 明确不做的范围

- 不让 DSH 直接编辑 `settings.json`。
- 不把「清空记忆」「重建向量库」「导出备份」包装成配置写入工具。
- 不在本轮改动任何现有配置的默认值与业务行为。
- 不删除任何旧设置入口（只重组导航）。

---

## 9. 验收清单

### 9.1 只读（P0）

- [ ] `memora_config_schema` 返回全部分组与配置项元数据，未知 key 有明确报错。
- [ ] `memora_config_get` 对 secret 项只返回 `isSet/masked`。
- [ ] 关于页配置总览分组、计数、当前值与注册表一致。
- [ ] 不写入、不重启、不改变任何运行态。

### 9.2 写入（P1）

- [ ] `dryRun` 不产生任何磁盘/内存变更。
- [ ] `confirm:true` 后 settings.json、内存态、设置 UI 三处一致。
- [ ] DSH 配置变更后运行时/工作台按 `dsh-config-sync` 规则重载。
- [ ] 密钥写入后 `get` 不回显，审计无明文。
- [ ] 非法类型/越界值被拒绝，错误信息包含期望类型。
- [ ] 并发两次写入串行执行，无覆盖。

### 9.3 菜单与关于页（P2）

- [ ] 一级入口 6 个，18 个二级页全部可达。
- [ ] 窄窗口无横向滚动溢出。
- [ ] 搜索「联网搜索」可直接定位到 DSH 配置项。
- [ ] 关于页「用对话修改」可复制话术并打开 DSH 工作台。

### 9.4 回归

- [ ] 现有 `memora_get_config` 行为不变。
- [ ] 现有 MCP 33 个工具名称与参数不变。
- [ ] 设置保存、DSH 升级、备份导入导出不受影响。

---

## 10. 附：建议的配置 key 命名规范

```
llm.*                 通用模型
llm.highVolume.*      大用量模型
adp.*                 ADP 助手
cc.*                  M-Agent
dsh.*                 DSH
asr.*                 语音
pet.*                 桌宠
clipboard.*           剪贴板
vault.*               保险库
sync.*                云同步
appearance.*          视觉特效
reminder.*            提醒
context.*             上下文
vector.*              向量库
```

规则：

1. 全小写 camelCase，层级用 `.`。
2. 布尔项用肯定语义（`enabled` 而非 `disabled`）。
3. 密钥统一以 `apiKey` / `secretId` / `secretKey` / `authToken` 结尾。
4. 不在 key 中带 UI 位置信息（如 `tabDshModel`）。
5. 新增项必须先加注册表，再加 UI；禁止只加 UI 不加注册表。

---

**请确认以上设计后，我再按 P0 → P1 → P2 实施。重点需要你拍板：敏感密钥是否允许对话写入、是否接受 localStorage 设置迁移、菜单是否按 6 组精简。**
