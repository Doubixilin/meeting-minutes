'use strict';
const assert = require('node:assert/strict');
const { SR, usesAccurateModel } = require('../src/engine/asr');
const { createSpeechDetector, WINDOW_SIZE, MAX_SPEECH_SAMPLES } = require('../src/engine/speech-segments');

// 固定一个检测窗，让切点、增益和识别原音可以脱离模型逐样本比较。
function check(accurate, samples, expectedLengths) {
  const start = 50123;
  const frame = new Float32Array(WINDOW_SIZE);
  frame.set([-0.7, -0.05, 0, 0.1, 0.5]);
  const before = frame.slice();
  let detectedFrame;
  class Vad {
    acceptWaveform(input) { detectedFrame = input.slice(); }
    flush() { this.segment = { start, samples: new Float32Array(samples.length) }; }
    isEmpty() { return !this.segment; }
    front() { return this.segment; }
    pop() { this.segment = null; }
  }
  const detector = createSpeechDetector({ Vad }, '', accurate);
  detector.accept(frame);
  assert.deepEqual(frame, before);
  const expectedFrame = accurate ? before.map((v) => Math.max(-1, Math.min(1, v * 10 ** (12 / 20)))) : before;
  assert.deepEqual(detectedFrame, expectedFrame);

  detector.flush();
  const pieces = [];
  detector.drain((pos, len) => {
    assert.equal(pos, start);
    assert.equal(len, samples.length);
    return samples;
  }, (pos, audio) => pieces.push({ pos, audio }));
  assert.deepEqual(pieces.map((p) => p.audio.length), expectedLengths);
  let offset = 0;
  for (const { pos, audio } of pieces) {
    assert.equal(pos, start + offset);
    assert.deepEqual(audio, samples.subarray(offset, offset + audio.length));
    offset += audio.length;
  }
  assert.equal(offset, samples.length);
}

const long = new Float32Array(42 * SR).fill(0.8);
assert.equal(usesAccurateModel({}, 'accurate'), false); // 只安装快速模型时会回退
assert.equal(usesAccurateModel({ nano: {} }, 'fast'), false);
assert.equal(usesAccurateModel({ nano: {} }), true);
for (const cut of [16 * SR, 31 * SR]) long.fill(0, cut - 512, cut + 512);
check(true, long, [16 * SR, 15 * SR, 11 * SR]);
check(false, long, [long.length]);
check(true, long.subarray(0, MAX_SPEECH_SAMPLES), [MAX_SPEECH_SAMPLES]);
// 只超一个采样也不丢尾音。全窗同能量时取最后一个合适的切点。
check(true, new Float32Array(MAX_SPEECH_SAMPLES + 1).fill(0.1), [17 * SR, SR + 1]);
console.log('语音检测增益、低能量切点与原音连续性全部通过');
