// 0.5.8：替换消息必须写在「步骤开着」的时候。
// 这里用假 session 验三件事：写的是当前步骤的 turn/step、surfaceOp 原样、队列写空。
import test from 'node:test'
import assert from 'node:assert/strict'
import { queueRewrite, flushRewrites, pendingCount } from '../lib/index.mjs'

const makeSession = () => {
  const appended = []
  const session = {
    surface: { nodes: [42] },
    append(type, payload, intent) {
      appended.push({ type, payload, intent })
      return 100 + appended.length
    },
  }
  return { session, appended }
}

test('写回用当前步骤的 turn/step，不用被替换那条的', () => {
  const { session, appended } = makeSession()
  const event = { type: 'assistant/message', data: { turn: 3, step: 1, message: { content: [{ type: 'reasoning', text: '好。' }] } } }
  queueRewrite(session, {
    kind: 'content',
    id: 'x',
    seq: 42,
    event,
    content: [{ type: 'reasoning', text: '好' }],
    role: 'assistant',
  })
  assert.equal(pendingCount(session), 1)
  const n = flushRewrites({ session }, 9, 2)
  assert.equal(n, 1)
  assert.equal(appended.length, 1)
  assert.equal(appended[0].type, 'assistant/message')
  assert.equal(appended[0].payload.turn, 9)
  assert.equal(appended[0].payload.step, 2)
  assert.deepEqual(appended[0].intent.surfaceOp, { op: 'replace', startSeq: 42, endSeq: 42 })
  assert.equal(pendingCount(session), 0)
})

test('body 那条走 appendReplacement，仍是当前步骤', () => {
  const { session, appended } = makeSession()
  const event = { type: 'assistant/message', data: { turn: 4, step: 1, message: { content: [{ type: 'reasoning', text: '好。' }] } } }
  queueRewrite(session, { kind: 'body', id: 'y', body: '留个说明', seq: 42, event, role: 'assistant' })
  assert.equal(flushRewrites({ session }, 12, 1), 1)
  assert.equal(appended[0].payload.turn, 12)
  assert.equal(appended[0].payload.step, 1)
})

test('已经被别的插件替换掉的步，排队也不写', () => {
  const { session, appended } = makeSession()
  session.surface.nodes = []
  queueRewrite(session, { kind: 'content', id: 'z', seq: 42, event: { type: 'assistant/message', data: {} }, content: [], role: 'assistant' })
  assert.equal(flushRewrites({ session }, 1, 1), 0)
  assert.equal(appended.length, 0)
})
