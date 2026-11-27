'use strict';
// 本地转文字：音频文件 → 带时间和说话人的文字段落。
// 不依赖 Electron，可在命令行、子进程里直接用。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const voice = require('./voice');
const { diarize } = require('./speakers');
const { modelPaths, createAsr, cleanText } = require('./asr');
const { itn } = require('./itn');
const { fixLoops } = require('./loops');

const SR = 16000;

// 用 ffmpeg 把任意音频解成 16k 单声道的采样（-1 到 1 之间的小数）。
// 故意先解成 16 位整数再换算，而不是让 ffmpeg 直接给小数：
// 手机或录音软件导出的 mp3 / m4a 常常做过降噪，没人说话的地方是“绝对的静音”。断句模型在这种过于干净的声音上会漏掉近一半的人声
// （实测一段两小时的会议：直接用小数只切出 2491 秒人声，换成 16 位是约两倍，和实际说话量相符）。
// 16 位整数自带的那一点点舍入噪声正好够用；应用自己录的音本来就是 16 位，所以只有导入的文件受影响。
function decodeAudio(ffmpeg, file, channel) {
  return new Promise((resolve, reject) => {
    // channel：两路录音压在同一个立体声文件里时，只取其中一个声道
    const pick = Number.isInteger(channel) ? ['-af', `pan=mono|c0=c${channel}`] : ['-ac', '1'];
    const ff = spawn(ffmpeg, ['-v', 'error', '-nostdin', '-i', file, '-vn', ...pick, '-ar', String(SR), '-f', 's16le', 'pipe:1'], { windowsHide: true });
    const chunks = [];
    let err = '';
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.stderr.on('data', (c) => { err += c; });
    ff.on('error', (e) => reject(new Error('无法运行 ffmpeg：' + e.message)));
    ff.on('close', (code) => {
      if (code !== 0) return reject(new Error('音频解码失败：' + err.trim().split('\n').pop()));
      const buf = Buffer.concat(chunks);
      const n = Math.floor(buf.length / 2);
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(i * 2) / 32768;
      resolve(samples);
    });
  });
}

/**
 * 转写一路音频。
 * @returns {Promise<{duration:number, segments:{start:number,end:number,speaker:number,text:string}[]}>}
 */
async function transcribeTrack(sherpa, models, samples, opts, onProgress) {
  const threads = opts.threads || Math.max(2, Math.min(8, os.cpus().length - 2));
  const duration = samples.length / SR;
  if (duration < 0.3) return { duration, segments: [], voices: {} };

  let raw = opts.raw || null; // 录音时已经实时识别过，就不再识别第二遍
  let loops = 0; // 修了几段“原地打转”的识别结果
  if (!raw) {
    // 1. 断句：只留有人说话的片段
    const vad = new sherpa.Vad({
      sileroVad: { model: models.vad, threshold: 0.5, minSilenceDuration: 0.4, minSpeechDuration: 0.25, windowSize: 512, maxSpeechDuration: 18 },
      sampleRate: SR, numThreads: 1, debug: false,
    }, 60);
    const pieces = [];
    const drain = () => {
      while (!vad.isEmpty()) {
        const seg = vad.front(false);
        pieces.push({ start: seg.start, samples: Float32Array.from(seg.samples) });
        vad.pop();
      }
    };
    const WIN = 512;
    for (let i = 0; i + WIN <= samples.length; i += WIN) {
      vad.acceptWaveform(samples.subarray(i, i + WIN));
      drain();
    }
    vad.flush();
    drain();
    onProgress?.({ stage: 'vad', done: 1, total: 1 });
    if (!pieces.length) return { duration, segments: [], voices: {} };

    // 2. 逐段识别
    const asr = createAsr(sherpa, models, { engine: opts.engine, hotwords: opts.hotwords, language: opts.language, threads });
    // 高精度模型偶尔会卡在一个词上重复几百遍（见 loops.js）：这种段落换快速模型重听。快速模型用到时才加载
    let backup = null;
    const redo = asr.engine === 'accurate' ? (samples) => {
      if (!backup) backup = createAsr(sherpa, models, { engine: 'fast', language: opts.language, threads });
      return backup.decode(samples);
    } : null;
    raw = [];
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      const r = await fixLoops(await asr.decode(p.samples), redo && (() => redo(p.samples)));
      if (r.loop) loops++;
      if (r.text) {
        raw.push({
          start: p.start / SR,
          end: (p.start + p.samples.length) / SR,
          text: r.text,
          tokens: r.tokens,
          times: r.times.map((t) => p.start / SR + t),
        });
      }
      onProgress?.({ stage: 'asr', done: i + 1, total: pieces.length });
    }
  }

  // 3. 区分说话人：逐句比对声纹（见 speakers.js），同时得到每个人的声纹
  if (!raw.length) return { duration, segments: [], voices: {} };
  if (opts.diarize === false) return { duration, segments: raw.map((r) => ({ start: r.start, end: r.end, speaker: 0, text: itn(r.text) })), voices: {}, loops };
  onProgress?.({ stage: 'speakers', done: 0, total: 1 });
  const extractor = voice.createExtractor(sherpa, models, Math.min(4, threads));
  const r = diarize(extractor, samples, raw, (ratio) => onProgress?.({ stage: 'speakers', done: ratio, total: 1 }));
  onProgress?.({ stage: 'speakers', done: 1, total: 1 });
  return { duration, segments: r.segments, voices: r.voices, loops };
}

