'use strict';
// 跑评测：每个用例转写一遍，和标准答案比，打印分数并存档。
//
//   node eval/run.js                      用默认设置（高精度引擎）跑全部用例
//   node eval/run.js --tag 换声纹模型      给这次起个名字，结果存在 data/eval/results/<名字>/
//   node eval/run.js --engine fast        用快速引擎
//   node eval/run.js --hotwords           把用例里的专有名词当热词传给识别
//   node eval/run.js --only talk-4min     只跑某几个用例（逗号分隔）
//   node eval/run.js --rescore --tag X    不重新识别，用 X 存下的识别结果重新打分（改了标准答案或打分规则时用）
//   node eval/run.js --compare A B        对比两次结果
const fs = require('fs');
const path = require('path');
const { DATA, loadCases, clipOf, runTranscribe, gitInfo, pct } = require('./common');
const { score, parseRef } = require('./score');

function parseArgs(argv) {
  const o = { engine: 'accurate', hotwords: false, rescore: false, compare: null, only: null, tag: null, draft: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--engine') o.engine = argv[++i];
    else if (a === '--hotwords') o.hotwords = true;
    else if (a === '--rescore') o.rescore = true;
    else if (a === '--only') o.only = argv[++i];
    else if (a === '--tag') o.tag = argv[++i];
    else if (a === '--allow-draft') o.draft = true;
    else if (a === '--compare') { o.compare = [argv[++i], argv[++i]]; } else { console.error('不认识的参数：' + a); process.exit(1); }
  }
  if (!o.tag) {
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    o.tag = `${o.engine}${o.hotwords ? '-热词' : ''}-${d.getMonth() + 1}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }
  return o;
}

function errorReport(c, s, hyp) {
  const L = [];
  L.push(`# ${c.id}`);
  L.push(`错字率 ${pct(s.cer)}（错 ${s.sub} 漏 ${s.del} 多 ${s.ins}，共 ${s.refUnits} 字）` + (s.cpcer !== undefined ? `  带人错字率 ${pct(s.cpcer)}  人数 ${s.hypSpeakers}/${s.refSpeakers}` : ''));
  if (s.speakerMap) L.push('说话人对应（标准答案 → 识别结果）：' + Object.entries(s.speakerMap).map(([k, v]) => `${k}→${v || '无'}`).join('  '));
  if (s.terms.rows.length) {
    L.push('', '## 专有名词（标准答案里几次 / 识别出几次）');
    for (const t of s.terms.rows) if (t.ref || t.hyp) L.push(`${t.term}  ${t.ref} / ${t.hyp}${t.hyp < t.ref ? '  ← 漏认' : t.hyp > t.ref ? '  ← 多认' : ''}`);
  }
  if (s.spans) {
    const freq = new Map();
    for (const sp of s.spans) { const k = `${sp.ref || '（无）'} → ${sp.hyp || '（无）'}`; freq.set(k, (freq.get(k) || 0) + 1); }
    const top = [...freq].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 30);
    if (top.length) { L.push('', '## 反复出现的错误'); for (const [k, n] of top) L.push(`${k}  ×${n}`); }
    L.push('', '## 每一处错误：…前文【标准答案 → 识别结果】后文…（已去掉标点和语气词）');
    for (const sp of s.spans) L.push(`…${sp.before}【${sp.ref || '（无）'} → ${sp.hyp || '（无）'}】${sp.after}…`);
  }
  L.push('', '## 识别结果原文');
  for (const seg of hyp.segments) L.push(`[${fmt(seg.start)}] ${seg.speaker}：${seg.text}`);
  return L.join('\n') + '\n';
}

