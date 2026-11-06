import test from 'node:test';
import assert from 'node:assert/strict';
import { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS, FAST_RATE, SEEK_SECONDS } from '../extension/src/hold-speed.js';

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
  video.rate = 2;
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

test('keyup 丢失后新的一次按下能解除卡死的 holding', () => {
  const { video, timers, machine } = make({ video: { rate: 1.5 } });
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  assert.equal(machine.state, 'holding');
  // 模拟 keyup 被浏览器吞掉（切标签、弹窗抢焦点），随后用户重新按下
  const r = machine.keydown({ repeat: false });
  assert.equal(r.suppress, true);
  assert.equal(video.rate, 1.5, '新的物理按下必须先把旧 hold 还原');
  assert.equal(machine.state, 'pending', '并且重新进入 pending，而不是继续卡在 holding');
});

test('shouldHandleKey 对输入框与修饰键放行', () => {
  const base = { key: 'ArrowRight', altKey: false, ctrlKey: false, metaKey: false, target: null };
  assert.equal(shouldHandleKey(base, { enabled: true, hasVideo: true }), true);
  assert.equal(shouldHandleKey({ ...base, ctrlKey: true }, { enabled: true, hasVideo: true }), false);
  assert.equal(shouldHandleKey({ ...base, key: 'ArrowLeft' }, { enabled: true, hasVideo: true }), false);
  assert.equal(shouldHandleKey(base, { enabled: false, hasVideo: true }), false);
  assert.equal(shouldHandleKey(base, { enabled: true, hasVideo: false }), false);
});

test('Shift+→ 必须放行给站点（扩选文本）', () => {
  const base = { key: 'ArrowRight', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  assert.equal(shouldHandleKey({ ...base, shiftKey: true }, { enabled: true, hasVideo: true }), false);
});

test('cancel 之后的自动重复仍需抑制，不能漏给站点', () => {
  const { video, timers, machine } = make();
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  machine.cancel();
  assert.equal(machine.state, 'idle');
  // 物理键仍按住，系统自动重复开始
  const r = machine.keydown({ repeat: true });
  assert.equal(r.suppress, true, 'cancel 后的 repeat 不能放行给站点');
  assert.equal(video.rateWrites.length, 2, '也不应再写入 rate');
});

test('短按浮层文案为「快进 5 秒」并在 750ms 后隐藏', () => {
  const { timers, overlays, machine } = make();
  machine.keydown({ repeat: false });
  machine.keyup();
  assert.equal(overlays.at(-1), '快进 5 秒');
  timers.advance(750);
  assert.equal(overlays.at(-1), null, '750ms 后必须调用 onHideOverlay');
});

test('pending 被 cancel 时收起已显示的浮层，不留下永久徽标', () => {
  const { timers, overlays, machine } = make();
  machine.keydown({ repeat: false });
  machine.keyup();
  assert.equal(overlays.at(-1), '快进 5 秒');
  machine.keydown({ repeat: false }); // 750ms 内再次按下，清掉了隐藏定时器
  machine.cancel();
  assert.equal(overlays.at(-1), null, 'cancel 必须收起残留的短按提示');
});

test('setRate 抛错时仍执行 pause，不留半状态', () => {
  const video = fakeVideo({ paused: true });
  const timers = fakeTimers();
  let throwOnce = true;
  const realSetRate = video.setRate.bind(video);
  video.setRate = (n) => {
    if (throwOnce && n !== 3) {
      throwOnce = false;
      throw new Error('setter hijacked');
    }
    realSetRate(n);
  };
  const machine = createHoldSpeed({
    getVideo: () => video,
    timers,
    onOverlay: () => {},
    onHideOverlay: () => {},
  });
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  machine.keyup();
  assert.equal(video.pauseCalls, 1, 'setRate 失败也必须恢复暂停');
  assert.equal(machine.state, 'idle');
});

test('timerFired 中 setRate 抛错时补偿 pause', () => {
  const video = fakeVideo({ paused: true });
  const timers = fakeTimers();
  video.setRate = () => {
    throw new Error('setter hijacked');
  };
  const machine = createHoldSpeed({
    getVideo: () => video,
    timers,
    onOverlay: () => {},
    onHideOverlay: () => {},
  });
  machine.keydown({ repeat: false });
  timers.advance(HOLD_THRESHOLD_MS);
  assert.equal(video.paused, true, '加速失败不能把原本暂停的视频留在播放中');
  assert.equal(machine.state, 'idle');
});
