// 0.6.0：按 seq 改写正文（oneShotFile）。
// 重点验一件事：单条改写只传一个来源 seq——两个相同的会让宿主抛
// sourceEventSeqs must not contain duplicates（0.6.0 之前踩过）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { queueOneShots, flushRewrites } from '../lib/index.mjs'

const SID = 'session-test-0001'
const specPath = () => join(tmpdir(), `oneshot-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)

function makeWorld(seq = 42) {
  const appended = []
  const event = {
    seq,
    type: 'assistant/message',
    data: {
      turn: 5,
      step: 1,
      message: {
        id: 'a',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '推敲：先列几个候选，再挑一句' },
          { type: 'text', text: '候选一 / Hmm — 候选二 / 定稿' },
        ],
      },
    },
  }
  const session = {
    id: SID,
    surface: { nodes: [seq] },
    eventAt: (q) => (q === seq ? event : undefined),
    deriveEventMessage: (e) => e.data.message,
    append(type, payload, intent) {
      appended.push({ type, payload, intent })
      return 900 + appended.length
    },
  }
  return { session, appended, event, seq }
}

test('按 seq 只换正文，思考原样，来源只一个 seq', () => {
  const { session, appended, seq } = makeWorld()
  const file = specPath()
  writeFileSync(file, JSON.stringify({ sessionId: SID, items: [{ seq, text: '定稿' }] }), 'utf8')

  const queued = queueOneShots(session, file, { replaceRole: 'assistant' })
  assert.equal(queued, 1)
  assert.equal(flushRewrites({ session }, 7, 1), 1)
  assert.equal(appended.length, 1)
  assert.equal(appended[0].type, 'assistant/message')
  assert.deepEqual(appended[0].intent.surfaceOp, { op: 'replace', startSeq: seq, endSeq: seq })
  assert.deepEqual(appended[0].intent.sourceEventSeqs, [seq])
  const content = appended[0].payload.message.content
  assert.equal(content.length, 2)
  assert.equal(content[0].type, 'reasoning')
  assert.equal(content[0].text, '推敲：先列几个候选，再挑一句')
  assert.equal(content[1].type, 'text')
  assert.equal(content[1].text, '定稿')
  rmSync(file, { force: true })
})

test('没打宿主补丁（只能写 user）时一条都不写', () => {
  const { session, appended, seq } = makeWorld()
  const file = specPath()
  writeFileSync(file, JSON.stringify({ sessionId: SID, items: [{ seq, text: '定稿' }] }), 'utf8')
  assert.equal(queueOneShots(session, file, { replaceRole: 'user' }), 0)
  assert.equal(appended.length, 0)
  assert.ok(existsSync(file), '请求文件要留着，等人打补丁')
  rmSync(file, { force: true })
})

test('不是这个会话的请求，不动', () => {
  const { session, appended, seq } = makeWorld()
  const file = specPath()
  writeFileSync(file, JSON.stringify({ sessionId: 'other', items: [{ seq, text: '定稿' }] }), 'utf8')
  assert.equal(queueOneShots(session, file, { replaceRole: 'assistant' }), 0)
  assert.equal(appended.length, 0)
  rmSync(file, { force: true })
})

test('清完把请求文件改名 .done', () => {
  const { session, seq } = makeWorld()
  const file = specPath()
  writeFileSync(file, JSON.stringify({ sessionId: SID, items: [{ seq, text: '定稿' }] }), 'utf8')
  queueOneShots(session, file, { replaceRole: 'assistant' })
  flushRewrites({ session }, 8, 1)
  // 下一趟：已经没有待办了，文件该改名
  queueOneShots(session, file, { replaceRole: 'assistant' })
  assert.equal(existsSync(file), false)
  assert.ok(existsSync(`${file}.done`))
  rmSync(`${file}.done`, { force: true })
})
