# 小忆 · 眼神跟随 / 悬浮 / 抓取 交互设计方案（Trae 开发版）

> **范围**：桌面宠物渲染层（`pet/`）与托盘宠物窗口（`main-process/pet-*`）的交互表现层改造。
> **不涉及**：DSH 会话、任务执行、笔记数据、剪贴板知识跟随等业务逻辑。
>
> **本文已对照 memoravault 真实代码逐行核对**（代码根：`memoravault/`），所有文件路径、行号、CSS 变量、几何参数均为实测值，可直接交付 Trae 开发。

---

## 1. 目标与边界

### 1.1 目标

| 编号 | 目标 | 体感标准 |
| --- | --- | --- |
| G1 | 猫头朝鼠标方向观望 | 鼠标在猫附近移动时，头/眼方向跟随，**身体中线与脚底基线完全不动** |
| G2 | 距离感知 | 鼠标在猫附近（约 260px 内）才跟随；离远后回到正视前方（看着用户） |
| G3 | 悬停反馈 | 指针压在猫身上时正视、轻微放大、影子收紧，明确「可点」 |
| G4 | 抓起拖拽 | 拖动时切「被抓起」贴图，脚丫自然下垂，随拖动速度左右轻摆；松手有落地回弹 |
| G5 | 稳定不抖 | 方向切换有滞回与交叉淡入，不出现来回跳图；不影响既有点击/双击/面板逻辑 |

### 1.2 非目标

- 不做骨骼/逐帧动画（5 张方向图 + 1 张抓取图，靠贴图切换 + CSS 变换实现）。
- 不做「猫追着鼠标跑」（窗口跟随鼠标是被明确排除的行为，仅头部朝向跟随）。
- 不改变窗口尺寸策略：窗口仍贴合猫身（收起 220×200），浮层出现时向上扩高（`pet-layer.js`）。

---

## 2. 美术资源规范（资源已就位，路径已核对）

### 2.1 文件命名与目录（全部已存在于 `pet/assets/`）

| 文件（**实际命名**） | 含义 | 状态 |
| --- | --- | --- |
| `pet-look-front.png` | 正视前方（看用户） | 已就位 |
| `pet-look-up.png` | 头/眼朝上 | 已就位 |
| `pet-look-down.png` | 头/眼朝下 | 已就位 |
| `pet-look-left.png` | 头/眼朝左 | 已就位 |
| `pet-look-right.png` | 头/眼朝右 | 已就位 |
| `pet-grab.png` | 被抓起（脚丫下垂、眯眼笑） | 已就位 |

> ⚠️ **命名注意**：抓取图实际文件名为 **`pet-grab.png`**（不是 `pet-grabbed.png`），代码与文档统一用 `grab`。

现有 12 张状态图（与 `pet.js` 的 `STATES` 数组一致）保持不动，与上述 6 张共存：

```
idle / focus / thinking / sleep / notify / happy /
connecting / working / speaking / asking / error / subagent
```

> **兼容兜底**：`pet-look-front.png` 缺失时加载 `pet-idle.png`；`pet-grab.png` 缺失时退化为 `pet-look-front.png` + CSS 倾斜。渲染层用 `img.onerror` 静默回落，不报错、不弹窗。

### 2.2 像素与对齐规范（实测值，直接决定会不会抖）

- **显示尺寸**：猫身命中区 `#cat` 为 **176 × 176 CSS px**（`pet.css`：`left:22; bottom:14; width/height:176`）。
- **图片实际像素**：6 张均为 **480 × 480 透明底 PNG**（约 **@2.7x 超采样**，在 Retina 屏比标准 @2x=352 更锐利，且已覆盖 160% 缩放；无需再压到 352）。
- 图片在 `#cat` 内以 `object-fit: contain` 渲染，无自带投影（投影由 CSS `.cat-shadow` 画）。

实测对齐结果（已统一，换算到 176 显示坐标）：

