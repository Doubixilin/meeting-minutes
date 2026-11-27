'use strict';
// 会议数据：每场会议一个文件夹，里面是 meta.json、音频、transcript.json、minutes.md。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const glossary = require('./engine/glossary');

class Store {
  constructor(root) {
    this.root = root;
    this.dir = path.join(root, 'meetings');
    this.settingsFile = path.join(root, 'settings.json');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  // ---------- 设置 ----------
  defaults() {
    return {
      settingsVersion: 2,
      mode: 'online', // online | local
      onlineOrder: ['kimi', 'zcode', 'deepseek', 'codex', 'claude', 'opencode'],
      onlineEnabled: { kimi: true, zcode: true, deepseek: true, codex: true, claude: true, opencode: false },
      apis: [], // 自己配置的 API：{ id, name, baseUrl, model, keyEnc }
      merge: false,
      localModel: '',
      glossary: '', // 旧版的名词表（一段文字）。现在用下面的 terms，这一项只在第一次打开新版时读一次
      terms: null, // 名词表：[{ t 名词, k 类别, a 常被听成, hot 重点 }]
      template: '',
      recordSystem: true,
      recordScreen: false, // 录音时同时录屏
      screenId: '', // 录哪块屏幕（空 = 主屏幕）
      pageOcr: true, // 认出画面上的字
      autoSummarize: true,
      asrEngine: 'accurate', // accurate：高精度（慢一些）；fast：快速
      asrHotwords: false, // 识别时把专有名词当热词（实验性：能改对指定的词，但可能让同一句里别的内容丢失）
      live: true, // 录音时实时显示文字
      liveTidy: true, // 实时文字显示前整理：去掉嗯啊和口吃式的重复，按名词表改回常听错的词（不影响保存的文字稿）
      autoVoice: true, // 用声纹库自动认人
    };
  }
  settings() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch {}
    const d = this.defaults();
    const out = { ...d, ...s, onlineEnabled: { ...d.onlineEnabled, ...(s.onlineEnabled || {}) } };
    if (!Array.isArray(out.apis)) out.apis = [];
    // 旧版把名词表存成一段文字：第一次读到时拆成一条一条的
    if (!Array.isArray(out.terms)) out.terms = glossary.parseText(out.glossary);
    // 旧版设置：按新的优先顺序重排（Kimi、ZCode、DeepSeek 在前）
    if ((s.settingsVersion || 1) < 2) { out.onlineOrder = [...d.onlineOrder]; out.settingsVersion = 2; }
    const valid = new Set([...d.onlineOrder, ...out.apis.map((a) => a.id)]);
    out.onlineOrder = out.onlineOrder.filter((id) => valid.has(id));
    for (const id of valid) if (!out.onlineOrder.includes(id)) out.onlineOrder.push(id);
    return out;
  }
  saveSettings(patch) {
    const next = { ...this.settings(), ...patch };
    if (patch && patch.terms !== undefined) next.terms = glossary.normalize(patch.terms);
    this._write(this.settingsFile, JSON.stringify(next, null, 2));
    return next;
  }

  // ---------- 声纹库：起过名字的说话人 ----------
  voices() {
    try { return JSON.parse(fs.readFileSync(path.join(this.root, 'voices.json'), 'utf8')).voices || []; } catch { return []; }
  }
  saveVoices(list) { this._write(path.join(this.root, 'voices.json'), JSON.stringify({ version: 1, voices: list })); }
  /** 记住（或更新）一个人的声纹。同名的会合并，越用越准。 */
  upsertVoice(name, emb) {
    name = String(name || '').trim();
    if (!name || !emb || !emb.length) return null;
    const list = this.voices();
    let v = list.find((x) => x.name === name);
    if (!v) {
      v = { id: crypto.randomBytes(5).toString('hex'), name, emb: Array.from(emb), count: 1, createdAt: Date.now(), updatedAt: Date.now() };
      list.push(v);
    } else {
      const w = Math.min(v.count, 8); // 旧样本最多算 8 份，新的声音始终有分量
      const mix = v.emb.map((x, i) => x * w + emb[i]);
      let n = 0; for (const x of mix) n += x * x;
      n = Math.sqrt(n) || 1;
      v.emb = mix.map((x) => Math.round((x / n) * 1e5) / 1e5);
      v.count++; v.updatedAt = Date.now();
    }
    this.saveVoices(list);
    return v;
  }
  renameVoice(id, name) {
    name = String(name || '').trim();
    const list = this.voices();
    const v = list.find((x) => x.id === id);
    if (!v || !name) return false;
    if (list.some((x) => x.name === name && x.id !== id)) throw new Error('已经有叫这个名字的人了');
    v.name = name; this.saveVoices(list);
    return true;
  }
  deleteVoice(id) { this.saveVoices(this.voices().filter((x) => x.id !== id)); return true; }

