'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CALLS = new Set([
  'state', 'backends', 'settings:save',
  'meeting:get', 'meeting:patch', 'meeting:segment', 'meeting:saveMinutes', 'meeting:delete', 'meeting:reveal',
  'meeting:doubtCandidates', 'meeting:resolveDoubt',
  'meeting:resummarize', 'meeting:retranscribe', 'meeting:rescreen', 'meeting:openVideo', 'meeting:copy', 'meeting:export',
  'rec:start', 'sys:video', 'screen:list', 'rec:stop', 'import:pick', 'import:files',
  'perm:mic', 'perm:status', 'perm:open', 'open:data', 'open:url',
  'formal:get', 'formal:preview', 'formal:save', 'formal:draft', 'formal:export', 'formal:open',
  'api:save', 'api:delete', 'api:test', 'glossary:export', 'glossary:import', 'glossary:add', 'voices:list', 'voices:rename', 'voices:delete', 'voices:rank', 'live:rank', 'live:name', 'dev:shot', 'dev:click',
]);
const EVENTS = new Set(['meetings:changed', 'meeting:progress', 'live', 'formal', 'rec:warn']);

contextBridge.exposeInMainWorld('api', {
  async call(name, ...args) {
    if (!CALLS.has(name)) throw new Error('未知接口 ' + name);
    const r = await ipcRenderer.invoke(name, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  chunk(track, int16) { ipcRenderer.send('rec:chunk', track, int16); },
  videoChunk(bytes) { ipcRenderer.send('rec:video', bytes); },
  log(line) { ipcRenderer.send('log', String(line).slice(0, 6000)); },
  on(channel, fn) { if (EVENTS.has(channel)) ipcRenderer.on(channel, (_e, d) => fn(d)); },
  pathFor(file) { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  platform: process.platform,
});
