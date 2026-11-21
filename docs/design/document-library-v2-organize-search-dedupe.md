# 文档库 2.0 设计：受管归类 · 统一检索 · 版本族 · 重复清理

> 目标：让文档库真正承担「桌面散乱文件的归口」与「找得到、找得准、只留一份」。
> 范围：`src/doclib/*`（主进程）+ `src/scripts/doclib/*`（渲染层）+ 现有 Find Files 索引收敛。
> 约束：单文件 ≤500 行；不向 `doclibStore.js`(1480)、`doclibView.js`(1011)、`main.js`(14829) 追加业务逻辑，新能力全部落到新模块。

---

## 1. 需求 → 能力映射

| # | 用户诉求 | 对应能力 | 现状 |
|---|---|---|---|
| R1 | 对指定文件夹做归类整理，别再让文件散在桌面 | **受管文件夹 + 归类规则 + 计划评审/撤销 + 桌面清理向导** | 有 `plan/applyPlan/auditBatches`，但无受管根 UI、无实时监控、无桌面向导 |
| R2 | 快速检索到想要的文件 | **统一搜索**（名称/路径/正文片段，先文档库索引、不足再回退全盘） | 文档库 `doclib:list` 仅名称/路径/hash 前缀；Find Files 只搜文件名；两套索引割裂 |
| R3 | 找到接近同名文件的最新版本 | **版本族识别 + 版本排序 + 最新标注** | 仅「完全同名 + 同大小」算近似重复，无版本号/副本标记/模糊匹配 |
| R4 | 完全相同的文件只保留一份 | **hash 去重计划 + 保留策略 + 软链/回收区 + 撤销** | 后端具备 `findDuplicates/cleanupDuplicates`，UI 无执行入口；`buildHashIndex` 未 await 导致自愈失效 |

非目标：云同步、跨设备索引、全盘向量检索、自动物理删除。

---

## 2. 现状事实（已核对）

### 2.1 文档库（主进程 `src/doclib/`）
- 存储：`userData/doclib/index.json`，根字段 `version/lastScanned/roots/docs/edges/config/placements/auditBatches`（`doclibStore.js:83-121`）。
- doc 字段：`id=d_<sha256>`、`hash`、`name`、`type`、`size`、`mtime`、`missing`、`secured`、`primaryPath`、`paths[]`（`path.source = scan|note|taxonomy`）。
- 扫描：根递归 + 笔记附件，深度 8、每根上限 2 万文件（`doclibStore.js:413-491`）。
- 归类：关键词分类器 `classifier.js:15-110`（客户/阶段/产品轴，置信度 + 原因），计划评审 `doclib:plan`、执行 `doclib:apply-plan`，审计 `auditBatches` + `doclib:undo-batch`。
- 去重：`findDuplicates`（同 hash=完整重复；同名同大小=近似重复，`doclibStore.js:1239-1270`）、`cleanupDuplicates`（删冗余 + 原位软链，`1349-1388`）、断链检测 `1411-1469`；`buildHashIndex` 未 await `hashFile`，索引键为 Promise（`1395-1409`）。
- 调度：`doclibScheduler.js:79-97` 每 30s 轮询、按配置整点全量扫描；**无 fs.watch/chokidar**。
- IPC：`doclib-ipc.js` 统一注册（`doclib:add-root/scan/plan/apply-plan/dedup/cleanup-duplicates/set-primary/audit-list/undo-batch/list` 等）。
- UI：`doclibView.js`（1011 行）三 Tab「归档 / 矩阵 / 变更」；查重只展示副本，无勾选清理；无「添加索引根 / 立即扫描」按钮。

### 2.2 Find Files（`main.js:13803-14198`）
- 独立索引 `userData/local-file-index.json`，扫描 Desktop/Documents/Downloads 等，深度 3、单目录 5000。
- IPC：`local-files:index/search/index-status/open/reveal`，仅文件名/路径子串匹配，无内容检索、无增量更新。
- 与文档库索引互不联通；项目既定顺序「先文档库、再全盘回退」尚未实现。

