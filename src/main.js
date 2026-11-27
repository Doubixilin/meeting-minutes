'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, session, desktopCapturer, utilityProcess, powerSaveBlocker, systemPreferences, clipboard, nativeTheme, Menu, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const os = require('os');
const { Store, WavWriter } = require('./store');
const summarizer = require('./engine/summarize');
const { toPlainText, fmtTime } = require('./engine/transcribe');
const { matchVoice, cosine } = require('./engine/voice');
const { hasAccurate, hotwordsFrom } = require('./engine/asr');
const formal = require('./engine/formal');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
const MODELS = process.env.MINUTES_MODELS || path.join(ROOT, 'models');

// Mac 上抓系统声音要打开 Chromium 的这几个开关（Windows 自带支持，不需要）
if (IS_MAC) {
  // 默认走 Core Audio 采集：只需要“系统录音”权限。设 MINUTES_MAC_AUDIO=sck 可改用 ScreenCaptureKit（需要“录屏”权限）
  const sck = process.env.MINUTES_MAC_AUDIO === 'sck';
  app.commandLine.appendSwitch('enable-features', ['MacLoopbackAudioForScreenShare', sck ? 'MacSckSystemAudioLoopbackOverride' : 'MacCatapSystemAudioLoopbackCapture'].join(','));
}
// 开会时本应用通常在后台（前面是腾讯会议）。不关掉这些“后台省电”，录音会断断续续丢声音。
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-background-timer-throttling');
if (process.env.MINUTES_DATA) app.setPath('userData', process.env.MINUTES_DATA);
// 截图时固定用浅色或深色界面（平时跟随系统）
if (['light', 'dark'].includes(process.env.MINUTES_THEME)) nativeTheme.themeSource = process.env.MINUTES_THEME;
// 任务栏图标、通知归到安装包创建的快捷方式名下
if (IS_WIN) app.setAppUserModelId('com.doubixilin.meeting-minutes');
// 只开一个：再点一次图标就把已经开着的窗口叫到前面（两个同时开会抢同一份数据）
const FIRST = app.requestSingleInstanceLock();
if (!FIRST) app.quit();
else app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

let win = null;
let store = null;
// 采集电脑声音时“画面”这一项用什么顶替：默认用本窗口自己；Windows 上拿不到声音时改用整个屏幕再试一次
let sysVideo = 'frame';

function ffmpegPath() {
  try {
    const p = require('ffmpeg-static');
    if (p) { const q = p.replace('app.asar', 'app.asar.unpacked'); if (fs.existsSync(q)) return q; }
  } catch {}
  return summarizer.which('ffmpeg') || 'ffmpeg';
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpegPath(), ['-v', 'error', '-nostdin', '-y', ...args], { windowsHide: true });
    let err = '';
    ff.stderr.on('data', (c) => { err += c; });
    ff.on('error', (e) => reject(new Error('无法运行 ffmpeg：' + e.message)));
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || 'ffmpeg 失败'))));
  });
}

// 识别用哪个模型、带哪些热词（专有名词）
function asrOptions() {
  const st = store.settings();
  return { engine: st.asrEngine === 'fast' || !hasAccurate(MODELS) ? 'fast' : 'accurate', hotwords: (st.asrHotwords && hotwordsFrom(st.glossary)) || undefined };
}

// 录音日志：用的哪个麦克风、每 5 秒的音量、识别出几句。出了“录到了但识别不出来”这类问题时看它。
// 只记设备名和音量数字，不记说话内容。文件在数据文件夹的 logs/record.log，超过 1 MB 另存为 record.old.log。
function writeLog(line) {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'record.log');
    try { if (fs.statSync(file).size > 1 << 20) fs.renameSync(file, path.join(dir, 'record.old.log')); } catch {}
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    fs.appendFileSync(file, `[${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}] ${line}\n`);
  } catch {}
}

