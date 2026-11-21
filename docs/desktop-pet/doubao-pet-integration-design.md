# 小忆 × 豆包工作 对接设计方案

> 参考：[doubao-integration.md](./doubao-integration.md)（DouPulse 的本机 CDP + 只读 DOM 探针方案）
> 目标：小忆能感知豆包工作里正在执行的会话，任务结束即提醒；并把当天完成的任务写入**每天一条**的记事本笔记，最新记录在最上面，输出物作为链接一并挂到笔记里。

## 1. 范围与结论

| 项 | 结论 |
| --- | --- |
| 数据来源 | 豆包工作客户端本机 CDP（`127.0.0.1:9222`），只读 DOM 探针 |
| 读取内容 | 会话 ID、标题、运行/选中/未读、已用时、轮次、可见的导出/下载入口链接 |
| 不读取 | 消息正文、cookie、localStorage、账号数据 |
| 提醒方式 | 小忆 `happy` 气泡 + 可点击任务 chip（点击回到对应会话并激活客户端） |
| 记事本 | 每天一条「豆包工作任务 YYYY-MM-DD」，当天追加/更新，**最新完成项在最上面** |
| 输出物 | 优先写入笔记 `urlRefs`；可选下载到记事本附件目录并写 `fileRefs`（需用户确认） |
| 客户端范围 | 仅 `DoubaoWork.app`（含「豆包工作（专属版）」）；不接 `Doubao.app` |

已在本机确认：`/Applications/DoubaoWork.app` 存在且进程在运行（2.34.9），**当前未开启调试端口**。因此首次连接必须经用户确认后重启客户端，这是方案的前置条件，也是最大体验风险点（重启会中断正在生成的任务）。

## 2. 整体链路

```mermaid
flowchart LR
  A[小忆主进程 doubao/service] -->|每 2s| B[platform 探测端口/进程]
  B --> C[monitor 采样]
  C --> D[HTTP /json/list 127.0.0.1:9222]
  D --> E[页面白名单过滤]
  E --> F[WebSocket Runtime.evaluate<br/>只读 DOM 探针]
  F --> G[按会话 ID 合并]
  G --> H[state 状态机]
  H -->|任务完成| I[pet bus happy + chip]
  H -->|任务完成| J[notebook-sink 当天笔记 upsert]
  J --> K[记事本 notes.json]
  I -->|点击 chip| L[openTask: 点击会话 + activate 客户端]
```

## 3. 模块落点（遵守单文件 ≤500 行）

新建目录 `main-process/doubao/`，全部工厂/依赖注入，禁止 require 主入口：

| 文件 | 约行数 | 职责 |
| --- | --- | --- |
| `platform.js` | ~180 | 安装路径发现（Info.plist + PlistBuddy）、进程检测、端口健康检查、带调试参数重启、窗口激活 |
| `cdp.js` | ~120 | `/json/list` 枚举（`agent:false`）、WebSocket `Runtime.evaluate`（复用已有 `ws@8`，5s 超时、2MiB 上限、回环地址校验） |
| `probe.js` | ~220 | 注入页面的只读 DOM 探针：任务列表 + 输出物链接 |
| `monitor.js` | ~140 | 页面白名单、并发 4 采样、按会话 ID 合并、任一页面失败则丢弃本轮 |
| `state.js` | ~150 | baseline / tracking / done / unknown 状态机与去重 |
| `notebook-sink.js` | ~200 | 当天笔记查找/创建/更新、内容生成、输出物引用写入 |
| `store.js` | ~80 | `userData/doubao-pet-state.json`：当天 noteId、基线、已上报记录 |
| `service.js` | ~180 | 轮询编排、提醒、状态广播、openTask、启停开关 |

接线位置（只做装配，不写业务）：