### 2.3 结论
后端骨架可用，缺的是：**受管根管理 UX、统一搜索层、版本族模型、去重执行 UI，以及把两套索引串起来的编排**。

---

## 3. 总体架构

```
┌───────────────────────── 渲染层 ─────────────────────────┐
│ 文档库视图（现有三 Tab） + 新面板：                          │
│  doclibSearchPanel / doclibVersionPanel /                  │
│  doclibDedupePanel / doclibOrganizeWizard                  │
└───────────────┬───────────────────────────────────────────┘
                │ IPC（preload 白名单）
┌───────────────▼──────────── 主进程 ───────────────────────┐
│ 编排层  doclib-ipc-search / doclib-ipc-organize（域文件）   │
│  ├─ searchIndex.js   统一检索（名称/路径/正文片段）          │
│  ├─ textExtract.js   正文抽取缓存（本地，限长）              │
│  ├─ versionGroups.js 版本族归一化与相似度                    │
│  ├─ organizeRules.js 归类规则（扩展 classifier）             │
│  ├─ dedupe.js        去重计划/执行/回收区                    │
│  ├─ watcher.js       fs.watch 增量（节流）                   │
│  └─ doclibStore.js   现有索引与计划/审计（只读复用）          │
│ 回退：local-files:search（未纳管目录，现有 main.js 通道）    │
└────────────────────────────────────────────────────────────┘
```

**搜索顺序**（实现既有既定策略）：
1. `doclib:search` 查受管索引（毫秒级）；
2. 结果不足或查询命中「未纳管目录」时，合并 `local-files:search` 结果并标注「未纳管」；
3. 两者去重（同路径）后统一排序。

---

## 4. 数据模型（增量）

### 4.1 doc 扩展字段（不破坏旧数据）
| 字段 | 说明 |
|---|---|
| `nameNorm` | 归一化名（小写、去副本标记、折叠分隔符），用于版本族与检索 |
| `tokens` | 名称分词（中文双字 + 英文单词 + 拼音首字母），写入倒排索引 |
| `namePinyin` | 名称的拼音全拼与首字母串，用于 `zhc` → 「周会纪要」检索 |
| `textPreview` | 正文前 N 字符（默认 2000），仅文本类；写入倒排 |
| `textStatus` | `none/pending/ok/skip`，控制抽取队列 |
| `versionGroupId` | 版本族 ID（`vg_<nameNorm>`）；单文件为 null |
| `versionRank` | 版本序（解析版本号优先，否则按 mtime 排序的序号） |
| `dupRole` | `primary/duplicate/none`，去重后标注 |

### 4.2 roots 扩展
| 字段 | 说明 |
|---|---|
| `mode` | `manage`（受管：允许归类移动/软链）或 `index`（仅索引，不整理） |
| `watch` | 是否启用增量监听（默认 manage=true） |

### 4.3 config 扩展（`doclibStore.updateConfig` 合并写入）
```js
{
  organize: {
    rules: [],                  // { id, match:{ext[], nameKeywords[], dirPrefix, mtimeBefore}, target, action:'link'|'move', priority }
    defaultAction: 'link',      // 桌面清理默认软链（零副本）
    conflict: 'flag-version'    // 同名不同内容 → 标记版本族，不覆盖
  },
  search: { maxResults: 200, contentPreviewChars: 2000, enableContent: true },
  versions: { fuzzyThreshold: 0.86, maxEditDistance: 3 },
  dedupe: { keepPolicy: ['managed-root', 'shallow-path', 'newest-mtime'], mode: 'flag' }
}
```

### 4.4 存储拆分（避免整文件重写）
- `userData/doclib/index.json`：保持现有元数据（兼容读取）。
- 新增 `userData/doclib/search-index.json`：倒排索引（token → docId 列表），按需落盘。
- 新增 `userData/doclib/extract/<docId>.txt`：正文片段缓存（上限 8KB/文件）。
- 新增 `userData/doclib/trash/<batchId>/`：回收区，保留 30 天。

迁移：`version` 自增，旧 `index.json` 缺字段按默认值补齐；首次启动后台重建一次 `search-index.json`。

---

## 5. 功能设计

