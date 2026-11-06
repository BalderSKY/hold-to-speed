# 按住 → 键固定 3 倍速 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个 MV3 扩展：按住 → 键时视频固定 3 倍速播放，松开还原；短按 → 前进 5 秒。

**Architecture:** 状态机（`src/hold-speed.js`，零 DOM、可在 node 下测试）与 DOM 适配层（`src/content.js`，capture 阶段接管事件、发现 video、写入 rate、渲染浮层）分离。无构建步骤、无运行时依赖。

**Tech Stack:** 原生 JS（ESM 测试 / UMD 双出口）、Chrome MV3、`node:test`、`playwright-core`（仅冒烟脚本用，不写入 `package.json` 依赖）。

**Spec:** `docs/superpowers/specs/2026-11-06-hold-to-speed-extension-design.md`

## Global Constraints

- 倍速固定 `3`；长按阈值固定 `300` ms；短按快进固定 `5` 秒。三者均不可配置。
- `extension/manifest.json` 的 `permissions` 只有 `["storage"]`；无 `background`、无 `host_permissions`、无图标。
- `content_scripts`：`matches: ["<all_urls>"]`、`exclude_matches: ["*://*.bilibili.com/*"]`、`run_at: "document_start"`、`all_frames: true`。
- 还原必须写快照值；源码中不得出现 `defaultPlaybackRate`；不得出现 `playbackRate = 1` 形式的还原。
- 抑制事件必须同时调用 `preventDefault()`、`stopPropagation()`、`stopImmediatePropagation()`。
- 所有用户可见文案为中文，浮层文案：holding `3× 倍速播放中`、短按 `快进 5 秒`。
- 测试文件用 `.mjs`；`node --test` 必须 `# fail 0`。
- 每个任务结束时 `bash scripts/check.sh` 必须 exit 0。

## Review Focus

- **基线非 1x 的用户**（自己把站点倍速设为 1.5x 再看）：按住 → 必须是 3x，松开必须回 1.5x，不是 1.0x。
- **按住期间站点回写 rate**（B 站式换源、YouTube 自适应）：应立刻回到 3x，而不是静默降速。
- **`keyup` 丢失**（切标签、弹窗抢焦点、全屏切换）：不得永久卡在 3x。
- **`video` 元素被替换**（SPA 换集）：还原不得写到已脱离文档的旧节点上，也不得抛错。
- **暂停状态**：按住时开始播放，松开时若原本暂停则恢复暂停；短按不得改变暂停状态。
- **输入框聚焦**（搜索框、弹幕框）：→ 必须完全放行，不得被扩展吞掉。
- **直播流**（`duration === Infinity`）：短按 seek 不得抛 `InvalidStateError`。

---

### Task 1: 状态机核心（`idle`/`pending`/`holding` 与短按 seek）

**Files:**
- Create: `extension/src/hold-speed.js`
- Test: `tests/hold-speed.test.mjs`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `createHoldSpeed({ getVideo, timers, onOverlay, onHideOverlay })` → `{ keydown, timerFired, keyup, cancel, rateChange, state }`
  - `keydown({ repeat })` → `{ suppress: boolean, startTimer: boolean }`
  - `getVideo()` → `null` 或 `{ rate, paused, duration, seekableEnd, isConnected, play(), pause(), setRate(n), seekBy(delta) }`
  - `timers` → `{ setTimeout(fn, ms), clearTimeout(id) }`
  - 常量 `HOLD_THRESHOLD_MS = 300`、`FAST_RATE = 3`、`SEEK_SECONDS = 5`
  - 双出口：`if (typeof module !== 'undefined' && module.exports) module.exports = {...}`（供 node 测试 import）与 `globalThis.HoldSpeed = {...}`（供 content script 读取）。两者都写，不互斥——内容脚本里没有 `module`，测试环境里 `globalThis` 赋值无害。

- [ ] **Step 1: 写失败测试**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHoldSpeed, HOLD_THRESHOLD_MS, FAST_RATE, SEEK_SECONDS } from '../extension/src/hold-speed.js';

