#!/usr/bin/env node
/**
 * Shadow DOM 场景实测：视频元素位于 open shadow root 内（X.com / YouTube 等
 * Web Component 播放器的结构）。验证扩展能发现它、能写入倍速、能收到 ratechange。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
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
    const path = req.url === '/' ? '/smoke-page-shadow.html' : req.url.split('?')[0];
    try {
      const body = await readFile(join(FIXTURES, path));
      res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function main() {
  const { server, port } = await startServer();
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const profile = await mkdtemp(join(tmpdir(), 'hold-speed-shadow-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    headless: true,
    args: [
      '--no-sandbox',
      '--autoplay-policy=no-user-gesture-required',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
    ],
  });

  try {
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/smoke-page-shadow.html`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });
    await page.mouse.click(320, 200);

    const state = () =>
      page.evaluate(() => {
        const v = window.__videoEl();
        const host = document.querySelector('[data-hold-speed-overlay]');
        const label = host && host.shadowRoot ? host.shadowRoot.querySelector('.hs') : null;
        return {
          rate: v.playbackRate,
          overlay: label ? label.textContent : null,
          shown: label ? label.classList.contains('show') : false,
          docVisible: document.querySelectorAll('video').length,
        };
      });

    const initial = await state();
    check('video 确实在 shadow root 内（document 查不到）', initial.docVisible === 0, `document.querySelectorAll(video)=${initial.docVisible}`);

    // 按住 → 400ms
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    const holding = await state();
    check('Shadow DOM 内 video 被接管为 3x', holding.rate === 3, `rate=${holding.rate}`);
    check('浮层显示 3x 文案', holding.overlay === '3× 倍速播放中' && holding.shown, `overlay=${holding.overlay}`);

    // 松开还原
    await page.keyboard.up('ArrowRight');
    await page.waitForTimeout(150);
    const released = await state();
    check('松开还原到基线', released.rate === 1.5, `rate=${released.rate}`);

    // 站点回写 rate 时扩展应纠正（验证 shadow 内 ratechange 能被收到）
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      window.__videoEl().playbackRate = 2;
    });
    await page.waitForTimeout(200);
    const corrected = await state();
    check('站点回写 rate 后被纠正回 3x（shadow 内 ratechange 可收到）', corrected.rate === 3, `rate=${corrected.rate}`);
    await page.keyboard.up('ArrowRight');
  } finally {
    await ctx.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSHADOW ${failed.length === 0 ? 'OK' : 'FAILED'} ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('SHADOW ERROR', e.message);
  process.exit(1);
});