function emit(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

// ---------- 录音 ----------
/** 当前录音：{ id, writers: {mic, sys}, startedAt, blocker } */
let rec = null;

function recStart({ tracks, title }) {
  if (rec) throw new Error('已经在录音了');
  const m = store.create({ title: title || '', source: 'record', status: 'recording' });
  const writers = {};
  for (const t of tracks) writers[t] = new WavWriter(store.file(m.id, t + '.wav'));
  rec = { id: m.id, writers, blocker: powerSaveBlocker.start('prevent-app-suspension'), live: null, raw: {}, liveOk: false, liveNames: {} };
  for (const t of tracks) rec.raw[t] = [];
  if (store.settings().live) startLive(rec, tracks);
  emit('meetings:changed');
  return { ...m, live: !!rec.live };
}

// 实时转写的模型加载很慢（Windows 上十几秒）。空闲时先起好一个识别进程把模型加载进去，点录音就能马上出字。
// 要占一两个 G 的内存，所以内存小的电脑不预先加载，照旧等点了录音再加载。
let warm = null; // { child, key }
const warmKey = () => { const o = asrOptions(); return JSON.stringify([o.engine, o.hotwords || '']); };
function dropWarm() { if (warm) { const w = warm; warm = null; try { w.child.kill(); } catch {} } }
function maybeWarm() {
  try {
    if (!store || rec || busy || queue.length || process.env.MINUTES_NO_WARM) return;
    if (!store.settings().live || os.totalmem() < 12 * 2 ** 30 || !fs.existsSync(path.join(MODELS, 'sense-voice', 'model.int8.onnx'))) return dropWarm();
    if (warm && warm.key === warmKey()) return;
    dropWarm();
    const child = utilityProcess.fork(path.join(__dirname, 'engine', 'worker.js'), [], { serviceName: '实时转写' });
    const w = warm = { child, key: warmKey() };
    child.on('exit', () => { if (warm === w) warm = null; });
    child.on('message', (msg) => { if (msg.type === 'live:warmed') writeLog(`实时转写的模型已预先加载（${(msg.ms / 1000).toFixed(1)} 秒）`); });
    child.once('spawn', () => child.postMessage({ type: 'live:warm', modelsDir: MODELS, ...asrOptions() }));
  } catch (e) { console.error('预先加载模型失败：', e.message); }
}

// 边录边出字：另起一个识别进程，把录到的声音同时送过去
function startLive(r, tracks) {
  try {
    // 有预先加载好的就直接用
    const ready = warm && warm.key === warmKey() ? warm.child : null;
    if (ready) warm = null; else dropWarm();
    const child = ready || utilityProcess.fork(path.join(__dirname, 'engine', 'worker.js'), [], { serviceName: '实时转写' });
    r.live = child;
    child.on('message', (msg) => {
      if (rec !== r && msg.type !== 'live:stopped') return;
      if (msg.type === 'live:ready') { r.liveOk = true; writeLog('实时转写就绪'); emit('live', { type: 'ready' }); }
      else if (msg.type === 'live:final') {
        r.liveCount = (r.liveCount || 0) + 1;
        r.raw[msg.track]?.push(msg.raw);
        const { raw, ...item } = msg;
        emit('live', item);
      } else if (msg.type === 'live:voice') {
        store.upsertVoice(msg.name, msg.emb);
        emit('live', { type: 'named', track: msg.track, label: msg.label, name: msg.name });
      } else if (msg.type === 'live:emb') { const f = r.embWait?.get(msg.req); r.embWait?.delete(msg.req); f?.(msg.emb); }
      else if (msg.type === 'live:stopped') { r.onLiveStopped?.(msg.complete !== false); }
      else if (msg.type === 'live:error') { console.error('实时转写出错：', msg.error); writeLog('实时转写出错：' + msg.error); r.liveBroken = true; emit('live', { type: 'error', error: msg.error }); }
      else emit('live', msg);
    });
    child.on('exit', () => { if (r.live === child) { r.live = null; r.liveBroken = !r.liveDone; r.onLiveStopped?.(false); } });
    const known = store.settings().autoVoice ? store.voices().map((v) => ({ name: v.name, emb: v.emb })) : [];
    const begin = () => child.postMessage({ type: 'live:start', tracks, modelsDir: MODELS, voices: known, ...asrOptions() });
    if (ready) begin(); else child.once('spawn', begin);
  } catch (e) { console.error('实时转写启动失败：', e.message); r.live = null; }
}

function recChunk(track, buf) {
  const w = rec?.writers[track];
  if (!w) return;
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  w.write(b);
  if (rec.live && !rec.liveBroken) { try { rec.live.postMessage({ type: 'live:chunk', track, pcm: new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) }); } catch {} }
}

async function recStop({ discard, title, attendees, fast } = {}) {
  if (!rec) return null;
  const r = rec;
  // 等实时识别把最后几句处理完，它的结果可以直接用，不必再识别一遍。
  // 只有明确收到“全部识别完”才采用；超时、出错、进程退出都改用录音文件重新转写，宁可慢也不丢句。
  let raw = null;
  if (r.live && !discard && !fast) {
    const complete = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 20000);
      r.onLiveStopped = (ok) => { clearTimeout(timer); resolve(ok === true); };
      try { r.live.postMessage({ type: 'live:stop' }); } catch { clearTimeout(timer); resolve(false); }
    });
    r.onLiveStopped = null;
    if (complete && r.live && r.liveOk && !r.liveBroken) raw = Object.keys(r.writers).map((t) => r.raw[t]);
  }
  r.liveDone = true;
  if (r.live) { try { r.live.kill(); } catch {} r.live = null; }
  if (rec === r) rec = null;
  powerSaveBlocker.stop(r.blocker);
  let duration = 0;
  for (const w of Object.values(r.writers)) { w.close(); duration = Math.max(duration, w.seconds); }
  writeLog(`停止录音 ${r.id}：${duration.toFixed(1)} 秒，实时转写出了 ${r.liveCount || 0} 句${discard ? '，已放弃' : ''}`);
  if (discard || duration < 1) {
    store.remove(r.id);
    emit('meetings:changed');
    setTimeout(maybeWarm, 1500);
    return null;
  }
  const names = Object.keys(r.writers);
  const tracks = names.map((t) => ({ file: t + '.wav', label: names.length > 1 ? (t === 'mic' ? '现场' : '线上') : '' }));
  const m = store.patch(r.id, { status: 'queued', duration, tracks, ...(title !== undefined ? { title } : {}), ...(attendees !== undefined ? { attendees } : {}) });
  emit('meetings:changed');
  enqueue(m.id, 'all', undefined, raw);
  return m;
}

