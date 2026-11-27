'use strict';
// 评测打分：拿人工校对过的“标准答案”和识别结果比，算出错字率等指标。纯计算，不依赖模型。
//
// 指标：
//   错字率 CER：只看文字，不管是谁说的。= (错字 + 漏字 + 多字) / 标准答案字数
//   带人错字率 cpCER：每个人说的话各自拼起来，找出“识别出的人”和“真实的人”最好的对应方式，再算错字率。
//              人分错了，这一项就会比 CER 高；两者的差就是“分错人”造成的损失。（即 MeetEval 的 cpWER，中文按字算）
//   人数：识别出几个人 / 实际几个人
//   专有名词：标准答案里出现的专有名词，识别对了几次（以及多认出来几次）
//
// 计算前两边做同样的整理：全角转半角、英文转小写、中文数字按本项目规则转成阿拉伯数字（itn）、
// 去掉标点和空格、去掉“嗯、呃、啊”这类语气词（纪要用不上，人工答案里写不写也不统一）。
// 中文按字算，英文按词算，数字按位算。
const { itn } = require('../src/engine/itn');

const FILLERS = /[嗯呃啊额欸诶哦噢唔]/g;

function normalize(text) {
  return itn(String(text || '').normalize('NFKC')).toLowerCase().replace(FILLERS, '');
}

