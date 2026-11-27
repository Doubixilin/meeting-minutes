'use strict';
// 本机文字识别：把一张截图里的字认出来（PP-OCRv5 小模型，用 onnxruntime 在本机跑，不联网）。
// 两步：先找出每一行字在哪（det），再一行一行认（rec）。屏幕截图里的字都是横平竖直的，所以不处理倾斜和竖排。
// 不依赖 Electron，可在命令行里直接用：node src/engine/ocr.js <图片> [更多图片]
// 注意：语音识别用的 sherpa-onnx 自带另一份 onnxruntime，两者不要放在同一个进程里。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DET_MAX = 1920; // 找字时图片最长边缩到多少（再大也认不出更多，只会更慢）
// UNCLIP：模型标出的是每行字缩了一圈的核心，要往外放多少。在样本上 1.0–1.7 结果都一样好，2.0 明显变差（相邻的行混在一起），取中间偏小的值。
const DET_THRESH = 0.3; const BOX_THRESH = 0.55; const UNCLIP = Number(process.env.OCR_UNCLIP) || 1.2;
const REC_H = 48; const REC_MAX_W = 3200;
// 一次只认一行。几行一起认要把短的补白到和最长的一样宽，实测在 Windows 上会因此漏字
// （同一张图 8 行一批漏了 3 个字，一行一批全对），慢一点但结果稳定。
const REC_BATCH = Number(process.env.OCR_BATCH) || 1;
const MIN_SCORE = 0.5;

function ocrFiles(modelsDir) {
  const d = path.join(modelsDir, 'ocr');
  return { det: path.join(d, 'det.onnx'), rec: path.join(d, 'rec.onnx'), dict: path.join(d, 'dict.txt') };
}
function hasOcr(modelsDir) { return Object.values(ocrFiles(modelsDir)).every((f) => fs.existsSync(f)); }

// ---------- 读图片 ----------
function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; // PNG
  if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG：找 SOF 段
    let p = 2;
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) { p++; continue; }
      const m = buf[p + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(p + 7), h: buf.readUInt16BE(p + 5) };
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { p += 2; continue; }
      p += 2 + buf.readUInt16BE(p + 2);
    }
  }
  throw new Error('认不出这张图片的尺寸');
}

/** 用 ffmpeg 把图片解成一个个点（RGB） */
function readImage(ffmpeg, file) {
  const { w, h } = imageSize(fs.readFileSync(file));
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpeg, ['-v', 'error', '-nostdin', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true });
    const chunks = []; let err = '';
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.stderr.on('data', (c) => { err += c; });
    ff.on('error', (e) => reject(new Error('无法运行 ffmpeg：' + e.message)));
    ff.on('close', (code) => {
      const rgb = Buffer.concat(chunks);
      if (code !== 0 || rgb.length !== w * h * 3) return reject(new Error(err.trim().split('\n').pop() || '读取图片失败'));
      resolve({ w, h, rgb });
    });
  });
}

// ---------- 小工具 ----------
/** 取图片的一块，缩放成指定大小，按模型要的格式（蓝绿红三层、减均值除方差）填进 out */
function fillTensor(img, sx, sy, sw, sh, dw, dh, out, off, plane, stride, mean, std) {
  const { w, h, rgb } = img;
  const fx = sw / dw; const fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const v = sy + (y + 0.5) * fy - 0.5;
    let y0 = Math.floor(v); const wy = v - y0; let y1 = y0 + 1;
    if (y0 < 0) y0 = 0; if (y1 > h - 1) y1 = h - 1; if (y0 > h - 1) y0 = h - 1;
    for (let x = 0; x < dw; x++) {
      const u = sx + (x + 0.5) * fx - 0.5;
      let x0 = Math.floor(u); const wx = u - x0; let x1 = x0 + 1;
      if (x0 < 0) x0 = 0; if (x1 > w - 1) x1 = w - 1; if (x0 > w - 1) x0 = w - 1;
      const a = (y0 * w + x0) * 3; const b = (y0 * w + x1) * 3; const c = (y1 * w + x0) * 3; const d = (y1 * w + x1) * 3;
      const o = off + y * stride + x;
      for (let ch = 0; ch < 3; ch++) {
        const top = rgb[a + ch] + (rgb[b + ch] - rgb[a + ch]) * wx;
        const bot = rgb[c + ch] + (rgb[d + ch] - rgb[c + ch]) * wx;
        const val = (top + (bot - top) * wy) / 255;
        const k = 2 - ch; // 模型要的顺序是蓝、绿、红
        out[o + k * plane] = (val - mean[k]) / std[k];
      }
    }
  }
}

