<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Hold to Speed：按住右方向键让网页视频 3 倍速播放，松开立即还原，短按快进 5 秒">
</p>

<p align="center">
  <b>像 B 站一样长按 <code>→</code> 三倍速，但在其他网站上也能用。</b><br>
  YouTube、X，以及任何用 <code>&lt;video&gt;</code> 播放的网页。
</p>

<p align="center">
  <img src="./assets/readme/behavior.svg" width="100%" alt="时序图：长按超过 300ms 倍速从 1.5× 升到 3×，松开回到 1.5×；短按不足 300ms 前进 5 秒，倍速不变">
</p>

## 安装

1. 下载本仓库（`git clone` 或 **Code → Download ZIP** 后解压）
2. 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`），打开右上角 **开发者模式**
3. 点 **加载已解压的扩展程序**，选择仓库里的 `extension/` 目录

装好后点工具栏图标，可以随时总开关。

## 用法

| 操作 | 效果 |
|---|---|
| 按住 `→` 超过 300ms | 3 倍速播放，页面顶部显示「3× 倍速播放中」 |
| 松开 `→` | 回到按住前的倍速（原来 1.5× 就还是 1.5×） |
| 短按 `→` | 前进 5 秒，倍速不变 |
| 视频暂停时按住 | 按住期间播放，松开后恢复暂停 |

在输入框里打字、或按 `Shift`+`→` 时，扩展不会接管按键。

## 生效范围

所有网站都生效，**除了 `bilibili.com`**：B 站播放器自带长按 `→` 三倍速，两边同时接管会互相覆盖倍速。

<details>
<summary><b>已知限制</b></summary>

- `chrome://` 页面、Chrome 应用商店和浏览器内置 PDF 查看器里不生效。
- 少数使用 WebCodecs 播放器的站点（如抖音 Web）不响应 `playbackRate`，在这类站点上不会加速。
- 离视频结尾不足 5 秒时，短按只会前进到结尾。
- 直播流没有可拖动的进度，短按只显示提示，不跳转。
- 如果浏览器丢了松开事件（切标签页、弹窗抢焦点），倍速会停在 3×；**再按一次 `→` 就会恢复**，不用刷新页面。
- 按住期间如果网站换了视频元素（单页应用切换剧集），加速只作用于按下那一刻的视频。

</details>

---

参与开发、运行测试见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 许可

[MIT](LICENSE) © BalderSKY
