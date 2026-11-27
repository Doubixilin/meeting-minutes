'use strict';
// 评测打分的自测：node test/score.test.js
const assert = require('assert');
const { units, distance, score, parseRef, hungarian } = require('../eval/score');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('整理：标点、语气词、全角、大小写、中文数字', () => {
  assert.deepStrictEqual(units('嗯，ＯＣＲ工具 用了百分之八十五。'), ['ocr', '工', '具', '用', '了', '8', '5', '%']);
  assert.deepStrictEqual(units('Hello World'), ['hello', 'world']);
  assert.deepStrictEqual(units('两千三百万元'), units('2300万元'));
});

check('编辑距离', () => {
  assert.strictEqual(distance([...'今天开会'], [...'今天开会']), 0);
  assert.strictEqual(distance([...'今天开会'], [...'金天开会了']), 2);
  assert.strictEqual(distance([], [...'abc']), 3);
});

check('错字率和错误位置', () => {
  const r = score([{ speaker: 'A', text: '数据看板推迟到十二月十二号上线' }], [{ speaker: '1', text: '数据看版推迟到12月12号上线了' }]);
  assert.strictEqual(r.sub, 1); assert.strictEqual(r.ins, 1); assert.strictEqual(r.del, 0);
  assert.strictEqual(r.spans[0].ref, '板'); assert.strictEqual(r.spans[0].hyp, '版');
});

check('带人错字率：文字全对但人分错', () => {
  const ref = [{ speaker: '张', text: '我们开始开会' }, { speaker: '李', text: '好的没问题' }];
  const same = score(ref, [{ speaker: '1', text: '我们开始开会' }, { speaker: '2', text: '好的没问题' }]);
  assert.strictEqual(same.cer, 0); assert.strictEqual(same.cpcer, 0);
  assert.deepStrictEqual(same.speakerMap, { 张: '1', 李: '2' });
  const merged = score(ref, [{ speaker: '1', text: '我们开始开会' }, { speaker: '1', text: '好的没问题' }]);
  assert.strictEqual(merged.cer, 0);
  assert.ok(Math.abs(merged.cpcer - 10 / 11) < 1e-9); // “好的没问题”在张那里算多出来，在李那里算漏掉
  assert.strictEqual(merged.hypSpeakers, 1);
});

check('匈牙利算法', () => {
  assert.deepStrictEqual(hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]]), [1, 0, 2]);
});

check('专有名词命中', () => {
  const r = score([{ speaker: 'A', text: '蓝鲸平台和蓝鲸平台都提到了' }], [{ speaker: 'A', text: '蓝京平台和蓝鲸平台都提到了' }], { terms: ['蓝鲸平台'] });
  assert.strictEqual(r.terms.total, 2); assert.strictEqual(r.terms.hit, 1);
});

check('读标准答案', () => {
  const p = parseRef('# 注释\n[00:12] 张三：你好。\n李四: 好的\n\n没标人的一行\n[01:02:03] 王五：【对|队】的');
  assert.strictEqual(p.lines.length, 4);
  assert.deepStrictEqual(p.lines.map((l) => l.speaker), ['张三', '李四', '未标注', '王五']);
  assert.strictEqual(p.lines[0].text, '你好。');
  assert.strictEqual(p.pending, 1);
});

let bad = 0;
for (const [name, fn] of checks) {
  try { fn(); } catch (e) { bad++; console.log(`✗ ${name}\n    ${e.message}`); }
}
console.log(bad ? `${bad} 个不通过，共 ${checks.length} 个` : `全部通过（${checks.length} 个）`);
process.exit(bad ? 1 : 0);
