'use strict';
// 从录屏视频里找出“一页一页”的画面：每秒看一眼，画面换了并且停稳了，就记一页。
// 不依赖 Electron，可在命令行、子进程里直接用：node src/engine/pages.js <视频文件> [输出文件夹]
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// 每秒取一张缩得很小的灰度图来比较
const TW = 192; const TH = 108;
const BS = 6; // 每 6×6 个点算一格
const BW = TW / BS; const BH = TH / BS; const BLOCKS = BW * BH; // 32×18 = 576 格
const FRAME = TW * TH;

const DEFAULTS = {
  pixelDiff: 14, // 一个点亮度差多少算“变了”（视频压缩本身会有几级的抖动）
  blockPixels: 4, // 一格里有几个点变了，这一格算“变了”
  newPage: 12, // 和上一页比，变了这么多格（约 2%）才算换了一页；鼠标移动、小提示框到不了这个数
  stable: 3, // 和前一秒比，变的格子不超过这个数算“停稳了”
  samePage: 5, // 和以前某一页比，差的格子不超过这个数，算翻回了那一页
  busyRate: 0.35, // 一格在最近一段时间里总在变（比如参会人的视频小窗），就不拿它来判断
  maxWait: 12, // 画面一直在动（动画、滚动、放视频）时，最多等这么多秒也记一页
  wholeEvery: 30, // 整个屏幕都在动时，每隔这么多秒看一次要不要记一页
  wholeDiff: 0.25,
  blank: 4, // 亮度几乎没有起伏（黑屏、白屏）的不记
};

/** 两张小图逐格比较，返回每一格变没变 */
function diffBlocks(a, b, o, out) {
  out = out || new Uint8Array(BLOCKS);
  for (let by = 0; by < BH; by++) {
    for (let bx = 0; bx < BW; bx++) {
      let n = 0;
      for (let y = 0; y < BS; y++) {
        let p = (by * BS + y) * TW + bx * BS;
        for (let x = 0; x < BS; x++, p++) { const d = a[p] - b[p]; if (d > o.pixelDiff || d < -o.pixelDiff) n++; }
      }
      out[by * BW + bx] = n >= o.blockPixels ? 1 : 0;
    }
  }
  return out;
}

function isBlank(g, o) {
  let s = 0; let s2 = 0;
  for (let i = 0; i < FRAME; i += 3) { s += g[i]; s2 += g[i] * g[i]; }
  const n = Math.ceil(FRAME / 3); const mean = s / n;
  return Math.sqrt(Math.max(0, s2 / n - mean * mean)) < o.blank;
}

/**
 * 喂进去每秒一张小图，吐出“第几秒该记一页”。
 * push(gray, k) 返回 null 或 { shot, t, dupOf }：
 *   shot 截哪一秒的画面；t 这一页是第几秒出现的；dupOf 和之前第几页（从 0 数）是同一页。
 */
class PageDetector {
  constructor(opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.prev = null; this.last = null;
    this.rate = new Float32Array(BLOCKS);
    this.busy = new Uint8Array(BLOCKS);
    this.cons = new Uint8Array(BLOCKS); this.tmp = new Uint8Array(BLOCKS);
    this.pending = null; // 画面开始和上一页不一样的那一秒
    this.lastShot = -1e9;
    this.uniq = []; // 不重复的页：{ thumb, index }
    this.count = 0;
  }

  _count(flags, skipBusy) {
    let n = 0;
    for (let i = 0; i < BLOCKS; i++) if (flags[i] && !(skipBusy && this.busy[i])) n++;
    return n;
  }

  _save(g, k) {
    const o = this.o;
    let dupOf = null;
    for (const u of this.uniq) {
      if (this._count(diffBlocks(u.thumb, g, o, this.tmp), true) <= o.samePage) { dupOf = u.index; break; }
    }
    const index = this.count++;
    const thumb = Uint8Array.from(g);
    if (dupOf === null) this.uniq.push({ thumb, index });
    const page = { shot: k, t: this.pending === null ? k : this.pending, dupOf };
    this.last = thumb; this.lastShot = k; this.pending = null;
    return page;
  }

