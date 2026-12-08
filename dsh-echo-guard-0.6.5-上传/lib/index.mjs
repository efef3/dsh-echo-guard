/**
 * dsh-echo-guard —— 把「收束词灌水」从模型可见历史里删掉。
 *
 * 跟 dsh-degeneration-kit（作者 walksls，MIT）里的 thinking-guard 的区别，一句话：
 *   - 那个是**折叠**：整条步骤从可见历史里换掉，抓「同一句重复」；
 *   - 这个是**删字**：只删单独成句的收束词，其余原文照录，抓「一句一个」。
 *
 * 两个可以同时装：这个只处理「没有工具调用的纯思考步」，带工具调用的整步折叠留给
 * thinking-guard，互不抢同一段改写。
 *
 * 一条硬约束：**只改 surface（模型读到的那层），事件流一个字不动。**
 * 所以「模型记得什么」和「日志里写的是什么」可以同时对。
 */

import fs from 'node:fs'
import { stripFillers, countFillers, findBurst, DEFAULT_FILLERS, deletionsByFiller, formatStripReport, capDraftLines, findLeakedPlan } from './core.mjs'
import { dedupeRepeats, findRepeat, FOLD_DEFAULTS } from './fold.mjs'
import { createWatcher, STOP_DEFAULTS } from './stop.mjs'
import { readStats, recordStats, recordFailure, formatStats } from './stats.mjs'
import { checkCurrentHost, describeHost } from './host-check.mjs'

export const name = 'echo-guard'

export const DEFAULT_RECEIPT = '\u200B\u200B\u200B'

let DEBUG_FILE = ''

// 0.4.0：宿主能不能收 assistant 替换消息。第一次被拒就置 false，之后一路用 user，
// 不再反复试（升级 DSH 会把补丁盖掉，这是最常见的情况）。
let ASSISTANT_ROLE_OK = true

/** 0.6.1：删字统计写到哪（空 = 不记）。 */
let STATS_FILE = ''

/** 这条改写删了什么：字数和按词明细，给统计用。 */
function statsOf(before, after, words) {
  const chars = Math.max(0, (typeof before === 'string' ? before.length : 0) - (typeof after === 'string' ? after.length : 0))
  const list = Array.isArray(words) ? words : []
  const detail = deletionsByFiller(before, after, [...list, ...(STATS_EXTRA_WORDS ?? [])])
  return { chars, words: Object.fromEntries(detail) }
}

let STATS_EXTRA_WORDS = []

function dbg(line) {
  if (!DEBUG_FILE) return
  try {
    // 保持只追加；单行写入，避免并发时交错。
    fs.appendFileSync(DEBUG_FILE, `${new Date().toISOString()} [echo-guard] ${line}\n`, 'utf8')
  } catch {
    /* 日志写不进去不影响主流程 */
  }
}

function isSubagent(agent) {
  return Boolean(agent?.parentSessionId || agent?.parent)
}

/** 这一步还在不在 surface 上（被别的插件替换过就不在了）。 */
function stillOnSurface(session, seq) {
  try {
    return [...(session?.surface?.nodes ?? [])].includes(seq)
  } catch {
    return false
  }
}

/**
 * 正文漏推敲：巡看 + 写报告（0.6.0）。**一个字都不改。**
 *
 * 每次 pre-step 把 surface 里还没看过的 assistant 正文过一遍，
 * 命中就追加一行到报告文件，并记日志。要清哪条由人定，之后用 oneShotFile。
 *
 * @returns {number} 这一趟新命中的条数
 */
const LEAK_SEEN = new Set()

