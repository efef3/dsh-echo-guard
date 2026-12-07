// 折叠判据：同一句反复出现时，把整段思考从“可见历史”里折起来。
// 纯函数，不碰宿主，方便单测。
//
// 设计说明（0.5.2 新增）：这套判据是自己实现的，思路受 walksls/dsh-degeneration-kit 启发，
// 代码一行没抄。差异：只做折叠这一件事，默认关闭，阈值放配置里。

export const FOLD_DEFAULTS = {
  minRepeats: 5,     // 同一句至少出现几次
  minShare: 0.05,    // 占这一段句子的比例下限
  minChars: 80,      // 这一段至少有这么多字才考虑
}

/** 切句：按句末标点和换行切，逗号不切（逗号切会把「好，好，好」算成三句，反而失真）。 */
export function sentences(text) {
  if (typeof text !== 'string' || text === '') return []
  return text
    .split(/(?<=[。！？!?\n])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/** 归一化：去掉空白和标点，只留字面，用来判断“是不是同一句”。 */
export function normalize(sentence) {
  return String(sentence)
    .replace(/[\s，,、。！？!?…~～—\-·「」『』（）()【】\[\]"'“”‘’]/g, '')
    .toLowerCase()
}

/**
 * 找“同一句反复出现”。
 * @param {string} text 一段思考
 * @param {{minRepeats?:number,minShare?:number,minChars?:number}} [cfg]
 * @returns {null | {unit:string, sample:string, count:number, share:number, total:number, chars:number}}
 */
export function findRepeat(text, cfg = {}) {
  const c = { ...FOLD_DEFAULTS, ...(cfg && typeof cfg === 'object' ? cfg : {}) }
  if (typeof text !== 'string' || text.length < c.minChars) return null
  const parts = sentences(text)
  if (parts.length < c.minRepeats) return null

  const tally = new Map()   // 归一化后的句子 → 出现次数
  const sample = new Map()  // 归一化后的句子 → 第一次出现的原文
  let total = 0
  for (const p of parts) {
    const n = normalize(p)
    if (n === '') continue
    total += 1
    tally.set(n, (tally.get(n) || 0) + 1)
    if (!sample.has(n)) sample.set(n, p)
  }
  if (total === 0) return null

  let bestKey = null
  let bestCount = 0
  for (const [key, count] of tally) {
    if (count > bestCount) { bestKey = key; bestCount = count }
  }
  if (bestCount < c.minRepeats) return null
  const share = bestCount / total
  if (share < c.minShare) return null

  return {
    unit: bestKey,
    sample: sample.get(bestKey) || bestKey,
    count: bestCount,
    share,
    total,
    chars: text.length,
  }
}

/** 折起来以后写回去的那句话（回执 + 说明）。 */
export function foldBody(hit, receipt = '') {
  const pct = Math.round(hit.share * 100)
  const shown = hit.sample.length > 24 ? `${hit.sample.slice(0, 24)}…` : hit.sample
  const note = `这一段里同一句出现了 ${hit.count} 次（占 ${pct}%），整段已从可见历史里折起。原文在会话日志里。`
  return `${receipt}${note}\n\n> ${shown}`
}

/**
 * 算“这一步要替换哪几个 surface 节点”。
 * 带工具调用的步不能只换自己：它后面跟着 tool/result，只换掉一半，配对就断了。
 * @param {Array<{seq:number,type:string}>} entries surface 顺序表
 * @param {number} seq 这一步的 seq
 * @param {number} callCount 这一步里有几个 tool-call
 * @returns {{ok:true,span:number[]} | {ok:false,why:string,have?:number,need?:number}}
 */
export function planFoldSpan(entries, seq, callCount) {
  const list = Array.isArray(entries) ? entries : []
  const at = list.findIndex((e) => e && e.seq === seq)
  if (at < 0) return { ok: false, why: '不在 surface 里' }
  if (!Number.isSafeInteger(callCount) || callCount <= 0) return { ok: true, span: [seq] }
  const span = [seq]
  for (let i = at + 1; i < list.length && span.length - 1 < callCount; i += 1) {
    if (list[i]?.type !== 'tool/result') break
    span.push(list[i].seq)
  }
  const have = span.length - 1
  if (have < callCount) return { ok: false, why: '结果还没回来齐', have, need: callCount }
  return { ok: true, span }
}

/** 把一次工具调用压成一行：名字 + 参数首段。 */
export function describeCall(call, argsLimit = 80) {
  const name = String(call?.name || 'tool')
  let args = call?.arguments
  if (typeof args !== 'string') {
    try { args = JSON.stringify(args ?? {}) } catch { args = '' }
  }
  const one = String(args || '').replace(/\s+/g, ' ').trim()
  const cut = one.length > argsLimit ? one.slice(0, argsLimit) + '…' : one
  return cut === '' ? name : `${name} ${cut}`
}

/** 把一次工具结果压成一行：取首段，去掉换行。 */
export function describeResult(text, chars = 120) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (one === '') return '（空）'
  return one.length > chars ? one.slice(0, chars) + '…' : one
}

/**
 * 带工具调用的步折起来以后写什么：说明 + 每次调用的名字/参数/结果首段。
 * 这样即使整段折了，也知道它当时干了什么。
 */
export function foldBodyWithCalls(hit, calls, results, receipt = '') {
  const pct = Math.round(hit.share * 100)
  const head = `${receipt}这一段里同一句出现了 ${hit.count} 次（占 ${pct}%），整段已从可见历史里折起。原文在会话日志里。`
  const lines = []
  const n = Math.max(calls.length, results.length)
  for (let i = 0; i < n; i += 1) {
    const call = describeCall(calls[i])
    const res = describeResult(results[i])
    lines.push(`${i + 1}. ${call} → ${res}`)
  }
  return lines.length ? `${head}\n\n工具调用：\n${lines.join('\n')}` : head
}

/**
 * 去重：同一句重复出现时，只留第一处，后面的删掉。
 * 其余文字一个字不动——不藏整段，也不加任何说明。
 * @param {string} text
 * @param {{minRepeats?:number}} [cfg]
 * @returns {{text:string, removed:number, keys:string[]}}
 */
export function dedupeRepeats(text, cfg = {}) {
  const minRepeats = Number.isSafeInteger(cfg && cfg.minRepeats) ? cfg.minRepeats : 5
  if (typeof text !== 'string' || text === '') return { text: text ?? '', removed: 0, keys: [] }

  const counts = new Map()
  for (const p of sentences(text)) {
    const k = normalize(p)
    if (k !== '') counts.set(k, (counts.get(k) || 0) + 1)
  }
  const dup = new Set()
  for (const [k, c] of counts) if (c >= minRepeats) dup.add(k)
  if (dup.size === 0) return { text, removed: 0, keys: [] }

  const out = []
  const seen = new Set()
  let removed = 0
  for (const m of text.matchAll(/[^。！？!?\n]*[。！？!?]|\n|[^。！？!?\n]+$/g)) {
    const piece = m[0]
    const key = normalize(piece)
    if (key !== '' && dup.has(key)) {
      if (seen.has(key)) { removed += 1; continue }
      seen.add(key)
    }
    out.push(piece)
  }
  return { text: out.join(''), removed, keys: [...dup] }
}