| 参考点 | 5 张 look 图 | grab 图 | 说明 |
| --- | --- | --- | --- |
| 头顶 | y = 18 | y = 12 | grab 被提起时身体略拉长 |
| **头心（眼镜中心）** | **(82, 58)**（左右转头时 x 在 78–84） | **(80, 58)** | y 完全一致，切换不跳 |
| 脚底基线 | y = 172 | y = 173 | 5 张 look 完全一致；grab 脚丫下垂略超 1px |
| 身体水平中心 | x = 88 | — | 5 张 look 完全一致 |

硬性要求（资源已满足，后续补帧须保持）：

1. **5 张 look 图的躯干、四肢、脚丫形状与位置完全一致**，只改头部朝向/眼睛方向；脚底基线相差不超过 **1px**。
2. **观望原点（头心）固定在 `#cat` 内 (82, 58)**；方向判定统一用身体中线 x=88（见 §4.2）。
3. `pet-grab.png` 的**眼镜中心与正视图对齐在同一屏幕点**（y=58），拖拽时猫不会「跳一下」；脚丫自然下垂表达「被提着」。
4. 眼神偏转量控制在眼球小幅位移 / 头部约 ±6° 以内，避免切换断裂。
5. 图中不自带投影与地面阴影。

### 2.3 与现有动画的冲突点

`#catAnim` 上有 `pet-breathe`（`pet.css`：`scale(1.025, 1.03)`，周期 **3s**）。方向图切换时若身体像素有 1px 级差异，会在呼吸放大瞬间被放大成可见抖动。因此：

- 有 look 图参与时，呼吸幅度下调为 `scale(1.012, 1.016)`，周期 4s（更安静，符合「观望时身体不动」）。
- 抓起态、悬停态关闭呼吸动画（抓取改用独立摆动变换）。

---

## 3. 整体交互状态机

### 3.1 图层与优先级

渲染层当前只有一个 `<img id="sprite">`（`pet.html:55`），需明确「当前显示哪张图」。按优先级从高到低合成：

| 优先级 | 图层 | 贴图 | 触发条件 | 退出 |
| --- | --- | --- | --- | --- |
| 1 | **抓取层 grab** | `pet-grab.png` | 拖拽已越过 4px 阈值（`drag.moved`） | 松手 + 落地回弹结束（约 320ms） |
| 2 | **瞬时态 flash** | `pet-notify` / `pet-happy` | 主进程下发 `snap.flash` | 650ms 后自动清除（现状逻辑） |
| 3 | **业务持续态** | thinking/working/speaking/asking/error/subagent/connecting/sleep | `snap.base` 非 idle/focus | 状态结束 |
| 4 | **悬停层 hover** | `pet-look-front.png` | 指针进入猫身命中区（外扩 20px） | 指针离开 + 140ms 过桥 |
| 5 | **观望层 look** | look-up/down/left/right/front | 指针在跟随半径内且基础态为 idle/focus | 超出滞回半径 325px 或进入更高优先级 |
| 6 | **基准层 idle/focus** | `pet-idle.png` / `pet-focus.png` | 其余时间 | — |

> 观望只在 `idle` / `focus` 生效。思考、执行、说话、睡眠等状态有各自的图像语义，不换成「看左边」。

### 3.2 状态迁移图

```
                    ┌──────────────── 指针远离(>325px) ────────────────┐
                    ▼                                                  │
        ┌───────────────────┐   指针进入半径(≤260px)   ┌──────────────────┐
        │  front（正视）     │ ───────────────────────▶ │  look-<dir>      │
        └───────────────────┘ ◀─────────────────────── └──────────────────┘
             │      ▲            指针进入死区(<64px)            │
             │      │                                          │
  悬停(指针压猫身)│      │离开猫身+140ms                          │
             ▼      │                                          │
        ┌───────────────────┐                                   │
        │  hover（正视放大）  │ ◀─────────────────────────────────┘
        └───────────────────┘   （指针压在身上时任何方向都视为正视）
             │
             │ mousedown + 位移 ≥4px
             ▼
        ┌───────────────────┐  松手
        │  grab（被抓起）    │ ───────▶ dropped（落地回弹 320ms）──▶ hover / front
        └───────────────────┘
```

