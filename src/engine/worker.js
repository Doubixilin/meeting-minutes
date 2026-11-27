'use strict';
// 语音识别子进程：识别很吃 CPU，放在单独的进程里，界面不会卡。
// 两种用法：
//   1. transcribe：把录好的文件整段转写（区分说话人更准）
//   2. live:*：录音过程中边录边出字，每说完一句出一行，并粗分说话人
const os = require('os');
const { transcribe, isEcho } = require('./transcribe');
const { modelPaths, createAsr } = require('./asr');
const voice = require('./voice');
const { itn } = require('./itn');
const { fixLoops } = require('./loops');

const port = process.parentPort;
const SR = 16000;
const WIN = 512;

// ---------- 实时 ----------
let live = null;

// 加载模型很慢（Windows 上十几秒），所以应用一打开就先在后台加载好，点录音时直接用
let warm = null;
function loadLiveModels(job) {
  const key = JSON.stringify([job.modelsDir, job.engine || '', job.hotwords || '']);
  if (warm && warm.key === key) return warm;
  const sherpa = require('sherpa-onnx-node');
  const models = modelPaths(job.modelsDir);
  const threads = Math.max(2, Math.min(4, os.cpus().length - 2));
  // 整句用主识别模型（结果会直接作为最终文字稿）；“说到一半”的预览只求快
  const asr = createAsr(sherpa, models, { engine: job.engine, hotwords: job.hotwords, threads });
  const quick = asr.engine === 'fast' ? asr : createAsr(sherpa, models, { engine: 'fast', threads: 2 });
  const extractor = voice.createExtractor(sherpa, models, 2);
  warm = { key, sherpa, models, asr, quick, extractor };
  return warm;
}

function startLive(job) {
  const { sherpa, models, asr, quick, extractor } = loadLiveModels(job);
  const two = job.tracks.length > 1;
  const tracks = {};
  for (const name of job.tracks) {
    tracks[name] = {
      name,
      prefix: two ? (name === 'mic' ? '现场-' : '线上-') : '说话人',
      vad: new sherpa.Vad({
        sileroVad: { model: models.vad, threshold: 0.5, minSilenceDuration: 0.4, minSpeechDuration: 0.25, windowSize: WIN, maxSpeechDuration: 18 },
        sampleRate: SR, numThreads: 1, debug: false,
      }, 60),
      left: new Float32Array(0), // 不足一个窗口的零头
      fed: 0, // 已经喂给断句器的采样数
      speaking: false,
      cur: [], curLen: 0, // 正在说的这一句（用于“说到一半”的预览）
      pre: [], preLen: 0, // 开口前的一小段，避免吞掉第一个字
      lastPartialAt: 0,
      speakers: new voice.LiveSpeakers(job.voices || []),
      lastSpeaker: null,
      recent: [], // 最近几句，用来去掉外放造成的重复
    };
  }
  live = { sherpa, asr, quick, extractor, tracks, queue: [], running: false, seq: 0, partialBusy: false, stopped: false };
  port.postMessage({ type: 'live:ready' });
}

function pushLive(name, pcm) {
  const t = live?.tracks[name];
  if (!t) return;
  const i16 = pcm instanceof Int16Array ? pcm : new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
  const f = new Float32Array(t.left.length + i16.length);
  f.set(t.left, 0);
  for (let i = 0; i < i16.length; i++) f[t.left.length + i] = i16[i] / 32768;
  let o = 0;
  for (; o + WIN <= f.length; o += WIN) {
    const w = f.subarray(o, o + WIN);
    t.vad.acceptWaveform(w);
    t.fed += WIN;
    const det = t.vad.isDetected();
    if (det) {
      if (!t.speaking) { t.speaking = true; t.cur = t.pre.slice(); t.curLen = t.preLen; t.lastPartialAt = t.curLen; }
      t.cur.push(Float32Array.from(w)); t.curLen += WIN;
    } else {
      if (t.speaking) { t.speaking = false; }
      t.pre.push(Float32Array.from(w)); t.preLen += WIN;
      while (t.preLen > SR * 0.4) { t.preLen -= t.pre[0].length; t.pre.shift(); }
    }
    drain(t);
  }
  t.left = f.slice(o);
  maybePartial(t);
}

function drain(t, kick = true) {
  while (!t.vad.isEmpty()) {
    const seg = t.vad.front(false);
    live.queue.push({ t, start: seg.start, samples: Float32Array.from(seg.samples) });
    t.vad.pop();
    // 这一句已经交出去了；如果还在接着说（太长被强制断开），预览从头再攒
    t.cur = []; t.curLen = 0; t.lastPartialAt = 0;
  }
  if (kick) pump();
}

// 只发一次“全部识别完”。主进程收到它才会采用实时结果，否则改用录音文件重新转写
function finishLive() {
  if (!live || live.stopSent) return;
  live.stopSent = true;
  port.postMessage({ type: 'live:stopped', complete: !live.failed });
}

