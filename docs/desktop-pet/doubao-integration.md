# DouPulse 与豆包 / 豆包工作的对接说明

本文说明 DouPulse 如何在不依赖官方 API 的前提下，读取豆包工作（DoubaoWork）与豆包（Doubao）客户端中的会话状态，并把“任务完成”呈现在桌宠上。

## 1. 总体思路

DouPulse 不在客户端内部注入代码，也不读取账号数据，而是把豆包客户端当作一个开启了**本机调试端口**的 Chromium 应用：

1. 通过 `http://127.0.0.1:<端口>/json/list` 枚举客户端的所有页面。
2. 只保留豆包聊天页面，通过 WebSocket 调用 CDP 的 `Runtime.evaluate`。
3. 在页面中执行一段只读 DOM 探针，返回会话列表的运行 / 未读 / 选中状态。
4. 主进程把多页面结果合并成一份采样，交给状态机判断“任务是否刚完成”。
5. 用户点击任务卡片时，再通过 CDP 点击对应会话，并激活客户端窗口。

整个链路只经由本机回环地址，不经过网络代理，也不采集 cookie、localStorage 或消息正文。

| 客户端   | ClientId | 调试端口 | 允许的页面协议与主机                                                                   |
| -------- | -------- | -------- | -------------------------------------------------------------------------------------- |
| 豆包工作 | `work`   | 9222     | `https://*.doubao.com`、`doubaowork:` 协议的 `doubaowork-chat` / `doubaowork-launcher` |
| 豆包     | `doubao` | 9223     | `https://*.doubao.com`、`doubao:` 协议的 `doubao-chat` / `doubao-launcher`             |

端口与客户端定义见 [platform.ts](../desktop/platform.ts)。

## 2. 对接链路

```mermaid
flowchart LR
  A[DouPulse 主进程] -->|每 2s| B[discover 定位客户端]
  B --> C[scan 采样]
  C --> D[HTTP /json/list<br/>127.0.0.1:9222 / 9223]
  D --> E[按页面过滤]
  E --> F[WebSocket + Runtime.evaluate<br/>执行 DOM 探针]
  F --> G[合并多页面任务]
  G --> H[TaskState 状态机]
  H --> I[IPC data → 桌宠界面]
  I -->|点击任务| J[openTask 点击会话]
  J --> K[activate 激活客户端]
```

相关模块：

- [platform.ts](../desktop/platform.ts)：客户端路径发现、进程检测、带调试参数重启、窗口激活。
- [cdp.ts](../desktop/cdp.ts)：本机 CDP 的 HTTP 枚举与 WebSocket 求值。
- [monitor.ts](../desktop/monitor.ts)：页面白名单、多页面并发采集、打开会话。
- [probe.ts](../desktop/probe.ts)：运行在客户端页面内的 DOM 探针。
- [model.ts](../desktop/model.ts)：任务状态机与未读同步。
- [main.ts](../desktop/main.ts)：轮询、IPC、托盘与点击处理。

## 3. 客户端发现与调试端口

### 3.1 定位安装路径

`discover()` 按平台查找可执行文件：

- macOS：读取 `/Applications/DoubaoWork.app` 或 `/Applications/Doubao.app` 的 `Info.plist`，用 `PlistBuddy` 取出 `CFBundleExecutable`，拼出 `Contents/MacOS/<可执行文件>`。
- Windows：在 `LOCALAPPDATA`、`ProgramFiles`、`ProgramFiles(x86)` 下尝试 Electron 常见的 `Application/app/*.exe` 等路径。
- 都找不到时，用户可在托盘菜单“选择客户端路径”手动指定；路径写入 `settings.json` 的 `paths` 字段。

### 3.2 开启调试端口

客户端默认不监听 CDP 端口。DouPulse 需要以如下参数启动客户端：

```text
--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1
```

（豆包对应 `9223`。）

处理策略：

- 启动时先正常采样；若某个客户端不健康，但进程在运行且端口不可用，则弹窗说明“需要重启一次才能连接”，用户确认后才执行重启。
- 重启前必须退出旧进程，等待其真正结束；Windows 上普通退出失败时再提供一次“强制结束并重启”的二次确认。
- 若端口可用、但没有可识别页面，则判定为“需要诊断”，**不会**自动重启。
- 重启后最多等待 30 秒，通过重新采样确认连接是否建立。

## 4. CDP 连接层

### 4.1 页面枚举

`targets(port)` 直接向 `127.0.0.1:<port>/json/list` 发起 HTTP 请求：

- 显式关闭代理（`agent: false`），避免系统或环境变量代理拦截回环地址。
- 只接受 `type === 'page'` 且带 `webSocketDebuggerUrl` 的条目。
- 请求超时 2 秒，响应体上限 2 MiB，非 200 状态或非法 JSON 均报错。

