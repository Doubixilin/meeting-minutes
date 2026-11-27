'use strict';
// 区分说话人：把识别结果按标点切成一句一句，逐句提取声纹，声纹相近的归为同一个人。
// 比“先按时间切段再聚类”更贴合会议：换人几乎总是发生在句子之间，而句子的边界是识别结果给的，很准。
const voice = require('./voice');
const { itn } = require('./itn');

const SR = 16000;
const PUNCT = /[，。！？；,.!?;]$/;
const RELIABLE = 1.5; // 这么长的句子，声纹才可靠到可以用来“定人”
const T_NEW = Number(process.env.SPK_NEW) || 0.5; // 和已有的人都不够像 → 先当成新的人（宁可先多分，后面再合并）
const T_MERGE = Number(process.env.SPK_MERGE) || 0.65; // 两个“人”的整体声纹这么像 → 其实是同一个人
const T_JOIN = 0.4; // 短句要这么像才直接归给某个人
// 阈值是用真实会议室录音标定的（92 分钟、5 个主要发言人）：同一个人的几个分身之间相似度 0.8 以上，
// 不同的人之间不超过 0.6；干净录音里不同的人不超过 0.25。

// 连续讲话太长时，断句器会在没有停顿的地方强行切一刀，可能正好切在一个词、一个数字中间
// （“六千一百八 | 十九万元”）。前后两段几乎没有间隔的，说明是强切的：拼回一段，并去掉切口处补上的句号。
function joinForced(raw) {
  const out = [];
  for (const seg of raw) {
    const prev = out[out.length - 1];
    const ok = (x) => (x.tokens || []).length > 1 && (x.times || []).length === x.tokens.length;
    if (prev && seg.start - prev.end < 0.25 && prev.end - prev.start + (seg.end - seg.start) < 60 && ok(prev) && ok(seg)) {
      const tokens = prev.tokens.slice();
      let k = tokens.length - 1;
      while (k > 0 && !tokens[k].trim()) k--;
      tokens[k] = tokens[k].replace(/[。.]\s*$/, '');
      prev.tokens = tokens.concat(seg.tokens);
      prev.times = prev.times.concat(seg.times);
      prev.text = prev.tokens.join('').trim();
      prev.end = seg.end;
    } else out.push({ ...seg, tokens: (seg.tokens || []).slice(), times: (seg.times || []).slice() });
  }
  return out;
}

/** 把一段识别结果按标点切成句子：[{start,end,text,piece}] */
function clausesOf(raw) {
  const out = [];
  raw.forEach((seg, pi) => {
    const toks = seg.tokens || []; const ts = seg.times || [];
    const ok = toks.length > 1 && ts.length === toks.length;
    if (!ok) { out.push({ start: seg.start, end: seg.end, text: seg.text, piece: pi }); return; }
    const mine = []; let cur = null;
    for (let i = 0; i < toks.length; i++) {
      const tk = toks[i];
      if (/^<\|.*\|>$/.test(tk)) continue;
      const t0 = ts[i]; const t1 = i + 1 < ts.length ? ts[i + 1] : seg.end;
      if (!cur) { cur = { start: t0, end: t1, text: '', piece: pi }; mine.push(cur); }
      cur.text += tk; cur.end = t1;
      if (PUNCT.test(tk)) cur = null;
    }
    if (mine.length) { mine[0].start = seg.start; mine[mine.length - 1].end = seg.end; }
    // 文字对不上（极少见）就整段当一句，保证不丢字
    if (mine.map((c) => c.text).join('').replace(/\s/g, '') !== String(seg.text).replace(/\s/g, '')) out.push({ start: seg.start, end: seg.end, text: seg.text, piece: pi });
    else out.push(...mine);
  });
  return out;
}

