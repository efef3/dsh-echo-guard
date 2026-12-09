// 收束词/复读词检测与清理的核心，跟宿主无关，纯函数，方便单测和复用。
//
// 为什么单独一个文件：原来这套逻辑写死了一个中文字（中文里最常见的收束词），
// 换英文、换别的模型就得改代码。这里把它抽成「词表 + 边界规则」，词表从配置来。
//
// 两个概念要分清：
//   - **计数**算全部：连「好像」「刚好」里夹着的那个字也算，因为门槛是"出现得太多"。
//   - **删除**只删单独成句的那一个：前后都不是词的一部分才删。
// 这条区分是整套逻辑的关键，别简化。

// 默认词表：中文两个 + 英文两个。英文那两个原本是「让人自己加」，
// 0.2.1 起放进默认——这个包是给外面的人用的，英文思考里 OK / let me go 一样常见。
// 不想删哪个，从 fillers 里去掉就行（计数和删除都只认名单里的）。
export const DEFAULT_FILLERS = ['好', '嗯', 'OK', 'let me go']

// 跟着被删词一起带走的标点（中文、中文全角、英文常见）
const TRAILING_PUNCT = '[，,、。．！!？?；;：:.…"）”’]'
const PUNCT_AFTER = '[，,、。．！!？?；;：:.…\\s"）”’]|$'

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/

