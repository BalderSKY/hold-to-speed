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
  // cancel() 打断一次真实长按后置真：物理键仍按住期间的自动重复要一直抑制，
  // 直到用户真正松键（新的非 repeat 按下或 keyup）才复位。
  let suppressedRepeat = false;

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
      // setRate 与 pause 分开 catch：站点劫持 playbackRate setter 时，
      // 恢复暂停状态仍必须发生，否则原本暂停的视频会一直播下去。
      try {
        video.setRate(saved.rate);
      } catch {
        // 写入失败不阻塞后续补偿。
      }
      if (saved.paused) {
        try {
          video.pause();
        } catch {
          // 同上。
        }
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
      // cancel() 之后物理键可能仍按住，系统自动重复会继续到来。这些事件若放行，
      // 站点会按自己的原生语义 scrub（YouTube 会推进 currentTime），用户以为还在
      // 长按加速。直到用户真正松键之前，一律抑制且不产生副作用。
      if (suppressedRepeat) {
        return { suppress: true, startTimer: false };
      }
      return { suppress: false, startTimer: false };
    }
    suppressedRepeat = false;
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
    const video = heldVideo;
    const wasPaused = Boolean(snapshot && snapshot.paused);
    if (wasPaused) {
      const result = video.play();
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    }
    try {
      video.setRate(FAST_RATE);
    } catch {
      // 加速失败必须补偿：原本暂停的视频不能留在播放中。
      if (wasPaused) {
        try {
          video.pause();
        } catch {
          // 补偿失败也只能回位，不再重试。
        }
      }
      reset();
      return;
    }
    onOverlay(OVERLAY_HOLDING);
  }

  function keyup() {
    suppressedRepeat = false;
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
      suppressedRepeat = true;
      restore();
      onHideOverlay();
      return;
    }
    if (state === 'pending') {
      suppressedRepeat = true;
      reset();
      // pending 期间短按提示可能已显示且其隐藏定时器已被这次按下清掉；
      // 不主动收起就会留下永久徽标。
      onHideOverlay();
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
  // Shift+→ 是站点的文本扩选/细调 seek，必须完全放行。
  if (event.shiftKey) {
    return false;
  }
  return !event.altKey && !event.ctrlKey && !event.metaKey;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS, FAST_RATE, SEEK_SECONDS };
}
globalThis.HoldSpeed = { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS, FAST_RATE, SEEK_SECONDS };