function nearest(clusters, emb, skip) {
  let best = null; let bs = -1; let second = -1;
  for (const c of clusters) {
    if (c === skip) continue;
    const s = voice.cosine(c.emb, emb);
    if (s > bs) { second = bs; bs = s; best = c; } else if (s > second) second = s;
  }
  return { best, sim: bs, second };
}

function recompute(clusters, units) {
  for (const c of clusters) { c.sum.fill(0); c.n = 0; c.dur = 0; }
  for (const u of units) {
    if (!u.c || !u.emb || u.d < RELIABLE) continue;
    const w = Math.min(u.d, 8);
    for (let i = 0; i < u.emb.length; i++) u.c.sum[i] += u.emb[i] * w;
    u.c.n++; u.c.dur += u.d;
  }
  for (const c of clusters) if (c.n) c.emb = voice.normalize(c.sum);
  return clusters.filter((c) => c.n);
}

/**
 * @param {Float32Array} samples 整路音频
 * @param {{start,end,text,tokens,times}[]} raw 识别结果（每个停顿之间一段）
 * @returns {{segments:{start,end,speaker,text}[], voices:Object<number,number[]>}} speaker 从 0 开始，按出场顺序
 */
function diarize(extractor, samples, raw, onProgress) {
  // 逐句把中文数字写成阿拉伯数字（“三千五百二十七万元” → “3527万元”）
  const units = clausesOf(joinForced(raw)).map((c) => ({ ...c, text: itn(c.text), d: c.end - c.start, emb: null, c: null }));
  if (!units.length) return { segments: [], voices: {} };
  units.forEach((u, i) => {
    const a = Math.max(0, Math.floor(u.start * SR)); const b = Math.min(samples.length, Math.ceil(u.end * SR));
    try { u.emb = voice.embed(extractor, samples.subarray(a, b)); } catch { u.emb = null; }
    if (onProgress && i % 20 === 0) onProgress(i / units.length);
  });

  // 1. 用够长的句子定出有哪几个人（长的先来，声纹更稳）
  let clusters = [];
  const rel = units.filter((u) => u.emb && u.d >= RELIABLE).sort((a, b) => b.d - a.d);
  for (const u of rel) {
    const { best, sim } = nearest(clusters, u.emb);
    let c = best;
    if (!c || sim < T_NEW) { c = { sum: new Float32Array(u.emb.length), emb: u.emb, n: 0, dur: 0 }; clusters.push(c); }
    u.c = c;
    const w = Math.min(u.d, 8);
    for (let i = 0; i < u.emb.length; i++) c.sum[i] += u.emb[i] * w;
    c.emb = voice.normalize(c.sum); c.n++; c.dur += u.d;
  }
  // 2. 反复做两件事直到稳定：每句归到最像的人；把整体声纹很像的两个“人”合并。
  //    只合并一次是不够的：重新归队之后，原来不太像的两个分身会变得很像。
  const settle = () => {
    for (let round = 0; round < 8; round++) {
      clusters = recompute(clusters, units);
      for (const u of rel) { const r = nearest(clusters, u.emb); if (r.best) u.c = r.best; }
      clusters = recompute(clusters, units);
      let merged = false;
      for (;;) {
        let pa = -1; let pb = -1; let top = T_MERGE;
        for (let a = 0; a < clusters.length; a++) {
          for (let b = a + 1; b < clusters.length; b++) {
            const sim = voice.cosine(clusters[a].emb, clusters[b].emb);
            if (sim >= top) { top = sim; pa = a; pb = b; }
          }
        }
        if (pa < 0) break;
        for (const u of units) if (u.c === clusters[pb]) u.c = clusters[pa];
        clusters.splice(pb, 1);
        clusters = recompute(clusters, units);
        merged = true;
      }
      if (!merged) break;
    }
  };
  settle();
  // 3. 说得极少的“人”多半是杂音、笑声、几个人同时说话造成的误判：并给最像的主要发言人。
  //    门槛随会议长度变：短录音里说两句话的人要保留，长会议里合计不到二十来秒的才并掉。
  const total = clusters.reduce((n, c) => n + c.dur, 0);
  const minDur = total < 180 ? 0 : Math.min(20, total * 0.006); // 不到 3 分钟的录音不并，每个人都可能只说了一两句
  // 另外，只出现过一句、还不到 2.5 秒的“人”不论会议长短都算误判
  const major = clusters.filter((c) => c.dur >= minDur && !(c.n === 1 && c.dur < 2.5));
  if (major.length && major.length < clusters.length) {
    units.forEach((u, i) => {
      if (!u.c || major.includes(u.c)) return;
      const r = nearest(major, u.emb);
      const side = [units[i - 1], units[i + 1]].filter((x) => x && x.c && major.includes(x.c) && x.piece === u.piece)[0];
      u.c = r.sim >= 0.3 || !side ? r.best : side.c;
    });
    clusters = recompute(major, units);
    settle(); // 并进来的句子会改变各人的整体声纹，再稳定一遍
  }
  // 4. 短句：声纹明确像某个人就归他，否则跟同一口气里挨着的那句
  for (const u of units) {
    if (u.c || !u.emb || !clusters.length) continue;
    const r = nearest(clusters, u.emb);
    if (r.sim >= T_JOIN && r.sim - r.second >= 0.1) u.c = r.best;
  }
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.c) continue;
    const prev = units[i - 1]; const next = units.slice(i + 1).find((x) => x.c);
    if (prev && prev.c && prev.piece === u.piece) u.c = prev.c;
    else if (next && next.piece === u.piece) u.c = next.c;
    else u.c = (prev && prev.c) || (next && next.c) || null;
  }
  // 5. 夹在同一个人两句话中间的很短的一句，归回这个人
  for (let i = 1; i + 1 < units.length; i++) {
    const a = units[i - 1]; const u = units[i]; const b = units[i + 1];
    if (u.d < 1.2 && a.c === b.c && u.c !== a.c && a.piece === u.piece && b.piece === u.piece) u.c = a.c;
  }

  // 按出场顺序编号；一个人都没定出来（全是很短的句子）就都算同一个人
  const order = new Map();
  for (const u of units) { if (u.c && !order.has(u.c)) order.set(u.c, order.size); }
  const segments = [];
  for (const u of units) {
    const sp = u.c ? order.get(u.c) : 0;
    const last = segments[segments.length - 1];
    // parts：每一小句的 [开始时间, 字数]，界面上点哪一句就能跳到那一句的录音
    const part = [Math.round(u.start * 100) / 100, u.text.length];
    if (last && last.speaker === sp && last.piece === u.piece) { last.text += u.text; last.end = u.end; last.parts.push(part); }
    else segments.push({ start: u.start, end: u.end, speaker: sp, text: u.text, piece: u.piece, parts: [part] });
  }
  for (const s of segments) {
    s.piece = undefined;
    // 去掉首尾空白时，同步修正首尾小句的字数
    const lead = s.text.length - s.text.trimStart().length; const tail = s.text.length - s.text.trimEnd().length;
    s.parts[0][1] -= lead; s.parts[s.parts.length - 1][1] -= tail;
    s.text = s.text.trim();
    s.parts = s.parts.filter((x) => x[1] > 0);
  }
  const voices = {};
  for (const [c, n] of order) voices[n] = Array.from(c.emb, (x) => Math.round(x * 1e5) / 1e5);
  if (!order.size) {
    // 没有可靠的长句：拿全部人声算一个声纹，至少声纹库还能用
    const all = units.filter((u) => u.emb);
    if (all.length) { const sum = new Float32Array(all[0].emb.length); for (const u of all) for (let i = 0; i < sum.length; i++) sum[i] += u.emb[i]; voices[0] = Array.from(voice.normalize(sum), (x) => Math.round(x * 1e5) / 1e5); }
  }
  return { segments: segments.filter((s) => s.text), voices };
}

module.exports = { diarize, clausesOf };
