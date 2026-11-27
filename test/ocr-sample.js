'use strict';
// 用编出来的“投屏录像”样本量一下抽页和认字准不准（要先下载好模型）。
// 用法：npx electron test/make-screen-sample.js <文件夹>   先生成样本
//       node test/ocr-sample.js <文件夹>                    再运行这个
const fs = require('fs');
const path = require('path');
const { findPages, probe } = require('../src/engine/pages');
const { Ocr, readImage } = require('../src/engine/ocr');

function distance(a, b) { // 编辑距离：错字、漏字、多字各算一个
  const prev = new Uint32Array(b.length + 1); const cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev.set(cur);
  }
  return prev[b.length];
}
// 比较时不管空格和全角半角标点的差别
const norm = (s) => String(s).replace(/\s+/g, '').replace(/[·•・.]/g, '·').replace(/[（(]/g, '(').replace(/[）)]/g, ')').replace(/[：:]/g, ':').replace(/[，,]/g, ',').replace(/[−–—-]/g, '-');

(async () => {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(path.join(dir, 'expect.json'))) { console.error('用法：node test/ocr-sample.js <样本文件夹>'); process.exit(1); }
  let ffmpeg = 'ffmpeg';
  try { ffmpeg = require('ffmpeg-static') || ffmpeg; } catch {}
  const expect = JSON.parse(fs.readFileSync(path.join(dir, 'expect.json'), 'utf8'));
  const video = path.join(dir, 'sample.mp4');
  const out = path.join(dir, 'pages-check');
  fs.rmSync(out, { recursive: true, force: true });
  const { pages } = await findPages({ ffmpeg, file: video, dir: out, duration: (await probe(ffmpeg, video)).duration });
  const times = pages.map((p) => p.t).join('、'); const want = expect.pages.map((p) => p.t).join('、');
  console.log(`抽页：${pages.length} 页，出现在第 ${times} 秒（应为 ${expect.pages.length} 页：${want}）`);
  const ocr = await Ocr.load(process.env.MINUTES_MODELS || path.join(__dirname, '..', 'models'));
  let wrong = 0; let total = 0; let ms = 0; const seen = new Set();
  for (let i = 0; i < pages.length && i < expect.pages.length; i++) {
    const p = pages[i]; if (p.same !== undefined || seen.has(p.file)) continue; seen.add(p.file);
    const t0 = Date.now();
    const r = await ocr.run(await readImage(ffmpeg, path.join(out, p.file)));
    ms += Date.now() - t0;
    const a = norm(expect.pages[i].lines.join('')); const b = norm(r.text);
    const d = distance(a, b); wrong += d; total += a.length;
    console.log(`  第 ${i + 1} 页：${a.length} 字，差 ${d} 字`);
    if (d && process.env.OCR_SHOW) console.log('    应为：' + a + '\n    认成：' + b);
  }
  console.log(`认字：共 ${total} 字，差 ${wrong} 字，准确率 ${(100 * (1 - wrong / total)).toFixed(2)}%，平均每页 ${Math.round(ms / seen.size)} 毫秒`);
  fs.rmSync(out, { recursive: true, force: true });
})().catch((e) => { console.error(e.message); process.exit(1); });