async function pump() {
  if (!live || live.running) return;
  live.running = true;
  try {
    while (live && live.queue.length) {
      const job = live.queue.shift();
      const t = job.t;
      // 高精度模型卡在一个词上重复时（见 loops.js），这一句换快速模型重听。
      // 快速模型同时在做“说到一半”的预览，等它手上那次做完再用
      const r = await fixLoops(await live.asr.decode(job.samples), live.quick === live.asr ? null : async () => {
        while (live && live.partialBusy) await new Promise((ok) => setTimeout(ok, 20));
        if (!live) return null;
        live.partialBusy = true;
        try { return await live.quick.decode(job.samples); } finally { if (live) live.partialBusy = false; }
      });
      if (!live) return;
      const text = r.text;
      if (!text) { port.postMessage({ type: 'live:partial', track: t.name, text: '' }); continue; }
      const start = job.start / SR; const dur = job.samples.length / SR; const end = start + dur;
      // 分人：太短的句子声纹不可靠，沿用这一路上一句的人
      let who = null;
      try { who = t.speakers.assign(voice.embed(live.extractor, job.samples), dur); } catch {}
      if (!who) who = t.lastSpeaker || t.speakers.assign(voice.embed(live.extractor, padTo(job.samples, SR)), dur) || { label: '1', name: '' };
      t.lastSpeaker = who;
      const id = ++live.seq;
      const item = { id, track: t.name, start, end, text: itn(text), label: who.label, speaker: who.name || t.prefix + who.label, known: !!who.name };
      // 外放开会：麦克风把线上的声音又录了一遍。和另一路同一时间、内容相近的，现场这句不显示
      let echo = false; const retract = [];
      const other = Object.values(live.tracks).find((x) => x !== t);
      if (other) {
        const near = other.recent.filter((x) => Math.min(end, x.end + 1.5) - Math.max(start, x.start - 1.5) > 0);
        if (t.name === 'mic') echo = near.length > 0 && isEcho(text, near.map((x) => x.text).join(''));
        else for (const x of near) if (!x.echo && isEcho(x.text, text)) { x.echo = true; retract.push(x.id); }
      }
      item.echo = echo;
      t.recent.push({ id, start, end, text, echo }); if (t.recent.length > 12) t.recent.shift();
      port.postMessage({
        type: 'live:final', ...item,
        raw: { start, end, text, tokens: r.tokens, times: r.times.map((x) => start + x) },
        ...(r.loop ? { loop: r.loop } : {}),
      });
      for (const rid of retract) port.postMessage({ type: 'live:retract', id: rid });
    }
  } catch (e) {
    if (live) live.failed = true;
    port.postMessage({ type: 'live:error', error: e.message || String(e) });
  } finally {
    if (live) {
      live.running = false;
      if (live.stopped && (!live.queue.length || live.failed)) finishLive();
    }
  }
}

function padTo(samples, n) {
  if (samples.length >= n) return samples;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = samples[i % samples.length];
  return out;
}

// 说到一半的预览：每多说 1 秒左右，把目前这半句识别一下显示出来
async function maybePartial(t) {
  if (!live || !t.speaking || live.partialBusy || live.running || live.queue.length) return;
  if (t.curLen < SR * 0.8 || t.curLen - t.lastPartialAt < SR * 1.0) return;
  live.partialBusy = true;
  t.lastPartialAt = t.curLen;
  try {
    const buf = new Float32Array(t.curLen);
    let o = 0; for (const c of t.cur) { buf.set(c, o); o += c.length; }
    const gen = t.cur;
    const r = await live.quick.decode(buf);
    // 识别期间这一句可能已经说完并交出去了，那就不要再显示旧的半句
    if (live && t.cur === gen && t.speaking) port.postMessage({ type: 'live:partial', track: t.name, text: r.text });
  } catch {} finally { if (live) live.partialBusy = false; }
}

function stopLive() {
  if (!live) return port.postMessage({ type: 'live:stopped', complete: false });
  // 先把每一路剩下的声音都交给断句器并取出最后几句，再宣布“停止”。
  // 之前是刷完第一路就可能发出完成通知，另一路的最后一句还没识别就被丢掉了。
  for (const t of Object.values(live.tracks)) { t.vad.flush(); drain(t, false); }
  live.stopped = true;
  if (live.running) return; // 正在识别：等它把队列清空后由 pump 发完成通知
  if (live.queue.length) pump(); else finishLive();
}

port.on('message', async (e) => {
  const job = e.data;
  if (!job) return;
  try {
    if (job.type === 'live:warm') { const t0 = Date.now(); loadLiveModels(job); return port.postMessage({ type: 'live:warmed', ms: Date.now() - t0 }); }
    if (job.type === 'live:start') return startLive(job);
    if (job.type === 'live:chunk') return pushLive(job.track, job.pcm);
    if (job.type === 'live:stop') return stopLive();
    if (job.type === 'live:emb') {
      const c = live?.tracks[job.track]?.speakers.clusters.find((x) => x.label === job.label);
      return port.postMessage({ type: 'live:emb', req: job.req, emb: c ? Array.from(c.emb) : null });
    }
    if (job.type === 'live:name') {
      // 录音中给某个人起了名字：把名字和当前的声纹交回去存进声纹库
      const c = live?.tracks[job.track]?.speakers.rename(job.label, job.name);
      if (c) port.postMessage({ type: 'live:voice', name: job.name, emb: Array.from(c.emb, (x) => Math.round(x * 1e5) / 1e5), track: job.track, label: job.label });
      return;
    }
  } catch (err) {
    return port.postMessage({ type: 'live:error', error: err.message || String(err) });
  }
  if (job.type !== 'transcribe') return;
  try {
    const result = await transcribe({
      tracks: job.tracks, modelsDir: job.modelsDir, ffmpeg: job.ffmpeg, numSpeakers: job.numSpeakers, raw: job.raw, engine: job.engine, hotwords: job.hotwords,
      onProgress: (p) => port.postMessage({ type: 'progress', id: job.id, ...p }),
    });
    port.postMessage({ type: 'done', id: job.id, result });
  } catch (err) {
    port.postMessage({ type: 'error', id: job.id, error: err.message || String(err) });
  }
});