### 4.2 页面求值

`evaluate(target, port, expression)` 建立 WebSocket 后发送：

```json
{
  "method": "Runtime.evaluate",
  "params": { "expression": "...", "returnByValue": true, "awaitPromise": true }
}
```

安全约束：

- WebSocket 地址必须是 `ws:`，主机只能是 `127.0.0.1`、`localhost` 或 `[::1]`，端口必须与客户端端口一致，且不允许带用户名 / 密码。
- 单次求值超时 5 秒，消息上限 2 MiB。
- 页面异常、连接中断、非法 JSON 都以失败返回，由上层按“未知”处理。

## 5. 页面筛选

`allowed(target, client)` 只放行两类页面：

1. `https:` 且主机为 `doubao.com` 或任意 `*.doubao.com` 子域。
2. 客户端自己的原生协议页：
   - 豆包工作：`doubaowork:` 协议，主机 `doubaowork-chat` / `doubaowork-launcher`，路径为 `/chat` 或以 `/chat/` 开头。
   - 豆包：`doubao:` 协议，主机 `doubao-chat` / `doubao-launcher`，路径同上。

这样可避免把设置页、登录页或其他内置页面误当作会话页。

## 6. DOM 探针

探针是一段自执行函数（`PROBE`），在客户端页面里只读运行，返回：

```ts
{
  url: string;
  tasks: Array<{
    id: string; // 会话 ID，6–25 位数字
    title: string; // 标题，最多 120 字符
    running: boolean; // 是否正在生成
    active: boolean; // 是否当前选中
    unread: boolean | null;
    elapsed: number | null;
    turns?: number;
  }>;
}
```

### 6.1 会话识别

- 从 `a[href*="/chat/"]` 的 `href` 中提取 `/chat/<6–25 位数字>`。
- 也支持 `data-conversation-id`、`data-conv-id`、`data-session-id`、`data-chat-id`、`data-id`、`data-key` 等属性。
- 对链接会向上寻找 `item / row / conversation / session / card` 或 `<li>` 容器；若父级包含多个会话链接则停止上溯，避免把整个列表的加载动画算到每一行。
- 只处理可见元素，最多返回 200 个会话。

### 6.2 标题

优先从类名中带 `title / name / label / subject` 语义的节点取可见文本；取不到时回退到整行文本，并过滤快捷键、时间、徽标、图标等噪声。

### 6.3 运行状态

在行容器及子孙节点中匹配类名包含以下关键字的可见元素：

```text
loading, generating, running, thinking, streaming, typing, spin
```

命中即认为“正在生成”。这是启发式判断，不依赖接口字段。

### 6.4 未读状态

按优先级检查：

- 行上的 `data-unread`、`data-badge`、`data-count`、`data-has-new` 属性。
- 带 `badge / unread / notify` 等类名的可见节点，以及其 `::before` / `::after` 伪元素。
- 尺寸不超过 26px、颜色偏红的小圆点。

三者都无法判断时返回 `null`（未知），而不是猜测“已读”。

### 6.5 选中与耗时 / 轮次

- 选中：`aria-selected="true"`、`aria-current` 为 `page` / `true`，或类名包含 `active / selected / current / is-active`。
- 耗时：优先读 `time[datetime]`，其次解析“刚刚 / N 秒前 / N 分钟前”等相对时间。
- 轮次：仅当当前会话能唯一确定时，统计可见消息容器数量，作为辅助信息。

### 6.6 隐私边界

探针**不读取** cookie、localStorage、sessionStorage、剪贴板或消息正文；只读取页面上已经渲染的会话元信息。注释中也明确写了这一点（见 [probe.ts](../desktop/probe.ts)）。

## 7. 多页面采集与合并

`scan(clients)` 对每个客户端独立执行：

1. 枚举页面并按白名单过滤；一个可识别页面都没有则报“没有可识别的豆包页面”。
2. 以每批 4 个页面的并发度执行探针，每个请求都有绝对超时。
3. 按会话 ID 合并多页面结果：
   - `running`、`active` 取“或”，任一页面看到即成立。
   - `unread` 优先取确定值，`true` 优先于 `false`。
   - `turns`、`elapsed` 取首个有效值。
   - ID 必须符合 6–25 位数字，`title` 必须为字符串，`running` 必须为布尔值，否则丢弃该条。
4. **任一已识别页面读取失败时，丢弃该客户端本轮全部结果**，返回错误并保留上一次状态。这样“少读了一个页面”不会被误判为“任务已停止”。

采样结果结构：

```ts
{ tasks: Task[], healthy: ClientId[], errors: string[] }
```

## 8. 任务状态机