export function scanLeaks(session, cfg) {
  const spec = cfg?.leakReport
  if (!spec || spec.enabled !== true || session === undefined || session === null) return 0
  const sid = String(session.id ?? '')
  if (spec.sessions.length > 0 && !spec.sessions.includes(sid)) return 0
  const nodes = [...(session?.surface?.nodes ?? [])]
  const found = []
  for (const seq of nodes) {
    const key = `${sid}#${seq}`
    if (LEAK_SEEN.has(key)) continue
    let event = null
    try { event = session.eventAt?.(seq) } catch { event = null }
    if (event === undefined || event === null || event.type !== 'assistant/message') continue
    let message = null
    try { message = session.deriveEventMessage(event) } catch { message = null }
    if (message === null || !Array.isArray(message.content)) continue
    const text = message.content
      .filter((b) => b !== null && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
    LEAK_SEEN.add(key)
    if (text.trim() === '') continue
    const hit = findLeakedPlan(text)
    if (!hit.hit) continue
    found.push({ seq, turn: event.data?.turn, text, hit })
  }
  if (found.length === 0) return 0
  const lines = found.map((f) => {
    const why = f.hit.marks.length > 0 ? `标记：${f.hit.marks.join('、')}` : `英文成句（${f.hit.englishWords} 个虚词）`
    const body = f.text.replace(/\s+/g, ' ').slice(0, 200)
    return `- ${new Date().toISOString()} seq ${f.seq}（第 ${f.turn ?? '?'} 轮）${why}\n  ${body}`
  })
  if (typeof spec.reportFile === 'string' && spec.reportFile !== '') {
    try {
      fs.appendFileSync(spec.reportFile, `${lines.join('\n')}\n`, 'utf8')
    } catch (error) {
      dbg(`漏推敲报告写不进去：${String(error)}`)
    }
  }
  dbg(`正文漏推敲：命中 ${found.length} 条（seq ${found.map((f) => f.seq).join(' / ')}）`)
  return found.length
}

/**
 * 按 seq 改写指定的正文（0.6.0，配 oneShotFile 用）。
 *
 * 请求文件格式：
 *   { "sessionId": "session-…", "items": [ { "seq": 123, "text": "只留这一句" } ] }
 * 只换 text 块，思考原样；只肯写 assistant（宿主不收就一个都不写，绝不退回 user）；
 * 走 queueRewrite → agent/request 落地；清完把文件改名 `.done`。
 *
 * @returns {number} 这一趟排进去几条
 */
const ONE_SHOT_DONE = new Set()

export function queueOneShots(session, file, cfg) {
  if (typeof file !== 'string' || file === '' || session === undefined || session === null) return 0
  let spec = null
  try {
    if (!fs.existsSync(file)) return 0
    spec = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    dbg(`一次性改写：请求文件读不了：${String(error)}`)
    return 0
  }
  const sid = String(session.id ?? '')
  if (String(spec?.sessionId ?? '') !== sid) return 0
  if (cfg?.replaceRole !== 'assistant' || !ASSISTANT_ROLE_OK) {
    dbg(`一次性改写：现在只能写 user（replaceRole=${cfg?.replaceRole}），一条不写`)
    return 0
  }
  const items = Array.isArray(spec?.items) ? spec.items : []
  if (items.length === 0) return 0
  let queued = 0
  for (const item of items) {
    const seq = Number(item?.seq)
    const text = typeof item?.text === 'string' ? item.text : ''
    if (!Number.isSafeInteger(seq) || text === '') continue
    const key = `${sid}#${seq}`
    if (ONE_SHOT_DONE.has(key)) continue
    let event = null
    try { event = session.eventAt?.(seq) } catch { event = null }
    if (event === undefined || event === null || event.type !== 'assistant/message' || (typeof event.seq === 'number' && event.seq !== seq)) {
      dbg(`一次性改写：seq ${seq} 不是那一条 assistant/message，跳过`)
      ONE_SHOT_DONE.add(key)
      continue
    }
    if (!stillOnSurface(session, seq)) {
      dbg(`一次性改写：seq ${seq} 已经不在可见历史里，跳过`)
      ONE_SHOT_DONE.add(key)
      continue
    }
    let message = null
    try { message = session.deriveEventMessage(event) } catch { message = null }
    if (message === null || !Array.isArray(message.content)) continue
    let put = false
    const content = []
    for (const block of message.content) {
      if (block !== null && typeof block === 'object' && block.type === 'text') {
        if (!put) { content.push({ type: 'text', text }); put = true }
        continue
      }
      content.push(block)
    }
    if (!put) content.push({ type: 'text', text })
    queueRewrite(session, {
      kind: 'message',
      id: `echo-guard-oneshot-${seq}`,
      seq,
      content,
      event,
      role: 'assistant',
      assistantOnly: true
    })
    ONE_SHOT_DONE.add(key)
    queued += 1
  }
  if (queued > 0) dbg(`一次性改写：排队 ${queued} 条（seq ${items.map((i) => i?.seq).join(' / ')}）`)
  const pending = items.some((i) => !ONE_SHOT_DONE.has(`${sid}#${Number(i?.seq)}`))
  if (!pending && queued === 0) {
    try {
      fs.renameSync(file, `${file}.done`)
      dbg('一次性改写：全部落地，请求文件已改名 .done')
    } catch (error) {
      dbg(`一次性改写：改名失败：${String(error)}`)
    }
  }
  return queued
}

/**
 * 回执 + 正文怎么拼。
 * 看得见的回执单独一行（空一行再接正文）；看不见的（零宽）直接贴着正文——
 * 零宽后跟两个换行会在思考区顶上空出一行，看着像缺字。
 */
export function buildBody(receipt, text) {
  if (text === '') return receipt
  if (receipt === '') return text
  if (/^[\u200B-\u200D\uFEFF]+$/.test(receipt)) return `${receipt}${text}`
  return `${receipt}\n\n${text}`
}

/** 该消息里第一段 reasoning 的全文（宿主把它映射成上游的 thinking）。 */
function reasoningOf(message) {
  if (!Array.isArray(message?.content)) return null
  for (const block of message.content) {
    if (block && block.type === 'reasoning' && typeof block.text === 'string') return block
  }
  return null
}

/** 该消息里说出口的话（text 块），原样拼起来。 */
function speechOf(message) {
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim()
}

function hasToolCall(message) {
  return Array.isArray(message?.content) && message.content.some((b) => b?.type === 'tool-call')
}

/**
 * 写一条替换消息。
 *
 * 默认写 user（原版 DSH 只收这个）。宿主打了补丁、配置 replaceRole: "assistant"
 * 之后写 assistant——字删了，说话的人还是原来那个，模型不会把删过的话当成用户说的。
 * 写 assistant 要带齐 turn/step/stream/usage 和 message.id，宿主只做形状校验。
 *
 * 2026-12-06 0.3.1：写 assistant 时把「删过字的思考」和「说出口的话」分成两块——
 * 思考进 reasoning 块，话进 text 块。否则界面会把整段思考当正文念出来。
 */
export function appendReplacement(session, { id, body, seq, event, role, span, turn: turnOverride, step: stepOverride }) {
  // 带工具调用的步要连它后面的 tool/result 一起换，否则配对断了宿主会拒。
  const startSeq = Array.isArray(span) && span.length > 0 ? span[0] : seq
  const endSeq = Array.isArray(span) && span.length > 0 ? span[span.length - 1] : seq
  const sourceSeqs = Array.isArray(span) && span.length > 0 ? span : [seq]
  if (role === 'assistant' && event?.type === 'assistant/message' && ASSISTANT_ROLE_OK) {
    const data = event.data ?? {}
    const turn = Number.isSafeInteger(turnOverride) ? turnOverride : (Number.isSafeInteger(data.turn) ? data.turn : 0)
    const step = Number.isSafeInteger(stepOverride) ? stepOverride : (Number.isSafeInteger(data.step) ? data.step : 1)
    const LABEL = '说出口的话（原文照录）：'
    const at = body.lastIndexOf(LABEL)
    let cut = at
    if (cut >= 2 && (body.slice(cut - 2, cut) === '此处' || body.slice(cut - 2, cut) === '该步')) cut -= 2
    const thinking = at >= 0 ? body.slice(0, cut).trim() : body
    const speech = at >= 0 ? body.slice(at + LABEL.length).trim() : ''
    const content = speech && thinking
      ? [{ type: 'reasoning', text: thinking }, { type: 'text', text: speech }]
      : [{ type: 'text', text: body }]
    try {
      session.append('assistant/message', {
        turn,
        step,
        message: {
          id,
          role: 'assistant',
          source: { kind: 'model', provider: 'unknown', model: 'unknown' },
          content
        },
        usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        stream: []
      }, {
        surfaceOp: { op: 'replace', startSeq, endSeq },
        sourceEventSeqs: sourceSeqs
      })
      return
    } catch (error) {
      // 0.4.0：宿主没打补丁（升级后被换回原版是最常见的）就自动退回 user，
      // 别让这一步白删；之后不再试 assistant，只记一次日志。
      ASSISTANT_ROLE_OK = false
      dbg(`写 assistant 被拒，退回 user：${String(error)}`)
    }
  }
  session.append('user/message', {
    id,
    role: 'user',
    source: { kind: 'plugin:echo-guard' },
    content: [{ type: 'text', text: body }]
  }, {
    surfaceOp: { op: 'replace', startSeq, endSeq },
    sourceEventSeqs: sourceSeqs
  })
}

/**
 * 把整条 assistant 消息按新的 content 写回去（0.5.4 去重用）。
 * 跟 appendReplacement 的区别：这里 content 是“原来的块改一处”，
 * 所以 tool-call、text 那些块原样带着，配对不会断。
 */
export function appendMessageRewrite(session, { id, seq, event, content, role, turn: turnOverride, step: stepOverride, assistantOnly = false }) {
  const data = event?.data ?? {}
  const turn = Number.isSafeInteger(turnOverride) ? turnOverride : (Number.isSafeInteger(data.turn) ? data.turn : 0)
  const step = Number.isSafeInteger(stepOverride) ? stepOverride : (Number.isSafeInteger(data.step) ? data.step : 1)
  const write = (asRole) => session.append('assistant/message', {
    turn,
    step,
    message: {
      id,
      role: asRole,
      source: { kind: 'model', provider: 'unknown', model: 'unknown' },
      content,
    },
    usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    stream: [],
  }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })

  const hasCall = Array.isArray(content) && content.some((b) => b && b.type === 'tool-call')
  if (role === 'assistant' && ASSISTANT_ROLE_OK) {
    try {
      write('assistant')
      return
    } catch (error) {
      // 只有“宿主不收 assistant 这个角色”才降级；参数写错不该把整条路关掉。
      if (/assistant|role/i.test(String(error))) ASSISTANT_ROLE_OK = false
      dbg(`写 assistant 被拒，退回 user：${String(error)}`)
      // 带工具调用的步不能降级：写成 user 就把调用块丢了，结果会变成无主。
      // 指名改写的那条（oneShot）也不降级：降了就变成“用户说的”。
      if (assistantOnly || hasCall) throw error
    }
  }
  if (assistantOnly) throw new Error('这一次只能写 assistant，宿主不收就不改')
  if (hasCall) throw new Error('这一步带工具调用，宿主不收 assistant 就不能改')
  // 纯思考步：内容其实都是 reasoning 块，退回 user 时只留文本。
  const text = content.filter((b) => b && (b.type === 'reasoning' || b.type === 'text')).map((b) => b.text || '').join('')
  session.append('user/message', {
    id,
    role: 'user',
    source: { kind: 'plugin:echo-guard' },
    content: [{ type: 'text', text }],
  }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
}

/** 会话 id -> 最近的 agent 句柄。手动入口要用它：命令和门都只能拿到 id。 */
const LIVE_AGENTS = new Map()

/**
 * 待写的替换（0.5.8，2026-12-08）。
 *
 * 原来在 `agent/pre-step` 里直接写：那时 `turn/start` 还没执行，写出来的
 * `assistant/message` 落在任何步骤之外。DSH 的 token meter 在重算整份日志时
 * 要求每条 assistant/message 都有开着的、turn/step 对得上的 step/start，
 * 于是压缩会抛 `assistant/message at seq … has no matching step/start`。
 *
 * 现在：pre-step 只排队，等 `agent/request`（步骤已经开着）再写，
 * 并把这条消息的 turn/step 记成**当前这一步**，角色仍是 assistant。
 */
const PENDING = new WeakMap()

/** 排一条替换，等下一个请求时落地。 */
export function queueRewrite(session, job) {
  if (!session) return
  const list = PENDING.get(session) ?? []
  list.push(job)
  PENDING.set(session, list)
}

/**
 * 把排队的替换写进当前步骤。
 * @param {object} agent
 * @param {number} turn 当前步骤的轮次
 * @param {number} step 当前步骤的步骤号
 * @returns {number} 写成功几条
 */
export function flushRewrites(agent, turn, step) {
  const session = agent?.session
  if (!session) return 0
  const list = PENDING.get(session)
  if (!Array.isArray(list) || list.length === 0) return 0
  PENDING.delete(session)
  const t = Number.isSafeInteger(turn) ? turn : undefined
  const s = Number.isSafeInteger(step) ? step : undefined
  let n = 0
  for (const job of list) {
    try {
      if (!stillOnSurface(session, job.seq)) continue
      if (job.kind === 'body') appendReplacement(session, { ...job, turn: t, step: s })
      else appendMessageRewrite(session, { ...job, turn: t, step: s })
      n += 1
      // 0.6.1：写成功了才记账，写失败不算。
      if (STATS_FILE !== '' && job.stats) recordStats(STATS_FILE, job.stats)
    } catch (error) {
      dbg(`排队写回失败：${String(error)}`)
      // 0.6.4：失败也记账，命令里看得见。
      try { recordFailure(STATS_FILE) } catch { /* 记账失败不影响主流程 */ }
    }
  }
  return n
}

/** 队列里还有几条（给测试用）。 */
export function pendingCount(session) {
  return (PENDING.get(session) ?? []).length
}

/**
 * 被急停掐过的会话（0.6.2）：下一轮第一步立刻清掉那段重复。
 *
 * 取消之后这一轮就结束了，没有开着的步骤可写，所以“当场清”做不到；
 * 能做到的是记住它，等下一轮的第一步（步骤已开）把那条消息里的重复收掉，
 * 不再依赖去重攒够次数才动手。
 */
const STOPPED = new Set()

/** 标记这个会话的这一轮被掐过（急停命中时调）。 */
export function markStopped(sessionId) {
  const sid = String(sessionId ?? '')
  if (sid !== '') STOPPED.add(sid)
}

/**
 * 下一轮开始时，把被掐那一轮留下的重复清掉。
 * @returns {number} 排队了几条（0 或 1）
 */
export function cleanStoppedTurn(session, cfg) {
  const sid = String(session?.id ?? '')
  if (sid === '' || !STOPPED.has(sid)) return 0
  STOPPED.delete(sid)
  if (cfg?.stop?.cleanup === false) return 0
  const nodes = [...(session?.surface?.nodes ?? [])]
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const seq = nodes[i]
    let event = null
    try { event = session.eventAt?.(seq) } catch { event = null }
    if (event === undefined || event === null || event.type !== 'assistant/message' || event.surfaceOp !== 'append') continue
    let message = null
    try { message = session.deriveEventMessage(event) } catch { message = null }
    const block = reasoningOf(message)
    if (block === null) return 0
    const dd = dedupeRepeats(block.text, cfg.dedupeMinRepeats)
    if (dd.removed === 0) return 0
    if (!stillOnSurface(session, seq)) return 0
    const content = message.content.map((b) => (b && b.type === 'reasoning' ? { ...b, text: dd.text } : b))
    queueRewrite(session, {
      kind: 'content',
      id: `echo-guard-stopclean-${seq}`,
      seq,
      event,
      content,
      role: cfg.replaceRole,
      stats: statsOf(block.text, dd.text, [])
    })
    dbg(`掐断后清理 seq ${seq}：删 ${dd.removed} 处重复，${block.text.length}→${dd.text.length} 字`)
    return 1
  }
  return 0
}

