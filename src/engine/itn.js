'use strict';
// 把口语里的中文数字写成阿拉伯数字：“三千五百二十七万元” → “3527万元”，“百分之七十二” → “72%”。
// 原则是宁可少转、不可错转：“一些”“第一”“统一”“十分重要”“千万别”这类不是数量的一律不动。
const DIG = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT = { 十: 10, 百: 100, 千: 1000 };
const NUM = '零〇一二两三四五六七八九十百千';
const RUN = new RegExp(`[${NUM}]+`, 'g');

/** 解析不含“万、亿”的一段（最大九千九百九十九），解析不了返回 null */
function small(s) {
  if (!s) return null;
  let total = 0; let cur = null; let lastUnit = 10000;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c in DIG) {
      if (cur !== null) return null; // 连着两个数字，如“三四”“二七”，不是这种写法
      cur = DIG[c];
    } else if (c in UNIT) {
      const u = UNIT[c];
      if (u >= lastUnit) return null; // 单位必须从大到小
      if (cur === null) { if (c !== '十' || total) return null; cur = 1; } // “十五”可以，“百五”不行
      if (cur === 0) return null;
      total += cur * u; cur = null; lastUnit = u;
    } else return null;
  }
  if (cur !== null) {
    // “一千八”口语里是 1800，“三百五”是 350
    const prev = s[s.length - 2];
    if (prev in UNIT && UNIT[prev] >= 100) total += cur * (UNIT[prev] / 10);
    else total += cur;
  }
  return total;
}

/** 纯数字串逐位读：“二七”→“27”，“二零二六”→“2026” */
function digits(s) {
  let out = '';
  for (const c of s) { if (!(c in DIG)) return null; out += DIG[c]; }
  return out;
}

const hasUnit = (s) => /[十百千]/.test(s);

function convertRun(run, before, after) {
  if (before === '几' || after[0] === '几') return run; // 十几、几十
  if (before === '第' && run.length === 1) return run;
  // 年份、编号：纯数字两位以上，后面是“年”
  if (!hasUnit(run)) {
    if (run.length >= 2 && /^年/.test(after)) { const d = digits(run); return d === null ? run : d; }
    // 单个数字：只在明确的量词前才转
    if (run.length === 1) {
      if (/^(月份|月底|月初|月中|号线|季度)/.test(after) || (/^[月号日]/.test(after) && !/^(月亮|月光|号召|号称|日常|日子|日期|日本|日后|日益|日前|日报|日志|日程|日用)/.test(after))) return String(DIG[run]);
      if (/^(万|亿)/.test(after) && run !== '一' && !/^(万一|万分|亿万)/.test(after)) return String(DIG[run]);
      // “从10分钟缩短到三分钟”这种要统一成数字；“一”歧义太多（有一天、一块儿），不在此列
      if (run !== '一' && /^(分钟|小时|秒钟|倍|块钱|元)/.test(after)) return String(DIG[run]);
      if (/^(万|亿)[元块多左]/.test(after) || /^(万|亿)(的|，|。|、)/.test(after)) return String(DIG[run]);
      return run;
    }
    return run; // “三四个”“一两页”
  }
  if (run === '十' && /^分(?!钟)/.test(after)) return run; // 十分重要
  if (/^[百千]/.test(run)) return run; // 千万别、百分之（另行处理）
  const v = small(run);
  if (v === null || v < 10) return run;
  return String(v);
}

function itn(text) {
  let t = String(text || '');
  if (!/[零〇一二两三四五六七八九十百千]/.test(t)) return t;
  // 百分之八十五 → 85%
  t = t.replace(new RegExp(`百分之([${NUM}]+)(点([零〇一二两三四五六七八九]+))?`, 'g'), (m, a, _b, frac) => {
    const v = a === '百' ? 100 : small(a);
    if (v === null) return m;
    const f = frac ? digits(frac) : null;
    return v + (f ? '.' + f : '') + '%';
  });
  // 小数：十二点四 → 12.4（后面跟着“十百千”的是报时，如“十点二十”，不动）
  t = t.replace(new RegExp(`([${NUM}]+)点([零〇一二两三四五六七八九]+)(?![十百千])`, 'g'), (m, a, frac, offset, whole) => {
    // “一点一点”“有一点二”里的“一点”是“一些”的意思：整数部分只有一个“一”时，后面必须紧跟单位才算小数
    const next = whole.slice(offset + m.length, offset + m.length + 2);
    if (a === '一' && !/^[万亿倍个元块%米吨公千小天年分秒度]/.test(next)) return m;
    // 报时：“三点五分”“下午两点一刻”“早上九点二”。后面是“分”（不是“分钟”）或前面有时段词，都按时间处理，不转
    if (/^分(?!钟)/.test(next)) return m;
    if (/(上午|下午|早上|晚上|中午|凌晨|傍晚|今早|今晚|明早|明晚)$/.test(whole.slice(Math.max(0, offset - 2), offset))) return m;
    const v = hasUnit(a) ? small(a) : (a.length === 1 ? DIG[a] : null);
    const f = digits(frac);
    return v === null || v === undefined || f === null ? m : `${v}.${f}`;
  });
  // 整数部分
  let out = ''; let last = 0;
  for (const m of t.matchAll(RUN)) {
    const before = m.index > 0 ? t[m.index - 1] : '';
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 4);
    out += t.slice(last, m.index) + convertRun(m[0], before, after);
    last = m.index + m[0].length;
  }
  return out + t.slice(last);
}

module.exports = { itn };
