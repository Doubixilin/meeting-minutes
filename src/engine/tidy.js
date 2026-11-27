'use strict';
// 录音时显示的实时文字，先整理一下再给人看：
//   1. 去掉口语词：嗯、呃这类语气词，“我我我”“这个这个”这类口吃式的重复
//   2. 按名词表把“常被听成”的写法换回正确的词
// 只动“显示出来的字”。保存下来、用来写纪要的文字稿是识别模型的原话，不经过这里。
// 原则和 itn.js 一样：宁可少改、不可改错。“对”“好”“可以”这类应答一个字都不删。
// 规则是拿三场真实会议（一小时、513 句）调出来的：改动了约三分之一的句子，人工逐条看过，没有改变意思的。
// 不依赖 Electron，纯函数，方便测试。

const PUNCT = '，。！？、；：,.!?;:';
const isP = (c) => !!c && PUNCT.includes(c);
const bare = (t) => [...String(t || '')].filter((c) => !isP(c) && !/\s/.test(c)).join('');

// ---------- 语气词 ----------
// 整句只有这些字：不显示（“嗯。”“啊？”“哈哈”）
const ONLY = '嗯呃啊额欸诶哦噢唔哎唉呀哈';
const isFiller = (text) => { const b = bare(text); return b.length > 0 && [...b].every((c) => ONLY.includes(c)); };

/**
 * 去掉句子里的语气词：
 *   嗯、呃、唔、欸、诶：没有别的用法，出现就删。唯一的例外是紧跟在问句后面、独立成句的“嗯”，那是在回答
 *   啊、哦、噢、哎、唉：只删小句开头的；句尾的见下一条
 *   句尾的“啊”：前面有三个字以上才删（“我们都可以做啊。”），“好啊”“是啊”“对啊”保留
 *   额：有“金额、额度、额外”这些正经用法，只删前后都是标点的
 */
function stripFillers(text) {
  const s = [...String(text || '').replace(/(^|[，。！？、；,.!?;])\s*(?:哎呀|哎哟|哎呦|唉呀)[，、,]?/g, '$1')];
  const out = [];
  const lastReal = () => { for (let i = out.length - 1; i >= 0; i--) if (!/\s/.test(out[i])) return out[i]; return ''; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]; const before = lastReal(); const atStart = !before || isP(before);
    let j = i + 1; while (j < s.length && /\s/.test(s[j])) j++;
    const next = s[j] || ''; const atEnd = !next || isP(next);
    let drop = false;
    if ('嗯呃唔欸诶'.includes(c)) drop = !(c === '嗯' && (before === '？' || before === '?') && atEnd);
    else if ('啊哦噢哎唉'.includes(c)) {
      if (atStart) drop = true;
      else if (c === '啊' && atEnd) { let n = 0; for (let k = out.length - 1; k >= 0 && !isP(out[k]); k--) if (!/\s/.test(out[k])) n++; drop = n >= 3; }
    } else if (c === '额') drop = atStart && atEnd;
    if (!drop) { out.push(c); continue; }
    // 整个小句都删掉了（“，嗯，”）：两边的标点只留一个，免得剩下两个连着的。
    // 后面是句号、问号这类收尾的标点时留后面的（“好的，嗯。”→“好的。”），否则留前面的
    if (atStart && atEnd && next) {
      if ('。！？!?'.includes(next) && before && '，、；：,;:'.includes(before)) { while (out.length && (/\s/.test(out[out.length - 1]) || out[out.length - 1] === before)) out.pop(); } else i = j;
    }
  }
  return out.join('').replace(/^[\s，。！？、；：,.!?;:]+/, '');
}

// ---------- 口吃式的重复 ----------
// 连说两遍就合并的单个字：只有代词和虚词。“看看、谢谢、刚刚、常常”这类正常的叠字不在里面。
const ONE = '我你他她它这那就在把被给跟和从到也都还又再';
// 例外：前一个字和它正好凑成一个词，后面那个才是虚词（“现在在开会”“成都都有”“其他他们”）
const WORD_BEFORE = { 在: '现实存所内正', 都: '成首', 就: '成', 他: '其', 它: '其', 她: '其', 我: '自', 还: '归偿', 和: '总温缓', 到: '迟' };
// 连说三遍以上才合并的字里，这些本来就常叠着用，留两个（“看看看”→“看看”，“等等等等”→“等等”）
const DOUBLE = '谢哈等看试想聊说谈讲问听写查找算改调测尝来走坐歇慢常刚天往仅稍渐偏明白妈爸哥姐弟妹爷奶宝星统悄默纷恰频种处时样个人年月多';
// 整个小句就是它的时候是应答，不动（“对对对。”“是是是，”“好好好”）
const REPLY = '对好是行嗯哈';
// 连说两遍以上就合并的口头禅。不放动词（“介绍介绍”“研究研究”是正常说法），不放“一个”（“一个一个来”），不放“什么”“怎么”（“叫什么什么公司”）
const WORDS = ['这个', '那个', '然后', '就是', '我们', '你们', '他们', '咱们', '因为', '所以', '但是', '如果', '可能', '大概', '现在', '其实', '包括', '比如', '或者', '还是', '这种', '那种',
  '应该', '已经', '还有', '而且', '以及', '对于', '关于', '通过', '目前', '相当于', '就是说', '也就是', '的话', '这边', '那边', '这里', '那里', '这样', '那样', '我觉得', '我们的', '他的', '我的', '你的', '是不是'];
