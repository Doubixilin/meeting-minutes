'use strict';
// 生成一段“投屏录像”样本，用来测翻页检测和文字识别。内容全部是编的。
// 用法：npx electron test/make-screen-sample.js [--voice] <输出文件夹>
//   --voice  配上解说（只在 Mac 上能用，用系统自带的语音合成），这样文字稿、画面、纪要能一起测
// 得到：sample.mp4（1920×1080，每秒 10 帧）、expect.json（每一页应该认出的文字）、slide-N.png
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const out = process.argv[process.argv.length - 1];
if (!out || out.endsWith('.js') || out.startsWith('--')) { console.error('用法：npx electron test/make-screen-sample.js <输出文件夹>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });

const FONT = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
const page = (body, bg = '#ffffff') => `<!doctype html><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0} html,body{width:1920px;height:1080px;overflow:hidden;background:${bg};font-family:${FONT};color:#1c2430}
  .bar{position:absolute;left:0;top:0;width:100%;height:14px;background:#2456a6}
  h1{font-size:76px;font-weight:700;letter-spacing:2px} h2{font-size:52px;font-weight:700;margin:90px 120px 40px;color:#1d3f7a}
  ul{margin:0 150px;list-style:none} li{font-size:38px;line-height:1.5;margin:22px 0;padding-left:44px;position:relative}
  li:before{content:"";position:absolute;left:0;top:22px;width:16px;height:16px;border-radius:50%;background:#2456a6}
  table{margin:10px 120px;border-collapse:collapse;font-size:32px;width:1680px} th{background:#2456a6;color:#fff;font-weight:600}
  th,td{border:1.5px solid #9aa7ba;padding:16px 22px;text-align:left} td.n,th.n{text-align:right} tr:nth-child(odd) td{background:#f3f6fb}
  .foot{position:absolute;left:120px;bottom:50px;font-size:24px;color:#6b7686}
  .doc{margin:70px auto;width:1200px;height:960px;background:#fff;box-shadow:0 2px 14px rgba(0,0,0,.25);padding:70px 90px}
  .doc h3{font-size:26px;text-align:center;margin-bottom:26px} .doc p{font-size:17px;line-height:1.9;text-indent:2em;margin-bottom:10px}
</style><body>${body}</body>`;

// 每一页：页面内容 + 这一页上应该认出来的文字（一行一条）
const SLIDES = [
  {
    html: page('<div class="bar"></div><div style="margin:330px 150px 0"><h1>北辰项目三季度进展汇报</h1><p style="font-size:40px;margin-top:50px;color:#46566d">星河智造 · 项目管理部</p><p style="font-size:34px;margin-top:150px;color:#6b7686">汇报人：周明远　　2026 年 10 月 16 日</p></div>'),
    lines: ['北辰项目三季度进展汇报', '星河智造 · 项目管理部', '汇报人：周明远', '2026 年 10 月 16 日'],
  },
  {
    html: page('<div class="bar"></div><h2>一、本季度完成情况</h2><ul><li>主体结构施工完成 82%，比计划提前 6 天</li><li>设备采购合同签订 14 份，合同额 3,260 万元</li><li>安全检查 27 次，整改闭环率 100%</li><li>累计完成产值 1.48 亿元，占年度目标的 71.5%</li></ul><div class="foot">北辰项目 · 2026 年第三季度</div>'),
    lines: ['一、本季度完成情况', '主体结构施工完成 82%，比计划提前 6 天', '设备采购合同签订 14 份，合同额 3,260 万元', '安全检查 27 次，整改闭环率 100%', '累计完成产值 1.48 亿元，占年度目标的 71.5%', '北辰项目 · 2026 年第三季度'],
  },
  {
    html: page('<div class="bar"></div><h2>二、成本执行情况（单位：万元）</h2><table><tr><th>科目</th><th class="n">预算</th><th class="n">实际</th><th class="n">偏差</th><th>说明</th></tr>'
      + [['人工费', '1,850', '1,792', '-58', '班组优化'], ['材料费', '4,300', '4,516', '+216', '钢材涨价'], ['机械费', '960', '938', '-22', '租期缩短'], ['分包费', '2,740', '2,740', '0', '按合同执行'], ['管理费', '620', '655', '+35', '增加驻场人员'], ['合计', '10,470', '10,641', '+171', '超支 1.6%']]
        .map((r) => `<tr><td>${r[0]}</td><td class="n">${r[1]}</td><td class="n">${r[2]}</td><td class="n">${r[3]}</td><td>${r[4]}</td></tr>`).join('')
      + '</table><div class="foot">数据截至 2026 年 9 月 30 日</div>'),
    lines: ['二、成本执行情况（单位：万元）', '科目 预算 实际 偏差 说明', '人工费 1,850 1,792 -58 班组优化', '材料费 4,300 4,516 +216 钢材涨价', '机械费 960 938 -22 租期缩短', '分包费 2,740 2,740 0 按合同执行', '管理费 620 655 +35 增加驻场人员', '合计 10,470 10,641 +171 超支 1.6%', '数据截至 2026 年 9 月 30 日'],
  },
  {
    // 像 Word 文档那样的小字
    html: page('<div class="doc"><h3>关于调整北辰项目四季度施工计划的说明</h3>'
      + '<p>根据三季度的实际进度，项目部拟对四季度施工计划作如下调整：机电安装提前至 10 月 20 日进场，幕墙工程顺延至 11 月上旬开工。</p>'
      + '<p>调整后的关键节点为：11 月 30 日完成屋面防水，12 月 15 日完成外立面拆架，12 月 28 日具备竣工预验收条件。</p>'
      + '<p>受钢材价格上涨影响，材料费预计再增加 120 万元，项目部将通过优化下料方案消化其中的 40 万元，其余部分申请动用预备费。</p>'
      + '<p>请各参建单位于 10 月 22 日前反馈意见，逾期未反馈的视为同意。联系人：沈一帆，分机 8306。</p></div>', '#7f8894'),
    lines: ['关于调整北辰项目四季度施工计划的说明', '根据三季度的实际进度，项目部拟对四季度施工计划作如下调整：机电安装提前至 10 月 20 日进场，幕墙工程顺延至 11 月上旬开工。', '调整后的关键节点为：11 月 30 日完成屋面防水，12 月 15 日完成外立面拆架，12 月 28 日具备竣工预验收条件。', '受钢材价格上涨影响，材料费预计再增加 120 万元，项目部将通过优化下料方案消化其中的 40 万元，其余部分申请动用预备费。', '请各参建单位于 10 月 22 日前反馈意见，逾期未反馈的视为同意。联系人：沈一帆，分机 8306。'],
  },
];
// 播放顺序：第几页放几秒（最后翻回第 2 页）
const PLAY = [[0, 6], [1, 9], [2, 8], [3, 7], [1, 5]];
// 每一步配的解说：[用哪个声音, 说什么]
const SAY = [
  [['Tingting', '各位好，今天我来汇报北辰项目三季度的进展情况。']],
  [['Tingting', '先看本季度的完成情况。主体结构已经完成百分之八十二，比计划提前了六天。设备采购合同签了十四份。']],
  [['Tingting', '再看成本。材料费超了两百一十六万，主要是钢材涨价。'], ['Meijia', '材料费这块后面还会再涨吗？'], ['Tingting', '预计还会增加一百二十万左右。']],
  [['Tingting', '这是四季度计划调整的说明。请各单位在十月二十二号之前反馈意见。']],
  [['Meijia', '回到刚才那一页，安全检查的整改闭环率是多少？'], ['Tingting', '百分之一百。']],
];
const VOICE = process.argv.includes('--voice') && process.platform === 'darwin';

app.disableHardwareAcceleration();
if (app.dock) app.dock.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1920, height: 1080, show: false, useContentSize: true, webPreferences: { offscreen: true } });
  for (let i = 0; i < SLIDES.length; i++) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(SLIDES[i].html));
    await new Promise((r) => setTimeout(r, 400));
    const img = await win.webContents.capturePage();
    const png = img.resize({ width: 1920, height: 1080 }).toPNG();
    fs.writeFileSync(path.join(out, `slide-${i + 1}.png`), png);
  }
  let ffmpeg = 'ffmpeg';
  try { ffmpeg = require('ffmpeg-static') || ffmpeg; } catch {}
  const ff = (...a) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...a]);
  if (VOICE) {
    // 每一步先合成解说，这一页就放到解说说完再多一秒
    const steps = [];
    SAY.forEach((lines, k) => {
      const parts = lines.map(([voice, text], j) => { const f = path.join(out, `say-${k}-${j}.aiff`); execFileSync('say', ['-v', voice, '-o', f, text]); return f; });
      const wav = path.join(out, `say-${k}.wav`);
      const n = parts.length;
      ff(...parts.flatMap((f) => ['-i', f]), '-filter_complex', parts.map((_, j) => `[${j}:a]aresample=16000,adelay=600|600,apad=pad_dur=0.5[a${j}]`).join(';') + ';' + parts.map((_, j) => `[a${j}]`).join('') + `concat=n=${n}:v=0:a=1[a]`, '-map', '[a]', '-ac', '1', '-ar', '16000', wav);
      const sec = Math.ceil((fs.statSync(wav).size - 44) / 32000 + 1);
      PLAY[k][1] = sec; steps.push(wav);
      for (const f of parts) fs.rmSync(f);
    });
    ff(...steps.flatMap((f, k) => ['-i', f]), '-filter_complex', steps.map((_, k) => `[${k}:a]apad=whole_dur=${PLAY[k][1]}[a${k}]`).join(';') + ';' + steps.map((_, k) => `[a${k}]`).join('') + `concat=n=${steps.length}:v=0:a=1[a]`, '-map', '[a]', path.join(out, 'voice.wav'));
    for (const f of steps) fs.rmSync(f);
  }
  const list = PLAY.map(([i, sec]) => `file 'slide-${i + 1}.png'\nduration ${sec}`).join('\n') + `\nfile 'slide-${PLAY[PLAY.length - 1][0] + 1}.png'\n`;
  fs.writeFileSync(path.join(out, 'list.txt'), list);
  ff('-f', 'concat', '-safe', '0', '-i', path.join(out, 'list.txt'), ...(VOICE ? ['-i', path.join(out, 'voice.wav')] : ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono']),
    '-vf', 'fps=10,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '1500k', '-g', '100', '-c:a', 'aac', '-b:a', '64k', '-shortest', path.join(out, 'sample.mp4'));
  let t = 0;
  const expect = PLAY.map(([i, sec]) => { const e = { slide: i + 1, t, lines: SLIDES[i].lines }; t += sec; return e; });
  fs.writeFileSync(path.join(out, 'expect.json'), JSON.stringify({ seconds: t, pages: expect }, null, 2));
  console.log('样本已生成：' + path.join(out, 'sample.mp4'));
  app.exit(0);
});
