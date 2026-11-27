'use strict';
// 正式纪要（红头）：标题、人名排列、正文层次、AI 回复的解析、生成的 Word 文件是否完整
const assert = require('assert');
const zlib = require('zlib');
const f = require('../src/engine/formal');
const { crc32 } = require('../src/engine/zip');

let n = 0;
const ok = (name, fn) => { fn(); n++; };

// 读回自己打的 ZIP：按中央目录找到每个文件，解压并核对校验码
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert(end >= 0, '没有 ZIP 结尾记录');
  const count = buf.readUInt16LE(end + 10); let p = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16); const csize = buf.readUInt32LE(p + 20); const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28); const off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26); const lxlen = buf.readUInt16LE(off + 28);
    const data = zlib.inflateRawSync(buf.slice(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize));
    assert.strictEqual(data.length, usize, name + ' 长度不对');
    assert.strictEqual(crc32(data), crc, name + ' 校验码不对');
    out[name] = data.toString('utf8');
    p += 46 + nlen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}
// 标签是否成对闭合（Word 对这个零容忍，错一个就打不开）
function wellFormed(xml, name) {
  const stack = [];
  const re = /<(\/)?([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/)?>/g;
  let m; let last = 0;
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  while ((m = re.exec(body))) {
    assert(!/[<>]/.test(body.slice(last, m.index)), `${name}：标签外有尖括号`);
    last = re.lastIndex;
    if (m[4]) continue;
    if (m[1]) assert.strictEqual(stack.pop(), m[2], `${name}：</${m[2]}> 没有对上`);
    else stack.push(m[2]);
  }
  assert.strictEqual(stack.length, 0, `${name}：有标签没闭合`);
  assert(!/&(?!amp;|lt;|gt;|quot;)/.test(body), `${name}：有没转义的 &`);
}

ok('红头第二行', () => {
  assert.strictEqual(f.titleLine('部门工作例会'), '部门工作例会会议纪要');
  assert.strictEqual(f.titleLine('安全生产工作会议'), '安全生产工作会议纪要');
  assert.strictEqual(f.titleLine('11月安全生产例会会议纪要'), '11月安全生产例会会议纪要');
  assert.strictEqual(f.titleLine(''), '会议纪要');
  assert.strictEqual(f.titleLine('  专题会  '), '专题会会议纪要');
});

ok('红头字号：短的用 42 磅，长的先压扁再缩小，两行同一个字号', () => {
  assert.deepStrictEqual(f.fitRed(['某某公司', '会议纪要']), { size: 42, scales: [100, 100] });
  const a = f.fitRed(['某某某某某某某某某有限公司', '会议纪要']); // 13 个字
  assert.strictEqual(a.size, 42); assert(a.scales[0] >= 70 && a.scales[0] < 80); assert.strictEqual(a.scales[1], 100);
  const b = f.fitRed(['某某公司', '重点项目推进及年度工作部署会会议纪要']); // 18 个字
  assert(b.size < 42 && b.size >= 28); assert.strictEqual(b.scales[0], 100); assert(b.scales[1] >= 70);
  // 无论多长，排出来都不超过版心宽度（442 磅）
  for (const s of ['一二三四五六七八九十一二三', '一二三四五六七八九十一二三四五六七八九十一二三四五', '2026年11月ABC项目专题会会议纪要']) {
    const r = f.fitRed([s]);
    let units = 0; for (const c of s) units += c.charCodeAt(0) < 0x2e80 ? 0.6 : 1;
    assert(units * r.size * r.scales[0] / 100 <= 442, s);
  }
});

ok('出席人员：两三个字的姓名排成六列', () => {
  assert.deepStrictEqual(f.nameRows('张三 李四光、王五，赵六 钱七 孙八 周九'), ['张　三　李四光　王　五　赵　六　钱　七　孙　八', '周　九']);
  assert.deepStrictEqual(f.nameRows('张三（财务部）、李四（市场部）'), ['张三（财务部）、李四（市场部）']);
  assert.deepStrictEqual(f.nameRows('欧阳修远 李四'), ['欧阳修远、李四']);
  assert.deepStrictEqual(f.nameRows('张三'), ['张三']);
  assert.deepStrictEqual(f.nameRows(''), []);
});

ok('正文层次和序号', () => {
  const t = (s) => { const x = f.tidyLine(s); return [x, f.kindOf(x)]; };
  assert.deepStrictEqual(t('## 一、 总体情况'), ['一、总体情况', 'h1']);
  assert.deepStrictEqual(t('(二) 质量部'), ['（二）质量部', 'h2']);
  assert.deepStrictEqual(t('2、**加快**整改'), ['2.加快整改', 'p']);
  assert.deepStrictEqual(t('- 做好分析'), ['做好分析', 'p']);
  assert.strictEqual(t('3.5万元的补充合同要在年前签完')[0], '3.5万元的补充合同要在年前签完'); // 小数不能当序号
  // 以“一、”开头但其实是一整段话：按正文排，不当标题
  assert.strictEqual(t('一、会议指出，截至10月底，公司全年累计排查隐患136项，已整改129项，整改率94.9%。')[1], 'p');
});

ok('解析 AI 的回复：带寒暄、项目符号、Markdown 记号也能拆对', () => {
  const d = f.parseDraft('• 好的，以下是纪要：\n\n  **会议名称：** “11月安全生产例会”会议纪要\n  议题：会议听取了各部门汇报，\n  研究了年末工作。\n  正文：\n  ## 一、总体情况\n  会议指出，累计排查隐患136项。\n  (一) 质量部\n  1. 做好不合格品原因分析（存疑）。\n');
  assert.strictEqual(d.name, '11月安全生产例会');
  assert.strictEqual(d.topic, '会议听取了各部门汇报，\n研究了年末工作。');
  assert.strictEqual(d.body, '一、总体情况\n会议指出，累计排查隐患136项。\n（一）质量部\n1.做好不合格品原因分析（存疑）。');
  // 没写“正文：”这一行：从第一个“一、”开始算正文
  const e = f.parseDraft('会议名称：专题会\n议题：研究某事项。\n一、关于某事项\n会议要求尽快落实。');
  assert.strictEqual(e.topic, '研究某事项。'); assert.strictEqual(e.body, '一、关于某事项\n会议要求尽快落实。');
  // 不是纪要：正文为空，由调用方换下一家
  assert.strictEqual(f.parseDraft('抱歉，我无法读取文件。').body, '');
  assert.strictEqual(f.parseDraft('<think>先想想</think>\n```\n会议名称：例会\n议题：甲。\n正文：\n一、乙\n丙。\n```').body, '一、乙\n丙。');
});

ok('提示词：有详细纪要时两份材料都带上，并要求保留存疑标记', () => {
  const p = f.buildFormalPrompt({ minutes: '# 详细纪要内容', transcript: '说话人1：大家好', title: '周例会', glossary: '蓝鲸平台' });
  for (const s of ['详细纪要开始', '# 详细纪要内容', '转写稿开始', '说话人1：大家好', '存疑', '周例会', '蓝鲸平台', '会议名称：', '不要写会议时间']) assert(p.includes(s), s);
  assert(!f.buildFormalPrompt({ minutes: '', transcript: 'x' }).includes('详细纪要开始'));
});

const sample = require('./formal-sample.json');

ok('排版：块的顺序、版记、存疑计数', () => {
  const L = f.layout(sample);
  const kinds = L.blocks.map((b) => b.t).join(',');
  assert(kinds.startsWith('red,red,sub,gap,issue,gap,meta,meta,meta,meta,meta,meta,meta,gap,label,p,h1,p,p,h1,h2,p,p,h2'), kinds);
  assert.strictEqual(L.blocks[1].text, '11月安全生产例会会议纪要');
  assert.strictEqual(L.blocks[2].text, '（2026年第11期）');
  assert.deepStrictEqual(L.blocks.find((b) => b.t === 'issue'), { t: 'issue', left: '综合办公室印', signer: '陈远航' });
  const meta = L.blocks.filter((b) => b.t === 'meta');
  assert.deepStrictEqual(meta.map((b) => b.label), ['时　间', '地　点', '主　持', '出　席', '', '列　席', '记　录']);
  assert.deepStrictEqual(L.foot, { sendTo: '公司领导，各部门负责人。', issuer: '星河数字科技有限公司综合办公室', date: '2026年11月27日' });
  assert.strictEqual(L.doubts, 1);
  // 什么都没填：也能排出红头，占位字有标记，不出版记
  const E = f.layout({});
  assert.strictEqual(E.blocks[0].text, 'XX公司'); assert.strictEqual(E.blocks[0].ph, true); assert.strictEqual(E.blocks[1].text, '会议纪要');
  assert.strictEqual(E.foot, null); assert(!E.blocks.some((b) => b.t === 'label'));
  // 字体方案写错时退回通用字体
  assert.strictEqual(f.layout({ fonts: '不存在' }).fonts, 'common');
});

ok('Word 文件：能解开、每个部件标签闭合、内容和版式参数都在', () => {
  const buf = f.buildDocx({ ...sample, body: sample.body + '\n四、特殊字符\nA&B <公司> "引号" 的内容不能把文件弄坏。' });
  assert.strictEqual(buf.slice(0, 2).toString(), 'PK');
  const z = unzip(buf);
  assert.deepStrictEqual(Object.keys(z), ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/styles.xml', 'word/settings.xml', 'word/footer1.xml', 'word/footer2.xml']);
  for (const [name, xml] of Object.entries(z)) wellFormed(xml, name);
  const doc = z['word/document.xml'];
  for (const s of ['星河数字科技有限公司', '11月安全生产例会会议纪要', '签发人：', '时　间：', '郑　海', '议　题：', '（一）生产部', '隐患136项', '分送：公司领导，各部门负责人。', '2026年11月27日印发', 'A&amp;B &lt;公司&gt; &quot;引号&quot;']) assert(doc.includes(s), s);
  // A4、页边距 3.7/2.6/3.5/2.8 厘米
  assert(doc.includes('<w:pgSz w:w="11906" w:h="16838"/>') && doc.includes('w:top="2098" w:right="1474" w:bottom="1985" w:left="1588"'));
  // 红头 42 磅红字；正文三号、固定行距 28 磅；版记浮在页面底部
  assert(/<w:color w:val="FF0000"\/>(<w:w w:val="\d+"\/>)?<w:sz w:val="84"\/>/.test(doc));
  assert(doc.includes('<w:spacing w:before="0" w:after="0" w:line="560" w:lineRule="exact"/><w:ind w:firstLine="640"/>'));
  assert(doc.includes('w:tblpYSpec="bottom"') && doc.includes('<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="5" w:color="FF0000"/></w:pBdr>'));
  // 页码：单页靠右、双页靠左
  assert(z['word/settings.xml'].includes('<w:evenAndOddHeaders/>'));
  assert(z['word/footer1.xml'].includes('<w:jc w:val="right"/>') && z['word/footer2.xml'].includes('<w:jc w:val="left"/>') && z['word/footer1.xml'].includes(' PAGE '));
  // 公文字体方案
  const gb = unzip(f.buildDocx({ ...sample, fonts: 'gb' }))['word/document.xml'];
  assert(gb.includes('w:eastAsia="仿宋_GB2312"') && gb.includes('w:eastAsia="楷体_GB2312"') && !doc.includes('GB2312'));
  // 同样的内容生成的文件完全一样
  assert(f.buildDocx(sample).equals(f.buildDocx(sample)));
});

console.log(`正式纪要：${n} 组全部通过`);