// ---------- 导入 ----------
const AUDIO_EXT = ['m4a', 'mp3', 'wav', 'aac', 'flac', 'ogg', 'opus', 'wma', 'amr', 'caf', 'aiff', 'mp4', 'mov', 'mkv', 'webm', 'avi', '3gp'];

async function importFiles(files) {
  const made = [];
  for (const f of files) {
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) continue;
    const base = path.basename(f).replace(/\.[^.]+$/, '');
    const m = store.create({ title: base, titleAuto: true, source: 'import', status: 'queued', createdAt: fs.statSync(f).mtimeMs || Date.now(), importFrom: f, tracks: [] });
    made.push(m);
  }
  emit('meetings:changed');
  for (const m of made) enqueue(m.id);
  return made;
}

// ---------- 处理队列：转文字 → 压缩音频 → 写纪要 ----------
const queue = [];
let busy = false;
const progress = {}; // id -> { stage, text, ratio }

function setProgress(id, p) {
  if (p) progress[id] = p; else delete progress[id];
  emit('meeting:progress', { id, progress: p || null });
}

function enqueue(id, what = 'all', opts, raw) {
  if (queue.some((j) => j.id === id)) return;
  queue.push({ id, what, opts, raw });
  pump();
}

async function pump() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    if (job.what === 'all' || job.what === 'transcribe') await doTranscribe(job.id, job.raw);
    const s = store.settings();
    if (job.what === 'summarize' || (job.what !== 'transcribe-only' && s.autoSummarize)) await doSummarize(job.id, job.opts);
    else store.patch(job.id, { status: 'done' });
  } catch (e) {
    if (store.meta(job.id)) store.patch(job.id, { status: 'error', error: e.message || String(e) });
  }
  setProgress(job.id, null);
  emit('meetings:changed');
  busy = false;
  pump();
  if (!busy) setTimeout(maybeWarm, 1500);
}

function transcribeInWorker(id, tracks, raw) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, 'engine', 'worker.js'), [], { serviceName: '语音识别' });
    let settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; child.kill(); fn(v); };
    child.on('message', (msg) => {
      if (msg.type === 'progress') {
        const pre = tracks.length > 1 ? `第 ${msg.track + 1}/${msg.tracks} 路 · ` : '';
        const base = msg.track / msg.tracks; const span = 1 / msg.tracks;
        if (msg.stage === 'decode') setProgress(id, { stage: 'transcribing', text: pre + '读取音频', ratio: base });
        else if (msg.stage === 'vad') setProgress(id, { stage: 'transcribing', text: pre + '切分语句', ratio: base + span * 0.05 });
        else if (msg.stage === 'asr') setProgress(id, { stage: 'transcribing', text: pre + `识别中 ${msg.done}/${msg.total}`, ratio: base + span * (0.05 + 0.75 * msg.done / msg.total) });
        else if (msg.stage === 'speakers') setProgress(id, { stage: 'transcribing', text: pre + '区分说话人', ratio: base + span * (0.8 + 0.2 * (msg.done || 0)) });
      } else if (msg.type === 'done') done(resolve, msg.result);
      else if (msg.type === 'error') done(reject, new Error(msg.error));
    });
    child.on('exit', (code) => done(reject, new Error('语音识别进程意外退出（代码 ' + code + '）')));
    child.once('spawn', () => child.postMessage({ type: 'transcribe', id, tracks, raw: raw || undefined, modelsDir: MODELS, ffmpeg: ffmpegPath(), ...asrOptions() }));
  });
}

async function doTranscribe(id, raw) {
  let m = store.patch(id, { status: 'transcribing', error: '' });
  emit('meetings:changed');
  setProgress(id, { stage: 'transcribing', text: '准备中', ratio: 0 });

  // 导入的文件：先统一转成 m4a，原文件不动
  if (m.importFrom && !fs.existsSync(store.file(id, 'audio.m4a'))) {
    setProgress(id, { stage: 'transcribing', text: '转换音频格式', ratio: 0 });
    await runFfmpeg(['-i', m.importFrom, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '64k', store.file(id, 'audio.m4a')]);
    m = store.patch(id, { tracks: [{ file: 'audio.m4a', label: '' }] });
  }

  const tracks = m.tracks.map((t) => ({ file: store.file(id, t.file), label: t.label, channel: t.channel }));
  const result = await transcribeInWorker(id, tracks, raw);
  store.saveTranscript(id, { segments: result.segments, elapsed: result.elapsed, voices: result.voices || {} });
  writeLog(`转写完成 ${id}：${result.segments.length} 段，音频 ${Math.round(result.duration || 0)} 秒，用时 ${result.elapsed} 秒`);
  m = store.patch(id, { duration: result.duration || m.duration, ...recognizeSpeakers(m, result.voices || {}) });

  // 录音的 WAV 很大（每小时每路约 115 MB），识别完压成一个 m4a：两路时左声道现场、右声道线上
  if (m.tracks.some((t) => t.file.endsWith('.wav'))) {
    setProgress(id, { stage: 'transcribing', text: '压缩录音', ratio: 1 });
    const out = store.file(id, 'audio.m4a');
    const wavs = m.tracks.map((t) => store.file(id, t.file));
    try {
      if (wavs.length === 2) {
        await runFfmpeg(['-i', wavs[0], '-i', wavs[1], '-filter_complex', '[0:a][1:a]amerge=inputs=2[a]', '-map', '[a]', '-ac', '2', '-c:a', 'aac', '-b:a', '112k', out]);
        m = store.patch(id, { tracks: [{ file: 'audio.m4a', label: m.tracks[0].label, channel: 0 }, { file: 'audio.m4a', label: m.tracks[1].label, channel: 1 }] });
      } else {
        await runFfmpeg(['-i', wavs[0], '-ac', '1', '-c:a', 'aac', '-b:a', '64k', out]);
        m = store.patch(id, { tracks: [{ file: 'audio.m4a', label: m.tracks[0].label }] });
      }
      if (!process.env.MINUTES_KEEP_WAV) for (const w of wavs) fs.rmSync(w, { force: true });
    } catch (e) {
      console.error('压缩录音失败，保留 WAV：', e.message);
    }
  }
}

