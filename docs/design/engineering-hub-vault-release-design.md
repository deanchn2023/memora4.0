# 工程中心与研发库设计方案

> 版本：v3 · 2026-12-03
> 范围：CLI 优先的发布记忆；记事本「工程文档」分类；Phase 2 在 Memora 重新实现 SpecDeck 能力；底层代码索引，不做图谱展示
> 依据：已确认（混合密钥方案、CLI + Trae Skill、文档进记事本、改名「研发库」、索引+rg、P0 含 CLI 闭环）
> 状态：设计已确认，待开始 P0 开发

---

## 1. 结论先行

1. **新增「工程中心」**：按工程管理发布记录、文档、规格、任务、清单和代码索引。
2. **发布信息采用混合存储**：
   - 发布台账：版本、环境、服务器/数据库描述、变量键名、结果等非敏感信息，明文存储；
   - 敏感值：Token、密码、私钥、连接串等，加密存入「研发库」，台账只保存引用。
3. **备忘录取代文档库作为文档入口**：记事本新增分类「工程文档」，每个工程一个文件夹；研发库只引用文档，不复制正文。
4. **保险箱改名为「研发库」**：定位从「加密笔记」升级为「工程密钥、发布配置与敏感档案」；内部代码/数据路径继续叫 vault，避免迁移风险。
5. **CLI 是 Trae 集成主通道**：Memora 提供 `memora` CLI，Trae 创建 Skill 调用 CLI，完成发布前取上下文、发布后记录、代码/文档检索；不依赖 MCP。
6. **SpecDeck 能力最终在 Memora 内重新实现**：目标是不再起第二个服务；优先级低于发布管理，放在 Phase 2。Phase 0 只保留数据模型与文档引用，不阻塞发布闭环。
7. **首版不做图谱可视化**：代码索引保存文件、符号、导入关系即可，供 CLI 快速检索；UI 只做搜索与结果列表。
8. **P0 优先发布管理**：研发库、工程/发布台账、工程文档、CLI 发布上下文与记录、Trae Skill 一次形成闭环。

---

## 2. 命名设计：保险箱 → 研发库

### 2.1 推荐名称

**研发库**（英文：R&D Vault）

- 覆盖范围比「保险箱」广：密钥、发布配置、工程敏感档案都能放；
- 比「密钥库」更适合业务用户，比「工程库」更能体现安全属性；
- 与「工程中心」形成清晰分工：工程中心管流程与资产，研发库管敏感信息。

备选：

| 名称 | 适用性 | 问题 |
|---|---|---|
| 研发库（推荐） | 密钥 + 发布配置 + 敏感档案 | 无明显问题 |
| 工程库 | 强调工程维度 | 与「工程中心」语义重叠 |
| 交付库 | 强调发布交付 | 不含日常密钥管理 |
| 研发保险库 | 安全属性最强 | 名称偏长 |
| 密钥库 | 技术直白 | 范围太窄 |

### 2.2 界面命名

- 顶部导航：`研发库`
- 页面标题：`研发库`
- 副标题：`工程密钥、发布配置与敏感档案`
- 设置页：`研发库设置`
- 一级标签：`工程 / 密钥 / 发布配置 / 工程档案`（均为当前工程范围）
- 锁定状态：`研发库已锁定 / 已解锁`

### 2.3 内部兼容

- 代码路径、IPC、数据目录继续保持 `vault` / `secure-vault`；
- 只改 UI 文案与入口标题，避免数据迁移和 IPC 兼容问题；
- 旧「保险箱」入口隐藏状态改为可见，并显示新名称。

---

## 3. 现状与约束

| 现状 | 影响 |
|---|---|
| 保险箱入口 `src/index.html:95` 被 `display:none` 隐藏 | IPC、设置、路由均可用；开放前需安全加固 |
| 保险箱仅支持 `note` / `file` | 需要新增 `project-secrets` 结构化记录；不塞笔记 payload |
| 文档库 `src/index.html:94` 也隐藏，索引明文 | 本方案不走文档库作为主入口；文档进记事本，避免明文密钥风险 |
| 记事本已有分类、文件夹、自定义分类 | 可新增「工程文档」分类与工程文件夹，无需改核心存储 |
| 无发布/部署记录模块 | 需要新建工程中心与发布台账 |
| SpecDeck 只读、无 Memora 工程 | 参考其 spec/task/checklist 结构，本地保存；可选导入 |
| `main.js`、`vaultView.js`、`vault-ipc.js` 已超 500 行 | 新能力必须落新模块，禁止继续追加业务 |

