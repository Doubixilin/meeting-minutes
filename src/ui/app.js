'use strict';
/* global api, md, minuteDoubts, Recorder */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = md.esc;
const IS_MAC = api.platform === 'darwin';
document.body.classList.toggle('mac', IS_MAC);

const S = {
  meetings: [], settings: {}, progress: {}, backends: [], modelsReady: true, accurateReady: false,
  view: 'home', // home | recording | meeting
  id: null, cur: null, tab: 'minutes', editing: false,
  rec: null, // { recorder, id, tracks, startedSystem, timer, hist }
};

const BASE_NAMES = { kimi: 'Kimi Code', zcode: 'ZCode', deepseek: 'DeepSeek Harness', codex: 'Codex', claude: 'Claude', opencode: 'opencode', ollama: '本机模型' };
const BACKEND_NAMES = new Proxy({}, { get: (_t, id) => S.settings.apis?.find((a) => a.id === id)?.name || BASE_NAMES[id] || S.backends.find((b) => b.id === id)?.name || String(id) });
const STATUS_TEXT = { recording: '录音中', queued: '排队中', transcribing: '转文字中', screening: '整理画面中', summarizing: '写纪要中', done: '', error: '出错了' };
const BUSY = ['queued', 'transcribing', 'screening', 'summarizing'];

// ---------- 小工具 ----------
function fmtDur(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
}
function fmtDurWords(sec) {
  const s = Math.round(sec || 0);
  if (s < 60) return `${s} 秒`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}
function dayKey(ts) {
  const d = new Date(ts); const now = new Date();
  const d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((n0 - d0) / 86400e3);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff < 7) return '本周';
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1} 月` : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
}
function fmtClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${fmtClock(ts)}`;
}
let toastTimer = null;
function toast(text, kind = '') {
  const t = $('#toast');
  t.textContent = text;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, kind === 'err' ? 5000 : 2200);
}
async function call(name, ...args) {
  try { return await api.call(name, ...args); }
  catch (e) { toast(e.message, 'err'); throw e; }
}
const ICON = {
  play: '<svg viewBox="0 0 20 20" width="16" height="16"><path d="M6 3.8v12.4a.6.6 0 0 0 .9.5l10.2-6.2a.6.6 0 0 0 0-1L6.9 3.3a.6.6 0 0 0-.9.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 20 20" width="16" height="16"><rect x="4.5" y="3.5" width="4" height="13" rx="1" fill="currentColor"/><rect x="11.5" y="3.5" width="4" height="13" rx="1" fill="currentColor"/></svg>',
  mic: '<svg viewBox="0 0 20 20" width="16" height="16"><rect x="7" y="2.5" width="6" height="10" rx="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  screen: '<svg viewBox="0 0 20 20" width="16" height="16"><rect x="2.5" y="3.5" width="15" height="10" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M7 16.5h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  more: '<svg viewBox="0 0 20 20" width="16" height="16"><circle cx="4.5" cy="10" r="1.5" fill="currentColor"/><circle cx="10" cy="10" r="1.5" fill="currentColor"/><circle cx="15.5" cy="10" r="1.5" fill="currentColor"/></svg>',
  copy: '<svg viewBox="0 0 20 20" width="15" height="15"><rect x="6.5" y="6.5" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M13.5 4.5v-.25c0-.97-.78-1.75-1.75-1.75h-7.5c-.97 0-1.75.78-1.75 1.75v7.5c0 .97.78 1.75 1.75 1.75h.25" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  redo: '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M16 10a6 6 0 1 1-1.8-4.3M16 3.5v3.2h-3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  out: '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M10 3v9.5m0 0L6.5 9M10 12.5 13.5 9M3.5 13v2.25c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25V13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  film: '<svg viewBox="0 0 20 20" width="16" height="16"><rect x="2.5" y="4" width="15" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8.3 7.6v4.8l4-2.4z" fill="currentColor"/></svg>',
  edit: '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M12.5 4.5l3 3M4 16l.7-3.4L13.6 3.7a1.4 1.4 0 0 1 2 0l.7.7a1.4 1.4 0 0 1 0 2L7.4 15.3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
};

// ---------- 侧栏 ----------
function modeLabel() {
  const s = S.settings;
  if (s.mode === 'local') return { text: '本地模式', sub: '内容不出电脑', cls: 'local' };
  return { text: '在线模式', sub: onlineChain().join(' → ') || '未配置', cls: 'online' };
}
function onlineChain() {
  const s = S.settings;
  return (s.onlineOrder || []).filter((id) => s.onlineEnabled?.[id] && S.backends.find((b) => b.id === id)?.available).map((id) => BACKEND_NAMES[id]);
}

function renderSide() {
  const list = $('#list');
  const groups = [];
  for (const m of S.meetings) {
    const k = dayKey(m.createdAt);
    let g = groups[groups.length - 1];
    if (!g || g.key !== k) { g = { key: k, items: [] }; groups.push(g); }
    g.items.push(m);
  }
  if (!S.meetings.length) {
    list.innerHTML = '<div class="list-empty">还没有会议记录。<br>录一段，或者导入手机里的录音。</div>';
  } else {
    list.innerHTML = groups.map((g) => `<div class="group">${esc(g.key)}</div>` + g.items.map((m) => {
      const p = S.progress[m.id];
      const st = m.status;
      const busy = BUSY.includes(st);
      const sub = st === 'recording' ? '<span class="st rec">录音中</span>'
        : busy ? `<span class="st busy">${esc(p?.text || STATUS_TEXT[st])}</span>`
          : st === 'error' ? '<span class="st err">处理失败</span>'
            : `${fmtClock(m.createdAt)} · ${fmtDurWords(m.duration)}`;
      return `<button class="item ${m.id === S.id && S.view === 'meeting' ? 'on' : ''}" data-id="${m.id}">
        <span class="item-title">${esc(m.title || '未命名会议')}</span>
        <span class="item-sub">${sub}</span>
        ${busy ? `<span class="item-bar"><i style="width:${p && p.ratio >= 0 ? Math.round(p.ratio * 100) : 100}%" class="${p && p.ratio < 0 ? 'indet' : ''}"></i></span>` : ''}
      </button>`;
    }).join('')).join('');
  }
  const ml = modeLabel();
  const chip = $('#mode-chip');
  chip.className = 'mode-chip ' + ml.cls;
  chip.innerHTML = `<b>${ml.text}</b><span>${esc(ml.sub)}</span>`;
  const rb = $('#btn-record');
  rb.classList.toggle('live', !!S.rec);
  $('.label', rb).textContent = S.rec ? '回到录音' : '开始录音';
}

