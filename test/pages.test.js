'use strict';
// 翻页检测：用程序画出来的小图模拟各种投屏情况，不需要视频文件。运行：node test/pages.test.js
const assert = require('assert');
const { PageDetector, TW, TH } = require('../src/engine/pages');

// 固定的伪随机数，保证每次结果一样
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** 画一页“幻灯片”：浅底色上若干条深色横条（代表一行行字），每页的条数、位置、长短都不一样 */
function slide(seed) {
  const r = rng(seed * 7919 + 13);
  const g = new Uint8Array(TW * TH).fill(238);
  const rows = 5 + Math.floor(r() * 6);
  for (let i = 0; i < rows; i++) {
    const y = 8 + Math.floor(r() * (TH - 20)); const x = 8 + Math.floor(r() * 40); const w = 30 + Math.floor(r() * 120); const h = 2 + Math.floor(r() * 4);
    for (let yy = y; yy < Math.min(TH, y + h); yy++) for (let xx = x; xx < Math.min(TW, x + w); xx++) g[yy * TW + xx] = 40 + Math.floor(r() * 30);
  }
  return g;
}
/** 视频压缩带来的轻微抖动 */
function jitter(g, r, amp = 3) { const o = Uint8Array.from(g); for (let i = 0; i < o.length; i++) o[i] = Math.max(0, Math.min(255, o[i] + Math.round((r() - 0.5) * 2 * amp))); return o; }
/** 右上角一块一直在动的区域（参会人的视频小窗） */
function camera(g, r) { const o = Uint8Array.from(g); for (let y = 4; y < 34; y++) for (let x = TW - 44; x < TW - 4; x++) o[y * TW + x] = Math.floor(r() * 255); return o; }
/** 鼠标：一个小黑点 */
function cursor(g, x, y) { const o = Uint8Array.from(g); for (let yy = y; yy < y + 2; yy++) for (let xx = x; xx < x + 2; xx++) o[yy * TW + xx] = 0; return o; }
function mix(a, b, f) { const o = new Uint8Array(a.length); for (let i = 0; i < o.length; i++) o[i] = Math.round(a[i] * (1 - f) + b[i] * f); return o; }

function runFrames(frames) {
  const d = new PageDetector(); const pages = [];
  frames.forEach((g, k) => { const p = d.push(g, k); if (p) pages.push(p); });
  const tail = d.end(frames.length - 1); if (tail) pages.push(tail);
  return pages;
}

let n = 0;
function test(name, fn) { fn(); n++; console.log('  ✓ ' + name); }

test('三页幻灯片，每页停一会儿：记三页，出现时间对得上', () => {
  const r = rng(1); const frames = [];
  for (let k = 0; k < 10; k++) frames.push(jitter(slide(1), r));
  for (let k = 0; k < 12; k++) frames.push(jitter(slide(2), r));
  for (let k = 0; k < 8; k++) frames.push(jitter(slide(3), r));
  const pages = runFrames(frames);
  assert.strictEqual(pages.length, 3);
  assert.deepStrictEqual(pages.map((p) => p.t), [0, 10, 22]);
  assert.ok(pages.every((p) => p.dupOf === null));
  assert.ok(pages[1].shot >= 10 && pages[1].shot <= 12, '第二页应该在换页后一两秒内截图');
});

test('画面不变、只有压缩抖动和鼠标移动：只记一页', () => {
  const r = rng(2); const frames = [];
  for (let k = 0; k < 120; k++) frames.push(cursor(jitter(slide(4), r), 10 + (k * 7) % 150, 10 + (k * 3) % 80));
  assert.strictEqual(runFrames(frames).length, 1);
});

