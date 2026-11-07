/**
 * DOM 适配层。纯判定函数导出给 node 测试；所有副作用集中在 bootstrap()，
 * 只在扩展环境（chrome.runtime.id 存在）里执行。
 */
const MIN_VIDEO_WIDTH = 160;
const MIN_VIDEO_HEIGHT = 90;
const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * 收集 root 下所有 <video>，穿透 open shadow root。
 * X.com、YouTube 等站点的播放器把 video 放在 Web Component 内部，
 * document.querySelectorAll('video') 完全看不到它们。
 * 返回的是原始元素；调用方负责算尺寸与可见性。
 */
function collectVideoElements(root, out = []) {
  if (!root || typeof root.querySelectorAll !== 'function') {
    return out;
  }
  for (const el of root.querySelectorAll('video')) {
    out.push(el);
  }
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) {
      collectVideoElements(el.shadowRoot, out);
    }
  }
  return out;
}

/**
 * 判断元素是否已具备可播放的媒体。X.com 的播放器 readyState 会长期停在 0，
 * 但 duration 已经解析出来、src 也已就绪；只按 readyState 过滤会把这类
 * 播放器全部丢掉，用户看到的就是"扩展在该站点失效"。
 */
function hasMedia(v) {
  if (v.readyState > 0) {
    return true;
  }
  return Number.isFinite(v.duration) && v.duration > 0;
}

function pickVideo(videos) {
  const usable = videos.filter(
    (v) =>
      v &&
      v.isConnected &&
      hasMedia(v) &&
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

/**
 * 取事件真实目标。Shadow DOM 内的输入框会把事件重定向到 host，
 * composedPath()[0] 才是用户实际聚焦的元素。
 */
function eventTargetOf(event) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  return path[0] || event.target || null;
}

/** 只有 window 自身失焦才算 keyup 丢失；页面内焦点移动不算。 */
function isWindowBlur(event, win) {
  return Boolean(event) && event.target === win;
}

function bootstrap() {
  const { createHoldSpeed, shouldHandleKey } = globalThis.HoldSpeed || {};
  if (!createHoldSpeed) {
    return;
  }

  let enabled = true;
  let machine = null;
  let currentVideo = null;
  const watchedVideos = new Set();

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
    return collectVideoElements(document)
      .filter((el) => styleIsVisible(el))
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          el,
          paused: el.paused,
          ended: el.ended,
          isConnected: el.isConnected,
          readyState: el.readyState,
          duration: el.duration,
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
    // 只在空闲时更新守卫目标：按住期间若被自动重复的 keydown 改指向新视频，
    // 旧元素（仍被状态机持有）的 ratechange 会被忽略，站点回写就再也纠不回来。
    if (!currentVideo || !currentVideo.isConnected) {
      currentVideo = picked.el;
    }
    watchVideoRate(picked.el);
    watchVideoRate(currentVideo);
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

  // 元素被移出文档后主动释放强引用，避免 SPA 反复换集时驻留已死的 <video>。
  function forgetDeadVideo() {
    if (currentVideo && !currentVideo.isConnected) {
      currentVideo = null;
    }
  }

  function handleKeyDown(event) {
    if (event.key !== 'ArrowRight') {
      return;
    }
    // Shadow DOM 里的输入框会把事件重定向到 host，event.target 判定不到；
    // composedPath()[0] 才是真正的目标。
    if (isEditableTarget(eventTargetOf(event))) {
      return;
    }
    forgetDeadVideo();
    const port = findVideoPort();
    if (!shouldHandleKey(event, { enabled, hasVideo: Boolean(port) })) {
      return;
    }
    const result = machine.keydown({ repeat: event.repeat });
    if (result.suppress) {
      suppress(event);
    }
  }

  window.addEventListener('keydown', handleKeyDown, { capture: true });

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

  // ratechange 不冒泡且 composed:false —— Shadow DOM 内 video 的事件永远不会
  // 传到 window。必须直接挂在被持有的元素上；window 上的监听只覆盖 light DOM。
  function onRateChange(event) {
    if (currentVideo && event.target === currentVideo) {
      machine.rateChange(event.target.playbackRate);
    }
  }

  window.addEventListener('ratechange', onRateChange, { capture: true });

  function watchVideoRate(el) {
    if (!el || watchedVideos.has(el)) {
      return;
    }
    watchedVideos.add(el);
    el.addEventListener('ratechange', onRateChange, { capture: true });
  }

  // 只有 window 自己失焦才算 keyup 丢失。页面内焦点移动（点播放器控件、
  // 站点自动聚焦搜索框）同样会在 capture 阶段冒出一条 target 为具体元素的
  // blur，若一并 cancel 会在按住途中把倍速拉回。
  window.addEventListener(
    'blur',
    (event) => {
      if (isWindowBlur(event, window)) {
        machine.cancel();
      }
    },
    { capture: true },
  );

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      machine.cancel();
    }
  });

  // 全屏切换会换挂载点；重建后新 label 没有 show 类，按住期间进出全屏会让
  // 「3×」凭空消失。重建时把当前可见状态一并恢复。
  window.addEventListener(
    'fullscreenchange',
    () => {
      if (!host) {
        return;
      }
      const wasShown = Boolean(label && label.classList.contains('show'));
      const text = label ? label.textContent : '';
      host = null;
      label = null;
      if (wasShown) {
        showOverlay(text);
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
  module.exports = {
    pickVideo,
    isEditableTarget,
    clampSeekTarget,
    eventTargetOf,
    isWindowBlur,
    collectVideoElements,
  };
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
