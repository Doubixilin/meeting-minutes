'use strict';
// 识别结果“原地打转”的发现和修复。运行：node test/loops.test.js
// 例句都是编的。
const assert = require('assert');
const { findLoops, inspect, collapse, collapseText, fixLoops } = require('../src/engine/loops');

const tests = [];
function test(name, fn) { tests.push([name, fn]); }
const rep = (s, n) => s.repeat(n);
// 把一句话拆成“一个字一个时间”，标点并在前一个字后面（和识别模型给的格式一样）
function tokensOf(text) {
  const tokens = [];
  for (const c of text) { if ('，。！？、'.includes(c) && tokens.length) tokens[tokens.length - 1] += c; else tokens.push(c); }
  return { text, tokens, times: tokens.map((_, i) => i * 0.2) };
}

test('正常说话不算打转', () => {
  for (const s of [
    '对对对，好的好的，那就这样。', '我们看看这个方案，谢谢大家。', '这个这个，就是说，预算要再压一压。',
    '好的好的好的好的，没问题。', '哈哈哈哈哈，你说得对。', '一个一个来，不着急，慢慢慢慢地做。', '',
  ]) assert.strictEqual(inspect(s), null, s);
});

test('单个字连着八遍以上、词连着五遍以上：算打转', () => {
  assert.deepStrictEqual(findLoops('这个品种多的' + rep('对', 40)).map((l) => [l.unit, l.count]), [['对', 40]]);
  assert.deepStrictEqual(findLoops('请保安培训' + rep('这个', 30) + '。').map((l) => [l.unit, l.count]), [['这个', 30]]);
  assert.deepStrictEqual(findLoops(rep('差不多了', 6)).map((l) => [l.unit, l.count]), [['差不多了', 6]]);
  assert.strictEqual(findLoops('开头' + rep('你签了八二，', 9) + '结尾')[0].count >= 8, true);
});

test('中间夹着标点也认得出', () => {
  const l = findLoops('好的，' + rep('对，', 12) + '我同意。');
  assert.deepStrictEqual([l[0].unit, l[0].count], ['对', 12]);
});

test('号码、金额里连着的同一个数字不算', () => {
  for (const s of ['账号尾数是八八八八八八八八八', '一共是100000000000元', '编号零零零零零零零零幺', '12 12 12 12 12 12']) assert.strictEqual(inspect(s), null, s);
});

test('重复得厉害才值得重听；只多说几遍的不用', () => {
  assert.strictEqual(inspect('这个方案他是是是是是是是是同意的，后面还有很长一段正常的话要说完。').severe, false);
  assert.strictEqual(inspect('前面是正常的话，' + rep('对', 60)).severe, true);
  assert.strictEqual(inspect(rep('对', 9)).severe, true); // 整段只有重复：真正说的话多半丢了
});

test('压缩：单个字留三遍，词留两遍，其余的字不动', () => {
  assert.strictEqual(collapseText('这个品种多的' + rep('对', 40) + '然后包到一块。'), '这个品种多的对对对然后包到一块。');
  assert.strictEqual(collapseText('先培训' + rep('这个', 30) + '保安。'), '先培训这个这个保安。');
  assert.strictEqual(collapseText('好的，' + rep('对，', 12) + '我同意。'), '好的，对，对，对，我同意。');
  assert.strictEqual(collapseText('没有重复的话原样返回。'), '没有重复的话原样返回。');
});

test('压缩时逐字时间跟着删，字和时间仍然一一对上', () => {
  const r = tokensOf('先看预算，' + rep('对，', 20) + '金额是三百万。');
  const c = collapse(r);
  assert.strictEqual(c.text, '先看预算，对，对，对，金额是三百万。');
  assert.strictEqual(c.tokens.length, c.times.length);
  assert.strictEqual(c.tokens.join(''), c.text);
  // 留下来的字，时间还是它原来的时间
  const at = (list, ch) => list.times[list.tokens.findIndex((t) => t.startsWith(ch))];
  assert.strictEqual(at(c, '金'), at(r, '金'));
  assert.strictEqual(at(c, '先'), 0);
});

test('一个词被切成多个字的时间时也能压缩', () => {
  const r = tokensOf('请大家' + rep('这个', 10) + '看一下。');
  const c = collapse(r);
  assert.strictEqual(c.text, '请大家这个这个看一下。');
  assert.strictEqual(c.tokens.length, c.times.length);
});

test('字和时间对不上时只压缩文字，不留错位的时间', () => {
  const c = collapse({ text: '嗯' + rep('对', 30), tokens: ['嗯', '对'], times: [0, 1] });
  assert.strictEqual(c.text, '嗯对对对');
  assert.deepStrictEqual([c.tokens, c.times], [[], []]);
});

test('没有打转：原样返回，不去打扰另一个模型', async () => {
  const r = tokensOf('今天讨论三件事。');
  let called = 0;
  const out = await fixLoops(r, async () => { called++; return r; });
  assert.strictEqual(out, r);
  assert.strictEqual(called, 0);
});

test('重复得厉害：换另一个模型重听，用它的结果', async () => {
  const bad = tokensOf('这个品种多的' + rep('对', 80));
  const good = tokensOf('这个品种多放到一块，比如两个香菇一把油麦，包成套餐。');
  const out = await fixLoops(bad, async () => good);
  assert.strictEqual(out.text, good.text);
  assert.strictEqual(out.loop, 'redo');
  assert.strictEqual(out.tokens.length, out.times.length);
});

test('另一个模型没听出字、也在打转、或者出错：退回压缩', async () => {
  const bad = tokensOf('这个品种多的' + rep('对', 80));
  for (const redo of [async () => ({ text: '', tokens: [], times: [] }), async () => tokensOf(rep('嗯', 90)), async () => { throw new Error('模型没装'); }, async () => null, null]) {
    const out = await fixLoops(bad, redo);
    assert.strictEqual(out.text, '这个品种多的对对对');
    assert.strictEqual(out.loop, 'collapse');
  }
});

test('只多说了几遍：不重听，压缩就行', async () => {
  let called = 0;
  const out = await fixLoops(tokensOf('这个方案他是是是是是是是是是同意的，后面还有很长一段正常的话要说完。'), async () => { called++; return tokensOf('别的'); });
  assert.strictEqual(called, 0);
  assert.strictEqual(out.text, '这个方案他是是是同意的，后面还有很长一段正常的话要说完。');
  assert.strictEqual(out.loop, 'collapse');
});

test('另一个模型也轻微重复：压一压再用', async () => {
  const out = await fixLoops(tokensOf('开头' + rep('好的', 40)), async () => tokensOf('开头说完以后大家都说' + rep('好的', 6) + '然后散会，后面还讨论了下周的安排和分工。'));
  assert.strictEqual(out.text, '开头说完以后大家都说好的好的然后散会，后面还讨论了下周的安排和分工。');
  assert.strictEqual(out.loop, 'redo');
});

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('  ✓ ' + name); }
  console.log(`\n重复出字 ${tests.length} 项全部通过`);
})().catch((e) => { console.error(e); process.exit(1); });
