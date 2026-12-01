'use strict';
// 语音识别：把一小段人声变成文字和逐字时间。
// 两个模型：
//   高精度（Fun-ASR-Nano）：带语言模型，专业词和数字听得准，支持热词；约 14 倍速
//   快速（SenseVoice）：很快（约 80 倍速），但专业词容易听错；也用于录音时“说到一半”的预览
// Fun-ASR-Nano 有些句子不带标点，用标点模型补上。
const fs = require('fs');
const path = require('path');
const os = require('os');

const SR = 16000;
const PUNCT = '，。！？、；：,.!?;:';

function modelPaths(modelsDir) {
  const p = {
    asr: path.join(modelsDir, 'sense-voice', 'model.int8.onnx'),
    tokens: path.join(modelsDir, 'sense-voice', 'tokens.txt'),
    vad: path.join(modelsDir, 'silero_vad.onnx'),
    embedding: path.join(modelsDir, 'speaker-embedding.onnx'),
  };
  const missing = Object.values(p).filter((f) => !fs.existsSync(f));
  if (missing.length) throw new Error('缺少模型文件：' + missing.map((f) => path.basename(f)).join('、'));
  const n = path.join(modelsDir, 'funasr-nano');
  const nano = { encoderAdaptor: path.join(n, 'encoder_adaptor.int8.onnx'), llm: path.join(n, 'llm.int8.onnx'), embedding: path.join(n, 'embedding.int8.onnx'), tokenizer: path.join(n, 'Qwen3-0.6B') };
  if (Object.values(nano).every((f) => fs.existsSync(f))) p.nano = nano;
  const punct = path.join(modelsDir, 'punct', 'model.int8.onnx');
  if (fs.existsSync(punct)) p.punct = punct;
  return p;
}

function hasAccurate(modelsDir) {
  try { return !!modelPaths(modelsDir).nano; } catch { return false; }
}

function cleanText(t) {
  return String(t || '').replace(/<\|[^|]*\|>/g, '').trim();
}

/** 把用户填的专有名词整理成热词串 */
function hotwordsFrom(glossary) {
  const words = String(glossary || '').split(/[\s,，、;；\n]+/).map((w) => w.trim()).filter((w) => w && w.length <= 20);
  return [...new Set(words)].slice(0, 60).join(',');
}

// “O C R 工具” → “OCR工具”：模型有时把英文缩写拆成带空格的单个大写字母。
// 只合并“逐个字母拼读”的情况；“and I”这种正常单词之间的空格不动。
function joinLetters(tokens) {
  const out = tokens.slice();
  for (let i = 1; i < out.length; i++) {
    if (/^ [A-Z]$/.test(out[i]) && /^[A-Z]{1,5}$/.test(out[i - 1].trim())) out[i] = out[i].trim();
  }
  return out;
}

// 去掉标点，但数字内部的分隔符不是标点：3.5、1,200、12:30、v2.1 里的点、逗号、冒号都要留着。
function stripPunct(tokens) {
  const joined = tokens.join('');
  const keep = new Set();
  for (let i = 1; i < joined.length - 1; i++) {
    if ('.,:'.includes(joined[i]) && /\d/.test(joined[i - 1]) && /\d/.test(joined[i + 1])) keep.add(i);
  }
  let pos = 0;
  return tokens.map((t) => {
    let out = '';
    for (const c of t) { if (!PUNCT.includes(c) || keep.has(pos)) out += c; pos += c.length; }
    return out;
  });
}

// 一段话里的所有数值（连同内部的小数点等），用来核对补标点前后数值没变
const numbersIn = (text) => (String(text).match(/\d+(?:[.,:]\d+)*/g) || []).join('|');
const lettersIn = (text) => (String(text).match(/[A-Za-z]+/g) || []).join('|').toLowerCase();

/**
 * 给没有标点的一段文字补标点，同时保持“逐字时间”能对上：标点并进它前面那个词。
 * 对不上就原样返回，绝不丢字。
 */
