/**
 * 长按加速状态机。零 DOM 依赖：所有对外副作用都经由 getVideo() 返回的端口
 * 与 onOverlay/onHideOverlay 回调发出，因此可在 node 下用假时钟与假 video 测试。
 */
const HOLD_THRESHOLD_MS = 300;
const FAST_RATE = 3;
const SEEK_SECONDS = 5;
const OVERLAY_HIDE_MS = 750;

const OVERLAY_HOLDING = '3× 倍速播放中';
const OVERLAY_SEEK = '快进 5 秒';

function createHoldSpeed({ getVideo, timers, onOverlay, onHideOverlay }) {
  let state = 'idle';
  let heldVideo = null;
  let snapshot = null;
  let holdTimer = null;
  let hideTimer = null;

  function clearHoldTimer() {
    if (holdTimer !== null) {
      timers.clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function clearHideTimer() {
    if (hideTimer !== null) {
      timers.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function reset() {
    clearHoldTimer();
    clearHideTimer();
    heldVideo = null;
    snapshot = null;
    state = 'idle';
  }

  /** 还原到按住前的快照。元素已脱离文档时跳过写入，避免写到死节点上。 */
  function restore() {
    const video = heldVideo;
    const saved = snapshot;
    if (!video || !saved) {
      reset();
      return;
    }
    if (video.isConnected !== false) {
      try {
        video.setRate(saved.rate);
        if (saved.paused) {
          video.pause();
        }
      } catch {
        // 少数站点劫持 playbackRate setter；写入失败不阻塞状态回位。
      }
    }
    reset();
  }

  function keydown({ repeat } = {}) {
    if (state !== 'idle') {
      // 一次全新的物理按下（repeat=false）意味着上一次 keyup 已被浏览器吞掉
      // （切标签、弹窗抢焦点、全屏切换）。不还原就会永久卡在 3x，且后续每次
      // 按下都被吞掉、无法自愈。先还原，再当作新的按下处理。
      if (!repeat && state === 'holding') {
        restore();
        onHideOverlay();
      } else {
        return { suppress: true, startTimer: false };
      }
    }
    if (repeat) {
      return { suppress: false, startTimer: false };
    }
    const video = getVideo();
    if (!video) {
      return { suppress: false, startTimer: false };
    }

    heldVideo = video;
    snapshot = { rate: video.rate, paused: video.paused };
    state = 'pending';
    clearHideTimer();
    holdTimer = timers.setTimeout(timerFired, HOLD_THRESHOLD_MS);
    return { suppress: true, startTimer: true };
  }

  function timerFired() {
    if (state !== 'pending' || !heldVideo) {
      return;
    }
    holdTimer = null;
    state = 'holding';
    if (snapshot && snapshot.paused) {
      const result = heldVideo.play();
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    }
    try {
      heldVideo.setRate(FAST_RATE);
    } catch {
      reset();
      return;
    }
    onOverlay(OVERLAY_HOLDING);
  }

  function keyup() {
    if (state === 'pending') {
      const video = heldVideo;
      clearHoldTimer();
      if (video && video.isConnected !== false) {
        try {
          video.seekBy(SEEK_SECONDS);
        } catch {
          // 直播流等场景不可 seek，提示照常显示。
        }
      }
      onOverlay(OVERLAY_SEEK);
      clearHideTimer();
      hideTimer = timers.setTimeout(() => {
        hideTimer = null;
        onHideOverlay();
      }, OVERLAY_HIDE_MS);
      heldVideo = null;
      snapshot = null;
      state = 'idle';
      return;
    }
    if (state === 'holding') {
      restore();
      onHideOverlay();
    }
  }

  function cancel() {
    if (state === 'holding') {
      restore();
      onHideOverlay();
      return;
    }
    if (state === 'pending') {
      reset();
    }
  }

  function rateChange(observed) {
    if (state !== 'holding' || !heldVideo) {
      return;
    }
    if (observed === FAST_RATE) {
      return;
    }
    try {
      heldVideo.setRate(FAST_RATE);
    } catch {
      reset();
    }
  }

  return {
    keydown,
    timerFired,
    keyup,
    cancel,
    rateChange,
    get state() {
      return state;
    },
  };
}

function shouldHandleKey(event, { enabled, hasVideo }) {
  if (!enabled || !hasVideo) {
    return false;
  }
  if (event.key !== 'ArrowRight') {
    return false;
  }
  return !event.altKey && !event.ctrlKey && !event.metaKey;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS, FAST_RATE, SEEK_SECONDS };
}
globalThis.HoldSpeed = { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS, FAST_RATE, SEEK_SECONDS };