/**
 * 这一轮有没有在跑、它是第几轮。
 * 读法用 `session.seq` + `session.eventAt(i)`——这是宿主暴露的只读接口，别换成 session.events，
 * 那个在运行时不是数组（2026-12-05 实测）。
 * 拿不到就当作在跑、轮次未知（什么都不许动）。
 * @returns {{live:boolean, turn:number|null, unknown:boolean}}
 */
export function activeTurn(session) {
  const len = session?.seq
  if (!Number.isSafeInteger(len)) return { live: true, turn: null, unknown: true }
  for (let i = len - 1; i >= 0; i -= 1) {
    let ev
    try { ev = session.eventAt?.(i) } catch { ev = undefined }
    if (ev === undefined || ev === null) continue
    if (ev.type === 'turn/end') return { live: false, turn: null, unknown: false }
    if (ev.type === 'turn/start') return { live: true, turn: ev.data?.turn ?? null, unknown: false }
  }
  return { live: false, turn: null, unknown: false }
}

/**
 * 手动清「上一轮」：从最近往前找第一条纯思考步，删掉单独成句的收束词，其余原文照录。
 *
 * 只碰纯思考步（没有 tool-call 的）——带工具调用的整步替换不归这个插件管，
 * 这也是它和 thinking-guard 能同时装的原因。
 * 正在跑的那一轮、以及拿不到状态的时候，一律不动。
 *
 * @returns {{ok:true, seq:number, deleted:number, counted:number} | {ok:false, why:string}}
 */
