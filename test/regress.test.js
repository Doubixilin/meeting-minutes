'use strict';
// 丢句、改义类缺陷的回归测试（不需要模型）：node test/regress.test.js
// 每一条都对应一个真实出过的问题，说明见各段注释。
const { isEcho, dropEcho } = require('../src/engine/transcribe');
const { stripPunct, joinLetters, numbersIn } = require('../src/engine/asr');
const { itn } = require('../src/engine/itn');

let bad = 0; let total = 0;
function eq(name, got, want) {
  total++;
  const a = JSON.stringify(got); const b = JSON.stringify(want);
  if (a !== b) { bad++; console.log(`✗ ${name}\n    期望 ${b}\n    得到 ${a}`); }
}

// ---- 去回声：外放时现场麦克风会把线上的话再录一遍，要删重复；但真话一句都不能删 ----
eq('否定不是回声', isEcho('不同意退款', '同意退款'), false);
eq('多出来的后半句不是回声', isEcho('同意延期，但预算不变', '同意延期'), false);
eq('数字不同不是回声', isEcho('预算是300万元', '预算是200万元'), false);
eq('中文数字不同不是回声', isEcho('周四凌晨两点操作', '周四凌晨三点操作'), false);
eq('短句一字不差才算回声', isEcho('好', '好'), true);
eq('短句不一样不算', isEcho('好', '好的'), false);
eq('只差标点是回声', isEcho('我们先把索引加上再压测一次', '我们先把索引加上，再压测一次。'), true);
eq('个别字听错仍是回声', isEcho('加索引本身很快一天就够但是要在凌晨做', '加索引本身很快，一天就够，但是要在凌晨做，因为会锁表'), true);
eq('内容不相干不是回声', isEcho('这个事情我来跟进一下', '培训时间暂定十二月十五号'), false);
{
  const all = [
    { track: 1, start: 9.0, end: 9.5, text: '同意退款' },
    { track: 0, start: 10.0, end: 11.0, text: '不同意退款' },
    { track: 1, start: 20.0, end: 23.0, text: '下周三之前把方案发给大家' },
    { track: 0, start: 20.3, end: 23.2, text: '下周三之前把方案发给大家。' },
  ];
  dropEcho(all);
  eq('整段去回声：保留反对意见，删掉真正的重复', all.map((s) => `${s.track}:${s.text}`), ['1:同意退款', '0:不同意退款', '1:下周三之前把方案发给大家']);
}

// ---- 补标点前要先去掉旧标点，但数字里的小数点、千分位、冒号不是标点 ----
eq('小数点保留', stripPunct(['公司报价为', '3', '.', '5', '万元', '，', '请财务确认', '。']).join(''), '公司报价为3.5万元请财务确认');
eq('版本号和千分位保留', stripPunct(['升级到', '2.1', '版，', '共', '1,200', '元。']).join(''), '升级到2.1版共1,200元');
eq('时间里的冒号保留', stripPunct(['会议', '14:30', '开始', '。']).join(''), '会议14:30开始');
eq('句末的点照常去掉', stripPunct(['OK', '.', ' Let', "'s", ' go', '.']).join(''), "OK Let's go");
eq('数值核对能发现小数点丢失', numbersIn('报价为3.5万元') === numbersIn('报价为35万元'), false);

// ---- 英文：只合并逐个字母拼读的缩写，单词之间的空格不能吃掉 ----
eq('拼读的缩写合并', joinLetters(['O', ' C', ' R', '工具']).join(''), 'OCR工具');
eq('两个字母的缩写', joinLetters(['用', 'A', ' I', '做摘要']).join(''), '用AI做摘要');
eq('正常单词不合并', joinLetters(['and', ' I', ' think']).join(''), 'and I think');
eq('单词后面的单个字母不合并', joinLetters(['plan', ' B']).join(''), 'plan B');

// ---- 数字转换：报时不是小数 ----
eq('几点几分是时间', itn('下午三点五分开会'), '下午三点五分开会');
eq('时段词后面是时间', itn('早上九点二到会议室'), '早上九点二到会议室');
eq('金额小数照常转', itn('公司报价为三点五万元'), '公司报价为3.5万元');
eq('分钟是时长不是报时', itn('平均响应时间是三点五分钟'), '平均响应时间是3.5分钟');
eq('秒照常转', itn('平均响应时间是三点二秒'), '平均响应时间是3.2秒');

console.log(bad ? `${bad} 个不通过，共 ${total} 个` : `全部通过（${total} 个）`);
process.exit(bad ? 1 : 0);