// ---------- 麦克风 ----------
// 一台电脑上常有好几个“麦克风”：笔记本自带的、耳机的、虚拟设备。
// 自动：跟系统走。Windows 上开线上会议时用系统的“通话默认设备”，和腾讯会议这类软件用的是同一个（戴着蓝牙耳机时就是耳机的麦）。
async function loadMics() {
  let list = [];
  try { list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch {}
  const pseudo = (id) => String(list.find((d) => d.deviceId === id)?.label || '').replace(/^[^-]{1,20} - /, ''); // “默认 - xxx”→ xxx
  S.mics = {
    real: list.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => ({ id: d.deviceId, label: d.label || '麦克风 ' + (i + 1) })),
    def: pseudo('default'), comm: pseudo('communications'),
  };
  return S.mics;
}
function autoMic() {
  const m = S.mics || { real: [], def: '', comm: '' };
  const comm = !IS_MAC && S.settings.recordSystem && m.comm;
  return { id: comm ? 'communications' : '', label: (comm ? m.comm : m.def) || m.real[0]?.label || '' };
}
function pickMic() {
  const s = S.settings; const m = S.mics;
  const chosen = s.micLabel && m && (m.real.find((d) => d.id === s.micId) || m.real.find((d) => d.label === s.micLabel));
  return chosen ? { ...chosen, auto: false } : { ...autoMic(), auto: true };
}
function fillMicRow() {
  const el = $('#mic-row');
  if (!el || !S.mics) return;
  if (!S.mics.real.length) { el.innerHTML = ''; return; }
  const cur = pickMic(); const a = autoMic();
  el.innerHTML = `<span>麦克风</span><select id="mic-select" title="录音用哪个麦克风">
    <option value="">自动${a.label ? '（' + esc(a.label) + '）' : ''}</option>
    ${S.mics.real.map((d) => `<option value="${esc(d.id)}" ${!cur.auto && cur.id === d.id ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}
  </select>`;
  $('#mic-select').addEventListener('change', async (e) => {
    const d = S.mics.real.find((x) => x.id === e.target.value);
    S.settings = await call('settings:save', d ? { micId: d.id, micLabel: d.label } : { micId: '', micLabel: '' });
    fillMicRow();
  });
}
try { navigator.mediaDevices.addEventListener('devicechange', () => loadMics().then(fillMicRow)); } catch {}

// ---------- 首页 ----------
function renderHome() {
  const s = S.settings;
  const chain = onlineChain();
  const warn = [];
  if (!S.modelsReady) warn.push('语音模型还没有下载，无法转文字。请在项目目录运行 <code>npm run models</code>。');
  if (s.mode === 'online' && !chain.length) warn.push('没有找到可用的 AI 命令行工具，录音只会转成文字，不会生成纪要。<a data-act="settings">去设置</a>');
  if (s.mode === 'local' && !S.backends.find((b) => b.id === 'ollama')?.available) warn.push('本地模式需要 Ollama 和一个本机模型，目前没有检测到。<a data-act="settings">去设置</a>');
  $('#main').innerHTML = `
  <div class="home">
    <div class="drag-strip"></div>
    <div class="home-inner">
      <h1>开一场会，剩下的交给它</h1>
      <p class="lead">录音在本机转成文字，再整理成纪要。</p>
      <div class="seg" id="seg-kind">
        <button data-sys="0" class="${s.recordSystem ? '' : 'on'}">${ICON.mic}<span><b>线下会议</b><i>只录麦克风</i></span></button>
        <button data-sys="1" class="${s.recordSystem ? 'on' : ''}">${ICON.screen}<span><b>线上会议</b><i>麦克风 + 电脑里的声音</i></span></button>
      </div>
      <label class="screen-row ${s.recordScreen ? 'on' : ''}" title="录下屏幕上的画面：别人投屏的幻灯片、表格、文档">
        <input type="checkbox" id="screen-on" ${s.recordScreen ? 'checked' : ''}><em></em>
        <span><b>同时录屏</b><i>${s.recordScreen ? '画面存成视频，并抽出每一页、认出上面的字' : '投屏的幻灯片、表格要不来时打开'}</i></span>
        <span class="screen-pick" id="screen-pick"></span>
      </label>
      <div class="mic-row" id="mic-row"></div>
      <button class="big-rec" data-act="record"><span class="ring"></span><span class="core"></span></button>
      <div class="big-rec-label">开始录音</div>
      ${warn.map((w) => `<div class="notice warn">${w}</div>`).join('')}
      <div class="drop-hint" data-act="import">
        <b>已经有录音？</b>把文件拖进窗口，或点这里选择。<br><span>手机录音、腾讯会议导出的音视频都可以。</span>
      </div>
    </div>
  </div>`;
  fillMicRow();
  loadMics().then(fillMicRow);
  $('#screen-on').addEventListener('change', async (e) => { S.settings = await call('settings:save', { recordScreen: e.target.checked }); renderHome(); });
  fillScreenPick();
  if (s.recordScreen) api.call('screen:list').then((list) => { S.screens = list; fillScreenPick(); }).catch(() => {});
}
// 接了不止一块屏幕时，选录哪一块
function fillScreenPick() {
  const el = $('#screen-pick'); const list = S.screens || [];
  if (!el) return;
  if (!S.settings.recordScreen || list.length < 2) { el.innerHTML = ''; return; }
  const cur = list.find((d) => d.id === S.settings.screenId) || list.find((d) => d.primary) || list[0];
  el.innerHTML = `<select id="screen-select" title="录哪一块屏幕">${list.map((d) => `<option value="${esc(d.id)}" ${d.id === cur.id ? 'selected' : ''}>${esc((d.label || '').trim() || '屏幕 ' + d.n)}${d.primary ? '（主屏幕）' : ''}</option>`).join('')}</select>`;
  $('#screen-select').addEventListener('click', (e) => e.preventDefault());
  $('#screen-select').addEventListener('change', async (e) => { S.settings = await call('settings:save', { screenId: e.target.value }); });
}

// ---------- 录音页 ----------
function renderRecording() {
  const r = S.rec;
  const hasSys = r.tracks.includes('sys');
  const hasMic = r.tracks.includes('mic');
  $('#main').innerHTML = `
  <div class="recview">
    <div class="drag-strip"></div>
    <div class="rec-top">
      <div class="rec-clock">
        <div class="rec-state ${r.recorder.paused ? 'paused' : ''}"><span class="pulse"></span><span id="rec-state-text">${r.recorder.paused ? '已暂停' : '正在录音'}</span></div>
        <div class="rec-timer" id="rec-timer">${fmtDur(r.recorder.seconds)}</div>
      </div>
      <div class="rec-scope">
        <canvas id="rec-wave" width="1200" height="150"></canvas>
        <div class="meters">
          ${hasMic ? `<div class="meter"><span class="m-name">${ICON.mic} 麦克风</span><span class="m-bar"><i id="lv-mic"></i></span></div>` : ''}
          ${hasSys ? `<div class="meter sys"><span class="m-name">${ICON.screen} 电脑声音</span><span class="m-bar"><i id="lv-sys"></i></span></div>` : ''}
        </div>
        ${hasMic && r.micLabel ? `<div class="rec-dev" title="${esc(r.micLabel)}">正在用的麦克风：${esc(r.micLabel)}</div>` : ''}
        ${r.screen ? `<div class="rec-dev rec-screen">${ICON.film}<span>正在录屏</span></div>` : ''}
      </div>
    </div>
    ${r.screenFailed ? `<div class="notice warn">这次没有录上屏幕，录音不受影响。${IS_MAC ? '需要在“系统设置 → 隐私与安全性 → 录屏与系统录音”里允许本应用，然后重新打开。<a data-act="perm-screen">打开系统设置</a>' : '原因：' + esc(r.screenFailed)}</div>` : ''}
    ${r.micFailed ? '<div class="notice warn">这台电脑没有找到麦克风，这次只录电脑里的声音（对方说的话）。要录自己的声音，请接上麦克风或带麦的耳机后重新开始。</div>' : ''}
    ${r.sysFailed ? `<div class="notice warn">没有拿到电脑里的声音，这次只录了麦克风。${IS_MAC ? '需要在“系统设置 → 隐私与安全性 → 录屏与系统录音”里允许本应用，然后重新打开。<a data-act="perm-screen">打开系统设置</a>' : '请确认电脑接着扬声器或耳机，并且在系统的声音设置里选中了它。<a data-act="perm-screen">打开声音设置</a>'}</div>` : ''}
    <div class="live-panel" id="live-panel"></div>
    <div class="rec-bottom">
      <div class="rec-fields">
        <input id="rec-title" placeholder="会议主题（可以结束后再填）" value="${esc(r.title || '')}" spellcheck="false">
        <input id="rec-att" placeholder="参会人，例如：张三、李四（可选）" value="${esc(r.attendees || '')}" spellcheck="false">
      </div>
      <div class="rec-actions">
        <button class="link-btn" id="rec-discard">放弃</button>
        <button class="btn" id="rec-pause">${r.recorder.paused ? ICON.play + '<span>继续</span>' : ICON.pause + '<span>暂停</span>'}</button>
        <button class="btn primary" id="rec-stop"><span class="sq"></span><span>结束并生成纪要</span></button>
      </div>
    </div>
  </div>`;
  $('#rec-title').addEventListener('input', (e) => { r.title = e.target.value; });
  $('#rec-att').addEventListener('input', (e) => { r.attendees = e.target.value; });
  $('#rec-pause').addEventListener('click', togglePause);
  $('#rec-stop').addEventListener('click', () => stopRecording(false));
  $('#rec-discard').addEventListener('click', () => {
    if (confirm('放弃这段录音？已录的内容会被删除。')) stopRecording(true);
  });
  drawWave();
  renderLive(true);
}

// 实时文字：同一个人连着说的几句并成一段，最下面是“正在说”的半句
function renderLive(force) {
  const r = S.rec; const el = $('#live-panel');
  if (!r || !el) return;
  const stick = force || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  const order = [];
  for (const l of r.lines) if (!order.includes(l.speaker)) order.push(l.speaker);
  const blocks = [];
  for (const l of r.lines) {
    const b = blocks[blocks.length - 1];
    if (b && b.speaker === l.speaker && l.start - b.end < 4) { b.text += l.text; b.end = l.end; }
    else blocks.push({ ...l });
  }
  const partials = Object.entries(r.partial).filter(([, t]) => t);
  let html = '';
  if (!r.live) html = '<div class="live-empty">实时文字已关闭，结束后会照常转写。<br>可以在设置里打开“录音时实时显示文字”。</div>';
  else if (r.liveError) html = `<div class="live-empty">实时文字出错了（${esc(r.liveError)}），录音不受影响，结束后会照常转写。</div>`;
  else if (!blocks.length && !partials.length && r.quiet) html = `<div class="live-empty">还没有听到人声。<br><span>说话时上面的音量条如果不动、或者一直是同样的高度，多半是选错了麦克风：<br>结束这次录音，在首页的“麦克风”里换一个再试。${r.micLabel ? '现在用的是“' + esc(r.micLabel) + '”。' : ''}</span></div>`;
  else if (!blocks.length && !partials.length) html = `<div class="live-empty">${r.liveReady ? '开口说话，文字会出现在这里。' : '正在准备实时转写，这期间说的话不会丢…'}<br><span>每说完一句出一行；说话人是边听边分的，结束后会重新精修一遍。</span></div>`;
  else {
    html = blocks.map((b) => `<div class="live-row">
        <span class="seg-time">${fmtDur(b.start)}</span>
        <div class="seg-main"><button class="chip c${order.indexOf(b.speaker) % PALETTE} ${b.known ? 'auto' : ''}" data-live-track="${b.track}" data-live-label="${esc(b.label)}" data-live-name="${esc(b.speaker)}" title="点一下告诉我这是谁">${esc(b.speaker)}</button><p>${esc(b.text)}</p></div>
      </div>`).join('')
      + partials.map(([track, t]) => `<div class="live-row partial"><span class="seg-time">…</span><div class="seg-main"><span class="chip ghost">${r.tracks.length > 1 ? (track === 'mic' ? '现场' : '线上') : '正在说'}</span><p>${esc(t)}</p></div></div>`).join('');
  }
  el.innerHTML = html;
  if (stick) el.scrollTop = el.scrollHeight;
}

function drawWave() {
  const r = S.rec; const c = $('#rec-wave');
  if (!r || !c) return;
  const g = c.getContext('2d');
  const W = c.width; const H = c.height; const mid = H / 2;
  g.clearRect(0, 0, W, H);
  const css = getComputedStyle(document.body);
  const colMic = css.getPropertyValue('--accent').trim();
  const colSys = css.getPropertyValue('--sys').trim();
  const bw = 6; const gap = 4; const n = Math.floor(W / (bw + gap));
  const both = r.tracks.length === 2;
  const only = both ? null : r.tracks[0];
  for (let i = 0; i < n; i++) {
    const k = r.hist.length - n + i;
    const x = i * (bw + gap);
    const h = k >= 0 ? r.hist[k] : null;
    const a = h ? Math.max(3, Math.min(1, Math.pow(both ? h.mic : h[only], 0.6)) * (both ? mid - 8 : mid * 1.8 - 8)) : 3;
    g.fillStyle = only === 'sys' ? colSys : colMic; g.globalAlpha = h ? 0.9 : 0.18;
    if (both) { roundRect(g, x, mid - 3 - a, bw, a, 3); } else { roundRect(g, x, mid - a / 2, bw, a, 3); }
    if (both) {
      const b = h ? Math.max(3, Math.min(1, Math.pow(h.sys, 0.6)) * (mid - 8)) : 3;
      g.fillStyle = colSys; g.globalAlpha = h ? 0.9 : 0.18;
      roundRect(g, x, mid + 3, bw, b, 3);
    }
  }
  g.globalAlpha = 1;
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.roundRect(x, y, w, h, Math.min(r, h / 2)); g.fill();
}

async function startRecording() {
  if (S.rec) { S.view = 'recording'; render(); return; }
  if (!S.modelsReady) { toast('语音模型还没有下载，暂时不能录音转写', 'err'); return; }
  if (S.starting) return; // 正在打开麦克风，别重复点
  S.starting = true;
  try { await beginRecording(); } finally { S.starting = false; }
}

async function beginRecording() {
  const clicked = performance.now();
  const btn = $('.big-rec'); if (btn) btn.classList.add('wait');
  // 打开麦克风要一点时间（蓝牙耳机要一两秒）：点下去马上给个回应
  const label = $('.big-rec-label'); if (label) label.textContent = '正在打开麦克风…';
  const sideLabel = $('#btn-record .label'); if (sideLabel) sideLabel.textContent = '正在准备…';
  const restore = () => { if (btn) btn.classList.remove('wait'); if (label) label.textContent = '开始录音'; renderSide(); };
  const recorder = new Recorder();
  let tracks; let mic = null; let denoise = false;
  // 第一次录音（或应用更新后）系统会弹窗问是否允许使用麦克风、录制系统声音，要等人点完才能开始
  const hint = setTimeout(() => toast('正在等待系统权限：请在弹出的系统窗口里点“允许”', 'err'), 2500);
  try {
    await loadMics();
    mic = pickMic();
    // 降噪：Windows 上默认开（浏览器内核拿到的是没经过声卡处理的原始声音，底噪大），Mac 上默认关
    denoise = S.settings.micDenoise ?? !IS_MAC;
    tracks = await recorder.start({ system: !!S.settings.recordSystem, micId: mic.id || undefined, denoise, screen: S.settings.recordScreen ? { displayId: S.settings.screenId || '' } : undefined });
    clearTimeout(hint);
  } catch (e) {
    clearTimeout(hint);
    restore();
    await recorder.stop().catch(() => {});
    if (e.code === 'mic-denied' || e.name === 'NotAllowedError') showPermHelp('mic');
    else toast('无法开始录音：' + e.message, 'err');
    return;
  }
  let m;
  try { m = await call('rec:start', { tracks, video: recorder.video || undefined }); }
  catch { await recorder.stop(); restore(); return; }
  // 文件建好了，才开始写视频
  let screenOn = false;
  try { screenOn = recorder.startVideo(); } catch (e) { recorder.screenError = e.message; api.log('录屏启动失败：' + e.message); }
  api.log('开始录音 ' + JSON.stringify({ 从点击到开始毫秒: Math.round(performance.now() - clicked), 其中: recorder.timing, 会议: S.settings.recordSystem ? '线上' : '线下', 录屏: S.settings.recordScreen ? (screenOn ? recorder.video : '没录上：' + (recorder.screenError || '')) : '关', 选择: mic, 降噪: denoise, 实际: recorder.info, 没录上: recorder.warnings, 实时文字: !!m.live, 可选麦克风: S.mics }));
  recorder.onStats = (name, st) => api.log('音量 ' + (name === 'mic' ? '麦克风' : '电脑声音') + ' ' + JSON.stringify(st));
  const micLabel = String(recorder.info.mic?.label || '').replace(/^[^-]{1,20} - /, '');
  const r = { recorder, id: m.id, tracks, micLabel, live: !!m.live, liveReady: false, liveError: '', lines: [], partial: {}, sysFailed: recorder.warnings.includes('sys'), micFailed: recorder.warnings.includes('mic'), screen: screenOn ? recorder.video : null, screenFailed: S.settings.recordScreen && !screenOn ? (recorder.screenError || '没有拿到屏幕画面') : '', hist: [], cur: { mic: 0, sys: 0 }, title: '', attendees: '' };
  recorder.onLevel = (name, peak) => { r.cur[name] = Math.max(r.cur[name], peak); };
  recorder.onTrackEnded = (name) => { if (name === 'sys') toast('电脑声音的采集中断了，麦克风仍在录', 'err'); };
  recorder.onScreenEnded = () => { toast('录屏中断了（屏幕被断开或系统停止了共享），录音仍在继续', 'err'); api.log('录屏中断'); };
  r.timer = setInterval(() => {
    if (!recorder.paused) { r.hist.push({ mic: r.cur.mic, sys: r.cur.sys }); if (r.hist.length > 400) r.hist.shift(); }
    const lm = $('#lv-mic'); if (lm) lm.style.width = Math.round(Math.min(1, Math.pow(r.cur.mic, 0.5)) * 100) + '%';
    const ls = $('#lv-sys'); if (ls) ls.style.width = Math.round(Math.min(1, Math.pow(r.cur.sys, 0.5)) * 100) + '%';
    r.cur.mic = 0; r.cur.sys = 0;
    const t = $('#rec-timer'); if (t) t.textContent = fmtDur(recorder.seconds);
    // 开着实时文字，录了 15 秒一句都没出来：提醒看一下麦克风
    if (r.live && r.liveReady && !r.quiet && !r.lines.length && recorder.seconds > 15) { r.quiet = true; renderLive(); }
    drawWave();
  }, 125);
  S.rec = r; S.view = 'recording';
  await refresh();
}

function togglePause() {
  const r = S.rec; if (!r) return;
  const b = $('#rec-pause');
  if (r.recorder.paused) { r.recorder.resume(); b.innerHTML = ICON.pause + '<span>暂停</span>'; $('#rec-state-text').textContent = '正在录音'; $('.rec-state').classList.remove('paused'); }
  else { r.recorder.pause(); b.innerHTML = ICON.play + '<span>继续</span>'; $('#rec-state-text').textContent = '已暂停'; $('.rec-state').classList.add('paused'); }
}

async function stopRecording(discard) {
  const r = S.rec; if (!r) return;
  clearInterval(r.timer);
  const sb = $('#rec-stop'); if (sb) { sb.disabled = true; if (!discard) sb.lastElementChild.textContent = '正在收尾…'; }
  await r.recorder.stop();
  S.rec = null;
  let m = null;
  try { m = await call('rec:stop', { discard, title: r.title.trim(), attendees: r.attendees.trim() }); } catch {}
  if (m) { S.view = 'meeting'; S.id = m.id; S.tab = 'transcript'; await loadMeeting(m.id); }
  else { S.view = 'home'; if (!discard) toast('录音太短，没有保存'); }
  await refresh();
}

function showPermHelp(which) {
  modal(`
    <h2>需要麦克风权限</h2>
    <p class="muted">${IS_MAC ? '在“系统设置 → 隐私与安全性 → 麦克风”里打开本应用的开关，然后回来再点一次录音。' : '在“设置 → 隐私和安全性 → 麦克风”里允许桌面应用访问麦克风，然后回来再点一次录音。'}</p>
    <div class="modal-actions"><button class="btn" data-close>知道了</button><button class="btn primary" id="perm-go">打开系统设置</button></div>`);
  $('#perm-go').addEventListener('click', () => { call('perm:open', which); closeModal(); });
}

// ---------- 会议页 ----------
let meetingRead = 0;
async function loadMeeting(id) {
  const read = ++meetingRead;
  const cur = await call('meeting:get', id);
  if (S.id !== id || read !== meetingRead) return;
  S.cur = cur;
  if (!S.cur) { S.view = 'home'; S.id = null; }
}

function speakerList() {
  const segs = S.cur?.transcript?.segments || [];
  const order = [];
  for (const s of segs) if (!order.includes(s.speaker)) order.push(s.speaker);
  return order;
}
function speakerName(raw) { return S.cur.meta.speakerNames?.[raw] || raw; }

function renderMeeting() {
  const c = S.cur; const m = c.meta;
  const p = S.progress[m.id];
  const busy = BUSY.includes(m.status);
  const segs = c.transcript?.segments || [];
  const keep = { title: document.activeElement?.id === 'm-title', att: document.activeElement?.id === 'm-att' };
  const scroll = $('.m-body')?.scrollTop || 0;
  $('#main').innerHTML = `
  <div class="meeting">
    <div class="m-head">
      <div class="drag-strip"></div>
      <div class="m-head-row">
        <input id="m-title" class="m-title" value="${esc(m.title || '')}" placeholder="未命名会议" spellcheck="false">
        <div class="m-actions">
          <button class="btn sm" data-act="copy" title="复制当前页内容">${ICON.copy}<span>复制</span></button>
          <button class="btn sm" data-act="export" title="导出文件">${ICON.out}<span>导出</span></button>
          <button class="btn sm" data-act="resum" ${busy || !segs.length ? 'disabled' : ''} title="重新生成纪要">${ICON.redo}<span>重写纪要</span></button>
          <button class="btn sm icon" data-act="more" title="更多">${ICON.more}</button>
        </div>
      </div>
      <div class="m-meta">
        <span>${fmtDate(m.createdAt)}</span><span class="sep">·</span><span>时长 ${fmtDur(m.duration)}</span>
        ${m.minutesBy ? `<span class="sep">·</span><span>纪要由 ${esc(m.minutesBy)} 生成</span>` : ''}
      </div>
      <input id="m-att" class="m-att" value="${esc(m.attendees || '')}" placeholder="参会人（可选，写上后重写纪要会更准）" spellcheck="false">
      <div class="tabs">
        <button class="${S.tab === 'minutes' ? 'on' : ''}" data-tab="minutes">纪要</button>
        <button class="${S.tab === 'transcript' ? 'on' : ''}" data-tab="transcript">文字稿${segs.length ? `<i>${segs.length}</i>` : ''}</button>
        ${m.screen ? `<button class="${S.tab === 'pages' ? 'on' : ''}" data-tab="pages">画面${c.pages.length ? `<i>${c.pages.length}</i>` : ''}</button>` : ''}
      </div>
    </div>
    <div class="m-body">
      ${busy ? `<div class="progress-card" id="pcard">
          <div class="pc-top"><span class="spinner"></span><b id="pc-stage">${m.status === 'summarizing' ? '正在写纪要' : m.status === 'queued' ? '排队中' : m.status === 'screening' ? '正在整理画面' : '正在转文字'}</b><span id="pc-text">${esc(p?.text || '')}</span></div>
          <div class="pc-bar"><i id="pc-fill" class="${!p || p.ratio < 0 ? 'indet' : ''}" style="width:${p && p.ratio >= 0 ? Math.round(p.ratio * 100) : 100}%"></i></div>
        </div>` : ''}
      ${m.status === 'error' ? `<div class="notice err"><b>处理失败</b><pre>${esc(m.error || '')}</pre><div><button class="btn sm" data-act="${segs.length ? 'resum-now' : 'retrans'}">重试</button></div></div>` : ''}
      ${m.status === 'done' && m.error ? `<div class="notice warn">${esc(m.error)}</div>` : ''}
      <div id="tab-body">${S.tab === 'minutes' ? minutesHtml() : S.tab === 'pages' && m.screen ? pagesHtml() : transcriptHtml()}</div>
    </div>
    ${c.audio ? `<div class="player" id="player">
      <button class="p-btn" id="p-play">${ICON.play}</button>
      <span class="p-time" id="p-cur">00:00</span>
      <input type="range" id="p-seek" min="0" max="${Math.max(1, Math.round(m.duration))}" step="0.1" value="0">
      <span class="p-time" id="p-total">${fmtDur(m.duration)}</span>
      <button class="p-speed" id="p-speed">1×</button>
    </div>` : ''}
  </div>`;
  $('.m-body').scrollTop = scroll;
  if (S.editing && $('#min-edit')) $('#min-edit').oninput = (e) => { S.editing.draft = e.target.value; };
  if (keep.title) $('#m-title').focus();
  if (keep.att) $('#m-att').focus();
  $('#m-title').addEventListener('change', (e) => patchMeta({ title: e.target.value.trim() }));
  $('#m-att').addEventListener('change', (e) => patchMeta({ attendees: e.target.value.trim() }));
  for (const el of [$('#m-title'), $('#m-att')]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  setupPlayer();
  setupVideo();
}

async function patchMeta(patch) {
  S.cur.meta = await call('meeting:patch', S.id, patch);
  const m = S.meetings.find((x) => x.id === S.id); if (m) Object.assign(m, S.cur.meta);
  renderSide();
}

function minutesHtml() {
  const c = S.cur; const m = c.meta;
  if (S.editing) {
    return `<div class="paper editing"><textarea id="min-edit" spellcheck="false">${esc(S.editing.draft)}</textarea>
      <div class="edit-actions"><button class="btn sm" data-act="edit-cancel">取消</button><button class="btn sm primary" data-act="edit-save">保存</button></div></div>`;
  }
  if (!c.minutes) {
    if (BUSY.includes(m.status)) return '<div class="empty">纪要写好后会出现在这里。可以先去“文字稿”看看。</div>';
    const has = (c.transcript?.segments || []).length;
    return `<div class="empty">${has ? '还没有生成纪要。<br><button class="btn primary" data-act="resum-now" style="margin-top:14px">生成纪要</button>' : '这段录音里没有识别到人声。'}</div>`;
  }
  return `<article class="paper prose">
    <button class="edit-fab" data-act="edit" title="编辑纪要">${ICON.edit}</button>
    ${md.render(c.minutes)}
  </article>`;
}

const PALETTE = 8;
// 文字稿正文：每一小句是一个可点的片段，点一下跳到这句话的录音
function textHtml(seg) {
  if (!Array.isArray(seg.parts) || !seg.parts.length) return esc(seg.text);
  let pos = 0; let out = '';
  for (const [t, n] of seg.parts) { out += `<span class="cl" data-t="${t}">${esc(seg.text.slice(pos, pos + n))}</span>`; pos += n; }
  return out + esc(seg.text.slice(pos));
}
function chipHtml(sp, order) {
  const auto = S.cur.meta.speakerAuto?.[sp];
  return `<button class="chip c${order.indexOf(sp) % PALETTE} ${auto ? 'auto' : ''}" data-speaker="${esc(sp)}" ${auto ? `title="按声音自动认出（相似度 ${auto.score}）"` : ''}>${esc(speakerName(sp))}</button>`;
}
function transcriptHtml() {
  const segs = S.cur.transcript?.segments || [];
  if (!segs.length) {
    const busy = ['queued', 'transcribing'].includes(S.cur.meta.status);
    return `<div class="empty">${busy ? '正在转文字，完成后显示在这里。' : '没有文字稿。'}</div>`;
  }
  const order = speakerList();
  const legend = order.length > 1 || S.cur.meta.speakerNames?.[order[0]]
    ? `<div class="legend"><span class="legend-tip">点名字改成真实姓名，改过的人以后会自动认出：</span>${order.map((sp) => chipHtml(sp, order)).join('')}${Object.keys(S.cur.meta.speakerAuto || {}).length ? '<span class="legend-auto">带 ✓ 的是按声音自动认出的，认错了点一下改</span>' : ''}</div>`
    : '';
  const pages = S.cur.pages || [];
  return legend + `<div class="paper segs">${segs.map((s, i) => `${marksAt(pages, segs, i)}
    <div class="seg-row" data-i="${i}" data-start="${s.start}" data-end="${s.end}">
      <button class="seg-time" data-seek="${s.start}">${fmtDur(s.start)}</button>
      <div class="seg-main">
        ${chipHtml(s.speaker, order)}
        <p>${textHtml(s)}</p>
      </div>
    </div>`).join('')}${marksAt(pages, segs, segs.length)}</div>`;
}
// 第 i 段话前面该放哪几页的标记：这一页出现时，前一段话已经说完（或说了一大半）
function marksAt(pages, segs, i) {
  const after = i === 0 ? -Infinity : (segs[i - 1].start + segs[i - 1].end) / 2;
  const before = i >= segs.length ? Infinity : (segs[i].start + segs[i].end) / 2;
  return pages.filter((p) => p.t > after && p.t <= before).map((p) => `<button class="page-mark" data-page="${p.n}" title="看这一页画面"><img src="${p.thumb}" alt="" loading="lazy"><span><b>画面第 ${p.n} 页</b><i>${fmtDur(p.t)} 出现${p.same !== undefined ? ' · 翻回第 ' + (p.same + 1) + ' 页' : ''}</i></span></button>`).join('');
}

// ---------- 画面：录屏里抽出的每一页 ----------
function pagesHtml() {
  const c = S.cur; const m = c.meta; const pages = c.pages || [];
  const waiting = ['queued', 'transcribing', 'screening'].includes(m.status) && !m.screen?.done;
  const video = c.video ? `<div class="video-card"><video id="m-video" src="${c.video}" muted playsinline preload="metadata"></video><div class="video-tip">画面跟着下面的播放条走；点一页可以跳到它出现的时候</div></div>`
    : c.videoMissing ? `<div class="notice warn">原来的视频文件找不到了（可能被移走或删除了），截图和文字都还在。<br><span class="mono">${esc(m.screen.ref || '')}</span></div>` : '';
  if (!pages.length) {
    if (waiting) return video + '<div class="empty">正在整理画面，每一页的截图和文字稍后出现在这里。</div>';
    if (m.screenError) return video + `<div class="notice err"><b>画面没有整理成功</b><pre>${esc(m.screenError)}</pre><div><button class="btn sm" data-act="rescreen">重试</button></div></div>`;
    return video + '<div class="empty">这段录屏里没有找到可以单独成页的画面。</div>';
  }
  const tip = !c.pagesOcr ? `<div class="notice warn">文字识别的模型还没有下载，这里只有截图。在项目目录运行 <code>npm run models</code> 后，点右上角“更多 → 重新整理画面”。</div>` : '';
  return video + tip + `<div class="pages">${pages.map((p) => `
    <div class="page-card" data-page-row="${p.n}" data-t="${p.t}">
      <button class="page-shot" data-page="${p.n}" title="点开看大图"><img src="${p.thumb}" alt="第 ${p.n} 页" loading="lazy"></button>
      <div class="page-main">
        <div class="page-head"><b>第 ${p.n} 页</b><button class="seg-time" data-seek="${p.t}" title="从这里开始播放">${fmtDur(p.t)}</button>${p.same !== undefined ? `<span class="page-same">翻回第 ${p.same + 1} 页</span>` : ''}</div>
        ${p.same !== undefined ? '' : p.text ? `<pre class="page-text">${esc(p.text)}</pre>` : `<div class="page-none">${c.pagesOcr ? '这一页没有认出文字，可能是图片或图表' : ''}</div>`}
      </div>
    </div>`).join('')}</div>`;
}
// 点开一页看大图，旁边是认出的字
function openPage(n) {
  const pages = S.cur?.pages || []; const p = pages.find((x) => x.n === n);
  if (!p) return;
  const src = p.same !== undefined ? pages[p.same] : p;
  modal(`
    <div class="pv-head"><h2>第 ${p.n} 页<span>${fmtDur(p.t)} 出现${p.same !== undefined ? ' · 翻回第 ' + (p.same + 1) + ' 页' : ''}</span></h2>
      <div class="pv-nav"><button class="btn sm" id="pv-prev" ${n <= 1 ? 'disabled' : ''}>上一页</button><button class="btn sm" id="pv-next" ${n >= pages.length ? 'disabled' : ''}>下一页</button><button class="btn sm" id="pv-play">从这里播放</button><button class="btn sm" data-close>关闭</button></div></div>
    <div class="pv-body"><div class="pv-img"><img src="${p.img}" alt=""></div>${src?.text ? `<pre class="pv-text">${esc(src.text)}</pre>` : ''}</div>`, 'page-view');
  $('#pv-prev').addEventListener('click', () => openPage(n - 1));
  $('#pv-next').addEventListener('click', () => openPage(n + 1));
  $('#pv-play').addEventListener('click', () => { closeModal(); seekTo(p.t + 0.2); });
}
// 视频没有自己的播放条：跟着下面的录音走
function setupVideo() {
  const v = $('#m-video');
  if (!v) return;
  v.addEventListener('click', () => $('#p-play')?.click());
  v.addEventListener('loadedmetadata', () => syncVideo(true));
  syncVideo(true);
}
function syncVideo(force) {
  const v = $('#m-video');
  if (!v || !audio) return;
  if (v.playbackRate !== audio.playbackRate) v.playbackRate = audio.playbackRate;
  if (force || Math.abs(v.currentTime - audio.currentTime) > 0.35) { try { v.currentTime = audio.currentTime; } catch {} }
  if (audio.paused !== v.paused) { if (audio.paused) v.pause(); else v.play().catch(() => {}); }
}
let lastPage = -1;
function highlightPage(t) {
  if (S.tab !== 'pages') return;
  const rows = $$('.page-card');
  let k = -1;
  for (let i = 0; i < rows.length; i++) { if (Number(rows[i].dataset.t) <= t + 0.05) k = i; else break; }
  if (k === lastPage) return;
  rows.forEach((r, i) => r.classList.toggle('now', i === k));
  lastPage = k;
}

// ---------- 播放器 ----------
let audio = null; let audioFor = null; let audioCtx = null;
function setupPlayer() {
  const c = S.cur;
  if (!c?.audio) { if (audio) { audio.pause(); audio = null; audioFor = null; } return; }
  if (audioFor !== c.audio) {
    if (audio) audio.pause();
    audio = new Audio(c.audio);
    audio.preload = 'metadata';
    audioFor = c.audio;
    if (c.stereo) {
      // 两路录音存成左右声道：播放时混成单声道，两只耳朵都能听到双方
      try {
        audioCtx = audioCtx || new AudioContext();
        const src = audioCtx.createMediaElementSource(audio);
        const mono = audioCtx.createGain();
        mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
        mono.gain.value = 1.6;
        src.connect(mono); mono.connect(audioCtx.destination);
      } catch {}
    }
  }
  const play = $('#p-play'); const seek = $('#p-seek'); const cur = $('#p-cur'); const speed = $('#p-speed');
  const sync = () => {
    play.innerHTML = audio.paused ? ICON.play : ICON.pause;
    if (!seek.matches(':active')) seek.value = audio.currentTime;
    cur.textContent = fmtDur(audio.currentTime);
    const pct = (audio.currentTime / Math.max(1, Number(seek.max))) * 100;
    seek.style.setProperty('--p', pct + '%');
    highlight(audio.currentTime);
    highlightPage(audio.currentTime);
    syncVideo();
  };
  audio.ontimeupdate = sync; audio.onplay = sync; audio.onpause = sync; audio.onended = sync;
  audio.onloadedmetadata = () => { if (isFinite(audio.duration)) { seek.max = audio.duration; $('#p-total').textContent = fmtDur(audio.duration); } };
  play.onclick = () => { if (audioCtx?.state === 'suspended') audioCtx.resume(); if (audio.paused) audio.play(); else audio.pause(); };
  seek.oninput = () => { audio.currentTime = Number(seek.value); sync(); syncVideo(true); };
  const speeds = [1, 1.25, 1.5, 2];
  speed.textContent = audio.playbackRate + '×';
  speed.onclick = () => { audio.playbackRate = speeds[(speeds.indexOf(audio.playbackRate) + 1) % speeds.length]; speed.textContent = audio.playbackRate + '×'; syncVideo(); };
  sync();
}
let lastHi = -1; let lastCl = null;
function highlight(t) {
  if (S.tab !== 'transcript' || !audio) return;
  const rows = $$('.seg-row');
  let k = -1;
  for (let i = 0; i < rows.length; i++) { if (Number(rows[i].dataset.start) <= t + 0.05) k = i; else break; }
  if (k !== lastHi) {
    rows.forEach((r, i) => r.classList.toggle('now', i === k));
    lastHi = k;
    if (k >= 0 && !audio.paused) rows[k].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  let cur = null;
  if (k >= 0) for (const c of $$('.cl', rows[k])) { if (Number(c.dataset.t) <= t + 0.05) cur = c; else break; }
  if (cur !== lastCl) { if (lastCl) lastCl.classList.remove('now'); if (cur) cur.classList.add('now'); lastCl = cur; }
}
function seekTo(t) {
  if (!audio) return;
  if (audioCtx?.state === 'suspended') audioCtx.resume();
  audio.currentTime = Math.max(0, t - 0.2);
  audio.play();
  syncVideo(true);
}

// ---------- 弹层 ----------
function modal(html, cls = '') {
  $('#modal-root').innerHTML = `<div class="veil"><div class="modal ${cls}">${html}</div></div>`;
  $('.veil').addEventListener('mousedown', (e) => { if (e.target.classList.contains('veil')) closeModal(); });
  $$('[data-close]', $('#modal-root')).forEach((b) => b.addEventListener('click', closeModal));
}
function closeModal() { if (formalFlush) formalFlush(); $('#modal-root').innerHTML = ''; }

// 详细纪要和红头草稿都在原位置逐项确认；候选仅在用户请求后计算。
function openDoubtReview(id, field, source, markerStart, save) {
  if (S.id !== id || S.view !== 'meeting') return;
  const d = minuteDoubts.listDoubts(source, field === 'minutes').find((item) => item.markerStart === markerStart);
  if (!d) return toast('这处存疑已变化，请重新点选。', 'err');
  const dialog = document.createElement('dialog');
  dialog.id = 'doubt-review';
  dialog.dataset.meeting = id;
  dialog.setAttribute('aria-labelledby', 'doubt-title');
  const lineStart = source.lastIndexOf('\n', d.markerStart - 1) + 1;
  const nextLine = source.indexOf('\n', d.markerEnd);
  const lineEnd = nextLine < 0 ? source.length : nextLine;
  const left = Math.max(lineStart, d.markerStart - 100);
  const right = Math.min(lineEnd, d.markerEnd + 80);
  dialog.innerHTML = `<h2 id="doubt-title">核对存疑内容</h2>
    <div class="review-scroll">
      <div class="review-context">${left > lineStart ? '…' : ''}${esc(source.slice(left, d.markerStart))}<mark>${esc(source.slice(d.markerStart, d.markerEnd))}</mark>${esc(source.slice(d.markerEnd, right))}${right < lineEnd ? '…' : ''}</div>
      <label class="review-label" for="doubt-value">确认后的文字</label>
      <textarea class="field area" rows="2" id="doubt-value" spellcheck="false">${esc(d.text)}</textarea>
      <div class="review-ai"><button type="button" class="btn sm" id="doubt-ask">查看 AI 候选</button><span id="doubt-status" class="muted small" role="status"></span></div>
      <div id="doubt-choices"></div>
      <div class="review-error" id="doubt-error" role="alert"></div>
    </div>
    <div class="modal-actions"><button class="btn" id="doubt-cancel">暂不处理</button><button class="btn primary" id="doubt-save">确认并移除标记</button></div>`;
  $('#modal-root').append(dialog);
  const input = $('#doubt-value', dialog);
  const ask = $('#doubt-ask', dialog), status = $('#doubt-status', dialog), choices = $('#doubt-choices', dialog);
  const submit = $('#doubt-save', dialog), cancel = $('#doubt-cancel', dialog), error = $('#doubt-error', dialog);
  const alive = () => dialog.open && dialog.isConnected && S.view === 'meeting' && S.id === id;
  const update = () => {
    submit.textContent = d.text && !input.value.trim() ? '删除这处文字和标记' : '确认并移除标记';
    submit.disabled = field === 'minutes' && d.table && /[\r\n]/.test(input.value);
    for (const el of choices.querySelectorAll('button')) el.setAttribute('aria-pressed', 'false');
    error.textContent = submit.disabled ? '表格单元格内请填写一行文字。' : '';
  };
  let saving = false;
  let candidates = [];
  input.addEventListener('input', update);
  ask.onclick = async () => {
    ask.disabled = true; error.textContent = ''; status.textContent = '正在核对会议材料…';
    try {
      const result = await api.call('meeting:doubtCandidates', id, { field, source, markerStart });
      if (!alive()) return;
      candidates = result.candidates;
      status.textContent = candidates.length ? `候选由 ${result.by || 'AI'} 提供` : '现有材料没有可支持的候选。';
      choices.innerHTML = candidates.map((c, i) => `<button type="button" class="review-choice" data-choice="${i}" aria-pressed="false">
        <span class="choice-title"><strong>${esc(c.text)}</strong><span class="choice-score">${Number.isFinite(c.probability) ? `AI 估计 ${esc(c.probability)}%` : '未给出概率'}</span></span>
        ${c.reason ? `<span>${esc(c.reason)}</span>` : ''}
        ${c.evidence ? `<span class="choice-evidence">${esc(c.source || '材料')} · ${esc(c.evidence)}</span>` : ''}</button>`).join('');
    } catch (e) {
      if (alive()) { status.textContent = ''; error.textContent = e.message; ask.disabled = false; }
    }
  };
  choices.onclick = (e) => {
    const choice = e.target.closest('[data-choice]');
    if (!choice || saving) return;
    input.value = candidates[Number(choice.dataset.choice)].text;
    update(); choice.setAttribute('aria-pressed', 'true');
  };
  submit.onclick = async () => {
    if (saving || !alive() || submit.disabled) return;
    saving = true; submit.disabled = cancel.disabled = input.disabled = true; error.textContent = '';
    try {
      await save(input.value.trim());
      if (alive()) { dialog.close(); toast('已确认并保存'); }
    } catch (e) {
      if (alive()) { error.textContent = e.message; submit.disabled = cancel.disabled = input.disabled = false; }
    } finally { saving = false; }
  };
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', (e) => { if (saving) e.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  update(); dialog.showModal(); input.focus();
}

function popover(anchor, items) {
  closePopover();
  const r = anchor.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'popover';
  el.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : `<button data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''}><b>${esc(it.label)}</b>${it.sub ? `<span>${esc(it.sub)}</span>` : ''}</button>`).join('');
  document.body.appendChild(el);
  const w = el.offsetWidth; const h = el.offsetHeight;
  // 靠左的按钮（如文字稿里的人名）菜单向右展开，靠右的按钮（顶部工具栏）向左展开
  const x = r.left < window.innerWidth * 0.6 ? r.left : r.right - w;
  el.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, x)) + 'px';
  el.style.top = (r.bottom + 6 + h > window.innerHeight ? r.top - h - 6 : r.bottom + 6) + 'px';
  el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const it = items[Number(b.dataset.i)]; closePopover(); it.run(); });
  setTimeout(() => document.addEventListener('mousedown', onDocDown), 0);
}
function onDocDown(e) { if (!e.target.closest('.popover')) closePopover(); }
function closePopover() { $$('.popover').forEach((p) => p.remove()); document.removeEventListener('mousedown', onDocDown); }

// 问“这位是谁”。认识的人（声纹库里的）列出来可以直接点。返回名字；取消返回 null；清空返回 ''。
async function askName({ label, current, taken = [], ranked }) {
  let known = [];
  try { known = ranked ? await ranked() : await api.call('voices:list'); } catch {}
  // 候选按声纹相似度从高到低排；够像的标出相似度
  const picks = known.filter((v) => v.name !== current && !taken.includes(v.name));
  const pct = (v) => (v.score != null && v.score >= 0.3 ? ` <i>${Math.round(v.score * 100)}%</i>` : '');
  return new Promise((resolve) => {
    modal(`
      <h2>这位是谁？</h2>
      <p class="muted">给“${esc(label)}”起个名字。应用会记住这个人的声音，以后开会自动认出来。</p>
      <input id="sp-name" class="field" value="${esc(current || '')}" placeholder="姓名或角色，例如：张经理" spellcheck="false">
      ${picks.length ? `<div class="pick-row"><span>认识的人${picks.some((v) => v.score != null) ? '（按声音相似度排序）' : ''}：</span>${picks.map((v) => `<button class="chip pick ${v.score != null && v.score >= 0.5 ? 'likely' : ''}" data-pick="${esc(v.name)}">${esc(v.name)}${pct(v)}</button>`).join('')}</div>` : ''}
      <div class="modal-actions"><button class="btn" id="sp-cancel">取消</button><button class="btn primary" id="sp-ok">确定</button></div>`, 'narrow');
    const input = $('#sp-name'); input.focus(); input.select();
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeModal(); resolve(v); };
    $('#sp-ok').addEventListener('click', () => finish(input.value.trim()));
    $('#sp-cancel').addEventListener('click', () => finish(null));
    $$('[data-pick]').forEach((b) => b.addEventListener('click', () => finish(b.dataset.pick)));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value.trim()); });
    $('.veil').addEventListener('mousedown', (e) => { if (e.target.classList.contains('veil')) finish(null); });
  });
}

async function renameSpeaker(raw) {
  const names = { ...(S.cur.meta.speakerNames || {}) };
  const v = await askName({ label: raw, current: names[raw] || '', taken: Object.entries(names).filter(([k]) => k !== raw).map(([, n]) => n), ranked: () => api.call('voices:rank', S.id, raw) });
  if (v === null) return;
  if (v) names[raw] = v; else delete names[raw];
  await patchMeta({ speakerNames: names });
  render();
  const learned = S.cur.meta.learned || [];
  if (learned.length) toast(`已记住 ${learned.join('、')} 的声音，以后会自动认出` + (S.cur.minutes ? '。点“重写纪要”可以让纪要也用上新名字' : ''));
  else if (v && S.cur.minutes) toast('已改名。点“重写纪要”可以让纪要也用上新名字');
}

async function renameLive(track, label, shown) {
  const r = S.rec; if (!r) return;
  const taken = [...new Set(r.lines.filter((l) => l.known && !(l.track === track && l.label === label)).map((l) => l.speaker))];
  const cur = r.lines.find((l) => l.track === track && l.label === label && l.known)?.speaker || '';
  const v = await askName({ label: shown, current: cur, taken, ranked: () => api.call('live:rank', track, label) });
  if (!v) return;
  await call('live:name', track, label, v);
}

// 点某一段的说话人：可以给这个人改名，也可以只改这一段（分错人的时候用）
function segmentMenu(anchor, index, raw) {
  const seg = S.cur.transcript.segments[index];
  const others = speakerList().filter((x) => x !== raw);
  const edit = async (op) => { await call('meeting:segment', S.id, { index, ...op }); await loadMeeting(S.id); render(); };
  const items = [{ label: `给“${speakerName(raw)}”改名`, sub: '这个人的所有发言都会改，并记住他的声音', run: () => renameSpeaker(raw) }, '-'];
  for (const o of others) items.push({ label: `这一段其实是 ${speakerName(o)}`, run: () => edit({ type: 'assign', speaker: o }) });
  items.push({ label: '这一段是另一个新的人', run: () => edit({ type: 'assign', speaker: '__new__' }) });
  if (/[。！？!?；;].+/.test(seg.text)) items.push('-', { label: '把这一段按句拆开', sub: '一段里其实有两个人说话时，先拆开再分别改', run: () => edit({ type: 'split' }) });
  popover(anchor, items);
}

function resumMenu(anchor) {
  const avail = S.backends.filter((b) => b.available && b.kind === 'online');
  const items = [{ label: '按当前设置重写', sub: modeLabel().text + ' · ' + modeLabel().sub, run: () => resummarize() }];
  if (avail.length) items.push('-');
  for (const b of avail) items.push({ label: `只用 ${BACKEND_NAMES[b.id]}`, run: () => resummarize({ backends: [b.id] }) });
  if (avail.length > 1) items.push('-', { label: '多家各写一份再合稿', sub: '更准，但慢几倍', run: () => resummarize({ backends: onlineIds(), merge: true }) });
  popover(anchor, items);
}
function onlineIds() {
  const s = S.settings;
  const ids = s.onlineOrder.filter((id) => s.onlineEnabled[id] && S.backends.find((b) => b.id === id)?.available);
  return ids.length > 1 ? ids : S.backends.filter((b) => b.available && b.kind === 'online').map((b) => b.id);
}
async function resummarize(opts) {
  await call('meeting:resummarize', S.id, opts);
  S.tab = 'minutes'; S.editing = false;
  await refresh();
}

// ---------- 设置 ----------
const API_PRESETS = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', hint: 'deepseek-chat' },
  { name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', hint: '在 Kimi 开放平台查看模型名' },
  { name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', hint: '在智谱开放平台查看模型名' },
  { name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', hint: '在百炼平台查看模型名' },
  { name: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', hint: '例如 qwen3:14b', local: true },
];

const TERM_KINDS = ['人名', '单位', '产品', '术语', '其他'];
const MAX_HOT = 8; // 最多几个重点词（和 src/engine/glossary.js 里的一致）
async function openSettings(scrollTo, pane) {
  S.backends = await call('backends');
  let perm = { mic: 'granted', screen: 'granted' };
  try { perm = await api.call('perm:status'); } catch {}
  let voices = [];
  try { voices = await api.call('voices:list'); } catch {}
  const s = S.settings;
  const row = (id) => {
    // 这里要读最新的设置：列表在调整顺序后会重画，用打开窗口时的旧设置会把刚改的勾选又画回去
    const s = S.settings;
    const b = S.backends.find((x) => x.id === id);
    const cfg = s.apis.find((x) => x.id === id);
    const st = b?.available ? (cfg ? cfg.model + (cfg.hasKey ? '' : ' · 没填密钥') : '可用') : cfg ? '没填完整' : id === 'zcode' ? '没装，或还没登录过' : '没有找到';
    return `<div class="be-row ${b?.available ? '' : 'off'}" data-id="${id}">
      <label class="check"><input type="checkbox" data-be="${id}" ${s.onlineEnabled[id] ? 'checked' : ''} ${b?.available ? '' : 'disabled'}><span></span></label>
      <b>${esc(BACKEND_NAMES[id])}</b>
      <span class="be-st">${esc(st)}</span>
      <span class="be-move">${cfg ? `<button class="wide" data-api-edit="${id}">编辑</button>` : ''}<button data-up="${id}" title="上移">↑</button><button data-down="${id}" title="下移">↓</button></span>
    </div>`;
  };
  const ol = S.backends.find((b) => b.id === 'ollama');
  const permText = { granted: '已允许', denied: '未允许', 'not-determined': '还没询问', restricted: '被限制', unknown: '未知' };
  const voiceRows = () => voices.length
    ? voices.map((v) => `<div class="be-row" data-voice="${v.id}"><b>${esc(v.name)}</b><span class="be-st">听过 ${v.count} 次</span><span class="be-move"><button class="wide" data-voice-rename="${v.id}">改名</button><button class="wide danger" data-voice-del="${v.id}">忘掉</button></span></div>`).join('')
    : '<p class="muted small">还没有记住任何人。开完一场会后，在文字稿里点说话人的名字改成真实姓名，这里就会多一个人。</p>';
  modal(`
    <div class="set-head">
      <h2>设置</h2>
      <div class="set-tabs" id="set-tabs">
        <button data-pane="general" class="${pane === 'terms' ? '' : 'on'}">常规</button>
        <button data-pane="terms" class="${pane === 'terms' ? 'on' : ''}">名词表<i id="terms-count">${(s.terms || []).length}</i></button>
      </div>
    </div>
    <div class="set-pane terms-pane ${pane === 'terms' ? '' : 'hide'}" data-pane="terms">
      <p class="muted small">人名、单位、产品名、行业术语的正确写法。写纪要时 AI 会把听成近音字的词改回来；知道它常被听成什么，填上会更准。一次加很多个时用顿号、逗号或换行分开。</p>
      <div class="terms-add">
        <textarea id="term-new" class="field" rows="1" spellcheck="false" placeholder="输入名词，按回车添加；可以一次贴很多个"></textarea>
        <select id="term-new-kind" class="field" title="这一批词的类别"><option value="">类别（可不选）</option>${TERM_KINDS.map((k) => `<option>${k}</option>`).join('')}</select>
        <button class="btn primary" id="term-add">添加</button>
      </div>
      <div class="terms-bar">
        <input id="term-find" class="field" spellcheck="false" placeholder="查找">
        <div class="terms-kinds" id="term-kinds"></div>
        <button class="btn sm" id="terms-import" title="从表格（CSV）、文本或 JSON 文件导入，并进现有的名词表">导入</button>
        <button class="btn sm" id="terms-export" title="导出成表格文件，Excel 和 WPS 可以打开">导出</button>
      </div>
      <div class="terms-head"><span></span><span>名词</span><span>类别</span><span>常被听成</span><span></span></div>
      <div class="terms-list set-scroll" id="terms-list"></div>
      <p class="muted small terms-foot">★ 是重点词：在“常规”里打开“识别时参考名词表”后，标了 ★ 的词（最多 ${MAX_HOT} 个）会直接告诉识别模型。其余的词只在写纪要时用。</p>
    </div>
    <div class="set-pane ${pane === 'terms' ? 'hide' : ''}" data-pane="general">
    <div class="set-scroll">
      <section>
        <h3>纪要怎么写</h3>
        <div class="seg two" id="set-mode">
          <button data-mode="online" class="${s.mode === 'online' ? 'on' : ''}"><span><b>在线模式</b><i>用我的 AI 订阅或 API，质量最好</i></span></button>
          <button data-mode="local" class="${s.mode === 'local' ? 'on' : ''}"><span><b>本地模式</b><i>内容完全不出这台电脑</i></span></button>
        </div>
        <div id="set-online" class="${s.mode === 'online' ? '' : 'hide'}">
          <p class="muted small">按从上到下的顺序尝试，前一个额度用完或出错时自动换下一个。文字稿会发送给对应的服务商；录音本身不会上传。</p>
          <div id="be-list">${s.onlineOrder.map(row).join('')}</div>
          <button class="btn sm" id="api-add">＋ 添加自己的 API</button>
          <label class="switch-row"><span><b>多家各写一份，再合成一份</b><i>勾选的几家同时写，再由第一家对照原文合稿。漏项更少，但慢几倍、多用额度。</i></span><input type="checkbox" id="set-merge" ${s.merge ? 'checked' : ''}><em></em></label>
        </div>
        <div id="set-local" class="${s.mode === 'local' ? '' : 'hide'}">
          ${ol?.available
    ? `<p class="muted small">使用这台电脑上的 Ollama。转文字和写纪要都在本机完成。</p>
               <label class="field-row"><span>模型</span><select id="set-local-model">${ol.models.map((n) => `<option ${n === s.localModel ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`
    : `<div class="notice warn">没有检测到 Ollama，或者里面还没有模型。<br>安装 Ollama 后下载一个中文好的模型（例如 qwen3:14b），再回到这里。<a data-url="https://ollama.com/download">打开 Ollama 下载页</a></div>`}
        </div>
        <label class="switch-row"><span><b>录完自动写纪要</b><i>关掉后只转文字，纪要要手动点。</i></span><input type="checkbox" id="set-auto" ${s.autoSummarize ? 'checked' : ''}><em></em></label>
      </section>
      <section>
        <h3>转文字</h3>
        <div class="seg two" id="set-asr">
          <button data-asr="accurate" class="${s.asrEngine !== 'fast' && S.accurateReady ? 'on' : ''}" ${S.accurateReady ? '' : 'disabled'}><span><b>高精度</b><i>${S.accurateReady ? '专业词、数字更准；一小时的会约 6 分钟' : '模型还没有下载'}</i></span></button>
          <button data-asr="fast" class="${s.asrEngine === 'fast' || !S.accurateReady ? 'on' : ''}"><span><b>快速</b><i>一小时的会约 1 分半，专业词容易听错</i></span></button>
        </div>
        <label class="switch-row"><span><b>识别时参考名词表（实验性）</b><i>高精度模式下，把名词表里标了 ★ 的词（最多 ${MAX_HOT} 个）告诉识别模型，这几个词会听得更准。词给多了会挤占模型的容量，整句整句地丢字，所以只给这几个；有时也会让同一句里的数字丢失。默认关闭。</i></span><input type="checkbox" id="set-hot" ${s.asrHotwords ? 'checked' : ''}><em></em></label>
      </section>
      <section>
        <h3>录音</h3>
        <label class="switch-row"><span><b>录音时实时显示文字</b><i>每说完一句出一行。会多占一些 CPU；关掉后只在结束时转写。</i></span><input type="checkbox" id="set-live" ${s.live ? 'checked' : ''}><em></em></label>
        <label class="switch-row"><span><b>实时文字去掉口语词</b><i>不显示“嗯、呃、啊”和“这个这个”这类重复，并按名词表里的“常被听成”把听错的词改回来。只影响录音时看到的字，结束后的文字稿仍是原话。</i></span><input type="checkbox" id="set-live-tidy" ${s.liveTidy !== false ? 'checked' : ''}><em></em></label>
        <label class="switch-row"><span><b>麦克风降噪</b><i>压低风扇、电流这类一直都在的底噪。笔记本自带的麦克风建议打开；要录清远处轻声说话的人时可以关掉试试。</i></span><input type="checkbox" id="set-denoise" ${(s.micDenoise ?? !IS_MAC) ? 'checked' : ''}><em></em></label>
        <label class="switch-row"><span><b>按声音自动认人</b><i>用下面“认识的人”给说话人自动标上名字。认错了随时可以改。</i></span><input type="checkbox" id="set-voice" ${s.autoVoice ? 'checked' : ''}><em></em></label>
      </section>
      <section id="sec-voices">
        <h3>认识的人</h3>
        <div id="voice-list">${voiceRows()}</div>
      </section>
      <section>
        <h3>名词表</h3>
        <div class="perm-row"><span>人名、单位、产品名、行业术语的正确写法，写纪要时用来纠正听错的词。<span id="terms-brief">现在有 ${(s.terms || []).length} 个。</span></span><button class="btn sm" id="set-goto-terms">打开名词表</button></div>
      </section>
      <section>
        <h3>纪要格式</h3>
        <p class="muted small">留空使用默认格式（摘要、议题要点、决议、待办表格、风险）。想换格式，把你的模板贴在这里。</p>
        <textarea id="set-template" rows="5" spellcheck="false" placeholder="留空 = 默认格式">${esc(s.template || '')}</textarea>
      </section>
      ${IS_MAC ? `<section>
        <h3>系统权限</h3>
        <div class="perm-row"><span>麦克风</span><b class="${perm.mic === 'granted' ? 'ok' : 'no'}">${permText[perm.mic] || perm.mic}</b><button class="btn sm" data-perm="mic">打开系统设置</button></div>
        <div class="perm-row"><span>系统录音（录线上会议里对方的声音）</span><button class="btn sm" data-perm="screen">打开系统设置</button></div>
      </section>` : ''}
      <section>
        <h3>数据</h3>
        <div class="perm-row"><span>录音、文字稿、纪要和声纹都只保存在这台电脑上。</span><button class="btn sm" id="set-open-data">打开数据文件夹</button></div>
      </section>
    </div>
    </div>
    <div class="modal-actions"><button class="btn primary" data-close>完成</button></div>`, 'settings');

  const root = $('#modal-root');
  if (typeof scrollTo === 'string') $(scrollTo, root)?.scrollIntoView();
  const save = async (patch) => { S.settings = await call('settings:save', patch); renderSide(); if (S.view === 'home') renderHome(); };
  $$('#set-mode button', root).forEach((b) => b.addEventListener('click', async () => {
    await save({ mode: b.dataset.mode });
    $$('#set-mode button', root).forEach((x) => x.classList.toggle('on', x === b));
    $('#set-online', root).classList.toggle('hide', b.dataset.mode !== 'online');
    $('#set-local', root).classList.toggle('hide', b.dataset.mode !== 'local');
  }));
  // 列表会整块重画，所以事件挂在外层容器上，重画后不用重新绑定
  const list = $('#be-list', root);
  const move = async (id, d) => {
    const before = [...S.settings.onlineOrder];
    const o = [...before]; const i = o.indexOf(id); const j = i + d;
    if (i < 0 || j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j], o[i]];
    // 先把界面换过来，再保存；保存失败就换回去
    list.innerHTML = o.map(row).join('');
    try { await save({ onlineOrder: o }); api.log('调整 AI 顺序：' + o.join(' → ')); }
    catch (e) { api.log('调整 AI 顺序没存上：' + e.message); list.innerHTML = before.map(row).join(''); }
  };
  list.addEventListener('change', (e) => {
    const c = e.target.closest('[data-be]');
    if (c) save({ onlineEnabled: { ...S.settings.onlineEnabled, [c.dataset.be]: c.checked } });
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.up) move(b.dataset.up, -1);
    else if (b.dataset.down) move(b.dataset.down, 1);
    else if (b.dataset.apiEdit) openApiForm(b.dataset.apiEdit);
  });
  $('#api-add', root).addEventListener('click', () => openApiForm(null));
  $$('#set-asr button', root).forEach((b) => b.addEventListener('click', async () => {
    if (b.disabled) return;
    await save({ asrEngine: b.dataset.asr });
    $$('#set-asr button', root).forEach((x) => x.classList.toggle('on', x === b));
  }));
  $('#set-hot', root).addEventListener('change', (e) => save({ asrHotwords: e.target.checked }));
  $('#set-merge', root).addEventListener('change', (e) => save({ merge: e.target.checked }));
  $('#set-auto', root).addEventListener('change', (e) => save({ autoSummarize: e.target.checked }));
  $('#set-live', root).addEventListener('change', (e) => save({ live: e.target.checked }));
  $('#set-live-tidy', root).addEventListener('change', (e) => save({ liveTidy: e.target.checked }));
  $('#set-voice', root).addEventListener('change', (e) => save({ autoVoice: e.target.checked }));
  $('#set-denoise', root).addEventListener('change', (e) => save({ micDenoise: e.target.checked }));
  // 页签
  const showPane = (name) => {
    $$('#set-tabs button', root).forEach((b) => b.classList.toggle('on', b.dataset.pane === name));
    $$('.set-pane', root).forEach((p) => p.classList.toggle('hide', p.dataset.pane !== name));
    if (name === 'terms') $('#term-new', root).focus();
  };
  $$('#set-tabs button', root).forEach((b) => b.addEventListener('click', () => showPane(b.dataset.pane)));
  $('#set-goto-terms', root).addEventListener('click', () => showPane('terms'));

  // ---------- 名词表 ----------
  let terms = (S.settings.terms || []).map((e) => ({ ...e }));
  let kindFilter = null; // null 全部；'' 没分类的
  const tl = $('#terms-list', root);
  const drawTerms = () => {
    const q = $('#term-find', root).value.trim().toLowerCase();
    const count = (k) => terms.filter((e) => (e.k || '') === k).length;
    $('#term-kinds', root).innerHTML = [[null, '全部', terms.length], ...TERM_KINDS.map((k) => [k, k, count(k)]), ['', '没分类', count('')]]
      .filter(([k, , n]) => k === null || n > 0)
      .map(([k, label, n]) => `<button class="${kindFilter === k ? 'on' : ''}" data-kind="${k === null ? '*' : esc(k)}">${label}<i>${n}</i></button>`).join('');
    $('#terms-count', root).textContent = terms.length;
    const brief = $('#terms-brief', root); if (brief) brief.textContent = `现在有 ${terms.length} 个。`;
    const rows = terms.map((e, i) => ({ e, i })).filter(({ e }) => (kindFilter === null || (e.k || '') === kindFilter) && (!q || e.t.toLowerCase().includes(q) || (e.a || '').toLowerCase().includes(q)));
    if (!terms.length) { tl.innerHTML = '<div class="terms-empty">还没有名词。<br>在上面输入，或者点“导入”从文件里读一批。<br><span>例如：王总、结算中心、蓝鲸平台。也可以写成“基站：鸡蛋、机上”，冒号后面是它常被听成的样子。</span></div>'; return; }
    if (!rows.length) { tl.innerHTML = '<div class="terms-empty">没有找到符合的名词。</div>'; return; }
    tl.innerHTML = rows.map(({ e, i }) => `<div class="term-row" data-i="${i}">
      <button class="term-hot ${e.hot ? 'on' : ''}" data-term-hot title="${e.hot ? '重点词（再点一下取消）' : '设为重点词：识别时直接告诉模型'}">★</button>
      <input class="term-name" data-term-f="t" value="${esc(e.t)}" spellcheck="false" maxlength="30">
      <select data-term-f="k"><option value="">—</option>${TERM_KINDS.map((k) => `<option ${e.k === k ? 'selected' : ''}>${k}</option>`).join('')}</select>
      <input class="term-alias" data-term-f="a" value="${esc(e.a || '')}" spellcheck="false" placeholder="比如听成了什么，用顿号分开">
      <button class="term-x" data-term-x title="把这个词从名词表里去掉">×</button>
    </div>`).join('');
  };
  const saveTerms = async () => { await save({ terms }); terms = (S.settings.terms || []).map((e) => ({ ...e })); drawTerms(); };
  const took = (r, verb) => {
    S.settings = r.settings; terms = r.settings.terms.map((e) => ({ ...e })); drawTerms();
    toast(r.added || r.updated ? `${verb}：新增 ${r.added} 个${r.updated ? '，补充了 ' + r.updated + ' 个已有的' : ''}，现在共 ${r.total} 个` : (r.read ? '这些词名词表里都已经有了' : '文件里没有读到名词'));
  };
  const addTerms = async () => {
    const input = $('#term-new', root); const text = input.value.trim();
    if (!text) { input.focus(); return; }
    try { took(await call('glossary:add', text, $('#term-new-kind', root).value), '已添加'); } catch { return; }
    input.value = ''; fitNew(); input.focus(); tl.scrollTop = tl.scrollHeight;
  };
  // 贴进来好几行时把输入框撑高一点（最多 5 行），看得见贴了什么
  const fitNew = () => { const el = $('#term-new', root); el.rows = Math.max(1, Math.min(5, el.value.split('\n').length)); };
  $('#term-add', root).addEventListener('click', addTerms);
  $('#term-new', root).addEventListener('input', fitNew);
  // 回车添加；要自己换行就按 Shift + 回车
  $('#term-new', root).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); addTerms(); } });
  $('#term-find', root).addEventListener('input', drawTerms);
  $('#term-kinds', root).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; kindFilter = b.dataset.kind === '*' ? null : b.dataset.kind; drawTerms(); });
  tl.addEventListener('change', (e) => {
    const row = e.target.closest('.term-row'); const f = e.target.dataset.termF;
    if (!row || !f) return;
    const item = terms[Number(row.dataset.i)]; const v = e.target.value.trim();
    if (f === 't') {
      if (!v) { e.target.value = item.t; return; } // 名词不能改成空的，要去掉请点右边的 ×
      if (terms.some((x) => x !== item && x.t === v)) { toast(`“${v}”已经在名词表里了`, 'err'); e.target.value = item.t; return; }
    }
    item[f] = v; saveTerms();
  });
  tl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); });
  tl.addEventListener('click', (e) => {
    const row = e.target.closest('.term-row'); if (!row) return;
    const i = Number(row.dataset.i);
    if (e.target.closest('[data-term-x]')) { terms.splice(i, 1); saveTerms(); return; }
    if (e.target.closest('[data-term-hot]')) {
      if (!terms[i].hot && terms.filter((x) => x.hot).length >= MAX_HOT) { toast(`重点词最多 ${MAX_HOT} 个：给识别模型的词多了，反而会整句丢字`, 'err'); return; }
      terms[i].hot = !terms[i].hot; saveTerms();
    }
  });
  $('#terms-import', root).addEventListener('click', async () => { let r; try { r = await call('glossary:import'); } catch { return; } if (r) took(r, '已导入'); });
  $('#terms-export', root).addEventListener('click', async () => { let f; try { f = await call('glossary:export'); } catch { return; } if (f) toast('名词表已导出'); });
  drawTerms();
  $('#set-template', root).addEventListener('change', (e) => save({ template: e.target.value.trim() }));
  const lm = $('#set-local-model', root);
  if (lm) { lm.addEventListener('change', () => save({ localModel: lm.value })); if (!s.localModel && lm.value) save({ localModel: lm.value }); }
  $$('[data-perm]', root).forEach((b) => b.addEventListener('click', () => call('perm:open', b.dataset.perm)));
  $$('[data-url]', root).forEach((a) => a.addEventListener('click', () => call('open:url', a.dataset.url)));
  $('#set-open-data', root).addEventListener('click', () => call('open:data'));
  const bindVoices = () => {
    $$('[data-voice-del]', root).forEach((b) => b.addEventListener('click', async () => {
      const v = voices.find((x) => x.id === b.dataset.voiceDel);
      if (!confirm(`忘掉“${v.name}”的声音？以后不会再自动认出这个人，已有的会议记录不受影响。`)) return;
      await call('voices:delete', v.id);
      voices = await call('voices:list'); $('#voice-list', root).innerHTML = voiceRows(); bindVoices();
    }));
    $$('[data-voice-rename]', root).forEach((b) => b.addEventListener('click', async () => {
      const v = voices.find((x) => x.id === b.dataset.voiceRename);
      const name = prompt('改成什么名字？', v.name);
      if (!name || !name.trim() || name.trim() === v.name) return;
      try { await call('voices:rename', v.id, name.trim()); } catch { return; }
      voices = await call('voices:list'); $('#voice-list', root).innerHTML = voiceRows(); bindVoices();
    }));
  };
  bindVoices();
}

