import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickVideo,
  isEditableTarget,
  clampSeekTarget,
  isWindowBlur,
  eventTargetOf,
  collectVideoElements,
} from '../extension/src/content.js';

test('pickVideo 优先返回正在播放的可见视频', () => {
  const playing = { paused: false, ended: false, isConnected: true, readyState: 2, width: 320, height: 180 };
  const bigger = { paused: true, ended: false, isConnected: true, readyState: 2, width: 1920, height: 1080 };
  assert.equal(pickVideo([bigger, playing]), playing);
});

test('pickVideo 全部暂停时取面积最大者', () => {
  const small = { paused: true, ended: false, isConnected: true, readyState: 2, width: 320, height: 180 };
  const big = { paused: true, ended: false, isConnected: true, readyState: 2, width: 1920, height: 1080 };
  assert.equal(pickVideo([small, big]), big);
});

test('pickVideo 过滤未就绪、脱离文档与过小的视频', () => {
  const bad = [
    { paused: false, ended: false, isConnected: true, readyState: 0, width: 320, height: 180 },
    { paused: false, ended: false, isConnected: false, readyState: 2, width: 320, height: 180 },
    { paused: false, ended: false, isConnected: true, readyState: 2, width: 120, height: 60 },
  ];
  assert.equal(pickVideo(bad), null);
});

test('pickVideo 接受 readyState=0 但已有媒体元数据的元素（X.com 情形）', () => {
  // X.com 的播放器 readyState 长期停在 0，但 duration/src 已就绪、元素可见且够大。
  // 只按 readyState 过滤会把这类播放器全部丢掉，表现为"扩展在 X 上失效"。
  const xLike = {
    paused: false,
    ended: false,
    isConnected: true,
    readyState: 0,
    duration: 6157.951,
    width: 568,
    height: 320,
  };
  assert.equal(pickVideo([xLike]), xLike);
});

test('pickVideo 仍排除既无元数据也未就绪的空壳元素', () => {
  const shell = {
    paused: false,
    ended: false,
    isConnected: true,
    readyState: 0,
    duration: NaN,
    width: 568,
    height: 320,
  };
  assert.equal(pickVideo([shell]), null);
});

test('isEditableTarget 识别输入框与 contenteditable', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT', isContentEditable: false, closest: () => null }), true);
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA', isContentEditable: false, closest: () => null }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true, closest: () => null }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false, closest: () => ({ tagName: 'INPUT' }) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false, closest: () => null }), false);
});

test('clampSeekTarget 在有 duration 时夹取到结尾', () => {
  assert.equal(clampSeekTarget(95, 100, null, 5), 100);
  assert.equal(clampSeekTarget(10, 100, null, 5), 15);
});

test('clampSeekTarget 在直播流无上限时返回 null', () => {
  assert.equal(clampSeekTarget(10, Infinity, null, 5), null);
  assert.equal(clampSeekTarget(10, Infinity, 42, 5), 15);
});

test('isWindowBlur 只认 window 自身失焦', () => {
  const win = { name: 'window' };
  assert.equal(isWindowBlur({ target: win }, win), true);
  // 页面内焦点移动（点播放器控件）同样会冒到 window，不能当成 keyup 丢失
  assert.equal(isWindowBlur({ target: { tagName: 'BUTTON' } }, win), false);
});

test('eventTargetOf 优先取 composedPath 的首项以穿透 Shadow DOM', () => {
  const inner = { tagName: 'INPUT' };
  const hostEl = { tagName: 'MY-SEARCH' };
  const withPath = { target: hostEl, composedPath: () => [inner, hostEl] };
  assert.equal(eventTargetOf(withPath), inner);
  const noPath = { target: hostEl };
  assert.equal(eventTargetOf(noPath), hostEl);
});

test('collectVideoElements 穿透 open shadow root 找到 video', () => {
  const inner = { tagName: 'VIDEO' };
  const shadowRoot = { querySelectorAll: (sel) => (sel === 'video' ? [inner] : []) };
  const hostEl = { shadowRoot, querySelectorAll: () => [] };
  const documentLike = {
    querySelectorAll: (sel) => (sel === 'video' ? [] : [hostEl]),
  };
  assert.deepEqual(collectVideoElements(documentLike), [inner]);
});

test('collectVideoElements 支持多层嵌套 shadow root', () => {
  const deepest = { tagName: 'VIDEO' };
  const level2Root = { querySelectorAll: (sel) => (sel === 'video' ? [deepest] : []) };
  const level2Host = { shadowRoot: level2Root, querySelectorAll: () => [] };
  const level1Root = { querySelectorAll: (sel) => (sel === 'video' ? [] : [level2Host]) };
  const level1Host = { shadowRoot: level1Root, querySelectorAll: () => [] };
  const documentLike = { querySelectorAll: (sel) => (sel === 'video' ? [] : [level1Host]) };
  assert.deepEqual(collectVideoElements(documentLike), [deepest]);
});

test('collectVideoElements 对无 shadowRoot 的环境安全返回', () => {
  assert.deepEqual(collectVideoElements(null), []);
  assert.deepEqual(collectVideoElements({}), []);
});
