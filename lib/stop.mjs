// 当场掐断：模型还在往外吐的时候就发现它在打转，直接停掉这一轮。
// 判据复用 fold.mjs 的“同一句反复出现”，但阈值更狠，而且看的是“这一轮已经吐出来的部分”。
//
// 接口（从宿主文档核过，不是猜的）：
//   钩子 ctx.on('agent/assistant-stream', ({ agent, frame }))
//     frame.type === 'start'  → 新一轮开始
//     frame.type === 'chunk'  → frame.chunk.type 是 'reasoning-delta' / 'text-delta'，
//                               正文在 frame.chunk.text（或 .delta）
//   中止 agent.cancel({ kind, reason }, { keepInbox: true })
//     keepInbox 必须给：不给会把排队里的消息一起清掉（实测会丢掉正在排的引导）。

import { findRepeat } from './fold.mjs'

export const STOP_DEFAULTS = {
  minRepeats: 25,    // 同一句在这一次回答里出现多少次就掐
  minShare: 0.2,     // 或占这次回答已吐内容的 20%
  minChars: 400,     // 太短不算，别误伤正常短回答
  checkEvery: 200,   // 每多出这么多字才重新判一次（不然每帧都算一遍）
}

/**
 * 一次回答的观察器：喂 delta，命中就返回结果。
 * 每个 agent 一个实例，start 时 reset。
 */
export function createWatcher(cfg = {}) {
  const c = { ...STOP_DEFAULTS, ...(cfg && typeof cfg === 'object' ? cfg : {}) }
  let text = ''
  let checked = 0
  let fired = false
  return {
    reset() { text = ''; checked = 0; fired = false },
    get fired() { return fired },
    /** @returns {null | {unit:string, sample:string, count:number, share:number, chars:number}} */
    push(delta) {
      if (fired || typeof delta !== 'string' || delta === '') return null
      text += delta
      if (text.length < c.minChars) return null
      if (text.length - checked < c.checkEvery) return null
      checked = text.length
      const hit = findRepeat(text, c)
      if (hit === null) return null
      fired = true
      return hit
    },
    /** 调试用：现在攒了多少字 */
    size() { return text.length },
  }
}