// 添加或编辑一个自己的 API
function openApiForm(id) {
  const cfg = S.settings.apis.find((a) => a.id === id) || { name: '', baseUrl: '', model: '', hasKey: false };
  modal(`
    <h2>${id ? '编辑 API' : '添加自己的 API'}</h2>
    <p class="muted small">支持 OpenAI 兼容格式的接口，国内主流服务商都是这种格式。密钥加密保存在这台电脑上。</p>
    <div class="pick-row"><span>常用：</span>${API_PRESETS.map((p, i) => `<button class="chip pick" data-preset="${i}">${p.name}</button>`).join('')}</div>
    <label class="form-row"><span>名称</span><input class="field" id="af-name" value="${esc(cfg.name)}" placeholder="显示在列表里的名字" spellcheck="false"></label>
    <label class="form-row"><span>接口地址</span><input class="field" id="af-url" value="${esc(cfg.baseUrl)}" placeholder="https://…/v1" spellcheck="false"></label>
    <label class="form-row"><span>模型名</span><input class="field" id="af-model" value="${esc(cfg.model)}" placeholder="服务商文档里的模型名" spellcheck="false"></label>
    <label class="form-row"><span>密钥</span><input class="field" id="af-key" type="password" placeholder="${cfg.hasKey ? '已保存，留空表示不修改' : 'API Key（本机服务可以不填）'}" autocomplete="off" spellcheck="false"></label>
    <div class="api-result" id="af-result"></div>
    <div class="modal-actions">
      ${id ? '<button class="btn danger-text" id="af-del">删除</button>' : ''}
      <span style="flex:1"></span>
      <button class="btn" id="af-cancel">返回</button>
      <button class="btn" id="af-test">保存并测试</button>
      <button class="btn primary" id="af-save">保存</button>
    </div>`, 'narrow wide-form');
  const g = (x) => $('#' + x).value.trim();
  let curId = id;
  const doSave = async () => {
    const before = new Set(S.settings.apis.map((a) => a.id));
    S.settings = await call('api:save', { id: curId, name: g('af-name'), baseUrl: g('af-url'), model: g('af-model'), key: g('af-key') || undefined });
    if (!curId) curId = S.settings.apis.find((a) => !before.has(a.id))?.id;
    $('#af-key').value = ''; $('#af-key').placeholder = S.settings.apis.find((a) => a.id === curId)?.hasKey ? '已保存，留空表示不修改' : 'API Key（本机服务可以不填）';
    renderSide();
  };
  $$('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    const p = API_PRESETS[Number(b.dataset.preset)];
    $('#af-url').value = p.baseUrl; if (!g('af-name')) $('#af-name').value = p.name; $('#af-model').placeholder = p.hint;
  }));
  $('#af-cancel').addEventListener('click', () => openSettings());
  $('#af-save').addEventListener('click', async () => { try { await doSave(); } catch { return; } openSettings(); });
  $('#af-test').addEventListener('click', async () => {
    const out = $('#af-result'); out.className = 'api-result'; out.textContent = '正在测试…';
    try {
      await doSave();
      const r = await api.call('api:test', curId);
      out.className = 'api-result ok'; out.textContent = `连接正常（${(r.ms / 1000).toFixed(1)} 秒），模型回复：${r.reply}`;
    } catch (e) { out.className = 'api-result bad'; out.textContent = '没有成功：' + e.message; }
  });
  const del = $('#af-del');
  if (del) del.addEventListener('click', async () => { if (!confirm('删除这个 API 配置？')) return; S.settings = await call('api:delete', id); openSettings(); });
}