async function transcribe({ tracks, modelsDir, ffmpeg = 'ffmpeg', language, numSpeakers, raw, engine, hotwords, onProgress }) {
  const sherpa = require('sherpa-onnx-node');
  const models = modelPaths(modelsDir);
  const all = [];
  const voices = {}; // 说话人标签 → 声纹
  let duration = 0;
  let loops = 0;
  const t0 = Date.now();
  for (let k = 0; k < tracks.length; k++) {
    const tr = tracks[k];
    onProgress?.({ track: k, tracks: tracks.length, stage: 'decode', done: 0, total: 1 });
    const samples = await decodeAudio(ffmpeg, tr.file, tr.channel);
    const r = await transcribeTrack(sherpa, models, samples, { language, engine, hotwords, numSpeakers: tracks.length === 1 ? numSpeakers : 0, raw: raw && raw[k] },
      (p) => onProgress?.({ track: k, tracks: tracks.length, ...p }));
    duration = Math.max(duration, r.duration);
    loops += r.loops || 0;
    const prefix = tracks.length > 1 || tr.label ? (tr.label || `音轨${k + 1}`) : '说话人';
    // 说话人按出场顺序编号
    const order = new Map();
    const label = (n) => `${prefix}${prefix === '说话人' ? '' : '-'}${n}`;
    for (const s of r.segments) {
      if (!order.has(s.speaker)) order.set(s.speaker, order.size + 1);
      all.push({ ...s, track: k, speaker: label(order.get(s.speaker)) });
    }
    for (const [sp, n] of order) if (r.voices[sp]) voices[label(n)] = r.voices[sp];
  }
  if (tracks.length === 2) {
    dropEcho(all);
    // 两路里只有一路有人说话（比如线下会议开着“线上”模式）：不用“现场/线上”前缀，直接叫说话人
    const used = new Set(all.map((s) => s.track));
    if (used.size === 1) {
      for (const s of all) s.speaker = '说话人' + s.speaker.split('-').pop();
      const keep = new Set(all.map((s) => s.speaker));
      for (const k of Object.keys(voices)) { const nk = '说话人' + k.split('-').pop(); const v = voices[k]; delete voices[k]; if (keep.has(nk)) voices[nk] = v; }
    }
  }
  all.sort((a, b) => a.start - b.start);
  // 同一个人连着说的短句并成一段，读起来像对话而不是碎句
  const merged = [];
  for (const s of all) {
    const prev = merged[merged.length - 1];
    if (prev && prev.speaker === s.speaker && s.start - prev.end < 2 && prev.text.length < 300) {
      if (prev.parts && s.parts) prev.parts.push(...s.parts); else prev.parts = undefined;
      prev.text += s.text; prev.end = s.end;
    } else merged.push({ start: round(s.start), end: round(s.end), speaker: s.speaker, text: s.text, ...(s.parts ? { parts: s.parts.slice() } : {}) });
  }
  for (const m of merged) m.end = round(m.end);
  const left = new Set(merged.map((m) => m.speaker));
  for (const k of Object.keys(voices)) if (!left.has(k)) delete voices[k];
  return { duration: round(duration), elapsed: round((Date.now() - t0) / 1000), segments: merged, voices, loops };
}

