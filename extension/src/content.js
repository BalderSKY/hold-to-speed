/**
 * DOM 适配层。纯判定函数导出给 node 测试；所有副作用集中在 bootstrap()，
 * 只在扩展环境（chrome.runtime.id 存在）里执行。
 */
const MIN_VIDEO_WIDTH = 160;
const MIN_VIDEO_HEIGHT = 90;
const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

function pickVideo(videos) {
  const usable = videos.filter(
    (v) =>
      v &&
      v.isConnected &&
      v.readyState > 0 &&
      v.width >= MIN_VIDEO_WIDTH &&
      v.height >= MIN_VIDEO_HEIGHT,
  );
  if (usable.length === 0) {
    return null;
  }
  const playing = usable.find((v) => !v.paused && !v.ended);
  if (playing) {
    return playing;
  }
  return usable.slice().sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

function isEditableTarget(el) {
  if (!el) {
    return false;
  }
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  return Boolean(typeof el.closest === 'function' && el.closest(EDITABLE_SELECTOR));
}

/**
 * 计算短按 seek 的目标时间。返回 null 表示不可 seek（如纯直播流），调用方应跳过。
 */
function clampSeekTarget(currentTime, duration, seekableEnd, delta) {
  const target = currentTime + delta;
  if (Number.isFinite(duration)) {
    return Math.min(target, duration);
  }
  if (Number.isFinite(seekableEnd)) {
    return Math.min(target, seekableEnd);
  }
  return null;
}

function bootstrap() {
  const { createHoldSpeed, shouldHandleKey, HOLD_THRESHOLD_MS } = globalThis.HoldSpeed || {};
  if (!createHoldSpeed) {
    return;
  }

  let enabled = true;
  let machine = null;
  let currentVideo = null;

  function styleIsVisible(el) {
    const style = window.getComputedStyle(el);
    if (!style) {
      return true;
    }
    return !(
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number(style.opacity) === 0
    );
  }

  function collectVideos() {
    return Array.from(document.querySelectorAll('video'))
      .filter((el) => styleIsVisible(el))
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          el,
          paused: el.paused,
          ended: el.ended,
          isConnected: el.isConnected,
          readyState: el.readyState,
          width: rect.width,
          height: rect.height,
        };
      });
  }

  function makeVideoPort(el) {
    return {
      get rate() {
        return el.playbackRate;
      },
      get paused() {
        return el.paused;
      },
      get duration() {
        return el.duration;
      },
      get seekableEnd() {
        const s = el.seekable;
        return s && s.length > 0 ? s.end(s.length - 1) : null;
      },
      get isConnected() {
        return el.isConnected;
      },
      play() {
        return el.play();
      },
      pause() {
        el.pause();
      },
      setRate(rate) {
        el.playbackRate = rate;
      },
      seekBy(delta) {
        const target = clampSeekTarget(el.currentTime, el.duration, this.seekableEnd, delta);
        if (target !== null) {
          el.currentTime = target;
        }
      },
    };
  }

  function findVideoPort() {
    const picked = pickVideo(collectVideos());
    if (!picked) {
      return null;
    }
    currentVideo = picked.el;
    return makeVideoPort(picked.el);
  }

  // ---- 浮层 ----
  let host = null;
  let label = null;

  function ensureOverlay() {
    const parent = document.fullscreenElement || document.documentElement;
    if (host && host.isConnected && host.parentNode === parent) {
      return;
    }
    if (host && host.parentNode) {
      host.parentNode.removeChild(host);
    }
    host = document.createElement('div');
    host.setAttribute('data-hold-speed-overlay', '');
    host.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent =
      '.hs{position:fixed;top:8%;left:50%;transform:translateX(-50%);pointer-events:none;' +
      'background:rgba(0,0,0,.75);color:#fff;font:600 15px/1.4 system-ui,sans-serif;' +
      'padding:8px 16px;border-radius:6px;opacity:0;transition:opacity .15s ease;white-space:nowrap;}' +
      '.hs.show{opacity:1;}';
    label = document.createElement('div');
    label.className = 'hs';
    shadow.append(style, label);
    parent.appendChild(host);
  }

  function showOverlay(text) {
    try {
      ensureOverlay();
      label.textContent = text;
      label.classList.add('show');
    } catch {
      // 浮层失败不影响倍速功能。
    }
  }

  function hideOverlay() {
    try {
      if (label) {
        label.classList.remove('show');
      }
    } catch {
      // 同上。
    }
  }

  machine = createHoldSpeed({
    getVideo: findVideoPort,
    timers: {
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
    },
    onOverlay: showOverlay,
    onHideOverlay: hideOverlay,
  });

  function suppress(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'ArrowRight') {
        return;
      }
      if (isEditableTarget(event.target)) {
        return;
      }
      const port = findVideoPort();
      if (!shouldHandleKey(event, { enabled, hasVideo: Boolean(port) })) {
        return;
      }
      const result = machine.keydown({ repeat: event.repeat });
      if (result.suppress) {
        suppress(event);
      }
    },
    { capture: true },
  );

  window.addEventListener(
    'keyup',
    (event) => {
      if (event.key !== 'ArrowRight' || machine.state === 'idle') {
        return;
      }
      suppress(event);
      machine.keyup();
    },
    { capture: true },
  );

  window.addEventListener(
    'ratechange',
    (event) => {
      if (currentVideo && event.target === currentVideo) {
        machine.rateChange(event.target.playbackRate);
      }
    },
    { capture: true },
  );

  window.addEventListener('blur', () => machine.cancel(), { capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      machine.cancel();
    }
  });

  window.addEventListener(
    'fullscreenchange',
    () => {
      if (host) {
        ensureOverlay();
      }
    },
    { capture: true },
  );

  try {
    chrome.storage.sync.get({ enabled: true }, (values) => {
      enabled = values.enabled !== false;
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.enabled) {
        enabled = changes.enabled.newValue !== false;
        if (!enabled) {
          machine.cancel();
        }
      }
    });
  } catch {
    enabled = true;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { pickVideo, isEditableTarget, clampSeekTarget };
}

if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  typeof chrome !== 'undefined' &&
  chrome.runtime &&
  chrome.runtime.id
) {
  bootstrap();
}
