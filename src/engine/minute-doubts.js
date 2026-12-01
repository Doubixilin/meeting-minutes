'use strict';

// 用原稿的字符位置标识每一处存疑。同一句里的同名、相同表格单元格也可以分别确认。
// 浏览器和主进程都调用此文件，显示给用户的片段就是最终替换的片段。
(function () {
  function listDoubts(source) {
    const items = [];
    let previousEnd = 0;
    for (const marker of source.matchAll(/[（(][ \t]*存疑[ \t]*[）)]/g)) {
      const markerStart = marker.index;
      const markerEnd = markerStart + marker[0].length;
      const lineStart = source.lastIndexOf('\n', markerStart - 1) + 1;
      const nextLine = source.indexOf('\n', markerEnd);
      const lineEnd = nextLine < 0 ? source.length : nextLine;
      let start = Math.max(previousEnd, lineStart);
      const table = /^\s*\|.*\|\s*$/.test(source.slice(lineStart, lineEnd));
      if (table) {
        const from = start;
        for (const pipe of source.slice(from, markerStart).matchAll(/(\\*)\|/g)) {
          if (pipe[1].length % 2 === 0) start = from + pipe.index + pipe[0].length;
        }
      }
      // 单独保留 Markdown 的列表、标题、强调及标记前的句末标点。
      const prefix = source.slice(start, markerStart);
      start += /^[ \t]*(?:(?:#{1,6}|[-+*]|\d+[.、)])\s+)?/.exec(prefix)[0].length;
      let end = markerStart;
      while (end > start && /[ \t。！？!?；;，,*`]/.test(source[end - 1])) end--;
      for (let i = start; i < end; i++) {
        const ch = source[i];
        if ((ch === ',' || ch === ':') && /\d/.test(source[i - 1]) && /\d/.test(source[i + 1])) continue;
        if (/[，,；;。！？!?：:*`]/.test(ch)) start = i + 1;
      }
      while (start < end && /[ \t]/.test(source[start])) start++;
      // 旧稿也可能把标记写在词前，例如“负责人：（存疑）张三”。
      if (start === end) {
        const following = /^([ \t]*[*`]*)([^\r\n|，,；;。！？!?：:*`（(]+)/.exec(source.slice(markerEnd, lineEnd));
        if (following && following[2].trim()) {
          start = markerEnd + following[1].length;
          end = start + following[2].trimEnd().length;
        }
      }
      const text = source.slice(start, end);
      // 连同附近的议题、表头或同一行的其他字段一起交给 AI，区分重复出现的写法。
      const context = source.slice(Math.max(0, markerStart - 500), markerStart) + '【本处存疑】' + source.slice(markerEnd, markerEnd + 350);
      items.push({ markerStart, markerEnd, start, end, text, context, table });
      previousEnd = Math.max(end, markerEnd);
    }
    return items;
  }

  function resolveDoubt(source, markerStart, replacement, markdown = true) {
    const item = listDoubts(source).find((doubt) => doubt.markerStart === markerStart);
    if (!item) throw new Error('这处存疑已经变化，请重新打开核对。');
    if (typeof replacement !== 'string') throw new Error('请填写核对后的文字。');
    if (markdown && item.table) {
      if (/[\r\n]/.test(replacement)) throw new Error('表格单元格内请填写一行文字。');
      replacement = replacement.replace(/(\\*)\|/g, (pipe, slashes) => slashes.length % 2 ? pipe : '\\' + pipe);
    }
    if (item.start >= item.markerEnd) {
      return source.slice(0, markerStart) + source.slice(item.markerEnd, item.start) + replacement + source.slice(item.end);
    }
    return source.slice(0, item.start) + replacement + source.slice(item.end, markerStart) + source.slice(item.markerEnd);
  }

  const api = { listDoubts, resolveDoubt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.minuteDoubts = api;
})();
