'use strict';
// 生成一份演示用的数据文件夹（内容全是虚构的），用来给说明文档截图：
//   node scripts/demo/make-data.js <输出文件夹>
//   MINUTES_DATA=<输出文件夹> npm start
// 文件夹里是应用自己的数据格式：settings.json、voices.json、meetings/<编号>/…
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { COMPANY, PEOPLE, VOICES, UNKNOWN_LIKE, MEETING, OTHERS } = require('./meeting');

// 文字稿：每句的结束时间按字数估（每秒 4.3 个字），不超过下一句的开始
function segments() {
  return MEETING.lines.map(([start, speaker, text], i) => {
    const next = MEETING.lines[i + 1] ? MEETING.lines[i + 1][0] : MEETING.duration;
    const end = Math.min(next - 0.6, start + text.length / 4.3);
    return { start, end: Math.round(end * 100) / 100, speaker, text };
  });
}

// 假的声纹：固定的伪随机向量，只为了让“相似度”有数可算
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 - 0.5; }; }
function unit(v) { const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1; return v.map((x) => Math.round((x / n) * 1e5) / 1e5); }
function vec(seed, dim = 64) { const r = rng(seed); return unit(Array.from({ length: dim }, r)); }
// 造一个和 base 的相似度约为 cos 的向量
function near(base, cos, seed) {
  const noise = vec(seed, base.length);
  const dot = base.reduce((a, x, i) => a + x * noise[i], 0);
  const orth = unit(noise.map((x, i) => x - dot * base[i]));
  const k = Math.sqrt(1 - cos * cos);
  return unit(base.map((x, i) => cos * x + k * orth[i]));
}

function ffmpegPath() { try { return require('ffmpeg-static'); } catch { return 'ffmpeg'; } }
function silentAudio(file, seconds) {
  execFileSync(ffmpegPath(), ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', String(seconds), '-c:a', 'aac', '-b:a', '12k', file]);
}

function build(out) {
  const now = new Date();
  const at = (daysAgo, hour, minute = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute, 0).getTime();
  const p2 = (n) => String(n).padStart(2, '0');
  const idOf = (t, tail) => { const d = new Date(t); return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}00-${tail}`; };
  const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); };

  let draft = null; let minutes = '';
  try { draft = JSON.parse(fs.readFileSync(path.join(__dirname, 'formal-draft.json'), 'utf8')); } catch {}
  try { minutes = fs.readFileSync(path.join(__dirname, 'minutes.md'), 'utf8'); } catch {}

  // 声纹库
  const voices = VOICES.map((v, i) => ({ id: 'demo' + (i + 1), name: v.name, emb: vec(101 + i), count: v.count, createdAt: at(30, 9), updatedAt: at(i, 9) }));
  write(path.join(out, 'voices.json'), { version: 1, voices });

  // 设置：公司名这些是红头纪要“记住的上次填写”
  write(path.join(out, 'settings.json'), {
    settingsVersion: 2, recordSystem: false, autoSummarize: true, live: true, autoVoice: true,
    glossary: '智能客服、知识库、工单系统、灰度',
    formal: { company: COMPANY, dept: '综合管理部', signer: '陈志远', sendTo: '公司领导，各部门。', fonts: 'common' },
  });

  // 主会议
  const t0 = at(0, 10, 0);
  const id = idOf(t0, 'd001');
  const dir = path.join(out, 'meetings', id);
  const speakerNames = {}; const speakerAuto = {}; const segVoices = {};
  Object.entries(PEOPLE).forEach(([label, p], i) => {
    if (p.name) {
      speakerNames[label] = p.name;
      speakerAuto[label] = { name: p.name, score: p.auto };
      segVoices[label] = near(voices.find((v) => v.name === p.name).emb, p.auto, 301 + i);
    } else {
      // 没起名字的人：按 UNKNOWN_LIKE 里的相似度，混出一个向量
      const mix = new Array(64).fill(0);
      for (const [name, cos] of Object.entries(UNKNOWN_LIKE)) voices.find((v) => v.name === name).emb.forEach((x, k) => { mix[k] += x * cos; });
      segVoices[label] = unit(mix);
    }
  });
  write(path.join(dir, 'meta.json'), {
    id, title: MEETING.title, attendees: MEETING.attendees, createdAt: t0, duration: MEETING.duration, status: 'done',
    tracks: [{ file: 'audio.m4a', label: '' }], speakerNames, speakerAuto, error: '', minutesBy: draft?.minutesBy || 'Kimi', source: 'record', titleAuto: false,
  });
  write(path.join(dir, 'transcript.json'), { segments: segments(), elapsed: 38.2, voices: segVoices });
  write(path.join(dir, 'minutes.md'), minutes);
  if (draft) {
    const d = new Date(t0);
    const cn = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
    write(path.join(dir, 'formal.json'), {
      version: 1, by: draft.by, savedAt: t0,
      data: {
        company: COMPANY, name: draft.name || MEETING.title, sub: '', dept: '综合管理部', signer: '陈志远', time: cn + '上午', place: MEETING.place,
        host: '陈志远', attendees: '林晓雯 赵一鸣 孙佳怡', observers: '', recorder: '孙佳怡', topic: draft.topic, body: draft.body,
        sendTo: '公司领导，各部门。', issueDate: cn, fonts: 'common',
      },
    });
  }
  silentAudio(path.join(dir, 'audio.m4a'), MEETING.duration);

  // 列表里的其他会议
  OTHERS.forEach((o, i) => {
    const t = at(o.daysAgo, o.hour, 30);
    const oid = idOf(t, 'd10' + i);
    write(path.join(out, 'meetings', oid, 'meta.json'), {
      id: oid, title: o.title, attendees: '', createdAt: t, duration: o.minutes * 60 + 17 * (i + 1), status: 'done',
      tracks: [{ file: 'audio.m4a', label: '' }], speakerNames: {}, speakerAuto: {}, error: '', minutesBy: o.by, source: 'record', titleAuto: false,
    });
    write(path.join(out, 'meetings', oid, 'minutes.md'), `# ${o.title}\n\n（演示数据）\n`);
  });
  return { id, dir };
}

module.exports = { segments, build };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('用法：node scripts/demo/make-data.js <输出文件夹>'); process.exit(1); }
  const r = build(path.resolve(out));
  console.log('演示数据已生成：', path.resolve(out), '主会议', r.id);
}