  // ---------- 会议 ----------
  meetingDir(id) {
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) throw new Error('会议编号无效');
    return path.join(this.dir, id);
  }
  file(id, name) { return path.join(this.meetingDir(id), name); }

  create(meta) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const id = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
    fs.mkdirSync(this.meetingDir(id), { recursive: true });
    const m = {
      id, title: '', attendees: '', createdAt: d.getTime(), duration: 0,
      status: 'recording', // recording | queued | transcribing | screening | summarizing | done | error
      tracks: [], speakerNames: {}, error: '', minutesBy: '', ...meta,
    };
    this.saveMeta(m);
    return m;
  }
  meta(id) {
    try { return JSON.parse(fs.readFileSync(this.file(id, 'meta.json'), 'utf8')); } catch { return null; }
  }
  saveMeta(m) { this._write(this.file(m.id, 'meta.json'), JSON.stringify(m, null, 2)); return m; }
  patch(id, patch) {
    const m = this.meta(id);
    if (!m) throw new Error('会议不存在');
    return this.saveMeta({ ...m, ...patch });
  }
  list() {
    const out = [];
    for (const name of fs.readdirSync(this.dir)) {
      let m = null;
      try { m = JSON.parse(fs.readFileSync(path.join(this.dir, name, 'meta.json'), 'utf8')); } catch {}
      if (m) out.push(m);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }
  transcript(id) {
    try { return JSON.parse(fs.readFileSync(this.file(id, 'transcript.json'), 'utf8')); } catch { return null; }
  }
  saveTranscript(id, t) { this._write(this.file(id, 'transcript.json'), JSON.stringify(t)); }
  minutes(id) {
    try { return fs.readFileSync(this.file(id, 'minutes.md'), 'utf8'); } catch { return ''; }
  }
  saveMinutes(id, text) { this._write(this.file(id, 'minutes.md'), text); }
  /** 录屏里抽出的每一页：{ pages: [{ t, shot, file, thumb, same?, text?, lines? }], width, height, ocr } */
  pages(id) {
    try { return JSON.parse(fs.readFileSync(this.file(id, 'pages.json'), 'utf8')); } catch { return null; }
  }
  savePages(id, data) { this._write(this.file(id, 'pages.json'), JSON.stringify(data)); }
  remove(id) { fs.rmSync(this.meetingDir(id), { recursive: true, force: true }); }

  _write(file, text) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }
}

// 流式写 WAV：边录边写，停止时补上文件头里的长度
class WavWriter {
  constructor(file, sampleRate = 16000) {
    this.file = file;
    this.sampleRate = sampleRate;
    this.bytes = 0;
    this.fd = fs.openSync(file, 'w');
    fs.writeSync(this.fd, this._header(0xffffffff - 36));
  }
  _header(dataLen) {
    const b = Buffer.alloc(44);
    b.write('RIFF', 0); b.writeUInt32LE((dataLen + 36) >>> 0, 4); b.write('WAVE', 8);
    b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(this.sampleRate, 24); b.writeUInt32LE(this.sampleRate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write('data', 36); b.writeUInt32LE(dataLen >>> 0, 40);
    return b;
  }
  write(int16Buffer) {
    if (this.fd === null) return;
    fs.writeSync(this.fd, int16Buffer);
    this.bytes += int16Buffer.length;
  }
  close() {
    if (this.fd === null) return;
    fs.writeSync(this.fd, this._header(this.bytes), 0, 44, 0);
    fs.closeSync(this.fd);
    this.fd = null;
  }
  get seconds() { return this.bytes / 2 / this.sampleRate; }
}

module.exports = { Store, WavWriter };
