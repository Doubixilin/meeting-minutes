// 给说明文档截图用的界面脚本，作为 MINUTES_EVAL 的内容在应用里执行（见 scripts/demo/shots.sh）。
// 运行前要先定义 OUT（截图存放的文件夹）。数据来自 make-data.js 生成的虚构会议。
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name, ms = 450) => { await wait(ms); await api.call('dev:shot', OUT + '/' + name + '.png'); };
const done = [];

// 1 首页。这台电脑可能没有麦克风，放两个常见的名字让“麦克风”下拉框显示出来
await wait(4000); // 等 AI 工具检测完，左下角才有顺序
S.mics = { real: [{ id: 'a', label: '内建麦克风' }, { id: 'b', label: '耳机麦克风' }], def: '内建麦克风', comm: '' };
const realLoadMics = window.loadMics; window.loadMics = async () => S.mics; // 首页重画时不要换回真实的设备名
await refresh();
fillMicRow();
await shot('home'); done.push('home');

// 2 纪要、3 文字稿
const main = S.meetings.find((m) => /-d001$/.test(m.id));
await openMeeting(main.id);
S.tab = 'minutes'; render();
await shot('minutes'); done.push('minutes');
S.tab = 'transcript'; render();
await shot('transcript'); done.push('transcript');

// 4 这位是谁：候选按声音相似度排序
document.querySelector('.legend [data-speaker="说话人4"]').click();
await shot('who', 700); done.push('who');
document.querySelector('#sp-cancel').click();
await wait(200);

// 5 导出菜单
document.querySelector('[data-act="export"]').click();
await shot('export-menu', 400); done.push('export-menu');
closePopover();
await wait(200);

// 6 正式纪要（红头）：左边填，右边预览
await openFormal();
await shot('formal', 1500); done.push('formal');
const pv = document.querySelector('#fm-preview'); if (pv) pv.scrollTop = pv.scrollHeight;
const form = document.querySelector('.fm-form'); if (form) form.scrollTop = form.scrollHeight;
await shot('formal-bottom', 500); done.push('formal-bottom');
closeModal();

// 7 设置
await openSettings();
await shot('settings', 500); done.push('settings');
const h = [...document.querySelectorAll('#modal-root h3')].find((x) => /认识的人|声纹/.test(x.textContent));
if (h) { h.scrollIntoView({ block: 'start' }); await shot('settings-voices', 400); done.push('settings-voices'); }
closeModal();

// 8 录音中（界面是真的，实时文字是摆进去的演示内容）
await api.call('settings:save', { recordSystem: true });
S.view = 'home'; S.id = null; await refresh();
window.loadMics = realLoadMics;
await startRecording();
await wait(900); // 等“开始录音”引起的列表刷新过去，再摆内容
if (S.rec) {
  const r = S.rec;
  clearInterval(r.timer);
  Object.defineProperty(r.recorder, 'seconds', { get: () => 58 });
  r.title = '智能客服二期项目周例会';
  r.micLabel = '内建麦克风'; r.liveReady = true; r.tracks = ['mic', 'sys'];
  const L = (id, track, speaker, known, start, end, text) => ({ type: 'live:final', id, track, label: speaker, speaker, known, start, end, text });
  r.lines = [
    L(1, 'mic', '陈志远', true, 2, 29, '人到齐了，我们开始这周的项目例会。今天主要过四件事：第一，知识库问答的准确率；第二，工单自动分类的上线时间；第三，上周压测的结果；第四，试点部门的培训怎么安排。先说准确率，晓雯你来讲。'),
    L(2, 'sys', '林晓雯', true, 31, 50, '好。这周我们把评测集从300道题扩到了500道，都是从真实工单里挑出来再改写的。新一版的准确率是88%，上一版是81%，提高了7个百分点。'),
  ];
  r.partial = { sys: '离我们定的90%还差一点，错的那60道题我逐条看过' };
  // 音量历史：前半段现场在说，后半段线上在说
  r.hist = Array.from({ length: 118 }, (_, i) => {
    const a = 0.18 + 0.5 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.23));
    return i < 62 ? { mic: a, sys: 0.01 } : i < 68 ? { mic: 0.01, sys: 0.01 } : { mic: 0.012, sys: a * 0.9 };
  });
  renderRecording();
  const lm = document.querySelector('#lv-mic'); if (lm) lm.style.width = '9%';
  const ls = document.querySelector('#lv-sys'); if (ls) ls.style.width = '61%';
  await shot('recording', 150); done.push('recording');
  await stopRecording(true);
}
return done;
