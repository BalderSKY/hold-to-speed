#!/usr/bin/env node
/**
 * Edge 实测：驱动 Windows 版 Microsoft Edge（非 Chromium），验证扩展行为。
 *
 * Edge 156 已移除 --load-extension（Chromium 138+ 同步移除），因此改用 CDP 的
 * Extensions.loadUnpacked 加载。扩展必须先复制到 Windows 文件系统：
 * Windows 版 Edge 无法从 \\wsl.localhost\ 的 UNC 路径加载扩展。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { requireEnv } from './browser-env.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const FIXTURES = join(ROOT, 'tests/fixtures');
const CDP_PORT = process.env.EDGE_CDP_PORT || '9337';
const EXT_PATH = requireEnv('EDGE_EXT_PATH', 'Windows 侧扩展目录，例如 C:\\Users\\<你>\\AppData\\Local\\Temp\\hold-speed-ext');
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
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

/** 最小 CDP 客户端：Node 24 自带 WebSocket，无需 ws 依赖。 */
function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const events = [];
  const listeners = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
      return;
    }
    if (msg.method) {
      events.push(msg);
      const fn = listeners.get(msg.method);
      if (fn) fn(msg.params);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const myId = ++id;
      pending.set(myId, { resolve, reject });
      const msg = { id: myId, method, params };
      if (sessionId) msg.sessionId = sessionId;
      ws.send(JSON.stringify(msg));
    });
  const on = (method, fn) => listeners.set(method, fn);
  const ready = new Promise((r) => { ws.onopen = r; });
  return { send, on, events, ready, close: () => ws.close() };
}