- `main.js`：新增 import + `initDoubaoPet({ bus, getNotebook, ensureMainWindow, notifyRenderer })`（约 10 行）
- `main-process/pet-menu.js`：快捷操作新增「豆包工作：连接/断开」「豆包工作：立即整理」与「任务完成提醒」勾选项
- `main-process/pet-config.js`：`DEFAULT_ALERTS` + `ALERT_ITEMS` 增加 `doubaoTaskDone`
- `main-process/pet-state-bus.js`：`ALERT_SETTING_KEY` 增加 `'doubao-task-done' → 'pet.alert.doubaoTaskDone'`
- `main-process/ipc/doubao.js`（~60 行）：`doubao:*` 通道收敛
- `pet/pet-preload.js` + `pet/pet.js`：新增 `doubaoOpenTask` 与 chip 展示（≤20 行，`pet.js` 现有 476 行，注意增量控制）
- 设置页可选：主窗口 `doubao:*` 状态展示（M4，非必需）

**禁止**：把探针、状态机或笔记生成塞进 `main.js` 或已达 500 行的 `pet-window.js`。

## 4. 连接与客户端发现

1. 端口优先：直接 `GET http://127.0.0.1:9222/json/version`，2s 超时。
2. 端口不可用但进程在跑：判定「需要重启一次才能连接」。小忆只在用户确认后执行：
   - 退出旧进程，确认真正退出（超时后二次确认强制结束）；
   - 以 `--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1` 重新启动；
   - 30s 内每 2s 复查端口，成功才进入采样，失败则回退并提示。
3. 路径发现：`/Applications/DoubaoWork.app` → `Info.plist` 取 `CFBundleExecutable`；找不到时支持「豆包工作（专属版）.app」，再找不到提示用户手动选择路径（写入设置）。
4. 记住用户选择：`pet.doubao.autoRestart`（默认 false，即每次重启都确认）。**绝不在有任务运行时静默重启**。

## 5. 页面筛选

只放行两类：

1. `https:` 且主机为 `doubao.com` / `*.doubao.com`；
2. 原生协议：`doubaowork:` + 主机 `doubaowork-chat` / `doubaowork-launcher`，路径以 `/chat` 开头。

设置页、登录页、内置 launcher 之外的页面一律不采样。`Doubao.app`（个人版）不接入，避免与「豆包工作」混淆。

## 6. DOM 探针输出

```ts
{
  url: string;
  tasks: Array<{
    id: string;            // /chat/<6–25 位数字>
    title: string;         // ≤120 字符，取不到时回落会话 ID
    running: boolean;      // loading/generating/streaming/spin 等启发式
    active: boolean;       // aria-selected / current
    unread: boolean | null;
    elapsed: number | null;// 毫秒
    turns?: number;
    artifacts: Array<{
      name: string;
      url: string | null;  // 可见的导出/下载链接，取不到为 null
      kind: 'file' | 'link' | 'unknown';
    }>;
  }>;
}
```

- 会话识别、标题提取、运行/未读/选中判断沿用参考文档的启发式规则。
- 输出物识别（新增）：
  - `a[href]` 命中 `download`、`/download`、`blob:`、或文件名后缀（`.docx/.pdf/.xlsx/.pptx/.md/.txt/.zip/.png/.mp4`）；
  - 带 `data-file-id` / `data-download-url` 的导出卡片，向上找容器取按钮文本作为文件名；
  - 只取**当前会话可见消息区**的入口，避免把侧栏推荐、历史附件误算；
  - 单会话最多 5 个输出物，去重按 URL + 文件名。
- 探针不读取正文，只读属性、文件名、链接。

## 7. 多页面合并与容错

- 每客户端独立采样，按会话 ID 合并：`running`/`active` 取或，`unread` 取确定值，`elapsed`/`turns` 取首个有效值，输出物按 URL/文件名并集（最多 5）。
- 任一已识别页面读取失败 → **丢弃本轮该客户端全部结果**，保留上一次状态，避免把「少读一页」误判成任务停止。
- 客户端关闭/崩溃 → 状态 `unknown`，不触发完成提醒。

## 8. 状态机

