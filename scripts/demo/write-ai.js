'use strict';
// 拿演示会议的文字稿，让本机的 AI 实际写一份纪要和一份红头正文，存到本目录。
// 只在改了 meeting.js 之后才需要重新跑：node scripts/demo/write-ai.js [后端,后端]
const fs = require('fs');
const path = require('path');
const summarizer = require('../../src/engine/summarize');
const formal = require('../../src/engine/formal');
const { toPlainText } = require('../../src/engine/transcribe');
const { MEETING, PEOPLE } = require('./meeting');
const { segments } = require('./make-data');

(async () => {
  const backends = (process.argv[2] || 'kimi,zcode,deepseek').split(',');
  const named = segments().map((s) => ({ ...s, speaker: PEOPLE[s.speaker].name || s.speaker }));
  const transcript = toPlainText(named);
  const d = new Date();
  const r = await summarizer.summarize({
    transcript, backends,
    meta: { title: MEETING.title, attendees: MEETING.attendees, date: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 10:00，时长 07:31` },
    onProgress: (p) => console.error('…', p.name || p.stage),
  });
  fs.writeFileSync(path.join(__dirname, 'minutes.md'), r.text + '\n');
  console.error('纪要由', r.by, '写成，', r.text.length, '字');
  const f = await summarizer.askChain({
    prompt: formal.buildFormalPrompt({ minutes: r.text, transcript, title: MEETING.title }), backends,
    check: (raw) => { const x = formal.parseDraft(raw); if (x.body.length < 30) throw new Error('返回的内容不是纪要正文'); return x; },
    onProgress: (p) => console.error('…', p.name),
  });
  fs.writeFileSync(path.join(__dirname, 'formal-draft.json'), JSON.stringify({ ...f.result, by: f.by, minutesBy: r.by }, null, 2) + '\n');
  console.error('红头正文由', f.by, '起草，名称：', f.result.name);
})().catch((e) => { console.error('失败：' + e.message); process.exit(1); });