const results = [];
function check(index, name, ok, detail = '') {
  results.push({ index, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${index} ${name}${detail ? ' — ' + detail : ''}`);
}

async function newPage(cdp) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = {
    targetId,
    sessionId,
    send: (method, params = {}) => cdp.send(method, params, sessionId),
    on: cdp.on,
  };
  await s.send('Page.enable');
  await s.send('Runtime.enable');
  return s;
}

async function evaluate(s, expression) {
  const r = await s.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  }
  return r.result.value;
}

async function goto(s, url) {
  const loaded = new Promise((resolve) => {
    const handler = (params) => {
      if (params.frameId === s.mainFrameId) resolve();
    };
    s.on('Page.loadEventFired', handler);
    setTimeout(resolve, 8000);
  });
  await s.send('Page.navigate', { url });
  await loaded;
  const { frameTree } = await s.send('Page.getFrameTree');
  s.mainFrameId = frameTree.frame.id;
}

async function key(s, type, extra = {}) {
  await s.send('Input.dispatchKeyEvent', {
    type,
    key: 'ArrowRight',
    code: 'ArrowRight',
    windowsVirtualKeyCode: 39,
    nativeVirtualKeyCode: 39,
    ...extra,
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;

  const versionRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const version = await versionRes.json();
  const cdp = connect(version.webSocketDebuggerUrl);
  await cdp.ready;

  console.log(`Browser: ${version.Browser}`);
  check(0, '目标是 Microsoft Edge 而非 Chromium', /Edg\//.test(version.Browser), version.Browser);

  const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT_PATH });
  check(0, '扩展通过 Extensions.loadUnpacked 加载', Boolean(extId), extId);
  // 扩展刚加载时，已存在的标签页不会注入内容脚本；等它完成注册再开新页。
  await sleep(1500);

  try {
    const page = await newPage(cdp);
    await goto(page, `${base}/smoke-page.html`);
    await evaluate(page, 'window.__ready === true || new Promise(r => { const t = setInterval(() => { if (window.__ready) { clearInterval(t); r(true); } }, 100); setTimeout(() => { clearInterval(t); r(false); }, 15000); })');
    await evaluate(page, `document.getElementById('v').playbackRate = 1.5`);

    const state = () =>
      evaluate(page, `(() => {
        const v = document.getElementById('v');
        const host = document.querySelector('[data-hold-speed-overlay]');
        const label = host && host.shadowRoot ? host.shadowRoot.querySelector('.hs') : null;
        return {
          rate: v.playbackRate,
          currentTime: v.currentTime,
          overlay: label ? label.textContent : null,
          overlayShown: label ? label.classList.contains('show') : false,
          pageSaw: window.__pageSawArrowRight,
        };
      })()`);

    // 1. 按住 400ms → 3x + 浮层
    await key(page, 'rawKeyDown');
    await sleep(400);
    const holding = await state();
    check(1, '按住 400ms 进入 3x', holding.rate === 3, `rate=${holding.rate}`);
    check(1, '浮层显示「3× 倍速播放中」', holding.overlay === '3× 倍速播放中' && holding.overlayShown, `overlay=${holding.overlay}`);

    // 2. 松开 → 回 1.5x
    await key(page, 'keyUp');
    await sleep(150);
    const released = await state();
    check(2, '松开回到基线 1.5x', released.rate === 1.5, `rate=${released.rate}`);

    // 3. 短按 → +5s 且倍速不变
    await evaluate(page, `document.getElementById('v').currentTime = 0.5`);
    await sleep(120);
    const before = await state();
    await key(page, 'rawKeyDown');
    await sleep(60);
    await key(page, 'keyUp');
    await sleep(200);
    const after = await state();
    const advanced = after.currentTime - before.currentTime;
    check(3, '短按前进 5 秒', advanced > 4.4 && advanced <= 5.6, `advanced=${advanced.toFixed(2)}`);
    check(3, '短按不改变倍速', after.rate === 1.5, `rate=${after.rate}`);
    check(3, '短按提示文案为「快进 5 秒」', after.overlay === '快进 5 秒', `overlay=${after.overlay}`);

    // 4. 站点原生监听器未收到事件
    check(4, '站点监听器被抑制', after.pageSaw === 0, `pageSaw=${after.pageSaw}`);

    // 5. Shift+→ 放行给站点
    await evaluate(page, 'window.__pageSawArrowRight = 0');
    await key(page, 'rawKeyDown', { modifiers: 8 });
    await sleep(400);
    const shifted = await state();
    await key(page, 'keyUp', { modifiers: 8 });
    check(5, 'Shift+→ 不接管倍速', shifted.rate === 1.5, `rate=${shifted.rate}`);
    check(5, 'Shift+→ 放行给站点', shifted.pageSaw > 0, `pageSaw=${shifted.pageSaw}`);

    // 6. keyup 丢失后重新按下可自愈
    await evaluate(page, `(() => { const v = document.getElementById('v'); v.currentTime = 0.5; v.playbackRate = 1.5; })()`);
    await sleep(120);
    await key(page, 'rawKeyDown');
    await sleep(400);
    const stuck = await state();
    check(6, '构造 keyup 丢失：第一次按住进入 3x', stuck.rate === 3, `rate=${stuck.rate}`);
    await key(page, 'rawKeyDown');
    await sleep(120);
    const recovered = await state();
    check(6, 'keyup 丢失后重新按下自愈', recovered.rate === 1.5, `rate=${recovered.rate}`);
    await key(page, 'keyUp');

    // 7. popup 可加载
    const popup = await newPage(cdp);
    await goto(popup, `chrome-extension://${extId}/src/popup.html`);
    await sleep(400);
    const popupState = await evaluate(popup, `(() => {
      const b = document.getElementById('enabled');
      return { exists: Boolean(b), checked: b ? b.checked : null };
    })()`);
    check(7, 'popup 可加载且默认开启', popupState.exists && popupState.checked === true, JSON.stringify(popupState));

    // 8. 关闭开关后不接管
    await evaluate(popup, `(() => {
      const b = document.getElementById('enabled');
      b.checked = false;
      b.dispatchEvent(new Event('change'));
    })()`);
    await sleep(400);
    await evaluate(page, 'window.__pageSawArrowRight = 0');
    await evaluate(page, `document.getElementById('v').playbackRate = 1.5`);
    await key(page, 'rawKeyDown');
    await sleep(400);
    const disabled = await state();
    await key(page, 'keyUp');
    check(8, '开关关闭后不接管倍速', disabled.rate === 1.5, `rate=${disabled.rate}`);
    check(8, '开关关闭后放行给站点', disabled.pageSaw > 0, `pageSaw=${disabled.pageSaw}`);

    // 开关状态写在 profile 的 storage 里；不复位会让下一轮一开始就是禁用态。
    await evaluate(popup, `(() => {
      const b = document.getElementById('enabled');
      b.checked = true;
      b.dispatchEvent(new Event('change'));
    })()`);
    await sleep(400);

    await cdp.send('Target.closeTarget', { targetId: popup.targetId });
    await cdp.send('Target.closeTarget', { targetId: page.targetId });
  } finally {
    cdp.close();
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nEDGE ${failed.length === 0 ? 'OK' : 'FAILED'} ${results.length - failed.length}/${results.length}`);
  // CDP 的 WebSocket 与浏览器进程不是 Node 的事件循环资源，但 fetch 的 keep-alive
  // 连接会让进程挂住；显式退出，避免测试跑完后不返回。
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('EDGE ERROR', err.message);
  process.exit(1);
});