/** 文字 → 打分单位：汉字一个字一个单位、英文一个词一个单位、数字一位一个单位 */
function units(text) {
  return normalize(text).match(/[a-z]+(?:'[a-z]+)?|[0-9]|[.%]|[㐀-鿿豈-﫿]/g) || [];
}

/** 只要个数的编辑距离（省内存，长文本也能算） */
function distance(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Uint32Array(b.length + 1); let cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) {
      const s = prev[j - 1] + (ai === b[j - 1] ? 0 : 1);
      const d = prev[j] + 1; const n = cur[j - 1] + 1;
      cur[j] = s < d ? (s < n ? s : n) : (d < n ? d : n);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

const MAX_CELLS = 80e6; // 超过这么大就不画出错位置，只算数（约 9000 × 9000 字）

/**
 * 逐字对齐，返回每一步：{op:'=', r, h} | {op:'s', r, h} | {op:'d', r} | {op:'i', h}
 * 太长时返回 null。
 */
function align(ref, hyp) {
  const n = ref.length; const m = hyp.length;
  if ((n + 1) * (m + 1) > MAX_CELLS) return null;
  const W = m + 1;
  const back = new Uint8Array((n + 1) * W); // 0 对角线 1 上（漏字）2 左（多字）
  let prev = new Uint32Array(W); let cur = new Uint32Array(W);
  for (let j = 0; j <= m; j++) { prev[j] = j; back[j] = 2; }
  for (let i = 1; i <= n; i++) {
    cur[0] = i; back[i * W] = 1;
    for (let j = 1; j <= m; j++) {
      const s = prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      const d = prev[j] + 1; const ins = cur[j - 1] + 1;
      let v = s; let b = 0;
      if (d < v) { v = d; b = 1; }
      if (ins < v) { v = ins; b = 2; }
      cur[j] = v; back[i * W + j] = b;
    }
    [prev, cur] = [cur, prev];
  }
  const ops = [];
  let i = n; let j = m;
  while (i > 0 || j > 0) {
    const b = i === 0 ? 2 : j === 0 ? 1 : back[i * W + j];
    if (b === 0) { ops.push({ op: ref[i - 1] === hyp[j - 1] ? '=' : 's', r: ref[i - 1], h: hyp[j - 1] }); i--; j--; } else if (b === 1) { ops.push({ op: 'd', r: ref[i - 1] }); i--; } else { ops.push({ op: 'i', h: hyp[j - 1] }); j--; }
  }
  return ops.reverse();
}

const join = (us) => us.reduce((s, u) => s + (/^[a-z]/.test(u) && /[a-z0-9]$/.test(s) ? ' ' : '') + u, '');

/** 把对齐结果整理成一处一处的错误，带前后文 */
function errorSpans(ops, context = 6) {
  const spans = [];
  for (let k = 0; k < ops.length;) {
    if (ops[k].op === '=') { k++; continue; }
    let e = k;
    // 中间只隔一个对的字，算同一处错误
    while (e + 1 < ops.length && (ops[e + 1].op !== '=' || (e + 2 < ops.length && ops[e + 2].op !== '='))) e++;
    const seg = ops.slice(k, e + 1);
    const before = ops.slice(Math.max(0, k - context), k).map((o) => o.r).join('');
    const after = ops.slice(e + 1, e + 1 + context).filter((o) => o.r !== undefined).map((o) => o.r).join('');
    spans.push({
      ref: join(seg.filter((o) => o.r !== undefined).map((o) => o.r)),
      hyp: join(seg.filter((o) => o.h !== undefined).map((o) => o.h)),
      before, after, at: k,
    });
    k = e + 1;
  }
  return spans;
}

/** 最小代价匹配（匈牙利算法），cost 是方阵，返回 assign[行] = 列 */
function hungarian(cost) {
  const n = cost.length;
  const INF = Number.MAX_SAFE_INTEGER;
  const u = new Array(n + 1).fill(0); const v = new Array(n + 1).fill(0);
  const p = new Array(n + 1).fill(0); const way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0;
    const minv = new Array(n + 1).fill(INF); const used = new Array(n + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = INF; let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const c = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (c < minv[j]) { minv[j] = c; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const assign = new Array(n);
  for (let j = 1; j <= n; j++) if (p[j]) assign[p[j] - 1] = j - 1;
  return assign;
}

/**
 * 带人错字率：每个人的话拼起来，找真实的人和识别出的人之间最好的一一对应。
 * @param {{speaker:string,text:string}[]} ref
 * @param {{speaker:string,text:string}[]} hyp
 */
function cpcer(ref, hyp) {
  const group = (lines) => {
    const m = new Map();
    for (const l of lines) m.set(l.speaker, (m.get(l.speaker) || []).concat(units(l.text)));
    return m;
  };
  const R = group(ref); const H = group(hyp);
  const rk = [...R.keys()]; const hk = [...H.keys()];
  const n = Math.max(rk.length, hk.length);
  const cost = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let j = 0; j < n; j++) {
      const r = i < rk.length ? R.get(rk[i]) : [];
      const h = j < hk.length ? H.get(hk[j]) : [];
      row.push(distance(r, h));
    }
    cost.push(row);
  }
  const assign = hungarian(cost);
  let errors = 0; const mapping = {};
  for (let i = 0; i < n; i++) {
    errors += cost[i][assign[i]];
    if (i < rk.length) mapping[rk[i]] = assign[i] < hk.length ? hk[assign[i]] : null;
  }
  let total = 0; for (const r of R.values()) total += r.length;
  return { errors, total, rate: total ? errors / total : 0, mapping, refSpeakers: rk.length, hypSpeakers: hk.length };
}

/** 专有名词：标准答案里出现几次、识别结果里对上几次、多出来几次 */
function termHits(refText, hypText, terms) {
  const flat = (t) => units(t).join('');
  const r = flat(refText); const h = flat(hypText);
  const count = (s, w) => { let c = 0; let k = s.indexOf(w); while (w && k >= 0) { c++; k = s.indexOf(w, k + w.length); } return c; };
  const rows = [];
  let total = 0; let hit = 0; let extra = 0;
  for (const term of terms || []) {
    const w = flat(term);
    if (!w) continue;
    const rc = count(r, w); const hc = count(h, w);
    total += rc; hit += Math.min(rc, hc); extra += Math.max(0, hc - rc);
    rows.push({ term, ref: rc, hyp: hc });
  }
  return { total, hit, extra, recall: total ? hit / total : null, rows };
}

/**
 * 总评分。
 * @param {{speaker:string,text:string}[]} ref 标准答案（逐行）
 * @param {{speaker:string,text:string}[]} hyp 识别结果（逐段）
 * @param {{terms?:string[], speakers?:boolean}} opts speakers=false 时不算带人错字率（标准答案没标人）
 */
function score(ref, hyp, opts = {}) {
  const refText = ref.map((l) => l.text).join('\n');
  const hypText = hyp.map((l) => l.text).join('\n');
  const R = units(refText); const H = units(hypText);
  const ops = align(R, H);
  let sub = 0; let del = 0; let ins = 0;
  if (ops) for (const o of ops) { if (o.op === 's') sub++; else if (o.op === 'd') del++; else if (o.op === 'i') ins++; }
  const errors = ops ? sub + del + ins : distance(R, H);
  const out = {
    refUnits: R.length, hypUnits: H.length,
    cer: R.length ? errors / R.length : 0, errors, sub: ops ? sub : null, del: ops ? del : null, ins: ops ? ins : null,
    spans: ops ? errorSpans(ops) : null,
    terms: termHits(refText, hypText, opts.terms),
  };
  if (opts.speakers !== false) {
    const cp = cpcer(ref, hyp);
    out.cpcer = cp.rate; out.speakerMap = cp.mapping; out.refSpeakers = cp.refSpeakers; out.hypSpeakers = cp.hypSpeakers;
  }
  return out;
}

/**
 * 读标准答案文件。每行一句：`[mm:ss] 说话人：文字`，时间可省略；没有“谁：”的行算“未标注”。
 * 空行和 # 开头的行忽略。还留着草稿里的【a|b】标记的，报错（说明还没校对完）。
 */
function parseRef(content) {
  const lines = [];
  let pending = 0;
  String(content).split(/\r?\n/).forEach((raw, idx) => {
    let s = raw.trim();
    if (!s || s.startsWith('#')) return;
    if (/【[^】]*\|[^】]*】/.test(s)) pending++;
    s = s.replace(/^\[\d{1,2}(:\d{2}){1,2}(\.\d+)?\]\s*/, '');
    const m = s.match(/^([^：:\s]{1,16})[：:]\s*(.*)$/);
    if (m) lines.push({ speaker: m[1], text: m[2], line: idx + 1 });
    else lines.push({ speaker: '未标注', text: s, line: idx + 1 });
  });
  return { lines, pending, hasSpeakers: lines.some((l) => l.speaker !== '未标注') };
}

module.exports = { normalize, units, distance, align, errorSpans, hungarian, cpcer, termHits, score, parseRef };
