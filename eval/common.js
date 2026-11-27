'use strict';
// 评测共用：读用例清单、切出音频片段、跑一遍转写。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync, execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DATA = process.env.EVAL_DATA || path.join(ROOT, 'data', 'eval'); // 录音和标准答案都是私密内容，放在不入库的 data/ 下
const MODELS = path.join(ROOT, 'models');
const FFMPEG = require('ffmpeg-static');

const expand = (p, base) => {
  if (!p) return p;
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return path.isAbsolute(p) ? p : path.join(base, p);
};

/**
 * 用例清单 data/eval/cases.json：
 * { "cases": [ { "id", "audio", "start"?, "end"?, "ref"?, "terms"?: [], "synthetic"?: true, "note"? } ] }
 * audio、ref 可写相对 data/eval 的路径或 ~/ 开头的路径；ref 默认 refs/<id>.txt。
 */
function loadCases(only) {
  const file = path.join(DATA, 'cases.json');
  if (!fs.existsSync(file)) throw new Error(`没有用例清单：${file}\n可参考 eval/cases.example.json`);
  const list = JSON.parse(fs.readFileSync(file, 'utf8')).cases || [];
  const want = only ? new Set(only.split(',')) : null;
  return list.filter((c) => !want || want.has(c.id)).map((c) => ({
    ...c,
    audio: expand(c.audio, DATA),
    ref: expand(c.ref || `refs/${c.id}.txt`, DATA),
    terms: c.terms || [],
  }));
}

/** 把用例的音频（按 start/end 截取）转成 16k 单声道 wav，缓存在 data/eval/cache/ */
function clipOf(c) {
  if (!fs.existsSync(c.audio)) throw new Error(`找不到录音：${c.audio}`);
  const dir = path.join(DATA, 'cache');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${c.id}.wav`);
  const stamp = path.join(dir, `${c.id}.src`);
  const key = JSON.stringify([c.audio, fs.statSync(c.audio).mtimeMs, c.start || 0, c.end || null]);
  if (fs.existsSync(out) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === key) return out;
  const args = ['-v', 'error', '-y', '-nostdin'];
  if (c.start) args.push('-ss', String(c.start));
  if (c.end) args.push('-to', String(c.end));
  args.push('-i', c.audio, '-vn', '-ac', '1', '-ar', '16000', out);
  // -ss/-to 放在 -i 前面是按输入文件的时间截取
  const r = spawnSync(FFMPEG, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('截取音频失败：' + r.stderr);
  fs.writeFileSync(stamp, key);
  return out;
}

/** 跑一遍和软件里一样的转写 */
async function runTranscribe(file, opts = {}) {
  const { transcribe } = require('../src/engine/transcribe');
  let last = 0;
  return transcribe({
    tracks: [{ file, label: '' }], modelsDir: MODELS, ffmpeg: FFMPEG,
    engine: opts.engine, hotwords: opts.hotwords, numSpeakers: opts.numSpeakers,
    onProgress: (p) => {
      if (!opts.quiet && p.stage === 'asr' && Date.now() - last > 3000) { last = Date.now(); process.stderr.write(`    识别 ${p.done}/${p.total}\n`); }
    },
  });
}

function gitInfo() {
  try {
    const head = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain -- src', { cwd: ROOT, encoding: 'utf8' }).trim();
    return head + (dirty ? '+改动' : '');
  } catch { return ''; }
}

const pct = (x) => (x === null || x === undefined ? '—' : (x * 100).toFixed(1) + '%');

module.exports = { ROOT, DATA, MODELS, FFMPEG, loadCases, clipOf, runTranscribe, gitInfo, pct };