/** 判断一个词是不是纯中文（用汉字边界），否则按拉丁字母词边界处理。 */
export function isCJKWord(word) {
  return Array.from(word).every((ch) => CJK.test(ch))
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 造一个「单独出现」的正则。
 * @param {string} word
 * @param {{caseInsensitive?:boolean}} [opts]
 */
export function standalonePattern(word, opts = {}) {
  const w = escapeRe(word)
  if (isCJKWord(word)) {
    // 前面不是汉字；后面是标点/空白/行尾，或紧跟标点时一起带走
    return new RegExp(`(?<![\\u3400-\\u4dbf\\u4e00-\\u9fff])${w}(?=${PUNCT_AFTER})${TRAILING_PUNCT}?`, 'g')
  }
  const flags = opts.caseInsensitive === false ? 'g' : 'gi'
  // 前后都不能是字母/数字，避免误杀 okra、book 这类
  return new RegExp(`(?<![A-Za-z0-9])${w}(?![A-Za-z0-9])(?=${PUNCT_AFTER})${TRAILING_PUNCT}?`, flags)
}

/** 计数：整段里这些词一共出现多少次（含词内部的，比如「好像」里的「好」）。 */
export function countFillers(text, fillers = DEFAULT_FILLERS) {
  if (typeof text !== 'string' || text === '') return 0
  let n = 0
  for (const word of fillers) {
    if (!word) continue
    const re = new RegExp(escapeRe(word), isCJKWord(word) ? 'g' : 'gi')
    n += (text.match(re) || []).length
  }
  return n
}

/**
 * 每个词各算各的次数。
 * 为什么分开算：中文里「好」和「嗯」的密度不一样，合成一个门槛会互相掩护——
 * 三个「好」加三个「嗯」凑成六次，各自其实都没到线。
 * @returns {Record<string, number>}
 */
export function countPerWord(text, fillers = DEFAULT_FILLERS) {
  const out = {}
  if (typeof text !== 'string' || text === '') return out
  for (const word of fillers) {
    if (!word) continue
    const re = new RegExp(escapeRe(word), isCJKWord(word) ? 'g' : 'gi')
    out[word] = (text.match(re) || []).length
  }
  return out
}

/**
 * 只删单独成句的那些，其余原样。
 * @param {string} text
 * @param {string[]} [fillers] 按“出现次数够不够门槛”判的词（好、嗯…）
 * @param {string[]} [sentenceFillers] 只按“它自己是一个句子”判的词（如 用）。
 *   判据：前面是句号/问号/感叹号/省略号/换行/开头，后面是句末标点或结尾。
 *   这一档不看次数，出现一次就删；「用：」「不用」「用这个方法」都不算。
 * @returns {{text:string, removed:number, counted:number}}
 */
// 0.6.3：一行一个「嗯，」连到几次就算起笔口头禅，不再豁免。
const OPENER_KEEP_BELOW = 3

export function stripFillers(text, fillers = DEFAULT_FILLERS, sentenceFillers = [], standaloneWords = []) {
  if (typeof text !== 'string' || text === '') return { text: '', removed: 0, counted: 0 }
  const counted = countFillers(text, fillers)
  const sent = Array.isArray(sentenceFillers) ? sentenceFillers.filter((w) => typeof w === 'string' && w.length === 1) : []
  const stand = Array.isArray(standaloneWords) ? standaloneWords.map(String).filter((w) => w !== '') : []
  if (counted === 0 && sent.length === 0 && stand.length === 0) return { text, removed: 0, counted: 0 }

  // 2026-12-07 两条豁免（实测撞出来的）：
  // ① 引号里的整段是“被引用的材料”，不是收束词——护住，删完原样放回。
  //    2026-12-09（0.7.1）：原来只认「」，普通双引号里的照删，删出 `0 " and 0 "` 这种破引号、
  //    `"就是定案标记` 这种把引号里那句话开头删掉的。现在三种都护：直角「」、直双 ""、弯 “”。
  //    单引号不收——英文 don't 里的撇号会跟下一个撇号配成一对，把一大段吞掉。
  // ② 「嗯，+内容」里的“嗯”是起话语气，后面接的是判断，不是空转——只护这一种。
  const spans = []
  const quotedSpan = /「[^「」]{0,200}」|"[^"\n]{0,200}"|“[^”\n]{0,200}”/g
  let src = text.replace(quotedSpan, (m) => {
    spans.push(m)
    return `\u0002${spans.length - 1}\u0003`
  })

  // 兜底：引号只有一半、或者跨行断开了，上面的整段保护抓不到，
  // 就在删除点上再看一眼左右——挨着引号、或者要连带吃掉一个引号，就不删。
  // 代价只可能是少删，不会多删。
  const QUOTE_CH = new Set(['"', "'", '“', '”', '‘', '’', '「', '」', '『', '』', '`'])
  const touchesQuote = (s, start, end) => {
    for (const ch of [s[start - 1], s[start], s[end - 1], s[end]]) {
      if (ch !== undefined && QUOTE_CH.has(ch)) return true
    }
    return false
  }
  // ② 「嗯，+内容」的豁免要看成批（0.6.3）：偶尔一两句是起话，保留；
  //    一行一个「嗯，」连十几行就是起笔口头禅，再护着就等于不干活。
  if (fillers.includes('嗯')) {
    const openers = (src.match(/嗯(?=[，,、][ \t]*[^，,、。！？!?\s])/g) || []).length
    if (openers < OPENER_KEEP_BELOW) src = src.replace(/嗯(?=[，,、][ \t]*[^，,、。！？!?\s])/g, '\u0001')
  }
  // ③ 2026-12-07：破折号后面单独成句的「嗯」「好」整段删掉——连破折号和句末标点一起去。
  // 「尾巴的事我记着」——嗯。 → 「尾巴的事我记着」；只删字会剩孤零零的破折号，句子当场断掉。
  let removed = 0
  src = src.replace(/[—–-]{1,4}[ \t]*[嗯好](?=[。！？!?…]|$|\n)[。！？!?…]?/g, () => {
    removed += 1
    return ''
  })

  // ④ 英文词（GOOD 这种）按中文的规矩走——但只在“它自己占一行”或“破折号后面到行尾”。
  // 2026-12-09（0.6.4）：原来还删句中「— good, consistent with note」里的 good，
  // 那是正常英文形容词，不是收束词。审计里头两条样本就撞上了，收紧成下面两条。
  if (stand.length > 0) {
    const alt = stand.map((w) => escapeRe(w)).join('|')
    // 整行只有这个词（可带一个句末标点）
    src = src.replace(new RegExp(`^[ \\t]*(?:${alt})[。.!！?？,，;；:：]?[ \\t]*$`, 'gim'), () => {
      removed += 1
      return ''
    })
    // 破折号后面到行尾
    src = src.replace(new RegExp(`[—–-]{1,4}[ \\t]*(?:${alt})[。.!！?？,，;；:：]?(?=[ \\t]*(?:\\n|$))`, 'gi'), () => {
      removed += 1
      return ''
    })
    // 句子收尾之后、贴在行尾的那个词（「行。good」「foo; good」这种）。
    // 0.7.1：连着它的分隔符一起吃掉——原来只删词，`before rotating; good.` 删完行尾剩一个
    // 光秃秃的分号（实测 16 条都长这样）。句末标点（。！？）留着，那是句子该有的结尾。
    src = src.replace(new RegExp(`([。！？!?…，,；;])[ \\t]*(?:${alt})[。.!！?？]?(?=[ \\t]*(?:\\n|$))`, 'gi'), (_m, sep) => {
      removed += 1
      return /[，,；;]/.test(sep) ? '' : sep
    })
  }

  let out = src
  for (const word of fillers) {
    if (!word) continue
    const re = standalonePattern(word)
    out = out.replace(re, (m, offset) => {
      if (touchesQuote(out, offset, offset + m.length)) return m
      removed += 1
      return ''
    })
  }

  // 句子档：只认“自己是一个句子”的那些。先删一遍，词删完再删一遍——
  // 「嗯。用。」这种要先删掉“嗯”，才看得出「用」自己成了句。
  const sentenceRe = (ch) => new RegExp(`(^|[。！？!?…\\n])[ \\t]*${escapeRe(ch)}(?=[。！？!?…]|$|\\n)`, 'gm')
  for (const ch of sent) {
    out = out.replace(sentenceRe(ch), (_m, lead, offset) => {
      const at = offset + _m.length - ch.length
      if (touchesQuote(out, at, at + ch.length)) return _m
      removed += 1
      return lead
    })
  }

  // 护住的内容放回来
  out = out.replace(/\u0002(\d+)\u0003/g, (_m, i) => spans[Number(i)] ?? '')
  out = out.replace(/\u0001/g, '嗯')

  // 删完可能留下的残渣
  // 2026-12-08：不再无条件清空引号——引号里的内容本来就被护住，
  // 原文自己带的空引号（「」这个符号）不该被当残渣删掉。
  // 2026-12-09（0.7.1）：只压同一种标点的重复（「。。」→「。」）。原来连「？！」「！？」
  // 一起压，把正文里抄下来的标题「…月经？！…」改成了「…月经？…」——那是原文，不是残渣。
  out = out.replace(/([。！？!?])(?:\s*\1)+/g, '$1')
  out = out.replace(/([，,、])(?:\s*[，,、])+/g, '$1')
  out = out.replace(/^\s*[，,、。！？!?]+\s*/gm, '')
  out = out.replace(/[，,、]\s*$/gm, '')
  out = out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim()

  // 第二遍：填充词删完以后，有的地方才变成“句子只剩这个字”。
  for (const ch of sent) {
    out = out.replace(sentenceRe(ch), (_m, lead, offset) => {
      const at = offset + _m.length - ch.length
      if (touchesQuote(out, at, at + ch.length)) return _m
      removed += 1
      return lead
    })
  }
  out = out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim()

  // 2026-12-08：删完收尾——整行只剩收束词或只剩标点，整行删，别留“嗯”“。”这种残渣。
  if (removed > 0) {
    const allWords = [...(Array.isArray(fillers) ? fillers : []), ...sent].filter((w) => typeof w === 'string' && w !== '')
    const fillerSet = new Set(allWords.filter((w) => w.length === 1))
    const multiWords = allWords.filter((w) => w.length > 1)
    const keep = []
    for (const line of out.split('\n')) {
      const t = line.trim()
      if (t !== '') {
        const onlyFiller = [...t].every((ch) => fillerSet.has(ch) || /[，,、。！？!?…—–\-\s]/.test(ch))
        const onlyPunct = /^[，,、。！？!?…—–\-\s]+$/.test(t)
        // 多字词（「好嘞」「嗯嗯」「got it」）整行只剩它自己时也清掉
        const onlyMulti = multiWords.some((w) => t === w || t === w + '。' || t === w + '.' || t === w + '，' || t === w + ',')
        if (onlyFiller || onlyPunct || onlyMulti) { removed += 1; continue }
      }
      keep.push(line)
    }
    out = keep.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  }

  return { text: out, removed, counted }
}

