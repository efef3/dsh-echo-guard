// 0.6.1：宿主补丁体检。用合成字节流验判定，不碰真的 app.asar。
import test from 'node:test'
import assert from 'node:assert/strict'

import { inspectPatchState, describeHost, ROLE_NEEDLES, METER_NEEDLE, METER_REPL } from '../lib/host-check.mjs'

const role1 = ROLE_NEEDLES[0]
const role2 = ROLE_NEEDLES[1]

function oneIf(patched, needle) {
  const cond = patched ? `false/*${' '.repeat(14)}*/` : 'turn && step'
  return `if (${cond}) throw new Error('${needle}');`
}

function build({ patched }) {
  return Buffer.from([
    oneIf(patched, role1),
    oneIf(patched, role2),
    patched ? METER_REPL.padEnd(METER_NEEDLE.length, ' ') : METER_NEEDLE,
  ].join('\n'), 'ascii')
}

test('三处原样：判为没打补丁', () => {
  const r = inspectPatchState(build({ patched: false }))
  assert.equal(r.ok, false)
  assert.equal(r.items.filter((i) => i.patched).length, 0)
})

test('三处都改过：判为补丁在', () => {
  const r = inspectPatchState(build({ patched: true }))
  assert.equal(r.ok, true, JSON.stringify(r.items))
  assert.ok(r.items.every((i) => i.patched))
})

test('只漏了一处也能指出来', () => {
  const buf = Buffer.from([
    `if (false/*    */) throw new Error('${role1}');`,
    `if (false/*    */) throw new Error('${role2}');`,
    METER_NEEDLE,
  ].join('\n'), 'ascii')
  const r = inspectPatchState(buf)
  assert.equal(r.ok, false)
  const missing = r.items.filter((i) => !i.patched).map((i) => i.label)
  assert.equal(missing.length, 1)
  assert.match(missing[0], /token meter/)
})

test('describeHost：没找到 / 在 / 没了 三种说法都要说清后果', () => {
  assert.match(describeHost({ found: false }), /没找到/)
  assert.match(describeHost({ found: true, ok: true, items: [] }), /补丁在/)
  const bad = describeHost({ found: true, ok: false, items: [{ label: 'token meter：步骤外消息跳过', patched: false }] })
  assert.match(bad, /署名会变成/)
})