### 5.1 R1 受管文件夹与归类整理

**添加受管目录**（向导三步）
1. 选目录 → 展示将扫描的文件数/大小/类型分布（只读预检）；
2. 选择模式：`manage`（可归类）或 `index`（仅可搜索）；
3. 扫描入库，30 秒内可搜索。

**归类规则引擎**（`organizeRules.js`，纯函数）
- 规则来源：内置（沿用 `classifier.js` 关键词）+ 用户规则（目录前缀、扩展名、名称关键词、修改时间）。
- 优先级：用户规则 > 内置关键词 > 兜底「待分类」。
- 输出沿用现有计划结构：`primary/links/status(move|link-only|unmatched)` + 置信度 + 命中原因，**不落盘**。
- 冲突策略：
  - 同 hash → 直接 `link-only`（去重合并）；
  - 同名不同 hash → 标记版本族（R3），不覆盖；
  - 目标目录重名且内容不同 → 文件名追加 ` (2)` 并提示。

**执行与撤销**
- 沿用 `doclib:apply-plan` + `auditBatches`；每个批次记录移动/软链清单。
- 撤销：`doclib:undo-batch` 还原。
- 安全：仅允许在 `authorizedRoots` 内操作（`pathGuard.js`）；`blockDirs/pruneDirNames` 继续生效。

**桌面清理向导**（新增，归入 `doclibOrganizeWizard.js`）
- 一键扫描桌面 → 按「文档/图片/安装包/压缩包/快捷方式/其他」分组展示建议去向；
- 默认动作 `link`（原位保留、库内软链），可切 `move`；
- 逐组勾选 → 预览计划 → 执行 → 可撤销；
- 常驻建议卡：「桌面还有 N 个可归档文件」。

### 5.2 R2 快速检索

**统一搜索 API**（`searchIndex.js` + `doclib-ipc-search.js`）
- 查询字段：文件名、路径、标签、正文片段、拼音首字母；支持 `type:pdf`、`dir:客户A`、`before:2025-01` 等轻量修饰符。
- 匹配与权重（降序）：完全等名 > 名称前缀 > 名称包含 > 拼音首字母 > 路径包含 > 正文包含。
- 同分排序：`mtime` 倒序；受管根内文件优先于未纳管。
- 返回：`{items, total, source:'doclib'|'local'|'mixed'}`，每项含 `name/path/size/mtime/snippet/highlight/dupRole/versionGroupId`。
- 分页与上限：默认 50，最大 200；超过上限提示缩小范围。

**正文抽取**（`textExtract.js`）
- P0：`txt/md/csv/json/log`（≤2MB）与已有转写文本；P2：`pdf/docx`（需引入解析依赖，单独评审）。
- 后台串行队列，每文件限 8KB，失败标记 `skip`，不阻塞扫描。
- 隐私：仅本地存储；`*.key/pem/env` 等敏感后缀跳过。

**索引更新**
- 扫描后批量重建；`watcher.js` 监听受管根（`fs.watch` 递归不可用平台退化为 30s 轮询），变更事件节流 2s 后增量更新单文件。
- 性能预算：2 万文件、名称检索 P95 <120ms；首次全量索引 <30s（后台）。

**UI**（`doclibSearchPanel.js` + 现有视图挂载）
- 文档库顶部搜索框（Cmd/Ctrl+K 聚焦），输入即搜（200ms 防抖）；
- 筛选条：类型、目录、时间、来源（受管/未纳管）、状态（重复/版本族）；
- 结果行：名称高亮 + 路径 + 时间 + 右侧「打开 / 定位 / 版本族」；
- 空结果时展示「扩大到全盘」按钮（触发 local-files 回退）。

### 5.3 R3 近似同名版本族

**归一化**（`versionGroups.js`，纯函数）
1. 去扩展名 → 小写；
2. 去副本/版本标记：`(1)~ (99)`、`-副本`、`副本`、`copy`、`final`、`最终版`、`定稿`、`v1/v2/1.0`、`_20250101`、`-2025-01-01`；
3. 折叠空格与 `_-—` 为单空格；
4. 抽取版本号（`v(\d+(\.\d+)*)` 或末尾纯数字）用于排序。

