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
import { stripFillers, countFillers, DEFAULT_FILLERS } from './core.mjs'

export const name = 'echo-guard'

export const DEFAULT_RECEIPT = '⟪已整理⟫'

let DEBUG_FILE = ''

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

export function apply(ctx, config = {}) {
  if (typeof config.debugFile === 'string' && config.debugFile.length > 0) DEBUG_FILE = config.debugFile
  if (config.enabled === false) return

  const cfg = {
    fillers: Array.isArray(config.fillers) && config.fillers.length ? config.fillers.map(String) : DEFAULT_FILLERS,
    burstMinCount: Number.isSafeInteger(config.burstMinCount) ? config.burstMinCount : 5,
    receipt: typeof config.receipt === 'string' ? config.receipt : DEFAULT_RECEIPT,
    // 删完剩不到两成就放弃：整段都是收束词时删光只会剩个空块，不如留着。
    stripMinKeepRatio: typeof config.stripMinKeepRatio === 'number' ? config.stripMinKeepRatio : 0.2,
    // 只对这些会话生效（空 = 全部）。填会话 id 片段。
    onlySessions: Array.isArray(config.onlySessions) ? config.onlySessions.map(String) : [],
    includeSubagents: config.includeSubagents !== false,
    dryRun: config.dryRun === true
  }

  const state = new WeakMap() // session -> { seen: Set<seq> }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    try {
      const session = agent?.session
      if (!session || signal?.aborted) return next()
      if (!cfg.includeSubagents && isSubagent(agent)) return next()

      const rawId = String(session.id ?? '')
      const inList = cfg.onlySessions.length === 0 || cfg.onlySessions.some((p) => rawId.includes(p))
      if (!inList) return next()

      let s = state.get(session)
      if (s === undefined) {
        s = { seen: new Set() }
        state.set(session, s)
        dbg(`首次扫描：surface ${session.surface.nodes.length} 节点`)
      }

      for (const seq of [...session.surface.nodes]) {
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

        const counted = countFillers(block.text, cfg.fillers)
        if (counted < cfg.burstMinCount) {
          s.seen.add(seq)
          continue
        }

        const stripped = stripFillers(block.text, cfg.fillers)
        if (stripped.text !== '' && stripped.text.length < block.text.length * cfg.stripMinKeepRatio) {
          s.seen.add(seq)
          dbg(`跳过 seq ${seq}：删完只剩 ${stripped.text.length}/${block.text.length}`)
          continue
        }

        const speech = speechOf(message)
        let body = cfg.receipt
        if (stripped.text !== '') body = body ? `${body}\n\n${stripped.text}` : stripped.text
        if (speech !== '') body = `${body}\n\n此处说出口的话（原文照录）：\n${speech}`

        if (cfg.dryRun) {
          s.seen.add(seq)
          dbg(`DRY-RUN 命中 seq ${seq}：${counted} 次，删 ${stripped.removed} 个，${block.text.length}→${stripped.text.length} 字`)
          continue
        }

        try {
          session.append('user/message', {
            id: `echo-guard-${seq}`,
            role: 'user',
            source: { kind: 'plugin:echo-guard' },
            content: [{ type: 'text', text: body }]
          }, {
            surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
            sourceEventSeqs: [seq]
          })
        } catch (error) {
          // 落不下去就下次再说：不记 seen，避免把这一步永久漏掉。
          dbg(`写入失败 seq ${seq}：${String(error)}`)
          ctx.logger?.warn?.(`[${name}] 改写失败 seq ${seq}：${String(error)}`)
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
}