### 3.3 与既有单击/双击/面板的关系（不变）

- 4px 拖拽阈值保持（`pet.js:194`）：纯点击不触发抓取态，不会闪一下 grab 图。
- 220ms 单击判定（`pet.js:136`）、双击动作（`pet.js:142`）、面板钉住逻辑全部保持现状；本方案只接管「显示哪张图」与「抓取时的变换」。
- 面板/气泡/chip 出现时窗口向上扩高（`pet-layer.js`），猫身屏幕位置不变，观望中心点也不变。

---

## 4. 观望（眼神跟随）详细设计

### 4.1 为什么必须由主进程提供数据

宠物窗口收起时只有 **220×200**（`pet-position.js: COLLAPSED_H=200`），猫身命中区 176×176 锚定窗口底部，绝大部分「猫附近」区域在窗口之外。渲染层只能收到窗口内的 `mousemove`，**指针在窗外靠近时拿不到事件**。

结论：跟随数据源用主进程 `screen.getCursorScreenPoint()` 轮询，经 IPC 推给渲染层；窗口内的 `mousemove` 用于更高精度的悬停判定。

### 4.2 几何定义（实测）

以**头心**为原点（不是窗口左上角）。显示坐标下：

```
cx = win.x + 110 * s          // #cat left:22 + 身体中线 x:88
cy = win.y + win.height - 132 * s   // #cat bottom:14 + (176 - 头心y:58) = 132
```

> 推导：`#cat` 为 `left:22 / bottom:14 / 176×176`，头心（眼镜中心）在 `#cat` 内 y=58 ⇒ 距窗口底边 `14 + (176-58) = 132`。展开态窗口变高、底边不动，所以**一律从窗口底边反推**，不能用窗口顶边。

| 参数 | 值（scale=1） | 说明 |
| --- | --- | --- |
| `R_NEAR` | 260 px | 进入跟随的半径 |
| `R_FAR` | 325 px | 退出跟随的半径（≈1.25×，形成滞回，避免边缘闪烁） |
| `DEAD_ZONE` | 64 px | 半径内但很近时视为「正视」，避免指针在头上时乱转 |
| `POLL_MS` | 100 ms | 主进程轮询周期（10Hz，仅窗口可见时） |
| `HOLD_MS` | 120 ms | 方向切换最小驻留时间（去抖） |

所有半径按 `× scale` 折算，保证 60%~160% 缩放下体感一致。

### 4.3 方向判定（4 向 + 正视）

```js
// 纯函数（落在 pet/look-state.js），可单测：输入归一化偏移，输出方向
const AXIS_BIAS = 1.15; // 斜向时优先判左右：头的左右转比上下转更自然

function pickDirection(dx, dy, dist) {
  if (dist < DEAD_ZONE) return 'front';
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ay > ax * AXIS_BIAS) return dy < 0 ? 'up' : 'down';
  return dx < 0 ? 'left' : 'right';
}
```

坐标系：`dx = cursorX - cx`，`dy = cursorY - cy`（屏幕坐标，y 向下为正）⇒ `dy < 0` 表示鼠标在上方 → 抬头。

### 4.4 滞回与去抖（防止跳图）

三层保护，缺一不可：

1. **距离滞回**：`near=false` 时只有 `dist ≤ R_NEAR` 才进入；已 near 时只有 `dist > R_FAR` 才退出。
2. **方向驻留**：候选方向与当前方向不同且持续 `HOLD_MS` 才切图（100ms 采样 ⇒ 约 2 个采样点）。
3. **切换交叉淡入**：换图用双 `<img>` 叠加 110ms 透明度过渡，见 §6。

