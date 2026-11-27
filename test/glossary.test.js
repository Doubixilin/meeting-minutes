'use strict';
// 名词表：整理、导入导出、交给 AI 和识别模型的写法。运行：node test/glossary.test.js
const assert = require('assert');
const g = require('../src/engine/glossary');

let n = 0;
function test(name, fn) { fn(); n++; console.log('  ✓ ' + name); }

test('随手写的文字：顿号、逗号、换行都能分开，重复的只留一个', () => {
  const list = g.parseText('蓝鲸平台、王总，结算中心\n王总; 蓝鲸平台\n\n  ');
  assert.deepStrictEqual(list.map((e) => e.t), ['蓝鲸平台', '王总', '结算中心']);
});

test('“正确写法：听错的写法”这样的一行，记成常被听成', () => {
  const list = g.parseText('基站：鸡蛋、机上\n闸机=杂技/炸鸡\n信标');
  assert.deepStrictEqual(list, [{ t: '基站', k: '', a: '鸡蛋、机上' }, { t: '闸机', k: '', a: '杂技、炸鸡' }, { t: '信标', k: '', a: '' }]);
});

test('整理：去掉空的、太长的截短、类别不认识的清空、“常被听成”里和自己一样的去掉', () => {
  const list = g.normalize([{ t: ' 张三 ', k: '人名', a: '章三、张三' }, { t: '' }, { t: '甲'.repeat(50), k: '瞎写' }, '李四']);
  assert.strictEqual(list.length, 3);
  assert.deepStrictEqual(list[0], { t: '张三', k: '人名', a: '章三' });
  assert.strictEqual(list[1].t.length, 30);
  assert.strictEqual(list[1].k, '');
  assert.deepStrictEqual(list[2], { t: '李四', k: '', a: '' });
});

test('同一个词出现两次：合并，不丢信息', () => {
  const list = g.normalize([{ t: '基站', a: '鸡蛋' }, { t: '基站', k: '术语', a: '机上', hot: true }]);
  assert.deepStrictEqual(list, [{ t: '基站', k: '术语', a: '鸡蛋、机上', hot: true }]);
});

test('导出再导入，内容不变（含逗号、引号、换行这些特殊字符）', () => {
  const src = g.normalize([{ t: '基站', k: '术语', a: '鸡蛋、机上', hot: true }, { t: 'A,B "公司"', k: '单位', a: '' }, { t: '王总', k: '人名', a: '汪总' }]);
  const csv = g.toCsv(src);
  assert.ok(csv.startsWith('﻿名词,类别,常被听成,重点\r\n'));
  assert.deepStrictEqual(g.parseFile('名词表.csv', csv), src);
});

test('导入表格：有表头时按表头找列，列的顺序可以不一样；没有表头就按固定顺序', () => {
  assert.deepStrictEqual(g.parseFile('a.csv', '类别,名词\n术语,信标\n人名,王总\n'), [{ t: '信标', k: '术语', a: '' }, { t: '王总', k: '人名', a: '' }]);
  assert.deepStrictEqual(g.parseFile('a.csv', '信标,术语,新标\n王总\n'), [{ t: '信标', k: '术语', a: '新标' }, { t: '王总', k: '', a: '' }]);
  assert.deepStrictEqual(g.parseFile('a.tsv', '名词\t类别\n信标\t术语\n'), [{ t: '信标', k: '术语', a: '' }]);
});

test('导入 JSON 和纯文本', () => {
  assert.deepStrictEqual(g.parseFile('a.json', '["信标", {"名词":"王总","类别":"人名","常被听成":"汪总"}]').map((e) => e.t + '|' + e.k + '|' + e.a), ['信标||', '王总|人名|汪总']);
  assert.deepStrictEqual(g.parseFile('a.txt', '信标、王总\n基站：鸡蛋').map((e) => e.t), ['信标', '王总', '基站']);
  assert.throws(() => g.parseFile('a.json', '不是 JSON'));
});

test('并入现有的名词表：新的加在后面，已有的只补充、不覆盖', () => {
  const base = [{ t: '基站', k: '术语', a: '鸡蛋' }, { t: '王总', k: '', a: '' }];
  const r = g.merge(base, [{ t: '基站', k: '其他', a: '机上' }, { t: '王总', k: '人名' }, { t: '信标' }, { t: '基站' }]);
  assert.strictEqual(r.added, 1); assert.strictEqual(r.updated, 2);
  assert.deepStrictEqual(r.list, [{ t: '基站', k: '术语', a: '鸡蛋、机上' }, { t: '王总', k: '人名', a: '' }, { t: '信标', k: '', a: '' }]);
  assert.deepStrictEqual(base[0].a, '鸡蛋', '原来的那份不能被改动');
});

test('给 AI 的写法：按类别分行，带上常被听成', () => {
  const text = g.forPrompt([{ t: '王总', k: '人名', a: '汪总' }, { t: '基站', k: '术语', a: '鸡蛋、机上' }, { t: '信标', k: '术语' }, { t: '北辰项目' }]);
  assert.strictEqual(text, '人名：王总（常被听成：汪总）\n术语：基站（常被听成：鸡蛋、机上）、信标\n未分类：北辰项目');
  assert.strictEqual(g.forPrompt([]), '');
});

test('给识别模型的重点词：最多 8 个，标了重点的优先', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ t: '词' + i }));
  assert.strictEqual(g.hotwords(many).length, 8);
  assert.deepStrictEqual(g.hotwords(many).slice(0, 2), ['词0', '词1']);
  many[20].hot = true; many[25].hot = true;
  assert.deepStrictEqual(g.hotwords(many), ['词20', '词25']);
  assert.deepStrictEqual(g.hotwords([]), []);
});

console.log(`名词表 ${n} 项全部通过`);
