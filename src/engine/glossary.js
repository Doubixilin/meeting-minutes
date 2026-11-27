'use strict';
// 名词表：人名、单位、产品名、行业术语。两个用处：
//   1. 写纪要时交给 AI，把识别成近音字的词改回正确写法（主要用处，词多也没关系）
//   2. 可选：把其中几个“重点词”直接告诉识别模型（只能给几个，见 hotwords 的说明）
// 每一条：{ t 名词, k 类别, a 常被听成什么（顿号分开）, hot 是不是重点词 }
// 不依赖 Electron，纯函数，方便测试。

const KINDS = ['人名', '单位', '产品', '术语', '其他'];
const MAX_TERMS = 1000;
const MAX_LEN = 30;
// 识别模型一次能看的内容有限（512 个单位，声音和提示词合用）。提示的词一多，声音就被截掉一截，整句整句地丢：
// 实测一段两小时的会议，给 43 个词丢了约四成的字，给 8 个词基本不丢。所以最多只给 8 个。
const MAX_HOT = 8;

const SEP = /[\n\r、，,;；\t]+/;
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const aliasList = (a) => [...new Set(String(a ?? '').split(/[\n\r、，,;；/|\t]+/).map(clean).filter(Boolean))];

/** 整理一份名词表：去空、去重（同名的合并“常被听成”）、限制长度和数量 */
function normalize(list) {
  const out = []; const seen = new Map();
  for (const x of Array.isArray(list) ? list : []) {
    const e = typeof x === 'string' ? { t: x } : x || {};
    const t = clean(e.t ?? e.term ?? e['名词']).slice(0, MAX_LEN);
    if (!t) continue;
    const k = KINDS.includes(clean(e.k ?? e.kind ?? e['类别'])) ? clean(e.k ?? e.kind ?? e['类别']) : '';
    const a = aliasList(e.a ?? e.alias ?? e['常被听成']).filter((w) => w !== t);
    const hot = e.hot === true || /^(1|true|是|y|yes|★|重点)$/i.test(clean(e.hot ?? e['重点']));
    const old = seen.get(t);
    if (old) {
      old.a = [...new Set([...aliasList(old.a), ...a])].join('、');
      if (!old.k && k) old.k = k;
      if (hot) old.hot = true;
      continue;
    }
    if (out.length >= MAX_TERMS) break;
    const item = { t, k, a: a.join('、'), ...(hot ? { hot: true } : {}) };
    seen.set(t, item); out.push(item);
  }
  return out;
}

/** 一段随手写的文字 → 名词表。用顿号、逗号、分号或换行分开；一行里写“基站：鸡蛋、机上”表示基站常被听成鸡蛋、机上 */
function parseText(text) {
  const out = [];
  for (const line of String(text ?? '').split(/[\n\r]+/)) {
    const m = /^\s*([^:：=]{1,40})[:：=]\s*(.+)$/.exec(line);
    if (m && !SEP.test(m[1])) out.push({ t: m[1], a: m[2] });
    else for (const w of line.split(SEP)) out.push({ t: w });
  }
  return normalize(out);
}

// ---------- 导入导出 ----------
function csvCell(s) { const v = String(s ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
/** 导出成表格文件（CSV，Excel 和 WPS 都能直接打开；开头的标记是为了让 Excel 认出中文） */
function toCsv(list) {
  const rows = [['名词', '类别', '常被听成', '重点']];
  for (const e of normalize(list)) rows.push([e.t, e.k, e.a, e.hot ? '是' : '']);
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  const s = String(text).replace(/^﻿/, '');
  const delim = s.split(/\r?\n/)[0].includes('\t') && !s.split(/\r?\n/)[0].includes(',') ? '\t' : ',';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
    if (c === '"' && cur === '') q = true;
    else if (c === delim) { row.push(cur); cur = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; rows.push(row); row = []; } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => clean(x)));
}
/**
 * 读一个要导入的文件。认三种：
 *   表格（.csv / .tsv）：第一行可以是表头（名词、类别、常被听成、重点），没有表头就按这个顺序
 *   .json：一串名词，或一串 { 名词, 类别, 常被听成 }
 *   其他（.txt 等）：随手写的文字，见 parseText
 */
function parseFile(name, text) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const body = String(text ?? '').replace(/^﻿/, '');
  if (ext === 'json') {
    const data = JSON.parse(body);
    return normalize(Array.isArray(data) ? data : data.terms || data['名词表'] || []);
  }
  if (ext === 'csv' || ext === 'tsv') {
    const rows = parseCsv(body);
    if (!rows.length) return [];
    const head = rows[0].map(clean);
    const col = (names) => head.findIndex((h) => names.includes(h));
    // “术语”不能算名词那一列的表头：它同时是一种类别，没有表头的文件第一行就可能有它
    let it = col(['名词', '名称', '词条', 'term']); let ik = col(['类别', '分类', 'kind']); let ia = col(['常被听成', '误写', '别名', 'alias']); let ih = col(['重点', 'hot']);
    let data = rows.slice(1);
    if (it < 0) { it = 0; ik = 1; ia = 2; ih = 3; data = rows; } // 没有表头
    return normalize(data.map((r) => ({ t: r[it], k: ik >= 0 ? r[ik] : '', a: ia >= 0 ? r[ia] : '', hot: ih >= 0 ? r[ih] : '' })));
  }
  return parseText(body);
}

/** 把新来的一批并进现有的名词表。返回 { list, added 新增几个, updated 补充了几个 } */
function merge(base, incoming) {
  const list = normalize(base).map((e) => ({ ...e })); const index = new Map(list.map((e) => [e.t, e]));
  let added = 0; let updated = 0;
  for (const e of normalize(incoming)) {
    const old = index.get(e.t);
    if (!old) { if (list.length >= MAX_TERMS) break; const c = { ...e }; list.push(c); index.set(c.t, c); added++; continue; }
    const a = [...new Set([...aliasList(old.a), ...aliasList(e.a)])].join('、');
    const k = old.k || e.k; const hot = old.hot || e.hot;
    if (a !== old.a || k !== old.k || !!hot !== !!old.hot) { old.a = a; old.k = k; if (hot) old.hot = true; updated++; }
  }
  return { list, added, updated };
}

// ---------- 怎么用 ----------
/** 写进给 AI 的提示词里：按类别列出，带上“常被听成” */
function forPrompt(list) {
  const terms = normalize(list);
  if (!terms.length) return '';
  const one = (e) => e.t + (e.a ? `（常被听成：${e.a}）` : '');
  const lines = [];
  for (const k of [...KINDS, '']) {
    const part = terms.filter((e) => e.k === k);
    if (part.length) lines.push((k || '未分类') + '：' + part.map(one).join('、'));
  }
  return lines.join('\n');
}

/** 告诉识别模型的重点词：标了“重点”的优先，最多 MAX_HOT 个；一个都没标就取最前面的几个 */
function hotwords(list) {
  const terms = normalize(list).filter((e) => e.t.length <= 20);
  const hot = terms.filter((e) => e.hot);
  return (hot.length ? hot : terms).slice(0, MAX_HOT).map((e) => e.t);
}

module.exports = { KINDS, MAX_HOT, MAX_TERMS, normalize, parseText, parseFile, toCsv, merge, forPrompt, hotwords };
