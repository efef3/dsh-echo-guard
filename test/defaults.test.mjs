// 0.6.4：默认值。不配任何开关时，GOOD、去重、急停都该是开的。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { apply } from '../lib/index.mjs'

function boot(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eg-def-'))
  const hooks = new Map()
  const ctx = {
    logger: { info() {}, warn() {} },
    on: (name, fn) => hooks.set(name, fn),
    plugin() {},
    effect() {},
    commands: { register() {} },
  }
  apply(ctx, {
    enabled: true,
    hostCheck: false,
    manual: { enabled: false },
    debugFile: join(dir, 'debug.log'),
    replaceRole: 'assistant',
    ...extra,
  })
  return { hooks, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function makeSession(items) {
  const appended = []
  const bySeq = new Map()
  for (const it of items) bySeq.set(it.seq, it.event)
  const session = {
    id: 's-def',
    seq: 1,
    surface: { nodes: items.map((i) => i.seq) },
    eventAt: (q) => bySeq.get(q) ?? (q === 0 ? { type: 'turn/start', data: { turn: 2 } } : undefined),
    deriveEventMessage: (e) => e.data.message,
    append(type, payload, intent) { appended.push({ type, payload, intent }); return 1 },
  }
  return { session, appended }
}

const msg = (seq, text, turn = 1) => ({
  seq,
  event: {
    seq,
    type: 'assistant/message',
    surfaceOp: 'append',
    data: { turn, step: 1, message: { id: 'm' + seq, role: 'assistant', content: [{ type: 'reasoning', text }] } },
  },
})

async function run(hooks, name, args) {
  await hooks.get(name)(args, async () => {})
}

test('默认就删整行 GOOD', async () => {
  const { hooks, cleanup } = boot()
  const { session, appended } = makeSession([msg(10, 'Draft: 看这个\n\nGood.')])
  await run(hooks, 'agent/pre-step', { agent: { session }, signal: { aborted: false } })
  await run(hooks, 'agent/request', { agent: { session }, turn: 2, step: 1 })
  assert.equal(appended.length, 1)
  const text = appended[0].payload.message.content[0].text
  assert.ok(!/Good\./.test(text), text)
  assert.match(text, /Draft: 看这个/)
  cleanup()
})

test('默认就去重：同一句重复够次数只留第一处', async () => {
  const { hooks, cleanup } = boot()
  const repeated = ['那就这样。', '那就这样。', '那就这样。', '那就这样。', '那就这样。', '收尾。'].join('\n')
  const { session, appended } = makeSession([msg(11, repeated, 1)])
  await run(hooks, 'agent/pre-step', { agent: { session }, signal: { aborted: false } })
  await run(hooks, 'agent/request', { agent: { session }, turn: 2, step: 1 })
  assert.equal(appended.length, 1)
  const text = appended[0].payload.message.content[0].text
  assert.equal((text.match(/那就这样。/g) || []).length, 1, text)
  cleanup()
})

test('显式关掉就不动', async () => {
  const { hooks, cleanup } = boot({ standaloneFillers: [], dedupe: { enabled: false } })
  const { session, appended } = makeSession([msg(12, 'Draft: 看这个\n\nGood.')])
  await run(hooks, 'agent/pre-step', { agent: { session }, signal: { aborted: false } })
  await run(hooks, 'agent/request', { agent: { session }, turn: 2, step: 1 })
  assert.equal(appended.length, 0)
  cleanup()
})
