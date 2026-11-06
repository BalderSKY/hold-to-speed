---
status: draft
date: 2026-11-06
---

# 按住 → 键固定 3 倍速播放 — 设计规格

## 1. 目标与范围

做一个浏览器扩展：**按住右方向键（→）时视频以固定 3 倍速播放，松开立即还原**，体验对齐 B 站网页播放器。

### 1.1 明确包含

- 长按 → 超过阈值 → `playbackRate = 3`；松开 → 还原到按住前的 `playbackRate`。
- 短按 →（未达阈值）→ `currentTime += 5`，暂停状态保持暂停。
- 页面顶部中央显示倍速提示浮层（B 站风格）。
- 扩展总开关（popup，`chrome.storage.sync`）。
- 全站生效，**排除 `bilibili.com`**（B 站原生已支持 300ms → 3x，重复接管会双写 rate）。

### 1.2 明确排除（YAGNI）

- 倍速数值可配置（需求固定 3x）。
- 阈值、快进秒数可配置（固定 300ms / 5s）。
- 接管 ← 键（保持站点原生后退语义）。
- 鼠标长按加速、倍速锁定、站点白名单、跨设备同步以外的任何配置项。
- 后台 service worker（无跨标签页协调需求）。
- Firefox 打包（MV3 代码，`browser` 兼容留作后续，不在本期验收内）。

## 2. 技术选型结论（调研依据）

| 候选 | 结论 |
|---|---|
| fork `Nemoyuzx/player_edit`（MIT） | 入口 1097 行 content.js，含 8 项配置、倍速锁、B 站字幕自动化；裁剪成本高于重写 |
| `polywock/globalSpeed` | `temporarySpeed` 是**乘法因子**（`SpeedSync.ts:135`），做不到"固定 3x"；仓库无 LICENSE 文件 |
| 自研 MV3 扩展 | 采用。骨架要点（capture 阶段接管 + 快照还原）参考 player_edit 与 Bilibili-Evolved `keymap/actions.ts:40-41`（`Delay=300`、`Rate=3`）|

## 3. 目录布局

无构建、无依赖、无 bundler。扩展根目录 `extension/`，"加载已解压的扩展程序"即指向它。

```
extension/
  manifest.json        MV3 声明
  src/hold-speed.js    纯状态机（UMD：CJS + globalThis.HoldSpeed），零 DOM
  src/content.js       DOM 适配层：事件守卫、video 发现、rate 写入、浮层
  src/popup.html       总开关
  src/popup.js         开关读写 chrome.storage.sync
tests/
  hold-speed.test.js   node --test，假时钟 + 假 video
```

拆分理由：`scripts/check.sh` 要求至少 1 个测试通过，而状态机是唯一能在 node 下确定测试的部分。把时间、快照、还原逻辑从 DOM 剥离后，阈值行为、还原正确性、中断处理都可机械验证。

### 3.1 manifest.json 关键字段

```json
{
  "manifest_version": 3,
  "name": "Hold to Speed",
  "version": "0.1.0",
  "description": "按住 → 键以 3 倍速播放视频，松开还原。",
  "permissions": ["storage"],
  "action": { "default_title": "Hold to Speed", "default_popup": "src/popup.html" },
  "content_scripts": [{
    "matches": ["<all_urls>"],
    "exclude_matches": ["*://*.bilibili.com/*"],
    "js": ["src/hold-speed.js", "src/content.js"],
    "run_at": "document_start",
    "all_frames": true
  }]
}
```

- 无 `host_permissions`：`content_scripts.matches` 已足够注入。
- 无 `background`：MV3 不需要 service worker。
- 无图标：MV3 允许省略，后续再加不构成契约变更。

## 4. 状态机

`createHoldSpeed({ getVideo, timers, onOverlay, onHideOverlay })`

- `getVideo()` → `{ rate, paused, duration, play(), pause(), setRate(r), seekTo(t), isConnected }` 或 `null`
- `timers` → `{ setTimeout, clearTimeout }`（测试注入假时钟）
- 副作用只经 `onOverlay(text)` / `onHideOverlay()` 与 video 端口发出

返回接口：

| 方法 | 调用时机 | 返回 |
|---|---|---|
| `keydown({ repeat })` | 适配层已通过守卫 | `{ suppress, startTimer }` |
| `timerFired()` | 阈值定时器触发 | 无 |
| `keyup()` | 同键松开 | 无 |
| `cancel()` | blur / visibilitychange / 元素丢失 | 无 |
| `rateChange(rate)` | 该 video 的 `ratechange` | 无 |
| `state` | 只读，`'idle' \| 'pending' \| 'holding'` | — |