/**
 * 草稿行封顶（0.5.9）：一段思考里的草稿行只留**最新**的 keep 条，更早的整行去掉。
 * 草稿标记：中文「用：」、英文「USE:」，大小写和冒号全半角都认。
 * @param {string} text
 * @param {number} [keep]
 * @returns {{text:string, removed:number}}
 */
export function capDraftLines(text, keep = 2) {
  if (typeof text !== 'string' || text === '') return { text: text ?? '', removed: 0 }
  const limit = Number.isSafeInteger(keep) && keep >= 0 ? keep : 2
  const lines = text.split('\n')
  const hits = []
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(?:用\s*[：:]|use\s*[:：])/i.test(lines[i])) hits.push(i)
  }
  if (hits.length <= limit) return { text, removed: 0 }
  const drop = new Set(hits.slice(0, hits.length - limit))
  const out = lines.filter((_line, i) => !drop.has(i)).join('\n')
  return { text: out.replace(/\n{3,}/g, '\n\n').trim(), removed: drop.size }
}

/**
 * 删完之后，每个收束词各少了几个（按传进来的顺序，只留非零的）。
 * 只用于给人看的回执——「清掉 3 个字：好×2、嗯×1」里的明细。
 * @param {string} before 删之前的原文
 * @param {string} after 删之后的文本
 * @param {string[]} [fillers]
 * @returns {Array<[string, number]>}
 */
