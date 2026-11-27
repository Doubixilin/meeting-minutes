'use strict';
// 录音：麦克风一路、电脑系统声音一路，各自变成 16k 单声道 PCM 发给主进程写盘。
// 直接读取采集到的原始音频帧（MediaStreamTrackProcessor），不经过 AudioContext。
// 原因：AudioContext 要在“采集时钟”和“播放时钟”之间做缓冲，缓冲耗尽时会丢一小段声音（实测约每 30 秒一次）。
(function () {
  const SR = 16000;
  const CHUNK = 4000; // 0.25 秒一包
  const TAPS = 48;

  // 低通滤波器系数（截止在 7.2kHz 左右，按输入采样率算），降采样前必须先滤，否则高频会折叠成杂音
  function lowpass(inRate) {
    const fc = Math.min(0.45, 7200 / inRate);
    const h = new Float32Array(TAPS);
    let sum = 0;
    for (let i = 0; i < TAPS; i++) {
      const m = i - (TAPS - 1) / 2;
      const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
      const win = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1));
      h[i] = sinc * win; sum += h[i];
    }
    for (let i = 0; i < TAPS; i++) h[i] /= sum;
    return h;
  }

  // 一路音轨：读帧 → 混成单声道 → 降到 16k → 按时间轴写出
  class Tap {
    constructor(name, stream, owner) {
      this.name = name; this.stream = stream; this.owner = owner;
      this.track = stream.getAudioTracks()[0];
      this.written = 0; // 已写出的 16k 采样数（就是这一路的时间轴位置）
      this.out = new Int16Array(CHUNK); this.outN = 0;
      this.inRate = 0; this.h = null; this.hist = null; this.phase = 0;
      this.epochTs = null; this.epochPos = 0; // 本段录音第一帧的时间戳和它对应的时间轴位置
      this.peak = 0; this.done = false; this.gaps = 0;
      // 音量统计（写进录音日志，排查“录到了但识别不出来”用）：每 5 秒一条
      this.sSum = 0; this.sN = 0; this.sPeak = 0; this.sFloor = Infinity; this.bSum = 0; this.bN = 0;
    }

    async run() {
      try {
        const proc = new MediaStreamTrackProcessor({ track: this.track });
        this.reader = proc.readable.getReader();
        for (;;) {
          const { value: frame, done } = await this.reader.read();
          if (done) break;
          try { this.onFrame(frame); } finally { frame.close(); }
        }
      } catch (e) { if (!this.done) console.warn(this.name + ' 采集中断：' + e.message); }
      if (!this.done && this.owner.onTrackEnded) this.owner.onTrackEnded(this.name);
    }

    onFrame(frame) {
      const n = frame.numberOfFrames; const ch = frame.numberOfChannels;
      if (!n) return;
      if (frame.sampleRate !== this.inRate) {
        this.inRate = frame.sampleRate; this.h = lowpass(this.inRate);
        this.hist = new Float32Array(TAPS - 1); this.phase = 0;
      }
      // 混成单声道
      const mono = new Float32Array(n);
      const tmp = new Float32Array(n);
      for (let c = 0; c < ch; c++) {
        frame.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) mono[i] += tmp[i];
      }
      if (ch > 1) for (let i = 0; i < n; i++) mono[i] /= ch;
      // 滤波 + 降采样（滤波器的历史要一直喂着，暂停时也一样，这样恢复时没有爆音）
      const buf = new Float32Array(this.hist.length + n);
      buf.set(this.hist, 0); buf.set(mono, this.hist.length);
      const step = this.inRate / SR;
      const res = [];
      let p = this.phase;
      for (; p < n; p += step) {
        const k = Math.floor(p); // buf[k + TAPS - 1] 是这个输出点对应的最新输入采样
        let acc = 0;
        for (let j = 0; j < TAPS; j++) acc += this.h[j] * buf[k + j];
        res.push(acc);
      }
      this.phase = p - n;
      this.hist = buf.slice(buf.length - (TAPS - 1));
      if (!this.owner.recording) { this.epochTs = null; return; }

      // 这一帧在时间轴上的位置。采集偶尔会停一下（没有声音时系统可能不送帧），空出来的时间补静音，保证两路对齐
      if (this.epochTs === null) { this.epochTs = frame.timestamp; this.epochPos = Math.max(this.written, this.owner.base); }
      const pos = this.epochPos + Math.round(((frame.timestamp - this.epochTs) / 1e6) * SR);
      const gap = pos - this.written;
      if (gap > SR * 0.03) { this.pad(gap); this.gaps++; } else if (gap > 0 && this.written < this.owner.base) this.pad(this.owner.base - this.written);
      for (let i = 0; i < res.length; i++) this.push(res[i]);
    }

    push(v) {
      const a = v < 0 ? -v : v;
      if (a > this.peak) this.peak = a;
      const c = v > 1 ? 1 : v < -1 ? -1 : v;
      this.out[this.outN++] = c < 0 ? c * 32768 : c * 32767;
      this.written++;
      if (this.outN === CHUNK) this.flush();
      const p = v * v;
      this.sSum += p; this.bSum += p; if (a > this.sPeak) this.sPeak = a;
      // 最安静的 0.1 秒有多响 = 底噪
      if (++this.bN === SR / 10) { if (this.bSum < this.sFloor) this.sFloor = this.bSum; this.bSum = 0; this.bN = 0; }
      if (++this.sN === SR * 5) this.stats();
    }

    stats() {
      const db = (power) => (power > 1e-12 ? Math.round(100 * Math.log10(power)) / 10 : -120);
      if (this.owner.onStats && this.sN) {
        this.owner.onStats(this.name, { at: Math.round(this.written / SR), 平均: db(this.sSum / this.sN), 最大: db(this.sPeak * this.sPeak), 底噪: this.sFloor === Infinity ? null : db(this.sFloor / (SR / 10)), 采样率: this.inRate, 补静音: this.gaps });
      }
      this.sSum = 0; this.sN = 0; this.sPeak = 0; this.sFloor = Infinity;
    }

    pad(count) {
      for (let i = 0; i < count; i++) { this.out[this.outN++] = 0; this.written++; if (this.outN === CHUNK) this.flush(); }
    }

    flush() {
      if (!this.outN) return;
      api.chunk(this.name, this.out.slice(0, this.outN));
      if (this.owner.onLevel) this.owner.onLevel(this.name, this.peak);
      this.peak = 0; this.outN = 0;
    }

    async stop() {
      this.done = true;
      try { await this.reader?.cancel(); } catch {}
      for (const t of this.stream.getTracks()) t.stop();
    }
  }

  class Recorder {
    constructor() {
      this.taps = {};
      this.recording = false;
      this.paused = false;
      this.base = 0; // 当前这段录音开始时的时间轴位置（暂停后继续时，两路从同一个位置接着写）
      this.spanStart = 0;
      this.onLevel = null;
      this.onTrackEnded = null;
      this.onStats = null;
      this.info = {};
      this.timing = {};
      this.warnings = [];
    }

    get seconds() {
      const span = this.recording ? (performance.now() - this.spanStart) / 1000 : 0;
      return this.base / SR + span;
    }

    async _mic(opts = {}) {
      const perm = await api.call('perm:mic');
      if (perm === 'denied' || perm === 'restricted') throw Object.assign(new Error('没有麦克风权限'), { code: 'mic-denied' });
      const audio = { echoCancellation: false, noiseSuppression: !!opts.denoise, autoGainControl: true, channelCount: 1 };
      if (!opts.micId) return navigator.mediaDevices.getUserMedia({ audio });
      try { return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: opts.micId } } }); }
      catch (e) {
        // 选中的麦克风刚好被拔掉了：退回系统默认的
        if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
        console.warn('选中的麦克风不可用，改用系统默认的');
        return navigator.mediaDevices.getUserMedia({ audio });
      }
    }

    async _system() {
      try { return await this._systemOnce(); }
      catch (e) {
        // Mac 上换取法要“录屏”权限，不试；Windows 不需要权限，换一种取法再试一次
        if (api.platform === 'darwin') throw e;
        console.warn('电脑声音第一种取法失败（' + e.message + '），换一种再试');
        await api.call('sys:video', 'screen');
        try { return await this._systemOnce(); } finally { api.call('sys:video', 'frame').catch(() => {}); }
      }
    }

    async _systemOnce() {
      // 必须明确关掉回声消除、降噪、自动增益：默认是开着的，会把轻声和语气词当噪音抹掉
      const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      const stream = await navigator.mediaDevices.getDisplayMedia({ audio: raw, video: true });
      for (const v of stream.getVideoTracks()) { v.stop(); stream.removeTrack(v); }
      const at = stream.getAudioTracks()[0];
      if (!at || at.readyState === 'ended') throw new Error('系统没有给出声音');
      try { await at.applyConstraints(raw); } catch {}
      return stream;
    }

    /** @param {{system:boolean, micId?:string, denoise?:boolean}} opts 返回实际录上的音轨名 */
    async start(opts) {
      this.warnings = [];
      const streams = {};
      let micError = null;
      // 打开各个声音来源花了多久（毫秒），写进录音日志
      const t0 = performance.now(); this.timing = {};
      const timed = (name, p) => p.finally(() => { this.timing[name] = Math.round(performance.now() - t0); });
      // 蓝牙耳机的麦克风要一两秒才打得开。Windows 上两路同时打开，少等一会儿；
      // Mac 上第一次用会弹两个系统权限窗口，还是一个一个来。
      const sysP = opts.system && api.platform !== 'darwin' ? timed('电脑声音', this._system()).then((v) => ({ v }), (e) => ({ e })) : null;
      try { streams.mic = await timed('麦克风', this._mic(opts)); }
      catch (e) {
        // 台式机可能根本没接麦克风：线上会议还能只录电脑里的声音
        if (e.code === 'mic-denied' || e.name === 'NotAllowedError' || !opts.system) {
          if (sysP) sysP.then((r) => { if (r.v) for (const t of r.v.getTracks()) t.stop(); });
          if (e.name === 'NotFoundError') throw new Error('没有找到麦克风，请接上麦克风或带麦的耳机');
          throw e;
        }
        micError = e; this.warnings.push('mic'); console.warn('麦克风不可用：' + e.message);
      }
      if (opts.system) {
        try {
          if (sysP) { const r = await sysP; if (r.e) throw r.e; streams.sys = r.v; }
          else streams.sys = await timed('电脑声音', this._system());
        } catch (e) {
          this.warnings.push('sys'); console.warn('系统声音不可用：' + e.message);
          if (micError) throw new Error(micError.name === 'NotFoundError' ? '没有找到麦克风，也没有拿到电脑里的声音' : micError.message);
        }
      }
      if (!Object.keys(streams).length) throw new Error('没有可以录的声音来源');
      // 实际用上的设备和参数
      this.info = {};
      for (const [name, stream] of Object.entries(streams)) {
        const t = stream.getAudioTracks()[0]; let settings = {};
        try { settings = t.getSettings(); } catch {}
        this.info[name] = { label: t.label, settings };
      }
      for (const [name, stream] of Object.entries(streams)) {
        const tap = new Tap(name, stream, this);
        this.taps[name] = tap;
        tap.run();
      }
      this.base = 0; this.spanStart = performance.now(); this.recording = true;
      return Object.keys(this.taps);
    }

    // 把各路补到同一个长度（没声音时系统可能不送帧，那一路会短）
    _level(target) {
      for (const t of Object.values(this.taps)) { if (t.written < target) t.pad(target - t.written); t.flush(); }
    }

    _endSpan() {
      const elapsed = Math.round(((performance.now() - this.spanStart) / 1000) * SR);
      const longest = Math.max(0, ...Object.values(this.taps).map((t) => t.written));
      // 以实际经过的时间为准；个别帧晚到一点点属于正常，不能因此把时间轴截短
      const target = Math.max(longest, this.base + elapsed - Math.round(SR * 0.05));
      this.recording = false;
      this._level(target);
      this.base = target;
    }

    pause() { if (this.recording) { this._endSpan(); this.paused = true; } }
    resume() {
      if (!this.paused) return;
      for (const t of Object.values(this.taps)) t.epochTs = null;
      this.spanStart = performance.now(); this.recording = true; this.paused = false;
    }

    async stop() {
      if (this.recording) this._endSpan();
      await new Promise((r) => setTimeout(r, 60));
      const gaps = Object.fromEntries(Object.values(this.taps).map((t) => [t.name, t.gaps]));
      for (const t of Object.values(this.taps)) t.stats();
      api.log('录音结束，共 ' + (this.base / SR).toFixed(1) + ' 秒，补静音次数：' + JSON.stringify(gaps));
      for (const t of Object.values(this.taps)) await t.stop();
      this.taps = {};
      this.paused = false;
    }
  }

  window.Recorder = Recorder;
})();
