#!/usr/bin/env node
/**
 * 诊断脚本：在真实浏览器里检查某个 URL 上的 <video> 元素状态与扩展是否接管。
 * 用于定位"为什么某个站点上不生效"——不猜，直接读页面实况。
 */
const CDP_PORT = process.env.EDGE_CDP_PORT || '9400';
const URL_TO_PROBE = process.argv[2];
if (!URL_TO_PROBE) {
  console.error('用法：node scripts/probe-site.mjs <url>');
  process.exit(1);
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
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
  return { send, ready: new Promise((r) => { ws.onopen = r; }), close: () => ws.close() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
  const cdp = connect(version.webSocketDebuggerUrl);
  await cdp.ready;
  console.log('Browser:', version.Browser);

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p = {}) => cdp.send(m, p, sessionId);
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  console.log('Navigating to', URL_TO_PROBE);
  await send('Page.navigate', { url: URL_TO_PROBE });
  await sleep(8000);

  const info = await evaluate(`(() => {
    const videos = [...document.querySelectorAll('video')];
    return {
      url: location.href,
      title: document.title,
      hasHoldSpeed: typeof window.HoldSpeed !== 'undefined',
      overlayHost: Boolean(document.querySelector('[data-hold-speed-overlay]')),
      videoCount: videos.length,
      videos: videos.map((v, i) => {
        const r = v.getBoundingClientRect();
        return {
          i,
          w: Math.round(r.width), h: Math.round(r.height),
          paused: v.paused, ended: v.ended,
          readyState: v.readyState,
          isConnected: v.isConnected,
          playbackRate: v.playbackRate,
          duration: v.duration,
          currentSrc: (v.currentSrc || '').slice(0, 70),
          inShadow: Boolean(v.getRootNode() && v.getRootNode().host),
          visible: r.width > 0 && r.height > 0,
        };
      }),
      iframes: [...document.querySelectorAll('iframe')].map(f => f.src.slice(0, 70)),
    };
  })()`);
  console.log(JSON.stringify(info, null, 2));

  // 尝试按住 →，看是否接管
  await evaluate(`document.body.focus()`);
  const before = await evaluate(`(() => { const v = document.querySelector('video'); return v ? v.playbackRate : null; })()`);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await sleep(500);
  const during = await evaluate(`(() => {
    const v = document.querySelector('video');
    const host = document.querySelector('[data-hold-speed-overlay]');
    const label = host && host.shadowRoot ? host.shadowRoot.querySelector('.hs') : null;
    return { rate: v ? v.playbackRate : null, overlay: label ? label.textContent : null, shown: label ? label.classList.contains('show') : false };
  })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await sleep(200);
  const after = await evaluate(`(() => { const v = document.querySelector('video'); return v ? v.playbackRate : null; })()`);

  console.log('\n--- 按住 → 前后 ---');
  console.log('before:', before, '| during:', JSON.stringify(during), '| after:', after);

  await cdp.send('Target.closeTarget', { targetId });
  cdp.close();
  process.exit(0);
}

main().catch((e) => { console.error('PROBE ERROR', e.message); process.exit(1); });