开启研发库前必须处理的安全项：

- secure 引擎增加解锁失败限速；
- 闲置锁定下沉到主进程，IPC 层校验锁状态；
- 修复 `vault:update-note` 在 legacy 引擎下的 LOCKED 问题；
- 列表只返回摘要，`reveal` 单独通道；
- 复制敏感值 30 秒后清空剪贴板；
- 审计 unlock/lock/reveal/copy/create/delete，不记录值；
- 记事本导入文档时检测密钥模式（`SECRET=`、`BEGIN PRIVATE KEY` 等），命中则阻止入记事本，提示存入研发库；
- 网关不暴露研发库内容，发布上下文接口校验解锁态 + 工程范围。

---

## 4. 目标与非目标

### 目标

- 按工程记录每次发布的版本、环境、服务器、数据库、变量键名、结果与关联资产。
- 下次发布通过 CLI 或 UI 读取上次配置，敏感值按需解锁获取。
- 文档统一进记事本「工程文档」分类，按工程文件夹归档。
- Phase 2 在 Memora 内重新实现 SpecDeck 的 spec/task/checklist 管理，并导入历史数据。
- 提供 CLI 给 Trae Skill 使用，快速检索代码、文档与发布上下文。
- 数据全部在 `userData`，升级不覆盖。

### 非目标

- 不做图谱可视化；不重做代码调用图 UI。
- 不替代 SpecDeck 的在线协作；不做实时双向同步。
- 不直接执行部署/回滚命令。
- 不做云端同步、多人共享、密钥轮换自动化。
- 不把文档正文复制进研发库。

---

## 5. 总体架构

```
┌─────────────────────────────────────────────────────────────┐
│ Trae Skill / 终端 / 工程中心 UI                              │
│  ├─ Skill：发布前 context、发布后 record、代码/文档/任务检索  │
│  ├─ CLI：memora project/release/doc/spec/task/code ...       │
│  └─ UI：工程中心 / 记事本 / 研发库                            │
└───────────────────────┬─────────────────────────────────────┘
                        │ 本机 127.0.0.1 + Bearer Token
┌───────────────────────▼─────────────────────────────────────┐
│ Electron 主进程                                              │
│  ├─ Engineering Store（工程/发布/规格/任务/清单）             │
│  ├─ Release Context（复用配置、差异、临时 env 文件）          │
│  ├─ Code Index（文件/符号/导入关系，无图 UI）                 │
│  ├─ Notebook Bridge（工程文档分类/文件夹/笔记）               │
│  └─ Vault Bridge（研发库密钥档案）                            │
└───────────────┬───────────────────────────┬─────────────────┘
                │                           │
      userData/engineering/          userData/secure-vault/
      （台账/文档引用/索引）           （加密密钥档案）
                │
      userData/notebook/（工程文档正文）
```

原则：

- **CLI 薄客户端**：写操作统一走本地网关，避免第二进程直写 JSON 丢数据；只读查询可降级直读索引。
- **文档正文在记事本**：工程中心只保存 `noteId + sourcePath + docType` 引用。
- **密钥与台账分离**：台账无需解锁即可浏览；敏感值只在研发库。
- **代码索引只服务检索**：不做图谱 UI，保存必要关系用于排序和上下文扩展。

---

## 6. 信息架构

### 6.1 顶部导航

```
日历 | 记事本 | 知识 | 资产 | 洞察 | Deck | 研发库
```

- 顶部导航只保留一个「研发库」入口，原「工程」独立入口取消，避免两个入口并存；
- 「研发库」由隐藏的保险箱入口改名开启，内部仍沿用 `vault` 命名；
- 「文档库」继续隐藏，文档入口统一走记事本「工程文档」。

### 6.2 研发库（合并后的模块结构）

