'use strict';
// 生成应用图标 build/icon.png（1024×1024）。用法：npx electron scripts/make-icon.js
// 图案：左边是声波，右边变成文字行——声音变成纪要。
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const bars = [[232, 150], [304, 300], [376, 210], [448, 380], [520, 250]];
const lines = [[604, 398, 190], [604, 490, 190], [604, 582, 120]];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#17927b"/><stop offset="1" stop-color="#0a5648"/></linearGradient>
    <filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="12" stdDeviation="16" flood-color="#000" flood-opacity=".28"/></filter>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#g)" filter="url(#s)"/>
  <rect x="100" y="100" width="824" height="412" rx="186" fill="#fff" opacity=".06"/>
  ${bars.map(([x, h]) => `<rect x="${x}" y="${512 - h / 2}" width="46" height="${h}" rx="23" fill="#fff"/>`).join('')}
  ${lines.map(([x, y, w]) => `<rect x="${x}" y="${y}" width="${w}" height="46" rx="23" fill="#fff" opacity=".78"/>`).join('')}
  <circle cx="770" cy="282" r="38" fill="#ff5a4d"/>
</svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<body style="margin:0;background:transparent">${svg}</body>`));
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage();
  const out = path.join(__dirname, '..', 'build', 'icon.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, img.resize({ width: 1024, height: 1024 }).toPNG());
  console.log('已生成', out);
  app.exit(0);
});
