'use strict';
// 生成标准答案草稿：用高精度引擎转写（带说话人），再用快速引擎转一遍，
// 两个引擎说法不一样的地方标成【高精度|快速】，提示人工重点听这些地方。
//
//   node eval/draft.js <用例id>     → data/eval/refs/<id>.draft.txt
// 校对完把文件名里的 .draft 去掉，评测才会用它。
const fs = require('fs');
const path = require('path');
const { DATA, loadCases, clipOf, runTranscribe } = require('./common');
const { align } = require('./score');

const SKIP = /[\s，。！？、；：,.!?;:“”"'‘’（）()《》…—\-嗯呃啊额欸诶哦噢唔]/;
const key = (ch) => ch.normalize('NFKC').toLowerCase();
const fmt = (sec) => { const s = Math.floor(sec); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

/**
 * 在 A 的各段文字里标出和 B 不一样的地方。
 * @param {{text:string}[]} segs A 的段落
 * @param {string} other B 的全文
 * @returns {{lines:string[], marks:number}}
 */
function markDiff(segs, other) {
  const A = []; // 参与比较的字：{ch, seg, pos}
  segs.forEach((s, si) => { [...s.text].forEach((ch, pos) => { if (!SKIP.test(ch)) A.push({ ch: key(ch), seg: si, pos }); }); });
  const Borig = [...other].filter((ch) => !SKIP.test(ch));
  const ops = align(A.map((a) => a.ch), Borig.map(key));
  if (!ops) throw new Error('文字太长，没法逐字对比；把用例截短一些');
  // 一处一处地收集不一样的地方：A 里的位置范围 + B 的说法
  const marks = segs.map(() => []);
  let i = 0; let j = 0; // A、B 的下标
  for (let k = 0; k < ops.length;) {
    if (ops[k].op === '=') { i++; j++; k++; continue; }
    let e = k; let ai = i; let firstA = null; let lastA = null; let alt = '';
    for (; e < ops.length; e++) {
      const o = ops[e];
      if (o.op === '=') {
        // 中间只隔一个相同的字、并且还在同一段里，算同一处
        const n = ops[e + 1];
        if (n && n.op !== '=' && firstA !== null && A[ai] && A[ai].seg === A[firstA].seg) { alt += Borig[j++]; lastA = ai; ai++; continue; }
        break;
      }
      if (o.op === 'i') { alt += Borig[j++]; continue; }
      if (firstA !== null && A[ai].seg !== A[firstA].seg) break; // 不跨段
      if (firstA === null) firstA = ai;
      lastA = ai;
      if (o.op === 's') alt += Borig[j++];
      ai++;
    }
    if (firstA !== null) {
      const a = A[firstA]; const b = A[lastA];
      marks[a.seg].push({ from: a.pos, to: b.pos + 1, alt });
    } else if (alt) {
      // 只是 B 多出来的字：挂在 A 前一个字后面
      const prev = A[i - 1] || A[0];
      if (prev) { const at = A[i - 1] ? prev.pos + 1 : 0; marks[prev.seg].push({ from: at, to: at, alt }); }
    }
    i = ai; k = e;
  }
  let count = 0;
  const lines = segs.map((s, si) => {
    const chars = [...s.text];
    let out = ''; let p = 0;
    for (const m of marks[si].sort((x, y) => x.from - y.from)) {
      if (m.from < p) continue;
      out += chars.slice(p, m.from).join('') + `【${chars.slice(m.from, m.to).join('')}|${m.alt}】`;
      p = m.to; count++;
    }
    return out + chars.slice(p).join('');
  });
  return { lines, marks: count };
}

async function main() {
  const id = process.argv[2];
  if (!id) { console.error('用法：node eval/draft.js <用例id>'); process.exit(1); }
  const [c] = loadCases(id);
  if (!c) throw new Error('cases.json 里没有这个用例：' + id);
  const out = c.ref.replace(/\.txt$/, '.draft.txt');
  const clip = clipOf(c);
  console.error('高精度引擎转写中…');
  const acc = await runTranscribe(clip, { engine: 'accurate' });
  console.error('快速引擎转写中…');
  const fast = await runTranscribe(clip, { engine: 'fast' });
  const { lines, marks } = markDiff(acc.segments, fast.segments.map((s) => s.text).join(''));
  const head = [
    `# 标准答案草稿：${c.id}（${path.basename(c.audio)}${c.start || c.end ? `，${fmt(c.start || 0)}–${c.end ? fmt(c.end) : '结尾'}` : ''}）`,
    '# 文字和说话人都是机器给的，要边听录音边改成实际情况：',
    '#   1. 【A|B】是两个引擎说法不一样的地方（A 高精度，B 快速）。听一下，改成实际说的话，去掉括号和竖线。',
    '#   2. 其它地方也可能错，听到不对的直接改；漏掉的话补上，没说的删掉。',
    '#   3. 说话人可以改成真名，也可以保留“说话人1”，但同一个人前后要一致。分错人的行改过来；一行里换了人，拆成两行。',
    '#   4. 语气词（嗯、啊、呃）写不写都行，打分时不算；标点不算。数字按软件的写法：金额、百分比、日期用阿拉伯数字。',
    '#   5. 方括号里的时间是这一行在片段里的开始时间（从片段开头算），方便定位；可以不改。',
    `#   6. 改完把文件名里的 .draft 去掉（${path.basename(c.ref)}），评测才会用它。`,
    '',
  ];
  const body = acc.segments.map((s, k) => `[${fmt(s.start)}] ${s.speaker}：${lines[k]}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) fs.copyFileSync(out, out + '.bak');
  fs.writeFileSync(out, head.concat(body).join('\n') + '\n');
  console.error(`已生成 ${path.relative(process.cwd(), out)}：${acc.segments.length} 段，${marks} 处两个引擎不一致。录音片段：${path.relative(process.cwd(), clip)}`);
}

module.exports = { markDiff };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