```
┌ 工程列表 280px ─┬ 当前工程主区 ──────────────────────────────┐
│ 搜索 / 新建工程  │ 工程名 · Git · 路径 · 徽章（发布数 / Skill / 研发库）│
│                  │ 记录发布 · 解锁/锁定                        │
│                  │ [工程] [密钥] [发布配置] [工程档案]（一级标签）│
│ ● Memora         │                                              │
│ ● traecoding     │ 工程：概览 / 发布 / 文档 / 规格 / 任务 / 代码 │
│ ● 其他工程       │ 密钥：当前工程范围（需解锁，锁定态仅摘要）   │
│                  │ 发布配置：最近一次发布的非敏感配置           │
│                  │ 工程档案：DocRef 列表（跳转记事本）          │
└──────────────────┴──────────────────────────────────────────────┘
```

- 模块内左侧是工程列表，右侧是「工程标题 + 一级标签」；
- 四个一级标签均为当前工程范围：`工程 / 密钥 / 发布配置 / 工程档案`；删除跨工程的「全部」混合列表；
- 「工程」标签内保留二级标签：`概览 / 发布 / 文档 / 规格 / 任务 / 代码`；P0 开放「概览 / 发布 / 文档」，「规格」「任务」在 Phase 2 上线，「代码」在 P1 上线；
- 「密钥」标签锁定态只显示当前工程的档案摘要（环境、版本、变量数、更新时间），任何值不可见；解锁后 secret 默认掩码、可复制（提示 30 秒清空剪贴板）；
- 「发布配置」数据来自最近一次发布的非敏感配置（字段键名、服务器、数据库），不新增独立存储；可「用于新发布」「导出 .env（仅 plain）」；
- 「工程档案」只显示 DocRef 列表（noteId + 类型 + 标题），点击在记事本中打开，不复制正文。

---

## 7. 数据模型

### 7.1 Project

```ts
Project {
  id: string;
  name: string;
  rootPath: string;
  gitRemote?: string;
  defaultBranch?: string;
  notebookFolderId?: string;   // 记事本中的工程文件夹
  notebookCategory: 'engineering_docs';
  specdeckProjectId?: string;  // 可选，导入时使用
  vaultProfileId?: string;
  tags: string[];
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}
```

### 7.2 Release

```ts
Release {
  id: string;
  projectId: string;
  version?: string;
  gitCommit?: string;
  branch?: string;
  environment: string;
  status: 'draft' | 'running' | 'succeeded' | 'failed' | 'rolled_back' | 'incomplete';
  startedAt?: number;
  finishedAt?: number;
  operator?: string;
  summary?: string;
  releaseNotes?: string;
  envKeys: string[];           // 键名 + 分类，不含 secret 值
  configHash?: string;
  secretProfile: { id: string; version: number };
  servers: ServerTarget[];
  databases: DatabaseTarget[];
  docRefs: string[];           // noteId
  specIds: string[];
  taskIds: string[];
  checklistIds: string[];
  resultUrl?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}
```

### 7.3 SecretProfile（研发库内）

```ts
SecretProfile {
  entryId: string;
  kind: 'project-secrets';
  projectId: string;
  environment: string;
  version: number;             // 不可变历史
  vars: Array<{
    key: string;
    value: string;             // 仅加密 meta
    classification: 'plain' | 'secret';
    source?: 'manual' | 'env-file' | 'cli' | 'trae';
    updatedAt: number;
  }>;
  credentials: Array<{
    name: string;
    type: 'ssh' | 'db' | 'token' | 'cert';
    username?: string;
    password?: string;
    privateKey?: string;
    connectionString?: string;
  }>;
  createdAt: number;
}
```

### 7.4 文档引用

```ts
DocRef {
  id: string;
  projectId: string;
  noteId: string;              // 记事本笔记 id
  docType: 'requirement' | 'design' | 'spec' | 'architecture' | 'release-notes' | 'other';
  sourcePath?: string;         // 原始文件路径，可选
  sourceHash?: string;
  title: string;
  updatedAt: number;
}
```

### 7.5 Spec / Task / Checklist（Phase 2）

> 以下结构为 Phase 2 预留；P0/P1 不开放对应 UI 与 CLI。

