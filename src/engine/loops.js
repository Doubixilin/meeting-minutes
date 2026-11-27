'use strict';
// 识别模型“原地打转”：高精度模型（Fun-ASR-Nano）偶尔会卡在一个词上一直重复，
// 一段十几秒的话变成几百个“对”或“这个”，后面真正说的内容就丢了。
// 这里负责发现这种段落并修好：
//   重复得厉害的：把这一段声音交给另一个模型（SenseVoice，不会打转）重新听一遍
//   只多说了几遍的：把重复的部分压到两三遍，其余原样保留
// 做法是拿四场有人工逐字稿的公开会议比出来的：重新听一遍比“只压缩”和“原样留着”都更接近人工稿。
// 不依赖 Electron，纯函数，方便测试。

const PUNCT = '，。！？、；：,.!?;:';
const skip = (c) => PUNCT.includes(c) || /\s/.test(c);
const bareChars = (text) => [...String(text || '')].filter((c) => !skip(c));
// 全是数字的不算打转：号码、金额里连着的同一个数字是内容本身
const DIGITS = /^[0-9０-９零〇一二两三四五六七八九十百千万亿幺点.]+$/;

const MAX_UNIT = 8; // 最长按 8 个字一组找重复（“八二你签了”这种）
const need = (unitLen) => (unitLen === 1 ? 8 : 5); // 单个字连着 8 遍、词连着 5 遍以上才算
const keepOf = (unitLen) => (unitLen === 1 ? 3 : 2); // 压缩时留几遍：“对对对”“就是就是”

/**
 * 找出一段文字里原地打转的部分。位置按“去掉标点和空格以后的字”算。
 * @returns {{unit:string, count:number, at:number, len:number}[]} 互不重叠，按位置排序
 */
function findLoops(text) {
  const s = bareChars(text);
  const found = [];
  for (let L = 1; L <= MAX_UNIT; L++) {
    let i = L;
    while (i < s.length) {
      let m = 0;
      while (i + m < s.length && s[i + m] === s[i + m - L]) m++;
      const count = Math.floor((m + L) / L);
      if (count >= need(L)) {
        const unit = s.slice(i - L, i).join('');
        if (!DIGITS.test(unit)) found.push({ unit, count, at: i - L, len: count * L });
        i += m + 1;
      } else i += Math.max(1, m);
    }
  }
  // 同一串会被不同的组长各找到一次（“对”×12 也是“对对”×6）：留组最短的那个
  found.sort((a, b) => [...a.unit].length - [...b.unit].length || a.at - b.at);
  const out = [];
  for (const f of found) if (!out.some((o) => f.at < o.at + o.len && o.at < f.at + f.len)) out.push(f);
  return out.sort((a, b) => a.at - b.at);
}

/**
 * 这段文字打转得有多厉害。
 * @returns {null | {loops:object[], extra:number, severe:boolean}} extra：比“留两三遍”多出来的字数
 */
function inspect(text) {
  const loops = findLoops(text);
  if (!loops.length) return null;
  const total = bareChars(text).length;
  let extra = 0; let covered = 0;
  for (const l of loops) { const u = [...l.unit].length; extra += l.len - keepOf(u) * u; covered += l.len; }
  // 多出十几个字，或者整段大半都是重复：模型多半已经把后面的内容丢了，值得重新听
  return { loops, extra, severe: extra >= 12 || covered * 2 >= total };
}

/** 要删掉的字的位置（去掉标点后的序号） */
function cutSet(loops) {
  const cut = new Set();
  for (const l of loops) { const u = [...l.unit].length; for (let k = l.at + keepOf(u) * u; k < l.at + l.len; k++) cut.add(k); }
  return cut;
}

/** 只有文字、没有逐字时间时的压缩 */
function collapseText(text) {
  let t = String(text || '');
  for (let round = 0; round < 6; round++) {
    const loops = findLoops(t);
    if (!loops.length) break;
    const cut = cutSet(loops);
    let pos = 0; let out = ''; let dropping = false;
    for (const c of t) {
      if (skip(c)) { if (!dropping) out += c; continue; } // 被删掉的字后面跟着的标点一起删
      dropping = cut.has(pos++);
      if (!dropping) out += c;
    }
    t = out;
  }
  return t;
}

/**
 * 把重复的部分压到两三遍，逐字时间跟着一起删，保证字和时间还能一一对上。
 * @param {{text:string, tokens?:string[], times?:number[]}} r
 */
function collapse(r) {
  const tokens = r.tokens || []; const times = r.times || [];
  const aligned = tokens.length > 0 && tokens.length === times.length && bareChars(tokens.join('')).join('') === bareChars(r.text).join('');
  if (!aligned) return { text: collapseText(r.text), tokens: [], times: [] };
  let toks = tokens.slice(); let ts = times.slice();
  for (let round = 0; round < 6; round++) {
    const loops = findLoops(toks.join(''));
    if (!loops.length) break;
    const cut = cutSet(loops);
    const nt = []; const nts = []; let pos = 0; let dropping = false;
    for (let i = 0; i < toks.length; i++) {
      let kept = ''; let had = false;
      for (const c of toks[i]) {
        if (skip(c)) { if (!dropping) kept += c; continue; }
        had = true; dropping = cut.has(pos++);
        if (!dropping) kept += c;
      }
      if (kept || (!had && !dropping && toks[i])) { nt.push(kept || toks[i]); nts.push(ts[i]); }
    }
    toks = nt; ts = nts;
  }
  return { text: toks.join('').trim(), tokens: toks, times: ts };
}

/**
 * 检查一段识别结果，有打转就修。
 * @param {{text:string, tokens:string[], times:number[]}} r 主模型的结果
 * @param {null | (() => Promise<{text:string, tokens:string[], times:number[]}>)} redo 用另一个模型把同一段声音重听一遍；没有就只压缩
 * @returns {Promise<{text:string, tokens:string[], times:number[], loop?:'redo'|'collapse'}>}
 */
async function fixLoops(r, redo) {
  const info = inspect(r && r.text);
  if (!info) return r;
  if (info.severe && redo) {
    let again = null;
    try { again = await redo(); } catch { again = null; }
    if (again && bareChars(again.text).length) {
      const second = inspect(again.text);
      if (!second) return { ...again, loop: 'redo' };
      // 另一个模型也重复了几遍（可能真的是这么说的）：压一压再用，总比几百个字的重复好
      if (!second.severe) return { ...collapse(again), loop: 'redo' };
    }
  }
  return { ...collapse(r), loop: 'collapse' };
}

module.exports = { findLoops, inspect, collapse, collapseText, fixLoops };