const fmt = (sec) => { const s = Math.floor(sec); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

function table(rows) {
  const head = ['用例', '字数', '错字率', '错/漏/多', '带人错字率', '人数(识别/实际)', '专有名词', '速度'];
  const body = rows.map((r) => [r.id + (r.synthetic ? '（合成）' : ''), r.refUnits, pct(r.cer), r.sub === null ? '—' : `${r.sub}/${r.del}/${r.ins}`, pct(r.cpcer), r.refSpeakers ? `${r.hypSpeakers}/${r.refSpeakers}` : '—',
    r.terms.total ? `${r.terms.hit}/${r.terms.total}${r.terms.extra ? ` 多${r.terms.extra}` : ''}` : '—', r.speed ? r.speed.toFixed(1) + '倍' : '—']);
  return [head, ...body].map((cols) => cols.join('\t')).join('\n');
}

/** 合计（不含合成用例）：按字数加权 */
function total(rows) {
  const real = rows.filter((r) => !r.synthetic);
  if (real.length < 2) return null;
  const n = real.reduce((a, r) => a + r.refUnits, 0);
  const cpRows = real.filter((r) => r.cpcer !== undefined);
  const cpN = cpRows.reduce((a, r) => a + r.refUnits, 0);
  return {
    id: '合计（真实录音）', refUnits: n, cer: real.reduce((a, r) => a + r.errors, 0) / n,
    sub: real.reduce((a, r) => a + (r.sub || 0), 0), del: real.reduce((a, r) => a + (r.del || 0), 0), ins: real.reduce((a, r) => a + (r.ins || 0), 0),
    cpcer: cpN ? cpRows.reduce((a, r) => a + r.cpcer * r.refUnits, 0) / cpN : undefined,
    terms: { total: real.reduce((a, r) => a + r.terms.total, 0), hit: real.reduce((a, r) => a + r.terms.hit, 0), extra: real.reduce((a, r) => a + r.terms.extra, 0) },
  };
}

function compare(a, b) {
  const load = (tag) => {
    const f = path.join(DATA, 'results', tag, 'summary.json');
    if (!fs.existsSync(f)) throw new Error('没有这次结果：' + tag);
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  };
  const A = load(a); const B = load(b);
  const delta = (x, y) => (x === undefined || y === undefined ? '' : `${y < x ? '↓' : y > x ? '↑' : '='}${Math.abs((y - x) * 100).toFixed(1)}`);
  console.log(`A = ${a}（${A.opts.engine}，${A.git}）\nB = ${b}（${B.opts.engine}，${B.git}）\n`);
  console.log(['用例', '错字率 A', '错字率 B', '变化', '带人 A', '带人 B', '变化', '人数 A/B/实际', '专有名词 A/B'].join('\t'));
  const ids = [...new Set([...A.rows, ...B.rows].map((r) => r.id))];
  for (const id of ids) {
    const x = A.rows.find((r) => r.id === id) || {}; const y = B.rows.find((r) => r.id === id) || {};
    console.log([id, pct(x.cer), pct(y.cer), delta(x.cer, y.cer), pct(x.cpcer), pct(y.cpcer), delta(x.cpcer, y.cpcer),
      `${x.hypSpeakers ?? '—'}/${y.hypSpeakers ?? '—'}/${x.refSpeakers ?? y.refSpeakers ?? '—'}`,
      `${x.terms ? x.terms.hit : '—'}/${y.terms ? y.terms.hit : '—'}（共 ${(x.terms || y.terms || {}).total ?? 0}）`].join('\t'));
  }
  console.log('\n（↓ 是错字率下降，变好；数值是百分点）');
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.compare) return compare(...o.compare);
  const cases = loadCases(o.only);
  const outDir = path.join(DATA, 'results', o.tag);
  fs.mkdirSync(outDir, { recursive: true });
  const git = gitInfo();
  const rows = [];
  for (const c of cases) {
    if (!fs.existsSync(c.ref)) { console.error(`- ${c.id}：还没有标准答案（${path.relative(DATA, c.ref)}），跳过。先用 node eval/draft.js ${c.id} 生成草稿再校对。`); continue; }
    const ref = parseRef(fs.readFileSync(c.ref, 'utf8'));
    if (ref.pending && !o.draft) { console.error(`- ${c.id}：标准答案里还有 ${ref.pending} 处【a|b】没校对完，跳过（--allow-draft 可强行使用）。`); continue; }
    const hypFile = path.join(outDir, `${c.id}.json`);
    let hyp;
    if (o.rescore) {
      if (!fs.existsSync(hypFile)) { console.error(`- ${c.id}：${o.tag} 里没有存下的识别结果，跳过。`); continue; }
      hyp = JSON.parse(fs.readFileSync(hypFile, 'utf8')).hyp;
    } else {
      console.error(`- ${c.id}：转写中…`);
      const clip = clipOf(c);
      const r = await runTranscribe(clip, { engine: o.engine, hotwords: o.hotwords && c.terms.length ? c.terms.join(',') : undefined });
      hyp = { segments: r.segments, duration: r.duration, elapsed: r.elapsed };
    }
    const s = score(ref.lines, hyp.segments, { terms: c.terms, speakers: ref.hasSpeakers });
    const row = { id: c.id, synthetic: !!c.synthetic, refUnits: s.refUnits, cer: s.cer, errors: s.errors, sub: s.sub, del: s.del, ins: s.ins, cpcer: s.cpcer, refSpeakers: s.refSpeakers, hypSpeakers: s.hypSpeakers, terms: { total: s.terms.total, hit: s.terms.hit, extra: s.terms.extra }, speed: hyp.elapsed ? hyp.duration / hyp.elapsed : null };
    rows.push(row);
    fs.writeFileSync(hypFile, JSON.stringify({ id: c.id, opts: o, git, row, hyp }, null, 1));
    fs.writeFileSync(path.join(outDir, `${c.id}.错误.txt`), errorReport(c, s, hyp));
  }
  if (!rows.length) { console.error('没有可评测的用例。'); process.exitCode = 1; return; }
  const sum = total(rows);
  console.log(`\n本次：${o.tag}（引擎 ${o.engine}${o.hotwords ? '，带热词' : ''}，代码 ${git}）\n`);
  console.log(table(sum ? [...rows, sum] : rows));
  console.log(`\n错误明细：${path.relative(process.cwd(), outDir)}/<用例>.错误.txt`);
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify({ tag: o.tag, opts: o, git, at: new Date().toISOString(), rows, total: sum }, null, 1));
  if (!o.rescore) {
    const hist = path.join(DATA, 'history.tsv');
    if (!fs.existsSync(hist)) fs.writeFileSync(hist, '时间\t名字\t代码\t用例\t错字率\t带人错字率\t人数(识别/实际)\t专有名词\t速度\n');
    const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
    for (const r of sum ? [...rows, sum] : rows) {
      fs.appendFileSync(hist, [at, o.tag, git, r.id, pct(r.cer), pct(r.cpcer), r.refSpeakers ? `${r.hypSpeakers}/${r.refSpeakers}` : '', r.terms.total ? `${r.terms.hit}/${r.terms.total}` : '', r.speed ? r.speed.toFixed(1) : ''].join('\t') + '\n');
    }
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
