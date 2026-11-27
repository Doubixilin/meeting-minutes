'use strict';
// 声纹：把一段人声变成一个向量，用向量的相似度判断是不是同一个人。
const SR = 16000;

function createExtractor(sherpa, models, threads = 2) {
  return new sherpa.SpeakerEmbeddingExtractor({ model: models.embedding, numThreads: threads, debug: 0 });
}

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** 提取声纹；人声太短（不到 0.6 秒）返回 null */
function embed(extractor, samples) {
  if (!samples || samples.length < SR * 0.6) return null;
  const stream = extractor.createStream();
  stream.acceptWaveform({ samples, sampleRate: SR });
  stream.inputFinished();
  if (!extractor.isReady(stream)) return null;
  return normalize(extractor.compute(stream, false));
}

function cosine(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

// 实时分人：来一句比一句。和已有的某个人足够像就归给他，否则算新的人。
class LiveSpeakers {
  /** @param {{name:string, emb:number[]|Float32Array}[]} known 声纹库里已经认识的人 */
  constructor(known = [], opts = {}) {
    this.same = opts.same ?? 0.42; // 和本场已出现的人比
    this.knownMin = opts.knownMin ?? 0.5; // 和声纹库比，要求更严
    this.known = known.map((k) => ({ name: k.name, emb: Float32Array.from(k.emb) }));
    this.clusters = []; // { label, name, sum, emb, count, seconds }
  }

  /** @returns {{label:string, name:string, isNew:boolean}|null} */
  assign(emb, seconds = 1) {
    if (!emb) return null;
    let best = null; let bestSim = -1;
    for (const c of this.clusters) { const s = cosine(c.emb, emb); if (s > bestSim) { bestSim = s; best = c; } }
    let isNew = false;
    if (!best || bestSim < this.same) {
      best = { label: String(this.clusters.length + 1), name: '', sum: new Float32Array(emb.length), emb, count: 0, seconds: 0 };
      this.clusters.push(best);
      isNew = true;
    }
    // 长句子的声纹更可靠，按时长加权
    const w = Math.min(seconds, 10);
    for (let i = 0; i < emb.length; i++) best.sum[i] += emb[i] * w;
    best.emb = normalize(best.sum);
    best.count++; best.seconds += seconds;
    if (!best.name && !best.named) {
      const k = matchVoice(this.known, best.emb, this.knownMin, this.clusters.filter((c) => c !== best).map((c) => c.name));
      if (k) best.name = k.name;
    }
    return { label: best.label, name: best.name, isNew };
  }

  rename(label, name) {
    const c = this.clusters.find((x) => x.label === label);
    if (!c) return null;
    c.name = name; c.named = true;
    return c;
  }
}

/** 在声纹库里找最像的人；taken 里的名字（本场已经分给别人的）跳过 */
function matchVoice(known, emb, min = 0.5, taken = []) {
  let best = null; let bestSim = min;
  for (const k of known) {
    if (taken.includes(k.name)) continue;
    const s = cosine(Float32Array.from(k.emb), emb);
    if (s >= bestSim) { bestSim = s; best = { name: k.name, id: k.id, score: s }; }
  }
  return best;
}

module.exports = { createExtractor, embed, cosine, normalize, LiveSpeakers, matchVoice, SR };