### 4.5 IPC 契约（新增）

主进程 → 渲染层（单向推送，复用现有 `webContents.send`，无需新增 ipcMain）：

```js
// channel: 'pet:look'
{
  dir: 'front' | 'up' | 'down' | 'left' | 'right',
  near: true,          // 是否处于跟随半径内
  nx: -0.42,           // 归一化偏移（-1..1），供 2~3px 「靠近感」微位移（可选）
  ny: 0.18
}
```

- 指针在半径内：按 10Hz 持续推送；
- 指针在半径外：只在 `near` 由 true→false 时推一次，之后静默，零占用；
- 拖拽中：暂停轮询（抓取态接管），松手后恢复；
- 窗口隐藏 / 销毁 / `pet.enabled=false`：停止轮询。

### 4.6 新增模块 `main-process/pet-look.js`

职责单一，沿用项目 `createXxx(deps)` 注入风格、运行态依赖每次取：

```js
createLookController({
  getWindow,          // () => BrowserWindow|null，每次调用时取
  getScale,           // () => number
  isDragging,         // () => boolean
  send,               // (channel, payload) => void
}) => ({ start(), suspend(), resume(), stop(), isNear() })
```

内部要点：

- 定时器 `unref()`，不阻止应用退出；
- `screen.getCursorScreenPoint()` → 计算 → `pickDirection` → 与上次 `{dir, near}` 比较，只在「变化」或「仍在 near」时推送；
- 不在模块加载时快照窗口/缩放；
- 预计 **110~140 行**。

---

## 5. 悬停（指针压在身上）设计

| 项 | 现状（已核对） | 本方案 |
| --- | --- | --- |
| 贴图 | `pet-idle.png` | `pet-look-front.png`（正视用户） |
| 缩放 | `--cat-hover-scale: 1.04`（`pet.js:256` 设置） | 保持 1.04，过渡 140ms `cubic-bezier(.2,.8,.3,1)` |
| 影子 | `.cat-shadow` 固定 | 缩放 0.94 + 不透明度 0.28 → 0.34（贴地感更强） |
| 观望 | 指针在猫身上仍可能触发 look | **强制 front**：进入命中区（外扩 `NEAR_PAD=20`）时观望层让位 |
| 退出 | 140ms 过桥（`pet.js:56`） | 保持 140ms，避免「猫身 → 面板」移动时闪回方向图 |

现成基础：`pet.js` 已有 `nearCat` / `markHover` / `NEAR_PAD=20`，`pet.css` 已有 `--cat-hover-scale`、`--pet-tilt`、`--pet-shift`。只需把「悬停 → 强制 front」并入合成优先级，不新增 DOM。

---

## 6. 贴图切换渲染（防闪烁）

单 `img` 直接改 `src`（现状 `pet.js:280`）会白闪一帧。改为**双图层交叉淡入**：

```html
<div id="catAnim">
  <img id="spriteA" class="sprite-layer" src="assets/pet-idle.png" draggable="false" alt="小忆" />
  <img id="spriteB" class="sprite-layer" src="assets/pet-idle.png" draggable="false" alt="" />
</div>
```

```
显示新图：新 src 写到「隐藏层」(opacity:0) → 等一次 rAF →
加 .show（opacity:1，110ms ease）→ 110ms 后旧层退场并交换 A/B 角色
```

要点：

1. 启动时预加载全部 6 张新图 + 12 张状态图（现状 `pet.js:30` 已预加载状态图，补上新图）。
2. 两层都 `position:absolute; inset:0; pointer-events:none`，不改变命中区。
3. `prefers-reduced-motion: reduce` 时过渡时长降为 0（直接切换）。
4. 同一张图重复设置直接 return，避免无谓层交换。

> 新增模块 `pet/sprite-layer.js`（约 140 行）：只负责「给定优先级最高的贴图名 → 平滑切图 + 缺失回落」，不判断业务状态。

