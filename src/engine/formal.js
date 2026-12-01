'use strict';
// 正式会议纪要（红头）：把用户填的会议信息和 AI 起草的正文排成公文版式，生成 Word 文件。
// 版式：A4；页边距上 3.7、下 3.5、左 2.8、右 2.6 厘米；红头 42 磅红色；正文三号字、固定行距 28 磅（每页 22 行）；
// 层次“一、”黑体、“（一）”楷体加粗、“1.”仿宋；末页底部版记；页码“— 1 —”单页居右、双页居左。
const { zip } = require('./zip');
const { listDoubts } = require('./minute-doubts');

// 单位：twip（1 磅 = 20 twip）
const PAGE = { w: 11906, h: 16838, top: 2098, right: 1474, bottom: 1985, left: 1588, footer: 992 };
const TEXT_W = PAGE.w - PAGE.left - PAGE.right; // 版心宽 8844 twip ≈ 442 磅
const BODY = 32; // 三号 = 16 磅（字号单位是半磅）
const CH = 320; // 三号字一个字宽
const SMALL = 28; // 四号 = 14 磅（版记、页码）
const LINE = 560; // 固定行距 28 磅
const RED = 'FF0000';

const FONT_SETS = {
  // 所有 Windows 电脑都自带
  common: { name: '通用字体', song: '仿宋', kai: '楷体', hei: '黑体', red: '华文中宋', page: '宋体' },
  // 机关和国企常用的公文字体，电脑里要装过才显示得对
  gb: { name: '公文字体（GB2312）', song: '仿宋_GB2312', kai: '楷体_GB2312', hei: '黑体', red: '华文中宋', page: '宋体' },
};

const FIELDS = ['company', 'name', 'sub', 'dept', 'signer', 'time', 'place', 'host', 'attendees', 'observers', 'recorder', 'topic', 'body', 'sendTo', 'issueDate', 'fonts'];

function clean(data = {}) {
  const out = {};
  for (const k of FIELDS) out[k] = typeof data[k] === 'string' ? data[k].replace(/\r\n?/g, '\n').trim() : '';
  if (!FONT_SETS[out.fonts]) out.fonts = 'common';
  return out;
}

function cnDate(d = new Date()) { return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`; }

// 红头第二行：XX会议 + 会议纪要
function titleLine(name) {
  const n = String(name || '').trim().replace(/[（(].*$/, '').trim();
  if (!n) return '会议纪要';
  if (/纪要$/.test(n)) return n;
  return n + (/会议$/.test(n) ? '纪要' : '会议纪要');
}

// 一行字有多宽（按“几个汉字”算，英文数字算半个）
function width(s) { let n = 0; for (const c of String(s)) n += c.charCodeAt(0) < 0x2e80 ? 0.5 : 1; return n; }

// 红头两行字用同一个字号：42 磅放不下时先把字压扁（最多到 70%），最长的一行还放不下再一起缩小字号。
// 返回字号和每一行各自的压扁比例。
function fitRed(lines) {
  // 数字和字母在大字号下比半个汉字宽一些；版心留 6% 的余量，免得换了字体后最后一个字掉到下一行
  const units = lines.map((s) => { let k = 0; for (const c of String(s)) k += c.charCodeAt(0) < 0x2e80 ? 0.6 : 1; return Math.max(1, k); });
  const W = (TEXT_W / 20) * 0.94;
  const n = Math.max(...units);
  const size = n * 42 * 0.7 > W ? Math.max(20, Math.floor(W / (n * 0.7))) : 42;
  return { size, scales: units.map((u) => Math.max(70, Math.min(100, Math.floor((W / (u * size)) * 100)))) };
}

// 人名：都是两三个字的姓名时排成整齐的六列（两个字的中间空一格），否则原样用顿号连起来
function nameRows(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const names = raw.split(/[、，,；;\s]+/).filter(Boolean);
  const plain = names.every((n) => /^[一-龥·]{2,3}$/.test(n));
  if (!plain || names.length < 2) return [names.length > 1 && !/[（(]/.test(raw) ? names.join('、') : raw.replace(/\s*\n\s*/g, '、')];
  const cells = names.map((n) => (n.length === 2 ? n[0] + '　' + n[1] : n));
  const rows = [];
  for (let i = 0; i < cells.length; i += 6) rows.push(cells.slice(i, i + 6).join('　'));
  return rows;
}

const H1 = /^[一二三四五六七八九十百]+、/;
const H2 = /^（[一二三四五六七八九十百]+）/;

// 把一行正文整理干净：去掉 Markdown 记号，序号统一成公文写法
function tidyLine(line) {
  let s = String(line).trim();
  s = s.replace(/^#{1,6}\s*/, '').replace(/^[-*•]\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`/g, '');
  s = s.replace(/^[（(]([一二三四五六七八九十百]+)[）)]\s*/, '（$1）');
  s = s.replace(/^(\d{1,2})[.．、]\s*(?=\D)/, '$1.');
  s = s.replace(/^([一二三四五六七八九十百]+)[.．、]\s*/, '$1、');
  return s;
}
function kindOf(line) {
  const short = width(line) <= 34 && !/[。；;，,：:]$/.test(line);
  if (H1.test(line) && short) return 'h1';
  if (H2.test(line) && short) return 'h2';
  return 'p';
}