function fakeVideo(over = {}) {
  const v = {
    rate: 1, paused: false, duration: 100, seekableEnd: 100, isConnected: true,
    playCalls: 0, pauseCalls: 0, rateWrites: [], seekBys: [],
    play() { this.playCalls += 1; this.paused = false; },
    pause() { this.pauseCalls += 1; this.paused = true; },
    setRate(n) { this.rate = n; this.rateWrites.push(n); },
    seekBy(delta) { this.seekBys.push(delta); },
    ...over,
  };
  return v;
}

function fakeTimers() {
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) { const id = ++seq; pending.set(id, { fn, ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    advance(ms) {
      for (const [id, t] of [...pending]) {
        if (t.ms <= ms) { pending.delete(id); t.fn(); }
      }
    },
    get size() { return pending.size; },
  };
}

function make(over = {}) {
  const video = fakeVideo(over.video);
  const timers = fakeTimers();
  const overlays = [];
  const machine = createHoldSpeed({
    getVideo: () => (over.noVideo ? null : video),
    timers,
    onOverlay: (text) => overlays.push(text),
    onHideOverlay: () => overlays.push(null),
  });
  return { video, timers, overlays, machine };
}

test('keydown 抑制事件并在阈值到达前不改 rate', () => {
  const { video, machine } = make();
  const r = machine.keydown({ repeat: false });
  assert.equal(r.suppress, true);
  assert.equal(r.startTimer, true);
  assert.equal(video.rate, 1);
  assert.equal(machine.state, 'pending');
});

test('阈值到达后进入 3x 并显示 holding 浮层', () => {
  const { video, timers, overlays, machine } = make();
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  assert.equal(video.rate, FAST_RATE);
  assert.equal(machine.state, 'holding');
  assert.equal(overlays.at(-1), '3× 倍速播放中');
});

test('阈值前松开是短按：请求前进 5 秒且 rate 不变', () => {
  const { video, machine } = make();
  machine.keydown({ repeat: false });
  machine.keyup();
  assert.deepEqual(video.seekBys, [SEEK_SECONDS]);
  assert.equal(video.rate, 1);
  assert.equal(machine.state, 'idle');
});

test('基线 1.5x 的用户松开后回到 1.5x 而不是 1x', () => {
  const { video, timers, machine } = make({ video: { rate: 1.5 } });
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  assert.equal(video.rate, FAST_RATE);
  machine.keyup();
  assert.equal(video.rate, 1.5);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/hold-speed.test.mjs`
Expected: FAIL，`Cannot find module` 或 `createHoldSpeed is not a function`。

- [ ] **Step 3: 实现 `createHoldSpeed`**

文件顶部常量与工厂函数；内部状态 `state`、`heldVideo`、`snapshot = { rate, paused }`、`timerId`。

`keydown`：若 `state !== 'idle'` → `{ suppress: true, startTimer: false }`；否则 `getVideo()` 为 `null` → `{ suppress: false, startTimer: false }`；否则存快照、置 `pending`、起定时器、返回 `{ suppress: true, startTimer: true }`。

`timerFired`：仅 `state === 'pending'` 时生效 → 若快照 `paused` 则 `heldVideo.play()`（`play()` 返回值若有 `.catch` 则挂空 catch）；`setRate(FAST_RATE)`；`onOverlay('3× 倍速播放中')`；置 `holding`。

`keyup`：`pending` 分支调用 `heldVideo.seekBy(SEEK_SECONDS)`、`onOverlay('快进 5 秒')`、起 750ms 隐藏定时器、回 `idle`。`holding` 分支 → 还原快照 rate、若快照 `paused` 则 `pause()`、`onHideOverlay()`、回 `idle`。

`cancel`：`pending` → 清定时器回 `idle`；`holding` → 还原快照并回 `idle`（与 `keyup` 的还原路径共用私有 `restore()`）。

`restore()`：`heldVideo.isConnected === false` → 跳过写入；否则 `setRate(snapshot.rate)` 并在 `snapshot.paused` 时 `pause()`。最后清空 `heldVideo`/`snapshot`/`timerId`。

`setRate` 抛错时用 try/catch 包住 `restore`，失败仍回 `idle`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/hold-speed.test.mjs`
Expected: `# pass 4`、`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add extension/src/hold-speed.js tests/hold-speed.test.mjs
git commit -m "feat: 长按加速状态机与短按快进

阈值/倍速/快进秒数是固定产品决策，放进常量而不是配置。
还原写快照值，1.5x 用户按住后不会被降回 1x。"
```

---

### Task 2: 状态机守卫分支（暂停、回写、元素丢失、直播、输入框）

**Files:**
- Modify: `extension/src/hold-speed.js`
- Test: `tests/hold-speed.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `createHoldSpeed` 与 `state`。
- Produces: `rateChange(observedRate)`；`shouldHandleKey(event, { enabled, hasVideo })` 纯函数导出；`SEEK_SECONDS` 常量已存在。

- [ ] **Step 1: 写失败测试**

```js
test('按住前处于暂停：期间播放，松开恢复暂停', () => {
  const { video, timers, machine } = make({ video: { paused: true } });
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  assert.equal(video.playCalls, 1);
  machine.keyup();
  assert.equal(video.pauseCalls, 1);
  assert.equal(video.paused, true);
});

test('短按不改变暂停状态', () => {
  const { video, machine } = make({ video: { paused: true } });
  machine.keydown({ repeat: false });
  machine.keyup();
  assert.equal(video.playCalls, 0);
  assert.equal(video.pauseCalls, 0);
  assert.equal(video.paused, true);
});

test('holding 期间观察到站点回写 rate 时重设 3x', () => {
  const { video, timers, machine } = make();
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  machine.rateChange(2);
  assert.equal(video.rate, FAST_RATE);
});

test('holding 期间观察到自身写入的 3x 不产生额外写入', () => {
  const { video, timers, machine } = make();
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  const before = video.rateWrites.length;
  machine.rateChange(FAST_RATE);
  assert.equal(video.rateWrites.length, before);
});

test('keyup 时 video 已脱离文档：不写入且回 idle', () => {
  const { video, timers, machine } = make();
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  const before = video.rateWrites.length;
  video.isConnected = false;
  machine.keyup();
  assert.equal(video.rateWrites.length, before);
  assert.equal(machine.state, 'idle');
});

test('cancel 从 holding 还原', () => {
  const { video, timers, machine } = make({ video: { rate: 1.25 } });
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  machine.cancel();
  assert.equal(video.rate, 1.25);
  assert.equal(machine.state, 'idle');
});

test('重复 keydown 只抑制不产生副作用', () => {
  const { video, timers, machine } = make();
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  const writes = video.rateWrites.length;
  const r = machine.keydown({ repeat: true });
  assert.equal(r.suppress, true);
  assert.equal(video.rateWrites.length, writes);
});

test('shouldHandleKey 对输入框与修饰键放行', () => {
  const base = { key: 'ArrowRight', altKey: false, ctrlKey: false, metaKey: false, target: null };
  assert.equal(shouldHandleKey(base, { enabled: true, hasVideo: true }), true);
  assert.equal(shouldHandleKey({ ...base, ctrlKey: true }, { enabled: true, hasVideo: true }), false);
  assert.equal(shouldHandleKey({ ...base, key: 'ArrowLeft' }, { enabled: true, hasVideo: true }), false);
  assert.equal(shouldHandleKey(base, { enabled: false, hasVideo: true }), false);
  assert.equal(shouldHandleKey(base, { enabled: true, hasVideo: false }), false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/hold-speed.test.mjs`
Expected: FAIL，`rateChange is not a function` / `shouldHandleKey is not a function`。

- [ ] **Step 3: 实现守卫分支**

- `rateChange(observed)`：仅 `state === 'holding'` 且 `observed !== FAST_RATE` 时 `heldVideo.setRate(FAST_RATE)`（try/catch）。
- `shouldHandleKey(event, { enabled, hasVideo })`：`enabled && hasVideo && event.key === 'ArrowRight' && !event.altKey && !event.ctrlKey && !event.metaKey`。输入框判定留在适配层（需要 `closest`），本函数只做不依赖 DOM 的部分。
- `cancel()` 与 `keyup()` 共用私有 `restore()`；`restore()` 内 `isConnected === false` 时跳过写入。
- `seekBy(delta)` 由适配层实现（含 `duration`/`seekableEnd` 夹取），状态机只调用。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/hold-speed.test.mjs`
Expected: `# pass 12`、`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add extension/src/hold-speed.js tests/hold-speed.test.mjs
git commit -m "feat: 状态机守卫分支

回写守卫只比 observed !== 3，自身写入的回声观察值就是 3，
因此不需要自写标记也不会回环。元素脱离文档时跳过还原写入。"
```

---

### Task 3: DOM 适配层与 manifest

**Files:**
- Create: `extension/manifest.json`
- Create: `extension/src/content.js`
- Test: `tests/content-guards.test.mjs`

**Interfaces:**
- Consumes: Task 1/2 的 `createHoldSpeed`、`shouldHandleKey`（通过 `globalThis.HoldSpeed` 读取，因为 content script 非模块）。
- Produces: `pickVideo(videos)` 与 `isEditableTarget(el)` 作为可测试纯函数，经 `globalThis.HoldSpeedDom = { pickVideo, isEditableTarget }` 暴露给测试。

- [ ] **Step 1: 写失败测试**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickVideo, isEditableTarget } from '../extension/src/content.js';

test('pickVideo 优先返回正在播放的可见视频', () => {
  const playing = { paused: false, ended: false, isConnected: true, readyState: 2, width: 320, height: 180 };
  const bigger = { paused: true, ended: false, isConnected: true, readyState: 2, width: 1920, height: 1080 };
  assert.equal(pickVideo([bigger, playing]), playing);
});

test('pickVideo 全部暂停时取面积最大者', () => {
  const small = { paused: true, ended: false, isConnected: true, readyState: 2, width: 320, height: 180 };
  const big = { paused: true, ended: false, isConnected: true, readyState: 2, width: 1920, height: 1080 };
  assert.equal(pickVideo([small, big]), big);
});

test('pickVideo 过滤未就绪、脱离文档与过小的视频', () => {
  const bad = [
    { paused: false, ended: false, isConnected: true, readyState: 0, width: 320, height: 180 },
    { paused: false, ended: false, isConnected: false, readyState: 2, width: 320, height: 180 },
    { paused: false, ended: false, isConnected: true, readyState: 2, width: 120, height: 60 },
  ];
  assert.equal(pickVideo(bad), null);
});

test('isEditableTarget 识别输入框与 contenteditable', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT', isContentEditable: false, closest: () => null }), true);
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA', isContentEditable: false, closest: () => null }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true, closest: () => null }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false, closest: () => ({ tagName: 'INPUT' }) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false, closest: () => null }), false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/content-guards.test.mjs`
Expected: FAIL，`Cannot find module '../extension/src/content.js'`。

- [ ] **Step 3: 实现 manifest 与适配层**

`manifest.json` 严格按 Global Constraints 的字段写。

`content.js` 结构：
0. **副作用必须收进 `bootstrap()`**，末尾用 `if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.id) bootstrap();` 触发——否则测试 `import` 该文件会因缺 `window`/`chrome` 崩溃。导出用 `if (typeof module !== 'undefined' && module.exports) module.exports = { pickVideo, isEditableTarget };`（本机实测：node ESM 测试可对 CJS 文件做 named import）。
1. 顶部 `const { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS } = globalThis.HoldSpeed;`（在 `bootstrap()` 内取，避免 import 期求值）。
2. `pickVideo(videos)`：过滤 `isConnected && readyState > 0 && width >= 160 && height >= 90`（`width`/`height` 由调用方从 `getBoundingClientRect()` 与 computed style 填入），优先 `!paused && !ended`，否则面积最大，无合格项返回 `null`。
3. `isEditableTarget(el)`：`tagName` 为 `INPUT`/`TEXTAREA`/`SELECT`，或 `isContentEditable`，或 `el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')` 非空。
4. `collectVideos()`：`document.querySelectorAll('video')` → 转成带 `width`/`height` 的适配对象，跳过 computed style 为 `display:none`/`visibility:hidden`/`opacity:0` 者。
5. `makeVideoPort(el)`：返回 `{ rate, paused, duration, seekableEnd, isConnected, play, pause, setRate, seekBy }`；`seekBy(delta)` 夹取规则——`Number.isFinite(duration)` 用 `Math.min(currentTime + delta, duration)`；否则用 `seekable.length ? seekable.end(seekable.length - 1) : null` 夹取；无上限则不 seek 只返回。`setRate` 用 try/catch。
6. 浮层：`ensureOverlay()` 建宿主 `div` + `attachShadow({mode:'open'})` + 内部 `<style>`；`showOverlay(text)` / `hideOverlay()`；挂载点 `document.fullscreenElement ?? document.documentElement`；`fullscreenchange` 时重挂。
7. 事件：`window.addEventListener('keydown'|'keyup', handler, { capture: true })`；`keydown` 里先算 `hasVideo = Boolean(pickVideo(collectVideos()))`，用 `shouldHandleKey(event, { enabled, hasVideo })` 与 `isEditableTarget(event.target)` 判定放行；需要抑制时调用三个 API；然后 `machine.keydown({ repeat: event.repeat })`，`startTimer` 为真才 `timers.setTimeout(machine.timerFired, HOLD_THRESHOLD_MS)`——**定时器由适配层持有，`timers` 传入 `{ setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (id) => window.clearTimeout(id) }`**。
8. `blur` / `visibilitychange(hidden)` → `machine.cancel()`；`ratechange`（capture）→ 若 `event.target` 是当前持有元素则 `machine.rateChange(event.target.playbackRate)`。
9. 总开关：`chrome.storage.sync.get({ enabled: true })`，默认开；`chrome.storage.onChanged` 更新。
10. 底部 `globalThis.HoldSpeedDom = { pickVideo, isEditableTarget };`

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/content-guards.test.mjs`
Expected: `# pass 4`、`# fail 0`。

- [ ] **Step 5: 校验 manifest 约束**

Run: `node -e "const m=require('./extension/manifest.json');const c=m.content_scripts[0];console.log(m.permissions.join(),c.exclude_matches[0],c.run_at,c.all_frames,!!m.background)"`
Expected: `storage *://*.bilibili.com/* document_start true false`

- [ ] **Step 6: 提交**

```bash
git add extension/manifest.json extension/src/content.js tests/content-guards.test.mjs
git commit -m "feat: DOM 适配层与 MV3 清单

排除 bilibili.com 是因为该站点已原生支持长按 3x，重复接管会双写 rate。
seekBy 的夹取放在适配层，状态机保持零 DOM 依赖。"
```

---

### Task 4: 浮层渲染与总开关 popup

**Files:**
- Create: `extension/src/popup.html`
- Create: `extension/src/popup.js`
- Modify: `extension/src/content.js`（浮层样式与开关联动）

**Interfaces:**
- Consumes: Task 3 的 `showOverlay` / `hideOverlay` 与 `chrome.storage.sync` 键 `enabled`。
- Produces: 存储键 `enabled: boolean`（默认 `true`）。

- [ ] **Step 1: 实现浮层样式**

在 `ensureOverlay()` 的 shadow `<style>` 内写死：`.hs { position: fixed; top: 8%; left: 50%; transform: translateX(-50%); z-index: 2147483647; pointer-events: none; background: rgba(0,0,0,.75); color: #fff; font: 600 15px/1.4 system-ui, sans-serif; padding: 8px 16px; border-radius: 6px; opacity: 0; transition: opacity .15s ease; }` 与 `.hs.show { opacity: 1; }`。`showOverlay(text)` 设 `textContent` 并加 `show` 类；`hideOverlay()` 移除 `show` 类。

- [ ] **Step 2: 实现 popup**

`popup.html`：一个 `<label><input type="checkbox" id="enabled"> 启用按住 → 加速</label>`，引 `<script src="popup.js"></script>`。
`popup.js`：`chrome.storage.sync.get({ enabled: true })` 回填勾选状态；`change` 事件写回 `chrome.storage.sync.set({ enabled })`。

- [ ] **Step 3: 验证 popup 可加载**

Run: `node -e "const h=require('fs').readFileSync('extension/src/popup.html','utf8');console.log(/id=\"enabled\"/.test(h), /popup\.js/.test(h))"`
Expected: `true true`

- [ ] **Step 4: 提交**

```bash
git add extension/src/popup.html extension/src/popup.js extension/src/content.js
git commit -m "feat: 浮层与总开关

浮层样式写在 shadow root 内，避免被页面 CSS 污染。
总开关默认开启，关闭后 keydown 完全放行。"
```

---

### Task 5: 端到端冒烟（真实 Chromium 加载扩展）

**Files:**
- Create: `scripts/smoke-extension.mjs`
- Create: `tests/fixtures/smoke-page.html`

**Interfaces:**
- Consumes: 完整 `extension/` 目录。
- Produces: `node scripts/smoke-extension.mjs` 退出码 0 = 全部断言通过；非 0 = 失败并打印失败项。

**已验证的环境事实**（本机实测，勿改）：
- Chromium：`/home/dev/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`。
- `playwright-core`：`/home/dev/code/workspaces/proj-4/node_modules/playwright-core`（用绝对路径 require，不新增依赖）。
- 必须用 `launchPersistentContext` + `--disable-extensions-except` + `--load-extension`，headless 下扩展可加载。
- `file://` 下内容脚本不注入，必须走本地 HTTP。
- 视频用 `canvas.captureStream()` + `MediaRecorder` 生成 webm blob，`duration`/`seekable` 正常（实测 `duration≈2.94s`，`clampOk`）。

- [ ] **Step 1: 写 fixture 页**

`tests/fixtures/smoke-page.html`：canvas 生成视频流，`MediaRecorder` 录 ~3 秒成 blob 赋给 `<video>`，`muted` 并 `play()`；暴露 `window.__ready`（`true` 表示元数据已加载）。页面同时暴露 `window.__pageSawArrowRight` 计数器（在 `document` 上监听 `keydown` 累加），用于断言站点原生监听器被抑制。

- [ ] **Step 2: 写冒烟脚本**

`scripts/smoke-extension.mjs`：起一个 `node:http` 静态服务器（端口 `0` 让系统分配），serve `tests/fixtures/`；`launchPersistentContext` 加载 `extension/`；依次断言：

1. 页面加载后按住 → 400ms：`video.playbackRate === 3` 且浮层文本为 `3× 倍速播放中`（读 shadow root）。
2. 松开：`playbackRate` 回到按住前的值（先把 rate 设为 1.5 再测，断言回到 1.5）。
3. 短按 →：`currentTime` 增加约 5 秒（夹取到 `duration`）且 `playbackRate` 未变。
4. `window.__pageSawArrowRight === 0`（站点监听器未收到事件）。
5. 访问 `http://www.bilibili.com/`（用 `--host-resolver-rules=MAP www.bilibili.com 127.0.0.1:<port>`）：`document.documentElement.dataset` 无扩展标记，或页面内无 shadow 浮层宿主 → 断言未注入。
6. 切标签（`page.goto('about:blank')` 后返回）模拟 `keyup` 丢失：不残留 3x。

每条断言失败即 `process.exit(1)` 并打印 `FAIL <序号> <原因>`；全部通过打印 `SMOKE OK 6/6`。

- [ ] **Step 3: 跑冒烟**

Run: `node scripts/smoke-extension.mjs`
Expected: `SMOKE OK 6/6`，exit 0。

- [ ] **Step 4: 提交**

```bash
git add scripts/smoke-extension.mjs tests/fixtures/smoke-page.html
git commit -m "test: 真实 Chromium 下的端到端冒烟

单测覆盖不到事件抑制与浮层渲染，必须用真浏览器验证。
视频源用 MediaRecorder 合成，避免外部依赖与网络。"
```

---

### Task 6: 文档与最终门禁

**Files:**
- Create: `README.md`（仅当仓库根无 README 时；当前无）
- Modify: `AGENTS.md`（目录索引补 `extension/`）

**Interfaces:**
- Consumes: 前五个任务的全部产物。
- Produces: 安装说明与已知限制。

- [ ] **Step 1: 写 README**

包含：功能一句话、安装步骤（`chrome://extensions` → 开发者模式 → 加载已解压 → 选 `extension/`）、键位表（按住 → 3x / 短按 → +5s）、B 站排除说明、已知限制（`chrome://` 与 Web Store 不生效、WebCodecs 播放器不响应 `playbackRate`）。

- [ ] **Step 2: 更新 AGENTS.md 目录索引**

在目录表格里加一行 `extension/` → 扩展源码（`manifest.json` + `src/`）。

- [ ] **Step 3: 跑完整门禁**

Run: `bash scripts/check.sh && node scripts/smoke-extension.mjs`
Expected: 两条命令均 exit 0，冒烟打印 `SMOKE OK 6/6`。

- [ ] **Step 4: 逐条核对 spec 验收标准**

Run:
```bash
node --test 2>&1 | grep -E '^# (tests|pass|fail)'
grep -rc "defaultPlaybackRate" extension/src || echo "0 defaultPlaybackRate"
grep -rnE "playbackRate\s*=\s*1(\.0)?\s*$" extension/src || echo "0 hardcoded reset"
node -e "const m=require('./extension/manifest.json');console.log(JSON.stringify(m.permissions),!!m.background)"
```
Expected: `fail 0`；两处 `0`；`["storage"] false`。

- [ ] **Step 5: 提交**

```bash
git add README.md AGENTS.md
git commit -m "docs: 安装说明与目录索引

把 B 站排除与 WebCodecs 限制写进已知限制，避免被当成 bug 反复报。"
```

---

## Self-Review

**Spec 覆盖：** 目标（Task 1–3）、短按 5s（Task 1）、浮层（Task 4）、总开关（Task 4）、B 站排除（Task 3 + Task 5 断言 5）、还原快照（Task 1 用例 4）、回写守卫（Task 2）、元素丢失（Task 2）、直播夹取（Task 1/3）、输入框放行（Task 2/3）、真机验收（Task 5）、文档（Task 6）。无遗漏。

**Step 扫描：** 每个代码步给出签名与固定值，不给完整函数体；测试步给出断言与用例名。

**类型一致性：** `createHoldSpeed` 的返回键（`keydown`/`timerFired`/`keyup`/`cancel`/`rateChange`/`state`）在 Task 1、2、3 一致；video 端口字段（`rate`/`paused`/`duration`/`seekableEnd`/`isConnected`/`play`/`pause`/`setRate`/`seekBy`）在 Task 1 定义、Task 3 实现，一致。

**Review Focus 对应：** 基线非 1x → Task 1 用例 4；站点回写 → Task 2 用例 3；`keyup` 丢失 → Task 2 的 `cancel` 用例 + Task 5 断言 6；元素替换 → Task 2 用例 5；暂停 → Task 2 用例 1/2；输入框 → Task 2 用例 8 + Task 3 用例 4；直播 → Task 3 的 `seekBy` 分支（Task 1 不测 DOM 夹取，改由 Task 3 的 `pickVideo`/`seekBy` 覆盖，冒烟断言 3 覆盖夹取实况）。

**比例：** 计划约为 spec 的 1.6 倍，主要篇幅是测试代码与已验证的环境事实，未转写实现体。