class Ocr {
  /** @param {string} modelsDir models 文件夹（里面要有 ocr/det.onnx、rec.onnx、dict.txt） */
  static async load(modelsDir, { threads } = {}) {
    const ort = require('onnxruntime-node');
    const f = ocrFiles(modelsDir);
    const opt = { intraOpNumThreads: threads || Math.max(2, Math.min(6, Math.floor(require('os').cpus().length / 2))), graphOptimizationLevel: process.env.OCR_OPT || 'all', logSeverityLevel: 3 };
    const o = new Ocr();
    o.ort = ort;
    o.det = await ort.InferenceSession.create(f.det, opt);
    o.rec = await ort.InferenceSession.create(f.rec, opt);
    // 字典：第 0 个是“空”，最后一个是空格
    o.chars = ['', ...fs.readFileSync(f.dict, 'utf8').replace(/\r/g, '').replace(/\n$/, '').split('\n'), ' '];
    return o;
  }

  /** 找出每一行字的位置，返回 [{x, y, w, h}]（原图坐标） */
  async detect(img) {
    const scale = Math.min(1, DET_MAX / Math.max(img.w, img.h));
    const dw = Math.max(32, Math.round((img.w * scale) / 32) * 32); const dh = Math.max(32, Math.round((img.h * scale) / 32) * 32);
    const plane = dw * dh;
    const input = new Float32Array(3 * plane);
    fillTensor(img, 0, 0, img.w, img.h, dw, dh, input, 0, plane, dw, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
    const res = await this.det.run({ [this.det.inputNames[0]]: new this.ort.Tensor('float32', input, [1, 3, dh, dw]) });
    const prob = res[this.det.outputNames[0]].data;
    // 连在一起的“有字”的点算一行
    const seen = new Uint8Array(plane); const stack = new Int32Array(plane);
    const kx = img.w / dw; const ky = img.h / dh;
    const boxes = [];
    for (let i = 0; i < plane; i++) {
      if (seen[i] || prob[i] <= DET_THRESH) continue;
      let top = 0; stack[top++] = i; seen[i] = 1;
      let x0 = dw; let x1 = 0; let y0 = dh; let y1 = 0; let sum = 0; let n = 0;
      while (top) {
        const p = stack[--top]; const x = p % dw; const y = (p - x) / dw;
        sum += prob[p]; n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && !seen[p - 1] && prob[p - 1] > DET_THRESH) { seen[p - 1] = 1; stack[top++] = p - 1; }
        if (x < dw - 1 && !seen[p + 1] && prob[p + 1] > DET_THRESH) { seen[p + 1] = 1; stack[top++] = p + 1; }
        if (y > 0 && !seen[p - dw] && prob[p - dw] > DET_THRESH) { seen[p - dw] = 1; stack[top++] = p - dw; }
        if (y < dh - 1 && !seen[p + dw] && prob[p + dw] > DET_THRESH) { seen[p + dw] = 1; stack[top++] = p + dw; }
      }
      const bw = x1 - x0 + 1; const bh = y1 - y0 + 1;
      if (bw < 3 || bh < 3 || sum / n < BOX_THRESH) continue;
      // 模型标出的是每行字“缩了一圈”的核心，往外放回去
      const grow = (bw * bh * UNCLIP) / (2 * (bw + bh));
      const X0 = Math.max(0, (x0 - grow) * kx); const Y0 = Math.max(0, (y0 - grow) * ky);
      const X1 = Math.min(img.w, (x1 + 1 + grow) * kx); const Y1 = Math.min(img.h, (y1 + 1 + grow) * ky);
      if (Y1 - Y0 < 6 || X1 - X0 < 6) continue;
      boxes.push({ x: Math.round(X0), y: Math.round(Y0), w: Math.round(X1 - X0), h: Math.round(Y1 - Y0) });
    }
    return boxes;
  }