```ts
Spec {
  id: string;
  projectId: string;
  title: string;
  status: 'draft' | 'review' | 'approved' | 'implemented';
  version?: string;
  docRefId?: string;           // 关联工程文档笔记
  acceptance: Array<{ id; given; when; then; passCondition; evidence? }>;
  source: 'local' | 'specdeck';
  sourceId?: string;
  createdAt: number;
  updatedAt: number;
}

Task {
  id: string;
  projectId: string;
  specId?: string;
  title: string;
  status: 'todo' | 'doing' | 'done' | 'blocked';
  priority: 'high' | 'medium' | 'low';
  dependsOn: string[];
  acIds: string[];
  checklistIds: string[];
  source: 'local' | 'specdeck';
  sourceId?: string;
  createdAt: number;
  updatedAt: number;
}

ChecklistItem {
  id: string;
  projectId: string;
  taskId?: string;
  title: string;               // rule / rubric
  required: boolean;
  done: boolean;
  evidence?: string;
  updatedAt: number;
}
```

### 7.6 CodeIndex

```ts
CodeIndex {
  projectId: string;
  version: number;
  indexedAt: number;
  files: Array<{ path; lang; size; mtime; hash }>;
  symbols: Array<{ id; file; kind; name; line; signature? }>;
  imports: Array<{ from; to; raw }>;
  endpoints: Array<{ method; path; file; line }>;
}
```

不提供图谱 UI；仅用于 CLI 检索、排序与返回上下文。

### 7.7 存储布局

```
userData/engineering/
  index.json
  projects/<projectId>/
    project.json
    releases.json
    docs.json                 # DocRef
    specs.json
    tasks.json
    checklists.json
    code-index.json
  backups/
userData/notebook/
  notes.json                  # category=engineering_docs 的文档正文
  folders.json                # 每个工程一个 folder
  categories.json             # 确保存在 engineering_docs
userData/secure-vault/        # project-secrets 加密条目
```

---

## 8. 文档：记事本「工程文档」

### 8.1 分类与文件夹

- 通过现有自定义分类机制注册：
  - key：`engineering_docs`
  - label：`工程文档`
- 首次创建工程时：
  - 确保 `categories.json` 存在 `engineering_docs`；
  - 在记事本创建文件夹 `<工程名> · 工程文档`，把 `folderId` 写入 Project。
- 文档笔记：
  - `category='engineering_docs'`；
  - `folderId=project.notebookFolderId`；
  - 标题建议 `<工程名> · <类型> · <标题>`；
  - 正文为 Markdown/纯文本，走现有笔记编辑器。

### 8.2 新建与导入

- 工程 → 文档 →「新建文档」：选择类型（需求/设计/Spec/架构/发布说明），创建笔记并写 DocRef。
- 「导入文档」：选择本地 Markdown/TXT/HTML；读取正文创建笔记，保存 `sourcePath/sourceHash`。
- 「关联已有笔记」：从记事本选择，写入 DocRef，不移动正文。
- 重新导入：内容 hash 未变则跳过；已变则提示覆盖/新建版本。
- **安全拦截**：命中密钥模式（`PRIVATE KEY`、`SECRET=`、`TOKEN=`、连接串含密码）拒绝写入记事本，提示存入研发库。

### 8.3 展示

- 工程文档页按 `docType` 分组：需求 / 设计 / Spec / 架构 / 发布说明 / 其他。
- 点击笔记在记事本编辑器中打开；支持「在记事本中查看」。
- 研发库的「工程档案」只展示 DocRef 列表和跳转，不复制正文。

---

## 9. 发布记录与复用

### 9.1 手动记录

工程 → 发布 →「记录发布」四步：

1. **基本信息**：环境、版本、分支/提交（读取 Git）、结果、时间、备注。
2. **配置快照**：环境变量表格；支持粘贴 `.env` / 导入 JSON；逐项 plain/secret；secret 值写研发库。
3. **目标资源**：服务器、数据库；支持导入 docker-compose / k8s YAML 的 host/port/db 字段；凭证引用研发库。
4. **关联与确认**：P0 勾选工程文档；Phase 2 再增加 spec/task/checklist。展示与上次发布的差异；保存草稿或完成。