状态机位于 [model.ts](../desktop/model.ts)，按 `client:id` 作为唯一键，两个客户端完全隔离。

### 8.1 三个阶段

| 阶段       | 含义                                   | 进入方式                                              |
| ---------- | -------------------------------------- | ----------------------------------------------------- |
| `baseline` | 启动时已存在的会话，不参与完成提醒     | 每个客户端第一次健康采样时批量建立基线                |
| `tracking` | 已确认开始运行，正在跟踪               | 新会话首次出现且 `running`，或基线会话出现空闲 → 运行 |
| `done`     | 已连续两次观测到“未运行”，进入完成提醒 | `tracking` 中连续 2 次采样 `running === false`        |

### 8.2 判定规则

- 启动时对每个客户端建立一次基线，历史会话永远不会触发“刚完成”。
- 只有**新出现的运行任务**，或**已有会话从空闲变为运行**，才进入跟踪。
- 连续两次停止采样才完成，避免页面刷新、渲染抖动造成误报。
- `done` 之后再次观测到运行，会回到 `tracking` 并清除旧的完成标记。
- 完成提醒 2 小时后自动失效；基线会话 24 小时未再次出现会被清理。
- 已跟踪会话所在页面消失时，若该客户端整体健康，超过 5 分钟宽限期即退场，避免永久“未知”。
- 页面不可见或采集失败时一律标记 `unknown`，不推断为完成。

### 8.3 未读同步

- 只对健康客户端中**实际观测到**的行同步未读；缺失页面不代表“已读”。
- 客户端报告 `unread === true` 时记录 `hadBadge`。
- 报告 `unread === false`，或徽标从“有”变为“未提供”时，若任务处于 `done` 则清除提醒。
- 客户端没有提供未读信息时，连续两次观测到该会话处于选中状态，也可清除提醒。
- 展开任务列表不会批量清除所有提醒。

## 9. 轮询与界面更新

- 主进程以 **2 秒**间隔执行 `discover → scan → state.apply → publish`；上一次轮询未结束时不会重叠。
- 系统从睡眠恢复时立即触发一次轮询。
- 结果通过受限制的 IPC 通道 `data` 推给渲染进程；渲染进程只收到任务视图（标题、状态、未读数等），不接触 CDP。
- 客户端断开时，界面显示“状态未知”，而不是“已完成”。

## 10. 点击任务回到会话

`openTask(task)` 的流程：

1. 重新枚举该客户端页面，逐页执行 `openExpression(task.id)`：
   - 若当前路径已是 `/chat/<id>` 直接返回成功；
   - 否则找到对应 `/chat/<id>` 链接或 `data-*` 属性节点并 `click()`。
2. 点击后不能只看“点击已派发”，要继续用 `verifyExpression` 验证：
   - 路径变为 `/chat/<id>`，或对应节点变为 `aria-selected="true"` / `aria-current="page"`；
   - 最多重试 8 次、每次间隔 250ms。
3. 验证成功后调用 `activate(client)`：
   - macOS 用 `open -a` 激活对应 App；
   - Windows 用 PowerShell `AppActivate`，失败时提示用户手动切换。
4. 只有 `openTask` 与 `activate` 都成功后，主进程才对 `justDone` 任务执行 `acknowledge` 并重算视图。

任一步失败都会抛出错误并**保留提醒**，不会先清除再失败。

## 11. 失败模式与已知限制

| 情况                           | 表现 / 处理                                |
| ------------------------------ | ------------------------------------------ |
| 客户端未开启调试端口           | 提示重启客户端；用户确认后才带参数启动     |
| 端口可用但没有豆包聊天页       | 判定为诊断问题，不自动重启                 |
| 部分页面读取失败               | 本轮丢弃该客户端全部数据，保留上次状态     |
| 客户端关闭 / 崩溃              | 页面枚举失败，状态标记为 `unknown`         |
| 会话页面未加载                 | 探针只能看到已加载页面，读不到完整历史     |
| 任务开始后极短时间内结束       | 可能两次采样都没捕获到运行，导致漏报       |
| 停止运行但实际失败 / 取消      | DouPulse 无法区分，只按“停止”判断完成      |
| 客户端 UI 改版                 | 类名 / 属性启发式可能失效，需要更新探针    |
| Windows 多屏 DPI、不同安装路径 | 仍需实机验证                               |
| 应用重启                       | 任务状态不跨启动恢复，每次启动重新建立基线 |

## 12. 一句话总结

DouPulse 通过“**本机 CDP + 只读 DOM 探针 + 双客户端隔离的状态机**”对接豆包工作与豆包：它不调用官方接口、不读取消息内容，只观察页面上的运行 / 未读标记，并用连续采样把“任务停止”转换为一次可点击、可清除的完成提醒。