### 4.1 状态图

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Pending: keydown(→) · 快照 rate/paused
    Pending --> Holding: 阈值 300ms 到 · 原暂停则 play() · setRate(3) · 浮层"3x"
    Pending --> Idle: keyup 早于阈值 · seek +5s · 浮层"快进 5s" · 750ms 后隐藏
    Holding --> Holding: ratechange ≠ 3 · 重设 3
    Holding --> Idle: keyup · setRate(快照) · 原暂停则 pause() · 隐藏浮层
    Holding --> Idle: cancel · 同上还原
    Pending --> Idle: cancel · 无副作用
```

### 4.2 不变量

1. **只在 `idle → pending` 时返回 `suppress: true`**。守卫不通过时适配层根本不调用状态机，事件完全放行。
2. `pending` 与 `holding` 期间的 `keydown`（含自动重复）一律 `suppress: true` 且不产生新副作用。
3. 还原写**快照值**，禁止写死 `1.0`。
4. 不写 `defaultPlaybackRate`。
5. `pending` 阶段的 rate 未被修改：短按路径不需要还原。
6. `holding` 期间任何 `ratechange` 观察到 `rate !== 3` 即重设 3。自己写入 3 产生的 `ratechange` 观察值为 3，条件不成立，因此**无需自写标记也不会形成回环**。
7. 还原只作用于当初修改的那个 video 元素；若它已 `isConnected === false`，跳过写入并清空状态。
8. 任意路径下状态机都必须回到 `idle`，不得卡在 `holding`。

### 4.3 相对设计稿的两处简化（已在实现前确认）

| 原表述 | 现实现 | 理由 |
|---|---|---|
| 阈值 280ms（player_edit 取值） | **300ms** | 对齐 B 站原生（Bilibili-Evolved `JumpForwardLongPressDelay = 300`），需求是"类似 B 站" |
| `ratechange` 守卫用自写标记豁免 | 不需要标记，仅按 `rate !== 3` 判断 | 写 3 产生的回声观察值即 3，天然不触发重设，少一个可变状态 |

## 5. 适配层（content.js）

### 5.1 事件守卫

监听 `window` 的 `keydown` / `keyup`，`{ capture: true }`。

放行（不抑制、不进入状态机）的条件，任一命中即放行：

- `event.key !== 'ArrowRight'`
- `event.altKey || event.ctrlKey || event.metaKey`（`Shift` 放行给站点）
- `event.target` 为 `input` / `textarea` / `select` / `isContentEditable` / `contenteditable` 祖先
- 扩展总开关为关
- `getVideo()` 返回 `null`

抑制方式：`preventDefault()` + `stopPropagation()` + `stopImmediatePropagation()`。三者都调用——`stopPropagation` 拦冒泡阶段监听器，`stopImmediatePropagation` 拦同节点后续 capture 监听器。少任何一个，YouTube / B 站的原生 seek 都会叠加。

### 5.2 video 发现

每次 `keydown` 重新查询，不缓存元素（SPA 换集重建 DOM）：

1. `document.querySelectorAll('video')`，过滤 `isConnected && readyState > 0 && rect.width >= 160 && rect.height >= 90` 且 computed style 非 `display:none` / `visibility:hidden` / `opacity:0`。
2. 优先 `!paused && !ended`。
3. 否则取可见面积最大者。
4. 全部不满足 → `null` → 放行。

`all_frames: true`：事件只到达聚焦帧，浮层画在视频所在帧，无需跨帧通信。

### 5.3 还原与生命周期

| 事件 | 处理 |
|---|---|
| `keyup`（同键） | `machine.keyup()` |
| `window` `blur` | `machine.cancel()` |
| `visibilitychange`（`hidden`） | `machine.cancel()` |
| `ratechange`（capture，`target === heldVideo`） | `machine.rateChange(target.playbackRate)` |
| `fullscreenchange` | 重挂浮层宿主（见 5.4） |

`cancel` 是兜底：切标签、失焦、弹窗抢占都可能吞掉 `keyup`，不兜底会永久卡在 3x。

### 5.4 浮层

- 宿主 `div` + `attachShadow({ mode: 'open' })`，样式通过 shadow root 内的 `<style>` 注入。不向页面 `document.head` 插入任何 `<style>`，避免被页面 CSS 污染。
- 挂载点：`document.fullscreenElement ?? document.documentElement`；`fullscreenchange` 时重挂，保证全屏下可见。
- 定位：`position: fixed; top: 8%; left: 50%; transform: translateX(-50%)`；`z-index: 2147483647`；`pointer-events: none`。
- 文案：holding → `3× 倍速播放中`；短按 → `快进 5 秒`（750ms 后淡出）。

### 5.5 短按 seek 边界

- 目标 `t = currentTime + 5`。
- `Number.isFinite(duration)` → `t = Math.min(t, duration)`。
- 否则用 `seekable` 最后一段的 `end` 夹取；无 `seekable` 段（纯直播）→ 跳过 seek，只显示提示。
- 赋值 `currentTime` 后不做回读断言（部分站点会二次夹取，属站点行为）。

## 6. 错误处理

| 场景 | 处理 |
|---|---|
| `play()` 返回 rejected promise（自动播放策略 / 无源） | `.catch(() => {})` 吞掉，不影响状态推进 |
| `playbackRate` setter 抛错（少数站点劫持） | try/catch 包裹；失败则 `cancel()` 回到 idle，不留下半状态 |
| 站点把 rate 钳制回 2x 并持续改写 | `ratechange` 每次都重设 3；若形成高频抖动仍以最后一次为准，不做退避（避免引入配置项） |
| 浮层注入失败（`documentElement` 缺失等） | 静默跳过，rate 功能不受影响 |
| `chrome.storage` 不可用 | 默认 `enabled = true` 继续工作 |

## 7. 测试

### 7.1 单元测试（`tests/hold-speed.test.js`，`node --test`）

假时钟：`timers.setTimeout` 记录回调与到期时间，测试手动 `advance(ms)`。假 video：记录 `rate` / `paused` / 写入历史。

| # | 用例 | 断言 |
|---|---|---|
| 1 | keydown → 未到阈值 | `suppress === true`，rate 未变，无 seek |
| 2 | keydown → 300ms | rate `3`，浮层文案为 holding |
| 3 | 短按（<300ms 松开，播放中） | `currentTime` +5，rate 未变，浮层为短按文案 |
| 4 | 长按后松开，基线 1.5x | rate 回到 `1.5`（**不是 1.0**），浮层隐藏 |
| 5 | 按住前处于暂停 | 期间调用了 `play()`；松开后调用了 `pause()` |
| 6 | 短按且原本暂停 | 发生 seek，保持暂停 |
| 7 | holding 期间 `cancel()` | rate 还原，状态回 idle |
| 8 | holding 期间观察到 rate `2` | 重设 `3` |
| 9 | holding 期间观察到 rate `3` | 不产生写入（防回环） |
| 10 | keyup 时 video 已 `isConnected === false` | 不抛错，不写入，状态回 idle |
| 11 | holding 期间重复 keydown（repeat） | 只 suppress，不产生额外副作用 |
| 12 | seek 夹取 | `currentTime + 5 > duration` 时落在 `duration` |
| 13 | 纯直播（`duration === Infinity`，无 seekable） | 不 seek，不抛错 |
| 14 | 守卫判定（纯函数） | 输入框 / ctrl 组合 / 开关关 / 无 video → 均判定放行 |

用例 4、9、10 是核心回归点：写死 1.0、回声回环、元素丢失崩溃三种真实缺陷各对应一条。

### 7.2 门禁

`bash scripts/check.sh` 必须 exit 0（含反偷懒守门 + `node --test` + 密钥扫描）。

### 7.3 真机冒烟（验收必做，不可用单测替代）

本地起一个静态页（含 `<video controls src=…>`），用 Chromium `--load-extension=extension` 加载：

1. 按住 → 超过 300ms：DOM 读 `playbackRate === 3`，浮层可见。
2. 松开：`playbackRate` 回到按住前的值。
3. 先把倍速设为 1.5x，重复步骤 1–2：还原为 1.5。
4. 短按 →：`currentTime` 增加 5，倍速不变。
5. 播放中切标签再切回（不松键模拟）：不残留 3x。
6. 打开 `https://www.bilibili.com/video/...`：内容脚本未注入（`chrome://extensions` 该页无 content script，或页面内无浮层节点）。