  push(g, k) {
    const o = this.o;
    let stable = false;
    if (this.prev) {
      diffBlocks(this.prev, g, o, this.cons);
      for (let i = 0; i < BLOCKS; i++) {
        this.rate[i] = this.rate[i] * 0.9 + this.cons[i] * 0.1;
        this.busy[i] = this.rate[i] > o.busyRate ? 1 : 0;
      }
      stable = this._count(this.cons, true) <= o.stable;
    }
    this.prev = Uint8Array.from(g);
    if (isBlank(g, o)) return null;
    if (!this.last) {
      // 第一页：停稳了就记；视频只有一两秒时也别落下
      if (stable) { this.pending = 0; return this._save(g, k); }
      return null;
    }
    const diff = this._count(diffBlocks(this.last, g, o, this.tmp), true);
    if (diff >= o.newPage) {
      if (this.pending === null) this.pending = k;
      if (stable) return this._save(g, k);
      if (k - this.pending >= o.maxWait && k - this.lastShot >= o.maxWait) return this._save(g, k);
    } else {
      this.pending = null;
      // 整个屏幕都被当成“一直在动”时上面那一步看不出变化：隔一阵子不管这些，直接比
      if (k - this.lastShot >= o.wholeEvery && this._count(this.tmp, false) >= BLOCKS * o.wholeDiff) { this.pending = k; return this._save(g, k); }
    }
    return null;
  }

  /** 视频结束：一页都没记上（比如画面从头动到尾）时，把最后一张记下来 */
  end(k) {
    if (!this.count && this.prev && !isBlank(this.prev, this.o)) { this.pending = 0; return this._save(this.prev, Math.max(0, k)); }
    return null;
  }
}

// ---------- 用 ffmpeg 读视频 ----------
function run(ffmpeg, args, onData) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpeg, ['-v', 'error', '-nostdin', ...args], { windowsHide: true });
    let err = '';
    ff.stderr.on('data', (c) => { err += c; if (err.length > 20000) err = err.slice(-10000); });
    if (onData) ff.stdout.on('data', onData); else ff.stdout.resume();
    ff.on('error', (e) => reject(new Error('无法运行 ffmpeg：' + e.message)));
    ff.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(err.trim().split('\n').pop() || 'ffmpeg 失败'))));
  });
}