| 阶段 | 进入方式 | 说明 |
| --- | --- | --- |
| `baseline` | 首次健康采样批量建立 | 启动前已存在的历史会话，不提醒 |
| `tracking` | 新会话首次出现且 `running`；或基线会话空闲 → 运行 | 开始跟踪 |
| `done` | `tracking` 中连续 2 次采样 `running === false` | 触发一次提醒 + 写笔记 |
| `unknown` | 页面不可见/采集失败 | 不推断完成 |

规则：

- 完成提醒 2 小时后自动失效；`done` 后再次运行回到 `tracking` 并清除旧标记。
- 同一会话同一次完成只上报一次（`sessionId + stoppedAt(2s 窗口)` 去重，落盘到 `doubao-pet-state.json`）。
- 多任务同时完成合并为一次气泡（`「3 个豆包任务已完成」`），chip 按会话轮播或列出前 3 个。
- 轮询 2s；窗口失焦/系统睡眠时降至 15s，避免无意义唤醒（复用 `powerMonitor`）。

## 9. 小忆提醒与点击定位

- 完成：`bus.happy('doubao-task-done', '「标题」跑完了 ✓')`，受 `pet.alert.doubaoTaskDone` 开关控制。
- 任务 chip：复用现有 `pet:task-chip` 样式但带 `type:'doubao'`，点击后：
  1. `monitor.openTask(sessionId)`：枚举页面，找到 `/chat/<id>` 链接或 `data-*` 节点 `click()`；
  2. 轮询 8 次 × 250ms 验证路径或 `aria-selected`；
  3. `platform.activate()` 激活 DoubaoWork；
  4. 全部成功才 `acknowledge` 并清除提醒；失败保留提醒。
- 气泡文案不包含消息正文，只含会话标题。

## 10. 每日记事本设计（核心交互）

### 10.1 唯一性与恢复

- 标题：`豆包工作任务 YYYY-MM-DD`；标签：`['豆包工作','任务记录']`；`category: 'general'`；`pinned: true`（列表置顶）。
- `doubao-pet-state.json` 记录 `date` 与 `noteId`；启动时校验：
  - 笔记仍存在 → 继续追加；
  - 不存在/被删 → 按当天内容重建一次。
- 跨天自动切换新笔记，旧日笔记保持只读，不再追加。

### 10.2 内容结构（最新在最上面）

```text
豆包工作任务（2026-10-31）
共完成 3 项 · 最近更新 18:42

- 18:40 「Q3 复盘报告」✅ 用时 6 分 12 秒 · 轮次 4
  输出物：《Q3复盘_2026Q3.pptx》 https://...
- 18:05 「竞品价格表」✅ 用时 3 分 40 秒 · 轮次 2
  输出物：《竞品价格对比.xlsx》 https://...
- 17:50 「周报草稿」✅ 用时 2 分 05 秒 · 轮次 1
```

- 每次完成：新条目插到列表头部（**最新在上**），顶部计数与「最近更新」时间同步刷新。
- 同会话重复完成不重复写入；同一标题不同会话各自成条。
- 输出物：
  - 有 URL → 追加到 `urlRefs: [{url, name}]`（笔记引用区可点击打开）；
  - 已下载到本地 → 追加到 `fileRefs: [{path, name, size}]`；
  - 无链接 → 仅在正文写文件名并标注「未获取到链接」，不造假 URL。

### 10.3 写入方式

- 首次：`notebook.addNote(...)` 返回 noteId；
- 之后：`notebook.updateNote(noteId, { content, urlRefs, fileRefs })`，**不新建**。
- 更新后发送轻量刷新事件（当前 `new-note-added` 在渲染层无监听，属历史遗留）：
  - 新增 `notes:refresh`，主窗口仅在记事本视图激活时重新加载列表；
  - 若希望改造成本更低，也可等到用户下次进入记事本时自然加载（默认走前者）。

## 11. 输出物获取策略（分级，M3）

