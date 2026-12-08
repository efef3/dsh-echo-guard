// 0.6.2：急停掐完之后，下一轮第一步把那段重复清掉。
import test from 'node:test'
import assert from 'node:assert/strict'

import { markStopped, cleanStoppedTurn, flushRewrites, pendingCount } from '../lib/index.mjs'

const LOOPED = '好的，马上。好的，马上。好的，马上。好的，马上。好的，马上。好的，马上。收尾一句不重复。'

function world(seq = 31) {
  const appended = []
  const event = {
    seq,
    type: 'assistant/message',
    surfaceOp: 'append',
    data: { turn: 9, step: 1, message: { id: 'a', role: 'assistant', content: [{ type: 'reasoning', text: LOOPED }] } },
  }
  const session = {
    id: 's-stop',
    surface: { nodes: [seq] },
    eventAt: (q) => (q === seq ? event : undefined),
    deriveEventMessage: (e) => e.data.message,
    append(type, payload, intent) { appended.push({ type, payload, intent }); return 1 },
  }
  return { session, appended, seq }
}

const cfg = { dedupeMinRepeats: 5, replaceRole: 'assistant', stop: { cleanup: true } }

test('掐过之后：下一轮第一步排队清掉重复', () => {
  const { session, appended, seq } = world()
  markStopped(session.id)
  const n = cleanStoppedTurn(session, cfg)
  assert.equal(n, 1)
  assert.equal(pendingCount(session), 1)
  assert.equal(flushRewrites({ session }, 10, 1), 1)
  const block = appended[0].payload.message.content[0]
  assert.equal(block.type, 'reasoning')
  assert.ok(block.text.length < LOOPED.length, '重复要被删掉')
  assert.match(block.text, /收尾一句不重复/)
})

test('没掐过：什么也不做', () => {
  const { session } = world()
  assert.equal(cleanStoppedTurn(session, cfg), 0)
  assert.equal(pendingCount(session), 0)
})

test('标记只生效一次，不会每轮都清', () => {
  const { session } = world()
  markStopped(session.id)
  assert.equal(cleanStoppedTurn(session, cfg), 1)
  assert.equal(cleanStoppedTurn(session, cfg), 0)
})

test('关了 cleanup 就不清', () => {
  const { session } = world()
  markStopped(session.id)
  assert.equal(cleanStoppedTurn(session, { ...cfg, stop: { cleanup: false } }), 0)
})

test('没有重复可删时也不写', () => {
  const { session } = world()
  markStopped(session.id)
  session.deriveEventMessage = () => ({ content: [{ type: 'reasoning', text: '一句正常的话。' }] })
  assert.equal(cleanStoppedTurn(session, cfg), 0)
})
