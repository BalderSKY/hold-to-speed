#!/usr/bin/env node
/**
 * 端到端冒烟：真实 Chromium 加载扩展，验证事件接管、倍速写入与浮层。
 * 视频源用 canvas.captureStream + MediaRecorder 合成，不依赖外部网络与 ffmpeg。
 */
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/dev/code/workspaces/proj-4/node_modules/playwright-core');

const CHROME = '/home/dev/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
const ROOT = resolve(import.meta.dirname, '..');
const EXT = join(ROOT, 'extension');
const FIXTURES = join(ROOT, 'tests/fixtures');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript' };

function startServer() {
  const server = createServer(async (req, res) => {
    const path = req.url === '/' ? '/smoke-page.html' : req.url.split('?')[0];
    try {
      const body = await readFile(join(FIXTURES, path));
      res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => resolvePromise({ server, port: server.address().port }));
  });
}

const results = [];
function check(index, name, ok, detail = '') {
  results.push({ index, name, ok, detail });
  if (!ok) {
    console.log(`FAIL ${index} ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function main() {
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  // 每轮用全新 profile：扩展的开关状态存在 storage 里，复用 profile 会让上一轮
  // 关掉的开关让本轮直接不接管，表现为不可重复的假失败。
  const profile = await mkdtemp(join(tmpdir(), 'hold-speed-smoke-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    headless: true,
    args: [
      '--no-sandbox',
      '--autoplay-policy=no-user-gesture-required',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      `--host-resolver-rules=MAP www.bilibili.com 127.0.0.1:${port}`,
    ],
  });

  try {
    const page = await ctx.newPage();
    await page.goto(`${base}/smoke-page.html`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
    await page.mouse.click(320, 200);

    const readState = () =>
      page.evaluate(() => {
        const v = document.getElementById('v');
        const host = document.querySelector('[data-hold-speed-overlay]');
        const label = host && host.shadowRoot ? host.shadowRoot.querySelector('.hs') : null;
        return {
          rate: v.playbackRate,
          currentTime: v.currentTime,
          duration: v.duration,
          overlay: label ? label.textContent : null,
          overlayShown: label ? label.classList.contains('show') : false,
          pageSaw: window.__pageSawArrowRight,
        };
      });

    // 1. 按住 400ms → 3x + holding 浮层
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    const holding = await readState();
    check(1, '按住 400ms 后进入 3x', holding.rate === 3, `rate=${holding.rate}`);
    check(1, '浮层显示 3x 文案', holding.overlay === '3× 倍速播放中' && holding.overlayShown, `overlay=${holding.overlay}`);

    // 2. 松开 → 回到按住前的 1.5x
    await page.keyboard.up('ArrowRight');
    await page.waitForTimeout(150);
    const released = await readState();
    check(2, '松开后回到基线 1.5x', released.rate === 1.5, `rate=${released.rate}`);

    // 3. 短按 → 前进 5 秒且倍速不变（先回到开头，避免夹取到结尾）
    await page.evaluate(() => {
      document.getElementById('v').currentTime = 0.5;
    });
    await page.waitForTimeout(120);
    const before = await readState();
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(60);
    await page.keyboard.up('ArrowRight');
    await page.waitForTimeout(200);
    const after = await readState();
    const advanced = after.currentTime - before.currentTime;
    check(3, '短按前进 5 秒', advanced > 4.4 && advanced <= 5.6, `advanced=${advanced.toFixed(2)}`);
    check(3, '短按不改变倍速', after.rate === 1.5, `rate=${after.rate}`);

    // 4. 站点原生监听器未收到事件
    check(4, '站点监听器被抑制', after.pageSaw === 0, `pageSaw=${after.pageSaw}`);

    // 5. bilibili.com 不注入。注意 bilibili.com 在 HSTS 预载表里，http:// 会被升级成
    // https://，无法用本地 HTTP 服务器模拟；改为在扩展侧校验清单声明 + 用 example.test
    // 验证注入路径本身正常。
    const manifest = await readFile(join(EXT, 'manifest.json'), 'utf8');
    const declared = JSON.parse(manifest).content_scripts[0].exclude_matches;
    check(5, '清单声明排除 bilibili.com', declared.includes('*://*.bilibili.com/*'), JSON.stringify(declared));
    const other = await ctx.newPage();
    await other.goto(`${base}/smoke-page.html`);
    await other.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
    await other.mouse.click(320, 200);
    await other.keyboard.down('ArrowRight');
    await other.waitForTimeout(400);
    const otherRate = await other.evaluate(() => document.getElementById('v').playbackRate);
    await other.keyboard.up('ArrowRight');
    const otherOverlay = await other.evaluate(() =>
      Boolean(document.querySelector('[data-hold-speed-overlay]')),
    );
    check(5, '非排除站点正常注入并生效', otherRate === 3 && otherOverlay === true, `rate=${otherRate} overlay=${otherOverlay}`);
    await other.close();

    // 6. popup 页面可加载且默认勾选。扩展没有 background，无法从 service worker 取 id；
    // 从 chrome://extensions 读，避免把随路径变化的 id 写死。
    const extPage = await ctx.newPage();
    await extPage.goto('chrome://extensions/');
    await extPage.waitForTimeout(1200);
    const extId = await extPage.evaluate(() => {
      const mgr = document.querySelector('extensions-manager');
      const list = mgr?.shadowRoot?.querySelector('extensions-item-list');
      const items = list?.shadowRoot ? [...list.shadowRoot.querySelectorAll('extensions-item')] : [];
      return items.length === 1 ? items[0].id : null;
    });
    await extPage.close();
    check(6, '能从 chrome://extensions 读到扩展 id', Boolean(extId), String(extId));

    const popup = await ctx.newPage();
    await popup.goto('chrome-extension://' + extId + '/src/popup.html');
    const popupState = await popup.evaluate(() => {
      const b = document.getElementById('enabled');
      return { exists: Boolean(b), checked: b ? b.checked : null, text: document.body.innerText };
    });
    check(6, 'popup 可加载且默认开启', popupState.exists && popupState.checked === true, JSON.stringify(popupState.checked));

    // 7. 关掉开关后 → 完全放行
    await popup.evaluate(() => {
      const b = document.getElementById('enabled');
      b.checked = false;
      b.dispatchEvent(new Event('change'));
    });
    await popup.waitForTimeout(300);
    await popup.close();
    await page.bringToFront();
    await page.evaluate(() => { window.__pageSawArrowRight = 0; });
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    const disabledRate = await page.evaluate(() => document.getElementById('v').playbackRate);
    const disabledSeen = await page.evaluate(() => window.__pageSawArrowRight);
    await page.keyboard.up('ArrowRight');
    check(7, '开关关闭后不接管', disabledRate === 1.5 && disabledSeen > 0, `rate=${disabledRate} pageSaw=${disabledSeen}`);

    // 8. 失焦（keyup 丢失）不残留 3x
    await page.bringToFront();
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(150);
    const afterBlur = await readState();
    check(6, '失焦后不残留 3x', afterBlur.rate === 1.5, `rate=${afterBlur.rate}`);
    await page.keyboard.up('ArrowRight');
  } finally {
    await ctx.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    console.log(`SMOKE FAILED ${failed.length}/${results.length}`);
    process.exit(1);
  }
  console.log(`SMOKE OK ${results.length}/${results.length}`);
}

main().catch((err) => {
  console.error('SMOKE ERROR', err.message);
  process.exit(1);
});