| 级别 | 手段 | 结果 |
| --- | --- | --- |
| L1 | 探针抓取可见的导出/下载链接 | 写入 `urlRefs`，笔记里可点击 |
| L2 | 需要点击才产出的文件：CDP 点击导出按钮 + 监听 `session.defaultSession.on('will-download')` | 落盘到 `userData/notebook/attachments/` 并写 `fileRefs` |
| L3 | 完全拿不到 | 只记文件名/标题，不制造链接 |

L2 默认关闭（`pet.doubao.autoDownloadArtifacts=false`），避免擅自触发下载与占用磁盘。

## 12. IPC 契约

| 通道 | 方向 | 说明 |
| --- | --- | --- |
| `doubao:get-status` | invoke | `{available, connected, enabled, pending, noteId, lastError}` |
| `doubao:connect` | invoke | 触发连接；必要时返回「需确认重启」 |
| `doubao:restart` | invoke | 用户确认后重启客户端并等待端口 |
| `doubao:set-enabled` | invoke | 开启/关闭轮询 |
| `doubao:open-task` | on | chip 点击，定位会话并激活客户端 |
| `doubao:digest-now` | invoke | 立即把当前已知完成任务写入笔记 |
| `notes:refresh` | 主→渲染 | 仅通知刷新，不带业务数据 |

## 13. 失败模式

| 情况 | 处理 |
| --- | --- |
| 未开启调试端口 | 菜单提示「需要重启一次」，用户确认后重启并最多等 30s |
| 端口在但无聊天页 | 判定诊断问题，不自动重启 |
| 部分页面读取失败 | 丢弃本轮，保留上次状态 |
| 豆包工作升级/UI 改版 | 探针失效 → 状态 `unknown`，不误报；探针版本号与日志便于排查 |
| 任务极短 | 两次采样可能都未捕获运行 → 漏报，属已知限制 |
| 输出物链接为内链且过期 | 保留文件名，点击失败时提示重新导出 |
| 笔记被用户删除 | 下次完成时重建当天笔记 |
| 客户端重启中断任务 | 重启前必须用户确认；默认不自动重启 |

## 14. 隐私与安全

- 仅访问回环地址；WebSocket 只允许 `127.0.0.1 / localhost / [::1]` 且端口等于 9222，拒绝带用户名密码的地址。
- 单次求值 5s 超时、消息 2MiB 上限；页面异常按失败处理。
- 不读取消息正文、cookie、localStorage；日志中的 URL 去除查询参数。
- 探针代码集中在 `probe.js`，便于审计。

## 15. 验收标准

1. 同时跑 3 个任务：全部结束后小忆提醒 1 次（合并计数），点击 chip 能回到对应会话。
2. 当天笔记只有 1 条，完成记录 3 条，**最新在上**；再完成 1 个任务 → 追加到顶部，不新建笔记。
3. 跨天：生成新的一天笔记，昨天内容不变。
4. 输出物：有链接的任务在笔记引用区可点击；无链接时只显示文件名并标注。
5. 未授权/端口未开：明确引导，不误报「任务完成」。
6. 豆包工作退出：状态变 `unknown`，不触发提醒。
7. 采样只读，不改变客户端任何会话状态（点击 chip 除外）。

## 16. 分阶段实施

- **M1**：`platform + cdp + probe + monitor + state + service`，仅提醒与 chip 定位（不做笔记）。
- **M2**：`store + notebook-sink`，当天笔记 upsert、去重、跨天切换、刷新事件。
- **M3**：输出物 L1 链接；按需再做 L2 下载附件。
- **M4**：菜单/设置项、状态展示、文档与打包回归。

## 17. 已确认决策（2026-10-31）

1. **重启策略：每次弹窗确认后重启**。不做「记住授权自动重启」，避免误杀正在生成的任务。
2. **输出物：只记录可点击链接**，写入笔记 `urlRefs`；不实现自动下载附件（L2 暂不做，保留设计位）。
3. **提醒形式：气泡 + 可点击任务 chip**；chip 点击回到对应会话并激活豆包工作。

据此实施范围：M1（连接/探针/状态机/提醒/chip）→ M2（每日笔记 upsert）→ M3 仅做输出物链接 → M4 设置与文档回归。
