'use strict';
const assert = require('node:assert/strict');
const { listDoubts, resolveDoubt } = require('../src/engine/minute-doubts');
const { layout } = require('../src/engine/formal');
const fs = require('node:fs');
const vm = require('node:vm');

const minutes = '# 例会\r\n- 负责人：**张三**（存疑）。\r\n- 负责人：**张三（存疑）**。\r\n| 预算 | 日期 |\r\n|---|---|\r\n| 1,200.50 万元 (存疑) | 周五（存疑） |';
const items = listDoubts(minutes);
assert.deepEqual(items.map((item) => item.text), ['张三', '张三', '1,200.50 万元', '周五']);
for (const item of items) {
  assert.equal(resolveDoubt(minutes, item.markerStart, item.text), minutes.slice(0, item.markerStart) + minutes.slice(item.markerEnd));
}
assert.equal(resolveDoubt(minutes, items[1].markerStart, '李四'), minutes.replace('**张三（存疑）**', '**李四**'));
assert.equal(resolveDoubt(minutes, items[3].markerStart, '周六'), minutes.replace('周五（存疑）', '周六'));
assert.throws(() => resolveDoubt(minutes, -1, '李四'), /已经变化/);
assert.equal(layout({ topic: '进度存疑', body: '负责人 (存疑)' }).doubts, 1);

function edit(source, value, index = 0) {
  return resolveDoubt(source, listDoubts(source)[index].markerStart, value);
}
assert.equal(edit('负责人：（存疑）张三，待通知。', '李四'), '负责人：李四，待通知。');
assert.equal(edit('（存疑）', '待核对'), '待核对');
assert.equal(edit('负责人：张三（存疑）与张三（存疑）', '与李四', 1), '负责人：张三（存疑）与李四');
assert.equal(edit('时间为 12:30。（存疑）', '时间为 12:45'), '时间为 12:45。');
assert.equal(edit('| 甲（存疑） | 乙 |', '甲|丙'), '| 甲\\|丙 | 乙 |');
const table = '| 甲\\|丙（存疑） | 乙 |';
assert.equal(listDoubts(table)[0].text, '甲\\|丙');
assert.equal(edit(table, '甲\\|丙'), '| 甲\\|丙 | 乙 |');
assert.throws(() => edit('| 甲（存疑） | 乙 |', '两\n行'), /单元格/);
assert.deepEqual(listDoubts('这个结论仍然存疑。'), []);
// 核对按钮来自渲染后的表格或粗体，但必须指向原稿中的同一个标记。
const window = { minuteDoubts: { listDoubts } };
vm.runInNewContext(fs.readFileSync(require.resolve('../src/ui/markdown'), 'utf8'), { window });
const doc = minutes.replace('1,200.50 万元', 'A\\|B');
const html = window.md.render(doc);
assert.deepEqual([...html.matchAll(/data-marker-start="(\d+)"/g)].map((m) => Number(m[1])), listDoubts(doc).map((d) => d.markerStart));
assert.ok(html.includes('<td>A|B'));
console.log('逐处核对、重复标记、旧稿和 Markdown 格式均通过');