export function deletionsByFiller(before, after, fillers = []) {
  const count = (s, w) => (typeof s === 'string' && w !== '' ? s.split(w).length - 1 : 0)
  const out = []
  for (const w of fillers) {
    if (typeof w !== 'string' || w === '') continue
    const n = count(before, w) - count(after, w)
    if (n > 0) out.push([w, n])
  }
  return out
}

/**
 * 手动清字的回执：第一行是明细，后面是改完的思考（命令卡点一下展开的就是这段）。
 * 用换行分两段是故意的——DSH 的命令结果卡只在文本含换行时才可展开。
 * @param {{seq:number, deleted:number, chars?:Array<[string, number]>, text?:string}} result
 * @param {number} [limit] 思考最多带多少字，超出的只报还剩多少
 * @returns {string}
 */
export function formatStripReport(result, limit = 2000) {
  const chars = Array.isArray(result?.chars) ? result.chars : []
  const parts = chars.map(([w, n]) => `${w}×${n}`).join('、')
  const head = `清掉 ${result?.deleted ?? 0} 个字${parts === '' ? '' : `：${parts}`}（seq ${result?.seq}）。原文还在会话日志里。`
  const rest = typeof result?.text === 'string' ? result.text : ''
  if (rest === '') return head
  const shown = rest.length > limit
    ? `${rest.slice(0, limit)}\n…（后面还有 ${rest.length - limit} 字，见会话日志）`
    : rest
  return `${head}\n\n改后的思考：\n${shown}`
}

/**
 * 在一段文字里找「这些词扎堆出现」的位置。
 * 每个词按自己的门槛算（没配就用 minCount），命中哪个只算哪个，不互相凑数。
 * @param {string} text
 * @param {string[]} fillers
 * @param {{minCount?:number, minCounts?:Record<string,number>}} [cfg]
 * @returns {null | {firstAt:number, count:number, words:string[]}}
 */
