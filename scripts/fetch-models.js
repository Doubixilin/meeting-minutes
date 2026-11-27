'use strict';
// 下载本地语音模型和文字识别模型到 models/（共约 1.3 GB）。已存在的文件会跳过。
// 用法：node scripts/fetch-models.js          全部下载
//       node scripts/fetch-models.js --fast   只下载“快速”模式需要的（约 280 MB）
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const DIR = path.join(__dirname, '..', 'models');
const GH = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const HF = 'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main';
const OCR = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.4.0';
const NANO = 'sherpa-onnx-funasr-nano-int8-2025-12-30';
const PUNCT = 'sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8';

// 单个文件
const FILES = [
  { name: 'sense-voice/model.int8.onnx', url: `${HF}/model.int8.onnx`, size: 239233841 }, // 快速识别，也用于录音时的半句预览
  { name: 'sense-voice/tokens.txt', url: `${HF}/tokens.txt` },
  { name: 'silero_vad.onnx', url: `${GH}/asr-models/silero_vad.onnx`, size: 643854 }, // 断句
  { name: 'speaker-embedding.onnx', url: `${GH}/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx`, size: 39593762 }, // 声纹
  // 录屏画面上的文字识别（PP-OCRv5 小模型，由 RapidOCR 项目转换成 ONNX 格式）
  { name: 'ocr/det.onnx', url: `${OCR}/onnx/PP-OCRv5/det/ch_PP-OCRv5_mobile_det.onnx`, size: 4819576 }, // 找出每一行字在哪
  { name: 'ocr/rec.onnx', url: `${OCR}/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile_infer.onnx`, size: 16631306 }, // 认字
  { name: 'ocr/dict.txt', url: `${OCR}/paddle/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile_infer/ppocrv5_dict.txt`, size: 74012 }, // 字表
];
// 压缩包：下载后只取出需要的文件
const ARCHIVES = [
  {
    accurate: true, // 高精度识别 Fun-ASR-Nano（压缩包约 840 MB）
    url: `${GH}/asr-models/${NANO}.tar.bz2`,
    files: { [`${NANO}/encoder_adaptor.int8.onnx`]: 'funasr-nano/encoder_adaptor.int8.onnx', [`${NANO}/llm.int8.onnx`]: 'funasr-nano/llm.int8.onnx', [`${NANO}/embedding.int8.onnx`]: 'funasr-nano/embedding.int8.onnx', [`${NANO}/Qwen3-0.6B`]: 'funasr-nano/Qwen3-0.6B' },
  },
  {
    accurate: true, // 标点（压缩包约 65 MB）
    url: `${GH}/punctuation-models/${PUNCT}.tar.bz2`,
    files: { [`${PUNCT}/model.int8.onnx`]: 'punct/model.int8.onnx' },
  },
];

const fastOnly = process.argv.includes('--fast');
const curl = (dest, url) => execFileSync('curl', ['-fL', '--retry', '5', '--retry-delay', '2', '-C', '-', '-o', dest, url], { stdio: 'inherit' });

for (const f of FILES) {
  const dest = path.join(DIR, f.name);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0 && (!f.size || fs.statSync(dest).size === f.size)) { console.log('已有', f.name); continue; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  console.log('下载', f.name);
  curl(dest, f.url);
  if (f.size && fs.statSync(dest).size !== f.size) throw new Error(`${f.name} 大小不对，请重试`);
}

for (const a of ARCHIVES) {
  if (a.accurate && fastOnly) continue;
  const targets = Object.values(a.files).map((t) => path.join(DIR, t));
  if (targets.every((t) => fs.existsSync(t))) { console.log('已有', Object.values(a.files).join('、')); continue; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'minutes-models-'));
  const tar = path.join(tmp, 'model.tar.bz2');
  console.log('下载', path.basename(a.url));
  curl(tar, a.url);
  execFileSync('tar', ['-xjf', tar, '-C', tmp, ...Object.keys(a.files)]);
  for (const [from, to] of Object.entries(a.files)) {
    const dest = path.join(DIR, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(path.join(tmp, from), dest, { recursive: true });
  }
  console.log('已解压到', path.join(DIR, path.dirname(Object.values(a.files)[0])));
  console.log('临时文件在', tmp, '，可以手动删除');
}
console.log('模型就绪：', DIR);
