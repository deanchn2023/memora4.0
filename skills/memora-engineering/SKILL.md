---
name: memora-engineering
description: Memora 研发库工程发布技能。当用户提到发布、上线、部署、记录发布、提交工程文档、查工程或查发布记录时使用；通过 memora CLI 取发布上下文、执行发布并回写发布记录。
version: 1.0.0
---

# Memora 工程发布 Skill

## 何时触发

以下任一意图出现时使用本 Skill：

- 发布 / 上线 / 部署 / 灰度 / 回滚某个工程；
- 记录发布 / 补记发布结果 / 查发布历史；
- 提交工程文档 / 把设计、需求、发布说明归档到工程；
- 查工程 / 查发布记录 / 确认当前工程上次发布配置。

触发后优先使用 `memora` CLI，其次才询问用户补充信息。CLI 不在 PATH 时可用仓库内 `bin/memora.js`。

## 发布流程（必须按序）

1. 解析当前工程：

   ```bash
   memora project resolve --json
   ```

   - 成功返回工程对象（`id/name/rootPath`）。
   - `PROJECT_NOT_FOUND`：说明当前目录未注册。单工程执行 `memora project add --name <名称> --json`；若当前目录位于工作区（每个子文件夹是独立工程），执行 `memora project scan --path <工作区> --mode workspace --json` 后重新 resolve。

2. 获取发布上下文并生成临时 env 文件：

   ```bash
   memora release context --env <环境> --out .memora/release.env --json
   ```

   - 响应含 `keys`（键名与分类）、`plainVars`、`secretUnavailable`、`envFile`、`lastRelease`。
   - `lastRelease` 提供上次同环境发布的平台、操作人、登录账号、AgentKit 与资源，可直接复用。
   - `envFile` 是 0600 临时文件，5 分钟后自动删除；发布结束或失败后立即删除。
   - **不要 cat / echo / 读取 envFile 内容**，只把路径传给部署命令。

3. 执行实际发布命令（由用户或工程脚本提供），从 `envFile` 读取变量：

   ```bash
   set -a; . ./.memora/release.env; set +a
   <部署命令>
   ```

4. 发布完成后记录结果：

   ```bash
   memora release record --env <环境> --version <版本> --status succeeded \
     --result-url <链接> --commit <提交> --branch <分支> \
     --platform vefaas|agentkit|other --login-required true|false \
     --login-account <账号> --operator <操作人> \
     --agentkit false --resources-json '<JSON 数组>' --source trae-skill --json
   ```

   - 失败也要记录：`--status failed`，并在 `--summary` 写明原因。
   - 发布平台、登录要求、操作人、AgentKit 与目标资源的完整字段说明见 `memora-release` Skill。
   - `release record` 成功后 Memora 会删除该工程 + 环境的临时 env 文件。
   - 网关不可达时返回 `{queued:true,file}`：只是元数据草稿，稍后启动 Memora 再同步。

5. 删除本地临时文件（无论成功失败）：

   ```bash
   rm -f .memora/release.env
   ```

## 研发库锁定态处理

- `release context` 返回 `secretUnavailable: true` 时，说明研发库未解锁或该环境没有密钥档案。
- 此时 **停止发布**，提示用户：打开 Memora → 研发库 → 解锁（或先保存该环境的工程密钥档案），然后重试。
- 不要尝试绕过：不要向用户索要密钥、不要把密钥写进对话、不要手工拼 env 文件。

## 工程文档提交流程

```bash
memora doc import --project . --type design ./docs/design/foo.md --source trae-skill --json
```

- 文档登记为工程引用并在研发库内预览/打开，不写入记事本；`project scan` 会自动索引 Markdown 文档（仅引用本地文件）。
- 命中密钥模式（`PRIVATE KEY`、`SECRET=`、`TOKEN=`、`password=`、连接串含密码）会返回 `SECRET_DETECTED`：拒绝导入，提示用户把密钥存入研发库。
- 文件超过 5MB 返回 `FILE_TOO_LARGE`。
- 查询文档：`memora doc list --project . --json`。

## 安全红线

- 禁止 `cat` / `echo` / `grep` / 日志打印 `.memora/release.env` 或任何含密钥的文件。
- 禁止在对话、提交信息、发布记录 summary 中回显密钥值。
- 禁止把密钥写进代码、脚本、仓库文件或 Skill 输出。
- 用完立即删除 `.memora/release.env`；不要复制到其他路径。
- 只通过 `memora release context` 生成 env 文件，禁止手写含密钥的 env 文件。
- 发布记录中只出现变量键名与分类，不出现值。

## 命令参考

```bash
# 工程
memora project list --json
memora project add --name <名称> --path <绝对路径> --remote <git> --branch <分支> --json
memora project scan --path <工作区|工程路径> --mode auto|single|workspace [--no-env] --json
memora project remove <id|路径> --yes --json
memora project resolve [--path <绝对路径>] --json
memora project show <id> --json

# 发布
memora release context --project <id|路径> --env <环境> --out <绝对路径> --json
memora release context --project <id|路径> --env <环境> --no-out --json
memora release record --project <id|路径> --env <环境> --version <版本> \
  --status succeeded|failed|rolled_back --result-url <URL> --summary <备注> \
  --commit <sha> --branch <分支> --platform vefaas|agentkit|other \
  --login-required true|false --login-account <账号> --operator <操作人> \
  --agentkit true|false --agentkit-app <ID> --resources-json '<JSON 数组>' \
  --source trae-skill --json
memora release list --project <id|路径> --json
memora release show <releaseId> --json

# 文档
memora doc import --project <id|路径> --type requirement|design|spec|architecture|release-notes|other <文件> --json
memora doc list --project <id|路径> --json

# Skill 自身
memora skill install
```

## 输出约定

- 所有命令支持 `--json`：成功 `{ok:true,data}`，失败 `{ok:false,error}`；诊断信息在 stderr。
- 失败时 `process.exitCode=1`，按错误码分支处理，不要把原始输出整段贴给用户。
- 查询类命令在 Memora 未运行时返回 `readOnly:true` 的本地只读结果；写操作返回 `queued:true` 草稿路径。
