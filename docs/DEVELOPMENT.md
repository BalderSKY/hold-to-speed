# 开发

## 目录

| 路径 | 内容 |
|---|---|
| `extension/manifest.json` | MV3 清单 |
| `extension/src/hold-speed.js` | 长按状态机（零 DOM，可单测） |
| `extension/src/content.js` | DOM 适配层：事件接管、video 发现（穿透 Shadow DOM）、浮层 |
| `extension/src/popup.html` `popup.js` | 总开关 |
| `tests/` | 单元测试与冒烟页面 |
| `scripts/smoke-extension.mjs` | Chromium 端到端冒烟 |
| `scripts/edge-live-test.mjs` | Windows 版 Edge 实测（CDP） |

## 测试

```bash
npm test                          # 状态机 + 适配层判定
bash scripts/check.sh             # 完整门禁
```

浏览器端到端脚本不在 `package.json` 里声明依赖，需要自行提供 `playwright-core` 和 Chromium：

```bash
npx playwright install chromium
export CHROME_PATH=/path/to/chrome            # Chromium/Chrome 可执行文件
export PLAYWRIGHT_CORE=/path/to/playwright-core  # 可选；默认按包名解析

node scripts/smoke-extension.mjs   # 合成视频源，真实加载扩展
node scripts/shadow-live-test.mjs  # Shadow DOM 内的播放器
node scripts/live-site-test.mjs <url>  # 真实站点（可用 PROXY=http://host:port）
```

## Edge 实测

```bash
# 1. 扩展必须先复制到 Windows 文件系统（Windows 版 Edge 无法从 \\wsl.localhost\ 加载）
cp -r extension /mnt/c/Users/<你>/AppData/Local/Temp/hold-speed-ext

# 2. 启动独立 Edge 实例（不要用日常 profile，开关状态会被污染）
"/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
  --headless=new --remote-debugging-port=9400 \
  --user-data-dir='C:\Users\<你>\AppData\Local\Temp\hs-edge-clean' \
  --no-first-run --no-default-browser-check about:blank

# 3. 跑实测
EDGE_CDP_PORT=9400 EDGE_EXT_PATH='C:\Users\<你>\AppData\Local\Temp\hold-speed-ext' \
  node scripts/edge-live-test.mjs
```

Edge 156 已移除 `--load-extension`（Chromium 138+ 同步移除），脚本改用 CDP 的 `Extensions.loadUnpacked`。脚本结束时会把开关复位为开启，否则下一轮一开始就是禁用态——`chrome.storage` 持久化在 profile 里。