export function findBurst(text, fillers = DEFAULT_FILLERS, cfg = {}) {
  if (typeof text !== 'string' || text === '') return null
  const dflt = Number.isSafeInteger(cfg.minCount) ? cfg.minCount : 5
  const mins = cfg.minCounts && typeof cfg.minCounts === 'object' ? cfg.minCounts : {}
  const counts = countPerWord(text, fillers)
  const words = []
  let count = 0
  for (const word of fillers) {
    if (!word) continue
    const n = counts[word] || 0
    const min = Number.isSafeInteger(mins[word]) ? mins[word] : dflt
    if (n >= min) {
      words.push(word)
      count += n
    }
  }
  // 句子档：不看次数，出现就算（「用。」这种）。
  const sent = Array.isArray(cfg.sentenceFillers) ? cfg.sentenceFillers.filter((w) => typeof w === 'string' && w.length === 1) : []
  const sentWords = []
  let sentCount = 0
  let sentFirst = -1
  for (const ch of sent) {
    const re = new RegExp(`(^|[。！？!?…\\n])[ \\t]*${escapeRe(ch)}(?=[。！？!?…]|$|\\n)`, 'gm')
    const n = (text.match(re) || []).length
    if (n === 0) continue
    sentWords.push(ch)
    sentCount += n
    const at = text.search(re)
    if (at >= 0 && (sentFirst < 0 || at < sentFirst)) sentFirst = at
  }
  if (words.length === 0 && sentWords.length === 0) return null
  let firstAt = -1
  for (const word of words) {
    const i = text.indexOf(word)
    if (i >= 0 && (firstAt < 0 || i < firstAt)) firstAt = i
  }
  if (sentFirst >= 0 && (firstAt < 0 || sentFirst < firstAt)) firstAt = sentFirst
  return {
    firstAt,
    count: count + sentCount,
    words,
    ...(sentWords.length ? { sentenceWords: sentWords } : {}),
  }
}

/**
 * 正文里混进了推敲（0.6.0）：**只看只报，一个字都不改**。
 *
 * 现象（2026-12-08 实测，她那条旧会话 9327 条正文里 4 条、新会话 2285 条里 3 条）：
 * 模型偶尔会把「先列几个候选、再挑一句」的推敲写进 text 块，也就是用户看到的那条。
 * 典型长相：中文正文里夹着成句英文（`Hmm — that's a question`、`Maybe simpler:`、
 * `He says … Response: mouth-hard/tease`），或者带 `reply ` / `Draft:` 这种草稿标记。
 *
 * 为什么只报不改：删哪一段要靠人判（真正说出口的通常是最后一句），自动砍会砍错。
 * 报告的每一条带 seq，之后可以用 oneShotFile（按 seq 改写）清掉。
 *
 * @param {string} text 一条 assistant 消息的正文（text 块拼起来的）
 * @param {{minEnglishWords?:number, minHan?:number}} [opts]
 * @returns {{hit:boolean, marks:string[], englishWords:number, han:number}}
 */
export const LEAK_MARKERS = [
  'reply ',
  'Response:',
  'Draft:',
  'He says',
  "I'll go with",
  'Let me ',
  'Maybe simpler',
  'Hmm —',
]

const LEAK_STOPWORDS = /\b(?:the|and|that|this|is|are|was|were|it|to|of|in|for|with|maybe|keep|just|something|someone|like|but|then|here|there|respond|response|draft|should|would|could)\b/gi

export function findLeakedPlan(text, opts = {}) {
  if (typeof text !== 'string' || text.trim() === '') return { hit: false, marks: [], englishWords: 0, han: 0 }
  const marks = []
  for (const m of LEAK_MARKERS) {
    if (text.includes(m)) marks.push(m.trim())
  }
  const englishWords = (text.match(LEAK_STOPWORDS) || []).length
  const han = (text.match(/[\u4e00-\u9fff]/g) || []).length
  // 英文虚词要在中文正文里成句地出现；单纯提个型号（flash、MoE、pro）不会凑够 4 个。
  const minWords = Number.isSafeInteger(opts.minEnglishWords) ? opts.minEnglishWords : 4
  const minHan = Number.isSafeInteger(opts.minHan) ? opts.minHan : 5
  const englishProse = englishWords >= minWords && han >= minHan
  return { hit: marks.length > 0 || englishProse, marks, englishWords, han }
}