### 9.2 复用

- 发布列表「复用此配置」：预填环境、服务器、数据库、变量键名、关联资产。
- 敏感值显示 `••••••`；解锁后可查看/复制，30 秒清空剪贴板。
- 差异面板：变量键、服务器、数据库、版本的新增/删除/修改；secret 值只显示「已变更」。
- 「导出 .env」默认只导出非敏感值；含敏感值需二次确认。

### 9.3 CLI + Trae Skill（主通道）

Trae 中创建全局 Skill（例如 `memora-engineering`），约定：

1. 用户说「发布/上线/部署」时，Skill 执行：
   ```bash
   memora project resolve --path .
   memora release context --project . --env prod --out .memora/release.env
   ```
2. `release.env` 由 Memora 主进程生成：权限 0600、5 分钟有效、研发库锁定或发布结束即删除。
3. 发布命令从该文件读取敏感值；值不进入对话、不写日志、不写入 Skill 输出。
4. 发布结束：
   ```bash
   memora release record --project . --env prod --version v1.2.3 \
     --status succeeded --result-url https://...
   ```
5. 发布中断未 record：工程中心标记 `incomplete`，可补全。
6. 研发库未解锁：`release context` 只返回非敏感配置与键名，不生成含密钥的 env 文件，并提示在 Memora 中解锁。

#### CLI vs MCP 决策

- **CLI 是 P0 唯一主通道**：由 Skill 编排 shell 命令，复用 gateway bearer token，大文件通过 stdin / `--file` 传递，无需常驻进程；发布上下文、记录与检索全部走 CLI。
- **MCP 为 P2 可选薄适配器**：复用同一 `/api/engineering/*` 网关契约，仅做参数映射与工具描述，不重复实现业务；P0 不写 MCP 代码，避免两套集成面同时维护。
- 两条通道共享同一网关与审计口径，未来接入 MCP 时不改变数据与权限模型。

### 9.4 离线与降级

- `memora release record` 写操作需要 Memora 运行；未运行时写入 `engineering/inbox/` 元数据草稿（不含敏感值），下次启动导入。
- 查询类命令可直读 `engineering/*.json`，进入只读模式并提示。
- 绝不在离线模式把敏感值写入明文队列。

---

## 10. CLI 设计

### 10.1 命令面

```bash
# 工程
memora project list
memora project add --path . --name Memora
memora project show --project .

# 发布
memora release context --project . --env prod --out .memora/release.env
memora release record --project . --env prod --version v1.2.3 --status succeeded
memora release list --project .
memora release show <releaseId>

# 文档（记事本工程文档）
memora doc import --project . --type design ./docs/design/foo.md
memora doc list --project . --type spec
memora doc search --project . "发布"

# 规格 / 任务 / 清单（Phase 2）
memora spec list --project .
memora task list --project . --status doing
memora task update <taskId> --status done
memora checklist list --project . --task <taskId>

# 代码检索（P1）
memora code index --project .
memora code search --project . "releaseContext" --json
memora code symbol --project . "createDeckJobs"
memora code context --project . --file src/engineering/store.js

# Skill 安装（Trae）
memora skill install --name memora-engineering --source trae-skill
```

所有命令支持 `--json`，便于 Trae Skill 解析；默认输出人类可读表格。

数据写入命令统一支持 `--source`（`manual | cli | trae-skill`），用于标记变量、文档与发布记录的来源；省略时默认 `cli`。`memora skill install` 只写入 Skill 模板与安装位置说明，不写入任何密钥。

### 10.2 CLI 实现落点

- 现有 `bin/memora.js` 已 520 行，不再追加业务；
- 新增 `bin/commands/engineering.js`、`bin/commands/code.js`；
- `bin/memora.js` 只加命令分发（每个命令 1–2 行）；
- `--source` 与 `skill install` 的参数解析放在 `bin/commands/engineering.js`，入口只做分发；
- CLI 通过现有 gateway bearer token 调用 `/api/engineering/*`；
- 离线只读复用现有 `readDataFile` 模式。

---

## 11. 研发库（原保险箱）设计