  /** 认出每个框里的字，返回 [{text, score}]，顺序和 boxes 一样 */
  async read(img, boxes) {
    const out = new Array(boxes.length);
    // 按长短排好再认（每批一行，见上面 REC_BATCH 的说明）
    const order = boxes.map((b, i) => ({ i, ratio: b.w / b.h })).sort((a, b) => a.ratio - b.ratio);
    for (let s = 0; s < order.length; s += REC_BATCH) {
      const part = order.slice(s, s + REC_BATCH);
      const widths = part.map((p) => Math.max(16, Math.min(REC_MAX_W, Math.round(REC_H * p.ratio))));
      const W = Math.max(...widths); const plane = REC_H * W;
      const input = new Float32Array(part.length * 3 * plane); // 没填到的地方是 0，正好是模型要的补白
      part.forEach((p, k) => { const b = boxes[p.i]; fillTensor(img, b.x, b.y, b.w, b.h, widths[k], REC_H, input, k * 3 * plane, plane, W, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]); });
      const res = await this.rec.run({ [this.rec.inputNames[0]]: new this.ort.Tensor('float32', input, [part.length, 3, REC_H, W]) });
      const t = res[this.rec.outputNames[0]]; const [, T, C] = t.dims; const data = t.data;
      part.forEach((p, k) => {
        let text = ''; let sum = 0; let n = 0; let last = 0;
        // 补白的那一段不算
        const steps = Math.min(T, Math.ceil((T * widths[k]) / W) + 1);
        for (let i = 0; i < steps; i++) {
          const base = (k * T + i) * C; let best = 0; let bv = data[base];
          for (let c = 1; c < C; c++) { const v = data[base + c]; if (v > bv) { bv = v; best = c; } }
          if (best !== 0 && best !== last) { text += this.chars[best] ?? ''; sum += bv; n++; }
          last = best;
        }
        out[p.i] = { text: text.trim(), score: n ? sum / n : 0 };
      });
    }
    return out;
  }

  /**
   * 认一整张图。返回 { text, lines }：
   *   lines 每一行字 { text, score, x, y, w, h }，按从上到下、从左到右排好；
   *   text 整页文字，同一横排上的几段（比如表格的一行）用两个空格隔开。
   */
  async run(img) {
    const boxes = await this.detect(img);
    const got = await this.read(img, boxes);
    const lines = boxes.map((b, i) => ({ ...b, text: got[i].text, score: Math.round(got[i].score * 1000) / 1000 })).filter((l) => l.text && l.score >= MIN_SCORE);
    return { lines: sortLines(lines), text: layoutText(lines) };
  }
}

/** 按横排分组：中心高度差不多的算同一排 */
function rows(lines) {
  const sorted = [...lines].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const out = [];
  for (const l of sorted) {
    const cy = l.y + l.h / 2; const r = out[out.length - 1];
    if (r && Math.abs(cy - r.cy) < Math.min(l.h, r.h) * 0.5) { r.items.push(l); r.cy = (r.cy * (r.items.length - 1) + cy) / r.items.length; r.h = Math.max(r.h, l.h); }
    else out.push({ cy, h: l.h, items: [l] });
  }
  for (const r of out) r.items.sort((a, b) => a.x - b.x);
  return out;
}
function sortLines(lines) { return rows(lines).flatMap((r) => r.items); }
function layoutText(lines) { return rows(lines).map((r) => r.items.map((l) => l.text).join('  ')).join('\n'); }

module.exports = { Ocr, readImage, imageSize, hasOcr, ocrFiles, layoutText, sortLines };

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('用法：node src/engine/ocr.js <图片> [更多图片]'); process.exit(1); }
  let ffmpeg = 'ffmpeg';
  try { ffmpeg = require('ffmpeg-static') || ffmpeg; } catch {}
  (async () => {
    let t0 = Date.now();
    const ocr = await Ocr.load(process.env.MINUTES_MODELS || path.join(__dirname, '..', '..', 'models'));
    console.error(`模型加载 ${Date.now() - t0} 毫秒`);
    for (const f of files) {
      t0 = Date.now();
      const img = await readImage(ffmpeg, f);
      const r = await ocr.run(img);
      console.error(`--- ${path.basename(f)}（${img.w}×${img.h}，${r.lines.length} 行，${Date.now() - t0} 毫秒）`);
      console.log(r.text);
    }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
