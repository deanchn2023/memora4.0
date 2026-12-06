---
name: memora-release
description: Memora 发布记录技能。发布、上线、部署、回滚或补记发布时使用；发布前从 Memora 读取工程上下文与上次发布信息，发布后把平台（veFaaS/AgentKit）、是否需要登录、操作人/登录账号、目标资源、版本与结果写回 Memora，供下次发布复用。新工程需要 ASR/TTS/VLM 等已有密钥时，可通过 secret search/copy 检索并复用，无需重新索要密钥。
version: 1.0.3
---

# Memora 发布记录 Skill

## 适用范围

本 Skill 对**本机所有工程**生效，不限于 Memora 仓库：任何工程发布、上线、部署、回滚后，都通过本 Skill 把记录同步到 Memora。工程未登记时自动登记当前目录，无需用户手动操作。

## 何时触发

出现以下任一意图时使用本 Skill：

- 发布 / 上线 / 部署 / 灰度 / 回滚某个工程；
- 记录发布 / 补记发布结果 / 记录发布失败原因；
- 查上次发布用了哪个平台、哪个账号、哪些资源、哪些 key；
- 下次发布前确认环境变量、密钥档案与上一次发布配置。

优先使用全局 `memora` CLI（已安装到 `~/.local/bin/memora`，底层走本地网关）。
若 `memora project list --json` 没有返回 JSON（例如命中了旧打包版），改用仓库内 CLI：

```bash
node /Users/bytedance/Documents/trae_projects/memora/memoravault/bin/memora.js <命令>
```

当前 Memora 的 MCP 未暴露发布工具，发布记录统一走 CLI。

## 数据与安全边界

- 发布记录只保存**键名、分类、账号名、资源 ID/名称**，绝不保存密钥值。
- `secret search` 默认只返回掩码值；只有用户明确要求查看明文时才加 `--reveal`，且不要把明文带入对话或日志。
- `secret copy` 只回显键名、版本与目标工程，不回显任何值。
- 不要 `cat` / `echo` / `grep` / 打印 `.memora/release.env` 或任何含密钥的文件。
- `release context` 返回的 `plainVars` 可能含数据库连接串等敏感值：**不要原样展示、复制到对话或写入日志**，只读取 `keys` / `secretUnavailable` / `lastRelease`。
- 不需要向用户索要密钥；缺密钥时让用户在 Memora 研发库解锁或补录密钥档案。
- 资源 URL 若含签名参数，先去掉签名再写入 `--resources-json`。

## 发布流程（必须按序）

### 1. 解析当前工程

```bash
memora project resolve --json
```

- 返回工程对象（`id/name/rootPath`）后继续。
- `PROJECT_NOT_FOUND`：**自动登记当前目录，不要反问用户**：

```bash
memora project add --path "$(pwd)" --name "$(basename "$(pwd)")" --json
```

- 工作区批量登记可在 Memora 研发库点「＋」多选文件夹，或执行 `memora project scan --path <工作区> --mode workspace --json`。

### 2. 读取工程上下文（不生成 env 文件）

```bash
memora release context --project . --env <环境> --no-out --json
```

重点读取：

- `keys`：变量键名与分类（plain / secret）；
- `secretUnavailable`：研发库未解锁或该环境缺少密钥档案；
- `lastRelease`：该环境上次发布的平台、操作人、登录账号、AgentKit、资源、secretProfile 版本与结果链接。

若 `secretUnavailable: true` 且存在 secret 键：**停止发布**，提示用户打开 Memora → 研发库 → 解锁（或先保存该环境的密钥档案）后重试。

### 3. 发布前确认身份与资源

本次发布必须明确以下信息；能从 `lastRelease` 复用就直接复用，不能确定时向用户确认，禁止猜测：

| 字段 | 含义 | 示例 |
| --- | --- | --- |
| `platform` | 发布平台 | `vefaas` / `agentkit` / `other` |
| `loginRequired` | 本次发布是否需要先登录 veFaaS | `true` / `false` |
| `loginAccount` | 实际登录的云账号（只写账号名/ID） | `zhangsan@example.com` |
| `operator` | 执行发布的人 | `$(whoami)` 或 SSO 用户名 |
| `agentkitUsed` | 本次是否使用 AgentKit | `true` / `false` |
| `agentkitApp` | AgentKit 应用/Runtime ID | `app-xxxx` |
| `resources` | 目标资源清单 | 见下方 JSON |

资源示例（只写非敏感信息）：

```json
[
  {"type":"vefaas","id":"fn-xxxx","name":"memora-api","region":"cn-beijing"},
  {"type":"agentkit","id":"app-xxxx","name":"support-agent","region":"cn-beijing"},
  {"type":"tos","id":"bucket-name","name":"release-assets","region":"cn-beijing"}
]
```

veFaaS / AgentKit 的登录、发布操作交给对应工具或用户执行；本 Skill 只负责**记录**是否登录、用了哪个账号和哪些资源。

### 4. 生成临时 env 并执行发布

```bash
memora release context --project . --env <环境> --out .memora/release.env --json
set -a; . ./.memora/release.env; set +a
<实际部署命令>
```

- 只把 `envFile` 路径交给部署命令，不读取、不回显内容。
- 发布成功或失败后都必须删除：

```bash
rm -f .memora/release.env
```

### 5. 写回发布记录

先确认网关在线（写入必须经 Memora 应用）：

```bash
memora status --json
```

离线时先提示用户启动 Memora 应用，再执行下面的 `record`；不要只留下草稿。

成功：

