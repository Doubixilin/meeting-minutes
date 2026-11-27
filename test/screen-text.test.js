'use strict';
// 画面文字怎么交给 AI、怎么导出。运行：node test/screen-text.test.js
const assert = require('assert');
const { forPrompt, forExport, coveredBy } = require('../src/engine/screen-text');
const { buildPrompt } = require('../src/engine/summarize');

let n = 0;
function test(name, fn) { fn(); n++; console.log('  ✓ ' + name); }

const pages = [
  { t: 0, text: '年度培训计划\n人力资源部' },
  { t: 12, text: '一、培训安排\n新员工培训 3 场' },
  { t: 20, text: '一、培训安排\n新员工培训 3 场\n管理培训 2 场' },
  { t: 65, text: '' },
  { t: 80, same: 0 },
  { t: 3700, text: '预算  金额\n场地费  12,000' },
];

test('没有画面、或者一个字都没认出来：不往提示词里加东西', () => {
  assert.strictEqual(forPrompt(null), '');
  assert.strictEqual(forPrompt([]), '');
  assert.strictEqual(forPrompt([{ t: 0, text: '' }, { t: 5, same: 0 }]), '');
});

test('每一页带页码和出现时间，时间写法和文字稿一致', () => {
  const s = forPrompt(pages);
  assert.ok(s.includes('【第 1 页｜00:00 出现】\n年度培训计划\n人力资源部'));
  assert.ok(s.includes('【第 6 页｜1:01:40 出现】'));
});

test('要点一条条出现的幻灯片：前一页的内容都在后一页里，就不重复给', () => {
  const s = forPrompt(pages);
  assert.ok(s.includes('【第 2 页｜00:12 出现】\n（内容都在第 3 页里，不重复列出）'));
  assert.ok(s.includes('管理培训 2 场'));
  assert.strictEqual(coveredBy('第一条\n第二条', '第一条\n第二条\n第三条'), true);
  assert.strictEqual(coveredBy('第一条\n第二条\n第四条\n第五条', '第一条\n第二条\n第三条'), false);
  assert.strictEqual(coveredBy('', '第一条'), false);
});

test('没认出字的页、翻回去的页都有说明', () => {
  const s = forPrompt(pages);
  assert.ok(s.includes('【第 4 页｜01:05 出现】\n（这一页没有认出文字，可能是图片或图表）'));
  assert.ok(s.includes('【第 5 页｜01:20 出现】\n（翻回第 1 页）'));
});

test('一页字太多、总量太多时会截短，并说明后面还有', () => {
  const long = [{ t: 0, text: '字'.repeat(5000) }];
  assert.ok(forPrompt(long).length < 3200);
  const many = Array.from({ length: 60 }, (_, i) => ({ t: i * 10, text: `第${i}页的内容` + '文'.repeat(2500) + i }));
  const s = forPrompt(many);
  assert.ok(s.length < 70000);
  assert.ok(/后面还有 \d+ 页/.test(s));
});

test('有画面时提示词里多出画面一节和相应的要求；没有时和原来一样', () => {
  const base = buildPrompt({ transcript: '[00:01] 说话人1：开会。' });
  assert.ok(!base.includes('投屏'));
  const withScreen = buildPrompt({ transcript: '[00:01] 说话人1：开会。', screen: forPrompt(pages) });
  assert.ok(withScreen.includes('===== 投屏画面开始 ====='));
  assert.ok(withScreen.includes('（投屏第 N 页）'));
  assert.ok(withScreen.indexOf('转写稿结束') < withScreen.indexOf('投屏画面开始'));
});

test('导出：一页一节', () => {
  const s = forExport(pages);
  assert.ok(s.includes('## 第 3 页（00:20）\n\n一、培训安排'));
  assert.ok(s.includes('## 第 5 页（01:20）\n\n（翻回第 1 页）'));
  assert.strictEqual(forExport([]), '（没有画面）');
});

console.log(`画面文字 ${n} 项全部通过`);
