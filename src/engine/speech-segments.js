'use strict';
const { SR } = require('./asr');

const WINDOW_SIZE = 512;
const MAX_SPEECH_SAMPLES = 18 * SR;
const DETECTION_GAIN = 10 ** (12 / 20);

// 从第 14 至 18 秒每隔 10 ms 比较 64 ms 的原音能量，给尾段至少留 1 秒。
function quietCut(samples, start) {
  const last = Math.min(start + MAX_SPEECH_SAMPLES, samples.length - SR);
  let best = start + 14 * SR;
  let lowest = Infinity;
  for (let cut = best; cut <= last; cut += SR / 100) {
    let energy = 0;
    for (let i = cut - 512; i < cut + 512; i++) energy += samples[i] * samples[i];
    if (energy <= lowest) {
      lowest = energy;
      best = cut;
    }
  }
  return best;
}

function createSpeechDetector(sherpa, model, accurate) {
  const vad = new sherpa.Vad({
    sileroVad: { model, threshold: 0.5, minSilenceDuration: 0.4, minSpeechDuration: 0.25, windowSize: WINDOW_SIZE, maxSpeechDuration: 18 },
    sampleRate: SR, numThreads: 1, debug: false,
  }, 60);
  const boosted = accurate ? new Float32Array(WINDOW_SIZE) : null;
  return {
    accept(frame) {
      if (!boosted) return vad.acceptWaveform(frame);
      for (let i = 0; i < frame.length; i++) boosted[i] = Math.max(-1, Math.min(1, frame[i] * DETECTION_GAIN));
      vad.acceptWaveform(boosted);
    },
    isDetected: () => vad.isDetected(),
    flush: () => vad.flush(),
    drain(readOriginal, onPiece) {
      while (!vad.isEmpty()) {
        const segment = vad.front(false);
        const start = segment.start;
        // VAD 返回的是检测用的波形。识别和声纹都从原录音按绝对采样位置取。
        const samples = readOriginal(start, segment.samples.length);
        vad.pop();
        let offset = 0;
        while (accurate && samples.length - offset > MAX_SPEECH_SAMPLES) {
          const cut = quietCut(samples, offset);
          onPiece(start + offset, samples.subarray(offset, cut));
          offset = cut;
        }
        onPiece(start + offset, samples.subarray(offset));
      }
    },
  };
}

module.exports = { createSpeechDetector, WINDOW_SIZE, MAX_SPEECH_SAMPLES };