const round = (x) => Math.round(x * 100) / 100;

function bigrams(t) {
  const c = t.replace(/[\s，。！？、；：,.!?;:]/g, '');
  const set = new Map();
  for (let i = 0; i + 1 < c.length; i++) { const g = c.slice(i, i + 2); set.set(g, (set.get(g) || 0) + 1); }
  return set;
}
function similarity(a, b) {
  const x = bigrams(a); const y = bigrams(b);
  let nx = 0; let ny = 0; let both = 0;
  for (const v of x.values()) nx += v;
  for (const [g, v] of y) { ny += v; both += Math.min(v, x.get(g) || 0); }
  return nx + ny ? (2 * both) / (nx + ny) : 0;
}

const bare = (t) => String(t || '').replace(/[\s，。！？、；：,.!?;:]/g, '');
const count = (t, re) => (t.match(re) || []).length;
const numerals = (t) => t.match(/\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿]{2,}/g) || [];

/**
 * 现场这句是不是线上那句的回声（外放时麦克风把线上的人声又录了一遍）。
 * 判错的代价不对等：漏删只是多一行重复，误删会丢掉真话，所以从严——
 * 有否定词、数字或多出来的内容，都当作真话保留。
 */
function isEcho(micText, remoteText) {
  const a = bare(micText); const b = bare(remoteText);
  if (!a || !b) return false;
  if (a.length < 4) return a === b; // “好”“可以”这种短句，一字不差才算
  if (a.length > b.length * 1.25) return false; // 现场说得比线上长：有自己的内容
  const NEG = /[不没别未非否无勿莫]/g;
  if (count(a, NEG) > count(b, NEG)) return false; // “不同意” 对 “同意”
  const nb = new Set(numerals(b));
  if (numerals(a).some((n) => !nb.has(n))) return false; // 数字不一样
  const x = bigrams(a); const y = bigrams(b);
  let n = 0; let hit = 0;
  for (const [g, v] of x) { n += v; hit += Math.min(v, y.get(g) || 0); }
  return n > 0 && hit / n >= 0.8;
}

// 外放开会时，麦克风会把线上的人声再录一遍。第 0 路（现场）里和第 1 路（线上）同一时间、内容几乎一样的句子删掉。
function dropEcho(all) {
  const remote = all.filter((s) => s.track === 1);
  for (let i = all.length - 1; i >= 0; i--) {
    const a = all[i];
    if (a.track !== 0) continue;
    const near = remote.filter((b) => Math.min(a.end, b.end + 1) - Math.max(a.start, b.start - 1) > 0);
    if (near.length && isEcho(a.text, near.map((b) => b.text).join(''))) all.splice(i, 1);
  }
}

function fmtTime(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
}

function toPlainText(segments) {
  return segments.map((s) => `[${fmtTime(s.start)}] ${s.speaker}：${s.text}`).join('\n');
}

module.exports = { transcribe, toPlainText, fmtTime, modelPaths, cleanText, similarity, isEcho, dropEcho, SR };

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('用法：node src/engine/transcribe.js <音频文件> [第二路音频]'); process.exit(1); }
  const labels = files.length > 1 ? ['现场', '线上'] : [''];
  transcribe({
    tracks: files.map((file, i) => ({ file, label: labels[i] })),
    modelsDir: path.join(__dirname, '..', '..', 'models'), engine: process.env.ASR_ENGINE, hotwords: process.env.ASR_HOTWORDS,
    onProgress: (p) => { if (p.stage === 'asr' && p.done % 10 === 0) process.stderr.write(`  识别 ${p.done}/${p.total}\n`); },
  }).then((r) => {
    console.log(toPlainText(r.segments));
    console.error(`\n音频 ${fmtTime(r.duration)}，用时 ${r.elapsed} 秒，速度 ${(r.duration / r.elapsed).toFixed(1)} 倍`);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
