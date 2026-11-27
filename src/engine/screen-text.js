'use strict';
// 把录屏里每一页认出的字，整理成给 AI 写纪要用的、和给人导出用的文字。
const PAGE_MAX = 3000; // 一页最多给 AI 这么多字（密密麻麻的文档页会很长）
const TOTAL_MAX = 60000;

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
}

const lineSet = (text) => new Set(String(text || '').split('\n').map((l) => l.replace(/\s+/g, '')).filter((l) => l.length > 1));

/**
 * 这一页的内容是不是都在后一页里（要点一条条出现的幻灯片：后一页比前一页多一行）。
 * 是的话前一页就不用再给 AI 看一遍。
 */
function coveredBy(a, b) {
  const A = lineSet(a); const B = lineSet(b);
  if (!A.size || B.size < A.size) return false;
  let hit = 0;
  for (const l of A) if (B.has(l)) hit++;
  return hit / A.size >= 0.85;
}

/** 给 AI 的：按出现时间列出每一页的文字。没有可用内容时返回空字符串 */
function forPrompt(pages) {
  if (!Array.isArray(pages) || !pages.some((p) => p.same === undefined && (p.text || '').trim())) return '';
  const out = []; let total = 0; let left = 0;
  pages.forEach((p, i) => {
    if (total > TOTAL_MAX) { left++; return; }
    const head = `【第 ${i + 1} 页｜${fmtTime(p.t)} 出现】`;
    let body;
    if (p.same !== undefined) body = `（翻回第 ${p.same + 1} 页）`;
    else {
      const text = (p.text || '').trim();
      const next = pages.slice(i + 1).find((q) => q.same === undefined);
      if (!text) body = '（这一页没有认出文字，可能是图片或图表）';
      else if (next && coveredBy(text, next.text)) body = `（内容都在第 ${pages.indexOf(next) + 1} 页里，不重复列出）`;
      else body = text.length > PAGE_MAX ? text.slice(0, PAGE_MAX) + '\n（这一页字很多，后面的省略）' : text;
    }
    out.push(head + '\n' + body);
    total += body.length;
  });
  if (left) out.push(`（后面还有 ${left} 页，篇幅所限没有列出）`);
  return out.join('\n\n');
}

/** 给人导出的：Markdown，一页一节 */
function forExport(pages) {
  if (!Array.isArray(pages) || !pages.length) return '（没有画面）';
  return pages.map((p, i) => {
    const head = `## 第 ${i + 1} 页（${fmtTime(p.t)}）`;
    if (p.same !== undefined) return `${head}\n\n（翻回第 ${p.same + 1} 页）`;
    return `${head}\n\n${(p.text || '').trim() || '（没有认出文字）'}`;
  }).join('\n\n');
}

module.exports = { forPrompt, forExport, coveredBy, fmtTime };