### 11.1 启用步骤

1. 移除 `src/index.html:95` 的 `display:none`；
2. 修改现有文案为「研发库」，保留内部 `vault` 命名；
3. 首次进入引导：选择 secure 引擎 → 设置主密码 → 保存恢复码 → 可选 Touch ID；
4. 默认根目录 `userData/secure-vault`；legacy 数据提供迁移向导；
5. 顶栏显示锁定状态；离开研发库可按设置立即锁定。

### 11.2 工程密钥档案

- 新增 `project-secrets` 加密条目类型；
- 按工程/环境展示；卡片只显示变量数量、版本、更新时间；
- 编辑器支持键值行、secret 开关、`.env` 导入、版本历史；
- 台账通过 `secretProfile {id, version}` 引用，密钥轮换产生新版本，不改旧版本；
- 研发库锁定后，台账仍可查看，值显示「已加密」。

### 11.3 安全加固清单

- secure 引擎失败限速与延迟；
- 主进程闲置锁定；
- 修复 legacy `update-note`；
- 列表摘要化 + reveal 单独通道；
- 复制自动清空；
- 审计不记录值；
- 记事本导入密钥拦截；
- 网关/CLI 输出脱敏。

### 11.4 落地文件

- `src/vault/projectSecretsStore.js`：加密记录读写；
- `src/vault/projectSecretsIpc.js`：独立注册，不追加到 541 行的 `vault-ipc.js`；
- `src/scripts/vault/vaultProjectSecrets.js`：卡片/编辑/解锁门；
- `vaultView.js` 只加分支委托，不堆业务；
- 首次引导拆到 `vaultOnboarding.js`。

---

## 12. Spec / Task / Checklist（Phase 2）与 Code Index（P1）

### 12.1 Phase 2：在 Memora 重新实现 SpecDeck 能力

目标：把 SpecDeck 对现有系统的管理能力收敛进 Memora，避免再起第二个服务；优先级低于发布管理，Phase 2 实施。

- 规格：标题、状态、版本、验收条件（Given/When/Then/Pass Condition/Evidence）。
- 任务：状态、优先级、依赖、关联 AC、关联 checklist。
- 清单：规则/评分项、是否必需、完成状态、证据。
- 工程中心「规格」「任务」页用列表 + 详情抽屉，不做图谱。
- 发布记录可关联多个 spec/task/checklist，概览显示覆盖数量。
- 本地为权威源；SpecDeck 只作为历史数据导入来源，导入后由 Memora 接管，不做实时双向同步。

### 12.2 Phase 2：SpecDeck 历史数据导入

- 项目配置 `specdeckProjectId` 后，可执行：
  ```bash
  memora spec import --project . --specdeck-project-id proj_xxx
  ```
- 导入为本地数据，标记 `source='specdeck'` 与 `sourceId`；
- 导入后由 Memora 本地管理，不再回写 SpecDeck；
- SpecDeck 的 graph 不展示，代码关系由本地 CodeIndex 保存。

### 12.3 P1：代码索引

- `memora code index --project .` 扫描文件（跳过 `node_modules/.git/dist/build`，尊重 `.gitignore`）；
- 提取文件、符号（函数/类/路由）、import 关系、HTTP endpoint；
- 存 `code-index.json`，不做图谱 UI；
- `memora code search` 优先查索引（符号/路径/endpoint），再用 `rg` 补全文；
- 结果返回 `file:line` + 片段 + 相关文件（按 import 关系排序）；
- Trae Skill 用 `--json` 获取结果，快速定位代码。

---

## 13. UI 关键稿

### 13.1 工程概览

```
Memora Vault                         [研发库：已解锁]
/Users/.../memoravault · git@...      [打开目录] [重建索引]
┌ 最近发布 ─────────┐ ┌ 环境 ──────┐ ┌ 任务 ──────┐ ┌ 文档 ────┐
│ v3.8.2 · prod     │ │ 3 个        │ │ 12 待办    │ │ 18       │
│ 成功 · 2 小时前    │ │ dev/stg/prod│ │ 4 进行中   │ │ 6 类     │
└───────────────────┘ └────────────┘ └────────────┘ └──────────┘
```