---

## 7. 抓起（拖拽）设计

### 7.1 触发与时序

```
mousedown ──▶ drag.active=true          （贴图不变，仍是 front/hover）
   │ 位移 < 4px → 判定为单击，走原 220ms 逻辑（不出现 grab）
   ▼ 位移 ≥ 4px
drag.moved=true ──▶ 切 pet-grab，0→1 起步缓动 120ms
   ▼
持续拖动 ──▶ 摆动：rotation = clamp(vx * 0.06, -12°, +12°)，跟手
   ▼
mouseup / 窗外松手 / 3s 空闲看门狗（pet-drag.js: IDLE_MS=3000）
drop ──▶ 落地回弹 320ms（translateY 0→3px→0 + scale 挤压）──▶ 回到 hover / look
```

`pet-drag.js` 每 **16ms**（`POLL_MS=16`）用系统光标轮询移动窗口，指针始终被窗口兜住，渲染层能持续收到 `mousemove`，可直接用 `e.screenX` 差分算速度，无需主进程额外通道。

### 7.2 抓取点与「不跳位」（已在资源层解决）

- **已实现**：`pet-grab.png` 的眼镜中心与正视图对齐在同一屏幕点（`#cat` 内 y=58），窗口位移逻辑完全不变，切换时视觉上「换了一只被提着的样子」，但头/眼镜不跳。
- 兜底：若后续更换抓取图无法对齐，渲染层在进入抓取态时给 `#catWrap` 一个 `translateY(-6px)` 的 120ms 缓动掩盖。
- 现有拖拽偏移 `offset = 按下点 - 窗口左上角`（`pet-drag.js:63`）保持不变，不按贴图重算。

### 7.3 摆动与下垂

```css
/* 抓取态：关闭呼吸，改由 JS 变量驱动摆动 */
#stage[data-grab="1"] #catAnim { animation: none; }
#catWrap {
  transform: rotate(var(--grab-angle, 0deg)) translateY(var(--grab-lift, 0px))
             scale(var(--cat-hover-scale, 1));
}
```

- `--grab-angle`：`clamp(-12, vx * 0.06, 12)`，`vx` = 最近两次 `screenX` 差 / 16ms，做 4 帧滑动平均。
- 摆锤回正：停止移动超过 **400ms** 后，角度以 260ms 缓动回 0。
- `--grab-lift`：进入抓取 0 → -3px（120ms），松手后回 0（320ms 回弹）。
- 脚丫「下垂舒服状态」由贴图本身表达；若后续提供**左摆/右摆两张抓取图**，可在 `|vx| > 240px/s` 时按方向切图（当前默认单图 + 旋转，已足够）。

> 注意：现有 `pet.css:315` 的 `#cat.dragging #catAnim { transform: rotate(-7deg) translateY(-4px) }` 是静态倾斜，本方案用 grab 贴图 + 动态 `--grab-angle` 替换它。

### 7.4 抓起期间的联动规则

| 行为 | 规则 |
| --- | --- |
| 悬停面板 | 立即收起（现状 `pet.js:199`） |
| 待办 chip | 立即隐藏（现状 `hideTaskChip()`，`pet.js:198`） |
| 观望轮询 | 暂停，避免拖拽时头乱转 |
| 瞬时态 flash | 延后到松手后再播（拖拽中以 grab 为准） |
| 松手落位 | 仍走 `snapClamp` 吸附（`pet-window.js:_endDrag`），不变 |

### 7.5 边界

- 拖到屏幕顶/底部时 `pet-layer.js` 的 clamp 仍生效；抓取态不改变窗口尺寸。
- 多屏跨屏：窗口 bounds 变化，观望中心点随之变化（公式基于实时 bounds，天然正确）。
- 缩放 60%/160%：摆动角度不变，`grab-lift` 按 scale 折算。

---

## 8. 代码落点与改动清单（已核对真实文件与行数）