export function stripLastTurn(agent, cfg) {
  const session = agent?.session
  if (session === undefined || session === null) return { ok: false, why: '这个会话拿不到' }
  const turn = activeTurn(session)
  if (turn.unknown) return { ok: false, why: '读不到这一轮的状态，先不动' }
  const nodes = [...(session.surface?.nodes ?? [])]
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const seq = nodes[i]
    const event = session.eventAt(seq)
    if (event === undefined || event === null) continue
    if (event.type !== 'assistant/message' || event.surfaceOp !== 'append') continue
    const message = session.deriveEventMessage(event)
    if (message === null || !Array.isArray(message.content)) continue
    const block = reasoningOf(message)
    if (block === null) continue
    const burst = findBurst(block.text, cfg.fillers, { minCount: cfg.burstMinCount, minCounts: cfg.fillerMinCounts, sentenceFillers: cfg.sentenceFillers })
    // 0.5.9：只有整行英文词（GOOD）或草稿行超量时也算可清；否则手动按钮够不着。
    const standalone = burst === null && cfg.standaloneFillers.length > 0
      && new RegExp(`(?<![A-Za-z])(?:${cfg.standaloneFillers.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z])`, 'i').test(block.text)
    const draftOver = burst === null && standalone === false && cfg.draftKeep >= 0
      && capDraftLines(block.text, cfg.draftKeep).removed > 0
    if (burst === null && !standalone && !draftOver) continue
    if (hasToolCall(message)) {
      return { ok: false, why: '这一条带工具调用，echo-guard 只清纯思考步' }
    }
    if (turn.live && !(Number.isSafeInteger(turn.turn) && Number.isSafeInteger(event?.data?.turn) && event.data.turn < turn.turn)) {
      return { ok: false, why: '这一步还在跑，等它落地再清' }
    }
    const stripped = stripFillers(block.text, burst?.words ?? cfg.fillers, cfg.sentenceFillers, cfg.standaloneFillers)
    if (stripped.removed === 0) return { ok: false, why: '上一轮里没有单独成句的收束词' }
    const speech = speechOf(message)
    let body = buildBody(cfg.receipt, stripped.text)
    if (speech !== '') body = `${body}\n\n此处说出口的话（原文照录）：\n${speech}`
    // 0.4.0 互斥：已经被别的插件替换过的步，surface 里就找不到它了，不重复写。
    if (!stillOnSurface(session, seq)) return { ok: false, why: '这一步已经被别的插件替换过了' }
    // 0.5.8：排队写，等下一个请求（步骤开着）时落地。
    queueRewrite(session, {
      kind: 'body',
      id: `echo-guard-manual-${seq}-${Date.now()}`,
      body,
      seq,
      event,
      role: cfg.replaceRole
    })
    return {
      ok: true, seq, deleted: stripped.removed, counted: stripped.counted, pending: true,
      // 0.5.5：回执里列明细，并带上改完的思考（命令卡点开能看）。
      chars: deletionsByFiller(block.text, stripped.text, [...(burst?.words ?? []), ...cfg.sentenceFillers, ...cfg.standaloneFillers]),
      text: stripped.text
    }
  }
  return { ok: false, why: '上一轮里没有可清的收束词' }
}