### 13.2 发布表单

```
① 基本信息   ② 配置快照   ③ 目标资源   ④ 关联与确认
环境 [prod ▾]  版本 [v3.8.2]  提交 [a1b2c3d]
┌ 环境变量 ──────────────────────────────────────────────┐
│ KEY             分类      来源       值                 │
│ ARK_API_KEY     secret    .env.prod  •••••• [解锁查看]  │
│ REGION          plain     手动       cn-beijing         │
└────────────────────────────────────────────────────────┘
[导入 .env] [从上次发布复用]       敏感值将保存到研发库
```

### 13.3 文档页

```
[需求] [设计] [Spec] [架构] [发布说明]
标题                          来源            更新时间
工程名 · 设计 · 发布链路设计   本地文件        12-03 14:20
工程名 · 需求 · 工程中心 PRD   记事本          12-02 09:10
```

### 13.4 代码检索

```
[搜索符号、路径、接口…]  [重建索引]
src/engineering/store.js:42  saveRelease()
src/engineering/releaseContext.js:18  buildContext()
相关：src/engineering/ipc.js
```

---

## 14. 持久化与升级

- 工程数据：`userData/engineering/`；文档正文：`userData/notebook/`；密钥：`userData/secure-vault/`。
- 所有 JSON 带 `schemaVersion`，版本不一致时先在文件旁生成 `.bak-v<版本>` 备份，再进入读写。
- 原子写（临时文件 + rename）；写入失败不破坏旧数据。
- 删除工程默认保留文档笔记与发布记录，需二次确认才彻底删除。
- 提供「导出工程包」：台账 + 文档引用 + 代码索引（不含密钥）；密钥单独加密导出。
- 崩溃恢复：`running` 超时标记 `incomplete`；离线草稿下次启动导入。

---

## 15. 模块落点与行数预算

| 层 | 新增文件 | 职责 | 预算 |
|---|---|---|---|
| 主进程 | `src/engineering/store.js` | 工程/发布/文档引用/审计 | ≤400 |
| 主进程 | `src/engineering/docs.js` | 记事本工程文档桥接 | ≤300 |
| 主进程 | `src/engineering/ipc.js` | IPC 注册（工程/发布/文档/审计） | ≤300 |
| 主进程 | `src/gateway/engineering-routes.js` | CLI REST + release-context env 文件 | ≤300 |
| 主进程 | `src/vault/projectSecretsStore.js` | 研发库密钥档案 | ≤300 |
| 主进程 | `src/vault/vaultAccess.js` / `vaultIdleLock.js` / `projectSecretsIpc.js` | 解锁门 / 闲置锁定 / 密钥 IPC | 各 ≤200 |
| CLI | `bin/commands/engineering.js` | 工程/发布/文档命令 | ≤450 |
| CLI | `bin/commands/skill.js` | Skill 安装 | ≤120 |
| 渲染 | `src/scripts/engineering/engineeringView.js` | 模块壳：工程侧栏 + 四个一级标签路由（`工程 / 密钥 / 发布配置 / 工程档案`） | ≤300 |
| 渲染 | `src/scripts/engineering/engineeringModals.js` | 注册工程 / memora CLI 速查弹窗 | ≤100 |
| 渲染 | `overview.js` / `releaseView.js` / `releaseForm.js` / `docsView.js` | 概览/发布/向导/文档子视图 | 各 ≤400 |
| 渲染 | `src/scripts/engineering/secretsView.js` | 密钥一级标签：当前工程档案、锁定门、掩码/复制 | ≤400 |
| 渲染 | `src/scripts/engineering/releaseConfigView.js` | 发布配置一级标签：最近发布非敏感配置、用于新发布、导出 .env | ≤300 |
| 渲染 | `src/scripts/engineering/projectArchiveView.js` | 工程档案一级标签：DocRef 按类型分组、跳转记事本 | ≤200 |
| 渲染 | `specTaskView.js` / `codeSearchView.js` | 规格/任务（Phase 2）与代码检索（P1）占位 | 各 ≤120 |
| 渲染 | `engineeringI18n.js` / `engineeringApi.js` / `engineeringState.js` / `engineeringUi.js` | 文案 / API 解包 / 状态 / UI 原语 | 各 ≤250 |