// ---------- 正式纪要（红头） ----------
// 左边填会议信息，右边按公文版式实时预览，导出成 Word。内容存在这场会议名下，不动原来的详细纪要。
let formalFlush = null; // 关闭窗口前把没存的内容存掉

function formalPaperHtml(L, drafting, fields) {
  // 排版会整理编号和 Markdown。议题、正文的段落与标记顺序与原字段相同。
  const markers = ['topic', 'body'].flatMap((field) => minuteDoubts.listDoubts(fields[field], false).map((d) => ({ field, ...d })));
  let marker = 0;
  const doubt = (s) => {
    let pos = 0;
    const parts = minuteDoubts.listDoubts(s, false).map((d) => {
      const target = markers[marker++];
      const before = esc(s.slice(pos, d.markerStart));
      const label = s.slice(d.markerStart, d.markerEnd);
      pos = d.markerEnd;
      return before + (target && !drafting ? md.doubtButton(target.markerStart, label, target.field) : `<mark>${esc(label)}</mark>`);
    });
    return parts.join('') + esc(s.slice(pos));
  };
  const rows = L.blocks.map((b) => {
    if (b.t === 'red') return `<div class="fp-red ${b.ph ? 'ph' : ''}" style="font-size:${b.size}pt"><span style="transform:scaleX(${b.scale / 100})">${esc(b.text)}</span></div>`;
    if (b.t === 'sub') return `<div class="fp-sub">${esc(b.text)}</div>`;
    if (b.t === 'gap') return `<div style="height:${b.h}pt"></div>`;
    if (b.t === 'issue') return `<div class="fp-issue ${b.left || b.signer ? '' : 'bare'}"><span>　${esc(b.left)}</span>${b.signer ? `<span>签发人：<i>${esc(b.signer)}</i>　</span>` : ''}</div>`;
    if (b.t === 'meta') return `<div class="fp-meta"><b>${b.label ? esc(b.label) + '：' : ''}</b><span>${esc(b.text)}</span></div>`;
    if (b.t === 'label') return `<div class="fp-label">${esc(b.text)}：</div>`;
    return `<div class="fp-${b.t}">${doubt(b.text)}</div>`;
  }).join('');
  const foot = L.foot ? `<div class="fp-foot">
      ${L.foot.sendTo ? `<div class="fp-send">分送：${esc(L.foot.sendTo.replace(/^分送[：:]\s*/, ''))}</div>` : ''}
      <div class="fp-print"><span>${esc(L.foot.issuer)}</span><span>${esc(L.foot.date)}印发</span></div>
    </div>` : '';
  const wait = drafting ? '<div class="fp-wait"><span class="spinner"></span>正文正在起草，写好后会出现在这里</div>' : '';
  return `<div class="fp-body">${rows}${wait}</div>${foot}`;
}