/**
 * 排版：把填好的内容变成一串“块”，Word 文件和界面里的预览都照它画。
 * @returns {{blocks:object[], foot:{sendTo:string, issuer:string, date:string}|null, fonts:string, doubts:number}}
 */
function layout(data) {
  const d = clean(data);
  const blocks = [];
  const red = [d.company || 'XX公司', titleLine(d.name)];
  const fit = fitRed(red);
  // ph：还没填、先用占位字顶着的（预览里画成浅色）
  red.forEach((text, i) => blocks.push({ t: 'red', text, size: fit.size, scale: fit.scales[i], ph: i === 0 && !d.company }));
  if (d.sub) blocks.push({ t: 'sub', text: /^[（(]/.test(d.sub) ? d.sub : `（${d.sub}）` });
  blocks.push({ t: 'gap', h: 24 });
  blocks.push({ t: 'issue', left: d.dept ? (/印$/.test(d.dept) ? d.dept : d.dept + '印') : '', signer: d.signer });
  blocks.push({ t: 'gap', h: 22 });

  const meta = (label, text) => { if (text) blocks.push({ t: 'meta', label, text }); };
  meta('时　间', d.time); meta('地　点', d.place); meta('主　持', d.host);
  for (const [label, text] of [['出　席', d.attendees], ['列　席', d.observers]]) {
    nameRows(text).forEach((row, i) => blocks.push({ t: 'meta', label: i ? '' : label, text: row }));
  }
  meta('记　录', d.recorder);

  const topic = d.topic.split('\n').map(tidyLine).filter(Boolean);
  const body = d.body.split('\n').map(tidyLine).filter(Boolean);
  if (topic.length || body.length) {
    if (blocks[blocks.length - 1].t === 'meta') blocks.push({ t: 'gap', h: 28 });
    blocks.push({ t: 'label', text: '议　题' });
    for (const text of topic) blocks.push({ t: 'p', text });
    for (const text of body) blocks.push({ t: kindOf(text), text });
  }

  const issuer = d.company ? d.company + (d.dept || '').replace(/印$/, '') : '';
  const foot = d.sendTo || issuer ? { sendTo: d.sendTo, issuer, date: d.issueDate || cnDate() } : null;
  const doubts = listDoubts(d.topic).length + listDoubts(d.body).length;
  return { blocks, foot, fonts: d.fonts, doubts };
}

// ---------- Word 文件 ----------
const x = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function run(text, { font, size = BODY, bold, color, scale } = {}) {
  if (text === '') return '';
  return `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>${bold ? '<w:b/><w:bCs/>' : ''}`
    + `${color ? `<w:color w:val="${color}"/>` : ''}${scale && scale !== 100 ? `<w:w w:val="${scale}"/>` : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>`
    + `<w:t xml:space="preserve">${x(text)}</w:t></w:r>`;
}
const tab = '<w:r><w:tab/></w:r>';
function para(ppr, runs) { return `<w:p><w:pPr>${ppr}</w:pPr>${runs}</w:p>`; }
const exact = (line = LINE) => `<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="exact"/>`;

function blockXml(b, F) {
  switch (b.t) {
    case 'red':
      return para('<w:spacing w:before="0" w:after="0"/><w:jc w:val="center"/>', run(b.text, { font: F.red, size: b.size * 2, color: RED, scale: b.scale }));
    case 'sub':
      return para(`${exact(480)}<w:jc w:val="center"/>`, run(b.text, { font: F.song }));
    case 'gap':
      return para(exact(b.h * 20), '');
    case 'issue': {
      // 段落下边框就是红头下面那条红线；文字两头各空一个字
      const bdr = `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="5" w:color="${RED}"/></w:pBdr>`;
      if (!b.left && !b.signer) return para(`${bdr}${exact(160)}`, '');
      const right = b.signer ? tab + run('签发人：', { font: F.song }) + run(b.signer + '　', { font: F.kai }) : '';
      return para(`${bdr}<w:tabs><w:tab w:val="right" w:pos="${TEXT_W}"/></w:tabs>${exact()}<w:jc w:val="left"/>`, run('　' + b.left, { font: F.song }) + right);
    }
    case 'meta': {
      const ind = b.label ? `<w:ind w:left="${CH * 4}" w:hanging="${CH * 4}"/>` : `<w:ind w:left="${CH * 4}"/>`;
      return para(`${exact()}${ind}<w:jc w:val="left"/>`, (b.label ? run(b.label + '：', { font: F.hei }) : '') + run(b.text, { font: F.song }));
    }
    case 'label':
      return para(`<w:keepNext/>${exact()}<w:jc w:val="left"/>`, run(b.text + '：', { font: F.hei }));
    case 'h1':
      return para(`<w:keepNext/>${exact()}<w:ind w:firstLine="${CH * 2}"/><w:jc w:val="left"/>`, run(b.text, { font: F.hei }));
    case 'h2':
      return para(`<w:keepNext/>${exact()}<w:ind w:firstLine="${CH * 2}"/><w:jc w:val="left"/>`, run(b.text, { font: F.kai, bold: true }));
    default:
      return para(`${exact()}<w:ind w:firstLine="${CH * 2}"/><w:jc w:val="both"/>`, run(b.text, { font: F.song }));
  }
}

// 版记：浮动在最后一页版心底部的表格，上下两条粗线、中间一条细线
function footXml(foot, F) {
  const c = SMALL * 10; // 四号字一个字宽
  const wRight = 3700; const wLeft = TEXT_W - wRight;
  const line = (sz) => `w:val="single" w:sz="${sz}" w:space="0" w:color="000000"`;
  const rows = [];
  if (foot.sendTo) {
    const text = /^分送[：:]/.test(foot.sendTo) ? foot.sendTo.replace(/^分送[：:]\s*/, '') : foot.sendTo;
    rows.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${TEXT_W}" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>`
      + para(`${exact()}<w:ind w:left="${c * 4}" w:right="${c}" w:hanging="${c * 3}"/><w:jc w:val="left"/>`, run('分送：' + text, { font: F.song, size: SMALL }))
      + '</w:tc></w:tr>');
  }
  rows.push('<w:tr><w:trPr><w:cantSplit/></w:trPr>'
    + `<w:tc><w:tcPr><w:tcW w:w="${wLeft}" w:type="dxa"/></w:tcPr>${para(`${exact()}<w:ind w:left="${c}"/><w:jc w:val="left"/>`, run(foot.issuer, { font: F.song, size: SMALL }))}</w:tc>`
    + `<w:tc><w:tcPr><w:tcW w:w="${wRight}" w:type="dxa"/></w:tcPr>${para(`${exact()}<w:ind w:right="${c}"/><w:jc w:val="right"/>`, run(foot.date + '印发', { font: F.song, size: SMALL }))}</w:tc>`
    + '</w:tr>');
  return '<w:tbl><w:tblPr>'
    + '<w:tblpPr w:leftFromText="0" w:rightFromText="0" w:vertAnchor="margin" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpYSpec="bottom"/><w:tblOverlap w:val="never"/>'
    + `<w:tblW w:w="${TEXT_W}" w:type="dxa"/>`
    + `<w:tblBorders><w:top ${line(8)}/><w:left w:val="nil"/><w:bottom ${line(8)}/><w:right w:val="nil"/><w:insideH ${line(4)}/><w:insideV w:val="nil"/></w:tblBorders>`
    + '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid><w:gridCol w:w="${wLeft}"/><w:gridCol w:w="${wRight}"/></w:tblGrid>${rows.join('')}</w:tbl>`
    + para(exact(20), ''); // 表格后面必须跟一个段落
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function footerXml(F, align) {
  const ind = align === 'right' ? `<w:ind w:right="${SMALL * 10}"/>` : `<w:ind w:left="${SMALL * 10}"/>`;
  const rpr = `<w:rPr><w:rFonts w:ascii="${F.page}" w:hAnsi="${F.page}" w:eastAsia="${F.page}" w:cs="${F.page}"/><w:sz w:val="${SMALL}"/><w:szCs w:val="${SMALL}"/></w:rPr>`;
  return `${XML}<w:ftr ${NS}>${para(`<w:spacing w:before="0" w:after="0"/>${ind}<w:jc w:val="${align}"/>`,
    run('— ', { font: F.page, size: SMALL }) + `<w:fldSimple w:instr=" PAGE "><w:r>${rpr}<w:t>1</w:t></w:r></w:fldSimple>` + run(' —', { font: F.page, size: SMALL }))}</w:ftr>`;
}

/** 生成 Word 文件，返回文件内容 */
function buildDocx(data) {
  const L = layout(data);
  const F = FONT_SETS[L.fonts];
  const body = L.blocks.map((b) => blockXml(b, F)).join('') + (L.foot ? footXml(L.foot, F) : '');
  const sect = '<w:sectPr><w:footerReference w:type="even" r:id="rId4"/><w:footerReference w:type="default" r:id="rId3"/>'
    + `<w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.top}" w:right="${PAGE.right}" w:bottom="${PAGE.bottom}" w:left="${PAGE.left}" w:header="851" w:footer="${PAGE.footer}" w:gutter="0"/>`
    + '<w:cols w:space="720"/></w:sectPr>';
  const files = [
    { name: '[Content_Types].xml', data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
      + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
      + '<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>' },
    { name: '_rels/.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>` },
    { name: 'word/_rels/document.xml.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
      + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer2.xml"/></Relationships>' },
    { name: 'word/document.xml', data: `${XML}<w:document ${NS}><w:body>${body}${sect}</w:body></w:document>` },
    { name: 'word/styles.xml', data: `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${F.song}" w:hAnsi="${F.song}" w:eastAsia="${F.song}" w:cs="${F.song}"/>`
      + `<w:kern w:val="2"/><w:sz w:val="${BODY}"/><w:szCs w:val="${BODY}"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>`
      + '<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:widowControl w:val="0"/><w:jc w:val="both"/></w:pPr></w:style>'
      + '<w:style w:type="table" w:default="1" w:styleId="a1"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
      + '</w:styles>' },
    { name: 'word/settings.xml', data: `${XML}<w:settings ${NS}><w:evenAndOddHeaders/><w:characterSpacingControl w:val="compressPunctuation"/>`
      + '<w:compat><w:spaceForUL/><w:balanceSingleByteDoubleByteWidth/><w:doNotLeaveBackslashAlone/><w:ulTrailSpace/><w:doNotExpandShiftReturn/><w:adjustLineHeightInTable/><w:useFELayout/>'
      + '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>' },
    { name: 'word/footer1.xml', data: footerXml(F, 'right') },
    { name: 'word/footer2.xml', data: footerXml(F, 'left') },
  ];
  return zip(files);
}

// ---------- 让 AI 起草 ----------
function buildFormalPrompt({ minutes, transcript, title, glossary }) {
  const l = [];
  l.push('你是一名企业办公室的文字秘书，熟悉正式会议纪要（公文）的写法。请根据下面的材料，起草一份正式会议纪要的正文。');
  l.push('');
  l.push(minutes
    ? '材料有两份：一是这场会议的详细纪要（已经整理过，作为主要依据）；二是录音转写稿（由语音识别生成，可能有错字，用来核对和补充细节）。'
    : '材料是这场会议的录音转写稿（由语音识别生成，可能有同音错字和断句错误）。');
  l.push('');
  l.push('写法要求：');
  l.push('1. 用正式的公文语言，第三人称，客观、简练。不写讨论过程，不写“某某说”这样的流水账，只写会议听取了什么、明确了什么、要求做什么。可以用“会议听取了”“会议指出”“会议强调”“会议要求”“会议议定”等表述。');
  l.push('2. 只写材料里有依据的内容。数字、金额、日期、人名、单位名必须和材料一致，逐项核对。材料里标了“（存疑）”的、语句不通看不出原意的内容，如果要写进来就保留“（存疑）”标记，不要改成确定的说法，更不要编造。');
  l.push('3. 结构：先写“议题”，用一两句话概括会议围绕什么内容进行；然后是正文，按事项或按责任部门分成若干部分。');
  l.push('4. 层次序号固定用：一级“一、”，二级“（一）”，三级“1.”。一级、二级标题单独占一行，不超过 20 个字，末尾不加标点。内容不多时可以不用二级标题。');
  l.push('5. 需要落实的事项要写清责任部门或责任人、完成时限；材料里没有说的不要补。');
  l.push('6. 不要写会议时间、地点、主持人、出席人员（这些由用户另外填写），不要写落款和日期。');
  l.push(`7. 另外给这场会议起一个规范的会议名称：不超过 12 个字，不带公司名，不带“纪要”两个字，例如“11月经营分析例会”“安全生产专题会”。${title ? `这场会议目前的标题是“${title}”，可以参考。` : ''}`);
  l.push('');
  l.push('输出格式（纯文本。不要用 Markdown，不要加粗、列表符号、代码块，不要写任何说明）：');
  l.push('');
  l.push('会议名称：……');
  l.push('议题：……');
  l.push('正文：');
  l.push('一、……');
  l.push('（一）……');
  l.push('1.……');
  l.push('');
  if (glossary) { l.push('名词表（人名、单位、产品名、术语的正确写法；括号里是它常被听成的样子。材料里的近音词请改成这些写法，表里有而材料里没出现的词不要写进正文）：'); l.push(glossary); l.push(''); }
  if (minutes) { l.push('===== 详细纪要开始 ====='); l.push(minutes); l.push('===== 详细纪要结束 ====='); l.push(''); }
  l.push('===== 转写稿开始 =====');
  l.push(transcript);
  l.push('===== 转写稿结束 =====');
  return l.join('\n');
}

/** 把 AI 的回复拆成 会议名称 / 议题 / 正文 */
function parseDraft(text) {
  let t = String(text || '').replace(/\r\n?/g, '\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const fence = /```[a-z]*\n([\s\S]*?)\n```/.exec(t);
  if (fence && /议题|一、/.test(fence[1])) t = fence[1];
  const lines = t.split('\n').map((s) => s.replace(/^[\s•●>]+/, '').replace(/\*\*/g, '').replace(/^#{1,6}\s*/, '').trimEnd());
  let name = ''; const topic = []; const body = [];
  let where = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if (!name && (m = /^会议名称[：:]\s*(.+)$/.exec(line))) { name = m[1].replace(/[“”"《》]/g, '').replace(/会议纪要$|纪要$/, '').trim(); continue; }
    if (where !== 'body' && (m = /^议\s*题[：:]\s*(.*)$/.exec(line))) { where = 'topic'; if (m[1]) topic.push(m[1]); continue; }
    if (/^正\s*文[：:]?$/.test(line)) { where = 'body'; continue; }
    if (where !== 'body' && H1.test(tidyLine(line))) where = 'body';
    if (where === 'topic') topic.push(line);
    else if (where === 'body') body.push(tidyLine(line));
    // 会议名称之前的寒暄、工具日志：丢掉
  }
  return { name: name.slice(0, 30), topic: topic.join('\n'), body: body.join('\n') };
}

module.exports = { FIELDS, FONT_SETS, clean, cnDate, titleLine, fitRed, nameRows, layout, buildDocx, buildFormalPrompt, parseDraft, tidyLine, kindOf };

if (require.main === module) {
  // 用法：node src/engine/formal.js <内容.json> <输出.docx>
  const fs = require('fs');
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('用法：node src/engine/formal.js <内容.json> <输出.docx>'); process.exit(1); }
  fs.writeFileSync(out, buildDocx(JSON.parse(fs.readFileSync(src, 'utf8'))));
  console.log('已生成', out);
}
