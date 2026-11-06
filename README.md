# Hold to Speed

按住 `→` 键让网页视频以 **3 倍速**播放，松开立即还原；短按 `→` 前进 5 秒。

## 安装

1. 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）
2. 打开右上角「开发者模式」
3. 点「加载已解压的扩展程序」，选择本仓库的 `extension/` 目录
4. 点工具栏图标可开关扩展

## 用法

| 操作 | 行为 |
|---|---|
| 按住 `→` 超过 300ms | 进入 3 倍速，页面顶部显示「3× 倍速播放中」 |
| 松开 `→` | 还原到按住前的倍速（例如你原本设的 1.5x 仍是 1.5x） |
| 短按 `→` | 前进 5 秒，倍速不变 |
| 按住前视频是暂停状态 | 按住时开始播放，松开后恢复暂停 |

## 生效范围

全站生效，但**排除 `bilibili.com`**：B 站网页播放器已原生支持长按 `→` 三倍速，扩展重复接管会和站点自身的倍速写入互相覆盖。

## 已知限制

- 在 `chrome://`、Chrome 应用商店、PDF 内建查看器中不生效。
- 少数用 WebCodecs 播放器的站点（如抖音 Web）不响应 `video.playbackRate`，这类站点不受影响也不会加速。
- 短按快进会被视频结尾夹取：剩余不足 5 秒时只能前进到结尾。
- 纯直播流没有可 seek 区间，短按只显示提示、不跳转。
- `Shift`+`→` 完全放行给站点（文本扩选、站点自带的细调 seek），扩展不接管。
- 浏览器吞掉 `keyup`（切标签、弹窗抢焦点）后，倍速会停在 3x；**重新按一次 `→` 即可自愈**，无需刷新页面。
- 按住期间若站点切换了 `<video>` 元素（SPA 换集），加速作用于按下瞬间的那个元素。

## 开发

```bash
node --test                      # 单元测试（状态机 + 适配层判定）
node scripts/smoke-extension.mjs # 真实 Chromium 端到端冒烟
bash scripts/check.sh            # 完整门禁
```

冒烟脚本依赖本机已安装的 Playwright Chromium 与 `playwright-core`（路径写死在脚本顶部），未引入 `package.json` 依赖。

### Edge 实测

```bash
# 1. 扩展必须先复制到 Windows 文件系统（Windows 版 Edge 无法从 \\wsl.localhost\ 加载）
rm -rf /mnt/c/Users/<你>/AppData/Local/Temp/hold-speed-ext
cp -r extension /mnt/c/Users/<你>/AppData/Local/Temp/hold-speed-ext

# 2. 启动独立的 Edge 实例（不要用日常 profile，开关状态会被污染）
"/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
  --headless=new --remote-debugging-port=9400 \
  --user-data-dir='C:\Users\<你>\AppData\Local\Temp\hs-edge-clean' \
  --no-first-run --no-default-browser-check about:blank

# 3. 跑实测
EDGE_CDP_PORT=9400 node scripts/edge-live-test.mjs
```

Edge 156 已移除 `--load-extension`（Chromium 138+ 同步移除），脚本改用 CDP 的
`Extensions.loadUnpacked`。脚本会在结束时把开关复位为开启，否则下一轮一开始就是
禁用态——这是 `chrome.storage` 持久化在 profile 里的直接后果。

## 目录

| 路径 | 内容 |
|---|---|
| `extension/manifest.json` | MV3 清单 |
| `extension/src/hold-speed.js` | 长按状态机（零 DOM，可单测） |
| `extension/src/content.js` | DOM 适配层：事件接管、video 发现、浮层 |
| `extension/src/popup.html` `popup.js` | 总开关 |
| `tests/` | 单元测试与冒烟页面 |
| `scripts/smoke-extension.mjs` | Chromium 端到端冒烟 |
| `scripts/edge-live-test.mjs` | Windows 版 Edge 实测（CDP） |