test('角上有一直在动的视频小窗：不影响翻页，也不会多记', () => {
  const r = rng(3); const frames = [];
  for (let k = 0; k < 40; k++) frames.push(camera(jitter(slide(5), r), r));
  for (let k = 0; k < 40; k++) frames.push(camera(jitter(slide(6), r), r));
  for (let k = 0; k < 40; k++) frames.push(camera(jitter(slide(7), r), r));
  const pages = runFrames(frames);
  assert.strictEqual(pages.length, 3, '应该正好三页，实际 ' + pages.length);
  assert.ok(Math.abs(pages[1].t - 40) <= 2 && Math.abs(pages[2].t - 80) <= 2, '换页时间应该在第 40、80 秒附近：' + pages.map((p) => p.t));
});

test('翻回前面讲过的一页：标成同一页', () => {
  const r = rng(4); const frames = [];
  for (let k = 0; k < 8; k++) frames.push(jitter(slide(8), r));
  for (let k = 0; k < 8; k++) frames.push(jitter(slide(9), r));
  for (let k = 0; k < 8; k++) frames.push(jitter(slide(8), r));
  const pages = runFrames(frames);
  assert.strictEqual(pages.length, 3);
  assert.strictEqual(pages[2].dupOf, 0);
  assert.strictEqual(pages[1].dupOf, null);
});

test('换页有一秒多的渐变动画：只记停稳后的那一张', () => {
  const r = rng(5); const frames = [];
  const a = slide(10); const b = slide(11);
  for (let k = 0; k < 8; k++) frames.push(jitter(a, r));
  frames.push(jitter(mix(a, b, 0.35), r)); frames.push(jitter(mix(a, b, 0.7), r));
  for (let k = 0; k < 8; k++) frames.push(jitter(b, r));
  const pages = runFrames(frames);
  assert.strictEqual(pages.length, 2, '实际 ' + pages.length + ' 页');
  assert.ok(pages[1].shot >= 10, '截图应该在动画结束之后');
  assert.ok(pages[1].t <= 9, '出现时间应该是开始换页的那一秒');
});

test('一直在滚动的文档：停下来才记；滚个不停也会隔一阵记一张', () => {
  const r = rng(6); const frames = [];
  for (let k = 0; k < 6; k++) frames.push(jitter(slide(20), r));
  for (let k = 0; k < 5; k++) frames.push(jitter(slide(30 + k), r)); // 滚动中，每秒都不一样
  for (let k = 0; k < 10; k++) frames.push(jitter(slide(40), r)); // 停住
  let pages = runFrames(frames);
  assert.strictEqual(pages.length, 2, '实际 ' + pages.length + ' 页');
  assert.ok(pages[1].shot >= 11);
  const long = [];
  for (let k = 0; k < 6; k++) long.push(jitter(slide(20), r));
  for (let k = 0; k < 60; k++) long.push(jitter(slide(100 + k), r));
  pages = runFrames(long);
  assert.ok(pages.length >= 3 && pages.length <= 8, '滚动一分钟应该记下几张，实际 ' + pages.length);
});

test('黑屏不记；开头是黑屏时，第一页从有内容的那一秒算', () => {
  const r = rng(7); const frames = [];
  for (let k = 0; k < 5; k++) frames.push(new Uint8Array(TW * TH).fill(2));
  for (let k = 0; k < 8; k++) frames.push(jitter(slide(50), r));
  const pages = runFrames(frames);
  assert.strictEqual(pages.length, 1);
  assert.ok(pages[0].shot >= 5);
});

test('只在一小块地方多出一行字（逐条出现的要点）：算新的一页', () => {
  const r = rng(8); const frames = [];
  const a = slide(60); const b = Uint8Array.from(a);
  for (let y = 90; y < 94; y++) for (let x = 20; x < 150; x++) b[y * TW + x] = 50;
  for (let k = 0; k < 8; k++) frames.push(jitter(a, r));
  for (let k = 0; k < 8; k++) frames.push(jitter(b, r));
  assert.strictEqual(runFrames(frames).length, 2);
});

console.log(`翻页检测 ${n} 项全部通过`);
