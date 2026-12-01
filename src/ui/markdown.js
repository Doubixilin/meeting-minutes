'use strict';
// 极简 Markdown 渲染：只支持纪要里用得到的语法。所有内容先转义再生成 HTML，不执行任何外来标签。
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function inline(s) {
    let t = esc(s);
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    return t;
  }

  function cells(line) {
    const body = line.trim().slice(1, -1);
    const row = [];
    let start = 0;
    for (const m of body.matchAll(/\\.|\|/g)) {
      if (m[0] !== '|') continue;
      row.push(body.slice(start, m.index));
      start = m.index + 1;
    }
    row.push(body.slice(start));
    return row.map((c) => c.trim().replace(/\\([\\|])/g, '$1'));
  }

  function render(md) {
    const source = String(md || '');
    const doubts = window.minuteDoubts.listDoubts(source);
    // 先记原始 Markdown 的偏移。表格拆单元格、CRLF 与强调符号都可能改变显示位置。
    let token = '\uE000';
    while (source.includes(token)) token += '\uE000';
    let pos = 0;
    md = doubts.map((d, i) => {
      const part = source.slice(pos, d.markerStart);
      pos = d.markerEnd;
      return part + token + i + token;
    }).join('') + source.slice(pos);
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;
    let list = null; // { type, items }
    const closeList = () => { if (list) { out.push(`<${list.type}>${list.items.map((x) => `<li>${x}</li>`).join('')}</${list.type}>`); list = null; } };
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { closeList(); i++; continue; }
      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) { closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { closeList(); out.push('<hr>'); i++; continue; }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        closeList();
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
          const row = cells(lines[i++]);
          while (head.length < row.length) head.push('');
          rows.push(row);
        }
        out.push('<div class="table-wrap"><table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'
          + rows.map((r) => '<tr>' + head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
      const ol = /^\s*\d+[.、)]\s+(.*)$/.exec(line);
      if (ul || ol) {
        const type = ul ? 'ul' : 'ol';
        if (!list || list.type !== type) { closeList(); list = { type, items: [] }; }
        list.items.push(inline((ul || ol)[1]));
        i++; continue;
      }
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += '<br>' + inline(line.trim()); i++; continue; }
      closeList();
      const para = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*[-*+]\s|\s*\d+[.、)]\s|\s*\|)/.test(lines[i])) { para.push(lines[i].trim()); i++; }
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    }
    closeList();
    return out.join('\n').replace(new RegExp(token + '(\\d+)' + token, 'g'), (_, i) =>
      doubtButton(doubts[i].markerStart, source.slice(doubts[i].markerStart, doubts[i].markerEnd)));
  }

  function doubtButton(start, marker, field = 'minutes') {
    return `<button type="button" class="doubt" data-marker-start="${start}" data-doubt-field="${field}" title="选择候选或手动修改">${esc(marker)}</button>`;
  }
  window.md = { render, esc, doubtButton };
})();
