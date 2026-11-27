'use strict';
// 开发自测用：通过环境变量让应用自己截图、在界面里执行一段脚本，不影响正常使用。
//   MINUTES_SHOT=/path/a.png   加载完成后截图保存
//   MINUTES_EVAL='...js...'    截图前在界面里执行（可以是 async 表达式）
//   MINUTES_SHOT_DELAY=800     截图前等待的毫秒数
//   MINUTES_QUIT=1             完成后退出
//   MINUTES_THEME=light|dark   固定用浅色或深色界面（截图用）
//   MINUTES_EXPORT_DIR=/path   导出正式纪要时不弹保存窗口，直接写到这个文件夹
const fs = require('fs');
const { app, ipcMain } = require('electron');

function attach(getWin) {
  const shot = process.env.MINUTES_SHOT;
  const code = process.env.MINUTES_EVAL;
  if (!shot && !code) return;
  const win = getWin();
  // 自测脚本中途截图：await api.call('dev:shot', '/path/x.png')
  ipcMain.handle('dev:shot', async (_e, file) => {
    try { fs.writeFileSync(String(file), (await getWin().webContents.capturePage()).toPNG()); return { ok: true, data: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  // 自测脚本里模拟一次真实的鼠标点击（走浏览器内核的输入通道，和手点一样）：await api.call('dev:click', x, y)
  ipcMain.handle('dev:click', async (_e, x, y) => {
    const wc = getWin().webContents; const at = { x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 };
    wc.sendInputEvent({ type: 'mouseMove', ...at });
    wc.sendInputEvent({ type: 'mouseDown', ...at });
    await new Promise((r) => setTimeout(r, 60));
    wc.sendInputEvent({ type: 'mouseUp', ...at });
    return { ok: true, data: true };
  });
  win.webContents.on('console-message', (e) => { console.log('[界面]', e.message); });
  win.webContents.once('did-finish-load', async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(600);
      if (code) {
        const r = await win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
        if (r !== undefined) console.log('[脚本结果]', typeof r === 'string' ? r : JSON.stringify(r));
      }
      await wait(Number(process.env.MINUTES_SHOT_DELAY || 500));
      if (shot) {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(shot, img.toPNG());
        console.log('[截图]', shot);
      }
    } catch (e) { console.error('[自测失败]', e.message); }
    if (process.env.MINUTES_QUIT) app.exit(0);
  });
}

module.exports = { attach };
