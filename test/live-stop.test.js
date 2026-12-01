'use strict';
// 实时转写收尾的回归测试（需要模型和样本音频，缺了就跳过）：node test/live-stop.test.js
//
// 出过的问题：双轨录音时点“结束”，第一路（麦克风）没话可收尾，就提前发了“全部识别完”，
// 主进程随即结束识别进程，第二路（线上）的最后一句没进终稿。
// 要求：不管哪一路有尾句，“完成”只发一次，而且在所有句子都出来之后。
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const models = path.join(root, 'models');
const sample = [path.join(root, 'data', 'sample', 'meeting.wav'), path.join(root, 'data', 'sample', 'four-speakers-zh.wav')].find((f) => fs.existsSync(f));
if (!fs.existsSync(path.join(models, 'sense-voice', 'model.int8.onnx')) || !sample) {
  console.log('跳过：没有模型或样本音频（先运行 npm run models 和 bash test/make-sample.sh）');
  process.exit(0);
}
let ffmpeg = 'ffmpeg';
try { ffmpeg = require('ffmpeg-static') || 'ffmpeg'; } catch {}
const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', sample, '-t', '8', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { maxBuffer: 1 << 26 });
const speech = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
const silence = new Int16Array(speech.length);

const port = new EventEmitter();
let events = [];
let onEvent = null;
port.postMessage = (m) => { events.push(m); if (onEvent) onEvent(m); };
process.parentPort = port;
require('../src/engine/worker.js');
const send = (data) => port.emit('message', { data });
const waitFor = (type, ms) => new Promise((resolve, reject) => {
  const hit = events.find((e) => e.type === type);
  if (hit) return resolve(hit);
  const timer = setTimeout(() => { onEvent = null; reject(new Error('等不到 ' + type)); }, ms);
  onEvent = (m) => { if (m.type === type) { clearTimeout(timer); onEvent = null; resolve(m); } };
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 每次 4000 个采样（0.25 秒）送一包，和真实录音一样；送完立刻停止
async function scenario(name, tracks, feed, expectFinals, engine = 'fast') {
  events = [];
  send({ type: 'live:start', tracks: Object.keys(tracks), modelsDir: models, voices: [], engine });
  await waitFor('live:ready', 30000);
  const n = Math.floor(feed * 16000 / 4000);
  for (let i = 0; i < n; i++) {
    for (const [t, data] of Object.entries(tracks)) send({ type: 'live:chunk', track: t, pcm: data.slice(i * 4000, (i + 1) * 4000) });
  }
  send({ type: 'live:stop' });
  await waitFor('live:stopped', 30000);
  await sleep(1500); // 再等一会儿，看有没有“完成之后才冒出来的句子”或第二次完成通知
  const order = events.filter((e) => e.type === 'live:final' || e.type === 'live:stopped').map((e) => (e.type === 'live:final' ? `句子(${e.track})` : '完成'));
  const stops = order.filter((x) => x === '完成').length;
  const finals = order.filter((x) => x !== '完成');
  const problems = [];
  if (stops !== 1) problems.push(`“完成”发了 ${stops} 次`);
  if (order[order.length - 1] !== '完成') problems.push('“完成”之后还有句子：' + order.join(' → '));
  for (const t of expectFinals) if (!finals.includes(`句子(${t})`)) problems.push(`${t} 这一路的句子没出来`);
  if (!expectFinals.length && finals.length) problems.push('全静音却出了字');
  const done = events.find((e) => e.type === 'live:stopped');
  if (done && done.complete !== true) problems.push('完成通知没有标明“完整”');
  console.log(problems.length ? `✗ ${name}：${problems.join('；')}` : `✓ ${name}（${order.join(' → ')}）`);
  return problems.length;
}

// 长静音后才开口，再在说话中途停止。逐窗用原音重听，核对 raw 里可复用的文字和绝对词时间。
async function accurateTail() {
  const assert = require('node:assert/strict');
  const { modelPaths, createAsr, SR } = require('../src/engine/asr');
  const { fixLoops } = require('../src/engine/loops');
  const sherpa = require('sherpa-onnx-node');
  const modelFiles = modelPaths(models);
  const lead = 61 * SR;
  const pcm = new Int16Array(lead + 2.5 * SR);
  pcm.set(speech.subarray(0, pcm.length - lead), lead);
  const bad = await scenario('高精度，长静音后的尾句', { mic: pcm }, pcm.length / SR, ['mic'], 'accurate');
  if (bad) return bad;

  const asr = createAsr(sherpa, modelFiles, { engine: 'accurate', threads: 4 });
  let backup;
  for (const { raw } of events.filter((e) => e.type === 'live:final')) {
    const start = Math.round(raw.start * SR);
    const end = Math.round(raw.end * SR);
    assert.ok(start >= lead - 0.4 * SR && end > lead && end <= pcm.length);
    const source = Float32Array.from(pcm.subarray(start, end), (v) => v / 32768);
    const expected = await fixLoops(await asr.decode(source), () => {
      backup ||= createAsr(sherpa, modelFiles, { engine: 'fast', threads: 2 });
      return backup.decode(source);
    });
    assert.equal(raw.text, expected.text);
    assert.deepEqual(raw.tokens, expected.tokens);
    assert.deepEqual(raw.times, expected.times.map((s) => start / SR + s));
  }
  return 0;
}

(async () => {
  let bad = 0;
  // 说到一半就停：最后一句只能靠“停止时收尾”才出得来
  bad += await scenario('麦克风静音，线上说到一半就停', { mic: silence, sys: speech }, 2.5, ['sys']);
  bad += await scenario('线上静音，麦克风说到一半就停', { mic: speech, sys: silence }, 2.5, ['mic']);
  bad += await scenario('两路都说到一半就停', { mic: speech, sys: speech }, 2.5, ['mic', 'sys']);
  bad += await scenario('两路都没有声音', { mic: silence, sys: silence }, 2, []);
  bad += await scenario('只有一路（线下会议）', { mic: speech }, 2.5, ['mic']);
  if (require('../src/engine/asr').hasAccurate(models)) bad += await accurateTail();
  console.log(bad ? `${bad} 个场景不通过` : '实时转写场景全部通过');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('测试出错：', e.message); process.exit(1); });