| 文件 | 类型 | 改动 | 行数变化 |
| --- | --- | --- | --- |
| `main-process/pet-look.js` | **新增** | 光标轮询 + 方向判定 + 滞回 + IPC 推送 | +130 |
| `main-process/pet-window.js` | 修改 | 创建/挂起/销毁 `_lookCtl`（当前 490 行，接线控制在 20 行内，见下注） | +20 |
| `main-process/ipc/pet.js` | 修改 | 无需新增通道（主→渲染用 `webContents.send`） | 0 |
| `pet/pet-preload.js` | 修改 | 新增 `onLook(cb)` | +2 |
| `pet/look-state.js` | **新增** | 纯函数 `pickDirection` + 滞回状态机（无 DOM，可单测） | +110 |
| `pet/sprite-layer.js` | **新增** | 双图层交叉淡入 + 优先级合成 + 缺失回落 | +140 |
| `pet/pet.js` | 修改 | 接线 look/hover/grab，替换原 `sprite.src` 直改（当前 370 行） | +90 / -30 |
| `pet/pet.html` | 修改 | `#sprite` 拆为 A/B 两层（当前第 55 行） | +2 |
| `pet/pet.css` | 修改 | 抓取态、观望呼吸降幅、双图层、reduced-motion（当前 410 行） | +60 |
| `main-process/pet-config.js` | 修改 | 新增 `lookFollow` / `lookRadius` 默认值与读取 | +6 |
| `src/scripts/pet-settings.js` | 修改 | 设置页新增「眼神跟随」开关（当前 228 行） | +22 |
| `src/scripts/i18n.js` | 修改 | 中文（约 731 行区块）、英文（约 1908 行区块）各加 2 条 | +4 |

> **pet-window.js 行数红线**：当前已 490 行，再加 20 行会超 500。建议把 look 的生命周期（`attach/detach`、轮询启停）收进 `pet-look.js` 内部，`pet-window.js` 只在 `_createWindow` / `closed` / `destroy` 三处各加 1 行调用（共约 6 行），把文件压在 500 内。

模块职责边界：

- `pet-look.js` 只算「方向 + 是否靠近」，不碰窗口显隐、不碰业务；
- `look-state.js` 是纯函数，输入偏移/距离，输出 `dir`，滞回状态由调用方持有；
- `sprite-layer.js` 只负责「给定贴图名 → 平滑切图」，不判断业务；
- `pet.js` 只做组装：把「业务态 / flash / hover / drag / look」合成一个目标贴图交给 `sprite-layer`。

---

## 9. 配置与设置项

`pet-config.js` 的 `DEFAULT_CONFIG` 新增：

| 配置 key | 默认 | 说明 |
| --- | --- | --- |
| `pet.lookFollow` | `true` | 眼神跟随总开关（关闭后恒正视，零轮询） |
| `pet.lookRadius` | `260` | 跟随半径（内部值，暂不暴露 UI，便于调参） |

`readConfig()` 中返回 `lookFollow: get('pet.lookFollow') !== false`、`lookRadius: Number(get('pet.lookRadius')) || 260`。

设置页位置：现有「桌宠」分组内，放在大小滑杆下方。`pet-settings.js` 新增一个 toggle（复用现有 `bindToggle` 模式，走 `petSetOption('pet.lookFollow', v)`）。文案（`i18n.js` 中/英各加）：

- 中文：「眼神跟随」/「鼠标靠近时小忆会看向你，离开后回到正视」
- 英文：「Eye tracking」/「Xiaoyi looks toward your cursor when it is nearby」

关闭时：主进程不启动轮询，渲染层恒用 `pet-look-front`，CPU 归零。

---

## 10. 性能预算

