#!/usr/bin/env node
/**
 * 在真实站点上验证扩展的 DOM 逻辑（不依赖浏览器扩展加载机制）。
 *
 * 为什么不用扩展注入：headless 浏览器里加载扩展不稳定，且内容脚本跑在隔离世界，
 * 页面里的原型覆写对它不可见——任何靠改页面对象来模拟站点行为的 fixture 都会
 * 变成假测试。这里直接把扩展的两个源文件用 CDP Runtime.evaluate 注入主世界
 * （X 的 CSP 禁止内联 <script>，但 Runtime.evaluate 不受限），验证的是同一份代码。
 *
 * 依赖：代理可访问目标站点；X 的 403 需要桌面 UA。
 *   node scripts/live-site-test.mjs https://x.com/<user>/status/<id>
 *   PROXY=http://127.0.0.1:7897 node scripts/live-site-test.mjs <url>
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/dev/code/workspaces/proj-4/node_modules/playwright-core');

const CHROME = '/home/dev/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
const EXT = new URL('../extension/src/', import.meta.url).pathname;
const URL_TO_TEST = process.argv[2];
const PROXY = process.env.PROXY || 'http://127.0.0.1:7897';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0.0.0';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function main() {
  if (!URL_TO_TEST) {
    console.error('用法: node scripts/live-site-test.mjs <url>');
    process.exit(2);
  }

  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', `--proxy-server=${PROXY}`, '--autoplay-policy=no-user-gesture-required'],
  });
  const ctx = await browser.newContext({ userAgent: UA });
  const page = await ctx.newPage();

  // content.js 的 bootstrap 依赖 chrome.storage；扩展环境外给它一个最小实现。
  await page.addInitScript(() => {
    window.chrome = window.chrome || {};
    window.chrome.runtime = { id: 'live-site-test' };
    window.chrome.storage = {
      sync: { get: (defaults, cb) => cb(defaults), set: () => {} },
      onChanged: { addListener: () => {} },
    };
  });

  await page.goto(URL_TO_TEST, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(9000);
  console.log('url:', page.url());

  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Runtime.evaluate', { expression: await readFile(`${EXT}hold-speed.js`, 'utf8') });
  await cdp.send('Runtime.evaluate', { expression: await readFile(`${EXT}content.js`, 'utf8') });
  await sleep(800);
  check('扩展代码已注入', await page.evaluate(() => typeof window.HoldSpeed !== 'undefined'));

  const info = await page.evaluate(() => {
    const v = document.querySelector('video');
    if (!v) return null;
    const r = v.getBoundingClientRect();
    const cs = getComputedStyle(v);
    return {
      readyState: v.readyState,
      duration: v.duration,
      paused: v.paused,
      rate: v.playbackRate,
      w: Math.round(r.width),
      h: Math.round(r.height),
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      src: (v.currentSrc || v.src || '').slice(0, 40),
    };
  });
  if (!info) {
    check('页面存在 video 元素', false, 'no video');
    await browser.close();
    process.exit(1);
  }
  console.log('video:', JSON.stringify(info));
  check('video 尺寸足够被接管', info.w >= 160 && info.h >= 90, `${info.w}x${info.h}`);

  // 让站点真正装载媒体（X 需要用户手势）
  await page.evaluate(() => {
    const v = document.querySelector('video');
    v.muted = true;
    const p = v.play();
    if (p && p.catch) p.catch(() => {});
  });
  await sleep(3500);

  // 按住 → 键
  const before = await page.evaluate(() => document.querySelector('video').playbackRate);
  await page.keyboard.down('ArrowRight');
  await sleep(600);
  const during = await page.evaluate(() => {
    const v = document.querySelector('video');
    const host = document.querySelector('[data-hold-speed-overlay]');
    const label = host && host.shadowRoot ? host.shadowRoot.querySelector('.hs') : null;
    return { rate: v.playbackRate, overlay: label ? label.textContent : null };
  });
  await page.keyboard.up('ArrowRight');
  await sleep(250);
  const after = await page.evaluate(() => document.querySelector('video').playbackRate);

  check('按住 → 进入 3x', during.rate === 3, `rate=${during.rate}`);
  check('浮层显示 3x 文案', during.overlay === '3× 倍速播放中', `overlay=${during.overlay}`);
  check('松开还原', after === before, `before=${before} after=${after}`);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nLIVE ${failed.length === 0 ? 'OK' : 'FAILED'} ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('LIVE ERROR', e.message);
  process.exit(1);
});