```bash
memora release record --project . --env <环境> --version <版本> --status succeeded \
  --result-url <结果链接> --commit <sha> --branch <分支> \
  --platform vefaas --login-required true --login-account <登录账号> \
  --operator "$(whoami)" --agentkit false \
  --resources-json '[{"type":"vefaas","id":"fn-xxxx","name":"memora-api","region":"cn-beijing"}]' \
  --source trae-skill --json
```

失败也要记录：

```bash
memora release record --project . --env <环境> --version <版本> --status failed \
  --summary "<失败原因，不含密钥>" --platform vefaas --login-required true \
  --login-account <登录账号> --operator "$(whoami)" --agentkit false \
  --source trae-skill --json
```

记录成功后会删除该工程 + 环境的临时 env 文件；网关不可达时返回 `{queued:true,file}`，只代表元数据草稿，**不会自动同步**，必须在 Memora 启动后重新执行 `record`。

### 6. 校验记录

```bash
memora release show <releaseId> --json
```

确认 `platform / loginRequired / operator / loginAccount / agentkitUsed / resources / version / status` 均已写入。

## 新工程复用已有密钥（ASR / TTS / VLM 等）

新工程需要其他工程已保存的密钥时，用 `memora secret` 检索并复制，不要向用户重新索要密钥。

### 0. 录入共享密钥（首次）

在 Memora → 全部密钥 → 导入密钥 中粘贴以下格式（纯格式匹配，不调用大模型）：

```bash
export VOLCENGINE_ACCESS_KEY="..."
export VOLCENGINE_SECRET_KEY="..."
export VOLCENGINE_SESSION_TOKEN="..."
```

保存到「全局共享」密钥库（`projectId=shared`，`environment=shared`），同名密钥覆盖。查询与复制时加 `--from-project shared`。

### 1. 按功能搜索

```bash
memora secret search --query asr --json
```

返回键名、分类、所属工程、环境、版本与**掩码值**。可组合：

- `--from-project <id|路径>`、`--from-env <环境>` 收窄来源；
- `--keys KEY_A,KEY_B` 精确指定键名；
- 同名密钥存在多个不同值时，先缩小来源再复制；
- 仅在用户明确要求查看明文时使用 `--reveal`。

### 2. 复制到新工程（未登记会自动注册）

```bash
memora secret copy --query asr --to-project . --env production --json
```

- 与目标「工程 + 环境」的最新档案合并后生成新版本，已有键保留；
- 同名键默认跳过（`skipped` 中标记 `EXISTS`），需要覆盖时加 `--overwrite`；
- 同名多来源时必须带 `--from-project` / `--from-env`，否则返回 `AMBIGUOUS_SECRET`；
- 目标目录未登记时自动注册，无需先执行 `project add`。

### 3. 只导出 env 文件

```bash
memora secret copy --query asr --out /abs/path/.env.local --json
```

文件权限 600，输出只含路径与键名；用完立即删除。

### 4. 校验

```bash
memora release context --project . --env production --no-out --json
```

确认 `keys` 已包含新复制的键名。

## 下次发布如何复用

1. `memora release context --env <环境> --no-out --json` 查看 `lastRelease` 与 `keys`。
2. 沿用上次的平台、账号、AgentKit 与资源；有变化时只覆盖变化项（未传的字段由网关自动继承上次同环境发布）。
3. `memora release list --project . --json` 查历史，`memora release show <id> --json` 查单次详情。
4. 需要密钥值时，用带 `--out` 的 `release context` 生成临时 env 文件，交给部署命令读取。

## 命令参考

```bash
memora project resolve --json
memora project add --name <名称> --path <绝对路径> --json
memora release context --project <id|路径> --env <环境> --no-out --json
memora release context --project <id|路径> --env <环境> --out <绝对路径> --json
memora release record --project <id|路径> --env <环境> --version <版本> \
  --status succeeded|failed|rolled_back --result-url <URL> --summary <备注> \
  --commit <sha> --branch <分支> \
  --platform vefaas|agentkit|other --login-required true|false \
  --login-account <账号> --operator <操作人> \
  --agentkit true|false --agentkit-app <ID> \
  --resources-json '<JSON 数组>' --source trae-skill --json
memora release list --project <id|路径> --json
memora release show <releaseId> --json
memora secret search --query asr [--from-project <id|路径|shared>] [--from-env <环境>] [--keys A,B] [--reveal]
memora secret copy --query asr [--keys A,B] [--from-project <id|路径|shared>] [--from-env <环境>] \
  [--to-project <id|路径>] [--env <环境>] [--overwrite] [--out <绝对路径>] --json
# 共享密钥库示例
memora secret search --query VOLCENGINE --from-project shared --json
memora secret copy --query VOLCENGINE --from-project shared --to-project . --env production --json
```

## 错误处理

- `PROJECT_NOT_FOUND`：先注册/扫描工程，不要伪造 projectId。
- `LOCKED` / `secretUnavailable`：停止发布，提示解锁研发库。
- `INVALID_JSON_FLAG`：`--resources-json` 不是合法 JSON 数组，修正后重试。
- `queued:true`：记录未写入网关，只是本地草稿且不会自动同步；启动 Memora 后重新执行 `record`。
- `RELEASE_NOT_FOUND`：核对 releaseId 或环境。

## 输出约定

- 所有命令支持 `--json`：成功 `{ok:true,data}`，失败 `{ok:false,error}`；诊断信息在 stderr。
- 对用户只汇报：平台、环境、版本、状态、操作人、登录账号、资源数量、记录 ID；不汇报任何密钥值。