**族判定**
- `nameNorm` 相等 → 同族；
- 否则 token Jaccard ≥ 0.86 或编辑距离 ≤ 3（且长度差 ≤ 30%）→ 同族；
- 单族上限 50 个成员，超出拆分为「相近族」。

**排序与标注**
- 有版本号按版本号降序；无版本号按 `mtime` 降序；
- 首位标「最新版本」；同 mtime 取路径更短者；
- 默认列表折叠为族（展示最新 + `共 N 个版本`），展开查看全部；
- 操作：设为主路径（`doclib:version-set-primary`，复用 `setPrimary`）→ 去重时优先保留。

**UI**（`doclibVersionPanel.js`）：文档库第四视图或矩阵侧栏「版本族」，支持按族筛选、跳转、对比打开。

### 5.4 R4 完全重复去重

**检测**
- 修 `buildHashIndex`：`await hashFile` 后再写入索引（`doclibStore.js:1395-1409`），恢复断链自愈。
- 新增 `dedupe.js`：按 hash 分组，输出组内副本清单与建议主路径。
- 主路径选择策略（可配置）：受管根内 > 路径层级浅 > mtime 新 > 路径字典序。

**执行模式**（默认 `flag`）
| 模式 | 行为 | 安全级别 |
|---|---|---|
| `flag` | 仅标注 `dupRole`，UI 提醒 | 最安全，默认 |
| `link` | 冗余副本删除 + 原位软链指向主路径 | 需确认，可撤销 |
| `trash` | 冗余副本移入 `trash/<batchId>/`，30 天后清理 | 可撤销 |

- 每次执行生成审计批次，`doclib:undo-batch` 可整体还原；
- 只处理完整重复（同 hash），近似重复（同名不同大小）只提示、不自动处理。

**UI**（`doclibDedupePanel.js`）
- 「查重」按钮打开面板：按组展示主路径 + 副本、总浪费空间；
- 支持全选「安全项」（受管根内、非主路径副本）、逐组预览；
- 执行后提示「已保留 1 份，链接 N 份」，入口可跳转回收区恢复。

---

## 6. 模块拆分与文件落点（红线）

| 文件（新建） | 预算行数 | 职责 |
|---|---|---|
| `src/doclib/searchIndex.js` | ~280 | 倒排索引构建/增量/查询打分（含拼音匹配） |
| `src/doclib/pinyin.js` + `src/doclib/data/pinyin-map.json` | ~120 + 字典 | 汉字→拼音/首字母（本地字典，不联网） |
| `src/doclib/textExtract.js` | ~220 | 文本抽取队列与缓存 |
| `src/doclib/versionGroups.js` | ~200 | 归一化、相似度、版本排序（纯函数） |
| `src/doclib/organizeRules.js` | ~260 | 用户规则合并、计划生成（复用 classifier） |
| `src/doclib/dedupe.js` | ~240 | 重复分组、主路径选择、执行/回收（从 store 机械搬迁） |
| `src/doclib/watcher.js` | ~160 | fs.watch + 节流 + 增量回调 |
| `src/doclib/doclib-ipc-search.js` | ~180 | 搜索/索引状态/回退编排 |
| `src/doclib/doclib-ipc-organize.js` | ~200 | 受管根、规则、计划、重复执行、回收区 |
| `src/scripts/doclib/doclibSearchPanel.js` | ~260 | 搜索框/筛选/结果渲染 |
| `src/scripts/doclib/doclibVersionPanel.js` | ~220 | 版本族列表与操作 |
| `src/scripts/doclib/doclibDedupePanel.js` | ~240 | 查重面板与执行确认 |
| `src/scripts/doclib/doclibOrganizeWizard.js` | ~280 | 受管目录向导 + 桌面清理向导 |