function addPunct(punct, tokens) {
  const plain = tokens.join('');
  if (!punct || plain.replace(/\s/g, '').length < 8) return tokens;
  let marked;
  try { marked = punct.addPunct(plain); } catch { return tokens; }
  if (typeof marked !== 'string' || !marked) return tokens;
  const out = [];
  let pos = 0;
  const skipWs = () => { while (pos < marked.length && /\s/.test(marked[pos])) pos++; };
  for (const tk of tokens) {
    const body = tk.trim();
    if (!body) { out.push(tk); continue; }
    skipWs();
    if (marked.substr(pos, body.length).toLowerCase() !== body.toLowerCase()) return tokens;
    pos += body.length;
    let tail = '';
    while (pos < marked.length && PUNCT.includes(marked[pos])) { tail += marked[pos]; pos++; }
    out.push(tk + tail);
  }
  return out;
}

// 高精度模型用几个线程（实测，结果文字不受影响）：
//   苹果芯片只有 4 个大核，多了反而慢：M4 上 4 线程 21 倍速，8 线程 14 倍速
//   Windows 笔记本核多：Ryzen AI 9 HX 370 上 4 线程 7.6 倍速，8 线程 10.8 倍速，再多不再变快
function nanoThreads(threads) {
  if (process.platform === 'darwin') return Math.min(threads, 4);
  return Math.min(threads, Math.max(2, Math.floor(os.cpus().length / 2)));
}

function usesAccurateModel(models, engine) {
  return engine !== 'fast' && !!models.nano;
}

/**
 * @param {{engine?:'accurate'|'fast', hotwords?:string, language?:string, threads?:number}} opts
 * @returns {{engine:string, decode:(samples:Float32Array)=>Promise<{text:string,tokens:string[],times:number[]}>}}
 */
function createAsr(sherpa, models, opts = {}) {
  const threads = opts.threads || Math.max(2, Math.min(8, os.cpus().length - 2));
  const accurate = usesAccurateModel(models, opts.engine);
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SR, featureDim: 80 },
    modelConfig: accurate
      ? { funasrNano: { ...models.nano, ...(opts.hotwords ? { hotwords: opts.hotwords } : {}) }, tokens: '', numThreads: nanoThreads(threads), provider: 'cpu', debug: 0 }
      : { senseVoice: { model: models.asr, language: opts.language || 'zh', useInverseTextNormalization: 1 }, tokens: models.tokens, numThreads: threads, provider: 'cpu', debug: 0 },
  });
  let punct = null;
  if (accurate && models.punct) {
    try { punct = new sherpa.OfflinePunctuation({ model: { ctTransformer: models.punct, numThreads: 1, debug: 0, provider: 'cpu' } }); } catch (e) { console.error('标点模型加载失败：', e.message); }
  }
  return {
    engine: accurate ? 'accurate' : 'fast',
    async decode(samples) {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: SR });
      await recognizer.decodeAsync(stream);
      const r = recognizer.getResult(stream);
      let tokens = (r.tokens || []).slice();
      const times = (r.timestamps || []).slice();
      let text = cleanText(r.text);
      if (accurate && tokens.length && times.length === tokens.length && cleanText(tokens.join('')).replace(/\s/g, '') === text.replace(/\s/g, '')) {
        tokens = joinLetters(tokens);
        // 标点太少（平均 30 个字还不到一个）或者句尾没有标点：补标点
        const body = tokens.join('');
        const marks = [...body].filter((c) => PUNCT.includes(c)).length;
        if (marks * 30 < body.length || !PUNCT.includes(body.trim().slice(-1))) {
          const bare = stripPunct(tokens);
          const marked = addPunct(punct, bare);
          // 补不上，或者补完之后数值、英文单词和原来对不上：保留模型原来的输出
          const before = tokens.join(''); const after = marked.join('');
          if (marked !== bare && numbersIn(after) === numbersIn(before) && lettersIn(after) === lettersIn(before)) tokens = marked;
        }
        text = tokens.join('').trim();
      }
      return { text, tokens, times };
    },
  };
}

module.exports = { modelPaths, hasAccurate, usesAccurateModel, createAsr, cleanText, hotwordsFrom, joinLetters, stripPunct, addPunct, numbersIn, SR };