// 数字：连着说几遍是号码本身，一个都不能少
const DIGITS = '零〇一二三四五六七八九十百千万亿幺两';
const RE_THREE = /([一-龥])\1{2,}/g;
const RE_ONE = new RegExp(`([${ONE}])\\1+`, 'g');
const RE_WORDS = new RegExp(`(${WORDS.slice().sort((a, b) => b.length - a.length).join('|')})(?:[，、,]?\\1)+`, 'g');

function collapseRepeats(text) {
  let t = String(text || '');
  const alone = (whole, off, len) => { const b = whole[off - 1] || ''; const a = whole[off + len] || ''; return (!b || isP(b)) && (!a || isP(a)); };
  // 同一个字连说三遍以上（“去去去去去催”“有有有有空位”）
  t = t.replace(RE_THREE, (m, c, off, whole) => {
    if (DIGITS.includes(c)) return m; // 号码里的叠字不是口吃（“尾号八八八八”“幺三八零零零零”）
    if (alone(whole, off, m.length)) return m;
    const b = whole[off - 1] || '';
    if (REPLY.includes(c) && (!b || isP(b))) return m; // “对对对我同意”
    if ((WORD_BEFORE[c] || '').includes(b || ' ')) return c + c; // “现在在在开会”→“现在在开会”
    return DOUBLE.includes(c) ? c + c : c;
  });
  // 代词、虚词连说两遍（“我我来说”“在在楼下”）。不跨标点：“碰到它，它会亮”是两个它
  t = t.replace(RE_ONE, (m, c, off, whole) => ((WORD_BEFORE[c] || '').includes(whole[off - 1] || ' ') ? m : c));
  // 口头禅连说两遍以上（“这个这个”“然后，然后”）
  t = t.replace(RE_WORDS, (m, w, off, whole) => (alone(whole, off, m.length) ? m : w));
  return t;
}

/** 整理一句要显示的话。整句都是语气词时返回空字符串（这一句不用显示）。 */
function tidySpoken(text) {
  const src = String(text || '');
  if (!src.trim() || isFiller(src)) return '';
  const out = collapseRepeats(stripFillers(src)).trim();
  return bare(out) ? out : '';
}

// ---------- 名词表 ----------
/**
 * 从名词表整理出“听错的写法 → 正确的词”。
 * 只有一个字的写法不要（会把正常的字到处换掉）；本身就是名词表里另一个词的也不要。
 * 长的排前面，先换长的（“中建一级”先于“一级”）。
 * @param {{t:string,a?:string}[]} terms 名词表（settings.terms）
 */
function aliasPairs(terms) {
  const list = Array.isArray(terms) ? terms : [];
  const names = new Set(list.map((e) => String(e?.t || '').trim()).filter(Boolean));
  const seen = new Set(); const pairs = [];
  for (const e of list) {
    const term = String(e?.t || '').trim();
    if (!term) continue;
    for (const a of String(e.a || '').split(/[\n\r、，,;；/|\t]+/).map((x) => x.trim())) {
      if ([...a].length < 2 || a === term || names.has(a) || seen.has(a)) continue;
      seen.add(a); pairs.push([a, term]);
    }
  }
  return pairs.sort((x, y) => y[0].length - x[0].length);
}

/** 把一句话里“常被听成”的写法换回正确的词。已经写对的地方不动（正确的词里正好含着那个写法时不会被换两次）。 */
function fixTerms(text, pairs) {
  let t = String(text || '');
  if (!pairs || !pairs.length || !t) return t;
  // 换过的地方先用一个占位的字符顶着（私用区的字符，正常文字里不会有），免得后面短的写法又去改它
  const done = []; const BASE = 0xe000;
  t = t.replace(/[-]/g, '');
  for (const [alias, term] of pairs) {
    if (done.length >= 6000 || !t.includes(alias)) continue;
    const hold = String.fromCharCode(BASE + done.length); done.push(term);
    t = t.split(term).map((part) => part.split(alias).join(hold)).join(term);
  }
  return t.replace(/[-]/g, (c) => done[c.charCodeAt(0) - BASE] ?? '');
}

/**
 * 做一个“整理实时文字”的函数，录音开始时建一次。
 * @param {{tidy?:boolean, terms?:{t:string,a?:string}[]}} opts
 * @returns {(text:string)=>string} 返回空字符串表示这一句不用显示
 */
function liveTidier(opts = {}) {
  const pairs = opts.tidy === false ? [] : aliasPairs(opts.terms);
  if (opts.tidy === false) return (text) => String(text || '');
  return (text) => { const t = tidySpoken(text); return t ? fixTerms(t, pairs) : ''; };
}

module.exports = { tidySpoken, stripFillers, collapseRepeats, isFiller, aliasPairs, fixTerms, liveTidier };
