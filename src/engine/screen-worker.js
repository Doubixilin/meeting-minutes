'use strict';
// 画面处理子进程：从录屏视频里抽出一页页的截图，再把每页上的字认出来。
// 单独一个进程：文字识别用的 onnxruntime 和语音识别自带的那份不能放在一起，而且这一步很吃 CPU。
const path = require('path');
const { findPages, probe } = require('./pages');
const { Ocr, readImage, hasOcr } = require('./ocr');

const port = process.parentPort;

/**
 * 抽页 + 认字。job: { file 视频, dir 截图放哪, ffmpeg, modelsDir, ocr 要不要认字 }
 * 返回 { pages: [{ t, shot, file, thumb, same?, text?, lines? }], seconds, width, height, ocr: 认字用了没有 }
 */
async function work(job, onProgress) {
  const info = await probe(job.ffmpeg, job.file);
  if (!info.video) return { pages: [], seconds: 0, width: 0, height: 0, ocr: false };
  const { pages, seconds } = await findPages({ ffmpeg: job.ffmpeg, file: job.file, dir: job.dir, duration: info.duration, onProgress });
  let used = false;
  if (job.ocr !== false && pages.length && hasOcr(job.modelsDir)) {
    const ocr = await Ocr.load(job.modelsDir);
    const todo = pages.filter((p) => p.same === undefined);
    let done = 0;
    for (const p of todo) {
      onProgress({ stage: 'ocr', done, total: todo.length });
      try {
        const r = await ocr.run(await readImage(job.ffmpeg, path.join(job.dir, p.file)));
        p.text = r.text;
        p.lines = r.lines.map((l) => [l.x, l.y, l.w, l.h, l.text]);
      } catch (e) { p.text = ''; p.ocrError = e.message || String(e); }
      done++;
    }
    used = true;
  }
  return { pages, seconds, width: info.width, height: info.height, ocr: used };
}

module.exports = { work };

if (port) {
  port.on('message', async (e) => {
    const job = e.data;
    if (!job || job.type !== 'screen') return;
    try {
      const result = await work(job, (p) => port.postMessage({ type: 'progress', ...p }));
      port.postMessage({ type: 'done', result });
    } catch (err) {
      port.postMessage({ type: 'error', error: err.message || String(err) });
    }
  });
}