export function apply(ctx, config = {}) {
  if (typeof config.debugFile === 'string' && config.debugFile.length > 0) DEBUG_FILE = config.debugFile
  if (config.enabled === false) return

  const cfg = {
    fillers: Array.isArray(config.fillers) && config.fillers.length ? config.fillers.map(String) : DEFAULT_FILLERS,
    // 句子档（默认空）：只按“它自己是一个句子”删的字，不看次数。配了才会动，比如 ["用"]。
    sentenceFillers: Array.isArray(config.sentenceFillers) ? config.sentenceFillers.map(String) : [],
    // 0.5.9：整行独立的英文词（GOOD 这种）。0.6.4 起默认开 GOOD：
    // 实测她的旧会话里 87% 的命中是这条；传 [] 可以关掉。
    standaloneFillers: Array.isArray(config.standaloneFillers) ? config.standaloneFillers.map(String) : ['GOOD'],
    // 0.5.9：草稿行（「用：」/「USE:」）封顶，只留最新的几条；-1 关掉。
    draftKeep: Number.isSafeInteger(config.draftKeep) ? config.draftKeep : 2,
    // 0.5.2：整段折叠。默认关——它会动历史，装上不想要的人不该被动到。
    // 0.5.4：去重。同一句重复太多次时，只留第一处，后面的删掉，其余原文照录。
    // 默认关。打开也不会把整段藏起来——这是跟以前“折叠”最大的区别。
    dedupe: {
      // 0.6.4：默认开（传 false 关）。只删重复的句子、留第一处，不藏整段。
      enabled: !(config.dedupe?.enabled === false || config.fold?.enabled === false),
      minRepeats: (() => {
        const c = (config.dedupe && typeof config.dedupe === 'object') ? config.dedupe : (config.fold || {})
        return Number.isSafeInteger(c.minRepeats) ? c.minRepeats : FOLD_DEFAULTS.minRepeats
      })(),
    },
    // 0.5.2：当场掐断。默认关。要真接上宿主的中止接口才会动手。
    stop: {
      // 0.6.4：默认开（传 false 关）。判据很保守：同一句 25 次、占尾部 20% 才掐。
      enabled: config.stop?.enabled !== false,
      ...(() => {
        const c = config.stop && typeof config.stop === 'object' ? config.stop : {}
        const out = {}
        for (const k of Object.keys(STOP_DEFAULTS)) {
          out[k] = Number.isSafeInteger(c[k]) ? c[k] : STOP_DEFAULTS[k]
        }
        // 0.6.2：掐完下一轮第一步自动清掉那段重复（默认开）。
        out.cleanup = c.cleanup !== false
        return out
      })(),
    },
    burstMinCount: Number.isSafeInteger(config.burstMinCount) ? config.burstMinCount : 5,
    // 每个词各算各的门槛；没配的词用 burstMinCount。
    // 例：{ "好": 5, "嗯": 3 } —— 好 够 5 次才算，嗯 够 3 次就算，不互相凑。
    // 默认给英文两个也配了：OK 跟「好」同级，"let me go" 这种整句短语门槛低一档。
    fillerMinCounts: {
      好: 5,
      嗯: 3,
      OK: 5,
      'let me go': 3,
      ...(config.fillerMinCounts && typeof config.fillerMinCounts === 'object' ? config.fillerMinCounts : {})
    },
    receipt: typeof config.receipt === 'string' ? config.receipt : DEFAULT_RECEIPT,
    // 删完剩不到两成就放弃：整段都是收束词时删光只会剩个空块，不如留着。
    stripMinKeepRatio: typeof config.stripMinKeepRatio === 'number' ? config.stripMinKeepRatio : 0.2,
    // 只对这些会话生效（空 = 全部）。填会话 id 片段。
    onlySessions: Array.isArray(config.onlySessions) ? config.onlySessions.map(String) : [],
    includeSubagents: config.includeSubagents !== false,
    dryRun: config.dryRun === true,
    // 替换消息写成谁说的。默认 user（原版 DSH 只收这个，副作用是模型会把
    // 删过的思考当成用户说的）；宿主打过补丁后设 "assistant"，就留在本人名下。
    replaceRole: config.replaceRole === 'assistant' ? 'assistant' : 'user',
    // 手动「清上一轮」（0.2.0 起）：命令 + 请求文件。
    // requestFile 留空 = 不监听请求文件，只留斜杠命令。
    manual: {
      enabled: config.manual?.enabled !== false,
      requestFile: typeof config.manual?.requestFile === 'string' ? config.manual.requestFile : ''
    },
    // 0.6.0：正文漏推敲的巡看。默认关；开了只写报告，一个字不改。
    leakReport: {
      enabled: config.leakReport?.enabled === true || config.leakReport === true,
      sessions: Array.isArray(config.leakReport?.sessions) ? config.leakReport.sessions.map(String) : [],
      reportFile: typeof config.leakReport?.reportFile === 'string' ? config.leakReport.reportFile : ''
    },
    // 0.6.0：按 seq 改写正文的请求文件（人工确认后用）。留空 = 关。
    oneShotFile: typeof config.oneShotFile === 'string' ? config.oneShotFile : '',
    // 0.6.1：删字统计。留空 = 不记；配了路径就累加到一个 JSON（命令里能打出来）。
    statsFile: typeof config.statsFile === 'string' ? config.statsFile : '',
    // 0.6.1：启动时查一次宿主补丁还在不在。默认开（只读，不改）。
    hostCheck: config.hostCheck !== false,
    // 0.6.1：体检缓存放哪（留空 = ~/.dsh/echo-guard-host.json）。
    hostCheckCache: typeof config.hostCheckCache === 'string' ? config.hostCheckCache : undefined
  }

  const state = new WeakMap() // session -> { seen: Set<seq> }

  STATS_FILE = cfg.statsFile
  STATS_EXTRA_WORDS = [...cfg.fillers, ...cfg.sentenceFillers, ...cfg.standaloneFillers].filter((w) => typeof w === 'string' && w !== '')

  // 2026-12-07 启动自检：一行日志，省得每次靠翻配置猜。
  // “宿主收不收 assistant”在启动时测不出来（没有会话可写），所以只报状态；
  // 真被拒的时候 appendReplacement 会降级并另记一行。
  try {
    let ver = ''
    try {
      ver = String(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '')
    } catch { ver = '' }
    const scope = cfg.onlySessions.length === 0 ? '全部会话' : `${cfg.onlySessions.length} 个会话`
    dbg(`启动自检：版本 ${ver || '未知'}；replaceRole=${cfg.replaceRole}；assistant=${ASSISTANT_ROLE_OK ? '待首次写入判定' : '已降级'}；范围=${scope}；dryRun=${cfg.dryRun}；回执长度=${cfg.receipt.length}`)
  } catch (error) {
    dbg(`启动自检失败：${String(error)}`)
  }

  // 0.6.1：宿主补丁体检。只读；结果进日志和 /echo-guard-status。
  // 升级 DSH 会把三处补丁一起冲掉，不查就只能等第一次写失败才发现。
  let hostState = null
  if (cfg.hostCheck) {
    try {
      hostState = checkCurrentHost({ cacheFile: cfg.hostCheckCache })
      dbg(`宿主补丁：${describeHost(hostState)}`)
    } catch (error) {
      dbg(`宿主补丁体检失败：${String(error)}`)
    }
  }

  // 0.6.1：三条只读命令——补丁状态、删字统计、漏推敲报告。
  const reply = (text) => ({ kind: 'success', text })
  const fail = (text) => ({ kind: 'error', text })
  const withCommands = (fn, fallback) => {
    try { return fn() } catch (error) { return fallback(String(error)) }
  }
  try {
    ctx.commands?.register?.({
      name: 'echo-guard-status',
      description: '看 echo-guard 现在的状态：宿主补丁在不在、写回成什么角色、删字统计有没有开',
      handler: () => {
        const host = hostState ?? checkCurrentHost({ cacheFile: cfg.hostCheckCache })
        const role = !ASSISTANT_ROLE_OK ? '已降级（写回 user）' : cfg.replaceRole
        const lines = [
          describeHost(host),
          `写回角色：${role}${ASSISTANT_ROLE_OK && cfg.replaceRole === 'user' ? '（没配 assistant）' : ''}`,
          `统计文件：${cfg.statsFile === '' ? '没开' : cfg.statsFile}`,
          `漏推敲报告：${cfg.leakReport.enabled ? (cfg.leakReport.reportFile || '开了但没配 reportFile') : '没开'}`,
        ]
        return reply(lines.join('\n'))
      }
    })
    ctx.commands?.register?.({
      name: 'echo-guard-stats',
      description: '最近 7 天删了多少字、命中多少步、哪类字最多',
      handler: () => {
        if (cfg.statsFile === '') return fail('没开统计：在配置里填 statsFile 才会记')
        return withCommands(() => reply(formatStats(readStats(cfg.statsFile), 7)), (e) => fail(`读统计失败：${e}`))
      }
    })
    ctx.commands?.register?.({
      name: 'echo-guard-leaks',
      description: '列最近几条「正文里混进推敲」的记录（只读报告，不改历史）',
      handler: () => {
        if (!cfg.leakReport.enabled) return fail('漏推敲巡看没开：在配置里设 leakReport.enabled: true')
        if (cfg.leakReport.reportFile === '') return fail('开了巡看但没配 reportFile')
        return withCommands(() => {
          if (!fs.existsSync(cfg.leakReport.reportFile)) return reply('报告里还没有记录')
          const raw = fs.readFileSync(cfg.leakReport.reportFile, 'utf8').replace(/^\uFEFF/, '')
          const lines = raw.split('\n').filter((l) => l.trim() !== '')
          if (lines.length === 0) return reply('报告里还没有记录')
          return reply(lines.slice(-20).join('\n'))
        }, (e) => fail(`读报告失败：${e}`))
      }
    })
    dbg('已注册命令：/echo-guard-status、/echo-guard-stats、/echo-guard-leaks')
  } catch (error) {
    dbg(`注册命令失败：${String(error)}`)
  }

  // 0.5.8：排队中的替换在这里落地。
  // 此时 turn/start + step/start 已经写过，assistant/message 才落在「开着的步骤」里，
  // token meter 重算整份日志时就不会抛 has no matching step/start。
  try {
    ctx.on('agent/request', async ({ agent, turn, step }, next) => {
      try {
        const n = flushRewrites(agent, turn, step)
        if (n > 0) dbg(`步骤内写回 ${n} 条（turn ${turn} step ${step}）`)
      } catch (error) {
        dbg(`步骤内写回失败：${String(error)}`)
      }
      return next()
    })
  } catch (error) {
    dbg(`注册 agent/request 失败：${String(error)}`)
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    try {
      const session = agent?.session
      if (!session || signal?.aborted) return next()
      if (!cfg.includeSubagents && isSubagent(agent)) return next()

      const rawId = String(session.id ?? '')
      const inList = cfg.onlySessions.length === 0 || cfg.onlySessions.some((p) => rawId.includes(p))
      if (!inList) return next()
      LIVE_AGENTS.set(rawId, agent)

      // 0.6.0：正文漏推敲的巡看（只写报告）＋ 按 seq 改写（oneShotFile）。
      // 都放在折叠之前：先报、再按人给的清单清，最后才轮到自动删字。
      try { scanLeaks(session, cfg) } catch (error) { dbg(`漏推敲巡看失败：${String(error)}`) }
      try { queueOneShots(session, cfg.oneShotFile, cfg) } catch (error) { dbg(`一次性改写失败：${String(error)}`) }
      // 0.6.2：被急停掐过的会话，这一轮第一步就把那段重复收掉。
      try { cleanStoppedTurn(session, cfg) } catch (error) { dbg(`掐断后清理失败：${String(error)}`) }

      let s = state.get(session)
      if (s === undefined) {
        s = { seen: new Set(), lastSig: '' }
        state.set(session, s)
        dbg(`首次扫描：surface ${session.surface.nodes.length} 节点`)
      }

      // pre-step 的载荷里没有 turn；当前轮次从 session 现读（拿不准就整段跳过折叠）。
      const curTurn = activeTurn(session)
      // 0.6.4：surface 的“签名”没变（长度 + 首尾节点）就整段跳过。
      // 宿主可能原地改数组，所以不能只比引用；长度变了说明有新节点。
      const nodes = session.surface.nodes
      const sig = `${nodes.length}:${nodes[0] ?? ''}:${nodes[nodes.length - 1] ?? ''}`
      if (s.lastSig === sig) return next()
      s.lastSig = sig
      for (const seq of [...nodes]) {
        if (s.seen.has(seq)) continue
        const event = session.eventAt(seq)
        if (event === undefined || event.type !== 'assistant/message') {
          s.seen.add(seq)
          continue
        }
        if (event.surfaceOp !== 'append') {
          s.seen.add(seq)
          continue
        }

        const message = session.deriveEventMessage(event)
        if (message === null || !Array.isArray(message.content)) {
          s.seen.add(seq)
          continue
        }

        // 带工具调用的步不碰：整步替换是 thinking-guard 的活，两个插件抢同一段会打架。
        if (hasToolCall(message)) {
          s.seen.add(seq)
          continue
        }

        const block = reasoningOf(message)
        if (block === null) {
          s.seen.add(seq)
          continue
        }

        // 0.5.9：草稿行封顶（「用：」/「USE:」），只留最新 cfg.draftKeep 条。
        if (cfg.draftKeep >= 0) {
          const cap = capDraftLines(block.text, cfg.draftKeep)
          if (cap.removed > 0) {
            if (!stillOnSurface(session, seq)) { s.seen.add(seq); continue }
            if (!cfg.dryRun) {
              const newContent = message.content.map((b) => (b && b.type === 'reasoning' ? { ...b, text: cap.text } : b))
              queueRewrite(session, {
                kind: 'content',
                id: `echo-guard-draft-${seq}`,
                seq,
                event,
                content: newContent,
                role: cfg.replaceRole,
                stats: statsOf(block.text, cap.text, [])
              })
              dbg(`已减草稿行 seq ${seq}：去掉 ${cap.removed} 条早期的草稿行`)
            }
            s.seen.add(seq)
            continue
          }
        }

        // 0.5.9：整行英文词（GOOD 这类），按中文的规矩走：破折号后面整段删、单独成句删。
        if (cfg.standaloneFillers.length > 0) {
          const st = stripFillers(block.text, [], [], cfg.standaloneFillers)
          if (st.removed > 0) {
            if (!stillOnSurface(session, seq)) { s.seen.add(seq); continue }
            if (!cfg.dryRun) {
              const newContent = message.content.map((b) => (b && b.type === 'reasoning' ? { ...b, text: st.text } : b))
              queueRewrite(session, {
                kind: 'content',
                id: `echo-guard-word-${seq}`,
                seq,
                event,
                content: newContent,
                role: cfg.replaceRole,
                stats: statsOf(block.text, st.text, cfg.standaloneFillers)
              })
              dbg(`已删整行词 seq ${seq}：去掉 ${st.removed} 处（${cfg.standaloneFillers.join('/')}）`)
            }
            s.seen.add(seq)
            continue
          }
        }

        // 0.5.4 去重：只判“已经过去的轮次”，把重复的那几句删掉，只留第一处。
        // 不藏整段、不加说明；带工具调用的步也照做，因为工具调用块原样保留，配对不受影响。
        if (cfg.dedupe.enabled && Number.isSafeInteger(curTurn?.turn)
            && Number.isSafeInteger(event?.data?.turn) && event.data.turn < curTurn.turn) {
          const dd = dedupeRepeats(block.text, cfg.dedupe)
          if (dd.removed > 0) {
            if (!stillOnSurface(session, seq)) { s.seen.add(seq); continue }
            if (cfg.dryRun) {
              s.seen.add(seq)
              dbg(`DRY-RUN 去重 seq ${seq}：删 ${dd.removed} 处重复（${dd.keys.slice(0, 2).join(' / ')}）`)
              continue
            }
            const newContent = message.content.map((b) => (b && b.type === 'reasoning' ? { ...b, text: dd.text } : b))
            try {
              // 0.5.8：排队写，等下一个请求（步骤开着）时落地。
              queueRewrite(session, {
                kind: 'content',
                id: `echo-guard-dedupe-${seq}`,
                seq,
                event,
                content: newContent,
                role: cfg.replaceRole,
                stats: statsOf(block.text, dd.text, [])
              })
              s.seen.add(seq)
              dbg(`已去重 seq ${seq}：删 ${dd.removed} 处重复，${block.text.length}→${dd.text.length} 字`)
            } catch (error) {
              dbg(`去重排队失败 seq ${seq}：${String(error)}`)
            }
            continue
          }
        }

        const burst = findBurst(block.text, cfg.fillers, {
          minCount: cfg.burstMinCount,
          minCounts: cfg.fillerMinCounts,
          sentenceFillers: cfg.sentenceFillers
        })
        if (burst === null) {
          s.seen.add(seq)
          continue
        }
        const counted = burst.count

        const stripped = stripFillers(block.text, burst.words, cfg.sentenceFillers)
        if (stripped.text !== '' && stripped.text.length < block.text.length * cfg.stripMinKeepRatio) {
          s.seen.add(seq)
          dbg(`跳过 seq ${seq}：删完只剩 ${stripped.text.length}/${block.text.length}`)
          continue
        }

        const speech = speechOf(message)
        let body = buildBody(cfg.receipt, stripped.text)
        if (speech !== '') body = `${body}\n\n此处说出口的话（原文照录）：\n${speech}`

        if (cfg.dryRun) {
          s.seen.add(seq)
          dbg(`DRY-RUN 命中 seq ${seq}：${counted} 次，删 ${stripped.removed} 个，${block.text.length}→${stripped.text.length} 字`)
          continue
        }

        // 0.4.0 互斥：这一步可能已经被别的插件替换掉了（surface 里没有它了），
        // 再写一条就会两条替换抢同一段。看不到它就不碰。
        if (!stillOnSurface(session, seq)) {
          s.seen.add(seq)
          dbg(`跳过 seq ${seq}：已被别的插件替换`)
          continue
        }

        try {
          // 0.5.8：排队写，等下一个请求（步骤开着）时落地。
          queueRewrite(session, {
            kind: 'body',
            id: `echo-guard-${seq}`,
            body,
            seq,
            event,
            role: cfg.replaceRole,
            stats: statsOf(block.text, stripped.text, [...burst.words, ...cfg.sentenceFillers])
          })
        } catch (error) {
          dbg(`排队失败 seq ${seq}：${String(error)}`)
          ctx.logger?.warn?.(`[${name}] 改写排队失败 seq ${seq}：${String(error)}`)
          continue
        }

        s.seen.add(seq)
        dbg(`已删字 seq ${seq}：${counted} 次，删 ${stripped.removed} 个，${block.text.length}→${stripped.text.length} 字`)
      }
    } catch (error) {
      dbg(`扫描失败：${String(error)}`)
      ctx.logger?.warn?.(`[${name}] 扫描失败（已忽略，不影响本步）：${String(error)}`)
    }
    return next()
  })

  // ── 当场掐断（0.5.2）──────────────────────────────────────────────────
  // 只在开了 stop.enabled 时才挂。命中就 agent.cancel，不再让这一轮继续吐。
  if (cfg.stop.enabled) {
    const watchers = new WeakMap()
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      try {
        if (agent === undefined || agent === null) return
        if (frame?.type === 'start') {
          const w = watchers.get(agent) || createWatcher(cfg.stop)
          w.reset()
          watchers.set(agent, w)
          return
        }
        if (frame?.type !== 'chunk') return
        const chunk = frame.chunk
        if (chunk === null || typeof chunk !== 'object') return
        if (chunk.type !== 'reasoning-delta' && chunk.type !== 'text-delta') return
        const delta = typeof chunk.text === 'string' ? chunk.text : (typeof chunk.delta === 'string' ? chunk.delta : '')
        const w = watchers.get(agent) || createWatcher(cfg.stop)
        watchers.set(agent, w)
        const hit = w.push(delta)
        if (hit === null) return
        const reason = `echo-guard: 这一轮里同一句出现 ${hit.count} 次（占 ${Math.round(hit.share * 100)}%），已中止`
        dbg(`急停命中：「${hit.sample.slice(0, 16)}」×${hit.count}/${Math.round(hit.share * 100)}%，cancel`)
        // 0.6.2：记住这一轮被掐过——下一轮第一步把那段重复清掉。
        markStopped(agent?.session?.id)
        agent.cancel?.({ kind: 'hook', reason }, { keepInbox: true })
      } catch (error) {
        dbg(`急停判定失败：${String(error)}`)
      }
    })
    dbg('急停钩子已挂（agent/assistant-stream）')
  }

  // ── 手动「清上一轮」（0.2.0）──────────────────────────────────────────
  // 两个入口，同一个动作：
  //   ① DSH 里打 `/strip-last`；
  //   ② 别的进程（比如手机上的门）写一个请求文件，插件读它、清完把结果写回去。
  // 手动不看次数门槛；只碰纯思考步；正在跑的那一轮不动。
  if (cfg.manual.enabled) {
    try {
      ctx.commands?.register?.({
        name: 'strip-last',
        description: '清掉上一轮纯思考步里单独成句的收束词，其余原文照录',
        handler: ({ agent }) => {
          const r = stripLastTurn(agent, cfg)
          if (!r.ok) return { kind: 'error', text: r.why }
          return {
          kind: 'success',
          text: `${formatStripReport(r)}${r.pending === true ? '\n\n（下一步开始的时候落地；这一条先当没改。）' : ''}`
        }
        }
      })
      dbg('已注册斜杠命令 /strip-last')
    } catch (error) {
      dbg(`注册命令失败：${String(error)}`)
      ctx.logger?.warn?.(`[${name}] 注册 /strip-last 失败：${String(error)}`)
    }

    const requestFile = cfg.manual.requestFile
    if (typeof requestFile === 'string' && requestFile.length > 0) {
      const resultFile = requestFile.replace(/\.json$/i, '.result.json')
      ctx.effect?.(() => {
        const timer = setInterval(() => {
          try {
            if (!fs.existsSync(requestFile)) return
            // 请求文件可能是别的进程写的，先去掉 BOM（PowerShell 的 UTF-8 带 BOM）。
            const raw = fs.readFileSync(requestFile, 'utf8').replace(/^\uFEFF/, '')
            let request = null
            let parseError = null
            try { request = JSON.parse(raw) } catch (error) { parseError = error }
            try { fs.unlinkSync(requestFile) } catch { /* 被别的进程抢先删了也无所谓 */ }
            if (parseError !== null) {
              fs.writeFileSync(resultFile, JSON.stringify({ at: new Date().toISOString(), ok: false, why: `请求文件格式不对：${String(parseError)}` }), 'utf8')
              return
            }
            const agent = LIVE_AGENTS.get(String(request?.sessionId ?? ''))
            const result = agent ? stripLastTurn(agent, cfg) : { ok: false, why: '这个会话还没跑过一轮（插件手里没有它的句柄）' }
            fs.writeFileSync(resultFile, JSON.stringify({ at: new Date().toISOString(), ...result }), 'utf8')
            dbg(`请求文件：${JSON.stringify(result)}`)
          } catch (error) {
            dbg(`请求文件处理失败：${String(error)}`)
            try { fs.writeFileSync(resultFile, JSON.stringify({ at: new Date().toISOString(), ok: false, why: String(error) }), 'utf8') } catch { /* 结果写不进去就只能丢 */ }
          }
        }, 800)
        return () => clearInterval(timer)
      })
    }
  }
}

