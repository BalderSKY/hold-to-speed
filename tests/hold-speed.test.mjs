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