## 8. 验收标准（逐条可机械判定）

1. `node --test` 输出 `# fail 0`，且用例数 ≥ 14。
2. `bash scripts/check.sh` exit 0。
3. `extension/manifest.json` 含 `"exclude_matches": ["*://*.bilibili.com/*"]`，`permissions` 仅 `["storage"]`，无 `"background"` 键。
4. `grep -r "defaultPlaybackRate" extension/src` 零命中。
5. `grep -rnE "playbackRate\s*=\s*1(\.0)?\s*$" extension/src` 零命中（禁止写死 1.0 还原）。
6. 冒烟步骤 1–6 逐步通过，第 1 步以 DOM 读回的 `playbackRate` 为证据。
7. 冒烟步骤 4：短按 → 后 `currentTime` 增加 5 秒。接管后站点原生 seek 不再执行，此处判定的是**最终播放行为**（前进 5 秒），不区分由扩展还是站点实现。

## 9. 已知限制

- 少数站点（如抖音 WebCodecs 播放器）不响应 `video.playbackRate`，本设计不处理跨进程解码器倍速。
- 扩展无法在 `chrome://`、Web Store、PDF 内建查看器生效。
- 站点若在 `keydown` 前用 `pointerdown` 等其它通道改变 rate，会与 holding 目标冲突，以 `ratechange` 重设为最终态。