接线规则：
- `doclib-ipc.js` 只做转调（保持现有注册入口），新通道按域拆到上述两个 IPC 文件，由 `doclib-ipc.js` 调用 `registerSearch(ctx)` / `registerOrganize(ctx)`；
- 依赖注入：`{ getStore, getConfig, log, pathGuard }`，模块不得 require `doclibStore` 单例，运行态一律 getter；
- **禁止**在 `doclibStore.js`、`doclibView.js`、`main.js` 追加超过 5 行的新逻辑；`main.js` 仅新增 1 行注册调用；
- 渲染层新面板通过 `window.Doclib*` 命名空间挂载，`doclibView.js` 仅增加按钮/挂载点（≤10 行）。

---

## 7. IPC 契约（新增，均做参数校验）

| 通道 | 入参 | 出参 |
|---|---|---|
| `doclib:search` | `{query, filters:{type,dir,since,source,status}, limit, offset}` | `{items,total,source}` |
| `doclib:search-status` | — | `{indexed,extracting,pending,total}` |
| `doclib:watch-status` / `doclib:watch-set` | `{rootKey, enabled}` | `{ok, roots[]}` |
| `doclib:organize-rules-get` / `-set` | `{rules}` | `{rules}` |
| `doclib:organize-preview` | `{sourceRoot, mode}` | `{items,summary}`（不落盘） |
| `doclib:organize-apply` | `{items, sourceRoot}` | `{batchId, applied, skipped}` |
| `doclib:versions` | `{limit}` | `{groups:[{groupId,latest,versions[]}]}` |
| `doclib:version-set-primary` | `{groupId, path}` | `{ok}` |
| `doclib:dup-scan` | `{includeNear:false}` | `{groups:[{hash,files[],wastedBytes}]}` |
| `doclib:dup-apply` | `{groups, mode:'flag'|'link'|'trash', confirm}` | `{batchId, kept, linked, trashed}` |
| `doclib:trash-list` / `-restore` / `-purge` | `{batchId?}` | `{items}` / `{ok}` |

preload 白名单同步补充；所有写操作校验 `authorizedRoots` 与 `blockDirs`。

---

## 8. 实施阶段与验收

### P0（先可用）
1. 统一搜索（名称/路径，正文 txt/md）+ 文档库回退全盘；
2. 查重面板 + 三种执行模式 + 撤销；
3. 修复 `buildHashIndex` 未 await 的缺陷。
验收：2 万文件搜索 P95 <120ms；10 组重复清理后软链可打开、撤销后文件复原。

### P1（受管整理）
1. 受管根管理（添加/移除/模式/扫描）；
2. 桌面清理向导 + 归类计划评审/执行/撤销（默认软链）；
3. 用户规则编辑器；
4. 拼音首字母检索（本地字典）。
验收：桌面 300 散文件预览分组准确；apply 后桌面原件按所选动作处理；撤销零残留。

### P2（版本与增量）
1. 版本族识别与 UI；
2. fs.watch 增量；
3. pdf/docx 正文抽取（单独评审依赖）。
验收：`v1/v2/(1)/副本/最终版` 归族正确率 ≥95%（样本集）；改文件 2s 内搜索可见。

---

## 9. 风险与边界

| 风险 | 应对 |
|---|---|
| 误删/误移 | 默认只标记；删除走回收区 30 天；所有批次可撤销 |
| 非授权目录 | 严格执行 `pathGuard`；计划生成与执行双重校验 |
| 索引规模膨胀 | >5 万文件切换 SQLite（触发条件写入设计，P2 后评估） |
| 符号链接环路 | `_walk` 深度上限 + realpath 去重 |
| iCloud/外置盘离线 | `missing` 标记，不触发删除，恢复后自动重扫 |
| 正文隐私 | 仅本地存储；敏感后缀跳过；不上传 |
| 规则误判 | 置信度 + 原因 + 人工确认；既有 quirk 不顺手改 |

---

## 10. 已确认决策（2026-11-19）

1. 桌面清理默认动作：**软链归档**（原位保留，库内索引；向导提供「移动」选项）；
2. 重复文件默认模式：**仅标记**（用户可逐组选择软链替换或回收区）；
3. 正文检索第一版：**txt/md 先行**，pdf/docx 留到 P2 单独评审依赖；
4. 拼音首字母检索：**需要**，P1 用本地字典实现（不联网、不上传）。