| 项 | 预算 | 说明 |
| --- | --- | --- |
| 主进程轮询 | 10Hz，单次 `getCursorScreenPoint` + 浮点运算 | 指针远离时自动静默 |
| IPC | ≤10 msg/s，payload < 100B | 仅 near 状态或方向变化时发 |
| 渲染层 | 无 `filter` / 无 `box-shadow` 动画 | 只用 `transform` + `opacity`（合成层） |
| 贴图 | 6 张新增（480×480）+ 现有 12 张预加载 | 新增内存约 +8MB |
| 空闲开销 | 与现状相同 | 定时器 `unref()` |

---

## 11. 验收清单

### 11.1 观望
- [ ] 鼠标从右侧缓慢绕到上方，顺序 右 → 上，不左右来回跳。
- [ ] 鼠标悬停猫身时恒为 `front`，不因轻微移动成方向图。
- [ ] 鼠标移到 300px 外继续远离，回到 `front` 并停止 IPC。
- [ ] 在 260~325px 间反复进出，不闪（滞回生效）。
- [ ] 缩放 60% 与 160%，跟随半径体感一致。

### 11.2 悬停 / 抓取
- [ ] 悬停：放大 1.04 + 影子收紧，1 次进 / 1 次出，无抖动。
- [ ] 单击：面板开/关，贴图不闪 grab。
- [ ] 拖拽 4px 即切 grab，眼镜/头不跳位。
- [ ] 快速左右甩：倾斜随速度变化、幅度 ≤12°，停下 400ms 回正。
- [ ] 松手：320ms 落地回弹后回 hover（指针仍在）或 front。
- [ ] 拖到屏幕顶/底、跨屏、Dock 边缘：吸附正常。

### 11.3 回归
- [ ] thinking/working/speaking/asking/error/subagent/sleep/notify/happy 与改动前一致。
- [ ] 待办 chip 出现/点击/8s 消失正常，窗口扩高/收起正常。
- [ ] 双击动作（新建笔记）仍触发。
- [ ] `prefers-reduced-motion` 下无摆动、无呼吸，切图瞬时完成。
- [ ] 关闭「眼神跟随」后无轮询、无方向变化。

---

## 12. 实施顺序

| 阶段 | 内容 | 依赖 |
| --- | --- | --- |
| P0-1 | 资源已就位；`sprite-layer.js` 双图层接入（先用现有 idle 验证不闪） | 无 |
| P0-2 | `pet-look.js` + `look-state.js` + IPC + 设置开关（先只做 5 向切换） | P0-1 |
| P1 | 悬停强制 front、影子联动、呼吸降幅 | P0-2 |
| P1 | 抓取态（grab 贴图 + 摆动 + 落地回弹） | P0-1 |
| P2 | 打磨：滞回参数、缩放折算、reduced-motion、性能自测 | 上述全部 |

每阶段结束：`node --check` → 行数复核（≤500）→ 重启实测 → 回归清单。

---

## 13. 风险与待确认

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 后续补帧身体/脚底基线不齐 | 切换抖动，呼吸放大后更明显 | 按 §2.2 交付；可加 1px 级 `translateY` 微调表兜底 |
| 抓取图更换后眼镜点未对齐 | 开始拖拽瞬间头跳 | 资源已对齐；否则用 120ms `--grab-lift` 掩盖 |
| 窗口仅 220×200，窗外无事件 | 无法只靠前端跟随 | 已决定主进程 10Hz 轮询（§4.1） |
| 10Hz 采样快速绕圈略滞后 | 「慢半拍」 | near 时可提到 60~80ms，实测 CPU 后定 |
| 观望与思考/工作态冲突 | 状态语义丢失 | 已限制观望仅在 idle/focus 生效 |
| `pet-window.js` 已 490 行 | 接线超 500 | look 生命周期收进 `pet-look.js`，主文件仅加约 6 行 |

**默认拍板（如需调整请指出）：**

1. 抓取图当前为 **1 张**（grab + 旋转）；架构已预留，后续可平滑升级为左摆/右摆两张。
2. 跟随半径默认 **260px**；若希望更「黏人」可调到 340px（改 `pet.lookRadius`）。