/** 这个文件有没有画面、多大、多长 */
function probe(ffmpeg, file) {
  return new Promise((resolve) => {
    const ff = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-i', file], { windowsHide: true });
    let err = '';
    ff.stderr.on('data', (c) => { err += c; });
    ff.on('error', () => resolve({ video: false, duration: 0 }));
    ff.on('close', () => {
      const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
      // 封面图（mp3 里的专辑图）不算画面
      const v = err.split('\n').find((l) => /Stream #.*Video:/.test(l) && !/attached pic/.test(l));
      const size = v && /,\s*(\d{2,5})x(\d{2,5})/.exec(v);
      resolve({ video: !!v, width: size ? Number(size[1]) : 0, height: size ? Number(size[2]) : 0, duration: d ? d[1] * 3600 + d[2] * 60 + Number(d[3]) : 0 });
    });
  });
}

/** 第一遍：每秒一张小图，找出要记的页 */
async function scan({ ffmpeg = 'ffmpeg', file, duration = 0, onProgress, opts }) {
  const det = new PageDetector(opts);
  const pages = [];
  let buf = Buffer.alloc(0); let k = 0;
  await run(ffmpeg, ['-i', file, '-an', '-sn', '-vf', `fps=1,scale=${TW}:${TH}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= FRAME) {
      const p = det.push(buf.subarray(0, FRAME), k);
      if (p) pages.push(p);
      buf = buf.subarray(FRAME); k++;
      if (onProgress && k % 20 === 0) onProgress({ stage: 'scan', done: k, total: Math.max(k, Math.round(duration)) });
    }
  });
  const tail = det.end(k - 1);
  if (tail) pages.push(tail);
  return { pages, seconds: k };
}

/** 第二遍：把选中的那几秒截成图（大图 pNNNN.jpg + 小图 tNNNN.jpg） */
async function extract({ ffmpeg = 'ffmpeg', file, shots, dir, maxWidth = 2560 }) {
  fs.mkdirSync(dir, { recursive: true });
  if (!shots.length) return [];
  const pick = shots.map((n) => `eq(n\\,${n})`).join('+');
  const graph = `[0:v]fps=1,select='${pick}',scale='min(${maxWidth},iw)':-2,split=2[a][b];[b]scale=480:-2[c]`;
  const script = path.join(dir, 'pick.txt');
  fs.writeFileSync(script, graph);
  try {
    await run(ffmpeg, ['-y', '-i', file, '-an', '-sn', '-filter_complex_script', script,
      '-map', '[a]', '-fps_mode', 'passthrough', '-q:v', '2', path.join(dir, 'p%04d.jpg'),
      '-map', '[c]', '-fps_mode', 'passthrough', '-q:v', '4', path.join(dir, 't%04d.jpg')]);
  } finally { fs.rmSync(script, { force: true }); }
  const p4 = (n) => String(n).padStart(4, '0');
  return shots.map((_, i) => ({ file: `p${p4(i + 1)}.jpg`, thumb: `t${p4(i + 1)}.jpg` })).filter((x) => fs.existsSync(path.join(dir, x.file)));
}

/**
 * 整个过程：找页 → 截图。返回 [{ t, shot, file, thumb, same }]
 * same：和前面第几页（从 0 数）是同一页（翻回去了），这种页不再另存图片。
 */
async function findPages({ ffmpeg = 'ffmpeg', file, dir, duration, onProgress, opts }) {
  const { pages, seconds } = await scan({ ffmpeg, file, duration, onProgress, opts });
  const uniq = pages.filter((p) => p.dupOf === null);
  if (onProgress) onProgress({ stage: 'extract', done: 0, total: uniq.length });
  const files = await extract({ ffmpeg, file, shots: uniq.map((p) => p.shot), dir });
  if (files.length !== uniq.length) throw new Error(`截图数量不对（要 ${uniq.length} 张，得到 ${files.length} 张）`);
  const byIndex = new Map(); // 检测时的序号 → 输出里的位置
  const out = [];
  let u = 0;
  pages.forEach((p, i) => {
    if (p.dupOf === null) { byIndex.set(i, out.length); out.push({ t: p.t, shot: p.shot, ...files[u++] }); }
    else {
      const first = out[byIndex.get(p.dupOf)];
      byIndex.set(i, out.length);
      out.push({ t: p.t, shot: p.shot, file: first.file, thumb: first.thumb, same: byIndex.get(p.dupOf) });
    }
  });
  return { pages: out, seconds };
}

module.exports = { PageDetector, findPages, scan, extract, probe, TW, TH, BLOCKS };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('用法：node src/engine/pages.js <视频文件> [输出文件夹]'); process.exit(1); }
  let ffmpeg = 'ffmpeg';
  try { ffmpeg = require('ffmpeg-static') || ffmpeg; } catch {}
  const dir = process.argv[3] || path.join(require('os').tmpdir(), 'minutes-pages-' + Date.now());
  const t0 = Date.now();
  probe(ffmpeg, file).then((info) => findPages({ ffmpeg, file, dir, duration: info.duration })).then((r) => {
    for (const p of r.pages) console.log(`${String(p.t).padStart(5)} 秒  ${p.file}${p.same !== undefined ? '（同第 ' + (p.same + 1) + ' 页）' : ''}`);
    console.error(`共 ${r.pages.length} 页，视频 ${r.seconds} 秒，用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒，图片在 ${dir}`);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