接线只允许：`main.js` 一行 register、`preload.js` 一个命名空间、`index.html` 一个 tab/容器/脚本、`calendar.js` 路由分支、`bin/memora.js` 命令分发。`engineeringView.js` 只做模块壳与一级标签切换，业务分别委托给 `overview.js`、`releaseView.js`、`docsView.js`、`secretsView.js`、`releaseConfigView.js`、`projectArchiveView.js` 与 `engineeringModals.js`；入口文件不改写业务逻辑。禁止把业务写进入口文件。

---

## 16. 分阶段实施

### P0：发布管理闭环（优先）

- 研发库安全加固 + 开启入口 + 改名 + 首次引导；
- 研发库 UI 首版即合并后的四标签结构（工程 / 密钥 / 发布配置 / 工程档案），顶部导航只保留一个「研发库」入口；
- 工程中心壳 + 工程注册（路径/Git/笔记本文件夹）；
- 发布台账（手动记录/查看/编辑）；
- 工程密钥档案（env/server/db 凭证）；
- 复用上次配置 + 差异 + 解锁查看/复制；
- 记事本「工程文档」分类 + 工程文件夹 + 导入/新建；
- CLI 核心：`project`、`release context/record/list`、`doc import/list`；
- Trae Skill 模板：发布前 context、发布后 record。

### P1：代码检索与发布增强

- 代码索引与 `memora code index/search/symbol/context`；
- 工程中心「代码」页（搜索列表，无图谱）；
- 配置漂移检测/提醒；
- 发布对比与回滚记录；
- 离线草稿自动导入。

### P2：在 Memora 重新实现 SpecDeck 能力

- spec / task / checklist 本地管理；
- 工程中心「规格」「任务」页；
- 从 SpecDeck 导入历史数据并接管；
- 发布关联 spec/task/checklist；
- 加密工程包导入导出；
- 可选 MCP 适配器（不作为主通道）。

---

## 17. 验收标准

1. 研发库入口可见，首次设置主密码/恢复码后可新建、锁定、解锁；旧数据可迁移。
2. 创建工程后自动创建记事本工程文档文件夹；新建/导入文档出现在「工程文档」分类。
3. 记录一次发布，包含环境变量、1 台服务器、1 个数据库；锁定时敏感值掩码，解锁后可复制且 30 秒清空。
4. 新建发布可复用上次配置，差异准确显示新增/删除/修改项。
5. 敏感值不以明文出现在 `engineering/*.json`、记事本、日志、CLI 输出或 Skill 上下文。
6. Trae Skill 通过 `memora release context` 获得 0600 临时 env 文件；结束/锁定后删除。
7. `memora release record` 可记录成功/失败/URL/版本；应用离线时只落元数据草稿。
8. Phase 2：spec/task/checklist 可按工程查看、编辑本地数据；SpecDeck 历史数据可导入接管。
9. P1：`memora code search` 能返回 `file:line` 与片段，不展示图谱。
10. 重启、升级后数据完整；新增文件均 ≤500 行，入口文件无新增业务逻辑。

---

## 18. 风险与待确认决策

### 风险

- 研发库隐藏入口开放会暴露未完成的安全细节，必须先做加固。
- 记事本导入文档可能包含密钥，需要模式检测与拦截。
- CLI 写操作依赖 Memora 运行；离线只能记录元数据草稿。
- SpecDeck 无正文读取/写入接口，导入为快照，不能实时同步。
- 代码索引需要忽略大目录，避免扫描 `node_modules` 造成卡顿。
- `vaultView.js` / `vault-ipc.js` 已超 500 行，新功能必须新模块。

### 已确认决策

1. **名称**：使用「研发库」。
2. **Spec/Task/Checklist**：Phase 2 在 Memora 内重新实现 SpecDeck 能力，避免多服务；发布管理优先。
3. **代码检索**：本地轻量索引 + `rg` 补全文。
4. **P0 范围**：包含 CLI 核心 + Trae Skill，一次形成发布记录闭环。

下一步：按 P0 范围开始开发。