// 用声纹库给这场会议的说话人自动标名字。每个名字只给最像的那一个人，用户手动起的名字不动。
function recognizeSpeakers(m, voices) {
  const names = { ...(m.speakerNames || {}) };
  const auto = {};
  if (!store.settings().autoVoice) return { speakerNames: names, speakerAuto: auto };
  const lib = store.voices();
  const labels = new Set(Object.keys(voices));
  for (const k of Object.keys(m.speakerAuto || {})) if (names[k] === m.speakerAuto[k].name) delete names[k]; // 上次自动标的重新判断
  for (const k of Object.keys(names)) if (!labels.has(k)) delete names[k];
  const pairs = [];
  for (const [label, emb] of Object.entries(voices)) {
    if (names[label]) continue;
    for (const v of lib) { const hit = matchVoice([v], emb, 0.5); if (hit) pairs.push({ label, name: v.name, score: hit.score }); }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedNames = new Set(Object.values(names)); const usedLabels = new Set();
  for (const p of pairs) {
    if (usedNames.has(p.name) || usedLabels.has(p.label)) continue;
    names[p.label] = p.name; auto[p.label] = { name: p.name, score: Math.round(p.score * 100) / 100 };
    usedNames.add(p.name); usedLabels.add(p.label);
  }
  return { speakerNames: names, speakerAuto: auto };
}

// 用户给说话人起了名字（或改了名字）：把这个人的声纹记进声纹库
function learnSpeakers(id, before, after) {
  const voices = store.transcript(id)?.voices || {};
  const learned = [];
  for (const [label, name] of Object.entries(after || {})) {
    if (!name || before?.[label] === name || !voices[label]) continue;
    if (store.upsertVoice(name, voices[label])) learned.push(name);
  }
  return learned;
}

// ---------- 自己配置的 API：密钥用系统的加密存储保存，界面拿不到明文 ----------
async function encKey(k) {
  if (!k) return '';
  try {
    if (safeStorage.isAsyncEncryptionAvailable ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable()) {
      const buf = safeStorage.encryptStringAsync ? await safeStorage.encryptStringAsync(k) : safeStorage.encryptString(k);
      return 'enc:' + Buffer.from(buf).toString('base64');
    }
  } catch (e) { console.error('密钥加密失败，改用普通保存：', e.message); }
  return 'plain:' + Buffer.from(k, 'utf8').toString('base64');
}
async function decKey(v) {
  if (!v) return '';
  try {
    if (v.startsWith('enc:')) {
      const buf = Buffer.from(v.slice(4), 'base64');
      const r = safeStorage.decryptStringAsync ? await safeStorage.decryptStringAsync(buf) : safeStorage.decryptString(buf);
      return typeof r === 'string' ? r : (r?.result ?? r?.text ?? String(r));
    }
    if (v.startsWith('plain:')) return Buffer.from(v.slice(6), 'base64').toString('utf8');
  } catch (e) { console.error('密钥解密失败：', e.message); }
  return '';
}
async function apisWithKeys() {
  const out = [];
  for (const a of store.settings().apis) out.push({ id: a.id, name: a.name, baseUrl: a.baseUrl, model: a.model, key: await decKey(a.keyEnc) });
  return out;
}
function publicSettings(s = store.settings()) {
  return { ...s, apis: s.apis.map((a) => ({ id: a.id, name: a.name, baseUrl: a.baseUrl, model: a.model, hasKey: !!a.keyEnc })) };
}

function transcriptText(id) {
  const m = store.meta(id);
  const t = store.transcript(id);
  if (!t?.segments?.length) return '';
  const names = m.speakerNames || {};
  return toPlainText(t.segments.map((s) => ({ ...s, speaker: names[s.speaker] || s.speaker })));
}

async function pickBackends(opts = {}) {
  const s = store.settings();
  const apis = await apisWithKeys();
  const all = await summarizer.listBackends(apis);
  const ok = (id) => all.find((b) => b.id === id)?.available;
  if (opts.backends) return { backends: opts.backends.filter(ok), mode: opts.merge ? 'merge' : 'fallback', models: {}, apis };
  if (s.mode === 'local') return { backends: ok('ollama') ? ['ollama'] : [], mode: 'fallback', models: { ollama: s.localModel || undefined }, local: true, apis };
  const list = s.onlineOrder.filter((id) => s.onlineEnabled[id] && ok(id));
  return { backends: list, mode: s.merge ? 'merge' : 'fallback', models: {}, apis };
}

async function doSummarize(id, opts) {
  const text = transcriptText(id);
  if (!text) { store.saveMinutes(id, ''); store.patch(id, { status: 'done', minutesBy: '', error: '这段录音里没有识别到人声。' }); return; }
  const pick = await pickBackends(opts);
  if (!pick.backends.length) {
    store.patch(id, { status: 'done', error: pick.local ? '本地模式需要先安装 Ollama 并下载一个模型，文字稿已保存。' : '没有可用的纪要生成方式，文字稿已保存。请在设置里勾选或配置。' });
    return;
  }
  let m = store.patch(id, { status: 'summarizing', error: '' });
  emit('meetings:changed');
  setProgress(id, { stage: 'summarizing', text: '正在写纪要', ratio: -1 });
  const s = store.settings();
  const d = new Date(m.createdAt);
  const r = await summarizer.summarize({
    transcript: text,
    // 导入的录音只知道文件时间，不是开会时间，不能当成会议时间写进纪要
    meta: {
      title: m.titleAuto ? '' : m.title, attendees: m.attendees,
      date: m.source === 'import'
        ? `开会时间未知（这是导入的录音），时长 ${fmtTime(m.duration)}`
        : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}，时长 ${fmtTime(m.duration)}`,
    },
    template: s.template || undefined, glossary: s.glossary || undefined,
    backends: pick.backends, apis: pick.apis, models: pick.models, mode: pick.mode,
    onProgress: (p) => {
      const t = p.stage === 'drafts' ? `${p.names.join('、')} 各写一份` : p.stage === 'merge' ? `${p.name} 正在合稿` : `${p.name} 正在写纪要`;
      setProgress(id, { stage: 'summarizing', text: t, ratio: -1 });
    },
  });
  store.saveMinutes(id, r.text);
  m = store.meta(id);
  // 有的方式没成功、换了下一家：告诉用户原因，不然看不出是谁写的、为什么
  const failed = r.errors.map((e) => `${e.by} 没有成功（${String(e.error).split('\n')[0].slice(0, 120)}）`).join('；');
  const patch = { status: 'done', minutesBy: r.by, error: failed ? `${failed}，这份纪要由 ${r.by} 完成。` : '' };
  // 没起标题的会议，用纪要的大标题
  if (!m.title || m.titleAuto) { const h = /^#\s+(.+)$/m.exec(r.text); if (h) { patch.title = h[1].trim().slice(0, 60); patch.titleAuto = false; } }
  store.patch(id, patch);
}

// ---------- 导出 ----------
function exportText(id, kind) {
  const m = store.meta(id);
  const d = new Date(m.createdAt);
  const head = `${m.title || '未命名会议'}\n${d.toLocaleString('zh-CN')}　时长 ${fmtTime(m.duration)}\n`;
  if (kind === 'transcript') return head + '\n' + transcriptText(id) + '\n';
  if (kind === 'both') return store.minutes(id) + '\n\n---\n\n## 文字稿\n\n' + transcriptText(id).split('\n').join('\n\n') + '\n';
  return store.minutes(id) + '\n';
}

// ---------- 正式纪要（红头） ----------
// 每场会议存一份 formal.json：用户填的会议信息 + AI 起草的正文。不动原来的详细纪要。
const formalJobs = new Map(); // 正在起草的会议 → Promise
const formalFiles = new Map(); // 会议 → 最近一次导出的文件

function formalSaved(id) {
  try { return JSON.parse(fs.readFileSync(store.file(id, 'formal.json'), 'utf8')); } catch { return null; }
}
function formalData(id) {
  const m = store.meta(id);
  if (!m) throw new Error('会议不存在');
  const saved = formalSaved(id);
  const def = store.settings().formal || {};
  const data = {
    // 公司、部门这些每次都一样：记住上次填的
    company: def.company || '', dept: def.dept || '', signer: def.signer || '', sendTo: def.sendTo || '', fonts: def.fonts || 'common',
    name: '', sub: '', place: '', host: '', observers: '', recorder: '', topic: '', body: '',
    // 导入的录音只知道文件时间，不是开会时间：留给用户填
    time: m.source === 'import' ? '' : formal.cnDate(new Date(m.createdAt)),
    attendees: m.attendees || '', issueDate: formal.cnDate(),
    ...(saved?.data || {}),
  };
  return { data: formal.clean(data), by: saved?.by || '' };
}
function saveFormal(id, data, by) {
  const d = formal.clean(data);
  const prev = formalSaved(id);
  store._write(store.file(id, 'formal.json'), JSON.stringify({ version: 1, data: d, by: by ?? prev?.by ?? '', savedAt: Date.now() }, null, 2));
  // 公司、部门、签发人、分送范围每次基本一样：记下来，下一场会议自动带出
  store.saveSettings({ formal: { company: d.company, dept: d.dept, signer: d.signer, sendTo: d.sendTo, fonts: d.fonts } });
  return d;
}
async function draftFormal(id) {
  const text = transcriptText(id);
  if (!text) throw new Error('这场会议还没有文字稿，没法起草。');
  const pick = await pickBackends();
  if (!pick.backends.length) throw new Error(pick.local ? '本地模式需要先安装 Ollama 并下载一个模型。' : '没有可用的 AI，请先在设置里勾选或配置。');
  const m = store.meta(id);
  const prompt = formal.buildFormalPrompt({ minutes: store.minutes(id), transcript: text, title: m.titleAuto ? '' : m.title, glossary: store.settings().glossary || '' });
  const r = await summarizer.askChain({
    prompt, backends: pick.backends, apis: pick.apis, models: pick.models,
    check: (raw) => { const d = formal.parseDraft(raw); if (d.body.length < 30) throw new Error('返回的内容不是纪要正文'); return d; },
    onProgress: (p) => emit('formal', { id, text: `${p.name} 正在起草正文` }),
  });
  // 先存一份：起草要一两分钟，中途关掉窗口也不会白等
  const cur = formalData(id).data;
  saveFormal(id, { ...cur, name: cur.name || r.result.name, topic: r.result.topic, body: r.result.body }, r.by);
  return { ...r.result, by: r.by, errors: r.errors };
}

// ---------- 窗口与接口 ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 880, minHeight: 560,
    show: false,
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181c' : '#f6f5f2',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => { if (process.env.MINUTES_HIDDEN) win.showInactive(); else win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!rec) return;
    const r = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['继续录音', '停止并保存'], defaultId: 0, cancelId: 0, message: '正在录音', detail: '关闭窗口会停止录音。已录的内容会保存并开始转写。' });
    if (r === 0) e.preventDefault(); else recStop({ fast: true });
  });
  win.on('closed', () => { win = null; });
}

function handle(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  });
}

function wireIpc() {
  handle('state', async () => ({
    settings: publicSettings(),
    meetings: store.list(),
    progress,
    recording: rec ? rec.id : null,
    platform: process.platform,
    accurateReady: hasAccurate(MODELS),
    modelsReady: ['sense-voice/model.int8.onnx', 'sense-voice/tokens.txt', 'silero_vad.onnx', 'speaker-embedding.onnx'].every((f) => fs.existsSync(path.join(MODELS, f))),
  }));
  handle('backends', async () => summarizer.listBackends(await apisWithKeys()));
  handle('settings:save', (patch) => { const { apis, ...rest } = patch || {}; const s = publicSettings(store.saveSettings(rest)); setTimeout(maybeWarm, 500); return s; });

  // 自己配置的 API
  handle('api:save', async (cfg) => {
    const s = store.settings();
    const baseUrl = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
    const model = String(cfg.model || '').trim();
    if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new Error('接口地址要以 http:// 或 https:// 开头');
    if (!model) throw new Error('请填写模型名');
    let a = s.apis.find((x) => x.id === cfg.id);
    const patch = { apis: s.apis };
    if (!a) {
      a = { id: 'api:' + require('crypto').randomBytes(4).toString('hex'), keyEnc: '' };
      s.apis.push(a);
      patch.onlineOrder = [a.id, ...s.onlineOrder]; // 新加的排在最前面
      patch.onlineEnabled = { ...s.onlineEnabled, [a.id]: true };
    }
    a.name = String(cfg.name || '').trim() || new URL(baseUrl).hostname;
    a.baseUrl = baseUrl; a.model = model;
    if (typeof cfg.key === 'string' && cfg.key.trim()) a.keyEnc = await encKey(cfg.key.trim());
    if (cfg.clearKey) a.keyEnc = '';
    return publicSettings(store.saveSettings(patch));
  });
  handle('api:delete', (id) => {
    const s = store.settings();
    const en = { ...s.onlineEnabled }; delete en[id];
    return publicSettings(store.saveSettings({ apis: s.apis.filter((x) => x.id !== id), onlineOrder: s.onlineOrder.filter((x) => x !== id), onlineEnabled: en }));
  });
  handle('api:test', async (id) => {
    const cfg = (await apisWithKeys()).find((x) => x.id === id);
    if (!cfg) throw new Error('这个配置不存在');
    const t0 = Date.now();
    const text = await summarizer.apiBackend(cfg).ask('请只回复两个字：收到', { timeout: 30000 });
    return { reply: String(text).replace(/<think>[\s\S]*?<\/think>/g, '').trim().slice(0, 60), ms: Date.now() - t0 };
  });

  // 声纹库
  handle('voices:list', () => store.voices().map((v) => ({ id: v.id, name: v.name, count: v.count, updatedAt: v.updatedAt })));
  handle('voices:rename', (id, name) => store.renameVoice(id, name));
  handle('voices:delete', (id) => store.deleteVoice(id));
  // 起名时的候选：声纹库里的人按“和这个说话人有多像”排序
  const rank = (emb) => store.voices()
    .map((v) => ({ id: v.id, name: v.name, count: v.count, score: emb ? Math.round(cosine(Float32Array.from(v.emb), Float32Array.from(emb)) * 100) / 100 : null }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.count - a.count);
  handle('voices:rank', (id, label) => rank(store.transcript(id)?.voices?.[label]));
  handle('live:rank', async (track, label) => {
    if (!rec?.live) return rank(null);
    const r = rec; const req = ++r.embSeq || (r.embSeq = 1);
    const emb = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1500);
      (r.embWait ||= new Map()).set(req, (e) => { clearTimeout(timer); resolve(e); });
      try { r.live.postMessage({ type: 'live:emb', track, label, req }); } catch { resolve(null); }
    });
    return rank(emb);
  });
  handle('live:name', (track, label, name) => {
    name = String(name || '').trim();
    if (!rec?.live || !name) return false;
    rec.live.postMessage({ type: 'live:name', track, label, name });
    return true;
  });

  handle('meeting:get', (id) => {
    const m = store.meta(id);
    if (!m) return null;
    const audio = ['audio.m4a', 'mic.wav'].map((f) => store.file(id, f)).find((f) => fs.existsSync(f));
    return { meta: m, transcript: store.transcript(id), minutes: store.minutes(id), audio: audio ? pathToFileURL(audio).href + '?t=' + fs.statSync(audio).mtimeMs : null, stereo: m.tracks?.length === 2 };
  });
  handle('meeting:patch', (id, patch) => {
    const allowed = {};
    for (const k of ['title', 'attendees', 'speakerNames']) if (patch[k] !== undefined) allowed[k] = patch[k];
    if (allowed.title !== undefined) allowed.titleAuto = false;
    let learned = [];
    if (allowed.speakerNames) {
      const before = store.meta(id);
      learned = learnSpeakers(id, before.speakerNames, allowed.speakerNames);
      // 手动改过的不再算“自动识别”
      const auto = { ...(before.speakerAuto || {}) };
      for (const k of Object.keys(auto)) if (allowed.speakerNames[k] !== auto[k].name) delete auto[k];
      allowed.speakerAuto = auto;
    }
    const m = store.patch(id, allowed);
    emit('meetings:changed');
    return { ...m, learned };
  });
  // 手动改正文字稿里的说话人：把某一段改给别人，或者把一段按句拆开
  handle('meeting:segment', (id, op) => {
    const t = store.transcript(id);
    const segs = t?.segments;
    const i = Number(op?.index);
    if (!segs || !segs[i]) throw new Error('这一段不存在');
    const seg = segs[i];
    if (op.type === 'assign') {
      let sp = op.speaker;
      if (sp === '__new__') {
        const prefix = /^(.*?)(\d+)$/.exec(seg.speaker)?.[1] || '说话人';
        let n = 1; const used = new Set(segs.map((x) => x.speaker));
        while (used.has(prefix + n)) n++;
        sp = prefix + n;
      }
      if (typeof sp !== 'string' || !sp) throw new Error('没有选说话人');
      seg.speaker = sp;
    } else if (op.type === 'split') {
      const END = /[。！？!?；;]\s*$/;
      let made = [];
      if (Array.isArray(seg.parts) && seg.parts.length > 1) {
        // 有每一小句的时间：按句号切，时间是准的
        let pos = 0; let cur = null;
        seg.parts.forEach(([t, n], k) => {
          const text = seg.text.slice(pos, pos + n); pos += n;
          if (!cur) { cur = { start: t, speaker: seg.speaker, text: '', parts: [] }; made.push(cur); }
          cur.text += text; cur.parts.push([t, n]);
          cur.end = k + 1 < seg.parts.length ? seg.parts[k + 1][0] : seg.end;
          if (END.test(text)) cur = null;
        });
      } else {
        const parts = seg.text.match(/[^。！？!?；;]+[。！？!?；;]*/g) || [seg.text];
        const total = seg.text.length || 1; const dur = seg.end - seg.start;
        let pos = 0;
        made = parts.map((text) => {
          const a = seg.start + dur * (pos / total); pos += text.length;
          return { start: Math.round(a * 100) / 100, end: Math.round((seg.start + dur * (pos / total)) * 100) / 100, speaker: seg.speaker, text };
        });
      }
      made = made.filter((x) => x.text.trim());
      if (made.length < 2) return false;
      segs.splice(i, 1, ...made);
    } else throw new Error('未知操作');
    store.saveTranscript(id, t);
    return true;
  });
  handle('meeting:saveMinutes', (id, text) => { store.saveMinutes(id, String(text)); return true; });
  handle('meeting:delete', async (id) => {
    const m = store.meta(id);
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['取消', '删除'], defaultId: 0, cancelId: 0, message: `删除“${m?.title || '未命名会议'}”？`, detail: '录音、文字稿和纪要都会删除，无法恢复。' });
    if (r.response !== 1) return false;
    const i = queue.findIndex((j) => j.id === id); if (i >= 0) queue.splice(i, 1);
    store.remove(id);
    emit('meetings:changed');
    return true;
  });
  handle('meeting:reveal', (id) => { shell.openPath(store.meetingDir(id)); });
  handle('meeting:resummarize', (id, opts) => { enqueue(id, 'summarize', opts || undefined); emit('meetings:changed'); return true; });
  handle('meeting:retranscribe', (id) => { enqueue(id, 'all'); return true; });
  handle('meeting:copy', (id, kind) => { clipboard.writeText(exportText(id, kind)); return true; });
  handle('meeting:export', async (id, kind) => {
    const m = store.meta(id);
    const ext = kind === 'transcript' ? 'txt' : 'md';
    const name = (m.title || '会议纪要').replace(/[\\/:*?"<>|]/g, ' ').trim() + (kind === 'transcript' ? '-文字稿' : '') + '.' + ext;
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name) });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, exportText(id, kind));
    return r.filePath;
  });

  // 正式纪要（红头）
  handle('formal:get', (id) => {
    const f = formalData(id);
    return { ...f, drafting: formalJobs.has(id), hasText: !!transcriptText(id), layout: formal.layout(f.data), fontSets: Object.entries(formal.FONT_SETS).map(([k, v]) => ({ id: k, name: v.name })) };
  });
  handle('formal:preview', (data) => formal.layout(data));
  handle('formal:save', (id, data) => {
    if (!store.meta(id)) throw new Error('会议不存在');
    saveFormal(id, data);
    return true;
  });
  handle('formal:draft', (id) => {
    if (!formalJobs.has(id)) formalJobs.set(id, draftFormal(id).finally(() => formalJobs.delete(id)));
    return formalJobs.get(id);
  });
  handle('formal:export', async (id, data) => {
    const d = saveFormal(id, data);
    const name = ((d.company || '') + formal.titleLine(d.name)).replace(/[\\/:*?"<>|]/g, ' ').trim() + '.docx';
    // 自测时不弹保存窗口，直接写到 MINUTES_EXPORT_DIR
    const r = process.env.MINUTES_EXPORT_DIR
      ? { filePath: path.join(process.env.MINUTES_EXPORT_DIR, name) }
      : await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
    if (r.canceled || !r.filePath) return false;
    const file = /\.docx$/i.test(r.filePath) ? r.filePath : r.filePath + '.docx';
    fs.writeFileSync(file, formal.buildDocx(d));
    formalFiles.set(id, file);
    return file;
  });
  handle('formal:open', (id, how) => {
    const file = formalFiles.get(id);
    if (!file || !fs.existsSync(file)) throw new Error('找不到刚才导出的文件');
    if (how === 'folder') shell.showItemInFolder(file); else shell.openPath(file);
    return true;
  });

  handle('rec:start', (opts) => recStart(opts));
  handle('sys:video', (mode) => { sysVideo = mode === 'screen' ? 'screen' : 'frame'; return true; });
  handle('rec:stop', (opts) => recStop(opts));
  ipcMain.on('rec:chunk', (_e, track, buf) => recChunk(track, buf));
  ipcMain.on('log', (_e, line) => writeLog(String(line)));

  handle('import:pick', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: '音频或视频', extensions: AUDIO_EXT }] });
    if (r.canceled) return [];
    return importFiles(r.filePaths);
  });
  handle('import:files', (files) => importFiles(files.filter((f) => AUDIO_EXT.includes(path.extname(f).slice(1).toLowerCase()))));

  // Windows：系统设置里把“允许桌面应用访问麦克风”关掉时是 denied；录电脑里的声音不需要权限
  const micStatus = () => { try { return IS_MAC || IS_WIN ? systemPreferences.getMediaAccessStatus('microphone') : 'granted'; } catch { return 'granted'; } };
  handle('perm:mic', async () => {
    const st = micStatus();
    if (IS_MAC && st === 'not-determined') return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied';
    return st;
  });
  handle('perm:status', () => ({ mic: micStatus(), screen: IS_MAC ? systemPreferences.getMediaAccessStatus('screen') : 'granted' }));
  handle('perm:open', (which) => {
    if (IS_MAC) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' + (which === 'mic' ? 'Privacy_Microphone' : 'Privacy_ScreenCapture'));
    else if (IS_WIN) shell.openExternal(which === 'mic' ? 'ms-settings:privacy-microphone' : 'ms-settings:sound');
  });
  handle('open:data', () => { shell.openPath(store.root); });
  handle('open:url', (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
}

app.whenReady().then(() => {
  if (!FIRST) return;
  store = new Store(app.getPath('userData'));
  // 上次没处理完的会议：录到一半退出的保留录音，其余重新排队
  for (const m of store.list()) {
    if (m.status === 'recording') {
      const tracks = ['mic', 'sys'].filter((t) => fs.existsSync(store.file(m.id, t + '.wav')));
      if (!tracks.length) { store.remove(m.id); continue; }
      store.patch(m.id, { status: 'queued', tracks: tracks.map((t) => ({ file: t + '.wav', label: tracks.length > 1 ? (t === 'mic' ? '现场' : '线上') : '' })) });
      enqueue(m.id);
    } else if (['queued', 'transcribing'].includes(m.status)) enqueue(m.id);
    else if (m.status === 'summarizing') enqueue(m.id, 'summarize');
  }

  // 页面只有我们自己的界面：放行麦克风和系统声音采集
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(['media', 'display-capture'].includes(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ['media', 'display-capture'].includes(permission));
  // 只要系统声音，不要画面。画面这一项交回页面自己（不需要“录屏”权限），拿到后页面会立刻停掉它。
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (process.env.MINUTES_MAC_AUDIO === 'sck' || sysVideo === 'screen') {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        if (sources.length) return callback({ video: sources[0], audio: 'loopback' });
      }
      callback({ video: request.frame, audio: 'loopback' });
    } catch (e) {
      console.error('系统声音采集失败：', e.message);
      try { callback({ video: request.frame }); } catch {}
    }
  });

  if (IS_MAC) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ]));
  } else Menu.setApplicationMenu(null);

  wireIpc();
  createWindow();
  setTimeout(maybeWarm, 2000);
  require('./devtools').attach(() => win);
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => { if (!IS_MAC || process.env.MINUTES_HIDDEN) app.quit(); });
app.on('before-quit', () => { if (rec) recStop({ fast: true }); });