async function openFormal() {
  const id = S.id;
  let st;
  try { st = await api.call('formal:get', id); } catch (e) { return toast(e.message, 'err'); }
  if (S.id !== id || S.view !== 'meeting') return;
  const d = st.data;
  const row = (label, key, ph, extra = '') => `<label class="form-row"><span>${label}</span><input class="field" data-f="${key}" value="${esc(d[key])}" placeholder="${esc(ph)}" spellcheck="false" ${extra}></label>`;
  const area = (label, key, ph, rows) => `<label class="form-row top"><span>${label}</span><textarea class="field area" data-f="${key}" rows="${rows}" placeholder="${esc(ph)}" spellcheck="false">${esc(d[key])}</textarea></label>`;
  modal(`
    <div class="fm-head"><h2>正式纪要（红头）</h2><span class="muted small">填好会议信息，导出成 Word 文件。原来的详细纪要不受影响。</span></div>
    <div class="fm-cols">
      <div class="fm-form">
        <h3>红头</h3>
        ${row('公司名称', 'company', '例如：XX有限公司（会记住，下次不用再填）')}
        ${row('会议名称', 'name', '例如：11月经营分析例会（AI 起草时会自动起一个）')}
        <p class="muted small fm-tip" id="fm-namehint" hidden></p>
        ${row('副标题', 'sub', '可选，例如：2026年第11期')}
        ${row('印发部门', 'dept', '可选，例如：综合办公室')}
        ${row('签发人', 'signer', '可选')}
        <h3>会议信息</h3>
        ${row('时间', 'time', '例如：2026年11月26日')}
        ${row('地点', 'place', '例如：三楼第一会议室')}
        ${row('主持', 'host', '姓名')}
        ${area('出席', 'attendees', '姓名之间用空格或顿号隔开', 2)}
        ${row('列席', 'observers', '可选')}
        ${row('记录', 'recorder', '可选')}
        <div class="fm-h3"><h3>正文</h3><button class="btn sm" id="fm-draft">${ICON.redo}<span>让 AI 重新起草</span></button></div>
        <div class="fm-status" id="fm-status"></div>
        ${area('议题', 'topic', '一两句话，概括这次会议围绕什么内容进行', 3)}
        ${area('正文', 'body', '每段单独一行。\n一、一级标题\n（一）二级标题\n1.具体事项', 14)}
        <h3>版记（最后一页底部）</h3>
        ${row('分送', 'sendTo', '可选，例如：公司领导，各部门负责人。')}
        ${row('印发日期', 'issueDate', '例如：2026年11月27日')}
        <label class="form-row"><span>字体</span><select class="field" data-f="fonts">${st.fontSets.map((f) => `<option value="${f.id}" ${d.fonts === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></label>
        <p class="muted small fm-tip">通用字体是仿宋、楷体、黑体，每台 Windows 电脑都有。公司要求用“仿宋_GB2312”时选公文字体，电脑里没装这款字体的话会显示成别的字。</p>
      </div>
      <div class="fm-preview" id="fm-preview"><div class="fm-paper" id="fm-paper"></div><div class="fm-pnote">预览只看版式，分页和页码以 Word 里为准</div></div>
    </div>
    <div class="modal-actions fm-actions">
      <span class="fm-note" id="fm-note"></span>
      <button class="btn" data-close>关闭</button>
      <button class="btn primary" id="fm-export">${ICON.out}<span>导出 Word</span></button>
    </div>`, 'formal');

  const root = $('.modal.formal');
  const alive = () => document.body.contains(root);
  const fields = $$('[data-f]', root);
  const collect = () => Object.fromEntries(fields.map((el) => [el.dataset.f, el.value]));
  const set = (key, v) => { const el = fields.find((x) => x.dataset.f === key); if (el) el.value = v; };
  const paper = $('#fm-paper'); const status = $('#fm-status'); const note = $('#fm-note');
  // 这台电脑没有华文中宋时，红头用宋体加粗顶替，预览才不会显得太细
  if (!['"STZhongsong"', '"华文中宋"', '"FZXiaoBiaoSong-B05S"'].some((f) => document.fonts.check('42pt ' + f))) paper.classList.add('no-red-font');

  const fit = () => { paper.style.zoom = Math.min(1, ($('#fm-preview').clientWidth - 28) / 794); };
  const ro = new ResizeObserver(fit); ro.observe($('#fm-preview'));
  let doubts = 0; let last = st.layout; let previewFields = d;
  const draw = (L, data = previewFields) => {
    last = L; previewFields = data;
    paper.innerHTML = formalPaperHtml(L, busy, data); fit(); doubts = L.doubts;
    const size = L.blocks.find((b) => b.t === 'red')?.size || 42;
    const hint = $('#fm-namehint');
    hint.hidden = size >= 36;
    hint.textContent = `名称比较长，红头的字缩小到了 ${size} 磅（正常是 42 磅）。想要大字，可以把会议名称写短一些，具体名称放到副标题里。`;
    if (!busy) setStatus(by);
  };
  let by = st.by; let busy = false; let dirty = false;
  const setStatus = (who, err) => {
    if (err) { status.className = 'fm-status bad'; status.textContent = err; return; }
    const parts = [];
    if (who) parts.push(`正文由 ${who} 起草，发文前请通读核对。`);
    if (doubts) parts.push(`有 ${doubts} 处存疑，可点预览中的标记逐项核对。`);
    status.className = 'fm-status' + (doubts ? ' warn' : ''); status.textContent = parts.join('');
  };
  let tPrev = 0; let tSave = 0;
  const save = async () => { clearTimeout(tSave); if (!dirty) return; dirty = false; try { await api.call('formal:save', id, collect()); } catch {} };
  const changed = () => {
    dirty = true;
    clearTimeout(tPrev); tPrev = setTimeout(async () => { const data = collect(); try { const L = await api.call('formal:preview', data); if (alive() && fields.every((el) => el.value === data[el.dataset.f])) draw(L, data); } catch {} }, 180);
    clearTimeout(tSave); tSave = setTimeout(save, 900);
  };
  for (const el of fields) el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', changed);
  formalFlush = () => { formalFlush = null; ro.disconnect(); clearTimeout(tPrev); save(); };

  paper.addEventListener('click', (e) => {
    const mark = e.target.closest('.doubt');
    if (!mark || busy) return;
    const field = mark.dataset.doubtField;
    const source = previewFields[field], markerStart = Number(mark.dataset.markerStart);
    if (source !== collect()[field]) return toast('预览正在更新，请稍后再点。');
    openDoubtReview(id, field, source, markerStart, async (value) => {
      const data = collect();
      if (!alive() || busy || source !== data[field]) throw new Error('草稿已变化，请重新核对这处内容。');
      data[field] = minuteDoubts.resolveDoubt(source, markerStart, value, false);
      clearTimeout(tSave);
      await api.call('formal:save', id, data);
      if (!alive()) return;
      set(field, data[field]);
      dirty = false;
      try {
        const layout = await api.call('formal:preview', data);
        if (alive()) draw(layout, data);
      } catch (err) { if (alive()) setStatus('', '已保存，预览更新失败：' + err.message); }
    });
  });

  const draft = async () => {
    if (busy) return;
    busy = true; $('#fm-draft').disabled = true;
    status.className = 'fm-status busy'; status.innerHTML = '<span class="spinner"></span><span>正在起草，写好后会自动填到下面。</span>';
    note.className = 'fm-note busy'; note.innerHTML = '<span class="spinner"></span><span id="fm-busy">AI 正在起草正文，大约一两分钟。可以先填会议信息。</span>';
    draw(last);
    try {
      const r = await api.call('formal:draft', id);
      if (!alive()) return; // 窗口已经关了：结果后台已存好，下次打开就在
      set('topic', r.topic); set('body', r.body);
      if (!collect().name.trim()) set('name', r.name);
      by = r.by; busy = false; note.className = 'fm-note'; note.textContent = ''; changed();
    } catch (e) {
      busy = false;
      if (alive()) { note.className = 'fm-note'; note.textContent = ''; draw(last); setStatus('', '起草没有成功：' + e.message.split('\n').slice(0, 3).join('；') + '。可以自己填写，或稍后再试。'); $('.fm-form').scrollTop = status.offsetTop - 60; }
    }
    if (alive()) $('#fm-draft').disabled = false;
  };
  $('#fm-draft').addEventListener('click', () => {
    const cur = collect();
    if ((cur.body.trim() || cur.topic.trim()) && !confirm('重新起草会替换现在的议题和正文，继续吗？')) return;
    draft();
  });
  $('#fm-export').addEventListener('click', async () => {
    const cur = collect();
    if (!cur.company.trim()) { toast('先填上公司名称', 'err'); return fields[0].focus(); }
    if (!cur.body.trim() && !confirm('正文还是空的，仍然导出吗？')) return;
    dirty = false; clearTimeout(tSave);
    let file;
    try { file = await api.call('formal:export', id, cur); } catch (e) { return toast(e.message, 'err'); }
    if (!file || !alive()) return;
    note.innerHTML = `<span>已导出：${esc(file.split(/[\\/]/).pop())}</span><button class="btn sm" data-open="file">打开</button><button class="btn sm" data-open="folder">${IS_MAC ? '在访达中显示' : '打开所在文件夹'}</button>`;
    $$('[data-open]', note).forEach((b) => b.addEventListener('click', () => call('formal:open', id, b.dataset.open)));
  });

  draw(st.layout);
  if (!st.hasText) { $('#fm-draft').disabled = true; setStatus('', '这场会议还没有文字稿，正文需要自己填写。'); }
  else if (st.drafting || (!d.body && !d.topic)) draft();
}
api.on('formal', (m) => { if (m.id === S.id) { const el = $('#fm-busy'); if (el) el.textContent = m.text + '，大约一两分钟。可以先填会议信息。'; } });

// ---------- 总渲染与事件 ----------
function render() {
  const review = $('#doubt-review[open]');
  if (review && (S.view !== 'meeting' || S.id !== review.dataset.meeting)) review.close();
  renderSide();
  if (S.view === 'recording' && S.rec) renderRecording();
  else if (S.view === 'meeting' && S.cur) renderMeeting();
  else { S.view = 'home'; renderHome(); }
}

async function refresh() {
  const st = await call('state');
  S.meetings = st.meetings; S.settings = st.settings; S.progress = st.progress; S.modelsReady = st.modelsReady; S.accurateReady = st.accurateReady; S.ocrReady = st.ocrReady;
  if (S.view === 'meeting' && S.id) await loadMeeting(S.id);
  render();
}

async function openMeeting(id) {
  S.id = id; S.view = 'meeting'; S.editing = false;
  await loadMeeting(id);
  if (S.id && S.id !== id) return;
  if (S.cur) S.tab = S.cur.minutes ? 'minutes' : 'transcript';
  lastHi = -1; lastPage = -1;
  render();
}

document.addEventListener('click', async (e) => {
  const item = e.target.closest('.item');
  if (item) return openMeeting(item.dataset.id);
  const tab = e.target.closest('[data-tab]');
  if (tab) { S.tab = tab.dataset.tab; S.editing = false; lastHi = -1; lastPage = -1; return render(); }
  const doubt = e.target.closest('.prose .doubt');
  if (doubt && S.cur?.meta.id === S.id) {
    const id = S.id, source = S.cur.minutes, markerStart = Number(doubt.dataset.markerStart);
    return openDoubtReview(id, 'minutes', source, markerStart, async (replacement) => {
      const updated = await api.call('meeting:resolveDoubt', id, { field: 'minutes', source, markerStart, replacement });
      if (S.id === id && S.cur) { meetingRead++; S.cur.minutes = updated; renderMeeting(); }
    });
  }
  const pg = e.target.closest('[data-page]');
  if (pg) return openPage(Number(pg.dataset.page));
  const lv = e.target.closest('[data-live-label]');
  if (lv) return renameLive(lv.dataset.liveTrack, lv.dataset.liveLabel, lv.dataset.liveName);
  const sp = e.target.closest('[data-speaker]');
  if (sp) {
    const rowEl = sp.closest('.seg-row');
    if (!rowEl) return renameSpeaker(sp.dataset.speaker);
    return segmentMenu(sp, Number(rowEl.dataset.i), sp.dataset.speaker);
  }
  const sk = e.target.closest('[data-seek]');
  if (sk) return seekTo(Number(sk.dataset.seek));
  const cl = e.target.closest('.cl');
  if (cl) { if (!String(window.getSelection())) seekTo(Number(cl.dataset.t)); return; } // 正在选文字（想复制）时不跳
  const seg = e.target.closest('#seg-kind button');
  if (seg) { S.settings = await call('settings:save', { recordSystem: seg.dataset.sys === '1' }); return renderHome(); }
  const act = e.target.closest('[data-act]');
  if (!act) return;
  const a = act.dataset.act;
  if (a === 'record') return startRecording();
  if (a === 'import') { const made = await call('import:pick'); if (made.length) { await refresh(); openMeeting(made[0].id); } return; }
  if (a === 'settings') return openSettings();
  if (a === 'perm-screen') return call('perm:open', 'screen');
  if (a === 'copy') {
    if (S.tab === 'pages' && S.cur.pages.length) { await call('meeting:copy', S.id, 'pages'); return toast('画面上的文字已复制'); }
    await call('meeting:copy', S.id, S.tab === 'minutes' && S.cur.minutes ? 'minutes' : 'transcript'); return toast(S.tab === 'minutes' && S.cur.minutes ? '纪要已复制' : '文字稿已复制');
  }
  if (a === 'rescreen') { await call('meeting:rescreen', S.id); return refresh(); }
  if (a === 'export') {
    return popover(act, [
      { label: '导出纪要', sub: 'Markdown 文件', disabled: !S.cur.minutes, run: () => doExport('minutes') },
      { label: '导出文字稿', sub: '纯文本', disabled: !(S.cur.transcript?.segments || []).length, run: () => doExport('transcript') },
      { label: '纪要 + 文字稿', sub: '合在一个 Markdown 文件里', disabled: !S.cur.minutes, run: () => doExport('both') },
      ...(S.cur.meta.screen ? [{ label: '画面上的文字', sub: '每一页认出的字，Markdown 文件', disabled: !S.cur.pages.some((p) => p.text), run: () => doExport('pages') }] : []),
      '-',
      { label: '正式纪要（红头）', sub: '填好会议信息，导出 Word 文件', disabled: ['queued', 'transcribing', 'screening'].includes(S.cur.meta.status), run: () => openFormal() },
    ]);
  }
  if (a === 'resum') return resumMenu(act);
  if (a === 'resum-now') return resummarize();
  if (a === 'retrans') { await call('meeting:retranscribe', S.id); return refresh(); }
  if (a === 'more') {
    return popover(act, [
      { label: '重新转文字', sub: '重新识别这段录音', disabled: !S.cur.audio, run: async () => { await call('meeting:retranscribe', S.id); refresh(); } },
      ...(S.cur.meta.screen ? [
        { label: '重新整理画面', sub: '重新抽出每一页并认字，不动纪要', disabled: BUSY.includes(S.cur.meta.status), run: async () => { await call('meeting:rescreen', S.id); refresh(); } },
        { label: IS_MAC ? '在访达中显示视频' : '打开视频所在的文件夹', disabled: !S.cur.video, run: () => call('meeting:openVideo', S.id) },
      ] : []),
      { label: IS_MAC ? '在访达中显示' : '打开所在文件夹', run: () => call('meeting:reveal', S.id) },
      '-',
      { label: '删除这场会议', danger: true, run: async () => { if (await call('meeting:delete', S.id)) { if (audio) audio.pause(); S.view = 'home'; S.id = null; S.cur = null; refresh(); } } },
    ]);
  }
  if (a === 'edit') { S.editing = { source: S.cur.minutes, draft: S.cur.minutes }; return render(); }
  if (a === 'edit-cancel') { S.editing = false; return render(); }
  if (a === 'edit-save') {
    const id = S.id, v = $('#min-edit').value, editing = S.editing;
    try { await call('meeting:saveMinutes', id, v, editing.source); } catch { return; }
    if (S.id === id && S.editing === editing) { meetingRead++; S.cur.minutes = v; S.editing = false; render(); toast('已保存'); }
  }
});
async function doExport(kind) { const f = await call('meeting:export', S.id, kind); if (f) toast('已导出'); }

$('#btn-record').addEventListener('click', () => { if (S.rec) { S.view = 'recording'; render(); } else if (S.view !== 'home') { S.view = 'home'; S.id = null; render(); } else startRecording(); });
$('#btn-import').addEventListener('click', async () => { const made = await call('import:pick'); if (made.length) { await refresh(); openMeeting(made[0].id); } });
// 不能直接把 openSettings 当回调：点击事件会被当成“滚动到哪里”的参数传进去
$('#btn-settings').addEventListener('click', () => openSettings());
$('#mode-chip').addEventListener('click', () => openSettings());
document.addEventListener('keydown', (e) => {
  if ($('#doubt-review[open]')) return; // 原生对话框处理 Esc，保留底下的正式纪要编辑器。
  if (e.key === 'Escape') { closePopover(); closeModal(); }
  if (e.key === ' ' && audio && S.view === 'meeting' && !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); $('#p-play')?.click(); }
});

// 拖文件进来导入
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; $('#drop-veil').classList.add('show'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#drop-veil').classList.remove('show'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0; $('#drop-veil').classList.remove('show');
  const files = [...(e.dataTransfer?.files || [])].map((f) => api.pathFor(f)).filter(Boolean);
  if (!files.length) return;
  const made = await call('import:files', files);
  if (!made.length) return toast('这不是能识别的音频或视频文件', 'err');
  await refresh(); openMeeting(made[0].id);
});

api.on('meetings:changed', () => { refresh(); });
api.on('rec:warn', (w) => { if (w?.type === 'video') toast('录屏写入出错，已停止录屏；录音不受影响（' + w.error + '）', 'err'); });
api.on('live', (m) => {
  const r = S.rec; if (!r) return;
  if (m.type === 'ready') r.liveReady = true;
  else if (m.type === 'live:final') { r.liveReady = true; if (!m.echo) r.lines.push(m); r.partial[m.track] = ''; }
  else if (m.type === 'live:partial') r.partial[m.track] = m.text;
  else if (m.type === 'live:retract') r.lines = r.lines.filter((l) => l.id !== m.id);
  else if (m.type === 'named') { for (const l of r.lines) if (l.track === m.track && l.label === m.label) { l.speaker = m.name; l.known = true; } toast(`已记住 ${m.name} 的声音`); }
  else if (m.type === 'error') r.liveError = m.error;
  renderLive();
});
api.on('meeting:progress', ({ id, progress }) => {
  if (progress) S.progress[id] = progress; else delete S.progress[id];
  // 进度只更新对应的小块，不整页重画
  const it = $(`.item[data-id="${id}"]`);
  if (it && progress) {
    const st = $('.st.busy', it); if (st) st.textContent = progress.text;
    const bar = $('.item-bar i', it); if (bar) { bar.className = progress.ratio < 0 ? 'indet' : ''; bar.style.width = (progress.ratio >= 0 ? Math.round(progress.ratio * 100) : 100) + '%'; }
  }
  if (id === S.id && S.view === 'meeting' && progress) {
    const t = $('#pc-text'); if (t) t.textContent = progress.text;
    const f = $('#pc-fill'); if (f) { f.className = progress.ratio < 0 ? 'indet' : ''; f.style.width = (progress.ratio >= 0 ? Math.round(progress.ratio * 100) : 100) + '%'; }
  }
});

(async () => {
  const st = await api.call('state');
  S.meetings = st.meetings; S.settings = st.settings; S.progress = st.progress; S.modelsReady = st.modelsReady; S.accurateReady = st.accurateReady; S.ocrReady = st.ocrReady;
  render();
  S.backends = await api.call('backends');
  render();
})();

// 界面里没处理的错误记进日志，方便排查“点了没反应”这类问题
window.addEventListener('error', (e) => { try { api.log('界面出错：' + e.message + ' @' + String(e.filename).split('/').pop() + ':' + e.lineno); } catch {} });
window.addEventListener('unhandledrejection', (e) => { try { api.log('界面出错：' + (e.reason?.message || e.reason)); } catch {} });
