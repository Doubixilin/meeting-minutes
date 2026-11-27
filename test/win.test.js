'use strict';
// Windows 上经 cmd.exe 启动 .cmd 工具时的参数引号。在哪个系统上跑结果都一样。
const assert = require('assert');
const { winQuote } = require('../src/engine/summarize');

const cases = [
  ['exec', 'exec'],
  ['-', '-'],
  ['', '""'],
  ['gpt-5.6', 'gpt-5.6'],
  ['C:\\Users\\a\\x.md', 'C:\\Users\\a\\x.md'],
  // 带空格的路径和提示语要整体加引号
  ['C:\\Users\\A B\\task.md', '"C:\\Users\\A B\\task.md"'],
  ['请完整阅读 task.md，按要求完成。', '"请完整阅读 task.md，按要求完成。"'],
  // 参数里自带引号：前面加反斜杠
  ['model_reasoning_effort="medium"', '"model_reasoning_effort=\\"medium\\""'],
  // 以反斜杠结尾又要加引号：反斜杠翻倍，否则会把收尾的引号吃掉
  ['C:\\Users\\A B\\', '"C:\\Users\\A B\\\\"'],
  // & | < > 这些在 cmd 里有特殊含义，必须包在引号里
  ['a&b', '"a&b"'],
  ['a|b', '"a|b"'],
];
let n = 0;
for (const [input, want] of cases) { assert.strictEqual(winQuote(input), want, JSON.stringify(input)); n++; }
console.log(`参数引号：全部通过（${n} 个）`);
